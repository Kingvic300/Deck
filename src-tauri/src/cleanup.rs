//! Cleanup: measures caches and other reclaimable space, and clears a category only when the
//! user asks. Nothing here runs automatically. User caches are deleted in place (moving a cache
//! to the trash would not free space); system caches go through Polkit.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub paths: Vec<String>,
    pub size: u64,
    pub items: u64,
    pub needs_password: bool,
    pub available: bool,
    /// What clearing does, shown before the user confirms.
    pub effect: &'static str,
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

fn size_of(p: &Path) -> (u64, u64) {
    let mut total = (0, 0);
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            if m.is_dir() {
                stack.push(e.path());
            } else {
                total.0 += m.len();
                total.1 += 1;
            }
        }
    }
    total
}

/// Browser cache folders that exist on this machine.
fn browser_caches() -> Vec<PathBuf> {
    let c = home().join(".cache");
    let mut v = Vec::new();
    for base in ["mozilla/firefox", "google-chrome", "chromium", "BraveSoftware/Brave-Browser", "microsoft-edge", "vivaldi"] {
        let p = c.join(base);
        if p.is_dir() {
            v.push(p);
        }
    }
    v
}

fn journal_usage() -> Option<u64> {
    // "Archived and active journals take up 1.2G in the file system."
    let out = exec::run_ok("journalctl", &["--disk-usage"], exec::SHORT).ok()?;
    let word = out.split_whitespace().find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()))?;
    let (num, unit) = word.split_at(word.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(word.len()));
    let mult = match unit.chars().next() {
        Some('K') => 1u64 << 10,
        Some('M') => 1 << 20,
        Some('G') => 1 << 30,
        Some('T') => 1 << 40,
        _ => 1,
    };
    Some((num.parse::<f64>().ok()? * mult as f64) as u64)
}

pub fn categories() -> Vec<Category> {
    let h = home();
    let cache = h.join(".cache");
    let thumbs = cache.join("thumbnails");
    let browsers = browser_caches();

    // App caches: everything in ~/.cache except thumbnails and browsers, counted separately.
    let mut app_paths = Vec::new();
    let (mut app_size, mut app_items) = (0, 0);
    if let Ok(rd) = fs::read_dir(&cache) {
        for e in rd.flatten() {
            let p = e.path();
            if p == thumbs || browsers.iter().any(|b| b.starts_with(&p) || p.starts_with(b)) {
                continue;
            }
            let (s, n) = if p.is_dir() { size_of(&p) } else { (e.metadata().map(|m| m.len()).unwrap_or(0), 1) };
            app_size += s;
            app_items += n;
            app_paths.push(p.to_string_lossy().into_owned());
        }
    }
    let (th_size, th_items) = size_of(&thumbs);
    let (br_size, br_items) = browsers.iter().map(|b| size_of(b)).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
    let trash = crate::filesystem::trash::list().unwrap_or_default();
    let apt = Path::new("/var/cache/apt/archives");
    let (apt_size, apt_items) = fs::read_dir(apt)
        .map(|rd| rd.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "deb")).filter_map(|e| e.metadata().ok()).fold((0, 0), |a, m| (a.0 + m.len(), a.1 + 1)))
        .unwrap_or((0, 0));
    let journal = journal_usage();

    vec![
        Category {
            id: "thumbnails",
            label: "Thumbnail cache",
            description: "Previews of images and videos made by file managers. Rebuilt when needed.",
            paths: vec![thumbs.to_string_lossy().into_owned()],
            size: th_size,
            items: th_items,
            needs_password: false,
            available: thumbs.is_dir(),
            effect: "Deletes the cached thumbnails. Folders show previews again after they are regenerated.",
        },
        Category {
            id: "browsers",
            label: "Browser caches",
            description: "Cached web pages and images from Firefox, Chrome, Chromium, Brave, Edge and Vivaldi. Logins, history and bookmarks are stored elsewhere and are not touched.",
            paths: browsers.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
            size: br_size,
            items: br_items,
            needs_password: false,
            available: !browsers.is_empty(),
            effect: "Deletes cache files inside the browser cache folders. Close the browsers first; pages load slower until the cache refills.",
        },
        Category {
            id: "app-cache",
            label: "Application caches",
            description: "Other folders in ~/.cache, such as pip, npm, fontconfig and app data caches.",
            paths: app_paths,
            size: app_size,
            items: app_items,
            needs_password: false,
            available: cache.is_dir(),
            effect: "Deletes the contents of ~/.cache except thumbnails and browsers. Apps rebuild what they need, which can make their next start slower.",
        },
        Category {
            id: "trash",
            label: "Trash",
            description: "Files you moved to the Trash.",
            paths: vec![h.join(".local/share/Trash").to_string_lossy().into_owned()],
            size: trash.iter().filter_map(|t| t.size).sum(),
            items: trash.len() as u64,
            needs_password: false,
            available: true,
            effect: "Permanently deletes everything in the Trash. This cannot be undone.",
        },
        Category {
            id: "apt",
            label: "APT package cache",
            description: "Downloaded .deb packages kept after installing or upgrading.",
            paths: vec![apt.to_string_lossy().into_owned()],
            size: apt_size,
            items: apt_items,
            needs_password: true,
            available: crate::environment::which("apt-get").is_some(),
            effect: "Runs `apt-get clean`. Packages are downloaded again if you reinstall them.",
        },
        Category {
            id: "journal",
            label: "System journal",
            description: "systemd logs. Entries from the last two weeks are kept.",
            paths: vec!["/var/log/journal".into()],
            size: journal.unwrap_or(0),
            items: 0,
            needs_password: true,
            available: journal.is_some(),
            effect: "Runs `journalctl --vacuum-time=2weeks`, deleting archived logs older than two weeks.",
        },
    ]
}

