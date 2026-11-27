//! Utilities: clipboard history (local, opt-in, with app exclusions), screenshots and screen
//! recording through installed tools, QR codes, notes, focus mode (do not disturb), workspaces
//! and recent files.

use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::params;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::exec;

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

// ---------------------------------------------------------------------------------------------
// Clipboard

pub const DEFAULT_EXCLUDED: &[&str] = &["keepassxc", "KeePassXC", "1password", "1Password", "bitwarden", "Bitwarden", "seahorse", "Seahorse", "gcr-prompter", "pinentry", "Enpass", "lastpass"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipItem {
    pub id: i64,
    pub at: i64,
    pub text: String,
    /// Path of a stored PNG when the item is an image.
    pub image: Option<String>,
    pub pinned: bool,
}

fn clip_dir(app: &AppHandle) -> PathBuf {
    let d = app.path().app_data_dir().unwrap_or_else(|_| home().join(".local/share/deck")).join("clipboard");
    let _ = std::fs::create_dir_all(&d);
    d
}

/// Store a copied image as PNG, named by its content hash so repeats are kept once.
fn save_clip_image(app: &AppHandle, img: &arboard::ImageData) -> Option<String> {
    use sha2::Digest;
    if img.width == 0 || img.height == 0 || img.bytes.len() > 64 * 1024 * 1024 {
        return None;
    }
    let hash: String = sha2::Sha256::digest(&img.bytes).iter().take(16).map(|b| format!("{b:02x}")).collect();
    let path = clip_dir(app).join(format!("{hash}.png"));
    if !path.exists() {
        let file = std::fs::File::create(&path).ok()?;
        let mut enc = png::Encoder::new(std::io::BufWriter::new(file), img.width as u32, img.height as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().ok()?;
        w.write_image_data(&img.bytes).ok()?;
    }
    Some(path.to_string_lossy().into_owned())
}

fn load_png(path: &str) -> AppResult<arboard::ImageData<'static>> {
    let dec = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(path)?));
    let mut reader = dec.read_info().map_err(|e| AppError::Other(e.to_string()))?;
    let mut buf = vec![0; reader.output_buffer_size().unwrap_or(0)];
    let info = reader.next_frame(&mut buf).map_err(|e| AppError::Other(e.to_string()))?;
    buf.truncate(info.buffer_size());
    if info.color_type != png::ColorType::Rgba {
        return Err(AppError::Other("unexpected image format".into()));
    }
    Ok(arboard::ImageData { width: info.width as usize, height: info.height as usize, bytes: buf.into() })
}

fn active_window_class() -> Option<String> {
    let o = exec::run("xdotool", &["getactivewindow", "getwindowclassname"], Duration::from_secs(2)).ok()?;
    o.ok().then(|| o.stdout.trim().to_string())
}

fn excluded(db: &Db) -> Vec<String> {
    db.setting("clipboardExclude").ok().flatten().and_then(|v| serde_json::from_value::<Vec<String>>(v).ok()).unwrap_or_else(|| DEFAULT_EXCLUDED.iter().map(|s| s.to_string()).collect())
}

