//! File Manager extras: network shares (SFTP, SMB/Windows, FTP, WebDAV) mounted through GVfs
//! (`gio mount`), disk images (ISO, IMG) attached read-only through udisks, and renaming many
//! files at once. A mounted share appears as an ordinary folder under /run/user/UID/gvfs.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::filesystem::{checked, checked_name};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    /// Folder to browse.
    pub path: String,
    pub label: String,
    /// sftp, smb, ftp, dav…
    pub kind: String,
    /// Address to disconnect with.
    pub uri: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Image {
    pub device: String,
    pub file: String,
    pub mount: Option<String>,
}

fn gvfs_dir() -> PathBuf {
    let uid = unsafe { libc::getuid() };
    std::env::var("XDG_RUNTIME_DIR").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from(format!("/run/user/{uid}"))).join("gvfs")
}

/// "sftp:host=10.0.0.5,user=bob" -> ("sftp", {host, user, share, prefix…})
fn parse_gvfs_name(name: &str) -> Option<(String, Vec<(String, String)>)> {
    let (kind, rest) = name.split_once(':')?;
    let kv = rest.split(',').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_string(), urlencoding::decode(v).map(|s| s.into_owned()).unwrap_or_else(|_| v.to_string()))).collect();
    Some((kind.to_string(), kv))
}

fn gvfs_uri(kind: &str, kv: &[(String, String)]) -> Option<String> {
    let get = |k: &str| kv.iter().find(|(x, _)| x == k).map(|(_, v)| v.as_str());
    let host = get("host")?;
    let user = get("user").map(|u| format!("{u}@")).unwrap_or_default();
    let port = get("port").map(|p| format!(":{p}")).unwrap_or_default();
    let tail = get("share").or(get("prefix")).map(|s| format!("/{}", s.trim_start_matches('/'))).unwrap_or_default();
    let scheme = match kind {
        "smb-share" => "smb",
        "ftp" if get("ssl").is_some() => "ftps",
        "dav" if get("ssl") == Some("true") => "davs",
        k => k,
    };
    Some(format!("{scheme}://{user}{host}{port}{tail}"))
}

pub fn shares() -> Vec<Share> {
    let dir = gvfs_dir();
    let mut out: Vec<Share> = fs::read_dir(&dir)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    let (kind, kv) = parse_gvfs_name(&name)?;
                    // Phones (mtp) and cameras (gphoto2) are devices, not shares.
                    if matches!(kind.as_str(), "mtp" | "gphoto2" | "afc") {
                        return None;
                    }
                    let get = |k: &str| kv.iter().find(|(x, _)| x == k).map(|(_, v)| v.clone());
                    let label = match (get("share"), get("host")) {
                        (Some(s), Some(h)) => format!("{s} on {h}"),
                        (None, Some(h)) => get("user").map(|u| format!("{u}@{h}")).unwrap_or(h),
                        _ => name.clone(),
                    };
                    Some(Share { path: e.path().to_string_lossy().into_owned(), uri: gvfs_uri(&kind, &kv), kind: kind.replace("-share", ""), label })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.label.cmp(&b.label));
    out
}

fn checked_uri(uri: &str) -> AppResult<&str> {
    let uri = uri.trim();
    let scheme = uri.split_once("://").map(|x| x.0).unwrap_or("");
    if !matches!(scheme, "sftp" | "smb" | "ftp" | "ftps" | "dav" | "davs") || uri.len() > 1024 || uri.contains(['\n', '\r', '\0', ' ']) || uri.split_once("://").is_some_and(|(_, r)| r.is_empty()) {
        return Err(AppError::InvalidInput("enter an address such as sftp://user@server or smb://server/share".into()));
    }
    Ok(uri)
}

