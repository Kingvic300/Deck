//! Applications and packages: desktop apps, APT/dpkg, Flatpak, Snap and AppImages, plus
//! search, install/remove, orphans, history, repositories and pending updates.
//! Privileged APT operations go through Polkit; Flatpak and Snap use their own Polkit rules.

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::sysfs::list_dir;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub source: &'static str,
    pub id: String,
    pub name: String,
    pub version: String,
    pub size: Option<u64>,
    pub summary: String,
    /// APT: installed explicitly (not only as a dependency).
    pub manual: Option<bool>,
    pub origin: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    pub id: String,
    pub name: String,
    pub comment: Option<String>,
    pub exec: Option<String>,
    pub icon: Option<String>,
    /// Icon file resolved from the icon theme (PNG or SVG), if found.
    pub icon_path: Option<String>,
    pub categories: Vec<String>,
    pub path: String,
    pub source: &'static str,
}

/// Validate a package or app name before passing it to a package manager.
fn checked_pkg(name: &str) -> AppResult<&str> {
    let ok = !name.is_empty() && name.len() <= 200 && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || "+-._:/@".contains(c));
    if ok {
        Ok(name)
    } else {
        Err(AppError::InvalidInput(format!("invalid package name `{name}`")))
    }
}

fn parse_desktop(path: &Path, source: &'static str) -> Option<DesktopApp> {
    let text = fs::read_to_string(path).ok()?;
    let mut in_entry = false;
    let mut get = std::collections::HashMap::new();
    for line in text.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            in_entry = l == "[Desktop Entry]";
            continue;
        }
        if in_entry {
            if let Some((k, v)) = l.split_once('=') {
                get.entry(k.trim().to_string()).or_insert_with(|| v.trim().to_string());
            }
        }
    }
    let truthy = |k: &str| get.get(k).is_some_and(|v| v == "true");
    if get.get("Type").map(String::as_str) != Some("Application") || truthy("NoDisplay") || truthy("Hidden") {
        return None;
    }
    Some(DesktopApp {
        id: path.file_name()?.to_string_lossy().into_owned(),
        name: get.get("Name")?.clone(),
        comment: get.get("Comment").cloned(),
        exec: get.get("Exec").cloned(),
        icon_path: get.get("Icon").and_then(|i| resolve_icon(i)),
        icon: get.get("Icon").cloned(),
        categories: get.get("Categories").map(|c| c.split(';').filter(|s| !s.is_empty()).map(String::from).collect()).unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        source,
    })
}

