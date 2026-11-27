//! Logs (systemd journal and readable log files), live streaming, and the system health checker
//! with diagnostic reports. Every health finding carries the evidence it is based on.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    /// Milliseconds since the epoch.
    pub at: i64,
    pub priority: u8,
    pub unit: Option<String>,
    pub identifier: Option<String>,
    pub pid: Option<String>,
    pub message: String,
}

#[derive(Debug, Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LogQuery {
    /// "all", "kernel", "auth", "boot"
    pub source: String,
    /// Highest priority number to include: 0 emerg … 7 debug.
    pub priority: Option<u8>,
    pub unit: Option<String>,
    pub grep: Option<String>,
    pub since: Option<String>,
    pub until: Option<String>,
    /// 0 = current boot, -1 = previous …
    pub boot: Option<i32>,
    pub limit: Option<u32>,
}

fn field(v: &Value, k: &str) -> Option<String> {
    match &v[k] {
        Value::String(s) => Some(s.clone()),
        // Non-UTF-8 messages arrive as byte arrays.
        Value::Array(a) => Some(String::from_utf8_lossy(&a.iter().filter_map(|b| b.as_u64().map(|x| x as u8)).collect::<Vec<_>>()).into_owned()),
        _ => None,
    }
}

pub fn parse_entry(line: &str) -> Option<LogEntry> {
    let v: Value = serde_json::from_str(line).ok()?;
    Some(LogEntry {
        at: field(&v, "__REALTIME_TIMESTAMP")?.parse::<i64>().ok()? / 1000,
        priority: field(&v, "PRIORITY").and_then(|p| p.parse().ok()).unwrap_or(6),
        unit: field(&v, "_SYSTEMD_UNIT").or_else(|| field(&v, "_SYSTEMD_USER_UNIT")),
        identifier: field(&v, "SYSLOG_IDENTIFIER").or_else(|| field(&v, "_COMM")),
        pid: field(&v, "_PID"),
        message: field(&v, "MESSAGE").unwrap_or_default(),
    })
}

/// A date for --since/--until: "2026-11-27 10:00", "today", "-2h", … (no spaces at the ends,
/// no option-like values).
fn checked_time(s: &str) -> AppResult<&str> {
    let ok = s.len() < 40 && !s.starts_with("--") && s.chars().all(|c| c.is_ascii_alphanumeric() || " :-+.".contains(c));
    if ok { Ok(s) } else { Err(AppError::InvalidInput(format!("invalid time `{s}`"))) }
}

fn args_for(q: &LogQuery, follow: bool) -> AppResult<Vec<String>> {
    let mut a: Vec<String> = vec!["-q".into(), "--no-pager".into(), "-o".into(), "json".into()];
    match q.source.as_str() {
        "kernel" => a.push("-k".into()),
        "auth" => a.extend(["SYSLOG_FACILITY=4".into(), "SYSLOG_FACILITY=10".into()]),
        "user" => a.push("--user".into()),
        _ => {}
    }
    if let Some(b) = q.boot {
        if !(-50..=0).contains(&b) {
            return Err(AppError::InvalidInput("invalid boot".into()));
        }
        a.extend(["-b".into(), b.to_string()]);
    }
    if let Some(p) = q.priority.filter(|p| *p < 7) {
        a.extend(["-p".into(), format!("0..{p}")]);
    }
    if let Some(u) = q.unit.as_deref().filter(|u| !u.is_empty()) {
        if u.starts_with('-') || !u.chars().all(|c| c.is_ascii_alphanumeric() || "@._-:".contains(c)) {
            return Err(AppError::InvalidInput("invalid unit".into()));
        }
        a.extend(["-u".into(), u.into()]);
    }
    if let Some(g) = q.grep.as_deref().filter(|g| !g.is_empty()) {
        if g.len() > 200 {
            return Err(AppError::InvalidInput("search text is too long".into()));
        }
        // Case-insensitive plain-text match: escape regex characters.
        let escaped: String = g.chars().flat_map(|c| if "\\.^$|?*+()[]{}".contains(c) { vec!['\\', c] } else { vec![c] }).collect();
        a.extend(["--case-sensitive=false".into(), "-g".into(), escaped]);
    }
    if !follow {
        if let Some(s) = q.since.as_deref().filter(|s| !s.is_empty()) {
            a.push(format!("--since={}", checked_time(s)?));
        }
        if let Some(s) = q.until.as_deref().filter(|s| !s.is_empty()) {
            a.push(format!("--until={}", checked_time(s)?));
        }
        a.extend(["-n".into(), q.limit.unwrap_or(1000).min(10_000).to_string()]);
    } else {
        a.extend(["-f".into(), "-n".into(), "50".into()]);
    }
    Ok(a)
}

