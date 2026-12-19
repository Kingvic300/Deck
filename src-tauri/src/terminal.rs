//! Terminal sessions on real pseudo-terminals (portable-pty). Output streams to the web view as
//! `pty-output` events; keystrokes come back through `pty_write`. Only shells listed in
//! /etc/shells can be started.
//!
//! bash and zsh start with Deck's small startup layer (src/shell), which runs the user's own
//! startup files unchanged and then adds a `cd` that finds folders by name (`cd Fuse` from
//! anywhere goes to ~/Documents/Fuse), ranked by the folders you visit most. Other shells start
//! as plain login shells.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::{AppError, AppResult};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<u32, Session>>,
    next: AtomicU32,
}

#[derive(Clone, Serialize)]
struct Output {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
struct Exit {
    id: u32,
}

const SHELL_FILES: [(&str, &str); 5] = [
    ("deck-cd.sh", include_str!("shell/deck-cd.sh")),
    ("bashrc", include_str!("shell/bashrc")),
    ("zsh/.zshenv", include_str!("shell/zsh/.zshenv")),
    ("zsh/.zprofile", include_str!("shell/zsh/.zprofile")),
    ("zsh/.zshrc", include_str!("shell/zsh/.zshrc")),
];

/// Write the startup layer into Deck's data folder (private to the user, unlike /tmp) and
/// return that folder. Files are rewritten only when their content changed.
fn shell_layer(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join("shell");
    for (name, body) in SHELL_FILES {
        let path = dir.join(name);
        if std::fs::read_to_string(&path).ok().as_deref() != Some(body) {
            std::fs::create_dir_all(path.parent()?).ok()?;
            std::fs::write(&path, body).ok()?;
        }
    }
    Some(dir)
}

/// Arguments and environment that start `shell` as a login shell with Deck's startup layer.
fn integrate(cmd: &mut CommandBuilder, shell: &str, layer: Option<&std::path::Path>) {
    let name = std::path::Path::new(shell).file_name().and_then(|n| n.to_str()).unwrap_or("");
    if let Some(dir) = layer {
        // Folders visited in Deck's terminal, for ranking `cd` matches.
        cmd.env("DECK_CD_HISTORY", dir.join("cd-history"));
    }
    match (name, layer) {
        ("zsh", Some(dir)) => {
            cmd.arg("-l");
            if let Ok(z) = std::env::var("ZDOTDIR") {
                cmd.env("DECK_USER_ZDOTDIR", z);
            }
            cmd.env("ZDOTDIR", dir.join("zsh"));
        }
        // bash ignores --rcfile in a login shell, so the rc file does the login part itself.
        ("bash", Some(dir)) => {
            cmd.arg("--rcfile");
            cmd.arg(dir.join("bashrc"));
            cmd.arg("-i");
        }
        _ => {
            cmd.arg("-l");
        }
    }
}

pub fn shells() -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_to_string("/etc/shells")
        .unwrap_or_default()
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with('/') && !l.ends_with("rbash") && !l.ends_with("screen") && !l.ends_with("tmux"))
        .filter(|l| std::path::Path::new(l).exists())
        .map(String::from)
        .collect();
    // /bin/x and /usr/bin/x are the same file on merged-/usr systems.
    v.sort_by_key(|s| s.trim_start_matches("/usr").to_string());
    v.dedup_by_key(|s| s.trim_start_matches("/usr").to_string());
    v
}

/// A throwaway terminal: how much of the outside it may reach.
#[derive(serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sandbox {
    /// Off by default, so a script cannot download more or send anything out.
    pub network: bool,
    /// Files or folders to bring in, each read-only at ~/<its name>. The script can run and
    /// read them; it cannot change or delete the originals.
    #[serde(default)]
    pub files: Vec<String>,
}

/// Where each brought-in path appears: (real path, path inside). Missing paths are refused,
/// symlinks are resolved so the bind cannot be redirected, and repeated names get a suffix.
fn sandbox_inbox(files: &[String], home: &str) -> AppResult<Vec<(String, String)>> {
    let mut out: Vec<(String, String)> = Vec::new();
    for f in files {
        let real = std::fs::canonicalize(f).map_err(|_| AppError::InvalidInput(format!("{f} does not exist")))?;
        let name = real.file_name().map(|n| n.to_string_lossy().to_string()).filter(|n| !n.is_empty() && n != "." && n != "..").ok_or_else(|| AppError::InvalidInput(format!("{f} cannot be brought in")))?;
        let mut dest = format!("{home}/{name}");
        let mut n = 2;
        while out.iter().any(|(_, d)| d == &dest) {
            dest = format!("{home}/{name} ({n})");
            n += 1;
        }
        out.push((real.to_string_lossy().to_string(), dest));
    }
    Ok(out)
}