/// Polls the clipboard once a second while history is enabled. Nothing leaves this machine.
pub fn spawn_clipboard_watcher(app: AppHandle) {
    std::thread::Builder::new()
        .name("deck-clipboard".into())
        .spawn(move || {
            let mut last = String::new();
            let mut last_image: Option<String> = None;
            let mut board: Option<arboard::Clipboard> = None;
            loop {
                std::thread::sleep(Duration::from_millis(1000));
                let db = app.state::<Db>();
                let on = db.setting("clipboardHistory").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false);
                if !on {
                    board = None;
                    continue;
                }
                if board.is_none() {
                    board = arboard::Clipboard::new().ok();
                }
                let Some(b) = board.as_mut() else { continue };
                // Text first; if the clipboard holds an image (a screenshot, a copied picture),
                // keep that instead.
                let (text, image) = match b.get_text() {
                    Ok(t) if !t.trim().is_empty() => (Some(t), None),
                    _ => (None, b.get_image().ok()),
                };
                let key = match (&text, &image) {
                    (Some(t), _) => t.clone(),
                    (None, Some(img)) => format!("image:{}x{}:{}", img.width, img.height, img.bytes.len()),
                    _ => continue,
                };
                if key == last || text.as_ref().is_some_and(|t| t.len() > 100_000) {
                    continue;
                }
                last = key;
                // Skip copies made in password managers and other excluded apps.
                if let Some(class) = active_window_class() {
                    if excluded(&db).iter().any(|e| class.to_lowercase().contains(&e.to_lowercase())) {
                        continue;
                    }
                }
                let image_path = image.as_ref().and_then(|img| save_clip_image(&app, img));
                if image.is_some() && (image_path.is_none() || image_path == last_image) {
                    continue;
                }
                last_image = image_path.clone().or(last_image);
                let conn = db.conn();
                match (&text, &image_path) {
                    (Some(t), _) => {
                        let _ = conn.execute("DELETE FROM clipboard WHERE text = ?1 AND image IS NULL AND pinned = 0", [t]);
                        let _ = conn.execute("INSERT INTO clipboard (at, text) VALUES (?1, ?2)", params![now_ms(), t]);
                    }
                    (None, Some(p)) => {
                        let _ = conn.execute("DELETE FROM clipboard WHERE image = ?1 AND pinned = 0", [p]);
                        let _ = conn.execute("INSERT INTO clipboard (at, text, image) VALUES (?1, '', ?2)", params![now_ms(), p]);
                    }
                    _ => {}
                }
                let _ = conn.execute("DELETE FROM clipboard WHERE pinned = 0 AND id NOT IN (SELECT id FROM clipboard WHERE pinned = 0 ORDER BY at DESC LIMIT 200)", []);
                drop(conn);
                prune_clip_images(&app);
                let _ = app.emit("clipboard", ());
            }
        })
        .expect("failed to start clipboard thread");
}

/// Delete stored images that no history row points to any more.
fn prune_clip_images(app: &AppHandle) {
    let used: Vec<String> = app.state::<Db>().conn().prepare("SELECT image FROM clipboard WHERE image IS NOT NULL").and_then(|mut st| st.query_map([], |r| r.get::<_, String>(0)).map(|rows| rows.flatten().collect())).unwrap_or_default();
    for f in crate::sysfs::list_dir(clip_dir(app)) {
        if !used.iter().any(|u| std::path::Path::new(u) == f) {
            let _ = std::fs::remove_file(f);
        }
    }
}

