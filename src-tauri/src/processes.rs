//! Process list, details and signals. One sysinfo `System` is kept between calls so CPU usage
//! is measured over the interval since the previous refresh.

use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;

use serde::Serialize;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, Signal, System, UpdateKind};

use crate::error::{AppError, AppResult};
use crate::sockets::{self, Socket};

pub struct ProcessTable {
    sys: Mutex<System>,
    users: HashMap<u32, String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRow {
    pub pid: u32,
    pub ppid: Option<u32>,
    pub name: String,
    pub command: String,
    pub user: String,
    pub uid: Option<u32>,
    pub cpu: f32,
    pub memory: u64,
    pub status: String,
    pub nice: Option<i32>,
    pub threads: usize,
    pub start_time: u64,
    pub read_bps: u64,
    pub write_bps: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFile {
    pub fd: u32,
    pub target: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDetails {
    pub pid: u32,
    pub exe: Option<String>,
    pub cwd: Option<String>,
    pub cmdline: Vec<String>,
    pub environ_count: usize,
    pub open_files: Option<Vec<OpenFile>>,
    pub sockets: Vec<Socket>,
    pub limits: Option<String>,
    pub cgroup: Option<String>,
    pub oom_score: Option<i32>,
    /// Why some details are missing (another user's process).
    pub restricted: bool,
}

fn users() -> HashMap<u32, String> {
    fs::read_to_string("/etc/passwd")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            Some((f.get(2)?.parse().ok()?, f.first()?.to_string()))
        })
        .collect()
}

/// Field 19 of /proc/<pid>/stat (after the parenthesised name, which may contain spaces).
fn nice(pid: u32) -> Option<i32> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest = &stat[stat.rfind(')')? + 2..];
    rest.split_whitespace().nth(16)?.parse().ok()
}

impl ProcessTable {
    pub fn new() -> Self {
        ProcessTable { sys: Mutex::new(System::new().expect("sysinfo unavailable")), users: users() }
    }

    pub fn list(&self) -> Vec<ProcessRow> {
        let mut sys = self.sys.lock().unwrap();
        let kind = ProcessRefreshKind::nothing().with_cpu().with_memory().with_disk_usage().with_user(UpdateKind::OnlyIfNotSet).with_cmd(UpdateKind::OnlyIfNotSet).with_tasks();
        sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        sys.processes()
            .values()
            // Hide kernel-visible threads of other processes; show one row per process.
            .filter(|p| p.thread_kind().is_none() || p.thread_kind() == Some(sysinfo::ThreadKind::Kernel))
            .map(|p| {
                let pid = p.pid().as_u32();
                let uid = p.user_id().map(|u| **u);
                let cmd: Vec<String> = p.cmd().iter().map(|s| s.to_string_lossy().into_owned()).collect();
                let du = p.disk_usage();
                ProcessRow {
                    pid,
                    ppid: p.parent().map(|x| x.as_u32()),
                    name: p.name().to_string_lossy().into_owned(),
                    command: cmd.join(" "),
                    user: uid.and_then(|u| self.users.get(&u).cloned()).unwrap_or_else(|| uid.map(|u| u.to_string()).unwrap_or_default()),
                    uid,
                    cpu: p.cpu_usage(),
                    memory: p.memory(),
                    status: p.status().to_string(),
                    nice: nice(pid),
                    threads: p.tasks().map(|t| t.len()).unwrap_or(1).max(1),
                    start_time: p.start_time(),
                    read_bps: du.read_bytes,
                    write_bps: du.written_bytes,
                }
            })
            .collect()
    }

    pub fn signal(&self, pid: u32, signal: &str) -> AppResult<()> {
        let sig = match signal {
            "TERM" => Signal::Term,
            "KILL" => Signal::Kill,
            "STOP" => Signal::Stop,
            "CONT" => Signal::Continue,
            "HUP" => Signal::Hangup,
            "INT" => Signal::Interrupt,
            _ => return Err(AppError::InvalidInput(format!("unsupported signal {signal}"))),
        };
        if pid <= 1 {
            return Err(AppError::InvalidInput("Deck will not signal PID 0 or 1 (init).".into()));
        }
        if pid == std::process::id() {
            return Err(AppError::InvalidInput("That is Deck itself.".into()));
        }
        let sys = self.sys.lock().unwrap();
        let p = sys.process(Pid::from_u32(pid)).ok_or_else(|| AppError::InvalidInput(format!("process {pid} no longer exists")))?;
        match p.kill_with(sig) {
            Some(true) => Ok(()),
            Some(false) => Err(AppError::Other(format!("Could not send SIG{signal} to {pid}. It may belong to another user or root."))),
            None => Err(AppError::Unsupported(format!("SIG{signal} is not supported here"))),
        }
    }
}