/// bubblewrap arguments for an empty, disposable session, ending before the program to run.
///
/// The system's programs and libraries are visible read-only, so commands work. Everything
/// personal is absent: the home folder is a new empty folder in memory (no browsers, keys,
/// documents or shell history), other homes, /tmp, /run (desktop, D-Bus and keyring sockets)
/// and mounted drives are empty, every namespace is new (the network too unless asked for)
/// and all capabilities are dropped. Whatever runs can only write into memory that is gone
/// when the tab closes. It is a strong fence for scripts, not a virtual machine: it cannot
/// stop an exploit of the kernel itself.
fn sandbox_args(sb: &Sandbox, home: &str, layer: Option<&std::path::Path>, inbox: &[(String, String)]) -> Vec<String> {
    let mut a: Vec<String> = [
        "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/var/tmp",
        "--tmpfs", "/home", "--tmpfs", "/root", "--tmpfs", "/media", "--tmpfs", "/mnt", "--tmpfs", "/srv",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    // A fresh, empty home at the usual path, so programs behave normally.
    a.extend(["--dir".into(), home.into()]);
    // Brought-in files: read-only, so the originals stay exactly as they were.
    for (real, dest) in inbox {
        a.extend(["--ro-bind".into(), real.clone(), dest.clone()]);
    }
    // Deck's prompt and shell setup, read-only.
    if let Some(dir) = layer {
        let d = dir.to_string_lossy().to_string();
        a.extend(["--ro-bind".into(), d.clone(), d]);
    }
    a.extend(["--unshare-all".into(), "--die-with-parent".into(), "--cap-drop".into(), "ALL".into(), "--hostname".into(), "sandbox".into()]);
    if sb.network {
        a.push("--share-net".into());
        // DNS: resolv.conf may point into /run, which is empty in here.
        if let Ok(real) = std::fs::canonicalize("/etc/resolv.conf") {
            if real.starts_with("/run") {
                let r = real.to_string_lossy().to_string();
                a.extend(["--ro-bind".into(), r.clone(), r]);
            }
        }
    }
    // Each tab has its own terminal device, so no outside shell reads this input; that is why
    // --new-session is left off, which keeps Ctrl C and job control working.
    a.extend(["--chdir".into(), home.into(), "--".into()]);
    a
}

#[tauri::command]
pub fn pty_shells() -> (Vec<String>, Option<String>) {
    (shells(), std::env::var("SHELL").ok())
}

#[tauri::command]
pub fn pty_open(app: AppHandle, state: State<'_, Arc<Terminals>>, shell: Option<String>, cwd: Option<String>, cols: u16, rows: u16, sandbox: Option<Sandbox>) -> AppResult<u32> {
    let allowed = shells();
    let shell = shell.or_else(|| std::env::var("SHELL").ok()).unwrap_or_else(|| "/bin/bash".into());
    if !allowed.iter().any(|s| s == &shell || s.trim_start_matches("/usr") == shell.trim_start_matches("/usr")) {
        return Err(AppError::InvalidInput(format!("{shell} is not listed in /etc/shells")));
    }
    let pair = native_pty_system().openpty(PtySize { rows: rows.max(5), cols: cols.max(20), pixel_width: 0, pixel_height: 0 }).map_err(|e| AppError::Other(e.to_string()))?;
    let layer = shell_layer(&app);
    if layer.is_none() {
        log::warn!("terminal: could not write the shell startup layer; starting {shell} without it");
    }
    let mut cmd = match &sandbox {
        Some(sb) => {
            if !["/usr/bin/bwrap", "/bin/bwrap"].iter().any(|p| std::path::Path::new(p).exists()) {
                return Err(AppError::Other("Sandbox tabs need bubblewrap: sudo apt install bubblewrap".into()));
            }
            let home = std::env::var("HOME").map_err(|_| AppError::Other("HOME is not set".into()))?;
            let mut c = CommandBuilder::new("bwrap");
            let inbox = sandbox_inbox(&sb.files, &home)?;
            for arg in sandbox_args(sb, &home, layer.as_deref(), &inbox) {
                c.arg(arg);
            }
            c.arg(&shell);
            // Only plain settings go in: tokens and keys often live in environment variables.
            c.env_clear();
            for k in ["PATH", "LANG", "LANGUAGE", "LC_ALL", "USER", "LOGNAME", "HOME"] {
                if let Ok(v) = std::env::var(k) {
                    c.env(k, v);
                }
            }
            c.env("SHELL", &shell);
            c.env("DECK_SANDBOX", if sb.network { "network" } else { "offline" });
            c
        }
        None => CommandBuilder::new(&shell),
    };
    integrate(&mut cmd, &shell, layer.as_deref());
    if sandbox.is_some() {
        // The cd history lives in your real data folder, which is read-only in here.
        cmd.env_remove("DECK_CD_HISTORY");
        cmd.env_remove("DECK_USER_ZDOTDIR");
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // A sandbox starts in its empty home (bwrap --chdir); the cwd here is only bwrap's own.
    let dir = cwd.filter(|d| std::path::Path::new(d).is_dir() && sandbox.is_none()).or_else(|| std::env::var("HOME").ok());
    if let Some(d) = dir {
        cmd.cwd(d);
    }
    let child = pair.slave.spawn_command(cmd).map_err(|e| AppError::Other(e.to_string()))?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| AppError::Other(e.to_string()))?;
    let writer = pair.master.take_writer().map_err(|e| AppError::Other(e.to_string()))?;
    let id = state.next.fetch_add(1, Ordering::SeqCst) + 1;
    let pid = child.process_id();
    state.sessions.lock().unwrap().insert(id, Session { master: pair.master, writer, child, pid });

    let terms = Arc::clone(&state);
    std::thread::Builder::new()
        .name(format!("pty-{id}"))
        .spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            let mut carry: Vec<u8> = Vec::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        carry.extend_from_slice(&buf[..n]);
                        // Send only complete UTF-8; keep a split character for the next read.
                        let valid = match std::str::from_utf8(&carry) {
                            Ok(_) => carry.len(),
                            Err(e) if e.error_len().is_none() => e.valid_up_to(),
                            Err(_) => carry.len(),
                        };
                        let data = String::from_utf8_lossy(&carry[..valid]).into_owned();
                        carry.drain(..valid);
                        let _ = app.emit("pty-output", Output { id, data });
                    }
                }
            }
            if let Some(mut s) = terms.sessions.lock().unwrap().remove(&id) {
                let _ = s.child.wait();
            }
            let _ = app.emit("pty-exit", Exit { id });
        })
        .map_err(|e| AppError::Other(e.to_string()))?;
    Ok(id)
}