/// Connect to a share. `trust_host` answers "log in anyway" when an SFTP server is new to this
/// computer; the first attempt never does, so the user sees the question first.
pub fn connect(uri: &str, user: Option<&str>, password: Option<&str>, domain: Option<&str>, trust_host: bool) -> AppResult<String> {
    let uri = checked_uri(uri)?;
    for v in [user, password, domain].into_iter().flatten() {
        if v.contains(['\n', '\r', '\0']) {
            return Err(AppError::InvalidInput("line breaks are not allowed".into()));
        }
    }
    // gio asks its questions on stdin, in this order.
    let mut answers = String::new();
    if trust_host {
        answers.push_str("1\n");
    }
    if uri.starts_with("smb://") {
        answers.push_str(&format!("{}\n{}\n", user.unwrap_or(""), domain.unwrap_or("WORKGROUP")));
    } else if let Some(u) = user.filter(|u| !u.is_empty()) {
        if !uri.contains('@') {
            answers.push_str(&format!("{u}\n"));
        }
    }
    answers.push_str(&format!("{}\n", password.unwrap_or("")));
    let o = exec::run_full("gio", &["mount", uri], &[], None, Some(answers.as_bytes()), exec::LONG)?;
    let out = format!("{}{}", o.stdout, o.stderr);
    if out.contains("identity of the remote computer is unknown") || out.contains("Can’t verify the identity") || out.contains("Can't verify the identity") {
        let fp = out.lines().find(|l| l.contains("fingerprint") || l.contains("SHA256")).map(str::trim).unwrap_or("").to_string();
        return Err(AppError::Other(format!("UNKNOWN_HOST {fp}")));
    }
    if !o.ok() && !out.contains("already mounted") {
        let msg = out.lines().map(str::trim).rfind(|l| l.starts_with("gio:") || l.contains("rror")).unwrap_or("Could not connect.").trim_start_matches("gio: ").to_string();
        return Err(AppError::Other(if msg.contains("Permission denied") || msg.contains("Password") || msg.contains("Login") { "The server refused the user name or password.".into() } else { msg }));
    }
    // The new mount's folder.
    let host = uri.split_once("://").map(|x| x.1).unwrap_or("").split('/').next().unwrap_or("").rsplit('@').next().unwrap_or("").split(':').next().unwrap_or("").to_string();
    Ok(shares().into_iter().find(|s| s.uri.as_deref().is_some_and(|u| u.contains(&host))).map(|s| s.path).unwrap_or_else(|| gvfs_dir().to_string_lossy().into_owned()))
}