pub fn query(q: &LogQuery) -> AppResult<Vec<LogEntry>> {
    let args = args_for(q, false)?;
    let o = exec::run("journalctl", &args.iter().map(String::as_str).collect::<Vec<_>>(), exec::LONG)?;
    if !o.ok() && o.stdout.is_empty() {
        let e = o.stderr.trim();
        return Err(AppError::Other(if e.is_empty() { "journalctl failed".into() } else { e.to_string() }));
    }
    Ok(o.stdout.lines().filter_map(parse_entry).collect())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootEntry {
    pub index: i32,
    pub first: i64,
    pub last: i64,
}

pub fn boots() -> Vec<BootEntry> {
    let Ok(out) = exec::run_ok("journalctl", &["--list-boots", "-o", "json", "--no-pager"], exec::LONG) else { return Vec::new() };
    let v: Value = serde_json::from_str(&out).unwrap_or(Value::Null);
    let mut b: Vec<BootEntry> = v.as_array().map(|a| a.iter().filter_map(|x| Some(BootEntry { index: x["index"].as_i64()? as i32, first: x["first_entry"].as_i64()? / 1000, last: x["last_entry"].as_i64()? / 1000 })).collect()).unwrap_or_default();
    b.sort_by(|x, y| y.index.cmp(&x.index));
    b.truncate(30);
    b
}

// ---------------------------------------------------------------------------------------------
// Live streaming

#[derive(Default)]
pub struct Follower(Mutex<Option<Child>>);

#[tauri::command]
pub fn logs_follow(app: AppHandle, state: State<'_, Arc<Follower>>, query: LogQuery) -> AppResult<()> {
    logs_stop(state.clone());
    let args = args_for(&query, true)?;
    let path = crate::environment::which("journalctl").ok_or_else(|| AppError::Unsupported("journalctl is not available".into()))?;
    let mut child = Command::new(path).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let out = child.stdout.take().unwrap();
    *state.0.lock().unwrap() = Some(child);
    std::thread::spawn(move || {
        // Batch lines so a log storm doesn't flood the web view with events.
        let mut batch = Vec::new();
        let mut last = std::time::Instant::now();
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { break };
            if let Some(e) = parse_entry(&line) {
                batch.push(e);
            }
            if batch.len() >= 200 || last.elapsed().as_millis() > 250 {
                let _ = app.emit("log-lines", std::mem::take(&mut batch));
                last = std::time::Instant::now();
            }
        }
        if !batch.is_empty() {
            let _ = app.emit("log-lines", batch);
        }
    });
    Ok(())
}

#[tauri::command]
pub fn logs_stop(state: State<'_, Arc<Follower>>) {
    if let Some(mut c) = state.0.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

// ---------------------------------------------------------------------------------------------
// Log files

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogFile {
    pub path: String,
    pub size: u64,
    pub modified: Option<i64>,
}

fn allowed_log(p: &std::path::Path) -> bool {
    let home = std::env::var("HOME").unwrap_or_default();
    p.starts_with("/var/log") || p == std::path::Path::new(&format!("{home}/.xsession-errors")) || p.starts_with(format!("{home}/.local/share/xorg")) || p.starts_with(format!("{home}/.local/state"))
}

pub fn log_files() -> Vec<LogFile> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut out = Vec::new();
    let mut stack = vec![std::path::PathBuf::from("/var/log"), format!("{home}/.local/share/xorg").into()];
    if std::path::Path::new(&format!("{home}/.xsession-errors")).exists() {
        out.push(format!("{home}/.xsession-errors").into());
    }
    let mut files: Vec<std::path::PathBuf> = out;
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if p.components().count() < 6 {
                    stack.push(p);
                }
            } else if std::fs::File::open(&p).is_ok() {
                let n = p.to_string_lossy();
                // Text logs only: skip compressed rotations and binary databases.
                if !n.ends_with(".gz") && !n.ends_with(".xz") && !n.contains("/journal/") && !n.ends_with("wtmp") && !n.ends_with("btmp") && !n.ends_with("lastlog") {
                    files.push(p);
                }
            }
        }
    }
    let mut v: Vec<LogFile> = files.into_iter().filter_map(|p| {
        let m = std::fs::metadata(&p).ok()?;
        Some(LogFile { path: p.to_string_lossy().into_owned(), size: m.len(), modified: m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64) })
    }).collect();
    v.sort_by(|a, b| b.modified.cmp(&a.modified));
    v
}

