//! Screen brightness and night light. Brightness goes through systemd-logind (no password for
//! the active session). Night light tints the screen warmer: on GNOME through its own night
//! light setting, on other X11 desktops through xrandr's gamma. The schedule runs in `watch`.

use std::fs;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Brightness {
    pub device: String,
    pub percent: u32,
}

/// The panel's backlight. Firmware (acpi_video) interfaces are a last resort: they are often
/// present but do nothing.
fn backlight() -> Option<(String, u64, u64)> {
    let mut devs: Vec<String> = fs::read_dir("/sys/class/backlight").ok()?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    devs.sort_by_key(|d| d.starts_with("acpi_video"));
    let d = devs.into_iter().next()?;
    let read = |f: &str| fs::read_to_string(format!("/sys/class/backlight/{d}/{f}")).ok()?.trim().parse::<u64>().ok();
    Some((d.clone(), read("brightness")?, read("max_brightness")?.max(1)))
}

pub fn brightness() -> Option<Brightness> {
    let (device, cur, max) = backlight()?;
    Some(Brightness { device, percent: ((cur * 100 + max / 2) / max) as u32 })
}

pub fn set_brightness(percent: u32) -> AppResult<()> {
    let (device, _, max) = backlight().ok_or_else(|| AppError::Unsupported("no adjustable screen backlight found".into()))?;
    // Never fully dark: 1% at least, so the screen stays readable.
    let value = (max * u64::from(percent.clamp(1, 100)) / 100).max(1);
    exec::run_ok("busctl", &["call", "org.freedesktop.login1", "/org/freedesktop/login1/session/auto", "org.freedesktop.login1.Session", "SetBrightness", "ssu", "backlight", &device, &value.to_string()], exec::SHORT)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Night light

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NightLight {
    /// "gnome", "xrandr", or null when this session cannot tint the screen.
    pub method: Option<String>,
    /// Temperature applied now, in kelvin (6500 = off).
    pub applied: u32,
    /// Whether the schedule (or "on") wants it active right now.
    pub active: bool,
}

const NEUTRAL: u32 = 6500;
static APPLIED: Mutex<u32> = Mutex::new(NEUTRAL);

fn method() -> Option<&'static str> {
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    if desktop.contains("GNOME") && crate::environment::which("gsettings").is_some() {
        Some("gnome")
    } else if std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("x11") && crate::environment::which("xrandr").is_some() {
        Some("xrandr")
    } else {
        None
    }
}

/// Red, green and blue levels (0 to 1) for a colour temperature, after Tanner Helland's fit of
/// black-body colour, normalised so 6500 K is neutral.
pub fn rgb(kelvin: u32) -> (f64, f64, f64) {
    let t = f64::from(kelvin.clamp(1000, NEUTRAL)) / 100.0;
    let r = if t <= 66.0 { 255.0 } else { 329.698_727_446 * (t - 60.0).powf(-0.133_204_759_2) };
    let g = if t <= 66.0 { 99.470_802_586_1 * t.ln() - 161.119_568_166_1 } else { 288.122_169_528_3 * (t - 60.0).powf(-0.075_514_849_2) };
    let b = if t >= 66.0 {
        255.0
    } else if t <= 19.0 {
        0.0
    } else {
        138.517_731_223_1 * (t - 10.0).ln() - 305.044_792_730_7
    };
    let n = |x: f64, at_neutral: f64| (x / at_neutral).clamp(0.0, 1.0);
    // Values at 6500 K, so neutral maps to exactly 1:1:1.
    (n(r, 255.0), n(g, 254.11), n(b, 250.04))
}

fn apply(kelvin: u32) -> AppResult<()> {
    match method() {
        Some("gnome") => {
            let schema = "org.gnome.settings-daemon.plugins.color";
            if kelvin >= NEUTRAL {
                exec::run_ok("gsettings", &["set", schema, "night-light-enabled", "false"], exec::SHORT)?;
            } else {
                exec::run_ok("gsettings", &["set", schema, "night-light-temperature", &format!("uint32 {kelvin}")], exec::SHORT)?;
                exec::run_ok("gsettings", &["set", schema, "night-light-schedule-automatic", "false"], exec::SHORT)?;
                exec::run_ok("gsettings", &["set", schema, "night-light-schedule-from", "0.0"], exec::SHORT)?;
                exec::run_ok("gsettings", &["set", schema, "night-light-schedule-to", "0.0"], exec::SHORT)?;
                exec::run_ok("gsettings", &["set", schema, "night-light-enabled", "true"], exec::SHORT)?;
            }
        }
        Some(_) => {
            let (r, g, b) = rgb(kelvin);
            let gamma = format!("{:.3}:{:.3}:{:.3}", r.max(0.1), g.max(0.1), b.max(0.1));
            let outputs = exec::run_ok("xrandr", &["--query"], exec::SHORT)?;
            for out in outputs.lines().filter(|l| l.contains(" connected")).filter_map(|l| l.split_whitespace().next()) {
                exec::run_ok("xrandr", &["--output", out, "--gamma", &gamma], exec::SHORT)?;
            }
        }
        None => return Err(AppError::Unsupported("night light needs GNOME or an X11 session".into())),
    }
    *APPLIED.lock().unwrap() = kelvin;
    Ok(())
}

