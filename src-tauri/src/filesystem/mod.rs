//! File manager backend: listing, metadata, create, rename, copy, move and the FreeDesktop
//! trash. Every path from the frontend is validated as absolute and normalized; the OS
//! enforces permissions, and permission errors come back as `kind: "permission"`.

pub mod tools;
pub mod trash;
pub mod viewer;

use std::collections::HashMap;
use std::fs::{self, Metadata};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    /// "dir", "file", "symlink" or "other" (sockets, devices, FIFOs).
    pub kind: &'static str,
    /// For symlinks: whether the target is a directory, so it can be browsed into.
    pub target_is_dir: bool,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub modified: Option<i64>,
    pub mode: u32,
    pub hidden: bool,
    pub readable: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
    /// Hidden entries left out because `show_hidden` was false.
    pub hidden_count: usize,
    pub writable: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Properties {
    pub entry: Entry,
    pub permissions: String,
    pub octal: String,
    pub owner: String,
    pub group: String,
    pub uid: u32,
    pub gid: u32,
    pub link_target: Option<String>,
    pub hard_links: u64,
    pub inode: u64,
    pub device: u64,
    pub accessed: Option<i64>,
    pub created: Option<i64>,
    /// Number of direct children, for directories.
    pub children: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub label: String,
    pub path: String,
}

/// Validate a path from the frontend: absolute, no `..`, no NUL. Returns it normalized.
pub fn checked(path: &str) -> AppResult<PathBuf> {
    if path.contains('\0') {
        return Err(AppError::InvalidInput("path contains a NUL byte".into()));
    }
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(AppError::InvalidInput(format!("not an absolute path: {path}")));
    }
    let mut out = PathBuf::from("/");
    for c in p.components() {
        match c {
            Component::RootDir | Component::CurDir => {}
            Component::Normal(s) => out.push(s),
            Component::ParentDir => return Err(AppError::InvalidInput("`..` is not allowed in paths".into())),
            Component::Prefix(_) => return Err(AppError::InvalidInput("invalid path".into())),
        }
    }
    Ok(out)
}

/// Validate a single file name typed by the user.
pub fn checked_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err(AppError::InvalidInput("enter a name".into()));
    }
    if name.contains('/') || name.contains('\0') {
        return Err(AppError::InvalidInput("names cannot contain “/”".into()));
    }
    if name.len() > 255 {
        return Err(AppError::InvalidInput("name is longer than 255 bytes".into()));
    }
    Ok(name)
}

fn millis(t: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    t.ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

pub(crate) fn entry(path: &Path, meta: &Metadata) -> Entry {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "/".into());
    let ft = meta.file_type();
    let kind = if ft.is_symlink() {
        "symlink"
    } else if ft.is_dir() {
        "dir"
    } else if ft.is_file() {
        "file"
    } else {
        "other"
    };
    let target_is_dir = ft.is_symlink() && fs::metadata(path).is_ok_and(|m| m.is_dir());
    Entry {
        hidden: name.starts_with('.'),
        readable: access(path, R_OK),
        path: path.to_string_lossy().into_owned(),
        name,
        kind,
        target_is_dir,
        size: meta.len(),
        modified: millis(meta.modified()),
        mode: meta.permissions().mode(),
    }
}

const R_OK: u32 = 4;
const W_OK: u32 = 2;

/// Approximate access check from mode bits and the current uid/gid (no extra crate needed).
fn access(path: &Path, want: u32) -> bool {
    let Ok(m) = fs::metadata(path) else { return false };
    let uid = current_uid();
    if uid == 0 {
        return true;
    }
    let mode = m.permissions().mode();
    let bits = if m.uid() == uid {
        (mode >> 6) & 7
    } else if user_gids().contains(&m.gid()) {
        (mode >> 3) & 7
    } else {
        mode & 7
    };
    bits & want == want
}

pub(crate) fn writable(path: &Path) -> bool {
    access(path, W_OK)
}

fn current_uid() -> u32 {
    static UID: OnceLock<u32> = OnceLock::new();
    *UID.get_or_init(|| fs::metadata("/proc/self").map(|m| m.uid()).unwrap_or(u32::MAX))
}

fn user_gids() -> &'static Vec<u32> {
    static GIDS: OnceLock<Vec<u32>> = OnceLock::new();
    GIDS.get_or_init(|| {
        let status = fs::read_to_string("/proc/self/status").unwrap_or_default();
        let mut gids: Vec<u32> = status
            .lines()
            .find_map(|l| l.strip_prefix("Groups:"))
            .map(|g| g.split_whitespace().filter_map(|x| x.parse().ok()).collect())
            .unwrap_or_default();
        if let Some(g) = status.lines().find_map(|l| l.strip_prefix("Gid:")).and_then(|g| g.split_whitespace().next()?.parse().ok()) {
            gids.push(g);
        }
        gids
    })
}

