//! Moving Deck to another computer: export settings, automation rules, notes and the terminal's
//! folder history to one JSON file, and import such a file. Imported settings pass the same
//! checks as settings changed in the app. Imported rules that run programs or copy folders come
//! in turned off, so a file from elsewhere can never start running commands by itself.

use std::fs;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::automation::{Action, Rule};
use crate::database::Db;
use crate::error::{AppError, AppResult};

const FORMAT: &str = "deck-settings";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteOut {
    title: String,
    body: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Export {
    format: String,
    version: u32,
    exported_at: i64,
    settings: serde_json::Map<String, Value>,
    #[serde(default)]
    automations: Vec<Rule>,
    #[serde(default)]
    notes: Vec<NoteOut>,
    #[serde(default)]
    cd_history: String,
    /// Things the page keeps itself (video resume positions), passed through as is.
    #[serde(default)]
    browser: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub settings: usize,
    pub skipped_settings: Vec<String>,
    pub automations: usize,
    /// Rules that run programs or copy folders, imported turned off.
    pub disabled_automations: usize,
    pub notes: usize,
    pub cd_history: bool,
    pub browser: Value,
}

fn cd_history_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("shell").join("cd-history"))
}

fn checked_file(path: &str) -> AppResult<std::path::PathBuf> {
    let p = crate::filesystem::checked(path)?;
    if p.extension().and_then(|e| e.to_str()) != Some("json") {
        return Err(AppError::InvalidInput("use a .json file".into()));
    }
    Ok(p)
}

pub fn export(app: &AppHandle, path: &str, browser: Value) -> AppResult<()> {
    let p = checked_file(path)?;
    let db = app.state::<Db>();
    let notes = {
        let conn = db.conn();
        let mut st = conn.prepare("SELECT title, body FROM notes ORDER BY updated")?;
        let rows = st.query_map([], |r| Ok(NoteOut { title: r.get(0)?, body: r.get(1)? }))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let data = Export {
        format: FORMAT.into(),
        version: 1,
        exported_at: std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0),
        settings: db.settings()?,
        automations: db.rules()?.into_iter().map(|mut r| {
            r.id = 0;
            r
        }).collect(),
        notes,
        cd_history: cd_history_path(app).and_then(|p| fs::read_to_string(p).ok()).unwrap_or_default(),
        browser,
    };
    fs::write(p, serde_json::to_string_pretty(&data)?)?;
    Ok(())
}

pub fn import(app: &AppHandle, path: &str) -> AppResult<ImportSummary> {
    let p = checked_file(path)?;
    let text = fs::read_to_string(p)?;
    if text.len() > 32 * 1024 * 1024 {
        return Err(AppError::InvalidInput("the file is too large".into()));
    }
    let data: Export = serde_json::from_str(&text).map_err(|e| AppError::InvalidInput(format!("not a Deck settings file ({e})")))?;
    if data.format != FORMAT {
        return Err(AppError::InvalidInput("not a Deck settings file".into()));
    }
    let db = app.state::<Db>();
    let mut sum = ImportSummary { settings: 0, skipped_settings: Vec::new(), automations: 0, disabled_automations: 0, notes: 0, cd_history: false, browser: data.browser };
    for (k, v) in &data.settings {
        if crate::commands::valid_setting(k, v) {
            db.set_setting(k, v)?;
            sum.settings += 1;
        } else {
            sum.skipped_settings.push(k.clone());
        }
    }
    let existing: Vec<String> = db.rules()?.into_iter().map(|r| r.name).collect();
    for mut r in data.automations {
        if existing.contains(&r.name) {
            continue;
        }
        r.id = 0;
        if matches!(r.action, Action::RunCommand { .. } | Action::SyncFolder { .. }) && r.enabled {
            r.enabled = false;
            sum.disabled_automations += 1;
        }
        db.save_rule(&r)?;
        sum.automations += 1;
    }
    {
        let conn = db.conn();
        for n in &data.notes {
            let dup: i64 = conn.query_row("SELECT COUNT(*) FROM notes WHERE title = ?1 AND body = ?2", params![n.title, n.body], |r| r.get(0))?;
            if dup == 0 {
                conn.execute("INSERT INTO notes (title, body, updated) VALUES (?1, ?2, ?3)", params![n.title, n.body, data.exported_at])?;
                sum.notes += 1;
            }
        }
    }
    // Only well-formed "epoch<TAB>/absolute/path" lines.
    let lines: String = data.cd_history.lines().filter(|l| l.split_once('\t').is_some_and(|(t, p)| t.parse::<u64>().is_ok() && p.starts_with('/') && !p.contains('\0'))).map(|l| format!("{l}\n")).collect();
    if !lines.is_empty() {
        if let Some(path) = cd_history_path(app) {
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir)?;
            }
            use std::io::Write;
            fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(lines.as_bytes())?;
            sum.cd_history = true;
        }
    }
    db.log("settings", "import", Some(path), "ok", Some(&format!("{} settings, {} rules", sum.settings, sum.automations)))?;
    Ok(sum)
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::blocking;

#[tauri::command]
pub async fn settings_export(app: AppHandle, path: String, browser: Value) -> AppResult<()> {
    blocking(move || export(&app, &path, browser)).await
}

#[tauri::command]
pub async fn settings_import(app: AppHandle, path: String) -> AppResult<ImportSummary> {
    blocking(move || import(&app, &path)).await
}

#[cfg(test)]
mod live {
    /// Reads every new module's status on this machine: cargo test --lib live_reads -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live_reads() {
        let fw = crate::firmware::status().unwrap();
        eprintln!("firmware: {} devices, {} updates, note {:?}", fw.devices.len(), fw.devices.iter().filter(|d| d.update.is_some()).count(), fw.note);
        let dt = crate::datetime::status().unwrap();
        eprintln!("datetime: {} ntp={} lang={:?} layouts={:?} ({} zones, {} layouts)", dt.timezone, dt.ntp, dt.language, dt.layouts, dt.timezones.len(), dt.all_layouts.len());
        let u = crate::users::list().unwrap();
        eprintln!("users: {:?} admin group {} dm {:?} autologin supported {}", u.users.iter().map(|x| (&x.name, x.admin, x.autologin)).collect::<Vec<_>>(), u.admin_group, u.display_manager, u.autologin_supported);
        let p = crate::printers::status().unwrap();
        eprintln!("printers: installed {} running {} printers {}", p.installed, p.running, p.printers.len());
        eprintln!("brightness: {:?}", crate::screen::brightness());
        let (s, i) = (crate::shares::shares(), crate::shares::images());
        eprintln!("shares {} images {}", s.len(), i.len());
        let _ = crate::netuse::sample().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(2));
        let d = crate::netuse::sample().unwrap();
        eprintln!("data use: {:?}", d.apps.iter().take(3).map(|a| (&a.app, a.down_total, a.up_total)).collect::<Vec<_>>());
        let h = crate::hosts::status().unwrap();
        eprintln!("hosts: {} deck entries, {} system, dns {:?}", h.entries.len(), h.system.len(), h.dns.iter().map(|d| (&d.connection, &d.servers, &d.active)).collect::<Vec<_>>());
        let f = crate::fstab::status().unwrap();
        eprintln!("fstab: {:?} candidates {:?}", f.entries.iter().map(|e| (&e.mountpoint, e.protected, e.mounted)).collect::<Vec<_>>(), f.candidates.iter().map(|c| (&c.device, &c.fstype)).collect::<Vec<_>>());
        eprintln!("router battery: {:?}", crate::network::router_battery());
    }
}
