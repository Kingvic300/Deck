//! Background watcher for devices. Every 2 s it looks for a newly connected headset (Bluetooth
//! or USB output) and, with `audioAutoSwitch` on, moves sound to it. Every 16 s it checks Wi-Fi
//! and Bluetooth and, with `deviceAlerts` on, sends a notification when Wi-Fi connects or drops,
//! a Bluetooth device connects or disconnects, or a device's battery (Bluetooth, or the pocket
//! router you are connected through) falls to 20 % or below.
//! Devices already present when Deck starts never trigger anything. It also keeps night light
//! (screen.rs) in step with its schedule.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::automation::send_notification;
use crate::database::Db;
use crate::environment::which;
use crate::exec;

const LOW_BATTERY: u32 = 20;
/// A low-battery alert repeats only after the battery has charged above this.
const RECHARGED: u32 = 30;

fn setting(app: &AppHandle, key: &str, default: bool) -> bool {
    app.state::<Db>().setting(key).ok().flatten().and_then(|v| v.as_bool()).unwrap_or(default)
}

/// Name of the active Wi-Fi connection, if any.
fn wifi_connection() -> Option<String> {
    exec::run_ok("nmcli", &["-t", "-f", "TYPE,STATE,CONNECTION", "dev"], exec::SHORT).ok()?.lines().find_map(|l| {
        let f: Vec<&str> = l.splitn(3, ':').collect();
        (f.len() == 3 && f[0] == "wifi" && f[1] == "connected" && !f[2].is_empty()).then(|| f[2].replace("\\:", ":"))
    })
}

/// Connected Bluetooth devices: address to (name, battery).
fn bluetooth_connected() -> HashMap<String, (String, Option<u32>)> {
    exec::run_ok("bluetoothctl", &["devices", "Connected"], exec::SHORT)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.strip_prefix("Device ")?.split_whitespace().next().map(String::from))
        .map(|mac| {
            let d = crate::network::bt_info(&mac);
            (mac, (d.name, d.battery))
        })
        .collect()
}

pub fn spawn(app: AppHandle) {
    let _ = std::thread::Builder::new().name("deck-watch".into()).spawn(move || run(app));
}

fn run(app: AppHandle) {
    let notify = |title: &str, body: &str, source: &str| send_notification(&app, title, body, source);
    let mut headsets: Option<HashSet<String>> = None;
    let mut wifi: Option<Option<String>> = None;
    let mut bt: Option<HashMap<String, (String, Option<u32>)>> = None;
    let mut low_warned: HashSet<String> = HashSet::new();
    let mut router_warned = false;
    let has_pactl = which("pactl").is_some();
    let has_nmcli = which("nmcli").is_some();
    let has_bt = which("bluetoothctl").is_some();

    let mut tick: u64 = 0;
    loop {
        if has_pactl {
            let now = crate::sound::headset_outputs();
            if let Some(prev) = &headsets {
                if let Some((name, desc)) = now.iter().find(|(n, _)| !prev.contains(n)) {
                    if setting(&app, "audioAutoSwitch", true) && crate::sound::use_output(name).is_ok() && setting(&app, "deviceAlerts", true) {
                        notify("Sound switched", &format!("Now playing through {desc}."), "sound");
                    }
                }
            }
            headsets = Some(now.into_iter().map(|(n, _)| n).collect());
        }

        if tick % 8 == 0 {
            let alerts = setting(&app, "deviceAlerts", true);
            if has_nmcli {
                let now = wifi_connection();
                if let Some(prev) = &wifi {
                    if alerts && *prev != now {
                        match (&now, prev) {
                            (Some(n), _) => notify("Wi-Fi connected", &format!("Connected to {n}."), "network"),
                            (None, Some(p)) => notify("Wi-Fi disconnected", &format!("Lost the connection to {p}."), "network"),
                            _ => {}
                        }
                    }
                }
                wifi = Some(now);
            }
            if has_bt {
                let now = bluetooth_connected();
                if let Some(prev) = &bt {
                    if alerts {
                        for (name, _) in now.iter().filter(|(m, _)| !prev.contains_key(*m)).map(|(_, v)| v) {
                            notify("Bluetooth device connected", &format!("{name} is connected."), "bluetooth");
                        }
                        for (name, _) in prev.iter().filter(|(m, _)| !now.contains_key(*m)).map(|(_, v)| v) {
                            notify("Bluetooth device disconnected", &format!("{name} disconnected."), "bluetooth");
                        }
                    }
                }
                for (mac, (name, battery)) in &now {
                    match battery {
                        Some(b) if *b <= LOW_BATTERY && !low_warned.contains(mac) => {
                            low_warned.insert(mac.clone());
                            if alerts {
                                notify("Battery low", &format!("{name} is at {b}%."), "bluetooth");
                            }
                        }
                        Some(b) if *b > RECHARGED => {
                            low_warned.remove(mac);
                        }
                        _ => {}
                    }
                }
                bt = Some(now);
            }
        }
        // Pocket router battery, every 2 minutes while on Wi-Fi.
        if tick % 60 == 30 && wifi.as_ref().is_some_and(|w| w.is_some()) {
            if let Some(b) = crate::network::router_battery() {
                let charging = b.charging == Some(true);
                if b.percent <= LOW_BATTERY && !charging && !router_warned {
                    router_warned = true;
                    if setting(&app, "deviceAlerts", true) {
                        notify("Hotspot battery low", &format!("Your pocket router is at {}%.", b.percent), "network");
                    }
                } else if b.percent > RECHARGED || charging {
                    router_warned = false;
                }
            }
        }

        // Night light: follow the schedule every 30 s; re-apply every 5 min, because xrandr's
        // gamma resets when a display is plugged in or changed.
        if tick % 15 == 0 {
            let _ = crate::screen::sync(&app, tick % 150 == 0);
        }

        tick = tick.wrapping_add(1);
        std::thread::sleep(Duration::from_secs(2));
    }
}