/// Find an icon file by name: absolute paths as-is, else hicolor, the Adwaita theme and pixmaps.
fn resolve_icon(name: &str) -> Option<String> {
    if name.starts_with('/') {
        return Path::new(name).is_file().then(|| name.to_string());
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let roots = [format!("{home}/.local/share/icons"), "/usr/share/icons".into(), "/var/lib/flatpak/exports/share/icons".into(), format!("{home}/.local/share/flatpak/exports/share/icons")];
    for root in &roots {
        for theme in ["hicolor", "Adwaita", "Flat-Remix-Blue-Dark", "breeze"] {
            for size in ["48x48", "64x64", "scalable", "128x128", "256x256", "32x32"] {
                for ext in ["png", "svg"] {
                    let p = format!("{root}/{theme}/{size}/apps/{name}.{ext}");
                    if Path::new(&p).is_file() {
                        return Some(p);
                    }
                }
            }
        }
    }
    ["png", "svg", "xpm"].iter().map(|e| format!("/usr/share/pixmaps/{name}.{e}")).find(|p| Path::new(p).is_file() && !p.ends_with("xpm"))
}

/// Icon files as data URLs (max 256 KiB each), for the given resolved paths.
pub fn icon_data(paths: &[String]) -> Vec<Option<String>> {
    use base64::Engine;
    paths
        .iter()
        .map(|p| {
            let path = Path::new(p);
            if !path.is_absolute() || p.contains("..") {
                return None;
            }
            let mime = match path.extension()?.to_str()? {
                "png" => "image/png",
                "svg" => "image/svg+xml",
                _ => return None,
            };
            let bytes = fs::read(path).ok().filter(|b| b.len() <= 256 * 1024)?;
            Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
        })
        .collect()
}

pub fn desktop_apps() -> Vec<DesktopApp> {
    let home = std::env::var("HOME").unwrap_or_default();
    let dirs: [(String, &'static str); 5] = [
        (format!("{home}/.local/share/applications"), "user"),
        (format!("{home}/.local/share/flatpak/exports/share/applications"), "flatpak"),
        ("/var/lib/flatpak/exports/share/applications".into(), "flatpak"),
        ("/var/lib/snapd/desktop/applications".into(), "snap"),
        ("/usr/share/applications".into(), "system"),
    ];
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (dir, src) in dirs {
        for p in list_dir(&dir) {
            if p.extension().is_some_and(|e| e == "desktop") {
                if let Some(a) = parse_desktop(&p, src) {
                    // A user copy overrides the system file with the same id.
                    if seen.insert(a.id.clone()) {
                        out.push(a);
                    }
                }
            }
        }
    }
    out.sort_by_key(|a| a.name.to_lowercase());
    out
}

pub fn launch(desktop_id: &str) -> AppResult<()> {
    if !desktop_id.ends_with(".desktop") || desktop_id.contains('/') {
        return Err(AppError::InvalidInput("invalid application id".into()));
    }
    let id = desktop_id.trim_end_matches(".desktop");
    // gtk-launch returns once the app has started; don't wait on long-running apps.
    let path = crate::environment::which("gtk-launch").ok_or_else(|| AppError::Unsupported("`gtk-launch` is missing. Install it with: sudo apt install libgtk-3-bin".into()))?;
    std::process::Command::new(path).arg(id).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn()?;
    Ok(())
}

pub fn apt_installed() -> AppResult<Vec<Package>> {
    let out = exec::run_ok("dpkg-query", &["-W", "-f=${Package}\t${Version}\t${Installed-Size}\t${db:Status-Abbrev}\t${binary:Summary}\n"], exec::LONG)?;
    let manual: HashSet<String> = exec::run_ok("apt-mark", &["showmanual"], exec::LONG).map(|o| o.lines().map(String::from).collect()).unwrap_or_default();
    Ok(out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.splitn(5, '\t').collect();
            if f.len() < 5 || !f[3].starts_with("ii") {
                return None;
            }
            Some(Package {
                source: "apt",
                id: f[0].into(),
                name: f[0].into(),
                version: f[1].into(),
                size: f[2].parse::<u64>().ok().map(|k| k * 1024),
                summary: f[4].into(),
                manual: Some(manual.contains(f[0])),
                origin: None,
            })
        })
        .collect())
}

fn parse_size(s: &str) -> Option<u64> {
    let mut it = s.split_whitespace();
    let n: f64 = it.next()?.replace(',', ".").parse().ok()?;
    let mult = match it.next().unwrap_or("B") {
        "kB" | "KB" => 1e3,
        "MB" => 1e6,
        "GB" => 1e9,
        _ => 1.0,
    };
    Some((n * mult) as u64)
}

pub fn flatpak_installed() -> AppResult<Vec<Package>> {
    let out = exec::run_ok("flatpak", &["list", "--app", "--columns=application,name,version,size,origin,installation"], exec::LONG)?;
    Ok(out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            Some(Package { source: "flatpak", id: f.first()?.to_string(), name: f.get(1)?.to_string(), version: f.get(2).unwrap_or(&"").to_string(), size: f.get(3).and_then(|s| parse_size(s)), summary: String::new(), manual: None, origin: Some(format!("{} ({})", f.get(4).unwrap_or(&""), f.get(5).unwrap_or(&""))) })
        })
        .collect())
}

pub fn snap_installed() -> AppResult<Vec<Package>> {
    let out = exec::run_ok("snap", &["list"], exec::LONG)?;
    Ok(out
        .lines()
        .skip(1)
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            Some(Package { source: "snap", id: f.first()?.to_string(), name: f.first()?.to_string(), version: f.get(1)?.to_string(), size: None, summary: String::new(), manual: None, origin: f.get(4).map(|p| p.trim_end_matches('*').to_string()) })
        })
        .collect())
}

pub fn appimages() -> Vec<Package> {
    let home = std::env::var("HOME").unwrap_or_default();
    let mut out = Vec::new();
    for dir in [format!("{home}/Applications"), format!("{home}/Downloads"), format!("{home}/.local/bin"), format!("{home}/bin"), "/opt".into()] {
        for p in list_dir(&dir) {
            if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("appimage")) {
                let m = fs::metadata(&p).ok();
                out.push(Package { source: "appimage", id: p.to_string_lossy().into_owned(), name: p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(), version: String::new(), size: m.map(|m| m.len()), summary: String::new(), manual: None, origin: Some(dir.clone()) });
            }
        }
    }
    out
}

