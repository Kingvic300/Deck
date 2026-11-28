//! Date, time and language: time zone, automatic time (NTP), manual time, system language and
//! keyboard layouts. timedatectl and localectl talk to systemd, which asks for authorization
//! itself (Polkit). Adding a language that is not generated yet runs locale-gen as root.

use std::collections::HashSet;
use std::fs;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub code: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DateTime {
    pub timezone: String,
    pub ntp: bool,
    pub can_ntp: bool,
    pub synchronized: bool,
    pub local_rtc: bool,
    pub timezones: Vec<String>,
    /// LANG, e.g. "en_NG.UTF-8".
    pub language: Option<String>,
    /// Locales generated on this system (can be chosen now).
    pub locales: Vec<String>,
    /// Every locale the system can generate.
    pub supported: Vec<String>,
    pub layouts: Vec<String>,
    /// Shortcut that switches between layouts (an XKB grp: option), if one is set.
    pub switch_key: Option<String>,
    pub all_layouts: Vec<Layout>,
    /// Keyboard changes apply to the running session only on X11.
    pub x11: bool,
}

fn kv(out: &str, key: &str) -> Option<String> {
    out.lines().find_map(|l| l.trim().strip_prefix(key).map(|v| v.trim().to_string())).filter(|v| !v.is_empty() && v != "(unset)")
}

