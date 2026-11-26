//! Hardware inventory from sysfs/procfs and standard tools (lscpu, lspci, lsusb, xrandr).
//! Memory module details need dmidecode as root, so they are read on request through Polkit.

use std::fs;

use serde::Serialize;
use serde_json::Value;

use crate::error::AppResult;
use crate::exec;
use crate::sysfs::{list_dir, read_trim, read_u64};

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    pub cpu: Vec<(String, String)>,
    pub system: Vec<(String, String)>,
    pub memory_total: u64,
    pub pci: Vec<Device>,
    pub usb: Vec<Device>,
    pub displays: Vec<Display>,
    pub network: Vec<NetAdapter>,
    pub input: Vec<String>,
    pub sound: Vec<String>,
    pub bluetooth: Vec<String>,
    pub firmware: Vec<(String, String)>,
    pub missing: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub slot: String,
    pub class: String,
    pub vendor: String,
    pub name: String,
    pub driver: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Display {
    pub output: String,
    pub connected: bool,
    pub primary: bool,
    pub resolution: Option<String>,
    pub refresh: Option<String>,
    pub size_mm: Option<String>,
    pub modes: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetAdapter {
    pub name: String,
    pub mac: Option<String>,
    pub driver: Option<String>,
    pub kind: String,
    pub state: Option<String>,
    pub speed_mbps: Option<u64>,
}

fn dmi(f: &str) -> Option<String> {
    read_trim(format!("/sys/class/dmi/id/{f}")).filter(|v| !v.eq_ignore_ascii_case("to be filled by o.e.m.") && v != "Default string")
}

fn cpu() -> Vec<(String, String)> {
    let Ok(out) = exec::run_ok("lscpu", &["-J"], exec::SHORT) else { return Vec::new() };
    let Ok(v) = serde_json::from_str::<Value>(&out) else { return Vec::new() };
    let keep = ["Architecture:", "Model name:", "Vendor ID:", "CPU(s):", "Thread(s) per core:", "Core(s) per socket:", "Socket(s):", "CPU max MHz:", "CPU min MHz:", "L1d:", "L1i:", "L2:", "L3:", "Virtualization:", "Address sizes:", "Flags:"];
    let mut out = Vec::new();
    fn walk(v: &Value, keep: &[&str], out: &mut Vec<(String, String)>) {
        if let Some(a) = v.as_array() {
            for x in a {
                if let (Some(f), Some(d)) = (x["field"].as_str(), x["data"].as_str()) {
                    if keep.contains(&f) {
                        let d = if f == "Flags:" { format!("{} flags", d.split_whitespace().count()) } else { d.to_string() };
                        out.push((f.trim_end_matches(':').to_string(), d));
                    }
                }
                walk(&x["children"], keep, out);
            }
        }
    }
    walk(&v["lscpu"], &keep, &mut out);
    out
}

fn pci() -> Vec<Device> {
    let Ok(out) = exec::run_ok("lspci", &["-mm", "-k"], exec::SHORT) else { return Vec::new() };
    let mut devs: Vec<Device> = Vec::new();
    for l in out.lines() {
        if let Some(rest) = l.strip_prefix('\t') {
            if let (Some(d), Some(drv)) = (devs.last_mut(), rest.strip_prefix("Kernel driver in use: ")) {
                d.driver = Some(drv.to_string());
            }
            continue;
        }
        let q: Vec<&str> = l.split('"').collect();
        if q.len() >= 6 {
            devs.push(Device { slot: q[0].trim().to_string(), class: q[1].into(), vendor: q[3].into(), name: q[5].into(), driver: None });
        }
    }
    devs
}

fn usb() -> Vec<Device> {
    // Read sysfs directly: works without usbutils and gives product names from the device.
    list_dir("/sys/bus/usb/devices")
        .into_iter()
        .filter(|p| p.join("idVendor").exists())
        .filter_map(|p| {
            let product = read_trim(p.join("product"));
            let vendor = read_trim(p.join("manufacturer")).unwrap_or_else(|| read_trim(p.join("idVendor")).unwrap_or_default());
            let class = read_trim(p.join("bDeviceClass")).unwrap_or_default();
            // Skip root hubs, which are part of the controller.
            if class == "09" && product.as_deref().is_some_and(|x| x.contains("Host Controller")) {
                return None;
            }
            Some(Device {
                slot: format!("{}:{}", read_trim(p.join("idVendor")).unwrap_or_default(), read_trim(p.join("idProduct")).unwrap_or_default()),
                class: match class.as_str() {
                    "09" => "Hub".into(),
                    "e0" => "Wireless".into(),
                    "ef" | "00" => "Composite".into(),
                    "08" => "Storage".into(),
                    "03" => "Human interface".into(),
                    c => c.into(),
                },
                vendor,
                name: product.unwrap_or_else(|| "USB device".into()),
                driver: read_u64(p.join("speed")).map(|s| format!("{s} Mbit/s")),
            })
        })
        .collect()
}

fn displays() -> Vec<Display> {
    // X11 via xrandr; under Wayland xrandr only sees XWayland, so fall back to DRM connectors.
    if let Ok(out) = exec::run_ok("xrandr", &["--query"], exec::SHORT) {
        let mut v: Vec<Display> = Vec::new();
        for l in out.lines() {
            if !l.starts_with(' ') && (l.contains(" connected") || l.contains(" disconnected")) {
                let f: Vec<&str> = l.split_whitespace().collect();
                let res = f.iter().find(|w| w.contains('x') && w.contains('+')).map(|w| w.split('+').next().unwrap_or("").to_string());
                let size = l.rsplit_once(") ").map(|x| x.1.replace(" x ", " × ")).filter(|s| s.contains("mm"));
                v.push(Display { output: f[0].into(), connected: f.get(1) == Some(&"connected"), primary: f.contains(&"primary"), resolution: res, refresh: None, size_mm: size, modes: Vec::new() });
            } else if let Some(d) = v.last_mut() {
                let f: Vec<&str> = l.split_whitespace().collect();
                if let Some(mode) = f.first() {
                    if d.modes.len() < 12 {
                        d.modes.push(mode.to_string());
                    }
                    if let Some(r) = f.iter().find(|w| w.contains('*')) {
                        d.refresh = Some(format!("{} Hz", r.trim_end_matches(['*', '+'])));
                    }
                }
            }
        }
        if !v.is_empty() {
            return v;
        }
    }
    list_dir("/sys/class/drm")
        .into_iter()
        .filter(|p| p.join("status").exists())
        .map(|p| {
            let modes: Vec<String> = fs::read_to_string(p.join("modes")).unwrap_or_default().lines().take(12).map(String::from).collect();
            Display { output: p.file_name().unwrap().to_string_lossy().replace("card0-", "").replace("card1-", ""), connected: read_trim(p.join("status")).as_deref() == Some("connected"), primary: false, resolution: modes.first().cloned(), refresh: None, size_mm: None, modes }
        })
        .collect()
}

fn network() -> Vec<NetAdapter> {
    list_dir("/sys/class/net")
        .into_iter()
        .filter(|p| p.join("device").exists())
        .map(|p| NetAdapter {
            name: p.file_name().unwrap().to_string_lossy().into_owned(),
            mac: read_trim(p.join("address")),
            driver: fs::read_link(p.join("device/driver")).ok().and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned())),
            kind: if p.join("wireless").exists() || p.join("phy80211").exists() { "Wi-Fi".into() } else { "Ethernet".into() },
            state: read_trim(p.join("operstate")),
            speed_mbps: read_u64(p.join("speed")).filter(|s| *s < 1_000_000),
        })
        .collect()
}