/// Delete the contents of `dir` but keep the folder itself. Returns bytes freed.
fn clear_dir(dir: &Path) -> u64 {
    let (before, _) = size_of(dir);
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            let _ = if p.is_dir() && !p.is_symlink() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
        }
    }
    before.saturating_sub(size_of(dir).0)
}

pub fn clean(id: &str) -> AppResult<u64> {
    let cats = categories();
    let c = cats.iter().find(|c| c.id == id).ok_or_else(|| AppError::InvalidInput(format!("unknown category {id}")))?;
    if !c.available {
        return Err(AppError::Unsupported(format!("{} is not available on this system", c.label)));
    }
    let home = home();
    match id {
        "thumbnails" | "browsers" | "app-cache" => {
            let mut freed = 0;
            for p in &c.paths {
                let p = PathBuf::from(p);
                // Only ever inside ~/.cache.
                if !p.starts_with(home.join(".cache")) {
                    continue;
                }
                if p.is_dir() {
                    freed += clear_dir(&p);
                } else if fs::remove_file(&p).is_ok() {
                    freed += c.size.min(fs::metadata(&p).map(|m| m.len()).unwrap_or(0));
                }
            }
            Ok(freed)
        }
        "trash" => {
            crate::filesystem::trash::empty()?;
            Ok(c.size)
        }
        "apt" => {
            exec::privileged("apt-get", &["clean"], exec::LONG)?;
            Ok(c.size)
        }
        "journal" => {
            exec::privileged("journalctl", &["--vacuum-time=2weeks"], exec::LONG)?;
            Ok(c.size.saturating_sub(journal_usage().unwrap_or(c.size)))
        }
        _ => Err(AppError::InvalidInput("unknown category".into())),
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};

#[tauri::command]
pub async fn cleanup_scan() -> AppResult<Vec<Category>> {
    blocking(|| Ok(categories())).await
}

#[tauri::command]
pub async fn cleanup_clean(app: tauri::AppHandle, id: String) -> AppResult<u64> {
    let target = id.clone();
    let r = blocking(move || clean(&id)).await;
    record_in(&app, "cleanup", "clear", &target, &r);
    r
}
