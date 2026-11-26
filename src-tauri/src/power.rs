//! Power: profiles (power-profiles-daemon), TLP detection, suspend/hibernate (logind),
//! screen blanking timeouts (XFCE or GNOME) and battery history stored in SQLite.

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerInfo {
    pub profiles: Option<Vec<String>>,
    pub active_profile: Option<String>,
    pub profile_driver: Option<String>,
    pub tlp: bool,
    pub can_suspend: bool,
    pub can_hibernate: bool,
    pub screen: Option<ScreenTimeouts>,
    pub desktop: String,
}

/// Minutes; 0 means never.
#[derive(Debug, Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScreenTimeouts {
    pub blank_on_ac: u32,
    pub blank_on_battery: u32,
    pub off_on_ac: Option<u32>,
    pub off_on_battery: Option<u32>,
}

fn logind_can(method: &str) -> bool {
    exec::run("busctl", &["call", "org.freedesktop.login1", "/org/freedesktop/login1", "org.freedesktop.login1.Manager", method], exec::SHORT).map(|o| o.stdout.contains("\"yes\"")).unwrap_or(false)
}

fn desktop() -> String {
    std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_lowercase()
}

const XFCE_KEYS: [&str; 4] = ["blank-on-ac", "blank-on-battery", "dpms-on-ac-off", "dpms-on-battery-off"];

fn xfconf_get(key: &str) -> Option<u32> {
    exec::run_ok("xfconf-query", &["-c", "xfce4-power-manager", "-p", &format!("/xfce4-power-manager/{key}")], exec::SHORT).ok()?.trim().parse().ok()
}

fn screen() -> Option<ScreenTimeouts> {
    let d = desktop();
    if d.contains("xfce") && crate::environment::which("xfconf-query").is_some() {
        // Unset keys use xfce4-power-manager's defaults.
        return Some(ScreenTimeouts {
            blank_on_ac: xfconf_get(XFCE_KEYS[0]).unwrap_or(15),
            blank_on_battery: xfconf_get(XFCE_KEYS[1]).unwrap_or(5),
            off_on_ac: Some(xfconf_get(XFCE_KEYS[2]).unwrap_or(0)),
            off_on_battery: Some(xfconf_get(XFCE_KEYS[3]).unwrap_or(0)),
        });
    }
    if d.contains("gnome") || d.contains("unity") {
        let secs = exec::run_ok("gsettings", &["get", "org.gnome.desktop.session", "idle-delay"], exec::SHORT).ok()?;
        let s: u32 = secs.split_whitespace().last()?.parse().ok()?;
        return Some(ScreenTimeouts { blank_on_ac: s / 60, blank_on_battery: s / 60, off_on_ac: None, off_on_battery: None });
    }
    None
}

pub fn info() -> PowerInfo {
    let has_ppd = crate::environment::which("powerprofilesctl").is_some();
    let list = if has_ppd { exec::run_ok("powerprofilesctl", &["list"], exec::SHORT).ok() } else { None };
    let profiles = list.as_ref().map(|l| l.lines().map(|x| x.trim().trim_start_matches("* ").trim_end_matches(':')).filter(|x| matches!(*x, "performance" | "balanced" | "power-saver")).map(String::from).collect::<Vec<_>>());
    PowerInfo {
        active_profile: if has_ppd { exec::run_ok("powerprofilesctl", &["get"], exec::SHORT).ok().map(|s| s.trim().to_string()) } else { None },
        profile_driver: list.and_then(|l| l.lines().find_map(|x| x.trim().strip_prefix("CpuDriver:").map(|v| v.trim().to_string()))),
        profiles,
        tlp: crate::environment::which("tlp").is_some(),
        can_suspend: logind_can("CanSuspend"),
        can_hibernate: logind_can("CanHibernate"),
        screen: screen(),
        desktop: desktop(),
    }
}

pub fn set_profile(profile: &str) -> AppResult<()> {
    if !matches!(profile, "performance" | "balanced" | "power-saver") {
        return Err(AppError::InvalidInput("unknown profile".into()));
    }
    exec::run_ok("powerprofilesctl", &["set", profile], exec::SHORT)?;
    Ok(())
}

pub fn sleep(kind: &str) -> AppResult<()> {
    if !matches!(kind, "suspend" | "hibernate") {
        return Err(AppError::InvalidInput("unknown sleep mode".into()));
    }
    exec::run_ok("systemctl", &[kind], exec::SHORT)?;
    Ok(())
}

pub fn set_screen(t: &ScreenTimeouts) -> AppResult<()> {
    let d = desktop();
    if t.blank_on_ac > 240 || t.blank_on_battery > 240 {
        return Err(AppError::InvalidInput("timeouts are limited to 240 minutes".into()));
    }
    if d.contains("xfce") {
        let vals = [Some(t.blank_on_ac), Some(t.blank_on_battery), t.off_on_ac, t.off_on_battery];
        for (k, v) in XFCE_KEYS.iter().zip(vals) {
            if let Some(v) = v {
                exec::run_ok("xfconf-query", &["-c", "xfce4-power-manager", "-p", &format!("/xfce4-power-manager/{k}"), "-n", "-t", "uint", "-s", &v.to_string()], exec::SHORT)?;
            }
        }
        Ok(())
    } else if d.contains("gnome") || d.contains("unity") {
        exec::run_ok("gsettings", &["set", "org.gnome.desktop.session", "idle-delay", &(t.blank_on_ac * 60).to_string()], exec::SHORT)?;
        Ok(())
    } else {
        Err(AppError::Unsupported("screen timeouts can be changed from Deck on XFCE and GNOME".into()))
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use crate::database::Db;
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn power_info() -> AppResult<PowerInfo> {
    blocking(|| Ok(info())).await
}

#[tauri::command]
pub async fn power_set_profile(app: AppHandle, profile: String) -> AppResult<()> {
    let target = profile.clone();
    let r = blocking(move || set_profile(&profile)).await;
    record_in(&app, "power", "set profile", &target, &r);
    r
}

#[tauri::command]
pub async fn power_sleep(app: AppHandle, kind: String) -> AppResult<()> {
    let target = kind.clone();
    record_in::<()>(&app, "power", "sleep", &target, &Ok(()));
    blocking(move || sleep(&kind)).await
}

#[tauri::command]
pub async fn power_set_screen(app: AppHandle, timeouts: ScreenTimeouts) -> AppResult<()> {
    let target = format!("blank {}/{} min", timeouts.blank_on_ac, timeouts.blank_on_battery);
    let r = blocking(move || set_screen(&timeouts)).await;
    record_in(&app, "power", "screen timeouts", &target, &r);
    r
}

#[tauri::command]
pub fn power_battery_history(app: AppHandle, hours: u32) -> AppResult<Vec<(i64, f64, String, Option<f64>)>> {
    app.state::<Db>().battery_history(hours.min(24 * 30))
}
