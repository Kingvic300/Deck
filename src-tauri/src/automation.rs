//! Automation: rules made of a trigger (with its condition), an action and a cooldown. One
//! scheduler thread evaluates enabled rules every 30 seconds and records every execution.
//! Also holds the notification store used by rules and alerts.

use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::exec;
use crate::monitoring::Monitor;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Trigger {
    /// Free space on a mount point drops below a percentage.
    StorageBelow { mount: String, percent: f64 },
    CpuTempAbove { celsius: f64 },
    /// CPU usage stays above a percentage for the given number of minutes.
    CpuAbove { percent: f64, minutes: u32 },
    MemoryAbove { percent: f64 },
    /// Any failed systemd service, or a specific one.
    ServiceFailed { unit: Option<String> },
    /// A removable drive that was mounted is gone.
    DriveRemoved,
    /// No running process has this name.
    ProcessMissing { name: String },
    /// Every N minutes.
    Interval { minutes: u32 },
    /// Every day at HH:MM local time.
    Daily { time: String },
    BatteryBelow { percent: f64 },
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Action {
    Notify { message: String },
    RunBackup { job_id: i64 },
    /// A program with arguments, run without a shell.
    RunCommand { command: String },
    WriteReport,
    ClearCache { category: String },
    /// rsync -a source/ destination/ (never deletes files in the destination).
    SyncFolder { source: String, destination: String },
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    #[serde(default)]
    pub id: i64,
    pub name: String,
    pub enabled: bool,
    pub trigger: Trigger,
    pub action: Action,
    /// Minimum minutes between two runs, so a lasting condition does not repeat every 30 s.
    pub cooldown_minutes: u32,
    #[serde(default)]
    pub last_run: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleRun {
    pub id: i64,
    pub rule_id: i64,
    pub at: i64,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: i64,
    pub at: i64,
    pub title: String,
    pub body: String,
    pub source: String,
    pub read: bool,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Db {
    pub fn rules(&self) -> AppResult<Vec<Rule>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT id, json FROM automations ORDER BY id")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, json) = row?;
            if let Ok(mut r) = serde_json::from_str::<Rule>(&json) {
                r.id = id;
                out.push(r);
            }
        }
        Ok(out)
    }
    pub fn save_rule(&self, r: &Rule) -> AppResult<i64> {
        let conn = self.conn();
        if r.id > 0 {
            conn.execute("UPDATE automations SET json = ?1 WHERE id = ?2", params![serde_json::to_string(r)?, r.id])?;
            Ok(r.id)
        } else {
            conn.execute("INSERT INTO automations (json) VALUES (?1)", params![serde_json::to_string(r)?])?;
            Ok(conn.last_insert_rowid())
        }
    }
    pub fn delete_rule(&self, id: i64) -> AppResult<()> {
        self.conn().execute("DELETE FROM automations WHERE id = ?1", [id])?;
        Ok(())
    }
    pub fn log_rule(&self, rule_id: i64, status: &str, detail: &str) -> AppResult<()> {
        let conn = self.conn();
        conn.execute("INSERT INTO automation_runs (rule_id, at, status, detail) VALUES (?1, ?2, ?3, ?4)", params![rule_id, now_ms(), status, detail])?;
        conn.execute("DELETE FROM automation_runs WHERE id NOT IN (SELECT id FROM automation_runs ORDER BY at DESC LIMIT 1000)", [])?;
        Ok(())
    }
    pub fn rule_runs(&self, limit: u32) -> AppResult<Vec<RuleRun>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT id, rule_id, at, status, detail FROM automation_runs ORDER BY at DESC LIMIT ?1")?;
        let rows = st.query_map([limit], |r| Ok(RuleRun { id: r.get(0)?, rule_id: r.get(1)?, at: r.get(2)?, status: r.get(3)?, detail: r.get(4)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
    pub fn notify(&self, title: &str, body: &str, source: &str) -> AppResult<()> {
        let conn = self.conn();
        conn.execute("INSERT INTO notifications (at, title, body, source) VALUES (?1, ?2, ?3, ?4)", params![now_ms(), title, body, source])?;
        conn.execute("DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY at DESC LIMIT 500)", [])?;
        Ok(())
    }
    pub fn notifications(&self) -> AppResult<Vec<Notification>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT id, at, title, body, source, read FROM notifications ORDER BY at DESC LIMIT 200")?;
        let rows = st.query_map([], |r| Ok(Notification { id: r.get(0)?, at: r.get(1)?, title: r.get(2)?, body: r.get(3)?, source: r.get(4)?, read: r.get::<_, i64>(5)? != 0 }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

/// Show a desktop notification (over D-Bus, no outside program) and keep it in Deck's
/// notification center.
pub fn send_notification(app: &AppHandle, title: &str, body: &str, source: &str) {
    let _ = app.state::<Db>().notify(title, body, source);
    let _ = app.emit("notification", ());
    let desktop = app.state::<Db>().setting("desktopNotifications").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(true);
    if desktop {
        use tauri_plugin_notification::NotificationExt;
        let _ = app.notification().builder().title(title).body(body).icon("deck").show();
    }
}

fn validate(r: &Rule) -> AppResult<()> {
    if r.name.trim().is_empty() || r.name.len() > 100 {
        return Err(AppError::InvalidInput("give the rule a name".into()));
    }
    match &r.trigger {
        Trigger::Interval { minutes } if *minutes < 1 => return Err(AppError::InvalidInput("interval must be at least 1 minute".into())),
        Trigger::Daily { time } if parse_hm(time).is_none() => return Err(AppError::InvalidInput("time must be HH:MM".into())),
        Trigger::ProcessMissing { name } if name.trim().is_empty() => return Err(AppError::InvalidInput("enter a process name".into())),
        _ => {}
    }
    match &r.action {
        Action::RunCommand { command } => {
            let parts = shlex::split(command).ok_or_else(|| AppError::InvalidInput("the command has unbalanced quotes".into()))?;
            if parts.is_empty() {
                return Err(AppError::InvalidInput("enter a command".into()));
            }
        }
        Action::SyncFolder { source, destination } => {
            crate::filesystem::checked(source)?;
            crate::filesystem::checked(destination)?;
            if source == destination {
                return Err(AppError::InvalidInput("source and destination are the same".into()));
            }
        }
        Action::ClearCache { category } if !matches!(category.as_str(), "thumbnails" | "app-cache" | "browsers") => return Err(AppError::InvalidInput("only user caches can be cleared automatically".into())),
        _ => {}
    }
    Ok(())
}

fn parse_hm(s: &str) -> Option<(u32, u32)> {
    let (h, m) = s.split_once(':')?;
    let (h, m) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some((h, m))
}

/// Local wall-clock hour and minute, from the C library (honours the system time zone).
fn local_hm() -> (u32, u32) {
    // SAFETY: time(NULL) and localtime_r with a zeroed out-parameter are always valid.
    unsafe {
        let now = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&now, &mut tm).is_null() {
            return (0, 0);
        }
        (tm.tm_hour as u32, tm.tm_min as u32)
    }
}

/// State the scheduler keeps between evaluations.
#[derive(Default)]
struct Memory {
    removable: Vec<String>,
}

/// Returns Some(description) when the rule's condition holds now.
fn check(rule: &Rule, m: Option<&crate::monitoring::Metrics>, history: &[crate::monitoring::Metrics], mem: &mut Memory) -> Option<String> {
    let since_last = rule.last_run.map(|t| now_ms() - t);
    match &rule.trigger {
        Trigger::StorageBelow { mount, percent } => {
            let d = m?.mounts.iter().find(|d| &d.mount_point == mount)?;
            let free = d.available as f64 / d.total.max(1) as f64 * 100.0;
            (free < *percent).then(|| format!("{mount} has {free:.1}% free"))
        }
        Trigger::CpuTempAbove { celsius } => m?.cpu.temperature.filter(|t| t > celsius).map(|t| format!("CPU at {t:.0} °C")),
        Trigger::CpuAbove { percent, minutes } => {
            let m = m?;
            let window: Vec<_> = history.iter().filter(|h| m.timestamp - h.timestamp <= *minutes as u64 * 60_000).collect();
            let covered = window.first().map(|f| m.timestamp - f.timestamp).unwrap_or(0) >= *minutes as u64 * 60_000 * 9 / 10;
            (covered && window.iter().all(|h| h.cpu.usage as f64 > *percent)).then(|| format!("CPU above {percent:.0}% for {minutes} min"))
        }
        Trigger::MemoryAbove { percent } => {
            let mm = &m?.memory;
            let used = mm.used as f64 / mm.total.max(1) as f64 * 100.0;
            (used > *percent).then(|| format!("memory {used:.0}% used"))
        }
        Trigger::BatteryBelow { percent } => {
            let b = m?.batteries.first()?;
            (b.status == "Discharging" && b.percent? < *percent).then(|| format!("battery at {:.0}%", b.percent.unwrap_or(0.0)))
        }
        Trigger::ServiceFailed { unit } => {
            let out = exec::run_ok("systemctl", &["--failed", "--no-legend", "--plain", "--no-pager"], exec::SHORT).ok()?;
            let failed: Vec<&str> = out.lines().filter_map(|l| l.split_whitespace().next()).collect();
            let hit: Vec<&str> = failed.into_iter().filter(|f| unit.as_deref().is_none_or(|u| u.is_empty() || *f == u)).collect();
            (!hit.is_empty()).then(|| format!("failed: {}", hit.join(", ")))
        }
        Trigger::DriveRemoved => {
            let now: Vec<String> = m?.mounts.iter().filter(|d| d.removable).map(|d| d.mount_point.clone()).collect();
            let gone: Vec<String> = mem.removable.iter().filter(|x| !now.contains(x)).cloned().collect();
            mem.removable = now;
            (!gone.is_empty()).then(|| format!("removed: {}", gone.join(", ")))
        }
        Trigger::ProcessMissing { name } => {
            let running = std::fs::read_dir("/proc").ok()?.flatten().any(|e| std::fs::read_to_string(e.path().join("comm")).map(|c| c.trim() == name.trim()).unwrap_or(false));
            (!running).then(|| format!("{name} is not running"))
        }
        Trigger::Interval { minutes } => since_last.is_none_or(|t| t >= *minutes as i64 * 60_000).then(|| format!("every {minutes} min")),
        Trigger::Daily { time } => {
            let (h, mi) = parse_hm(time)?;
            let (ch, cm) = local_hm();
            // Fire once in the minute window after the time, if it hasn't run in the last 23 h.
            let after = ch * 60 + cm >= h * 60 + mi && ch * 60 + cm < h * 60 + mi + 30;
            (after && since_last.is_none_or(|t| t > 23 * 3600 * 1000)).then(|| format!("daily at {time}"))
        }
    }
}

fn run_action(app: &AppHandle, rule: &Rule, why: &str) -> AppResult<String> {
    let db = app.state::<Db>();
    match &rule.action {
        Action::Notify { message } => {
            let body = if message.is_empty() { why.to_string() } else { format!("{message} ({why})") };
            send_notification(app, &rule.name, &body, "automation");
            Ok("notification shown".into())
        }
        Action::RunBackup { job_id } => crate::backup::run_action(&db, *job_id, "backup", None, None).map(|(s, _)| s),
        Action::RunCommand { command } => {
            let parts = shlex::split(command).ok_or_else(|| AppError::InvalidInput("bad command".into()))?;
            let args: Vec<&str> = parts[1..].iter().map(String::as_str).collect();
            let o = exec::run(&parts[0], &args, Duration::from_secs(600))?;
            let out = format!("exit {:?}\n{}{}", o.status, o.stdout, o.stderr);
            if o.ok() { Ok(out) } else { Err(AppError::Other(out)) }
        }
        Action::WriteReport => {
            let dir = std::path::PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("Documents/Deck reports");
            std::fs::create_dir_all(&dir)?;
            let m = app.state::<Arc<Monitor>>().latest();
            let health = crate::logs::health(&app.state::<Arc<Monitor>>().history());
            let mut text = format!("Deck system report\n{}\n\n", exec::run_ok("date", &[], exec::SHORT).unwrap_or_default().trim());
            if let Some(m) = m {
                text += &format!("CPU {:.0}%  load {:?}\nMemory {} of {} bytes used\n", m.cpu.usage, m.cpu.load, m.memory.used, m.memory.total);
                for d in &m.mounts {
                    text += &format!("{}: {} of {} bytes free\n", d.mount_point, d.available, d.total);
                }
            }
            text += "\nHealth\n";
            for f in health {
                text += &format!("[{}] {}\n", f.severity, f.title);
            }
            let path = dir.join(format!("report-{}.txt", exec::run_ok("date", &["+%Y-%m-%d_%H-%M"], exec::SHORT).unwrap_or_default().trim()));
            std::fs::write(&path, text)?;
            Ok(format!("saved {}", path.display()))
        }
        Action::ClearCache { category } => crate::cleanup::clean(category).map(|b| format!("freed {b} bytes")),
        Action::SyncFolder { source, destination } => {
            let src = format!("{}/", crate::filesystem::checked(source)?.display());
            let dst = format!("{}/", crate::filesystem::checked(destination)?.display());
            std::fs::create_dir_all(&dst)?;
            exec::run_ok("rsync", &["-a", "--stats", &src, &dst], Duration::from_secs(3600)).map(|o| o.lines().rev().take(4).collect::<Vec<_>>().join("\n"))
        }
    }
}

pub fn execute(app: &AppHandle, rule: &Rule, why: &str) -> AppResult<String> {
    let r = run_action(app, rule, why);
    let db = app.state::<Db>();
    let (status, detail) = match &r {
        Ok(s) => ("ok", format!("{why}: {s}")),
        Err(e) => ("failed", format!("{why}: {e}")),
    };
    let _ = db.log_rule(rule.id, status, &detail);
    let mut updated = rule.clone();
    updated.last_run = Some(now_ms());
    let _ = db.save_rule(&updated);
    let _ = app.emit("automation-run", ());
    r
}

/// Default alerts on first start: visible in Automation, and easy to disable.
pub fn seed_defaults(db: &Db) {
    if db.setting("automationsSeeded").ok().flatten().is_some() {
        return;
    }
    let defaults = [
        Rule { id: 0, name: "Low disk space on /".into(), enabled: true, trigger: Trigger::StorageBelow { mount: "/".into(), percent: 10.0 }, action: Action::Notify { message: "Free up space in Deck → Cleanup".into() }, cooldown_minutes: 360, last_run: None },
        Rule { id: 0, name: "CPU is overheating".into(), enabled: true, trigger: Trigger::CpuTempAbove { celsius: 90.0 }, action: Action::Notify { message: String::new() }, cooldown_minutes: 30, last_run: None },
        Rule { id: 0, name: "A service failed".into(), enabled: true, trigger: Trigger::ServiceFailed { unit: None }, action: Action::Notify { message: "See Deck → Services".into() }, cooldown_minutes: 240, last_run: None },
    ];
    for r in defaults {
        let _ = db.save_rule(&r);
    }
    let _ = db.set_setting("automationsSeeded", &serde_json::json!(true));
}

/// The scheduler: evaluates enabled rules every 30 s, and runs backups that are due.
pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("deck-automation".into())
        .spawn(move || {
            let mut mem = Memory::default();
            // Let the monitor collect a few samples first.
            std::thread::sleep(Duration::from_secs(20));
            loop {
                let db = app.state::<Db>();
                let monitor = app.state::<Arc<Monitor>>();
                let latest = monitor.latest();
                let history = monitor.history();
                for rule in db.rules().unwrap_or_default().into_iter().filter(|r| r.enabled) {
                    let cooling = rule.last_run.is_some_and(|t| now_ms() - t < rule.cooldown_minutes as i64 * 60_000);
                    let schedule = matches!(rule.trigger, Trigger::Interval { .. } | Trigger::Daily { .. });
                    if cooling && !schedule {
                        // Keep removable-drive tracking current even while cooling down.
                        if matches!(rule.trigger, Trigger::DriveRemoved) {
                            check(&rule, latest.as_ref(), &history, &mut mem);
                        }
                        continue;
                    }
                    if let Some(why) = check(&rule, latest.as_ref(), &history, &mut mem) {
                        let _ = execute(&app, &rule, &why);
                    }
                }
                for job in crate::backup::due_jobs(&db) {
                    let r = crate::backup::run_action(&db, job.id, "backup", None, None);
                    let (title, body) = match &r {
                        Ok(_) => (format!("Backup “{}” finished", job.name), "Scheduled backup completed.".to_string()),
                        Err(e) => (format!("Backup “{}” failed", job.name), e.to_string()),
                    };
                    send_notification(&app, &title, &body, "backup");
                }
                std::thread::sleep(Duration::from_secs(30));
            }
        })
        .expect("failed to start automation thread");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_roundtrip_and_validate() {
        let db = Db::in_memory().unwrap();
        let r = Rule { id: 0, name: "x".into(), enabled: true, trigger: Trigger::Interval { minutes: 5 }, action: Action::RunCommand { command: "echo 'a b'".into() }, cooldown_minutes: 0, last_run: None };
        assert!(validate(&r).is_ok());
        let id = db.save_rule(&r).unwrap();
        assert_eq!(db.rules().unwrap()[0].id, id);
        let bad = Rule { action: Action::RunCommand { command: "echo 'a".into() }, ..r.clone() };
        assert!(validate(&bad).is_err());
        let mut mem = Memory::default();
        assert!(check(&r, None, &[], &mut mem).is_some());
        assert_eq!(parse_hm("07:30"), Some((7, 30)));
        assert!(parse_hm("25:00").is_none());
        seed_defaults(&db);
        assert_eq!(db.rules().unwrap().len(), 4);
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};

#[tauri::command]
pub fn auto_list(app: AppHandle) -> AppResult<(Vec<Rule>, Vec<RuleRun>)> {
    let db = app.state::<Db>();
    Ok((db.rules()?, db.rule_runs(200)?))
}

#[tauri::command]
pub fn auto_save(app: AppHandle, rule: Rule) -> AppResult<i64> {
    validate(&rule)?;
    let r = app.state::<Db>().save_rule(&rule);
    record_in(&app, "automation", if rule.id > 0 { "update rule" } else { "create rule" }, &rule.name, &r);
    r
}

#[tauri::command]
pub fn auto_delete(app: AppHandle, id: i64) -> AppResult<()> {
    let r = app.state::<Db>().delete_rule(id);
    record_in(&app, "automation", "delete rule", &id.to_string(), &r);
    r
}

/// Run a rule's action now, ignoring its trigger (for testing a rule).
#[tauri::command]
pub async fn auto_run_now(app: AppHandle, id: i64) -> AppResult<String> {
    blocking(move || {
        let rule = app.state::<Db>().rules()?.into_iter().find(|r| r.id == id).ok_or_else(|| AppError::InvalidInput("rule not found".into()))?;
        execute(&app, &rule, "run manually")
    })
    .await
}

#[tauri::command]
pub fn notifications_list(app: AppHandle) -> AppResult<Vec<Notification>> {
    app.state::<Db>().notifications()
}

#[tauri::command]
pub fn notifications_mark_read(app: AppHandle) -> AppResult<()> {
    app.state::<Db>().conn().execute("UPDATE notifications SET read = 1", [])?;
    Ok(())
}

#[tauri::command]
pub fn notifications_clear(app: AppHandle) -> AppResult<()> {
    app.state::<Db>().conn().execute("DELETE FROM notifications", [])?;
    Ok(())
}

#[tauri::command]
pub fn notifications_test(app: AppHandle) {
    send_notification(&app, "Deck notifications work", "This is a test notification.", "settings");
}
