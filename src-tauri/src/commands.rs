//! Tauri commands. Each command is narrow, validates its input and never runs a shell.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use crate::database::{Db, Operation};
use crate::files::undo::{self, Step};
use crate::filesystem::{self, tools, trash, Listing, Place, Properties};
use crate::environment::{self, Environment};
use crate::error::{AppError, AppResult};
use crate::monitoring::{Metrics, Monitor, MAX_INTERVAL_MS, MIN_INTERVAL_MS};

/// Settings the frontend may write, with a validator for each value.
const SETTINGS: &[(&str, fn(&Value) -> bool)] = &[
    ("theme", |v| matches!(v.as_str(), Some("dark" | "light" | "system"))),
    ("accent", |v| v.as_str().is_some_and(is_hex_color)),
    ("monitorIntervalMs", |v| v.as_u64().is_some_and(|n| (MIN_INTERVAL_MS..=MAX_INTERVAL_MS).contains(&n))),
    ("backgroundMonitoring", Value::is_boolean),
    ("autoUpdate", Value::is_boolean),
    ("sidebarCollapsed", |v| v.as_array().is_some_and(|a| a.len() <= 64 && a.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 64)))),
    ("filesShowHidden", Value::is_boolean),
    ("sidebarRail", Value::is_boolean),
    ("desktopNotifications", Value::is_boolean),
    ("clipboardHistory", Value::is_boolean),
    ("disabledModules", |v| v.as_array().is_some_and(|a| a.len() <= 80 && a.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 64)))),
    ("terminalFontSize", |v| v.as_u64().is_some_and(|n| (9..=28).contains(&n))),
    ("terminalTheme", |v| matches!(v.as_str(), Some("deck" | "light" | "solarized" | "contrast"))),
    ("terminalShell", |v| v.as_str().is_some_and(|s| s.starts_with('/') && s.len() < 200)),
    // "list" is the details view: the name it had when there were two views.
    ("filesView", |v| v.as_str().is_some_and(is_view)),
    ("filesFolderViews", |v| v.as_object().is_some_and(|o| o.len() <= 500 && o.iter().all(|(k, v)| k.len() <= 4096 && v.as_str().is_some_and(is_view)))),
    ("filesSidebar", Value::is_boolean),
    ("filesPreview", Value::is_boolean),
    ("filesPinned", |v| v.as_array().is_some_and(|a| a.len() <= 100 && a.iter().all(|x| x.as_str().is_some_and(|s| s.starts_with('/') && s.len() <= 4096)))),
    ("filesRestoreTabs", Value::is_boolean),
    ("filesSession", |v| small_json(v)),
    ("filesSessions", |v| v.is_object() && small_json(v)),
    ("filesSort", |v| v.is_array() && small_json(v)),
    ("filesGroup", |v| matches!(v.as_str(), Some("none" | "type" | "modified" | "size" | "name" | "tag"))),
    ("filesGit", Value::is_boolean),
    ("filesFullDates", Value::is_boolean),
    ("filesSingleClick", Value::is_boolean),
    ("filesSpeedLimit", |v| v.as_u64().is_some_and(|n| n <= 100_000)),
    ("colorTheme", |v| v.as_str().is_some_and(|s| s.len() <= 40 && s.chars().all(|c| c.is_ascii_lowercase() || c == '-'))),
    ("nearbyEnabled", Value::is_boolean),
    ("nearbyAutoAccept", Value::is_boolean),
    ("downloadAction", |v| matches!(v.as_str(), Some("open" | "notify" | "off"))),
    ("runInBackground", Value::is_boolean),
    ("audioAutoSwitch", Value::is_boolean),
    ("deviceAlerts", Value::is_boolean),
    ("nightLight", |v| matches!(v.as_str(), Some("off" | "on" | "schedule"))),
    ("nightLightTemp", |v| v.as_u64().is_some_and(|n| (2500..=6000).contains(&n))),
    ("nightLightFrom", |v| v.as_str().is_some_and(is_hhmm)),
    ("nightLightTo", |v| v.as_str().is_some_and(is_hhmm)),
    ("setupChecklistDismissed", Value::is_boolean),
    ("dashboardWidgets", |v| v.as_array().is_some_and(|a| a.len() <= 64 && a.iter().all(|x| x.as_str().is_some_and(|s| s.len() <= 64)))),
];

fn is_view(s: &str) -> bool {
    matches!(s, "list" | "grid" | "columns" | "cards" | "compact" | "photos")
}

fn small_json(v: &Value) -> bool {
    v.to_string().len() <= 256 * 1024
}

