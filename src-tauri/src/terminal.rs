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

#[tauri::command]
pub fn pty_shells() -> (Vec<String>, Option<String>) {
    (shells(), std::env::var("SHELL").ok())
}

#[tauri::command]
pub fn pty_open(app: AppHandle, state: State<'_, Arc<Terminals>>, shell: Option<String>, cwd: Option<String>, cols: u16, rows: u16) -> AppResult<u32> {
    let allowed = shells();
    let shell = shell.or_else(|| std::env::var("SHELL").ok()).unwrap_or_else(|| "/bin/bash".into());
    if !allowed.iter().any(|s| s == &shell || s.trim_start_matches("/usr") == shell.trim_start_matches("/usr")) {
        return Err(AppError::InvalidInput(format!("{shell} is not listed in /etc/shells")));
    }
    let pair = native_pty_system().openpty(PtySize { rows: rows.max(5), cols: cols.max(20), pixel_width: 0, pixel_height: 0 }).map_err(|e| AppError::Other(e.to_string()))?;
    let mut cmd = CommandBuilder::new(&shell);
    let layer = shell_layer(&app);
    if layer.is_none() {
        log::warn!("terminal: could not write the shell startup layer; starting {shell} without it");
    }
    integrate(&mut cmd, &shell, layer.as_deref());
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let dir = cwd.filter(|d| std::path::Path::new(d).is_dir()).or_else(|| std::env::var("HOME").ok());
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
