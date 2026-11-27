//! Downloads watcher, background mode and files handed to Deck from outside.
//!
//! While Deck runs it looks at the Downloads folder every two seconds. When a new file has
//! finished downloading (the browser's .part or .crdownload companion is gone and the size has
//! stopped changing), Deck either brings its window forward showing that file, sends a
//! notification, or does nothing, per the `downloadAction` setting.
//!
//! "Keep running in the background" writes an autostart entry that starts Deck hidden at login,
//! and makes closing the window hide it instead of quitting, so downloads open in Deck whenever
//! it is installed. `deck <file>` and "Open with Deck" open that file in the viewer, also when
//! Deck is already running (the single-instance plugin forwards the arguments).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::database::Db;
use crate::error::{AppError, AppResult};

const POLL: Duration = Duration::from_secs(2);
/// A file must keep the same size for this long before it counts as finished.
const SETTLE: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Serialize)]
pub struct Downloaded {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// A file passed on the command line before the page was ready to receive it.
#[derive(Default)]
pub struct PendingOpen(pub Mutex<Option<String>>);

pub fn download_dir() -> Option<PathBuf> {
    crate::filesystem::places().into_iter().find(|p| p.id == "downloads").map(|p| PathBuf::from(p.path))
}

/// Temporary names browsers and download tools write to before the file is complete.
fn is_partial(name: &str) -> bool {
    let lower = name.to_lowercase();
    name.starts_with('.')
        || name.starts_with("Unconfirmed ")
        || name.ends_with('~')
        || [".part", ".crdownload", ".download", ".partial", ".tmp", ".temp", ".opdownload", ".!qb", ".aria2"].iter().any(|s| lower.ends_with(s))
}

fn has_partial_sibling(dir: &Path, name: &str) -> bool {
    [".part", ".crdownload", ".download", ".aria2"].iter().any(|s| dir.join(format!("{name}{s}")).exists())
}

fn snapshot(dir: &Path) -> HashMap<String, (u64, Option<SystemTime>)> {
    let mut out = HashMap::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let Ok(meta) = e.metadata() else { continue };
            if meta.is_file() {
                out.insert(e.file_name().to_string_lossy().into_owned(), (meta.len(), meta.modified().ok()));
            }
        }
    }
    out
}

fn action(app: &AppHandle) -> String {
    app.state::<Db>().setting("downloadAction").ok().flatten().and_then(|v| v.as_str().map(String::from)).unwrap_or_else(|| "open".into())
}

pub fn spawn(app: AppHandle) {
    std::thread::Builder::new()
        .name("downloads".into())
        .spawn(move || {
            let Some(dir) = download_dir() else { return };
            // Files already there when Deck starts are not new downloads.
            let mut seen: HashSet<String> = snapshot(&dir).into_keys().collect();
            // New names waiting to settle: name -> (size, when that size was first seen).
            let mut waiting: HashMap<String, (u64, SystemTime)> = HashMap::new();
            loop {
                std::thread::sleep(POLL);
                if action(&app) == "off" {
                    seen = snapshot(&dir).into_keys().collect();
                    waiting.clear();
                    continue;
                }
                let now = SystemTime::now();
                let current = snapshot(&dir);
                seen.retain(|n| current.contains_key(n));
                waiting.retain(|n, _| current.contains_key(n));
                for (name, (size, _)) in &current {
                    if seen.contains(name) || is_partial(name) || *size == 0 || has_partial_sibling(&dir, name) {
                        continue;
                    }
                    match waiting.get(name) {
                        Some((s, since)) if s == size => {
                            if now.duration_since(*since).unwrap_or_default() >= SETTLE {
                                seen.insert(name.clone());
                                waiting.remove(name);
                                finished(&app, Downloaded { path: dir.join(name).to_string_lossy().into_owned(), name: name.clone(), size: *size });
                            }
                        }
                        _ => {
                            waiting.insert(name.clone(), (*size, now));
                        }
                    }
                }
            }
        })
        .expect("start downloads watcher");
}