#[tauri::command]
pub fn clip_list(app: AppHandle) -> AppResult<(Vec<ClipItem>, Vec<String>)> {
    let db = app.state::<Db>();
    let items = {
        let conn = db.conn();
        let mut st = conn.prepare("SELECT id, at, text, pinned, image FROM clipboard ORDER BY pinned DESC, at DESC LIMIT 300")?;
        let rows = st.query_map([], |r| Ok(ClipItem { id: r.get(0)?, at: r.get(1)?, text: r.get(2)?, pinned: r.get::<_, i64>(3)? != 0, image: r.get(4)? }))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    Ok((items, excluded(&db)))
}

#[tauri::command]
pub fn clip_copy(app: AppHandle, id: i64) -> AppResult<()> {
    let (text, image): (String, Option<String>) = app.state::<Db>().conn().query_row("SELECT text, image FROM clipboard WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let mut b = arboard::Clipboard::new().map_err(|e| AppError::Other(e.to_string()))?;
    match image {
        Some(p) => b.set_image(load_png(&p)?).map_err(|e| AppError::Other(e.to_string())),
        None => b.set_text(text).map_err(|e| AppError::Other(e.to_string())),
    }
}

#[tauri::command]
pub fn clip_pin(app: AppHandle, id: i64, pinned: bool) -> AppResult<()> {
    app.state::<Db>().conn().execute("UPDATE clipboard SET pinned = ?1 WHERE id = ?2", params![pinned as i64, id])?;
    Ok(())
}

#[tauri::command]
pub fn clip_delete(app: AppHandle, id: Option<i64>) -> AppResult<()> {
    let db = app.state::<Db>();
    match id {
        Some(i) => db.conn().execute("DELETE FROM clipboard WHERE id = ?1", [i])?,
        None => db.conn().execute("DELETE FROM clipboard", [])?,
    };
    prune_clip_images(&app);
    if id.is_none() {
        let _ = db.log("clipboard", "clear history", None, "ok", None);
    }
    Ok(())
}

#[tauri::command]
pub fn clip_set_excluded(app: AppHandle, apps: Vec<String>) -> AppResult<()> {
    let clean: Vec<String> = apps.into_iter().map(|a| a.trim().to_string()).filter(|a| !a.is_empty() && a.len() < 80).take(50).collect();
    app.state::<Db>().set_setting("clipboardExclude", &serde_json::json!(clean))
}

// ---------------------------------------------------------------------------------------------
// Screenshots and recording

fn shots_dir() -> PathBuf {
    let d = home().join("Pictures/Screenshots");
    let _ = std::fs::create_dir_all(&d);
    d
}

fn stamp() -> String {
    exec::run_ok("date", &["+%Y-%m-%d_%H-%M-%S"], exec::SHORT).map(|s| s.trim().to_string()).unwrap_or_else(|_| now_ms().to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTools {
    pub screenshot: Option<String>,
    pub recorder: Option<String>,
    pub wayland: bool,
    pub folder: String,
}

fn screenshot_tool() -> Option<&'static str> {
    let wayland = std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland");
    let order: &[&str] = if wayland { &["gnome-screenshot", "spectacle", "grim"] } else { &["xfce4-screenshooter", "gnome-screenshot", "spectacle", "scrot", "import"] };
    order.iter().copied().find(|t| crate::environment::which(t).is_some())
}

#[tauri::command]
pub fn capture_tools() -> CaptureTools {
    let wayland = std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland");
    CaptureTools {
        screenshot: screenshot_tool().map(String::from),
        recorder: (!wayland && crate::environment::which("ffmpeg").is_some()).then(|| "ffmpeg".into()),
        wayland,
        folder: shots_dir().to_string_lossy().into_owned(),
    }
}

/// Take a screenshot of the whole screen, the active window or a region you drag.
pub fn screenshot(kind: &str, delay: u32) -> AppResult<String> {
    if !matches!(kind, "full" | "window" | "region") {
        return Err(AppError::InvalidInput("unknown screenshot type".into()));
    }
    let delay = delay.min(30);
    let tool = screenshot_tool().ok_or_else(|| AppError::Unsupported("No screenshot tool found. Install one with: sudo apt install xfce4-screenshooter (or scrot)".into()))?;
    let file = shots_dir().join(format!("Screenshot_{}.png", stamp()));
    let f = file.to_string_lossy().into_owned();
    let d = delay.to_string();
    let timeout = Duration::from_secs(120 + delay as u64);
    match tool {
        "xfce4-screenshooter" => {
            let flag = match kind { "full" => "-f", "window" => "-w", _ => "-r" };
            exec::run_ok(tool, &[flag, "-d", &d, "-s", &f], timeout)?;
        }
        "gnome-screenshot" => {
            let mut a = vec!["-d", d.as_str(), "-f", f.as_str()];
            if kind == "window" { a.push("-w") } else if kind == "region" { a.push("-a") }
            exec::run_ok(tool, &a, timeout)?;
        }
        "spectacle" => {
            let flag = match kind { "full" => "-f", "window" => "-a", _ => "-r" };
            let ms = (delay * 1000).to_string();
            exec::run_ok(tool, &["-b", "-n", flag, "-d", &ms, "-o", &f], timeout)?;
        }
        "scrot" => {
            let mut a = vec!["-d", d.as_str()];
            if kind == "window" { a.push("-u") } else if kind == "region" { a.push("-s") }
            a.push(f.as_str());
            exec::run_ok(tool, &a, timeout)?;
        }
        "grim" => {
            if kind != "full" {
                return Err(AppError::Unsupported("grim can only capture the full screen from Deck".into()));
            }
            std::thread::sleep(Duration::from_secs(delay as u64));
            exec::run_ok(tool, &[&f], timeout)?;
        }
        _ => {
            // ImageMagick import: root window, active window, or click-and-drag region.
            std::thread::sleep(Duration::from_secs(delay as u64));
            match kind {
                "full" => exec::run_ok("import", &["-window", "root", &f], timeout)?,
                "window" => {
                    let id = exec::run_ok("xdotool", &["getactivewindow"], exec::SHORT)?.trim().to_string();
                    exec::run_ok("import", &["-window", &id, &f], timeout)?
                }
                _ => exec::run_ok("import", &[&f], timeout)?,
            };
        }
    }
    if !file.exists() {
        return Err(AppError::Other("The screenshot was cancelled.".into()));
    }
    Ok(f)
}

#[derive(Default)]
pub struct Recorder(Mutex<Option<(Child, String)>>);

#[tauri::command]
pub fn record_start(state: State<'_, Arc<Recorder>>, audio: bool) -> AppResult<String> {
    let mut slot = state.0.lock().unwrap();
    if slot.is_some() {
        return Err(AppError::InvalidInput("already recording".into()));
    }
    if std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland") {
        return Err(AppError::Unsupported("Screen recording from Deck needs an X11 session. Use your desktop’s recorder on Wayland.".into()));
    }
    let ffmpeg = crate::environment::which("ffmpeg").ok_or_else(|| AppError::Unsupported("Install ffmpeg to record the screen: sudo apt install ffmpeg".into()))?;
    let size = exec::run_ok("xdpyinfo", &[], exec::SHORT).ok().and_then(|o| o.lines().find_map(|l| l.trim().strip_prefix("dimensions:").map(|d| d.split_whitespace().next().unwrap_or("").to_string())));
    let size = size.or_else(|| crate::personalization::displays().outputs.iter().find(|o| o.primary || o.active).and_then(|o| o.size.clone())).unwrap_or_else(|| "1920x1080".into());
    let dir = home().join("Videos");
    std::fs::create_dir_all(&dir)?;
    let file = dir.join(format!("Recording_{}.mp4", stamp())).to_string_lossy().into_owned();
    let display = std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into());
    let mut args: Vec<String> = vec!["-y".into(), "-f".into(), "x11grab".into(), "-framerate".into(), "30".into(), "-video_size".into(), size, "-i".into(), display];
    if audio {
        args.extend(["-f".into(), "pulse".into(), "-i".into(), "default".into(), "-c:a".into(), "aac".into()]);
    }
    args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "veryfast".into(), "-pix_fmt".into(), "yuv420p".into(), file.clone()]);
    let child = Command::new(ffmpeg).args(&args).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    *slot = Some((child, file.clone()));
    Ok(file)
}

