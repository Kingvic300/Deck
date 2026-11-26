//! systemd services, timers, boot analysis, and startup entries (XDG autostart and cron).

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::sysfs::list_dir;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Service {
    pub unit: String,
    pub description: String,
    pub load: String,
    pub active: String,
    pub sub: String,
    /// enabled, disabled, static, masked, … from list-unit-files.
    pub enabled: Option<String>,
    pub user: bool,
}

fn checked_unit(unit: &str) -> AppResult<&str> {
    let ok = !unit.is_empty() && unit.len() < 256 && !unit.starts_with('-') && unit.chars().all(|c| c.is_ascii_alphanumeric() || "@._-:\\".contains(c)) && (unit.ends_with(".service") || unit.ends_with(".timer") || unit.ends_with(".socket"));
    if ok {
        Ok(unit)
    } else {
        Err(AppError::InvalidInput(format!("invalid unit name `{unit}`")))
    }
}

fn systemctl_json(user: bool, args: &[&str]) -> AppResult<Value> {
    let mut a: Vec<&str> = if user { vec!["--user"] } else { vec![] };
    a.extend_from_slice(args);
    a.extend(["--output=json", "--no-pager"]);
    Ok(serde_json::from_str(&exec::run_ok("systemctl", &a, exec::LONG)?)?)
}

pub fn list(user: bool) -> AppResult<Vec<Service>> {
    let units = systemctl_json(user, &["list-units", "--type=service", "--all"])?;
    let files = systemctl_json(user, &["list-unit-files", "--type=service"])?;
    let state = |name: &str| files.as_array().and_then(|a| a.iter().find(|f| f["unit_file"].as_str() == Some(name))).and_then(|f| f["state"].as_str()).map(String::from);
    let mut out: Vec<Service> = units
        .as_array()
        .map(|a| {
            a.iter()
                .map(|u| {
                    let unit = u["unit"].as_str().unwrap_or("").to_string();
                    Service { enabled: state(&unit), description: u["description"].as_str().unwrap_or("").into(), load: u["load"].as_str().unwrap_or("").into(), active: u["active"].as_str().unwrap_or("").into(), sub: u["sub"].as_str().unwrap_or("").into(), unit, user }
                })
                .collect()
        })
        .unwrap_or_default();
    // Installed but never loaded (disabled) services are missing from list-units.
    if let Some(a) = files.as_array() {
        for f in a {
            let name = f["unit_file"].as_str().unwrap_or("");
            if !name.contains('@') && !out.iter().any(|s| s.unit == name) {
                out.push(Service { unit: name.into(), description: String::new(), load: "not-loaded".into(), active: "inactive".into(), sub: "dead".into(), enabled: f["state"].as_str().map(String::from), user });
            }
        }
    }
    out.sort_by(|a, b| a.unit.cmp(&b.unit));
    Ok(out)
}