fn all_layouts() -> Vec<Layout> {
    let text = fs::read_to_string("/usr/share/X11/xkb/rules/evdev.lst").unwrap_or_default();
    let mut on = false;
    let mut out = Vec::new();
    for l in text.lines() {
        if l.starts_with('!') {
            on = l.trim() == "! layout";
            continue;
        }
        if on {
            if let Some((code, name)) = l.trim().split_once(char::is_whitespace) {
                out.push(Layout { code: code.into(), name: name.trim().into() });
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

fn supported() -> Vec<String> {
    let mut v: Vec<String> = fs::read_to_string("/usr/share/i18n/SUPPORTED").unwrap_or_default().lines().filter_map(|l| l.split_whitespace().next()).filter(|l| l.ends_with(".UTF-8")).map(String::from).collect();
    v.sort();
    v.dedup();
    v
}

pub fn status() -> AppResult<DateTime> {
    let td = exec::run_ok("timedatectl", &["show"], exec::SHORT)?;
    let get = |k: &str| td.lines().find_map(|l| l.strip_prefix(&format!("{k}="))).unwrap_or("").to_string();
    let timezones = exec::run_ok("timedatectl", &["list-timezones"], exec::SHORT).unwrap_or_default().lines().map(String::from).collect();
    let loc = exec::run_ok("localectl", &["status"], exec::SHORT).unwrap_or_default();
    let mut locales: Vec<String> = exec::run_ok("localectl", &["list-locales"], exec::SHORT).unwrap_or_default().lines().map(String::from).filter(|l| l != "C.UTF-8").collect();
    locales.sort();
    let x11 = std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("x11") && crate::environment::which("setxkbmap").is_some();
    // The running session's layout (setxkbmap) wins over the system default (localectl).
    let session = if x11 { exec::run_ok("setxkbmap", &["-query"], exec::SHORT).ok() } else { None };
    let layouts = session.as_deref().and_then(|s| kv(s, "layout:")).or_else(|| kv(&loc, "X11 Layout:")).unwrap_or_else(|| "us".into());
    let options = session.as_deref().and_then(|s| kv(s, "options:")).or_else(|| kv(&loc, "X11 Options:")).unwrap_or_default();
    Ok(DateTime {
        timezone: get("Timezone"),
        ntp: get("NTP") == "yes",
        can_ntp: get("CanNTP") == "yes",
        synchronized: get("NTPSynchronized") == "yes",
        local_rtc: get("LocalRTC") == "yes",
        timezones,
        // LANG is often written without the encoding ("en_NG") while the installed locale is
        // listed as "en_NG.UTF-8"; report the listed name so the language shows as selected.
        language: kv(&loc, "System Locale:").and_then(|l| l.split_whitespace().find_map(|p| p.strip_prefix("LANG=").map(String::from))).map(|l| {
            if locales.contains(&l) {
                return l;
            }
            let base = l.split('.').next().unwrap_or(&l);
            locales.iter().find(|x| x.split('.').next() == Some(base) && x.to_lowercase().replace('-', "").ends_with(".utf8")).cloned().unwrap_or(l)
        }),
        locales,
        supported: supported(),
        layouts: layouts.split(',').map(String::from).filter(|s| !s.is_empty()).collect(),
        switch_key: options.split(',').find(|o| o.starts_with("grp:")).map(String::from),
        all_layouts: all_layouts(),
        x11,
    })
}

pub fn set_timezone(tz: &str) -> AppResult<()> {
    let known = exec::run_ok("timedatectl", &["list-timezones"], exec::SHORT)?;
    if !known.lines().any(|l| l == tz) {
        return Err(AppError::InvalidInput("unknown time zone".into()));
    }
    exec::run_ok("timedatectl", &["set-timezone", tz], exec::LONG)?;
    Ok(())
}

pub fn set_ntp(on: bool) -> AppResult<()> {
    exec::run_ok("timedatectl", &["set-ntp", if on { "true" } else { "false" }], exec::LONG)?;
    Ok(())
}

/// `when` is local time as "YYYY-MM-DD HH:MM:SS". Only allowed with automatic time off.
pub fn set_time(when: &str) -> AppResult<()> {
    let ok = when.len() == 19 && when.chars().enumerate().all(|(i, c)| match i {
        4 | 7 => c == '-',
        10 => c == ' ',
        13 | 16 => c == ':',
        _ => c.is_ascii_digit(),
    });
    if !ok {
        return Err(AppError::InvalidInput("use YYYY-MM-DD HH:MM:SS".into()));
    }
    exec::run_ok("timedatectl", &["set-time", when], exec::LONG)?;
    Ok(())
}

fn checked_locale(l: &str) -> AppResult<&str> {
    if !l.is_empty() && l.len() < 64 && l.chars().all(|c| c.is_ascii_alphanumeric() || "_.@-".contains(c)) {
        Ok(l)
    } else {
        Err(AppError::InvalidInput("invalid language".into()))
    }
}

/// Make `locale` the system language. A locale that is not generated yet is generated first.
/// Takes effect at the next login.
pub fn set_language(locale: &str) -> AppResult<()> {
    let locale = checked_locale(locale)?;
    let generated = exec::run_ok("localectl", &["list-locales"], exec::SHORT)?;
    if !generated.lines().any(|l| l == locale) {
        if !supported().iter().any(|s| s == locale) {
            return Err(AppError::InvalidInput("this language is not available on this system".into()));
        }
        // Uncomment (or add) the line in /etc/locale.gen, then generate. The locale is checked
        // against the system's own list above and passed as an argument, not into the script.
        const SCRIPT: &str = r#"set -e; line="$1 UTF-8"; if grep -q "^# *$1 UTF-8" /etc/locale.gen; then sed -i "s|^# *$1 UTF-8|$line|" /etc/locale.gen; elif ! grep -qx "$line" /etc/locale.gen; then echo "$line" >> /etc/locale.gen; fi; locale-gen"#;
        exec::privileged("sh", &["-c", SCRIPT, "sh", locale], exec::VERY_LONG)?;
    }
    exec::run_ok("localectl", &["set-locale", &format!("LANG={locale}")], exec::LONG)?;
    Ok(())
}

/// Keyboard layouts (first is the default) and the key that switches between them. Saved as the
/// system default (login screen and new sessions) and applied to this session on X11.
pub fn set_layouts(layouts: &[String], switch_key: Option<&str>) -> AppResult<()> {
    let known: HashSet<String> = all_layouts().into_iter().map(|l| l.code).collect();
    if layouts.is_empty() || layouts.len() > 4 || !layouts.iter().all(|l| known.contains(l)) {
        return Err(AppError::InvalidInput("choose one to four known layouts".into()));
    }
    if let Some(k) = switch_key {
        if !k.starts_with("grp:") || !k.chars().all(|c| c.is_ascii_alphanumeric() || "_:".contains(c)) {
            return Err(AppError::InvalidInput("invalid switch key".into()));
        }
    }
    let list = layouts.join(",");
    let opt = if layouts.len() > 1 { switch_key.unwrap_or("grp:alt_shift_toggle") } else { "" };
    exec::run_ok("localectl", &["set-x11-keymap", &list, "", "", opt], exec::LONG)?;
    if std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("x11") {
        let mut args = vec!["-layout", list.as_str(), "-option", ""];
        if !opt.is_empty() {
            args.extend(["-option", opt]);
        }
        exec::run_ok("setxkbmap", &args, exec::SHORT)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn checks() {
        assert!(super::set_time("2026-11-28 9:00:00").is_err());
        assert!(super::checked_locale("en_NG.UTF-8").is_ok());
        assert!(super::checked_locale("en; rm").is_err());
        assert_eq!(super::kv("  X11 Layout: us,fr\n", "X11 Layout:").as_deref(), Some("us,fr"));
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn dt_status() -> AppResult<DateTime> {
    blocking(status).await
}

#[tauri::command]
pub async fn dt_set(app: AppHandle, timezone: Option<String>, ntp: Option<bool>, time: Option<String>) -> AppResult<()> {
    let target = format!("{} {} {}", timezone.clone().unwrap_or_default(), ntp.map(|n| if n { "ntp on" } else { "ntp off" }).unwrap_or(""), time.clone().unwrap_or_default());
    let r = blocking(move || {
        if let Some(tz) = timezone {
            set_timezone(&tz)?;
        }
        if let Some(n) = ntp {
            set_ntp(n)?;
        }
        if let Some(t) = time {
            set_time(&t)?;
        }
        Ok(())
    })
    .await;
    record_in(&app, "datetime", "date and time", target.trim(), &r);
    r
}

#[tauri::command]
pub async fn dt_language(app: AppHandle, locale: String) -> AppResult<()> {
    let target = locale.clone();
    let r = blocking(move || set_language(&locale)).await;
    record_in(&app, "datetime", "language", &target, &r);
    r
}

#[tauri::command]
pub async fn dt_layouts(app: AppHandle, layouts: Vec<String>, switch_key: Option<String>) -> AppResult<()> {
    let target = layouts.join(",");
    let r = blocking(move || set_layouts(&layouts, switch_key.as_deref())).await;
    record_in(&app, "datetime", "keyboard layouts", &target, &r);
    r
}