#[tauri::command]
pub fn record_stop(state: State<'_, Arc<Recorder>>) -> AppResult<String> {
    let (mut child, file) = state.0.lock().unwrap().take().ok_or_else(|| AppError::InvalidInput("not recording".into()))?;
    // "q" lets ffmpeg finish the file properly.
    if let Some(mut si) = child.stdin.take() {
        use std::io::Write;
        let _ = si.write_all(b"q");
    }
    for _ in 0..50 {
        if child.try_wait()?.is_some() {
            return Ok(file);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    Ok(file)
}

#[tauri::command]
pub fn record_status(state: State<'_, Arc<Recorder>>) -> Option<String> {
    state.0.lock().unwrap().as_ref().map(|(_, f)| f.clone())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub path: String,
    pub size: u64,
    pub at: i64,
    pub video: bool,
}

pub fn captures() -> Vec<Capture> {
    let mut out: Vec<Capture> = [shots_dir(), home().join("Videos")]
        .iter()
        .flat_map(|d| crate::sysfs::list_dir(d))
        .filter(|p| {
            let n = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            (n.starts_with("Screenshot") && n.ends_with(".png")) || (n.starts_with("Recording_") && n.ends_with(".mp4"))
        })
        .filter_map(|p| {
            let m = std::fs::metadata(&p).ok()?;
            Some(Capture { video: p.extension().is_some_and(|e| e == "mp4"), at: m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64, size: m.len(), path: p.to_string_lossy().into_owned() })
        })
        .collect();
    out.sort_by(|a, b| b.at.cmp(&a.at));
    out.truncate(60);
    out
}

// ---------------------------------------------------------------------------------------------
// QR codes, notes, focus mode, workspaces, recent files

pub fn qr_svg(text: &str) -> AppResult<String> {
    if text.is_empty() || text.len() > 2000 {
        return Err(AppError::InvalidInput("enter up to 2,000 characters".into()));
    }
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| AppError::InvalidInput(e.to_string()))?;
    Ok(code.render::<qrcode::render::svg::Color>().min_dimensions(256, 256).quiet_zone(true).build())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: i64,
    pub title: String,
    pub body: String,
    pub updated: i64,
}

/// Do-not-disturb for desktop notifications. Returns None when the desktop has no such switch.
pub fn focus_get() -> Option<bool> {
    match crate::personalization::desk() {
        crate::personalization::Desk::Xfce => exec::run("xfconf-query", &["-c", "xfce4-notifyd", "-p", "/do-not-disturb"], exec::SHORT).ok().map(|o| o.stdout.trim() == "true"),
        crate::personalization::Desk::Gnome => exec::run_ok("gsettings", &["get", "org.gnome.desktop.notifications", "show-banners"], exec::SHORT).ok().map(|s| s.trim() == "false"),
        _ => None,
    }
}

pub fn focus_set(on: bool) -> AppResult<()> {
    match crate::personalization::desk() {
        crate::personalization::Desk::Xfce => exec::run_ok("xfconf-query", &["-c", "xfce4-notifyd", "-p", "/do-not-disturb", "-n", "-t", "bool", "-s", &on.to_string()], exec::SHORT).map(|_| ()),
        crate::personalization::Desk::Gnome => exec::run_ok("gsettings", &["set", "org.gnome.desktop.notifications", "show-banners", &(!on).to_string()], exec::SHORT).map(|_| ()),
        _ => Err(AppError::Unsupported("do not disturb can be switched from Deck on XFCE and GNOME".into())),
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub index: u32,
    pub name: String,
    pub current: bool,
    pub windows: Vec<(String, String)>,
}

/// Workspaces and their windows. Uses wmctrl when installed, otherwise xdotool and xprop,
/// which most X11 desktops already have.
pub fn workspaces() -> AppResult<Vec<Workspace>> {
    if crate::environment::which("wmctrl").is_some() {
        return workspaces_wmctrl();
    }
    if crate::environment::which("xdotool").is_none() {
        return Err(AppError::Unsupported("Workspace overview needs wmctrl or xdotool: sudo apt install wmctrl".into()));
    }
    let count: u32 = exec::run_ok("xdotool", &["get_num_desktops"], exec::SHORT)?.trim().parse().unwrap_or(1);
    let current: u32 = exec::run_ok("xdotool", &["get_desktop"], exec::SHORT)?.trim().parse().unwrap_or(0);
    // _NET_DESKTOP_NAMES(UTF8_STRING) = "1", "2", "3"
    let names: Vec<String> = exec::run_ok("xprop", &["-root", "_NET_DESKTOP_NAMES"], exec::SHORT)
        .ok()
        .and_then(|o| o.split_once('=').map(|(_, v)| v.split(',').map(|x| x.trim().trim_matches('"').to_string()).collect()))
        .unwrap_or_default();
    Ok((0..count)
        .map(|i| {
            let ids = exec::run("xdotool", &["search", "--desktop", &i.to_string(), "--onlyvisible", "--name", "."], exec::SHORT).map(|o| o.stdout).unwrap_or_default();
            let windows = ids
                .lines()
                .filter_map(|id| {
                    let title = exec::run_ok("xdotool", &["getwindowname", id.trim()], exec::SHORT).ok()?.trim().to_string();
                    let hex = format!("{:#x}", id.trim().parse::<u64>().ok()?);
                    // Panels and desktop backgrounds have no useful title.
                    (!title.is_empty() && title != "Desktop" && !title.starts_with("xfce4-panel")).then_some((hex, title))
                })
                .collect();
            Workspace { index: i, current: i == current, name: names.get(i as usize).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| (i + 1).to_string()), windows }
        })
        .collect())
}

fn workspaces_wmctrl() -> AppResult<Vec<Workspace>> {
    let desks = exec::run_ok("wmctrl", &["-d"], exec::SHORT)?;
    let wins = exec::run_ok("wmctrl", &["-l"], exec::SHORT).unwrap_or_default();
    Ok(desks
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            let index: u32 = f.first()?.parse().ok()?;
            Some(Workspace {
                index,
                current: f.get(1) == Some(&"*"),
                name: f.last().unwrap_or(&"").to_string(),
                windows: wins
                    .lines()
                    .filter_map(|w| {
                        let p: Vec<&str> = w.splitn(4, char::is_whitespace).filter(|x| !x.is_empty()).collect();
                        (p.get(1)?.parse::<i32>().ok()? == index as i32).then(|| (p[0].to_string(), p.get(3).unwrap_or(&"").trim().to_string()))
                    })
                    .collect(),
            })
        })
        .collect())
}