pub fn disconnect(uri: &str) -> AppResult<()> {
    let uri = checked_uri(uri)?;
    exec::run_ok("gio", &["mount", "-u", uri], exec::LONG)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Disk images

fn mountpoint(dev: &str) -> Option<String> {
    exec::run_ok("findmnt", &["-n", "-o", "TARGET", "-S", dev], exec::SHORT).ok().and_then(|s| s.lines().next().map(|l| l.trim().to_string())).filter(|s| !s.is_empty())
}

pub fn images() -> Vec<Image> {
    let out = exec::run_ok("losetup", &["--list", "--json"], exec::SHORT).unwrap_or_default();
    let v: Value = serde_json::from_str(&out).unwrap_or(Value::Null);
    v["loopdevices"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|d| {
                    let device = d["name"].as_str()?.to_string();
                    let file = d["back-file"].as_str()?.trim_end_matches(" (deleted)").to_string();
                    // Snap packages are loop devices too; they are not the user's images.
                    if file.starts_with("/var/lib/snapd") {
                        return None;
                    }
                    // Partitions of the image (loop0p1) hold the files when there are any.
                    let mount = mountpoint(&device).or_else(|| (1..=8).find_map(|n| mountpoint(&format!("{device}p{n}"))));
                    Some(Image { device, file, mount })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Attach an image read-only and mount it; returns the folder with its files.
pub fn mount_image(path: &str) -> AppResult<String> {
    let p = checked(path)?;
    if !p.is_file() {
        return Err(AppError::InvalidInput("not a file".into()));
    }
    let file = p.to_string_lossy().into_owned();
    if let Some(i) = images().into_iter().find(|i| i.file == file) {
        if let Some(m) = i.mount {
            return Ok(m);
        }
    }
    let out = exec::run_ok("udisksctl", &["loop-setup", "-r", "-f", &file, "--no-user-interaction"], exec::LONG).or_else(|_| exec::run_ok("udisksctl", &["loop-setup", "-r", "-f", &file], exec::LONG))?;
    // "Mapped file X as /dev/loop12."
    let dev = out.split(" as ").nth(1).map(|s| s.trim().trim_end_matches('.').to_string()).ok_or_else(|| AppError::Other("udisks did not report the device".into()))?;
    // Desktops often mount it on their own a moment later.
    for _ in 0..10 {
        if let Some(m) = mountpoint(&dev).or_else(|| mountpoint(&format!("{dev}p1"))) {
            return Ok(m);
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    let target = if Path::new(&format!("{dev}p1")).exists() { format!("{dev}p1") } else { dev };
    let m = exec::run_ok("udisksctl", &["mount", "-b", &target], exec::LONG)?;
    // "Mounted /dev/loop12 at /media/user/LABEL"
    m.split(" at ").nth(1).map(|s| s.trim().trim_end_matches('.').to_string()).ok_or_else(|| AppError::Other("udisks did not report where it mounted the image".into()))
}

pub fn eject_image(device: &str) -> AppResult<()> {
    if !device.starts_with("/dev/loop") || !device[9..].chars().all(|c| c.is_ascii_digit()) || device.len() <= 9 {
        return Err(AppError::InvalidInput("not a disk image device".into()));
    }
    for part in std::iter::once(device.to_string()).chain((1..=8).map(|n| format!("{device}p{n}"))) {
        if mountpoint(&part).is_some() {
            exec::run_ok("udisksctl", &["unmount", "-b", &part], exec::LONG)?;
        }
    }
    exec::run_ok("udisksctl", &["loop-delete", "-b", device], exec::LONG)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Batch rename

/// Rename many files at once. Every new name is checked before anything moves: no duplicates,
/// and no clash with a file that is not part of the batch. Names that swap or shift (a→b, b→c)
/// work because files first move to temporary names. If a step fails, done steps are undone.
pub fn batch_rename(items: &[(String, String)]) -> AppResult<usize> {
    if items.is_empty() || items.len() > 5000 {
        return Err(AppError::InvalidInput("choose 1 to 5,000 files".into()));
    }
    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (path, name) in items {
        let from = checked(path)?;
        let to = from.parent().ok_or_else(|| AppError::InvalidInput("cannot rename /".into()))?.join(checked_name(name)?);
        if from != to {
            plan.push((from, to));
        }
    }
    let sources: HashSet<&PathBuf> = plan.iter().map(|(f, _)| f).collect();
    let mut targets = HashSet::new();
    for (_, to) in &plan {
        if !targets.insert(to) {
            return Err(AppError::InvalidInput(format!("two files would both be called “{}”", to.file_name().unwrap_or_default().to_string_lossy())));
        }
        if fs::symlink_metadata(to).is_ok() && !sources.contains(to) {
            return Err(AppError::InvalidInput(format!("“{}” already exists", to.file_name().unwrap_or_default().to_string_lossy())));
        }
    }
    let tag = format!(".deck-rename-{}", std::process::id());
    let temps: Vec<PathBuf> = plan.iter().enumerate().map(|(i, (f, _))| f.with_file_name(format!("{tag}-{i}"))).collect();
    let mut moved = 0;
    let undo = |n: usize, stage2: usize| {
        for i in (0..stage2).rev() {
            let _ = fs::rename(&plan[i].1, &temps[i]);
        }
        for i in (0..n).rev() {
            let _ = fs::rename(&temps[i], &plan[i].0);
        }
    };
    for (i, (from, _)) in plan.iter().enumerate() {
        if let Err(e) = fs::rename(from, &temps[i]) {
            undo(i, 0);
            return Err(e.into());
        }
        moved = i + 1;
    }
    for (i, (_, to)) in plan.iter().enumerate() {
        if let Err(e) = fs::rename(&temps[i], to) {
            undo(moved, i);
            return Err(e.into());
        }
    }
    Ok(plan.len())
}

#[cfg(test)]
mod tests {
    #[test]
    fn gvfs_names() {
        let (k, kv) = super::parse_gvfs_name("sftp:host=10.0.0.5,user=bob").unwrap();
        assert_eq!(super::gvfs_uri(&k, &kv).as_deref(), Some("sftp://bob@10.0.0.5"));
        let (k, kv) = super::parse_gvfs_name("smb-share:server=nas,share=media,host=nas").unwrap();
        assert_eq!(super::gvfs_uri(&k, &kv).as_deref(), Some("smb://nas/media"));
        assert!(super::checked_uri("sftp://me@host").is_ok());
        assert!(super::checked_uri("file:///etc").is_err());
    }

    #[test]
    fn batch_rename_swaps() {
        let dir = std::env::temp_dir().join(format!("deck-br-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for n in ["a", "b", "c"] {
            std::fs::write(dir.join(n), n).unwrap();
        }
        let p = |n: &str| dir.join(n).to_string_lossy().into_owned();
        // a->b, b->a (swap), c->d
        assert_eq!(super::batch_rename(&[(p("a"), "b".into()), (p("b"), "a".into()), (p("c"), "d".into())]).unwrap(), 3);
        assert_eq!(std::fs::read_to_string(dir.join("a")).unwrap(), "b");
        assert_eq!(std::fs::read_to_string(dir.join("b")).unwrap(), "a");
        assert_eq!(std::fs::read_to_string(dir.join("d")).unwrap(), "c");
        // Duplicate targets and clashes are refused before anything moves.
        assert!(super::batch_rename(&[(p("a"), "x".into()), (p("b"), "x".into())]).is_err());
        assert!(super::batch_rename(&[(p("a"), "d".into())]).is_err());
        assert!(dir.join("a").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn shares_list() -> AppResult<(Vec<Share>, Vec<Image>)> {
    blocking(|| Ok((shares(), images()))).await
}

#[tauri::command]
pub async fn shares_connect(app: AppHandle, uri: String, user: Option<String>, password: Option<String>, domain: Option<String>, trust_host: bool) -> AppResult<String> {
    let target = uri.clone();
    let r = blocking(move || connect(&uri, user.as_deref(), password.as_deref(), domain.as_deref(), trust_host)).await;
    record_in(&app, "files", "connect to server", &target, &r);
    r
}

#[tauri::command]
pub async fn shares_disconnect(app: AppHandle, uri: String) -> AppResult<()> {
    let target = uri.clone();
    let r = blocking(move || disconnect(&uri)).await;
    record_in(&app, "files", "disconnect", &target, &r);
    r
}

#[tauri::command]
pub async fn image_mount(app: AppHandle, path: String) -> AppResult<String> {
    let target = path.clone();
    let r = blocking(move || mount_image(&path)).await;
    record_in(&app, "files", "mount image", &target, &r);
    r
}

#[tauri::command]
pub async fn image_eject(app: AppHandle, device: String) -> AppResult<()> {
    let target = device.clone();
    let r = blocking(move || eject_image(&device)).await;
    record_in(&app, "files", "eject image", &target, &r);
    r
}

#[tauri::command]
pub async fn fs_batch_rename(app: AppHandle, items: Vec<(String, String)>) -> AppResult<usize> {
    let target = format!("{} files", items.len());
    let renames: Vec<_> = items.iter().map(|(p, n)| (PathBuf::from(p), PathBuf::from(p).with_file_name(n.trim()))).filter(|(f, t)| f != t).collect();
    let r = blocking(move || batch_rename(&items)).await;
    // Undo goes one by one and never replaces, so names that swapped or shifted are not offered.
    let olds: HashSet<&PathBuf> = renames.iter().map(|(f, _)| f).collect();
    if r.is_ok() && !renames.iter().any(|(_, t)| olds.contains(t)) {
        let steps = renames.into_iter().map(|(from, to)| crate::files::undo::Step::Moved { from, to }).collect();
        crate::files::undo::push(&app, format!("Rename {target}"), steps);
    }
    record_in(&app, "files", "batch rename", &target, &r);
    r
}