pub fn renice(pid: u32, value: i32) -> AppResult<()> {
    if !(-20..=19).contains(&value) {
        return Err(AppError::InvalidInput("priority must be between -20 and 19".into()));
    }
    let p = pid.to_string();
    let v = value.to_string();
    let current = nice(pid).unwrap_or(0);
    let args = ["-n", v.as_str(), "-p", p.as_str()];
    // Lowering niceness (raising priority) needs root, so it goes through Polkit.
    if value < current {
        crate::exec::privileged("renice", &args, crate::exec::LONG)?;
    } else {
        crate::exec::run_ok("renice", &args, crate::exec::SHORT)?;
    }
    Ok(())
}

pub fn details(pid: u32) -> AppResult<ProcessDetails> {
    let base = format!("/proc/{pid}");
    if !std::path::Path::new(&base).exists() {
        return Err(AppError::InvalidInput(format!("process {pid} no longer exists")));
    }
    let link = |n: &str| fs::read_link(format!("{base}/{n}")).ok().map(|p| p.to_string_lossy().into_owned());
    let open_files = fs::read_dir(format!("{base}/fd")).ok().map(|rd| {
        let mut v: Vec<OpenFile> = rd
            .flatten()
            .filter_map(|e| Some(OpenFile { fd: e.file_name().to_string_lossy().parse().ok()?, target: fs::read_link(e.path()).ok()?.to_string_lossy().into_owned() }))
            .collect();
        v.sort_by_key(|f| f.fd);
        v
    });
    let inodes: Vec<u64> = open_files
        .iter()
        .flatten()
        .filter_map(|f| f.target.strip_prefix("socket:[").and_then(|s| s.strip_suffix(']')).and_then(|s| s.parse().ok()))
        .collect();
    let socks = if inodes.is_empty() { Vec::new() } else { sockets::all().into_iter().filter(|s| inodes.contains(&s.inode)).collect() };
    Ok(ProcessDetails {
        pid,
        exe: link("exe"),
        cwd: link("cwd"),
        cmdline: fs::read(format!("{base}/cmdline")).map(|b| b.split(|c| *c == 0).filter(|s| !s.is_empty()).map(|s| String::from_utf8_lossy(s).into_owned()).collect()).unwrap_or_default(),
        environ_count: fs::read(format!("{base}/environ")).map(|b| b.split(|c| *c == 0).filter(|s| !s.is_empty()).count()).unwrap_or(0),
        restricted: open_files.is_none(),
        open_files,
        sockets: socks,
        limits: fs::read_to_string(format!("{base}/limits")).ok(),
        cgroup: fs::read_to_string(format!("{base}/cgroup")).ok().map(|s| s.trim().to_string()),
        oom_score: fs::read_to_string(format!("{base}/oom_score")).ok().and_then(|s| s.trim().parse().ok()),
    })
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn proc_list(table: State<'_, std::sync::Arc<ProcessTable>>) -> AppResult<Vec<ProcessRow>> {
    let t = std::sync::Arc::clone(&table);
    blocking(move || Ok(t.list())).await
}

#[tauri::command]
pub async fn proc_details(pid: u32) -> AppResult<ProcessDetails> {
    blocking(move || details(pid)).await
}

#[tauri::command]
pub async fn proc_signal(app: AppHandle, table: State<'_, std::sync::Arc<ProcessTable>>, pid: u32, signal: String, name: String) -> AppResult<()> {
    let t = std::sync::Arc::clone(&table);
    let target = format!("{name} ({pid}) SIG{signal}");
    let r = blocking(move || t.signal(pid, &signal)).await;
    record_in(&app, "processes", "signal process", &target, &r);
    r
}

#[tauri::command]
pub async fn proc_renice(app: AppHandle, pid: u32, value: i32) -> AppResult<()> {
    let target = format!("{pid} -> nice {value}");
    let r = blocking(move || renice(pid, value)).await;
    record_in(&app, "processes", "change priority", &target, &r);
    r
}

#[tauri::command]
pub async fn sockets_list() -> AppResult<Vec<Socket>> {
    blocking(|| Ok(sockets::all())).await
}
