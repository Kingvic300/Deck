//! Startup disks: drives mounted at boot through /etc/fstab. Deck adds an entry for a partition
//! by its UUID with `nofail` (a missing drive never stops the computer from starting), checks the
//! whole new file with `findmnt --verify` before writing it, keeps the previous file as
//! /etc/fstab.deck-backup, and never removes the entries the system needs to boot.

use std::fs;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;

const FSTAB: &str = "/etc/fstab";
const BACKUP: &str = "/etc/fstab.deck-backup";
const MARK: &str = "# Added by Deck (Storage > Startup disks)";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Line number in /etc/fstab (from 0), to remove it by.
    pub line: usize,
    pub source: String,
    pub device: Option<String>,
    pub label: Option<String>,
    pub mountpoint: String,
    pub fstype: String,
    pub options: String,
    pub mounted: bool,
    /// Needed to boot (/, /boot, /boot/efi, /usr, /var, swap): Deck will not remove it.
    pub protected: bool,
    pub by_deck: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Partition {
    pub device: String,
    pub uuid: String,
    pub fstype: String,
    pub label: Option<String>,
    pub size: String,
    pub mountpoint: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupDisks {
    pub entries: Vec<Entry>,
    /// Partitions with a file system that are not in /etc/fstab yet.
    pub candidates: Vec<Partition>,
    pub backup: Option<String>,
}

fn partitions() -> Vec<Value> {
    fn walk(v: &Value, out: &mut Vec<Value>) {
        for d in v.as_array().into_iter().flatten() {
            out.push(d.clone());
            walk(&d["children"], out);
        }
    }
    let out = exec::run_ok("lsblk", &["-J", "-o", "NAME,PATH,UUID,FSTYPE,LABEL,SIZE,MOUNTPOINT,TYPE"], exec::SHORT).unwrap_or_default();
    let v: Value = serde_json::from_str(&out).unwrap_or(Value::Null);
    let mut list = Vec::new();
    walk(&v["blockdevices"], &mut list);
    list
}

fn unescape(s: &str) -> String {
    s.replace("\\040", " ").replace("\\011", "\t")
}

fn protected(mp: &str, fstype: &str) -> bool {
    fstype == "swap" || matches!(mp, "/" | "/boot" | "/boot/efi" | "/efi" | "/usr" | "/var" | "/home" | "none")
}

pub fn status() -> AppResult<StartupDisks> {
    let text = fs::read_to_string(FSTAB)?;
    let parts = partitions();
    let lines: Vec<&str> = text.lines().collect();
    let mut entries = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        let t = l.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        let f: Vec<&str> = t.split_whitespace().collect();
        if f.len() < 3 {
            continue;
        }
        let source = f[0].to_string();
        let part = parts.iter().find(|p| {
            let uuid = p["uuid"].as_str().unwrap_or("");
            (!uuid.is_empty() && source == format!("UUID={uuid}")) || p["path"].as_str() == Some(&source) || p["label"].as_str().is_some_and(|lab| source == format!("LABEL={lab}"))
        });
        let mountpoint = unescape(f[1]);
        let mounted = mountpoint != "none" && exec::run("findmnt", &["-n", "--mountpoint", &mountpoint], exec::SHORT).is_ok_and(|o| o.ok());
        entries.push(Entry {
            line: i,
            device: part.and_then(|p| p["path"].as_str().map(String::from)),
            label: part.and_then(|p| p["label"].as_str().map(String::from)),
            protected: protected(&mountpoint, f[2]),
            by_deck: i > 0 && lines[i - 1].trim() == MARK,
            fstype: f[2].into(),
            options: f.get(3).unwrap_or(&"defaults").to_string(),
            mounted: mounted || (f[2] == "swap" && part.and_then(|p| p["mountpoint"].as_str()) == Some("[SWAP]")),
            mountpoint,
            source,
        });
    }
    let used: Vec<String> = entries.iter().map(|e| e.source.clone()).collect();
    let candidates = parts
        .iter()
        .filter(|p| matches!(p["type"].as_str(), Some("part" | "disk" | "crypt" | "lvm")))
        .filter_map(|p| {
            let uuid = p["uuid"].as_str()?.to_string();
            let fstype = p["fstype"].as_str()?.to_string();
            if !matches!(fstype.as_str(), "ext4" | "ext3" | "ext2" | "xfs" | "btrfs" | "ntfs" | "exfat" | "vfat" | "f2fs") || used.contains(&format!("UUID={uuid}")) {
                return None;
            }
            let mp = p["mountpoint"].as_str().map(String::from);
            // The running system's own partitions are already handled.
            if mp.as_deref().is_some_and(|m| protected(m, &fstype)) {
                return None;
            }
            Some(Partition { device: p["path"].as_str().unwrap_or("").into(), uuid, fstype, label: p["label"].as_str().map(String::from), size: p["size"].as_str().unwrap_or("").into(), mountpoint: mp })
        })
        .collect();
    Ok(StartupDisks { entries, candidates, backup: std::path::Path::new(BACKUP).exists().then(|| BACKUP.to_string()) })
}

fn checked_mountpoint(mp: &str) -> AppResult<&str> {
    let ok = mp.starts_with('/')
        && mp.len() > 1
        && mp.len() < 256
        && !mp.ends_with('/')
        && !mp.contains("..")
        && mp.chars().all(|c| c.is_ascii_alphanumeric() || "/_-.".contains(c))
        && ["/mnt/", "/media/", "/srv/", "/data", "/home/"].iter().any(|p| mp.starts_with(p));
    if ok && !protected(mp, "") {
        Ok(mp)
    } else {
        Err(AppError::InvalidInput("choose a folder under /mnt, /media, /srv or your home, using letters, digits, - _ and .".into()))
    }
}