pub fn tail(path: &str, lines: usize) -> AppResult<String> {
    let p = crate::filesystem::checked(path)?;
    if !allowed_log(&p) {
        return Err(AppError::InvalidInput("only log files can be opened here".into()));
    }
    let n = lines.clamp(10, 5000).to_string();
    exec::run_ok("tail", &["-n", &n, p.to_str().unwrap()], exec::LONG)
}

// ---------------------------------------------------------------------------------------------
// Health checker

fn fmt_bytes(b: u64) -> String {
    let units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let mut v = b as f64;
    let mut i = 0;
    while v >= 1024.0 && i < units.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    format!("{v:.1} {}", units[i])
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthFinding {
    pub id: String,
    pub title: String,
    /// "critical", "warning", "ok", "unknown"
    pub severity: &'static str,
    pub evidence: Vec<String>,
    pub cause: Option<String>,
    pub action: Option<String>,
    /// A module that can fix it, for an "Open" link.
    pub open: Option<&'static str>,
    /// A safe repair Deck can run on request.
    pub repair: Option<String>,
}

fn h(id: &str, title: String, severity: &'static str, evidence: Vec<String>, cause: Option<&str>, action: Option<&str>, open: Option<&'static str>) -> HealthFinding {
    HealthFinding { id: id.into(), title, severity, evidence, cause: cause.map(String::from), action: action.map(String::from), open, repair: None }
}

pub fn health(history: &[crate::monitoring::Metrics]) -> Vec<HealthFinding> {
    let mut f = Vec::new();
    let Some(m) = history.last() else {
        return vec![h("samples", "No measurements yet".into(), "unknown", vec![], None, Some("Wait a few seconds for the first samples."), None)];
    };
    let span = history.len();
    let avg = |g: &dyn Fn(&crate::monitoring::Metrics) -> f64| history.iter().map(g).sum::<f64>() / span as f64;

    // CPU
    let cpu = avg(&|x| x.cpu.usage as f64);
    if span >= 5 && cpu >= 90.0 {
        f.push(h("cpu", format!("CPU has been busy at {cpu:.0}% on average"), "warning", vec![format!("average over the last {span} samples"), format!("load average {:.2} {:.2} {:.2}", m.cpu.load[0], m.cpu.load[1], m.cpu.load[2])], Some("A program is using the processor heavily."), Some("Find it in Processes, sorted by CPU."), Some("processes")));
    } else {
        f.push(h("cpu", format!("CPU load is normal ({cpu:.0}% average)"), "ok", vec![], None, None, None));
    }
    // Memory
    let mem = m.memory.used as f64 / m.memory.total.max(1) as f64 * 100.0;
    let swap = if m.memory.swap_total > 0 { m.memory.swap_used as f64 / m.memory.swap_total as f64 * 100.0 } else { 0.0 };
    if mem >= 90.0 || m.memory.pressure.is_some_and(|p| p >= 10.0) {
        f.push(h("memory", format!("Memory is nearly full ({mem:.0}% used)"), "warning", vec![format!("{} available", fmt_bytes(m.memory.available)), format!("swap {swap:.0}% used"), m.memory.pressure.map(|p| format!("memory pressure {p:.1}% stalled")).unwrap_or_default()], Some("Programs are using most of the RAM; the system may start swapping and slow down."), Some("Close unused apps or find the largest in Processes, sorted by memory."), Some("processes")));
    } else {
        f.push(h("memory", format!("Memory use is fine ({mem:.0}%)"), "ok", vec![], None, None, None));
    }
    // Storage
    let full: Vec<String> = m.mounts.iter().filter(|d| d.total > 0 && (d.available as f64 / d.total as f64) < 0.10).map(|d| format!("{} has {} free of {}", d.mount_point, fmt_bytes(d.available), fmt_bytes(d.total))).collect();
    if full.is_empty() {
        f.push(h("storage", "Every filesystem has at least 10% free".into(), "ok", vec![], None, None, None));
    } else {
        f.push(h("storage", format!("{} filesystem{} almost full", full.len(), if full.len() > 1 { "s are" } else { " is" }), if m.mounts.iter().any(|d| d.mount_point == "/" && d.available < 2 << 30) { "critical" } else { "warning" }, full, Some("Below 10% free, updates can fail and programs may not be able to save files."), Some("Clear caches in Cleanup or find large files in Storage Manager."), Some("cleanup")));
    }
    // Temperatures
    if m.temperatures.is_empty() {
        f.push(h("sensors", "No temperature sensors are readable".into(), "unknown", vec!["/sys/class/hwmon and thermal zones report nothing".into()], None, Some("Install lm-sensors and run sudo sensors-detect if your hardware has sensors."), None));
    } else {
        let hot: Vec<String> = m.temperatures.iter().filter(|t| t.high.or(t.critical).map(|l| t.celsius >= l).unwrap_or(t.celsius >= 90.0)).map(|t| format!("{} {} at {:.0} °C", t.chip, t.label, t.celsius)).collect();
        if hot.is_empty() {
            let max = m.temperatures.iter().map(|t| t.celsius).fold(0.0, f64::max);
            f.push(h("temperature", format!("Temperatures are normal (hottest {max:.0} °C)"), "ok", vec![], None, None, None));
        } else {
            f.push(h("temperature", "Components are running hot".into(), "warning", hot, Some("Dust in the fans, blocked vents or sustained heavy load."), Some("Check what is using the CPU, keep vents clear, and clean the fans."), Some("monitor")));
        }
    }
    // Battery
    if let Some(b) = m.batteries.first() {
        match b.health_percent {
            Some(hp) if hp < 70.0 => f.push(h("battery", format!("Battery holds {hp:.0}% of its original charge"), "warning", vec![format!("{:.1} of {:.1} Wh", b.energy_full_wh.unwrap_or(0.0), b.energy_full_design_wh.unwrap_or(0.0)), b.cycle_count.map(|c| format!("{c} cycles")).unwrap_or_default()], Some("Batteries wear out with charge cycles and age."), Some("Expect shorter battery life; consider a replacement."), Some("power"))),
            Some(hp) => f.push(h("battery", format!("Battery health is {hp:.0}%"), "ok", vec![], None, None, None)),
            None => {}
        }
    }
    // Failed services
    let failed = exec::run_ok("systemctl", &["--failed", "--no-legend", "--plain", "--no-pager"], exec::SHORT).unwrap_or_default();
    let failed: Vec<String> = failed.lines().filter_map(|l| l.split_whitespace().next()).map(String::from).collect();
    if failed.is_empty() {
        f.push(h("services", "No failed services".into(), "ok", vec![], None, None, None));
    } else {
        let mut x = h("services", format!("{} service{} failed", failed.len(), if failed.len() > 1 { "s" } else { "" }), "warning", failed.clone(), Some("A service exited with an error or could not start."), Some("Read its log in Services and restart it if it should be running."), Some("services"));
        x.repair = Some(format!("restart:{}", failed[0]));
        f.push(x);
    }
    // Disk and hardware errors in this boot's kernel log
    let kerr = exec::run("journalctl", &["-q", "-k", "-b", "0", "-p", "0..3", "--no-pager", "-o", "short-iso"], exec::LONG).map(|o| o.stdout).unwrap_or_default();
    let disk: Vec<String> = kerr.lines().filter(|l| ["I/O error", "ata", "nvme", "EXT4-fs error", "Buffer I/O", "blk_update_request", "SMART"].iter().any(|k| l.contains(k))).map(String::from).take(20).collect();
    let hw: Vec<String> = kerr.lines().filter(|l| ["mce", "Machine check", "Hardware Error", "EDAC", "thermal", "throttl"].iter().any(|k| l.contains(k))).map(String::from).take(20).collect();
    if !disk.is_empty() {
        f.push(h("disk-errors", format!("{} disk errors in the kernel log since boot", disk.len()), "critical", disk, Some("Read or write errors can mean a failing drive or loose cable."), Some("Back up now, then check the drive's SMART health in Storage Manager."), Some("storage")));
    }
    if !hw.is_empty() {
        f.push(h("hw-errors", format!("{} hardware warnings in the kernel log", hw.len()), "warning", hw, None, Some("Review them in Logs (kernel, errors)."), Some("logs")));
    }
    // Startup
    if let Ok(t) = exec::run_ok("systemd-analyze", &["time"], exec::LONG) {
        let user = t.split("+ ").find(|p| p.contains("(userspace)")).map(|p| p.trim().to_string());
        let secs = user.as_deref().and_then(|u| u.split_whitespace().next()).and_then(|v| {
            let (num, unit): (String, String) = v.chars().partition(|c| c.is_ascii_digit() || *c == '.');
            num.parse::<f64>().ok().map(|n| if unit == "min" { n * 60.0 } else if unit == "ms" { n / 1000.0 } else { n })
        });
        match secs {
            Some(s) if s > 30.0 => f.push(h("boot", format!("System services take {s:.0} s to start"), "warning", vec![t.lines().next().unwrap_or("").to_string()], Some("Some services wait for the network or devices during boot."), Some("See the slowest units in Services → Boot time."), Some("services"))),
            Some(s) => f.push(h("boot", format!("Startup is quick ({s:.0} s of services)"), "ok", vec![], None, None, None)),
            None => {}
        }
    }
    // Updates
    if let Ok(u) = crate::packages::updates() {
        let sec = u.iter().filter(|x| x.security).count();
        if sec > 0 {
            f.push(h("updates", format!("{sec} security updates are waiting"), "warning", vec![], None, Some("Install them in Updates."), Some("updates")));
        } else if u.len() > 50 {
            f.push(h("updates", format!("{} updates are waiting", u.len()), "warning", vec![], Some("Outdated packages can contain fixed bugs and security issues."), Some("Review and install them in Updates."), Some("updates")));
        } else {
            f.push(h("updates", format!("{} pending updates", u.len()), "ok", vec![], None, None, None));
        }
    }
    // Network
    let online = exec::run("getent", &["ahosts", "debian.org"], exec::SHORT).map(|o| o.ok()).unwrap_or(false);
    f.push(if online { h("network", "Network and DNS are working".into(), "ok", vec![], None, None, None) } else { h("network", "Cannot resolve internet names".into(), "warning", vec!["getent ahosts debian.org failed".into()], Some("No connection, or DNS is not working."), Some("Run the connectivity checks in Network → Diagnostics."), Some("net-diagnostics")) });

    let order = |s: &str| match s { "critical" => 0, "warning" => 1, "unknown" => 2, _ => 3 };
    f.sort_by_key(|x| order(x.severity));
    f
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use crate::monitoring::Monitor;

#[tauri::command]
pub async fn logs_query(query: LogQuery) -> AppResult<Vec<LogEntry>> {
    blocking(move || self::query(&query)).await
}

#[tauri::command]
pub async fn logs_boots() -> AppResult<Vec<BootEntry>> {
    blocking(|| Ok(boots())).await
}

#[tauri::command]
pub async fn logs_files() -> AppResult<Vec<LogFile>> {
    blocking(|| Ok(log_files())).await
}

#[tauri::command]
pub async fn logs_tail(path: String, lines: usize) -> AppResult<String> {
    blocking(move || tail(&path, lines)).await
}

#[tauri::command]
pub async fn health_check(monitor: State<'_, Arc<Monitor>>) -> AppResult<Vec<HealthFinding>> {
    let hist = monitor.history();
    blocking(move || Ok(health(&hist))).await
}

/// The only repair offered today: restart a failed service (asks for the password).
#[tauri::command]
pub async fn health_repair(app: AppHandle, repair: String) -> AppResult<()> {
    let unit = repair.strip_prefix("restart:").ok_or_else(|| AppError::InvalidInput("unknown repair".into()))?.to_string();
    let target = unit.clone();
    let r = blocking(move || crate::services::action(&unit, "restart", false)).await;
    record_in(&app, "diagnostics", "restart failed service", &target, &r);
    r
}
