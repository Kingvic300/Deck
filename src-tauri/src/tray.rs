//! Tray icon. Its menu toggles Wi-Fi, Bluetooth and sound mute directly and opens Deck or the
//! quick settings panel (a small window with Wi-Fi, Bluetooth, volume, output device,
//! brightness, night light and power profile). On Linux a tray icon can only show a menu when
//! clicked, so the panel opens from the menu.

use std::time::Duration;

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::exec;

fn wifi_on() -> bool {
    exec::run_ok("nmcli", &["radio", "wifi"], exec::SHORT).is_ok_and(|s| s.trim() == "enabled")
}

fn bluetooth_on() -> bool {
    exec::run_ok("bluetoothctl", &["show"], exec::SHORT).is_ok_and(|s| s.lines().any(|l| l.trim() == "Powered: yes"))
}

fn muted() -> bool {
    exec::run_ok("pactl", &["get-sink-mute", "@DEFAULT_SINK@"], exec::SHORT).is_ok_and(|s| s.contains("yes"))
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Show the quick settings panel near the top-right corner, creating it the first time.
pub fn show_quick(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("quick") {
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    let (w, h) = (380.0, 620.0);
    let mut b = WebviewWindowBuilder::new(app, "quick", WebviewUrl::App("index.html?quick=1".into()))
        .title("Deck quick settings")
        .inner_size(w, h)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .theme(Some(tauri::Theme::Dark))
        .background_color(tauri::window::Color(11, 11, 12, 255));
    if let Some(m) = app.primary_monitor()? {
        let scale = m.scale_factor();
        let size = m.size().to_logical::<f64>(scale);
        let pos = m.position().to_logical::<f64>(scale);
        b = b.position(pos.x + size.width - w - 12.0, pos.y + 40.0);
    }
    let win = b.build()?;
    win.set_focus()?;
    Ok(())
}

/// Whether the system tray library can be loaded. Tauri's tray panics instead of returning an
/// error when neither appindicator library is installed, so Deck checks first and runs without
/// a tray icon in that case.
fn tray_library_present() -> bool {
    ["libayatana-appindicator3.so.1", "libappindicator3.so.1", "libayatana-appindicator3.so", "libappindicator3.so"].iter().any(|name| {
        let c = std::ffi::CString::new(*name).expect("no NUL in library name");
        // SAFETY: dlopen with a valid C string; the handle is closed straight away.
        unsafe {
            let h = libc::dlopen(c.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL);
            if h.is_null() {
                false
            } else {
                libc::dlclose(h);
                true
            }
        }
    })
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    if !tray_library_present() {
        log::warn!("no appindicator library; running without a tray icon");
        return Ok(());
    }
    let open = MenuItem::with_id(app, "open", "Open Deck", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "Quick settings…", true, None::<&str>)?;
    let wifi = CheckMenuItem::with_id(app, "wifi", "Wi-Fi", true, wifi_on(), None::<&str>)?;
    let bt = CheckMenuItem::with_id(app, "bluetooth", "Bluetooth", true, bluetooth_on(), None::<&str>)?;
    let mute = CheckMenuItem::with_id(app, "mute", "Mute sound", true, muted(), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Deck", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quick, &PredefinedMenuItem::separator(app)?, &wifi, &bt, &mute, &PredefinedMenuItem::separator(app)?, &quit])?;

    let (w2, b2, m2) = (wifi.clone(), bt.clone(), mute.clone());
    let mut builder = TrayIconBuilder::with_id("deck").menu(&menu).show_menu_on_left_click(true).tooltip("Deck");
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(move |app, ev| match ev.id().as_ref() {
            "open" => show_main(app),
            "quick" => {
                let _ = show_quick(app);
            }
            // A check item has already flipped when this runs; act on its new state, then
            // read the real state back in case the change failed.
            "wifi" => {
                let on = w2.is_checked().unwrap_or(false);
                let _ = crate::network::wifi_radio(on);
                let _ = w2.set_checked(wifi_on());
            }
            "bluetooth" => {
                let on = b2.is_checked().unwrap_or(false);
                let _ = crate::network::bluetooth_action(if on { "power-on" } else { "power-off" }, None);
                let _ = b2.set_checked(bluetooth_on());
            }
            "mute" => {
                let on = m2.is_checked().unwrap_or(false);
                let _ = exec::run("pactl", &["set-sink-mute", "@DEFAULT_SINK@", if on { "1" } else { "0" }], exec::SHORT);
                let _ = m2.set_checked(muted());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;

    // Keep the check marks true when things change elsewhere.
    let _ = std::thread::Builder::new().name("deck-tray".into()).spawn(move || loop {
        std::thread::sleep(Duration::from_secs(10));
        let (a, b, c) = (wifi_on(), bluetooth_on(), muted());
        let _ = wifi.set_checked(a);
        let _ = bt.set_checked(b);
        let _ = mute.set_checked(c);
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Commands

#[tauri::command]
pub fn quick_open(app: AppHandle) -> crate::error::AppResult<()> {
    show_quick(&app).map_err(|e| crate::error::AppError::Other(e.to_string()))
}

#[tauri::command]
pub fn quick_open_deck(app: AppHandle, module: Option<String>) {
    show_main(&app);
    if let (Some(m), Some(w)) = (module, app.get_webview_window("main")) {
        // Module id with optional parameters (network?tab=bluetooth); no quotes or backslashes reach eval.
        if m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '?' | '=' | '&')) {
            let _ = w.eval(format!("window.location.hash = '#/{m}'"));
        }
    }
    if let Some(q) = app.get_webview_window("quick") {
        let _ = q.hide();
    }
}