/// start, stop, restart, enable, disable. System units go through Polkit; user units don't need it.
pub fn action(unit: &str, verb: &str, user: bool) -> AppResult<()> {
    let unit = checked_unit(unit)?;
    if !matches!(verb, "start" | "stop" | "restart" | "enable" | "disable" | "reload") {
        return Err(AppError::InvalidInput("unknown action".into()));
    }
    if user {
        exec::run_ok("systemctl", &["--user", verb, unit], exec::LONG)?;
    } else {
        exec::privileged("systemctl", &[verb, unit], exec::LONG)?;
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceDetails {
    pub status: String,
    pub properties: Vec<(String, String)>,
    pub requires: Vec<String>,
    pub required_by: Vec<String>,
    pub logs: String,
}

pub fn details(unit: &str, user: bool) -> AppResult<ServiceDetails> {
    let unit = checked_unit(unit)?;
    let u: &[&str] = if user { &["--user"] } else { &[] };
    let with = |extra: &[&str]| -> Vec<String> { u.iter().chain(extra.iter()).map(|s| s.to_string()).collect() };
    let run = |args: Vec<String>| exec::run("systemctl", &args.iter().map(String::as_str).collect::<Vec<_>>(), exec::SHORT).map(|o| o.stdout).unwrap_or_default();
    let status = run(with(&["status", "--no-pager", "--lines=0", unit]));
    let props = run(with(&["show", unit, "--property=Id,Description,FragmentPath,ExecStart,MainPID,ActiveEnterTimestamp,Restart,User,MemoryCurrent,CPUUsageNSec,TasksCurrent,UnitFileState,Type,WantedBy"]));
    let deps = |rev: bool| -> Vec<String> {
        let mut a = with(&["list-dependencies", "--plain", "--no-pager", unit]);
        if rev {
            a.insert(a.len() - 1, "--reverse".into());
        }
        run(a).lines().skip(1).map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).take(80).collect()
    };
    let mut j = vec!["--no-pager", "-n", "150", "-o", "short-iso"];
    if user {
        j.extend(["--user-unit", unit]);
    } else {
        j.extend(["-u", unit]);
    }
    let logs = exec::run("journalctl", &j, exec::SHORT).map(|o| o.stdout).unwrap_or_default();
    Ok(ServiceDetails {
        status,
        properties: props.lines().filter_map(|l| l.split_once('=')).filter(|(_, v)| !v.is_empty() && *v != "[not set]").map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        requires: deps(false),
        required_by: deps(true),
        logs,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timer {
    pub unit: String,
    pub activates: String,
    pub next: Option<u64>,
    pub last: Option<u64>,
}

pub fn timers(user: bool) -> AppResult<Vec<Timer>> {
    let v = systemctl_json(user, &["list-timers", "--all"])?;
    // Times are microseconds since the epoch; 0 or null when unknown.
    let t = |x: &Value| x.as_u64().filter(|n| *n > 0).map(|n| n / 1000);
    Ok(v.as_array()
        .map(|a| a.iter().map(|x| Timer { unit: x["unit"].as_str().unwrap_or("").into(), activates: x["activates"].as_str().unwrap_or("").into(), next: t(&x["next"]), last: t(&x["last"]) }).collect())
        .unwrap_or_default())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Boot {
    pub summary: String,
    pub default_target: String,
    pub blame: Vec<(String, f64)>,
    pub critical_chain: String,
}

fn parse_secs(s: &str) -> Option<f64> {
    // "1min 2.345s", "812ms", "3.100s"
    let mut total = 0.0;
    for part in s.split_whitespace() {
        let (num, unit): (String, String) = part.chars().partition(|c| c.is_ascii_digit() || *c == '.');
        let n: f64 = num.parse().ok()?;
        total += match unit.as_str() {
            "ms" => n / 1000.0,
            "s" => n,
            "min" => n * 60.0,
            "us" | "µs" => n / 1e6,
            "h" => n * 3600.0,
            _ => return None,
        };
    }
    Some(total)
}

pub fn boot() -> AppResult<Boot> {
    let summary = exec::run("systemd-analyze", &["time"], exec::LONG).map(|o| o.stdout.trim().to_string()).unwrap_or_default();
    let blame_out = exec::run("systemd-analyze", &["blame", "--no-pager"], exec::LONG).map(|o| o.stdout).unwrap_or_default();
    let blame = blame_out
        .lines()
        .filter_map(|l| {
            let l = l.trim();
            let i = l.rfind(' ')?;
            Some((l[i + 1..].to_string(), parse_secs(&l[..i])?))
        })
        .take(40)
        .collect();
    Ok(Boot {
        summary,
        default_target: exec::run_ok("systemctl", &["get-default"], exec::SHORT).map(|s| s.trim().to_string()).unwrap_or_default(),
        blame,
        critical_chain: exec::run("systemd-analyze", &["critical-chain", "--no-pager"], exec::LONG).map(|o| o.stdout).unwrap_or_default(),
    })
}

// ---------------------------------------------------------------------------------------------
// Startup applications (XDG autostart) and cron

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Autostart {
    pub id: String,
    pub name: String,
    pub exec: String,
    pub comment: Option<String>,
    pub enabled: bool,
    /// "user" (in ~/.config/autostart) or "system" (in /etc/xdg/autostart, possibly overridden).
    pub scope: &'static str,
    pub only_in: Option<String>,
    pub path: String,
}

fn user_autostart_dir() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".config/autostart")
}

fn parse_entry(text: &str) -> std::collections::HashMap<String, String> {
    let mut m = std::collections::HashMap::new();
    let mut in_entry = false;
    for l in text.lines() {
        let l = l.trim();
        if l.starts_with('[') {
            in_entry = l == "[Desktop Entry]";
        } else if in_entry {
            if let Some((k, v)) = l.split_once('=') {
                m.entry(k.trim().to_string()).or_insert(v.trim().to_string());
            }
        }
    }
    m
}

pub fn autostart() -> Vec<Autostart> {
    let user = user_autostart_dir();
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    let mut out: Vec<Autostart> = Vec::new();
    for (dir, scope) in [(user.clone(), "user"), (PathBuf::from("/etc/xdg/autostart"), "system")] {
        for p in list_dir(&dir) {
            if !p.extension().is_some_and(|e| e == "desktop") {
                continue;
            }
            let id = p.file_name().unwrap().to_string_lossy().into_owned();
            if out.iter().any(|a| a.id == id) {
                continue; // user copy overrides system entry
            }
            let Ok(text) = fs::read_to_string(&p) else { continue };
            let m = parse_entry(&text);
            let only_in = m.get("OnlyShowIn").cloned();
            // Skip entries meant for other desktops; they never start here.
            if let Some(o) = &only_in {
                if !desktop.is_empty() && !o.split(';').any(|d| !d.is_empty() && desktop.split(':').any(|x| x.eq_ignore_ascii_case(d))) {
                    continue;
                }
            }
            if m.get("NotShowIn").is_some_and(|o| o.split(';').any(|d| !d.is_empty() && desktop.split(':').any(|x| x.eq_ignore_ascii_case(d)))) {
                continue;
            }
            let enabled = m.get("Hidden").map(String::as_str) != Some("true") && m.get("X-GNOME-Autostart-enabled").map(String::as_str) != Some("false");
            out.push(Autostart { id, name: m.get("Name").cloned().unwrap_or_default(), exec: m.get("Exec").cloned().unwrap_or_default(), comment: m.get("Comment").cloned(), enabled, scope, only_in, path: p.to_string_lossy().into_owned() });
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

fn checked_id(id: &str) -> AppResult<&str> {
    if id.ends_with(".desktop") && !id.contains('/') && !id.starts_with('.') && id.len() < 200 {
        Ok(id)
    } else {
        Err(AppError::InvalidInput("invalid autostart id".into()))
    }
}

/// Enable or disable by writing a user copy with `Hidden=` set (works for XFCE, GNOME and KDE).
pub fn set_autostart(id: &str, enabled: bool) -> AppResult<()> {
    let id = checked_id(id)?;
    let dir = user_autostart_dir();
    fs::create_dir_all(&dir)?;
    let user_path = dir.join(id);
    let source = if user_path.exists() { user_path.clone() } else { PathBuf::from("/etc/xdg/autostart").join(id) };
    let text = fs::read_to_string(&source)?;
    let mut lines: Vec<String> = text.lines().filter(|l| !l.starts_with("Hidden=") && !l.starts_with("X-GNOME-Autostart-enabled=")).map(String::from).collect();
    let at = lines.iter().position(|l| l.trim() == "[Desktop Entry]").map(|i| i + 1).unwrap_or(lines.len());
    lines.insert(at, format!("Hidden={}", !enabled));
    lines.insert(at + 1, format!("X-GNOME-Autostart-enabled={enabled}"));
    fs::write(&user_path, lines.join("\n") + "\n")?;
    Ok(())
}

pub fn add_autostart(name: &str, command: &str) -> AppResult<String> {
    let name = name.trim();
    let command = command.trim();
    if name.is_empty() || command.is_empty() || name.len() > 100 || command.len() > 1000 || name.contains('\n') || command.contains('\n') {
        return Err(AppError::InvalidInput("enter a name and a command (one line each)".into()));
    }
    let slug: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let dir = user_autostart_dir();
    fs::create_dir_all(&dir)?;
    let mut path = dir.join(format!("{slug}.desktop"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("{slug}-{n}.desktop"));
        n += 1;
    }
    fs::write(&path, format!("[Desktop Entry]\nType=Application\nName={name}\nExec={command}\nX-GNOME-Autostart-enabled=true\nHidden=false\nComment=Added with Deck\n"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Remove a user autostart entry (system entries can only be disabled).
pub fn remove_autostart(id: &str) -> AppResult<()> {
    let p = user_autostart_dir().join(checked_id(id)?);
    if PathBuf::from("/etc/xdg/autostart").join(id).exists() {
        return Err(AppError::InvalidInput("this is a system entry; disable it instead".into()));
    }
    fs::remove_file(p)?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CronJob {
    pub source: String,
    pub schedule: String,
    pub user: Option<String>,
    pub command: String,
}

pub fn cron_jobs() -> Vec<CronJob> {
    let mut out = Vec::new();
    let parse = |text: &str, source: &str, has_user: bool, out: &mut Vec<CronJob>| {
        for l in text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            if l.split_whitespace().next().is_some_and(|w| w.contains('=')) {
                continue; // variable assignment
            }
            let f: Vec<&str> = l.split_whitespace().collect();
            let n = if f.first().is_some_and(|w| w.starts_with('@')) { 1 } else { 5 };
            if f.len() <= n + usize::from(has_user) {
                continue;
            }
            out.push(CronJob { source: source.into(), schedule: f[..n].join(" "), user: has_user.then(|| f[n].to_string()), command: f[n + usize::from(has_user)..].join(" ") });
        }
    };
    if let Ok(o) = exec::run("crontab", &["-l"], exec::SHORT) {
        parse(&o.stdout, "your crontab", false, &mut out);
    }
    if let Ok(t) = fs::read_to_string("/etc/crontab") {
        parse(&t, "/etc/crontab", true, &mut out);
    }
    for p in list_dir("/etc/cron.d") {
        if let Ok(t) = fs::read_to_string(&p) {
            parse(&t, &p.to_string_lossy(), true, &mut out);
        }
    }
    for (dir, sched) in [("/etc/cron.hourly", "hourly"), ("/etc/cron.daily", "daily"), ("/etc/cron.weekly", "weekly"), ("/etc/cron.monthly", "monthly")] {
        for p in list_dir(dir) {
            let n = p.file_name().unwrap().to_string_lossy().into_owned();
            if !n.starts_with('.') && n != "placeholder" {
                out.push(CronJob { source: dir.into(), schedule: sched.into(), user: Some("root".into()), command: p.to_string_lossy().into_owned() });
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_durations() {
        assert_eq!(super::parse_secs("812ms"), Some(0.812));
        assert_eq!(super::parse_secs("1min 2.5s"), Some(62.5));
        assert!(super::checked_unit("ssh.service").is_ok());
        assert!(super::checked_unit("--now").is_err());
        assert!(super::checked_unit("a;b.service").is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn svc_list(user: bool) -> AppResult<Vec<Service>> {
    blocking(move || list(user)).await
}

#[tauri::command]
pub async fn svc_action(app: AppHandle, unit: String, verb: String, user: bool) -> AppResult<()> {
    let target = format!("{}{unit}", if user { "user:" } else { "" });
    let v = verb.clone();
    let r = blocking(move || action(&unit, &verb, user)).await;
    record_in(&app, "services", &v, &target, &r);
    r
}

#[tauri::command]
pub async fn svc_details(unit: String, user: bool) -> AppResult<ServiceDetails> {
    blocking(move || details(&unit, user)).await
}

#[tauri::command]
pub async fn svc_timers(user: bool) -> AppResult<Vec<Timer>> {
    blocking(move || timers(user)).await
}

#[tauri::command]
pub async fn svc_boot() -> AppResult<Boot> {
    blocking(boot).await
}

#[tauri::command]
pub async fn startup_list() -> AppResult<(Vec<Autostart>, Vec<CronJob>)> {
    blocking(|| Ok((autostart(), cron_jobs()))).await
}

#[tauri::command]
pub async fn startup_set(app: AppHandle, id: String, enabled: bool) -> AppResult<()> {
    let target = id.clone();
    let r = blocking(move || set_autostart(&id, enabled)).await;
    record_in(&app, "startup", if enabled { "enable" } else { "disable" }, &target, &r);
    r
}

#[tauri::command]
pub async fn startup_add(app: AppHandle, name: String, command: String) -> AppResult<String> {
    let target = name.clone();
    let r = blocking(move || add_autostart(&name, &command)).await;
    record_in(&app, "startup", "add", &target, &r);
    r
}

#[tauri::command]
pub async fn startup_remove(app: AppHandle, id: String) -> AppResult<()> {
    let target = id.clone();
    let r = blocking(move || remove_autostart(&id)).await;
    record_in(&app, "startup", "remove", &target, &r);
    r
}