pub fn search(query: &str) -> AppResult<Vec<Package>> {
    let q = query.trim();
    if q.len() < 2 || q.starts_with('-') || q.contains(char::is_whitespace) {
        return Err(AppError::InvalidInput("search for one word of at least 2 characters".into()));
    }
    let mut out = Vec::new();
    if let Ok(o) = exec::run_ok("apt-cache", &["search", "--names-only", q], exec::LONG) {
        out.extend(o.lines().take(80).filter_map(|l| {
            let (n, s) = l.split_once(" - ")?;
            Some(Package { source: "apt", id: n.into(), name: n.into(), version: String::new(), size: None, summary: s.into(), manual: None, origin: None })
        }));
    }
    if crate::environment::which("flatpak").is_some() {
        if let Ok(o) = exec::run_ok("flatpak", &["search", "--columns=application,name,version,remotes,description", q], exec::LONG) {
            out.extend(o.lines().filter(|l| l.contains('\t')).take(40).filter_map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                Some(Package { source: "flatpak", id: f.first()?.to_string(), name: f.get(1)?.to_string(), version: f.get(2).unwrap_or(&"").to_string(), size: None, summary: f.get(4).unwrap_or(&"").to_string(), manual: None, origin: f.get(3).map(|s| s.to_string()) })
            }));
        }
    }
    if crate::environment::which("snap").is_some() {
        if let Ok(o) = exec::run_ok("snap", &["find", q], exec::LONG) {
            out.extend(o.lines().skip(1).take(30).filter_map(|l| {
                let f: Vec<&str> = l.split_whitespace().collect();
                Some(Package { source: "snap", id: f.first()?.to_string(), name: f.first()?.to_string(), version: f.get(1)?.to_string(), size: None, summary: f.get(4..).map(|s| s.join(" ")).unwrap_or_default(), manual: None, origin: f.get(2).map(|s| s.to_string()) })
            }));
        }
    }
    Ok(out)
}

/// `apt-cache show` plus dependencies and installed reverse dependencies.
pub fn apt_details(name: &str) -> AppResult<(String, Vec<String>, Vec<String>)> {
    let n = checked_pkg(name)?;
    let show = exec::run_ok("apt-cache", &["show", "--no-all-versions", n], exec::LONG)?;
    let deps = exec::run_ok("apt-cache", &["depends", "--important", n], exec::LONG).unwrap_or_default();
    let rdeps = exec::run_ok("apt-cache", &["rdepends", "--installed", n], exec::LONG).unwrap_or_default();
    let list = |s: &str, skip: usize| -> Vec<String> { s.lines().skip(skip).map(|l| l.trim().trim_start_matches('|').to_string()).filter(|l| !l.is_empty() && !l.starts_with("Reverse")).collect() };
    Ok((show, list(&deps, 1), list(&rdeps, 1)))
}

fn apt_env(args: &[&str]) -> Vec<String> {
    let mut v = vec!["DEBIAN_FRONTEND=noninteractive".to_string(), crate::environment::which("apt-get").map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "apt-get".into())];
    v.extend(args.iter().map(|s| s.to_string()));
    v
}

pub fn install(source: &str, id: &str) -> AppResult<String> {
    let id = checked_pkg(id)?;
    match source {
        "apt" => {
            let a = apt_env(&["install", "-y", "--no-install-recommends", id]);
            exec::privileged("env", &a.iter().map(String::as_str).collect::<Vec<_>>(), exec::VERY_LONG)
        }
        "flatpak" => exec::run_ok("flatpak", &["install", "-y", "--noninteractive", "flathub", id], exec::VERY_LONG),
        "snap" => exec::run_ok("snap", &["install", id], exec::VERY_LONG),
        _ => Err(AppError::InvalidInput("unknown source".into())),
    }
}

