//! Desktop customization for XFCE and GNOME (xfconf-query, gsettings), displays (xrandr) and
//! wallpapers. Each setting is described once with a getter and setter per desktop, and only
//! settings the current desktop supports are offered. KDE is detected and pointed to its own
//! System Settings.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::sysfs::list_dir;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Desk {
    Xfce,
    Gnome,
    Kde,
    Other,
}

pub fn desk() -> Desk {
    let d = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_lowercase();
    if d.contains("xfce") {
        Desk::Xfce
    } else if d.contains("gnome") || d.contains("unity") || d.contains("budgie") {
        Desk::Gnome
    } else if d.contains("kde") || d.contains("plasma") {
        Desk::Kde
    } else {
        Desk::Other
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setting {
    pub id: &'static str,
    pub group: &'static str,
    pub label: &'static str,
    pub help: Option<&'static str>,
    /// "choice", "bool", "int", "text"
    pub kind: &'static str,
    pub value: Value,
    pub options: Vec<String>,
    pub min: Option<i64>,
    pub max: Option<i64>,
    pub unit: Option<&'static str>,
}

// ---------------------------------------------------------------------------------------------
// Theme discovery

fn theme_dirs(sub: &str) -> Vec<PathBuf> {
    let home = std::env::var("HOME").unwrap_or_default();
    let bases = if sub == "themes" { vec![format!("{home}/.themes"), format!("{home}/.local/share/themes"), "/usr/share/themes".into()] } else { vec![format!("{home}/.icons"), format!("{home}/.local/share/icons"), "/usr/share/icons".into()] };
    bases.into_iter().flat_map(list_dir).collect()
}

fn names(dirs: Vec<PathBuf>, test: impl Fn(&Path) -> bool) -> Vec<String> {
    dirs.into_iter().filter(|d| test(d)).filter_map(|d| d.file_name().map(|n| n.to_string_lossy().into_owned())).collect::<BTreeSet<_>>().into_iter().collect()
}

pub fn gtk_themes() -> Vec<String> {
    names(theme_dirs("themes"), |d| d.join("gtk-3.0").is_dir())
}
pub fn wm_themes() -> Vec<String> {
    names(theme_dirs("themes"), |d| d.join("xfwm4").is_dir())
}
pub fn icon_themes() -> Vec<String> {
    names(theme_dirs("icons"), |d| d.join("index.theme").exists() && !d.join("cursors").is_dir() && d.file_name().is_some_and(|n| n != "default" && n != "hicolor"))
}
pub fn cursor_themes() -> Vec<String> {
    names(theme_dirs("icons"), |d| d.join("cursors").is_dir())
}

// ---------------------------------------------------------------------------------------------
// Backends

fn xf_get(channel: &str, prop: &str) -> Option<String> {
    let o = exec::run("xfconf-query", &["-c", channel, "-p", prop], exec::SHORT).ok()?;
    o.ok().then(|| o.stdout.trim().to_string())
}

fn xf_set(channel: &str, prop: &str, kind: &str, value: &str) -> AppResult<()> {
    // -n creates the property if it does not exist yet; -t gives its type.
    exec::run_ok("xfconf-query", &["-c", channel, "-p", prop, "-n", "-t", kind, "-s", value], exec::SHORT)?;
    Ok(())
}

fn gs_get(schema: &str, key: &str) -> Option<String> {
    let o = exec::run("gsettings", &["get", schema, key], exec::SHORT).ok()?;
    o.ok().then(|| o.stdout.trim().trim_matches('\'').to_string())
}

fn gs_set(schema: &str, key: &str, value: &str) -> AppResult<()> {
    exec::run_ok("gsettings", &["set", schema, key, value], exec::SHORT)?;
    Ok(())
}

/// GVariant string literal.
fn gstr(s: &str) -> String {
    format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'"))
}

struct Def {
    id: &'static str,
    group: &'static str,
    label: &'static str,
    help: Option<&'static str>,
    kind: &'static str,
    min: Option<i64>,
    max: Option<i64>,
    unit: Option<&'static str>,
    /// (channel or schema, property or key, xfconf type)
    xfce: Option<(&'static str, &'static str, &'static str)>,
    gnome: Option<(&'static str, &'static str)>,
}

const DEFS: &[Def] = &[
    Def { id: "gtk-theme", group: "Appearance", label: "Application theme", help: Some("Colors and shapes of windows, buttons and menus (GTK)."), kind: "choice", min: None, max: None, unit: None, xfce: Some(("xsettings", "/Net/ThemeName", "string")), gnome: Some(("org.gnome.desktop.interface", "gtk-theme")) },
    Def { id: "wm-theme", group: "Appearance", label: "Window border theme", help: None, kind: "choice", min: None, max: None, unit: None, xfce: Some(("xfwm4", "/general/theme", "string")), gnome: None },
    Def { id: "icon-theme", group: "Appearance", label: "Icon theme", help: None, kind: "choice", min: None, max: None, unit: None, xfce: Some(("xsettings", "/Net/IconThemeName", "string")), gnome: Some(("org.gnome.desktop.interface", "icon-theme")) },
    Def { id: "cursor-theme", group: "Appearance", label: "Cursor theme", help: Some("Some apps pick it up only after you log in again."), kind: "choice", min: None, max: None, unit: None, xfce: Some(("xsettings", "/Gtk/CursorThemeName", "string")), gnome: Some(("org.gnome.desktop.interface", "cursor-theme")) },
    Def { id: "cursor-size", group: "Appearance", label: "Cursor size", help: None, kind: "int", min: Some(16), max: Some(96), unit: Some("px"), xfce: Some(("xsettings", "/Gtk/CursorThemeSize", "int")), gnome: Some(("org.gnome.desktop.interface", "cursor-size")) },
    Def { id: "font", group: "Fonts", label: "Interface font", help: Some("Family and size, for example: Cantarell 11"), kind: "text", min: None, max: None, unit: None, xfce: Some(("xsettings", "/Gtk/FontName", "string")), gnome: Some(("org.gnome.desktop.interface", "font-name")) },
    Def { id: "mono-font", group: "Fonts", label: "Monospace font", help: Some("Used by terminals and code editors."), kind: "text", min: None, max: None, unit: None, xfce: Some(("xsettings", "/Gtk/MonospaceFontName", "string")), gnome: Some(("org.gnome.desktop.interface", "monospace-font-name")) },
    Def { id: "dark", group: "Appearance", label: "Prefer dark style", help: Some("Apps that follow the system style switch to dark."), kind: "bool", min: None, max: None, unit: None, xfce: None, gnome: Some(("org.gnome.desktop.interface", "color-scheme")) },
    Def { id: "workspaces", group: "Windows", label: "Number of workspaces", help: None, kind: "int", min: Some(1), max: Some(16), unit: None, xfce: Some(("xfwm4", "/general/workspace_count", "int")), gnome: Some(("org.gnome.desktop.wm.preferences", "num-workspaces")) },
    Def { id: "focus-follows-mouse", group: "Windows", label: "Focus follows the mouse", help: Some("Windows take focus when the pointer moves over them, without clicking."), kind: "bool", min: None, max: None, unit: None, xfce: Some(("xfwm4", "/general/click_to_focus", "bool")), gnome: Some(("org.gnome.desktop.wm.preferences", "focus-mode")) },
    Def { id: "snap", group: "Windows", label: "Snap windows to screen edges", help: None, kind: "bool", min: None, max: None, unit: None, xfce: Some(("xfwm4", "/general/snap_to_border", "bool")), gnome: Some(("org.gnome.mutter", "edge-tiling")) },
    Def { id: "repeat-delay", group: "Keyboard and mouse", label: "Key repeat delay", help: Some("How long a key is held before it repeats."), kind: "int", min: Some(100), max: Some(2000), unit: Some("ms"), xfce: Some(("keyboards", "/Default/KeyRepeat/Delay", "int")), gnome: Some(("org.gnome.desktop.peripherals.keyboard", "delay")) },
    Def { id: "repeat-rate", group: "Keyboard and mouse", label: "Key repeat rate", help: None, kind: "int", min: Some(5), max: Some(100), unit: Some("per second"), xfce: Some(("keyboards", "/Default/KeyRepeat/Rate", "int")), gnome: Some(("org.gnome.desktop.peripherals.keyboard", "repeat-interval")) },
    Def { id: "tap-to-click", group: "Keyboard and mouse", label: "Tap to click on the touchpad", help: None, kind: "bool", min: None, max: None, unit: None, xfce: None, gnome: Some(("org.gnome.desktop.peripherals.touchpad", "tap-to-click")) },
    Def { id: "natural-scroll", group: "Keyboard and mouse", label: "Natural scrolling on the touchpad", help: None, kind: "bool", min: None, max: None, unit: None, xfce: None, gnome: Some(("org.gnome.desktop.peripherals.touchpad", "natural-scroll")) },
    Def { id: "lock-on-suspend", group: "Screen lock", label: "Lock the screen before suspend", help: None, kind: "bool", min: None, max: None, unit: None, xfce: Some(("xfce4-power-manager", "/xfce4-power-manager/lock-screen-suspend-hibernate", "bool")), gnome: Some(("org.gnome.desktop.screensaver", "ubuntu-lock-on-suspend")) },
    Def { id: "lock-enabled", group: "Screen lock", label: "Lock the screen when it blanks", help: None, kind: "bool", min: None, max: None, unit: None, xfce: Some(("xfce4-screensaver", "/lock/enabled", "bool")), gnome: Some(("org.gnome.desktop.screensaver", "lock-enabled")) },
];

fn options_for(id: &str) -> Vec<String> {
    match id {
        "gtk-theme" => gtk_themes(),
        "wm-theme" => wm_themes(),
        "icon-theme" => icon_themes(),
        "cursor-theme" => cursor_themes(),
        _ => Vec::new(),
    }
}

fn read(def: &Def, d: Desk) -> Option<Value> {
    let raw = match d {
        Desk::Xfce => {
            let (c, p, _) = def.xfce?;
            // Unset properties mean XFCE's built-in default.
            xf_get(c, p).or_else(|| match def.id {
                "repeat-delay" => Some("500".into()),
                "repeat-rate" => Some("20".into()),
                _ => None,
            })
        }
        Desk::Gnome => {
            let (s, k) = def.gnome?;
            gs_get(s, k)
        }
        _ => None,
    };
    let v = raw?;
    Some(match (def.id, def.kind) {
        // XFCE stores "click to focus", the opposite of focus follows mouse.
        ("focus-follows-mouse", _) if d == Desk::Xfce => json!(v != "true"),
        ("focus-follows-mouse", _) => json!(v == "sloppy" || v == "mouse"),
        ("dark", _) => json!(v.contains("dark")),
        ("repeat-rate", _) if d == Desk::Gnome => json!(1000 / v.split_whitespace().last()?.parse::<i64>().ok()?.max(1)),
        (_, "bool") => json!(v == "true"),
        (_, "int") => json!(v.split_whitespace().last()?.parse::<i64>().ok()?),
        _ => json!(v),
    })
}

pub fn settings() -> Vec<Setting> {
    let d = desk();
    DEFS.iter()
        .filter_map(|def| {
            let value = read(def, d)?;
            Some(Setting { id: def.id, group: def.group, label: def.label, help: def.help, kind: def.kind, value, options: options_for(def.id), min: def.min, max: def.max, unit: def.unit })
        })
        .collect()
}

pub fn set(id: &str, value: &Value) -> AppResult<()> {
    let d = desk();
    let def = DEFS.iter().find(|x| x.id == id).ok_or_else(|| AppError::InvalidInput("unknown setting".into()))?;
    // Validate against the definition.
    let text: String = match def.kind {
        "bool" => value.as_bool().ok_or_else(|| AppError::InvalidInput("expected on/off".into()))?.to_string(),
        "int" => {
            let n = value.as_i64().ok_or_else(|| AppError::InvalidInput("expected a number".into()))?;
            if def.min.is_some_and(|m| n < m) || def.max.is_some_and(|m| n > m) {
                return Err(AppError::InvalidInput(format!("must be between {} and {}", def.min.unwrap_or(0), def.max.unwrap_or(0))));
            }
            n.to_string()
        }
        "choice" => {
            let s = value.as_str().ok_or_else(|| AppError::InvalidInput("expected a name".into()))?;
            if !options_for(id).iter().any(|o| o == s) {
                return Err(AppError::InvalidInput(format!("{s} is not installed")));
            }
            s.to_string()
        }
        _ => {
            let s = value.as_str().ok_or_else(|| AppError::InvalidInput("expected text".into()))?;
            if s.is_empty() || s.len() > 100 || s.contains('\n') {
                return Err(AppError::InvalidInput("enter a font name and size".into()));
            }
            s.to_string()
        }
    };
    match d {
        Desk::Xfce => {
            let (c, p, t) = def.xfce.ok_or_else(|| AppError::Unsupported("not available on XFCE".into()))?;
            let v = if id == "focus-follows-mouse" { (text != "true").to_string() } else { text };
            xf_set(c, p, t, &v)
        }
        Desk::Gnome => {
            let (s, k) = def.gnome.ok_or_else(|| AppError::Unsupported("not available on GNOME".into()))?;
            let v = match (id, def.kind) {
                ("dark", _) => gstr(if text == "true" { "prefer-dark" } else { "default" }),
                ("focus-follows-mouse", _) => gstr(if text == "true" { "sloppy" } else { "click" }),
                ("repeat-rate", _) => format!("uint32 {}", 1000 / text.parse::<i64>().unwrap_or(30).max(1)),
                ("repeat-delay", _) => format!("uint32 {text}"),
                (_, "choice" | "text") => gstr(&text),
                _ => text,
            };
            gs_set(s, k, &v)
        }
        _ => Err(AppError::Unsupported("Deck can change desktop settings on XFCE and GNOME. Use your desktop’s own settings app.".into())),
    }
}

// ---------------------------------------------------------------------------------------------
// Wallpaper

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wallpapers {
    pub current: Option<String>,
    pub available: Vec<String>,
}

pub fn wallpapers() -> Wallpapers {
    let home = std::env::var("HOME").unwrap_or_default();
    let current = match desk() {
        Desk::Xfce => exec::run_ok("xfconf-query", &["-c", "xfce4-desktop", "-l"], exec::SHORT).ok().and_then(|l| l.lines().find(|p| p.ends_with("last-image")).and_then(|p| xf_get("xfce4-desktop", p))),
        Desk::Gnome => gs_get("org.gnome.desktop.background", "picture-uri").map(|u| u.trim_start_matches("file://").to_string()),
        _ => None,
    };
    let mut available = Vec::new();
    let mut stack: Vec<PathBuf> = vec!["/usr/share/backgrounds".into(), "/usr/share/wallpapers".into(), format!("{home}/Pictures").into()];
    while let Some(d) = stack.pop() {
        for p in list_dir(&d) {
            if p.is_dir() && p.components().count() < 8 {
                stack.push(p);
            } else if p.extension().is_some_and(|e| matches!(e.to_string_lossy().to_lowercase().as_str(), "jpg" | "jpeg" | "png" | "webp" | "svg")) {
                available.push(p.to_string_lossy().into_owned());
            }
            if available.len() > 300 {
                break;
            }
        }
    }
    available.sort();
    Wallpapers { current, available }
}

pub fn set_wallpaper(path: &str) -> AppResult<()> {
    let p = crate::filesystem::checked(path)?;
    if !p.is_file() {
        return Err(AppError::InvalidInput("image not found".into()));
    }
    let s = p.to_string_lossy();
    match desk() {
        Desk::Xfce => {
            let props = exec::run_ok("xfconf-query", &["-c", "xfce4-desktop", "-l"], exec::SHORT)?;
            for prop in props.lines().filter(|l| l.ends_with("last-image")) {
                xf_set("xfce4-desktop", prop, "string", &s)?;
            }
            Ok(())
        }
        Desk::Gnome => {
            let uri = gstr(&format!("file://{s}"));
            gs_set("org.gnome.desktop.background", "picture-uri", &uri)?;
            gs_set("org.gnome.desktop.background", "picture-uri-dark", &uri)
        }
        _ => Err(AppError::Unsupported("wallpapers can be changed from Deck on XFCE and GNOME".into())),
    }
}

/// Thumbnail of a wallpaper as a data URL (images up to 15 MiB).
pub fn wallpaper_preview(path: &str) -> AppResult<String> {
    match crate::filesystem::tools::preview(path)? {
        crate::filesystem::tools::Preview::Image { data_url } => Ok(data_url),
        _ => Err(AppError::InvalidInput("not an image".into())),
    }
}

// ---------------------------------------------------------------------------------------------
// Displays (X11 via xrandr)

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Mode {
    pub size: String,
    pub rates: Vec<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub name: String,
    pub connected: bool,
    pub active: bool,
    pub primary: bool,
    pub size: Option<String>,
    pub rate: Option<String>,
    pub position: Option<String>,
    pub rotation: String,
    pub modes: Vec<Mode>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Displays {
    pub supported: bool,
    pub reason: Option<String>,
    pub outputs: Vec<Output>,
    pub scale: Option<i64>,
}

pub fn displays() -> Displays {
    if std::env::var("XDG_SESSION_TYPE").is_ok_and(|s| s == "wayland") {
        return Displays { supported: false, reason: Some("This is a Wayland session: display layout is managed by the compositor. Use your desktop’s Display settings.".into()), outputs: vec![], scale: None };
    }
    let Ok(out) = exec::run_ok("xrandr", &["--query"], exec::SHORT) else {
        return Displays { supported: false, reason: Some("xrandr is not installed (sudo apt install x11-xserver-utils).".into()), outputs: vec![], scale: None };
    };
    let mut outputs: Vec<Output> = Vec::new();
    for l in out.lines() {
        if !l.starts_with(' ') && (l.contains(" connected") || l.contains(" disconnected")) {
            let f: Vec<&str> = l.split_whitespace().collect();
            let geo = f.iter().find(|w| w.contains('x') && w.contains('+'));
            let rotation = l.split(')').next().and_then(|b| b.split('(').next()).map(|pre| {
                let words: Vec<&str> = pre.split_whitespace().collect();
                words.iter().rev().find(|w| ["left", "right", "inverted"].contains(w)).map(|w| w.to_string()).unwrap_or_else(|| "normal".into())
            }).unwrap_or_else(|| "normal".into());
            outputs.push(Output {
                name: f[0].into(),
                connected: f.get(1) == Some(&"connected"),
                active: geo.is_some(),
                primary: f.contains(&"primary"),
                size: geo.map(|g| g.split('+').next().unwrap_or("").to_string()),
                position: geo.map(|g| g.splitn(2, '+').nth(1).unwrap_or("").replace('+', ",")),
                rate: None,
                rotation,
                modes: vec![],
            });
        } else if let Some(o) = outputs.last_mut() {
            let f: Vec<&str> = l.split_whitespace().collect();
            let Some(size) = f.first() else { continue };
            if !size.contains('x') {
                continue;
            }
            let rates: Vec<String> = f[1..].iter().map(|r| r.trim_end_matches(['*', '+']).to_string()).filter(|r| !r.is_empty()).collect();
            if let Some(cur) = f[1..].iter().find(|r| r.contains('*')) {
                o.rate = Some(cur.trim_end_matches(['*', '+']).to_string());
            }
            if !o.modes.iter().any(|m| m.size == *size) {
                o.modes.push(Mode { size: size.to_string(), rates });
            }
        }
    }
    let scale = match desk() {
        Desk::Xfce => xf_get("xsettings", "/Gdk/WindowScalingFactor").and_then(|v| v.parse().ok()).or(Some(1)),
        Desk::Gnome => gs_get("org.gnome.desktop.interface", "scaling-factor").and_then(|v| v.split_whitespace().last()?.parse().ok()).map(|v: i64| v.max(1)),
        _ => None,
    };
    Displays { supported: true, reason: None, outputs, scale }
}

fn checked_token(s: &str) -> AppResult<&str> {
    if !s.is_empty() && s.len() < 40 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.x".contains(c)) {
        Ok(s)
    } else {
        Err(AppError::InvalidInput(format!("invalid value {s}")))
    }
}

/// Apply mode, refresh rate, rotation, primary or on/off to one output.
pub fn set_display(output: &str, mode: Option<&str>, rate: Option<&str>, rotation: Option<&str>, primary: bool, off: bool) -> AppResult<()> {
    let output = checked_token(output)?;
    if !displays().outputs.iter().any(|o| o.name == output) {
        return Err(AppError::InvalidInput("unknown display".into()));
    }
    let mut args: Vec<&str> = vec!["--output", output];
    if off {
        args.push("--off");
    } else {
        match mode {
            Some(m) => args.extend(["--mode", checked_token(m)?]),
            None => args.push("--auto"),
        }
        if let Some(r) = rate {
            args.extend(["--rate", checked_token(r)?]);
        }
        if let Some(r) = rotation {
            if !matches!(r, "normal" | "left" | "right" | "inverted") {
                return Err(AppError::InvalidInput("invalid rotation".into()));
            }
            args.extend(["--rotate", r]);
        }
        if primary {
            args.push("--primary");
        }
    }
    exec::run_ok("xrandr", &args, exec::LONG)?;
    Ok(())
}

pub fn set_scale(scale: i64) -> AppResult<()> {
    if !(1..=3).contains(&scale) {
        return Err(AppError::InvalidInput("scale must be 1, 2 or 3".into()));
    }
    match desk() {
        Desk::Xfce => xf_set("xsettings", "/Gdk/WindowScalingFactor", "int", &scale.to_string()),
        Desk::Gnome => gs_set("org.gnome.desktop.interface", "scaling-factor", &format!("uint32 {scale}")),
        _ => Err(AppError::Unsupported("scaling can be changed from Deck on XFCE and GNOME".into())),
    }
}

// ---------------------------------------------------------------------------------------------
// Keyboard shortcuts (XFCE custom commands; GNOME shown read-only)

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shortcut {
    pub keys: String,
    pub command: String,
    pub editable: bool,
}

pub fn shortcuts() -> Vec<Shortcut> {
    match desk() {
        Desk::Xfce => exec::run_ok("xfconf-query", &["-c", "xfce4-keyboard-shortcuts", "-l", "-v"], exec::SHORT)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| l.strip_prefix("/commands/custom/"))
            .filter(|l| !l.starts_with("override"))
            .filter_map(|l| {
                let (k, c) = l.split_once(char::is_whitespace)?;
                Some(Shortcut { keys: k.into(), command: c.trim().into(), editable: true })
            })
            .collect(),
        Desk::Gnome => {
            let list = gs_get("org.gnome.settings-daemon.plugins.media-keys", "custom-keybindings").unwrap_or_default();
            list.trim_matches(['[', ']', '@', 'a', 's', ' '])
                .split(',')
                .map(|p| p.trim().trim_matches('\'').to_string())
                .filter(|p| !p.is_empty())
                .filter_map(|p| {
                    let schema = format!("org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:{p}");
                    Some(Shortcut { keys: gs_get(&schema, "binding")?, command: gs_get(&schema, "command")?, editable: false })
                })
                .collect()
        }
        _ => Vec::new(),
    }
}

fn checked_keys(k: &str) -> AppResult<&str> {
    // <Primary><Alt>t, <Super>e, F12
    if !k.is_empty() && k.len() < 60 && !k.starts_with('-') && k.chars().all(|c| c.is_ascii_alphanumeric() || "<>_".contains(c)) {
        Ok(k)
    } else {
        Err(AppError::InvalidInput("keys look like <Primary><Alt>t or <Super>e".into()))
    }
}

pub fn set_shortcut(keys: &str, command: Option<&str>) -> AppResult<()> {
    if desk() != Desk::Xfce {
        return Err(AppError::Unsupported("custom shortcuts can be edited from Deck on XFCE; use GNOME Settings → Keyboard".into()));
    }
    let keys = checked_keys(keys)?;
    let prop = format!("/commands/custom/{keys}");
    match command {
        Some(c) if !c.trim().is_empty() && !c.contains('\n') => xf_set("xfce4-keyboard-shortcuts", &prop, "string", c.trim()),
        Some(_) => Err(AppError::InvalidInput("enter a command".into())),
        None => exec::run_ok("xfconf-query", &["-c", "xfce4-keyboard-shortcuts", "-p", &prop, "-r"], exec::SHORT).map(|_| ()),
    }
}

/// Desktop-specific settings apps for things Deck does not edit itself.
pub fn launch_settings(which: &str) -> AppResult<()> {
    let prog = match (desk(), which) {
        (Desk::Xfce, "panel") => "xfce4-panel",
        (Desk::Xfce, "mouse") => "xfce4-mouse-settings",
        (Desk::Xfce, "display") => "xfce4-display-settings",
        (Desk::Xfce, "appearance") => "xfce4-appearance-settings",
        (Desk::Gnome, _) => "gnome-control-center",
        (Desk::Kde, _) => "systemsettings",
        _ => return Err(AppError::Unsupported("no settings app known for this desktop".into())),
    };
    let path = crate::environment::which(prog).ok_or_else(|| AppError::Unsupported(format!("{prog} is not installed")))?;
    let mut cmd = std::process::Command::new(path);
    if prog == "xfce4-panel" {
        cmd.arg("--preferences");
    }
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn()?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    desktop: &'static str,
    settings: Vec<Setting>,
}

#[tauri::command]
pub async fn pers_settings() -> AppResult<Overview> {
    blocking(|| Ok(Overview { desktop: match desk() { Desk::Xfce => "xfce", Desk::Gnome => "gnome", Desk::Kde => "kde", Desk::Other => "other" }, settings: settings() })).await
}

#[tauri::command]
pub async fn pers_set(app: AppHandle, id: String, value: Value) -> AppResult<()> {
    let target = format!("{id} = {value}");
    let r = blocking(move || set(&id, &value)).await;
    record_in(&app, "personalization", "change", &target, &r);
    r
}

#[tauri::command]
pub async fn pers_wallpapers() -> AppResult<Wallpapers> {
    blocking(|| Ok(wallpapers())).await
}

#[tauri::command]
pub async fn pers_wallpaper_preview(path: String) -> AppResult<String> {
    blocking(move || wallpaper_preview(&path)).await
}

#[tauri::command]
pub async fn pers_set_wallpaper(app: AppHandle, path: String) -> AppResult<()> {
    let target = path.clone();
    let r = blocking(move || set_wallpaper(&path)).await;
    record_in(&app, "personalization", "wallpaper", &target, &r);
    r
}

#[tauri::command]
pub async fn pers_displays() -> AppResult<Displays> {
    blocking(|| Ok(displays())).await
}

#[tauri::command]
pub async fn pers_set_display(app: AppHandle, output: String, mode: Option<String>, rate: Option<String>, rotation: Option<String>, primary: bool, off: bool) -> AppResult<()> {
    let target = format!("{output} {} {} {}", mode.clone().unwrap_or_default(), rate.clone().unwrap_or_default(), rotation.clone().unwrap_or_default());
    let r = blocking(move || set_display(&output, mode.as_deref(), rate.as_deref(), rotation.as_deref(), primary, off)).await;
    record_in(&app, "personalization", "display", &target, &r);
    r
}

#[tauri::command]
pub async fn pers_set_scale(app: AppHandle, scale: i64) -> AppResult<()> {
    let r = blocking(move || set_scale(scale)).await;
    record_in(&app, "personalization", "scale", &scale.to_string(), &r);
    r
}

#[tauri::command]
pub async fn pers_shortcuts() -> AppResult<Vec<Shortcut>> {
    blocking(|| Ok(shortcuts())).await
}

#[tauri::command]
pub async fn pers_set_shortcut(app: AppHandle, keys: String, command: Option<String>) -> AppResult<()> {
    let target = format!("{keys} -> {}", command.clone().unwrap_or_else(|| "(removed)".into()));
    let r = blocking(move || set_shortcut(&keys, command.as_deref())).await;
    record_in(&app, "personalization", "shortcut", &target, &r);
    r
}

#[tauri::command]
pub fn pers_launch(which: String) -> AppResult<()> {
    launch_settings(&which)
}
