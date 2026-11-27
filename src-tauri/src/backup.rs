//! Backups through established tools: restic and BorgBackup for files, Timeshift for system
//! snapshots. Deck stores job definitions and run history in SQLite; repository passwords are
//! never stored in plaintext (asked for each run, or kept in the desktop keyring via secret-tool).

use std::path::PathBuf;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: i64,
    pub name: String,
    /// "restic" or "borg"
    pub tool: String,
    pub repository: String,
    pub sources: Vec<String>,
    pub excludes: Vec<String>,
    /// "manual", "daily" or "weekly"
    pub schedule: String,
    pub keep_daily: u32,
    pub keep_weekly: u32,
    pub keep_monthly: u32,
    pub last_run: Option<i64>,
    pub last_status: Option<String>,
    /// Password kept in the keyring (secret-tool), so scheduled runs can work unattended.
    pub keyring: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: i64,
    pub job_id: i64,
    pub action: String,
    pub started: i64,
    pub finished: Option<i64>,
    pub status: String,
    pub output: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tools {
    pub restic: Option<String>,
    pub borg: Option<String>,
    pub timeshift: Option<String>,
    pub secret_tool: bool,
}

pub fn tools() -> Tools {
    let ver = |t: &str| crate::environment::which(t).and_then(|_| exec::run(t, &["--version"], exec::SHORT).ok()).map(|o| o.stdout.lines().next().unwrap_or("").to_string());
    Tools { restic: ver("restic"), borg: ver("borg"), timeshift: crate::environment::which("timeshift").map(|p| p.to_string_lossy().into_owned()), secret_tool: crate::environment::which("secret-tool").is_some() }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn validate(job: &Job) -> AppResult<()> {
    if job.name.trim().is_empty() || job.name.len() > 100 {
        return Err(AppError::InvalidInput("give the backup a name".into()));
    }
    if !matches!(job.tool.as_str(), "restic" | "borg") {
        return Err(AppError::InvalidInput("choose restic or BorgBackup".into()));
    }
    if !matches!(job.schedule.as_str(), "manual" | "daily" | "weekly") {
        return Err(AppError::InvalidInput("unknown schedule".into()));
    }
    // Local repositories only for now: an absolute path, e.g. on an external drive.
    let repo = crate::filesystem::checked(&job.repository)?;
    if repo.parent().is_some_and(|p| !p.exists()) {
        return Err(AppError::InvalidInput(format!("{} does not exist; is the drive mounted?", repo.parent().unwrap().display())));
    }
    if job.sources.is_empty() {
        return Err(AppError::InvalidInput("add at least one folder to back up".into()));
    }
    for s in &job.sources {
        let p = crate::filesystem::checked(s)?;
        if !p.exists() {
            return Err(AppError::InvalidInput(format!("{s} does not exist")));
        }
        if repo.starts_with(&p) {
            return Err(AppError::InvalidInput(format!("the repository is inside {s}; it would back itself up")));
        }
    }
    for e in &job.excludes {
        if e.contains('\n') || e.starts_with('-') {
            return Err(AppError::InvalidInput(format!("invalid exclude pattern {e}")));
        }
    }
    Ok(())
}

impl Db {
    pub fn backup_jobs(&self) -> AppResult<Vec<Job>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT id, json FROM backup_jobs ORDER BY id")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, json) = row?;
            if let Ok(mut j) = serde_json::from_str::<Job>(&json) {
                j.id = id;
                out.push(j);
            }
        }
        Ok(out)
    }

    pub fn save_backup_job(&self, job: &Job) -> AppResult<i64> {
        let conn = self.conn();
        if job.id > 0 {
            conn.execute("UPDATE backup_jobs SET json = ?1 WHERE id = ?2", params![serde_json::to_string(job)?, job.id])?;
            Ok(job.id)
        } else {
            conn.execute("INSERT INTO backup_jobs (json) VALUES (?1)", params![serde_json::to_string(job)?])?;
            Ok(conn.last_insert_rowid())
        }
    }

    pub fn delete_backup_job(&self, id: i64) -> AppResult<()> {
        self.conn().execute("DELETE FROM backup_jobs WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn backup_job(&self, id: i64) -> AppResult<Job> {
        let json: Option<String> = self.conn().query_row("SELECT json FROM backup_jobs WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        let mut j: Job = serde_json::from_str(&json.ok_or_else(|| AppError::InvalidInput("backup job not found".into()))?)?;
        j.id = id;
        Ok(j)
    }

    pub fn start_run(&self, job_id: i64, action: &str) -> AppResult<i64> {
        let conn = self.conn();
        conn.execute("INSERT INTO backup_runs (job_id, action, started, status, output) VALUES (?1, ?2, ?3, 'running', '')", params![job_id, action, now_ms()])?;
        Ok(conn.last_insert_rowid())
    }

    pub fn finish_run(&self, run: i64, status: &str, output: &str) -> AppResult<()> {
        // Keep the end of long outputs; that is where tools print their summary and errors.
        let tail: String = output.chars().rev().take(20_000).collect::<Vec<_>>().into_iter().rev().collect();
        self.conn().execute("UPDATE backup_runs SET finished = ?1, status = ?2, output = ?3 WHERE id = ?4", params![now_ms(), status, tail, run])?;
        Ok(())
    }

    pub fn backup_runs(&self, limit: u32) -> AppResult<Vec<Run>> {
        let conn = self.conn();
        let mut st = conn.prepare("SELECT id, job_id, action, started, finished, status, output FROM backup_runs ORDER BY started DESC LIMIT ?1")?;
        let rows = st.query_map([limit], |r| Ok(Run { id: r.get(0)?, job_id: r.get(1)?, action: r.get(2)?, started: r.get(3)?, finished: r.get(4)?, status: r.get(5)?, output: r.get(6)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

// ---------------------------------------------------------------------------------------------
// Passwords

fn keyring_lookup(job: i64) -> Option<String> {
    let o = exec::run("secret-tool", &["lookup", "application", "deck", "backup-job", &job.to_string()], exec::SHORT).ok()?;
    o.ok().then(|| o.stdout.trim_end_matches('\n').to_string()).filter(|s| !s.is_empty())
}

pub fn keyring_store(job: i64, name: &str, password: &str) -> AppResult<()> {
    let o = exec::run_full("secret-tool", &["store", &format!("--label=Deck backup: {name}"), "application", "deck", "backup-job", &job.to_string()], &[], None, Some(password.as_bytes()), exec::LONG)?;
    if o.ok() { Ok(()) } else { Err(AppError::Other(format!("could not save to the keyring: {}", o.stderr.trim()))) }
}

pub fn keyring_clear(job: i64) {
    let _ = exec::run("secret-tool", &["clear", "application", "deck", "backup-job", &job.to_string()], exec::SHORT);
}

fn password_for(job: &Job, given: Option<String>) -> AppResult<String> {
    if let Some(p) = given.filter(|p| !p.is_empty()) {
        return Ok(p);
    }
    if job.keyring {
        if let Some(p) = keyring_lookup(job.id) {
            return Ok(p);
        }
    }
    Err(AppError::InvalidInput("the repository password is needed".into()))
}

// ---------------------------------------------------------------------------------------------
// Running the tools

fn run_tool(job: &Job, password: &str, args: &[String], cwd: Option<&std::path::Path>, timeout: std::time::Duration) -> AppResult<exec::Output> {
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    // The password goes in the child's environment only, never on its command line.
    let env: Vec<(&str, &str)> = if job.tool == "restic" { vec![("RESTIC_REPOSITORY", job.repository.as_str()), ("RESTIC_PASSWORD", password), ("RESTIC_PROGRESS_FPS", "0")] } else { vec![("BORG_PASSPHRASE", password), ("BORG_RELOCATED_REPO_ACCESS_IS_OK", "no"), ("BORG_UNKNOWN_UNENCRYPTED_REPO_ACCESS_IS_OK", "no")] };
    exec::run_full(&job.tool, &a, &env, cwd, None, timeout)
}

fn args(job: &Job, action: &str, extra: Option<&str>) -> AppResult<Vec<String>> {
    let s = |x: &str| x.to_string();
    let repo = job.repository.clone();
    Ok(match (job.tool.as_str(), action) {
        ("restic", "init") => vec![s("init")],
        ("restic", "backup") => {
            let mut a = vec![s("backup"), s("--compression"), s("auto"), s("--tag"), s("deck")];
            for e in &job.excludes {
                a.extend([s("--exclude"), e.clone()]);
            }
            a.extend(job.sources.iter().cloned());
            a
        }
        ("restic", "list") => vec![s("snapshots"), s("--json")],
        ("restic", "check") => vec![s("check")],
        ("restic", "prune") => vec![s("forget"), s("--prune"), s("--keep-daily"), job.keep_daily.to_string(), s("--keep-weekly"), job.keep_weekly.to_string(), s("--keep-monthly"), job.keep_monthly.to_string()],
        ("restic", "restore") => {
            let snap = extra.ok_or_else(|| AppError::InvalidInput("snapshot missing".into()))?;
            vec![s("restore"), snap.to_string(), s("--target"), s(".")]
        }
        ("borg", "init") => vec![s("init"), s("--encryption=repokey-blake2"), repo],
        ("borg", "backup") => {
            let mut a = vec![s("create"), s("--compression"), s("zstd,6"), s("--stats"), format!("{repo}::deck-{{now:%Y-%m-%dT%H:%M:%S}}")];
            for e in &job.excludes {
                a.extend([s("--exclude"), e.clone()]);
            }
            a.extend(job.sources.iter().cloned());
            a
        }
        ("borg", "list") => vec![s("list"), s("--json"), repo],
        ("borg", "check") => vec![s("check"), repo],
        ("borg", "prune") => vec![s("prune"), s("--keep-daily"), job.keep_daily.to_string(), s("--keep-weekly"), job.keep_weekly.to_string(), s("--keep-monthly"), job.keep_monthly.to_string(), repo],
        ("borg", "restore") => {
            let archive = extra.ok_or_else(|| AppError::InvalidInput("archive missing".into()))?;
            vec![s("extract"), format!("{repo}::{archive}")]
        }
        _ => return Err(AppError::InvalidInput("unknown backup action".into())),
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub time: String,
    pub paths: Vec<String>,
    pub hostname: Option<String>,
}

fn parse_snapshots(tool: &str, json: &str) -> Vec<Snapshot> {
    let v: Value = serde_json::from_str(json).unwrap_or(Value::Null);
    if tool == "restic" {
        v.as_array().map(|a| a.iter().map(|x| Snapshot { id: x["short_id"].as_str().or(x["id"].as_str()).unwrap_or("").into(), time: x["time"].as_str().unwrap_or("").into(), paths: x["paths"].as_array().map(|p| p.iter().filter_map(|y| y.as_str().map(String::from)).collect()).unwrap_or_default(), hostname: x["hostname"].as_str().map(String::from) }).collect()).unwrap_or_default()
    } else {
        v["archives"].as_array().map(|a| a.iter().map(|x| Snapshot { id: x["name"].as_str().or(x["archive"].as_str()).unwrap_or("").into(), time: x["time"].as_str().or(x["start"].as_str()).unwrap_or("").into(), paths: vec![], hostname: None }).collect()).unwrap_or_default()
    }
}

/// Run an action for a job and record it in the history.
pub fn run_action(db: &Db, job_id: i64, action: &str, password: Option<String>, extra: Option<String>) -> AppResult<(String, Option<Vec<Snapshot>>)> {
    let job = db.backup_job(job_id)?;
    let pw = password_for(&job, password)?;
    let a = args(&job, action, extra.as_deref())?;
    // Restores go into a new folder in Downloads; nothing existing is overwritten.
    let target = if action == "restore" {
        let d = PathBuf::from(std::env::var("HOME").unwrap_or_default()).join("Downloads").join(format!("Deck restore {} {}", job.name, chrono_like_now()));
        std::fs::create_dir_all(&d)?;
        Some(d)
    } else {
        None
    };
    let run = if action == "list" { None } else { Some(db.start_run(job_id, action)?) };
    let r = run_tool(&job, &pw, &a, target.as_deref(), exec::VERY_LONG);
    let (status, out) = match &r {
        // restic exits 3 when some files could not be read but the snapshot was saved.
        Ok(o) if o.ok() || (job.tool == "restic" && action == "backup" && o.status == Some(3)) => (if o.ok() { "success" } else { "warning" }, format!("{}{}", o.stdout, o.stderr)),
        Ok(o) if job.tool == "borg" && o.status == Some(1) => ("warning", format!("{}{}", o.stdout, o.stderr)),
        Ok(o) => ("failed", format!("{}{}", o.stdout, o.stderr)),
        Err(e) => ("failed", e.to_string()),
    };
    if let Some(run) = run {
        db.finish_run(run, status, &out)?;
    }
    if action == "backup" {
        let mut j = job.clone();
        j.last_run = Some(now_ms());
        j.last_status = Some(status.into());
        db.save_backup_job(&j)?;
    }
    if status == "failed" {
        let last = out.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("the command failed").to_string();
        return Err(AppError::Other(last));
    }
    let snaps = (action == "list").then(|| parse_snapshots(&job.tool, r.map(|o| o.stdout).as_deref().unwrap_or("")));
    let mut summary = out.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    if let Some(t) = target {
        summary = format!("Restored into {}\n{summary}", t.display());
    }
    Ok((summary, snaps))
}

fn chrono_like_now() -> String {
    // YYYY-MM-DD HH-MM from the system clock without pulling in a date crate.
    exec::run_ok("date", &["+%Y-%m-%d %H-%M"], exec::SHORT).map(|s| s.trim().to_string()).unwrap_or_else(|_| now_ms().to_string())
}

/// Jobs whose schedule says they are due (used by the automation scheduler).
pub fn due_jobs(db: &Db) -> Vec<Job> {
    let day = 24 * 3600 * 1000;
    db.backup_jobs()
        .unwrap_or_default()
        .into_iter()
        .filter(|j| j.keyring)
        .filter(|j| match j.schedule.as_str() {
            "daily" => j.last_run.is_none_or(|t| now_ms() - t >= day),
            "weekly" => j.last_run.is_none_or(|t| now_ms() - t >= 7 * day),
            _ => false,
        })
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Timeshift

pub fn timeshift_list() -> AppResult<String> {
    exec::privileged("timeshift", &["--list", "--scripted"], exec::LONG)
}

pub fn timeshift_create(comment: &str) -> AppResult<String> {
    if comment.len() > 100 || comment.contains(['\n', '"']) {
        return Err(AppError::InvalidInput("comment must be one short line".into()));
    }
    exec::privileged("timeshift", &["--create", "--scripted", "--comments", if comment.is_empty() { "Created with Deck" } else { comment }], exec::VERY_LONG)
}

pub fn timeshift_delete(name: &str) -> AppResult<String> {
    if !name.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '_') || name.is_empty() {
        return Err(AppError::InvalidInput("invalid snapshot name".into()));
    }
    exec::privileged("timeshift", &["--delete", "--snapshot", name, "--scripted"], exec::LONG)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(tool: &str) -> Job {
        Job { id: 1, name: "Docs".into(), tool: tool.into(), repository: "/media/usb/repo".into(), sources: vec!["/home/u/Documents".into()], excludes: vec!["*.tmp".into()], schedule: "daily".into(), keep_daily: 7, keep_weekly: 4, keep_monthly: 6, last_run: None, last_status: None, keyring: false }
    }

    #[test]
    fn builds_arguments() {
        let r = args(&job("restic"), "backup", None).unwrap();
        assert_eq!(r[0], "backup");
        assert!(r.windows(2).any(|w| w[0] == "--exclude" && w[1] == "*.tmp"));
        assert_eq!(r.last().unwrap(), "/home/u/Documents");
        let b = args(&job("borg"), "backup", None).unwrap();
        assert!(b[4].starts_with("/media/usb/repo::deck-"));
        assert_eq!(args(&job("borg"), "prune", None).unwrap().last().unwrap(), "/media/usb/repo");
        assert!(args(&job("restic"), "restore", None).is_err());
    }

    #[test]
    fn parses_snapshot_lists() {
        let r = parse_snapshots("restic", r#"[{"id":"abc","short_id":"ab","time":"2026-11-27T10:00:00Z","paths":["/home"],"hostname":"h"}]"#);
        assert_eq!(r[0].id, "ab");
        assert_eq!(r[0].paths, vec!["/home"]);
        let b = parse_snapshots("borg", r#"{"archives":[{"name":"deck-2026","time":"2026-11-27T10:00:00"}]}"#);
        assert_eq!(b[0].id, "deck-2026");
    }

    #[test]
    fn stores_jobs_and_runs() {
        let db = Db::in_memory().unwrap();
        let id = db.save_backup_job(&Job { id: 0, ..job("restic") }).unwrap();
        assert_eq!(db.backup_jobs().unwrap()[0].id, id);
        let run = db.start_run(id, "backup").unwrap();
        db.finish_run(run, "success", "done").unwrap();
        assert_eq!(db.backup_runs(10).unwrap()[0].status, "success");
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn backup_overview(app: AppHandle) -> AppResult<(Tools, Vec<Job>, Vec<Run>)> {
    blocking(move || {
        let db = app.state::<Db>();
        Ok((tools(), db.backup_jobs()?, db.backup_runs(50)?))
    })
    .await
}

#[tauri::command]
pub async fn backup_save_job(app: AppHandle, job: Job, password: Option<String>, remember: bool) -> AppResult<i64> {
    blocking(move || {
        validate(&job)?;
        let db = app.state::<Db>();
        let mut j = job.clone();
        j.keyring = remember && crate::environment::which("secret-tool").is_some();
        let id = db.save_backup_job(&j)?;
        if let Some(p) = password.filter(|p| !p.is_empty()) {
            if j.keyring {
                keyring_store(id, &j.name, &p)?;
            }
        } else if !remember {
            keyring_clear(id);
        }
        Ok(id)
    })
    .await
}

#[tauri::command]
pub async fn backup_delete_job(app: AppHandle, id: i64) -> AppResult<()> {
    let a = app.clone();
    let r = blocking(move || {
        keyring_clear(id);
        a.state::<Db>().delete_backup_job(id)
    })
    .await;
    record_in(&app, "backup", "delete job", &id.to_string(), &r);
    r
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    summary: String,
    snapshots: Option<Vec<Snapshot>>,
}

#[tauri::command]
pub async fn backup_run(app: AppHandle, job_id: i64, action: String, password: Option<String>, extra: Option<String>) -> AppResult<ActionResult> {
    let a = app.clone();
    let act = action.clone();
    let r = blocking(move || run_action(&a.state::<Db>(), job_id, &action, password, extra).map(|(summary, snapshots)| ActionResult { summary, snapshots })).await;
    if act != "list" {
        record_in(&app, "backup", &act, &format!("job {job_id}"), &r);
    }
    r
}

#[tauri::command]
pub async fn timeshift_snapshots() -> AppResult<String> {
    blocking(timeshift_list).await
}

#[tauri::command]
pub async fn timeshift_action(app: AppHandle, action: String, value: String) -> AppResult<String> {
    let target = format!("{action} {value}");
    let r = blocking(move || match action.as_str() {
        "create" => timeshift_create(&value),
        "delete" => timeshift_delete(&value),
        _ => Err(AppError::InvalidInput("unknown action".into())),
    })
    .await;
    record_in(&app, "backup", "timeshift", &target, &r);
    r
}