/// uid/gid to name from /etc/passwd and /etc/group (local accounts only).
fn id_names(file: &str) -> HashMap<u32, String> {
    fs::read_to_string(file)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let mut f = l.split(':');
            let name = f.next()?;
            let id = f.nth(1)?.parse().ok()?;
            Some((id, name.to_string()))
        })
        .collect()
}

fn rwx(mode: u32) -> String {
    let t = match mode & 0o170000 {
        0o040000 => 'd',
        0o120000 => 'l',
        0o020000 => 'c',
        0o060000 => 'b',
        0o010000 => 'p',
        0o140000 => 's',
        _ => '-',
    };
    let mut s = String::from(t);
    for shift in [6, 3, 0] {
        let b = (mode >> shift) & 7;
        s.push(if b & 4 != 0 { 'r' } else { '-' });
        s.push(if b & 2 != 0 { 'w' } else { '-' });
        let special = match shift {
            6 => mode & 0o4000 != 0,
            3 => mode & 0o2000 != 0,
            _ => mode & 0o1000 != 0,
        };
        s.push(match (b & 1 != 0, special, shift) {
            (true, true, 0) => 't',
            (false, true, 0) => 'T',
            (true, true, _) => 's',
            (false, true, _) => 'S',
            (true, false, _) => 'x',
            (false, false, _) => '-',
        });
    }
    s
}

pub fn list(path: &str, show_hidden: bool) -> AppResult<Listing> {
    let dir = checked(path)?;
    let mut entries = Vec::new();
    let mut hidden_count = 0;
    for item in fs::read_dir(&dir)? {
        let Ok(item) = item else { continue };
        let p = item.path();
        let Ok(meta) = fs::symlink_metadata(&p) else { continue };
        let e = entry(&p, &meta);
        if show_hidden || !e.hidden {
            entries.push(e);
        } else {
            hidden_count += 1;
        }
    }
    Ok(Listing {
        parent: dir.parent().map(|p| p.to_string_lossy().into_owned()),
        writable: access(&dir, W_OK),
        path: dir.to_string_lossy().into_owned(),
        entries,
        hidden_count,
    })
}

pub fn properties(path: &str) -> AppResult<Properties> {
    let p = checked(path)?;
    let meta = fs::symlink_metadata(&p)?;
    let users = id_names("/etc/passwd");
    let groups = id_names("/etc/group");
    let mode = meta.permissions().mode();
    Ok(Properties {
        entry: entry(&p, &meta),
        permissions: rwx(mode),
        octal: format!("{:04o}", mode & 0o7777),
        owner: users.get(&meta.uid()).cloned().unwrap_or_else(|| meta.uid().to_string()),
        group: groups.get(&meta.gid()).cloned().unwrap_or_else(|| meta.gid().to_string()),
        uid: meta.uid(),
        gid: meta.gid(),
        link_target: meta.file_type().is_symlink().then(|| fs::read_link(&p).ok()).flatten().map(|t| t.to_string_lossy().into_owned()),
        hard_links: meta.nlink(),
        inode: meta.ino(),
        device: meta.dev(),
        accessed: millis(meta.accessed()),
        created: millis(meta.created()),
        children: meta.is_dir().then(|| fs::read_dir(&p).map(|r| r.count()).ok()).flatten(),
    })
}

/// XDG user directories (Desktop, Documents…), read from ~/.config/user-dirs.dirs.
pub fn places() -> Vec<Place> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let mut out = vec![Place { id: "home".into(), label: "Home".into(), path: home.clone() }];
    let text = fs::read_to_string(format!("{home}/.config/user-dirs.dirs")).unwrap_or_default();
    let kv = crate::sysfs::parse_kv(&text);
    for (key, label) in [
        ("XDG_DESKTOP_DIR", "Desktop"),
        ("XDG_DOCUMENTS_DIR", "Documents"),
        ("XDG_DOWNLOAD_DIR", "Downloads"),
        ("XDG_PICTURES_DIR", "Pictures"),
        ("XDG_MUSIC_DIR", "Music"),
        ("XDG_VIDEOS_DIR", "Videos"),
    ] {
        let path = kv
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.replace("$HOME", &home))
            .unwrap_or_else(|| format!("{home}/{label}"));
        if path != home && Path::new(&path).is_dir() {
            out.push(Place { id: label.to_lowercase(), label: label.into(), path });
        }
    }
    out.push(Place { id: "root".into(), label: "File System".into(), path: "/".into() });
    out
}

pub fn create_folder(parent: &str, name: &str) -> AppResult<String> {
    let p = checked(parent)?.join(checked_name(name)?);
    fs::create_dir(&p)?;
    Ok(p.to_string_lossy().into_owned())
}