pub fn recent_files() -> Vec<(String, i64)> {
    let text = std::fs::read_to_string(home().join(".local/share/recently-used.xbel")).unwrap_or_default();
    let mut out: Vec<(String, i64)> = text
        .split("<bookmark ")
        .skip(1)
        .filter_map(|b| {
            let href = b.split("href=\"").nth(1)?.split('"').next()?;
            let modified = b.split("modified=\"").nth(1)?.split('"').next()?;
            let path = urlencoding::decode(href.strip_prefix("file://")?).ok()?.into_owned();
            let t = exec_free_parse_iso(modified)?;
            std::path::Path::new(&path).exists().then_some((path, t))
        })
        .collect();
    out.sort_by(|a, b| b.1.cmp(&a.1));
    out.truncate(30);
    out
}

/// Parse "2026-11-27T10:11:12.123Z" to epoch ms without a date library.
fn exec_free_parse_iso(s: &str) -> Option<i64> {
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|x| x.parse::<i64>().ok());
    let (y, m, day) = (d.next()??, d.next()??, d.next()??);
    let mut t = time.trim_end_matches('Z').split(':');
    let (h, mi) = (t.next()?.parse::<i64>().ok()?, t.next()?.parse::<i64>().ok()?);
    let sec = t.next()?.split('.').next()?.parse::<i64>().ok()?;
    // Days from civil (Howard Hinnant's algorithm).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Some(((days * 24 + h) * 60 + mi) * 60_000 + sec * 1000)
}