fn is_hhmm(s: &str) -> bool {
    s.len() == 5 && s.as_bytes()[2] == b':' && s[..2].parse::<u32>().is_ok_and(|h| h < 24) && s[3..].parse::<u32>().is_ok_and(|m| m < 60)
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

#[tauri::command]
pub fn get_environment() -> Environment {
    environment::detect()
}

#[tauri::command]
pub fn metrics_latest(monitor: State<Arc<Monitor>>) -> Option<Metrics> {
    monitor.latest()
}

#[tauri::command]
pub fn metrics_history(monitor: State<Arc<Monitor>>) -> Vec<Metrics> {
    monitor.history()
}

/// Whether `value` is allowed for setting `key` (also used when importing settings).
pub fn valid_setting(key: &str, value: &Value) -> bool {
    SETTINGS.iter().any(|(k, valid)| *k == key && valid(value))
}

#[tauri::command]
pub fn settings_get(db: State<Db>) -> AppResult<serde_json::Map<String, Value>> {
    db.settings()
}

#[tauri::command]
pub fn settings_set(key: String, value: Value, db: State<Db>, monitor: State<Arc<Monitor>>) -> AppResult<()> {
    let (_, valid) = SETTINGS
        .iter()
        .find(|(k, _)| *k == key)
        .ok_or_else(|| AppError::InvalidInput(format!("unknown setting `{key}`")))?;
    if !valid(&value) {
        return Err(AppError::InvalidInput(format!("invalid value for `{key}`")));
    }
    db.set_setting(&key, &value)?;
    // Layout tweaks are noise in the history; record only settings that change behavior.
    if !matches!(key.as_str(), "sidebarCollapsed" | "sidebarRail" | "terminalFontSize" | "terminalTheme" | "terminalShell" | "dashboardWidgets" | "colorTheme") && !key.starts_with("files") {
        db.log("settings", "change", Some(&key), "ok", Some(&value.to_string()))?;
    }
    match key.as_str() {
        "monitorIntervalMs" => monitor.configure(value.as_u64(), None),
        "backgroundMonitoring" => monitor.configure(None, value.as_bool()),
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub fn operations_recent(limit: Option<u32>, db: State<Db>) -> AppResult<Vec<Operation>> {
    db.operations(limit.unwrap_or(100).min(1000))
}

// ---------------------------------------------------------------------------------------------
// Files. These run on a blocking thread so a slow disk or a big copy never freezes the window.

pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| AppError::Other(e.to_string()))?
}

/// Record a file operation in the history, with its outcome.
pub fn record<T>(app: &AppHandle, action: &str, target: &str, result: &AppResult<T>) {
    record_in(app, "files", action, target, result);
}

/// Record an operation of any module in the history, with its outcome.
pub fn record_in<T>(app: &AppHandle, module: &str, action: &str, target: &str, result: &AppResult<T>) {
    let (outcome, detail) = match result {
        Ok(_) => ("ok", None),
        Err(e) => ("failed", Some(e.to_string())),
    };
    let _ = app.state::<Db>().log(module, action, Some(target), outcome, detail.as_deref());
}

pub fn summary(paths: &[String]) -> String {
    match paths {
        [one] => one.clone(),
        _ => format!("{} items", paths.len()),
    }
}

#[tauri::command]
pub fn fs_places() -> Vec<Place> {
    filesystem::places()
}

#[tauri::command]
pub async fn fs_list(path: String, show_hidden: bool) -> AppResult<Listing> {
    blocking(move || filesystem::list(&path, show_hidden)).await
}

#[tauri::command]
pub async fn fs_properties(path: String) -> AppResult<Properties> {
    blocking(move || filesystem::properties(&path)).await
}

#[tauri::command]
pub async fn fs_create_folder(app: AppHandle, parent: String, name: String) -> AppResult<String> {
    let r = blocking(move || filesystem::create_folder(&parent, &name)).await;
    if let Ok(p) = &r {
        undo::push(&app, "New folder", vec![Step::Appeared { path: p.into() }]);
    }
    record(&app, "create folder", r.as_deref().unwrap_or("?"), &r);
    r
}

#[tauri::command]
pub async fn fs_create_file(app: AppHandle, parent: String, name: String) -> AppResult<String> {
    let r = blocking(move || filesystem::create_file(&parent, &name)).await;
    if let Ok(p) = &r {
        undo::push(&app, "New file", vec![Step::Appeared { path: p.into() }]);
    }
    record(&app, "create file", r.as_deref().unwrap_or("?"), &r);
    r
}

#[tauri::command]
pub async fn fs_rename(app: AppHandle, path: String, new_name: String) -> AppResult<String> {
    let target = format!("{path} -> {new_name}");
    let from = path.clone();
    let r = blocking(move || filesystem::rename(&path, &new_name)).await;
    if let Ok(to) = r.as_ref().map(PathBuf::from) {
        if to != Path::new(&from) {
            undo::push(&app, "Rename", vec![Step::Moved { from: from.into(), to }]);
        }
    }
    record(&app, "rename", &target, &r);
    r
}

#[tauri::command]
pub async fn fs_transfer(app: AppHandle, paths: Vec<String>, dest: String, mv: bool) -> AppResult<Vec<String>> {
    let target = format!("{} -> {dest}", summary(&paths));
    let r = blocking(move || filesystem::transfer(&paths, &dest, mv)).await;
    record(&app, if mv { "move" } else { "copy" }, &target, &r);
    r
}

#[tauri::command]
pub async fn fs_trash(app: AppHandle, paths: Vec<String>) -> AppResult<()> {
    let target = summary(&paths);
    let r = blocking(move || {
        let list = paths.iter().map(|p| filesystem::checked(p)).collect::<AppResult<Vec<_>>>()?;
        undo::trash_with_ids(&list)
    })
    .await
    .map(|steps| undo::push(&app, "Move to Trash", steps));
    record(&app, "move to trash", &target, &r);
    r
}

/// Open a file or folder with the desktop's default application (xdg-open).
#[tauri::command]
pub fn fs_open(app: AppHandle, path: String) -> AppResult<()> {
    let p = filesystem::checked(&path)?;
    app.opener().open_path(p.to_string_lossy(), None::<&str>).map_err(|e| AppError::Other(e.to_string()))
}

#[tauri::command]
pub async fn fs_checksum(path: String, algo: String) -> AppResult<String> {
    blocking(move || tools::checksum(&path, &algo)).await
}

#[tauri::command]
pub async fn fs_preview(path: String) -> AppResult<tools::Preview> {
    blocking(move || tools::preview(&path)).await
}

#[tauri::command]
pub async fn fs_archive(app: AppHandle, paths: Vec<String>, dest: String, name: String) -> AppResult<String> {
    let target = format!("{} -> {dest}/{name}", summary(&paths));
    let r = blocking(move || tools::create_archive(&paths, &dest, &name)).await;
    record(&app, "create archive", &target, &r);
    r
}

#[tauri::command]
pub async fn fs_extract(app: AppHandle, path: String) -> AppResult<String> {
    let target = path.clone();
    let r = blocking(move || tools::extract_archive(&path)).await;
    record(&app, "extract archive", &target, &r);
    r
}

#[tauri::command]
pub async fn fs_search(root: String, query: String, include_hidden: bool) -> AppResult<tools::SearchResult> {
    blocking(move || tools::search(&root, &query, include_hidden, 2000)).await
}

#[tauri::command]
pub async fn fs_dir_size(path: String) -> AppResult<tools::DirSize> {
    blocking(move || tools::dir_size(&path)).await
}

#[tauri::command]
pub async fn fs_thumbnail(path: String) -> AppResult<Option<String>> {
    blocking(move || tools::thumbnail(&path)).await
}

#[tauri::command]
pub async fn fs_save_thumbnail(path: String, data_url: String) -> AppResult<String> {
    blocking(move || tools::save_thumbnail(&path, &data_url)).await
}

/// Sorts a file for the viewer. Opening a file is an explicit choice, so that one file is also
/// allowed through the asset protocol even when it sits outside the default folders (a video
/// under /usr/share, a PDF on another disk); the deny list in tauri.conf.json still applies.
#[tauri::command]
pub async fn fs_inspect(app: AppHandle, path: String) -> AppResult<crate::filesystem::viewer::Viewable> {
    let v = blocking({
        let path = path.clone();
        move || crate::filesystem::viewer::inspect(&path)
    })
    .await?;
    let _ = app.asset_protocol_scope().allow_file(&path);
    Ok(v)
}

#[tauri::command]
pub async fn fs_data_url(path: String) -> AppResult<String> {
    blocking(move || crate::filesystem::viewer::data_url(&path)).await
}

#[tauri::command]
pub fn fs_cancel_scans() {
    tools::cancel_scans();
}

/// Write a report or export to a path the user picked in the save dialog.
#[tauri::command]
pub async fn save_text(app: AppHandle, path: String, contents: String) -> AppResult<()> {
    let target = path.clone();
    let r = blocking(move || {
        let p = filesystem::checked(&path)?;
        std::fs::write(&p, contents)?;
        Ok(())
    })
    .await;
    record(&app, "save export", &target, &r);
    r
}

#[tauri::command]
pub async fn trash_list() -> AppResult<Vec<trash::TrashEntry>> {
    blocking(trash::list).await
}

#[tauri::command]
pub async fn trash_restore(app: AppHandle, ids: Vec<String>) -> AppResult<()> {
    let target = format!("{} items", ids.len());
    let r = blocking(move || trash::restore(&ids)).await;
    record(&app, "restore from trash", &target, &r);
    r
}

/// Permanent deletion. The frontend confirms first; this is recorded in the history.
#[tauri::command]
pub async fn trash_delete(app: AppHandle, ids: Vec<String>) -> AppResult<usize> {
    let target = format!("{} items", ids.len());
    let r = blocking(move || trash::purge(&ids)).await;
    record(&app, "delete permanently", &target, &r);
    r
}

#[tauri::command]
pub async fn trash_empty(app: AppHandle) -> AppResult<usize> {
    let r = blocking(trash::empty).await;
    record(&app, "empty trash", "trash", &r);
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_settings() {
        let check = |k: &str, v: Value| SETTINGS.iter().find(|(n, _)| *n == k).is_some_and(|(_, f)| f(&v));
        assert!(check("theme", "dark".into()));
        assert!(!check("theme", "neon".into()));
        assert!(check("accent", "#3cc8dc".into()));
        assert!(!check("accent", "red".into()));
        assert!(check("monitorIntervalMs", 2000.into()));
        assert!(!check("monitorIntervalMs", 10.into()));
        assert!(!check("unknown", true.into()));
    }
}