pub fn remove(source: &str, id: &str) -> AppResult<String> {
    match source {
        "apt" => {
            let id = checked_pkg(id)?;
            // Refuse to remove packages apt marks as essential.
            let o = exec::run_ok("apt-get", &["-s", "remove", id], exec::LONG)?;
            if o.contains("WARNING: The following essential packages will be removed") {
                return Err(AppError::InvalidInput(format!("removing {id} would remove essential system packages")));
            }
            let a = apt_env(&["remove", "-y", id]);
            exec::privileged("env", &a.iter().map(String::as_str).collect::<Vec<_>>(), exec::VERY_LONG)
        }
        "flatpak" => exec::run_ok("flatpak", &["uninstall", "-y", "--noninteractive", checked_pkg(id)?], exec::VERY_LONG),
        "snap" => exec::run_ok("snap", &["remove", checked_pkg(id)?], exec::VERY_LONG),
        "appimage" => {
            let p = crate::filesystem::checked(id)?;
            if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("appimage")) {
                return Err(AppError::InvalidInput("not an AppImage".into()));
            }
            crate::filesystem::trash::move_to_trash(&[id.to_string()])?;
            Ok("Moved to Trash".into())
        }
        _ => Err(AppError::InvalidInput("unknown source".into())),
    }
}

/// Packages `apt-get autoremove` would remove (installed as dependencies, no longer needed).
pub fn orphans() -> AppResult<Vec<String>> {
    let o = exec::run_ok("apt-get", &["-s", "autoremove"], exec::LONG)?;
    Ok(o.lines().filter_map(|l| l.strip_prefix("Remv ")).map(|l| l.split_whitespace().next().unwrap_or("").to_string()).collect())
}

pub fn autoremove() -> AppResult<String> {
    let a = apt_env(&["autoremove", "-y"]);
    exec::privileged("env", &a.iter().map(String::as_str).collect::<Vec<_>>(), exec::VERY_LONG)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub date: String,
    pub command: Option<String>,
    pub action: String,
    pub packages: Vec<String>,
    pub requested_by: Option<String>,
}

/// /var/log/apt/history.log and its rotated .gz copies, newest first.
pub fn history() -> Vec<HistoryEntry> {
    let mut files: Vec<PathBuf> = list_dir("/var/log/apt").into_iter().filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("history.log"))).collect();
    files.sort();
    let mut out = Vec::new();
    for f in files {
        let text = if f.extension().is_some_and(|e| e == "gz") {
            let mut s = String::new();
            if let Ok(file) = fs::File::open(&f) {
                let _ = flate2::read::GzDecoder::new(file).read_to_string(&mut s);
            }
            s
        } else {
            fs::read_to_string(&f).unwrap_or_default()
        };
        for block in text.split("\n\n") {
            let mut e = HistoryEntry { date: String::new(), command: None, action: String::new(), packages: Vec::new(), requested_by: None };
            for line in block.lines() {
                let Some((k, v)) = line.split_once(": ") else { continue };
                match k {
                    "Start-Date" => e.date = v.to_string(),
                    "Commandline" => e.command = Some(v.to_string()),
                    "Requested-By" => e.requested_by = Some(v.to_string()),
                    "Install" | "Upgrade" | "Remove" | "Purge" | "Reinstall" | "Downgrade" => {
                        e.action = if e.action.is_empty() { k.to_string() } else { format!("{}, {k}", e.action) };
                        // "pkg:amd64 (1.0, automatic), other:all (2.0)" -> names
                        let mut depth = 0;
                        let mut cur = String::new();
                        for ch in v.chars() {
                            match ch {
                                '(' => depth += 1,
                                ')' => depth -= 1,
                                ',' if depth == 0 => {
                                    e.packages.push(cur.trim().split(':').next().unwrap_or("").to_string());
                                    cur.clear();
                                }
                                _ if depth == 0 => cur.push(ch),
                                _ => {}
                            }
                        }
                        if !cur.trim().is_empty() {
                            e.packages.push(cur.trim().split(':').next().unwrap_or("").to_string());
                        }
                    }
                    _ => {}
                }
            }
            if !e.date.is_empty() {
                out.push(e);
            }
        }
    }
    out.sort_by(|a, b| b.date.cmp(&a.date));
    out.truncate(500);
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub file: String,
    pub line: String,
    pub enabled: bool,
}