#[cfg(test)]
mod tests {
    #[test]
    fn iso_and_qr() {
        assert_eq!(super::exec_free_parse_iso("1970-01-02T00:00:01.5Z"), Some(86_401_000));
        assert!(super::qr_svg("https://example.com").unwrap().starts_with("<?xml"));
        assert!(super::qr_svg("").is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};

#[tauri::command]
pub async fn shot_take(app: AppHandle, kind: String, delay: u32) -> AppResult<String> {
    let r = blocking(move || screenshot(&kind, delay)).await;
    if let Ok(p) = &r {
        let _ = app.emit("capture", p);
    }
    r
}

#[tauri::command]
pub async fn shot_list() -> AppResult<Vec<Capture>> {
    blocking(|| Ok(captures())).await
}

#[tauri::command]
pub fn qr_make(text: String) -> AppResult<String> {
    qr_svg(&text)
}

#[tauri::command]
pub fn notes_list(app: AppHandle) -> AppResult<Vec<Note>> {
    let db = app.state::<Db>();
    let conn = db.conn();
    let mut st = conn.prepare("SELECT id, title, body, updated FROM notes ORDER BY updated DESC")?;
    let rows = st.query_map([], |r| Ok(Note { id: r.get(0)?, title: r.get(1)?, body: r.get(2)?, updated: r.get(3)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[tauri::command]
pub fn notes_save(app: AppHandle, id: Option<i64>, title: String, body: String) -> AppResult<i64> {
    if title.len() > 200 || body.len() > 200_000 {
        return Err(AppError::InvalidInput("note is too long".into()));
    }
    let db = app.state::<Db>();
    let conn = db.conn();
    match id {
        Some(i) => {
            conn.execute("UPDATE notes SET title = ?1, body = ?2, updated = ?3 WHERE id = ?4", params![title, body, now_ms(), i])?;
            Ok(i)
        }
        None => {
            conn.execute("INSERT INTO notes (title, body, updated) VALUES (?1, ?2, ?3)", params![title, body, now_ms()])?;
            Ok(conn.last_insert_rowid())
        }
    }
}

#[tauri::command]
pub fn notes_delete(app: AppHandle, id: i64) -> AppResult<()> {
    app.state::<Db>().conn().execute("DELETE FROM notes WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub fn focus_status() -> Option<bool> {
    focus_get()
}

#[tauri::command]
pub fn focus_toggle(app: AppHandle, on: bool) -> AppResult<()> {
    let r = focus_set(on);
    record_in(&app, "productivity", if on { "focus on" } else { "focus off" }, "do not disturb", &r);
    r
}

#[tauri::command]
pub async fn workspaces_list() -> AppResult<Vec<Workspace>> {
    blocking(workspaces).await
}

#[tauri::command]
pub fn workspace_switch(index: Option<u32>, window: Option<String>) -> AppResult<()> {
    let wmctrl = crate::environment::which("wmctrl").is_some();
    match (index, window) {
        (Some(i), _) if wmctrl => exec::run_ok("wmctrl", &["-s", &i.to_string()], exec::SHORT).map(|_| ()),
        (Some(i), _) => exec::run_ok("xdotool", &["set_desktop", &i.to_string()], exec::SHORT).map(|_| ()),
        (_, Some(w)) if w.starts_with("0x") && w.len() < 20 && w[2..].chars().all(|c| c.is_ascii_hexdigit()) => {
            if wmctrl {
                exec::run_ok("wmctrl", &["-ia", &w], exec::SHORT).map(|_| ())
            } else {
                let id = u64::from_str_radix(&w[2..], 16).map_err(|_| AppError::InvalidInput("bad window id".into()))?.to_string();
                exec::run_ok("xdotool", &["windowactivate", &id], exec::SHORT).map(|_| ())
            }
        }
        _ => Err(AppError::InvalidInput("nothing to switch to".into())),
    }
}

#[tauri::command]
pub async fn recent_list() -> AppResult<Vec<(String, i64)>> {
    blocking(|| Ok(recent_files())).await
}

#[tauri::command]
pub fn notify_now(app: AppHandle, title: String, body: String) {
    crate::automation::send_notification(&app, &title.chars().take(100).collect::<String>(), &body.chars().take(300).collect::<String>(), "productivity");
}