#[tauri::command]
pub fn pty_write(state: State<'_, Arc<Terminals>>, id: u32, data: String) -> AppResult<()> {
    let mut s = state.sessions.lock().unwrap();
    let sess = s.get_mut(&id).ok_or_else(|| AppError::InvalidInput("terminal session has ended".into()))?;
    sess.writer.write_all(data.as_bytes())?;
    sess.writer.flush()?;
    Ok(())
}

#[tauri::command]
pub fn pty_resize(state: State<'_, Arc<Terminals>>, id: u32, cols: u16, rows: u16) -> AppResult<()> {
    let s = state.sessions.lock().unwrap();
    if let Some(sess) = s.get(&id) {
        sess.master.resize(PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 }).map_err(|e| AppError::Other(e.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub fn pty_close(state: State<'_, Arc<Terminals>>, id: u32) -> AppResult<()> {
    if let Some(mut s) = state.sessions.lock().unwrap().remove(&id) {
        let _ = s.child.kill();
    }
    Ok(())
}

/// Current directory of the shell, for "open here" and syncing with the file manager.
#[tauri::command]
pub fn pty_cwd(state: State<'_, Arc<Terminals>>, id: u32) -> Option<String> {
    let pid = state.sessions.lock().unwrap().get(&id)?.pid?;
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok().map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod sandbox_tests {
    use super::*;

    fn has_pair(a: &[String], x: &str, y: &str) -> bool {
        a.windows(2).any(|w| w[0] == x && w[1] == y)
    }

    #[test]
    fn offline_sandbox_hides_everything_personal() {
        let a = sandbox_args(&Sandbox { network: false, files: vec![] }, "/home/u", None, &[]);
        assert!(has_pair(&a, "--tmpfs", "/home"), "real homes must be hidden");
        assert!(has_pair(&a, "--tmpfs", "/run"), "desktop and D-Bus sockets must be hidden");
        assert!(has_pair(&a, "--tmpfs", "/media"));
        assert!(has_pair(&a, "--cap-drop", "ALL"));
        assert!(a.iter().any(|x| x == "--unshare-all"));
        assert!(!a.iter().any(|x| x == "--share-net"), "network must stay off unless asked for");
        assert!(!a.iter().any(|x| x == "--bind"), "nothing may be mounted writable");
        assert_eq!(a.last().map(String::as_str), Some("--"));
    }

    #[test]
    fn brought_in_files_are_read_only() {
        let inbox = vec![("/home/u/Downloads/x.sh".to_string(), "/home/u/x.sh".to_string())];
        let a = sandbox_args(&Sandbox { network: false, files: vec![] }, "/home/u", None, &inbox);
        assert!(a.windows(3).any(|w| w[0] == "--ro-bind" && w[1] == "/home/u/Downloads/x.sh" && w[2] == "/home/u/x.sh"));
        assert!(!a.iter().any(|x| x == "--bind"));
    }

    #[test]
    fn inbox_refuses_missing_paths_and_dedupes_names() {
        assert!(sandbox_inbox(&["/definitely/not/here".into()], "/home/u").is_err());
        let r = sandbox_inbox(&["/etc/hostname".into(), "/etc/hostname".into()], "/home/u").unwrap();
        assert_eq!(r[0].1, "/home/u/hostname");
        assert_eq!(r[1].1, "/home/u/hostname (2)");
    }

    #[test]
    fn network_only_when_asked() {
        let a = sandbox_args(&Sandbox { network: true, files: vec![] }, "/home/u", None, &[]);
        assert!(a.iter().any(|x| x == "--share-net"));
    }
}