pub fn repositories() -> Vec<Repository> {
    let mut files = vec![PathBuf::from("/etc/apt/sources.list")];
    files.extend(list_dir("/etc/apt/sources.list.d").into_iter().filter(|p| p.extension().is_some_and(|e| e == "list" || e == "sources")));
    let mut out = Vec::new();
    for f in files {
        let Ok(text) = fs::read_to_string(&f) else { continue };
        let deb822 = f.extension().is_some_and(|e| e == "sources");
        if deb822 {
            for block in text.split("\n\n").filter(|b| b.contains("URIs:")) {
                let enabled = !block.lines().any(|l| l.trim().eq_ignore_ascii_case("Enabled: no"));
                let line = block.lines().filter(|l| ["Types:", "URIs:", "Suites:", "Components:"].iter().any(|k| l.starts_with(k))).collect::<Vec<_>>().join("  ");
                out.push(Repository { file: f.to_string_lossy().into_owned(), line, enabled });
            }
        } else {
            for l in text.lines().map(str::trim).filter(|l| l.starts_with("deb") || l.starts_with("# deb") || l.starts_with("#deb")) {
                out.push(Repository { file: f.to_string_lossy().into_owned(), enabled: !l.starts_with('#'), line: l.trim_start_matches('#').trim().to_string() });
            }
        }
    }
    if let Ok(o) = exec::run_ok("flatpak", &["remotes", "--columns=name,url,options"], exec::SHORT) {
        for l in o.lines() {
            out.push(Repository { file: "flatpak remote".into(), line: l.replace('\t', "  "), enabled: !l.contains("disabled") });
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Updates

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    pub source: &'static str,
    pub name: String,
    pub current: Option<String>,
    pub available: String,
    pub origin: Option<String>,
    pub security: bool,
}

pub fn updates() -> AppResult<Vec<Update>> {
    let mut out = Vec::new();
    if crate::environment::which("apt").is_some() {
        let o = exec::run("apt", &["list", "--upgradable"], exec::LONG)?;
        // "7zip/kali-rolling 26.03+dfsg-3 amd64 [upgradable from: 26.02+dfsg-2]"
        out.extend(o.stdout.lines().filter(|l| l.contains("[upgradable from:")).filter_map(|l| {
            let (name_origin, rest) = l.split_once(' ')?;
            let (name, origin) = name_origin.split_once('/')?;
            let available = rest.split_whitespace().next()?.to_string();
            let current = rest.split("from: ").nth(1).map(|s| s.trim_end_matches(']').to_string());
            Some(Update { source: "apt", security: origin.contains("security"), name: name.into(), current, available, origin: Some(origin.into()) })
        }));
    }
    if crate::environment::which("flatpak").is_some() {
        if let Ok(o) = exec::run_ok("flatpak", &["remote-ls", "--updates", "--app", "--columns=application,version,origin"], exec::LONG) {
            out.extend(o.lines().filter_map(|l| {
                let f: Vec<&str> = l.split('\t').collect();
                Some(Update { source: "flatpak", name: f.first()?.to_string(), current: None, available: f.get(1).unwrap_or(&"").to_string(), origin: f.get(2).map(|s| s.to_string()), security: false })
            }));
        }
    }
    if crate::environment::which("snap").is_some() {
        if let Ok(o) = exec::run("snap", &["refresh", "--list"], exec::LONG) {
            out.extend(o.stdout.lines().skip(1).filter_map(|l| {
                let f: Vec<&str> = l.split_whitespace().collect();
                Some(Update { source: "snap", name: f.first()?.to_string(), current: None, available: f.get(1)?.to_string(), origin: f.get(4).map(|s| s.to_string()), security: false })
            }));
        }
    }
    Ok(out)
}

/// Age of the APT package lists, so the UI can say how fresh the update check is.
pub fn apt_lists_age_secs() -> Option<u64> {
    let m = fs::metadata("/var/lib/apt/lists").ok()?.modified().ok()?;
    m.elapsed().ok().map(|d| d.as_secs())
}

pub fn refresh_lists() -> AppResult<String> {
    exec::privileged("apt-get", &["update"], exec::VERY_LONG)
}

pub fn upgrade(source: &str, names: &[String]) -> AppResult<String> {
    for n in names {
        checked_pkg(n)?;
    }
    match source {
        "apt" => {
            let mut a: Vec<&str> = vec!["install", "-y", "--only-upgrade"];
            a.extend(names.iter().map(String::as_str));
            let args = apt_env(&a);
            exec::privileged("env", &args.iter().map(String::as_str).collect::<Vec<_>>(), exec::VERY_LONG)
        }
        "flatpak" => {
            let mut a = vec!["update", "-y", "--noninteractive"];
            a.extend(names.iter().map(String::as_str));
            exec::run_ok("flatpak", &a, exec::VERY_LONG)
        }
        "snap" => {
            let mut a = vec!["refresh"];
            a.extend(names.iter().map(String::as_str));
            exec::run_ok("snap", &a, exec::VERY_LONG)
        }
        _ => Err(AppError::InvalidInput("unknown source".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_names() {
        assert!(checked_pkg("libc6").is_ok());
        assert!(checked_pkg("org.gnome.Calculator").is_ok());
        assert!(checked_pkg("-y").is_err());
        assert!(checked_pkg("a;rm").is_err());
        assert!(checked_pkg("a b").is_err());
    }

    #[test]
    fn sizes() {
        assert_eq!(parse_size("328.9 MB"), Some(328_900_000));
        assert_eq!(parse_size("1,2 GB"), Some(1_200_000_000));
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    apt: Option<Vec<Package>>,
    flatpak: Option<Vec<Package>>,
    snap: Option<Vec<Package>>,
    appimage: Vec<Package>,
}

#[tauri::command]
pub async fn pkg_apps() -> AppResult<Vec<DesktopApp>> {
    blocking(|| Ok(desktop_apps())).await
}

#[tauri::command]
pub async fn pkg_icons(paths: Vec<String>) -> AppResult<Vec<Option<String>>> {
    blocking(move || Ok(icon_data(&paths))).await
}

#[tauri::command]
pub fn pkg_launch(id: String) -> AppResult<()> {
    launch(&id)
}

#[tauri::command]
pub async fn pkg_installed() -> AppResult<Installed> {
    blocking(|| {
        let has = |p: &str| crate::environment::which(p).is_some();
        Ok(Installed {
            apt: if has("dpkg-query") { Some(apt_installed()?) } else { None },
            flatpak: if has("flatpak") { flatpak_installed().ok() } else { None },
            snap: if has("snap") { snap_installed().ok() } else { None },
            appimage: appimages(),
        })
    })
    .await
}

#[tauri::command]
pub async fn pkg_search(query: String) -> AppResult<Vec<Package>> {
    blocking(move || search(&query)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AptDetails {
    show: String,
    depends: Vec<String>,
    required_by: Vec<String>,
}

#[tauri::command]
pub async fn pkg_details(name: String) -> AppResult<AptDetails> {
    blocking(move || apt_details(&name).map(|(show, depends, required_by)| AptDetails { show, depends, required_by })).await
}

#[tauri::command]
pub async fn pkg_install(app: AppHandle, source: String, id: String) -> AppResult<String> {
    let target = format!("{source}:{id}");
    let r = blocking(move || install(&source, &id)).await;
    record_in(&app, "packages", "install", &target, &r);
    r
}

#[tauri::command]
pub async fn pkg_remove(app: AppHandle, source: String, id: String) -> AppResult<String> {
    let target = format!("{source}:{id}");
    let r = blocking(move || remove(&source, &id)).await;
    record_in(&app, "packages", "remove", &target, &r);
    r
}

#[tauri::command]
pub async fn pkg_orphans() -> AppResult<Vec<String>> {
    blocking(orphans).await
}

#[tauri::command]
pub async fn pkg_autoremove(app: AppHandle) -> AppResult<String> {
    let r = blocking(autoremove).await;
    record_in(&app, "packages", "autoremove", "apt", &r);
    r
}

#[tauri::command]
pub async fn pkg_history() -> AppResult<Vec<HistoryEntry>> {
    blocking(|| Ok(history())).await
}

#[tauri::command]
pub async fn pkg_repositories() -> AppResult<Vec<Repository>> {
    blocking(|| Ok(repositories())).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateList {
    updates: Vec<Update>,
    lists_age_secs: Option<u64>,
}

#[tauri::command]
pub async fn updates_list() -> AppResult<UpdateList> {
    blocking(|| Ok(UpdateList { updates: updates()?, lists_age_secs: apt_lists_age_secs() })).await
}

#[tauri::command]
pub async fn updates_refresh(app: AppHandle) -> AppResult<String> {
    let r = blocking(refresh_lists).await;
    record_in(&app, "updates", "refresh package lists", "apt", &r);
    r
}

#[tauri::command]
pub async fn updates_install(app: AppHandle, source: String, names: Vec<String>) -> AppResult<String> {
    let target = format!("{source}: {}", crate::commands::summary(&names));
    let r = blocking(move || upgrade(&source, &names)).await;
    record_in(&app, "updates", "install updates", &target, &r);
    r
}