pub fn create_file(parent: &str, name: &str) -> AppResult<String> {
    let p = checked(parent)?.join(checked_name(name)?);
    fs::OpenOptions::new().write(true).create_new(true).open(&p)?;
    Ok(p.to_string_lossy().into_owned())
}

pub fn rename(path: &str, new_name: &str) -> AppResult<String> {
    let from = checked(path)?;
    let to = from.parent().ok_or_else(|| AppError::InvalidInput("cannot rename /".into()))?.join(checked_name(new_name)?);
    if to == from {
        return Ok(to.to_string_lossy().into_owned());
    }
    if fs::symlink_metadata(&to).is_ok() {
        return Err(AppError::InvalidInput(format!("“{new_name}” already exists here")));
    }
    fs::rename(&from, &to)?;
    Ok(to.to_string_lossy().into_owned())
}

/// "report.pdf" -> "report (copy).pdf", "report (copy 2).pdf"…, until the name is free.
fn free_name(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if fs::symlink_metadata(&candidate).is_err() {
        return candidate;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (1..)
        .map(|n| dir.join(if n == 1 { format!("{stem} (copy){ext}") } else { format!("{stem} (copy {n}){ext}") }))
        .find(|p| fs::symlink_metadata(p).is_err())
        .expect("unbounded search")
}

fn copy_recursive(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    let ft = meta.file_type();
    if ft.is_symlink() {
        std::os::unix::fs::symlink(fs::read_link(from)?, to)
    } else if ft.is_dir() {
        fs::create_dir(to)?;
        for e in fs::read_dir(from)? {
            let e = e?;
            copy_recursive(&e.path(), &to.join(e.file_name()))?;
        }
        fs::set_permissions(to, meta.permissions())
    } else {
        fs::copy(from, to).map(|_| ())
    }
}

/// Copy or move items into `dest`. Name clashes get a " (copy)" suffix, never an overwrite.
pub fn transfer(paths: &[String], dest: &str, mv: bool) -> AppResult<Vec<String>> {
    let dest = checked(dest)?;
    if !dest.is_dir() {
        return Err(AppError::InvalidInput("destination is not a folder".into()));
    }
    let mut out = Vec::new();
    for p in paths {
        let from = checked(p)?;
        if dest.starts_with(&from) {
            return Err(AppError::InvalidInput(format!("cannot put “{}” inside itself", from.display())));
        }
        let name = from.file_name().ok_or_else(|| AppError::InvalidInput("cannot copy /".into()))?.to_string_lossy().into_owned();
        if mv && from.parent() == Some(dest.as_path()) {
            continue; // moving into the same folder is a no-op
        }
        let to = free_name(&dest, &name);
        if mv {
            match fs::rename(&from, &to) {
                Ok(()) => {}
                // Different filesystem: copy, then remove the original only if the copy worked.
                Err(e) if e.raw_os_error() == Some(18) => {
                    copy_recursive(&from, &to)?;
                    if fs::symlink_metadata(&from)?.is_dir() {
                        fs::remove_dir_all(&from)?;
                    } else {
                        fs::remove_file(&from)?;
                    }
                }
                Err(e) => return Err(e.into()),
            }
        } else {
            copy_recursive(&from, &to)?;
        }
        out.push(to.to_string_lossy().into_owned());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_paths() {
        assert_eq!(checked("/home/./a/").unwrap(), PathBuf::from("/home/a"));
        assert!(checked("relative").is_err());
        assert!(checked("/a/../etc").is_err());
        assert!(checked_name("a/b").is_err());
        assert!(checked_name("..").is_err());
        assert_eq!(checked_name("  ok.txt ").unwrap(), "ok.txt");
    }

    #[test]
    fn formats_modes() {
        assert_eq!(rwx(0o040755), "drwxr-xr-x");
        assert_eq!(rwx(0o104755), "-rwsr-xr-x");
        assert_eq!(rwx(0o041777), "drwxrwxrwt");
        assert_eq!(rwx(0o100644), "-rw-r--r--");
    }

    #[test]
    fn create_rename_copy_move() {
        let base = std::env::temp_dir().join(format!("deck-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let b = base.to_str().unwrap();
        let f = create_file(b, "a.txt").unwrap();
        assert!(create_file(b, "a.txt").is_err());
        let d = create_folder(b, "dir").unwrap();
        let copies = transfer(&[f.clone()], b, false).unwrap();
        assert!(copies[0].ends_with("a (copy).txt"));
        let moved = transfer(&[f], &d, true).unwrap();
        assert!(moved[0].ends_with("dir/a.txt"));
        assert!(transfer(&[d.clone()], &d, true).is_err());
        let renamed = rename(&d, "folder").unwrap();
        assert!(renamed.ends_with("folder"));
        let listing = list(b, false).unwrap();
        assert_eq!(listing.entries.len(), 2);
        fs::remove_dir_all(&base).unwrap();
    }
}