/// Options that make a drive safe to list at boot and usable by the user.
fn options_for(fstype: &str) -> (String, String, u8) {
    let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
    let base = "defaults,nofail,x-systemd.device-timeout=10s";
    match fstype {
        "ntfs" => {
            let ntfs3 = fs::read_to_string("/proc/filesystems").unwrap_or_default().contains("ntfs3") || exec::run("modinfo", &["ntfs3"], exec::SHORT).is_ok_and(|o| o.ok());
            (if ntfs3 { "ntfs3" } else { "ntfs-3g" }.into(), format!("{base},uid={uid},gid={gid},umask=022"), 0)
        }
        "exfat" | "vfat" => (fstype.into(), format!("{base},uid={uid},gid={gid},umask=022"), 0),
        "ext4" | "ext3" | "ext2" | "xfs" | "f2fs" => (fstype.into(), base.into(), 2),
        other => (other.into(), base.into(), 0),
    }
}

/// Write a new fstab after `findmnt --verify` accepts it, reload systemd, and optionally create
/// and mount one folder, all in one password prompt.
fn install(text: &str, mount: Option<&str>) -> AppResult<()> {
    let tmp = std::env::temp_dir().join(format!("deck-fstab-{}", std::process::id()));
    fs::write(&tmp, text)?;
    let check = exec::run("findmnt", &["--verify", "--tab-file", &tmp.to_string_lossy()], exec::SHORT);
    let _ = fs::remove_file(&tmp);
    let check = check?;
    let report = format!("{}{}", check.stdout, check.stderr);
    if !check.ok() || report.lines().any(|l| l.contains("[E]")) {
        let err = report.lines().find(|l| l.contains("[E]")).unwrap_or("the new /etc/fstab did not pass findmnt --verify");
        return Err(AppError::Other(format!("Not saved: {}", err.trim())));
    }
    const SCRIPT: &str = r#"set -e; cp -p /etc/fstab "$1"; cat > /etc/fstab; systemctl daemon-reload; if [ -n "$2" ]; then mkdir -p -- "$2"; mountpoint -q -- "$2" || mount -- "$2"; fi"#;
    exec::privileged_stdin("sh", &["-c", SCRIPT, "sh", BACKUP, mount.unwrap_or("")], Some(text.as_bytes()), exec::LONG)?;
    Ok(())
}

/// Mount the partition with this UUID at `mountpoint` on every start, and mount it now.
pub fn add(uuid: &str, mountpoint: &str) -> AppResult<()> {
    let mp = checked_mountpoint(mountpoint)?;
    let st = status()?;
    let part = st.candidates.iter().find(|p| p.uuid == uuid).ok_or_else(|| AppError::InvalidInput("that partition is not available to add".into()))?;
    if st.entries.iter().any(|e| e.mountpoint == mp) {
        return Err(AppError::InvalidInput(format!("{mp} is already used in /etc/fstab")));
    }
    let (fstype, opts, pass) = options_for(&part.fstype);
    let mut text = fs::read_to_string(FSTAB)?;
    if !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&format!("{MARK}\nUUID={uuid}\t{mp}\t{fstype}\t{opts}\t0\t{pass}\n"));
    install(&text, Some(mp))
}

/// Stop mounting an entry at boot. The drive stays mounted until it is unmounted or the
/// computer restarts.
pub fn remove(line: usize) -> AppResult<()> {
    let st = status()?;
    let e = st.entries.iter().find(|e| e.line == line).ok_or_else(|| AppError::InvalidInput("entry not found".into()))?;
    if e.protected {
        return Err(AppError::InvalidInput(format!("{} is needed to start the computer; Deck does not remove it", e.mountpoint)));
    }
    let text = fs::read_to_string(FSTAB)?;
    let lines: Vec<&str> = text.lines().collect();
    let out: Vec<&str> = lines.iter().enumerate().filter(|(i, l)| *i != line && !(*i + 1 == line && l.trim() == MARK)).map(|(_, l)| *l).collect();
    install(&(out.join("\n") + "\n"), None)
}

#[cfg(test)]
mod tests {
    #[test]
    fn checks() {
        assert!(super::checked_mountpoint("/mnt/data").is_ok());
        assert!(super::checked_mountpoint("/").is_err());
        assert!(super::checked_mountpoint("/etc/x").is_err());
        assert!(super::checked_mountpoint("/mnt/a b").is_err());
        assert!(super::checked_mountpoint("/mnt/../etc").is_err());
        assert!(super::protected("/boot/efi", "vfat"));
        assert!(super::options_for("ext4").1.contains("nofail"));
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn fstab_status() -> AppResult<StartupDisks> {
    blocking(status).await
}

#[tauri::command]
pub async fn fstab_add(app: AppHandle, uuid: String, mountpoint: String) -> AppResult<()> {
    let target = format!("{uuid} at {mountpoint}");
    let r = blocking(move || add(&uuid, &mountpoint)).await;
    record_in(&app, "storage", "startup disk added", &target, &r);
    r
}

#[tauri::command]
pub async fn fstab_remove(app: AppHandle, line: usize) -> AppResult<()> {
    let target = format!("line {}", line + 1);
    let r = blocking(move || remove(line)).await;
    record_in(&app, "storage", "startup disk removed", &target, &r);
    r
}