pub fn collect() -> Hardware {
    let mut missing = Vec::new();
    for t in ["lscpu", "lspci", "xrandr"] {
        if crate::environment::which(t).is_none() {
            missing.push(t.to_string());
        }
    }
    let secure_boot = list_dir("/sys/firmware/efi/efivars").into_iter().find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("SecureBoot-"))).and_then(|p| fs::read(p).ok()).and_then(|b| b.get(4).copied());
    let efi = std::path::Path::new("/sys/firmware/efi").exists();
    Hardware {
        cpu: cpu(),
        system: [("Manufacturer", "sys_vendor"), ("Product", "product_name"), ("Version", "product_version"), ("Family", "product_family"), ("Board vendor", "board_vendor"), ("Board", "board_name"), ("Board version", "board_version"), ("Chassis type", "chassis_type")]
            .iter()
            .filter_map(|(k, f)| dmi(f).map(|v| (k.to_string(), if *f == "chassis_type" { chassis(&v) } else { v })))
            .collect(),
        memory_total: crate::monitoring::procfs::meminfo().map(|m| m.total).unwrap_or(0),
        pci: pci(),
        usb: usb(),
        displays: displays(),
        network: network(),
        input: fs::read_to_string("/proc/bus/input/devices").unwrap_or_default().lines().filter_map(|l| l.strip_prefix("N: Name=")).map(|n| n.trim_matches('"').to_string()).collect(),
        sound: fs::read_to_string("/proc/asound/cards").unwrap_or_default().lines().filter(|l| l.contains("]:")).map(|l| l.split("]:").nth(1).unwrap_or("").trim().to_string()).collect(),
        bluetooth: list_dir("/sys/class/bluetooth").into_iter().filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).filter(|n| !n.contains(':')).collect(),
        firmware: [
            Some(("Firmware type".to_string(), if efi { "UEFI".to_string() } else { "BIOS (legacy)".to_string() })),
            dmi("bios_vendor").map(|v| ("Firmware vendor".into(), v)),
            dmi("bios_version").map(|v| ("Firmware version".into(), v)),
            dmi("bios_date").map(|v| ("Firmware date".into(), v)),
            efi.then(|| ("Secure Boot".into(), match secure_boot { Some(1) => "Enabled".into(), Some(0) => "Disabled".into(), _ => "Unknown".into() })),
        ]
        .into_iter()
        .flatten()
        .collect(),
        missing,
    }
}