fn finished(app: &AppHandle, d: Downloaded) {
    let _ = app.emit("download-finished", &d);
    match action(app).as_str() {
        "open" => open_in_viewer(app, &d.path),
        "notify" => crate::automation::send_notification(app, "Download finished", &d.name, "downloads"),
        _ => {}
    }
}

/// Brings the window forward showing `path` in the viewer.
pub fn open_in_viewer(app: &AppHandle, path: &str) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    let _ = app.emit("open-file", path);
}

/// The first argument that names an existing file or folder, resolved against `cwd`.
pub fn file_arg(args: &[String], cwd: &str) -> Option<String> {
    args.iter().skip(1).filter(|a| !a.starts_with('-')).find_map(|a| {
        let a = a.strip_prefix("file://").map(|s| urlencoding::decode(s).map(|c| c.into_owned()).unwrap_or_else(|_| s.to_string())).unwrap_or_else(|| a.clone());
        let p = if Path::new(&a).is_absolute() { PathBuf::from(&a) } else { Path::new(cwd).join(&a) };
        let p = p.canonicalize().ok()?;
        p.exists().then(|| p.to_string_lossy().into_owned())
    })
}

pub fn started_in_background() -> bool {
    std::env::args().any(|a| a == "--background")
}

pub fn run_in_background(app: &AppHandle) -> bool {
    app.state::<Db>().setting("runInBackground").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false)
}

fn autostart_file() -> AppResult<PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config"))).ok_or_else(|| AppError::Other("no home folder".into()))?;
    Ok(base.join("autostart").join("deck.desktop"))
}

/// The command that starts this copy of Deck: the AppImage when running from one.
fn exec_path() -> AppResult<String> {
    if let Some(appimage) = std::env::var_os("APPIMAGE") {
        return Ok(appimage.to_string_lossy().into_owned());
    }
    Ok(std::env::current_exe()?.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn background_set(app: AppHandle, enabled: bool) -> AppResult<()> {
    let db = app.state::<Db>();
    db.set_setting("runInBackground", &serde_json::Value::Bool(enabled))?;
    let file = autostart_file()?;
    if enabled {
        fs::create_dir_all(file.parent().unwrap_or(Path::new("/")))?;
        let exec = exec_path()?;
        // Quote the path in case it contains spaces (Desktop Entry spec).
        let quoted = format!("\"{}\"", exec.replace('\\', "\\\\").replace('"', "\\\""));
        fs::write(&file, format!("[Desktop Entry]\nType=Application\nName=Deck\nComment=Linux control center (runs in the background)\nExec={quoted} --background\nIcon=deck\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"))?;
    } else if file.exists() {
        fs::remove_file(&file)?;
    }
    db.log("settings", if enabled { "run in background on" } else { "run in background off" }, None, "ok", None).ok();
    Ok(())
}

#[tauri::command]
pub fn pending_open(state: tauri::State<PendingOpen>) -> Option<String> {
    state.0.lock().ok().and_then(|mut p| p.take())
}

#[tauri::command]
pub fn download_folder() -> Option<String> {
    download_dir().map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_names() {
        for n in ["movie.mkv.part", "Unconfirmed 123.crdownload", "a.zip.crdownload", ".hidden", "x.tmp", "file~", "iso.aria2"] {
            assert!(is_partial(n), "{n}");
        }
        for n in ["report.pdf", "photo.JPG", "archive.tar.gz", "partial-results.csv"] {
            assert!(!is_partial(n), "{n}");
        }
    }

    #[test]
    fn file_args() {
        let dir = std::env::temp_dir();
        let f = dir.join(format!("deck-arg-{}.txt", std::process::id()));
        fs::write(&f, "x").unwrap();
        let name = f.file_name().unwrap().to_string_lossy().into_owned();
        let args = vec!["deck".to_string(), "--background".into(), name];
        assert_eq!(file_arg(&args, dir.to_str().unwrap()), Some(f.canonicalize().unwrap().to_string_lossy().into_owned()));
        let uri = vec!["deck".to_string(), format!("file://{}", f.display())];
        assert!(file_arg(&uri, "/").is_some());
        assert_eq!(file_arg(&["deck".to_string(), "/no/such/file".into()], "/"), None);
        fs::remove_file(f).unwrap();
    }
}