fn setting_str(app: &AppHandle, key: &str) -> Option<String> {
    app.state::<Db>().setting(key).ok().flatten().and_then(|v| v.as_str().map(String::from))
}

fn minutes(hhmm: &str) -> Option<u32> {
    let (h, m) = hhmm.split_once(':')?;
    Some(h.parse::<u32>().ok()? * 60 + m.parse::<u32>().ok()?)
}

/// Is `now` (minutes after midnight) inside from..to? The window may cross midnight.
fn in_window(now: u32, from: u32, to: u32) -> bool {
    if from <= to { now >= from && now < to } else { now >= from || now < to }
}

fn local_minutes() -> u32 {
    // SAFETY: localtime_r only writes into the struct we pass.
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        (tm.tm_hour * 60 + tm.tm_min) as u32
    }
}

/// The temperature the settings ask for right now.
fn wanted(app: &AppHandle) -> u32 {
    let mode = setting_str(app, "nightLight").unwrap_or_else(|| "off".into());
    let temp = app.state::<Db>().setting("nightLightTemp").ok().flatten().and_then(|v| v.as_u64()).unwrap_or(4000) as u32;
    let on = match mode.as_str() {
        "on" => true,
        "schedule" => {
            let from = setting_str(app, "nightLightFrom").and_then(|s| minutes(&s)).unwrap_or(20 * 60);
            let to = setting_str(app, "nightLightTo").and_then(|s| minutes(&s)).unwrap_or(7 * 60);
            in_window(local_minutes(), from, to)
        }
        _ => false,
    };
    if on { temp.clamp(2500, 6000) } else { NEUTRAL }
}

/// Apply what the settings ask for. `force` re-applies even when unchanged (xrandr gamma resets
/// when displays change). Never touches the screen while night light was never used.
pub fn sync(app: &AppHandle, force: bool) -> AppResult<()> {
    let want = wanted(app);
    let applied = *APPLIED.lock().unwrap();
    if method().is_none() || (want == applied && !(force && want != NEUTRAL)) {
        return Ok(());
    }
    apply(want)
}

pub fn status(app: &AppHandle) -> NightLight {
    let applied = *APPLIED.lock().unwrap();
    NightLight { method: method().map(String::from), applied, active: wanted(app) < NEUTRAL }
}

/// Show a temperature at once while a slider moves; the schedule takes over afterwards.
pub fn preview(kelvin: u32) -> AppResult<()> {
    apply(kelvin.clamp(2500, NEUTRAL))
}

#[cfg(test)]
mod tests {
    #[test]
    fn colour_and_schedule() {
        let (r, g, b) = super::rgb(6500);
        assert!(r > 0.99 && g > 0.97 && b > 0.99);
        let (r, _, b) = super::rgb(3000);
        assert!(r > 0.99 && b < 0.7);
        assert!(super::in_window(23 * 60, 20 * 60, 7 * 60));
        assert!(super::in_window(60, 20 * 60, 7 * 60));
        assert!(!super::in_window(12 * 60, 20 * 60, 7 * 60));
        assert!(super::in_window(12 * 60, 9 * 60, 17 * 60));
        assert_eq!(super::minutes("07:30"), Some(450));
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::blocking;

#[tauri::command]
pub async fn screen_brightness() -> AppResult<Option<Brightness>> {
    blocking(|| Ok(brightness())).await
}

#[tauri::command]
pub async fn screen_set_brightness(percent: u32) -> AppResult<()> {
    blocking(move || set_brightness(percent)).await
}

#[tauri::command]
pub async fn night_status(app: AppHandle) -> AppResult<NightLight> {
    blocking(move || Ok(status(&app))).await
}

/// After the night light settings change: apply them now instead of at the next check.
#[tauri::command]
pub async fn night_sync(app: AppHandle) -> AppResult<NightLight> {
    blocking(move || {
        sync(&app, true)?;
        Ok(status(&app))
    })
    .await
}

#[tauri::command]
pub async fn night_preview(kelvin: u32) -> AppResult<()> {
    blocking(move || preview(kelvin)).await
}