fn chassis(code: &str) -> String {
    match code {
        "3" => "Desktop",
        "8" | "9" | "10" | "14" => "Laptop",
        "13" => "All-in-one",
        "17" | "23" => "Server",
        "30" | "31" | "32" => "Tablet / convertible",
        "35" | "36" => "Mini PC",
        _ => return format!("Type {code}"),
    }
    .into()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryModule {
    pub locator: String,
    pub size: String,
    pub kind: String,
    pub speed: String,
    pub manufacturer: String,
    pub part_number: String,
}

pub fn memory_modules() -> AppResult<Vec<MemoryModule>> {
    let out = exec::privileged("dmidecode", &["-t", "17"], exec::LONG)?;
    Ok(out
        .split("\n\n")
        .filter(|b| b.contains("Memory Device"))
        .filter_map(|b| {
            let get = |k: &str| b.lines().find_map(|l| l.trim().strip_prefix(k)).map(|v| v.trim().to_string()).unwrap_or_default();
            let size = get("Size:");
            (!size.is_empty() && size != "No Module Installed").then(|| MemoryModule { locator: get("Locator:"), size, kind: get("Type:"), speed: Some(get("Configured Memory Speed:")).filter(|s| !s.is_empty() && s != "Unknown").unwrap_or_else(|| get("Speed:")), manufacturer: get("Manufacturer:"), part_number: get("Part Number:") })
        })
        .collect())
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::blocking;

#[tauri::command]
pub async fn hw_collect() -> AppResult<Hardware> {
    blocking(|| Ok(collect())).await
}

#[tauri::command]
pub async fn hw_memory_modules() -> AppResult<Vec<MemoryModule>> {
    blocking(memory_modules).await
}
