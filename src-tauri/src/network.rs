//! Network: interfaces, routes, DNS, Wi-Fi and connections (NetworkManager), neighbours,
//! diagnostics (ping, traceroute, DNS, connectivity, speed test) and Bluetooth.
//! Saved Wi-Fi passwords are never read.

use std::fs;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::sysfs::{read_trim, read_u64};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Interface {
    pub name: String,
    pub kind: String,
    pub state: String,
    pub mac: Option<String>,
    pub mtu: u64,
    pub addresses: Vec<String>,
    pub speed_mbps: Option<u64>,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_errors: u64,
    pub tx_errors: u64,
    pub driver: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub interfaces: Vec<Interface>,
    pub gateway: Option<String>,
    pub gateway_device: Option<String>,
    pub dns: Vec<String>,
    pub hostname: Option<String>,
    pub wifi: Vec<WifiNetwork>,
    pub connections: Vec<Connection>,
    pub neighbours: Vec<Neighbour>,
    pub wifi_enabled: Option<bool>,
    pub network_manager: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiNetwork {
    pub active: bool,
    pub ssid: String,
    pub signal: u32,
    pub security: String,
    pub channel: String,
    pub rate: String,
    pub bssid: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub name: String,
    pub kind: String,
    pub device: Option<String>,
    pub active: bool,
    pub vpn: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Neighbour {
    pub ip: String,
    pub mac: Option<String>,
    pub device: String,
    pub state: String,
}

/// nmcli -t escapes ':' inside fields as '\:'.
fn split_terse(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut esc = false;
    for c in line.chars() {
        if esc {
            out.last_mut().unwrap().push(c);
            esc = false;
        } else if c == '\\' {
            esc = true;
        } else if c == ':' {
            out.push(String::new());
        } else {
            out.last_mut().unwrap().push(c);
        }
    }
    out
}

fn kind_of(name: &str) -> String {
    let base = format!("/sys/class/net/{name}");
    if name == "lo" {
        "Loopback"
    } else if std::path::Path::new(&format!("{base}/wireless")).exists() || std::path::Path::new(&format!("{base}/phy80211")).exists() {
        "Wi-Fi"
    } else if name.starts_with("wg") || name.starts_with("tun") || name.starts_with("tap") || name.starts_with("ppp") {
        "VPN / tunnel"
    } else if name.starts_with("docker") || name.starts_with("br-") || name.starts_with("veth") || name.starts_with("virbr") {
        "Virtual (containers)"
    } else if std::path::Path::new(&format!("{base}/device")).exists() {
        "Ethernet"
    } else {
        "Virtual"
    }
    .into()
}

pub fn overview() -> AppResult<Overview> {
    let addrs: Value = serde_json::from_str(&exec::run_ok("ip", &["-j", "addr"], exec::SHORT)?)?;
    let interfaces = addrs
        .as_array()
        .map(|a| {
            a.iter()
                .map(|i| {
                    let name = i["ifname"].as_str().unwrap_or("").to_string();
                    let st = |f: &str| read_u64(format!("/sys/class/net/{name}/statistics/{f}")).unwrap_or(0);
                    Interface {
                        kind: kind_of(&name),
                        state: i["operstate"].as_str().unwrap_or("UNKNOWN").to_string(),
                        mac: i["address"].as_str().map(String::from).filter(|m| m != "00:00:00:00:00:00"),
                        mtu: i["mtu"].as_u64().unwrap_or(0),
                        addresses: i["addr_info"].as_array().map(|x| x.iter().filter_map(|a| Some(format!("{}/{}", a["local"].as_str()?, a["prefixlen"].as_u64()?))).collect()).unwrap_or_default(),
                        speed_mbps: read_u64(format!("/sys/class/net/{name}/speed")).filter(|s| *s > 0 && *s < 1_000_000),
                        rx_bytes: st("rx_bytes"),
                        tx_bytes: st("tx_bytes"),
                        rx_errors: st("rx_errors"),
                        tx_errors: st("tx_errors"),
                        driver: fs::read_link(format!("/sys/class/net/{name}/device/driver")).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())),
                        name,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let routes: Value = serde_json::from_str(&exec::run_ok("ip", &["-j", "route"], exec::SHORT).unwrap_or_else(|_| "[]".into())).unwrap_or(Value::Null);
    let default = routes.as_array().and_then(|a| a.iter().find(|r| r["dst"] == "default"));
    let mut dns: Vec<String> = fs::read_to_string("/etc/resolv.conf").unwrap_or_default().lines().filter_map(|l| l.strip_prefix("nameserver ")).map(|s| s.trim().to_string()).collect();
    // systemd-resolved's stub hides the real servers; ask resolvectl for them.
    if dns.iter().all(|d| d.starts_with("127.0.0.5")) {
        if let Ok(o) = exec::run_ok("resolvectl", &["dns"], exec::SHORT) {
            dns = o.lines().filter_map(|l| l.split_once(':').map(|x| x.1.trim().to_string())).filter(|s| !s.is_empty()).flat_map(|s| s.split_whitespace().map(String::from).collect::<Vec<_>>()).collect();
        }
    }
    let nm = crate::environment::which("nmcli").is_some();
    let wifi = if nm {
        exec::run_ok("nmcli", &["-t", "-f", "ACTIVE,SSID,SIGNAL,SECURITY,CHAN,RATE,BSSID", "dev", "wifi", "list", "--rescan", "no"], exec::SHORT)
            .unwrap_or_default()
            .lines()
            .map(split_terse)
            .filter(|f| f.len() >= 7)
            .map(|f| WifiNetwork { active: f[0] == "yes", ssid: if f[1].is_empty() { "(hidden network)".into() } else { f[1].clone() }, signal: f[2].parse().unwrap_or(0), security: f[3].clone(), channel: f[4].clone(), rate: f[5].clone(), bssid: f[6].clone() })
            .collect()
    } else {
        Vec::new()
    };
    let connections = if nm {
        exec::run_ok("nmcli", &["-t", "-f", "NAME,TYPE,DEVICE,STATE", "con", "show"], exec::SHORT)
            .unwrap_or_default()
            .lines()
            .map(split_terse)
            .filter(|f| f.len() >= 4 && f[1] != "loopback" && f[1] != "bridge")
            .map(|f| Connection { vpn: f[1] == "vpn" || f[1] == "wireguard", name: f[0].clone(), kind: f[1].clone(), device: Some(f[2].clone()).filter(|d| !d.is_empty()), active: f[3] == "activated" })
            .collect()
    } else {
        Vec::new()
    };
    let neigh: Value = serde_json::from_str(&exec::run_ok("ip", &["-j", "neigh"], exec::SHORT).unwrap_or_else(|_| "[]".into())).unwrap_or(Value::Null);
    Ok(Overview {
        interfaces,
        gateway: default.and_then(|r| r["gateway"].as_str().map(String::from)),
        gateway_device: default.and_then(|r| r["dev"].as_str().map(String::from)),
        dns,
        hostname: read_trim("/proc/sys/kernel/hostname"),
        wifi,
        connections,
        neighbours: neigh
            .as_array()
            .map(|a| a.iter().filter(|n| n["state"].as_array().is_some_and(|s| !s.iter().any(|x| x == "FAILED" || x == "INCOMPLETE"))).map(|n| Neighbour { ip: n["dst"].as_str().unwrap_or("").into(), mac: n["lladdr"].as_str().map(String::from), device: n["dev"].as_str().unwrap_or("").into(), state: n["state"].as_array().and_then(|s| s.first()).and_then(|s| s.as_str()).unwrap_or("").into() }).collect())
            .unwrap_or_default(),
        wifi_enabled: if nm { exec::run_ok("nmcli", &["radio", "wifi"], exec::SHORT).ok().map(|s| s.trim() == "enabled") } else { None },
        network_manager: nm,
    })
}

fn checked_name(s: &str) -> AppResult<&str> {
    if !s.is_empty() && s.len() < 256 && !s.starts_with('-') && !s.contains(['\n', '\0']) {
        Ok(s)
    } else {
        Err(AppError::InvalidInput("invalid name".into()))
    }
}

pub fn connection(action: &str, name: &str) -> AppResult<String> {
    let name = checked_name(name)?;
    match action {
        "up" | "down" => exec::run_ok("nmcli", &["con", action, "id", name], exec::LONG),
        _ => Err(AppError::InvalidInput("unknown action".into())),
    }
}

pub fn wifi_radio(on: bool) -> AppResult<()> {
    exec::run_ok("nmcli", &["radio", "wifi", if on { "on" } else { "off" }], exec::SHORT)?;
    Ok(())
}

pub fn wifi_rescan() -> AppResult<()> {
    exec::run_ok("nmcli", &["dev", "wifi", "rescan"], exec::LONG)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Diagnostics

fn checked_host(h: &str) -> AppResult<&str> {
    let h = h.trim();
    if !h.is_empty() && h.len() <= 253 && !h.starts_with('-') && h.chars().all(|c| c.is_ascii_alphanumeric() || ".-:_".contains(c)) {
        Ok(h)
    } else {
        Err(AppError::InvalidInput("enter a host name or IP address".into()))
    }
}

pub fn ping(host: &str, count: u32) -> AppResult<String> {
    let host = checked_host(host)?;
    let c = count.clamp(1, 20).to_string();
    let o = exec::run("ping", &["-c", &c, "-W", "2", "-i", "0.5", host], exec::LONG)?;
    Ok(format!("{}{}", o.stdout, o.stderr))
}

pub fn traceroute(host: &str) -> AppResult<String> {
    let host = checked_host(host)?;
    let o = if crate::environment::which("traceroute").is_some() {
        exec::run("traceroute", &["-n", "-w", "2", "-q", "1", "-m", "24", host], exec::LONG)?
    } else {
        exec::run("tracepath", &["-n", "-m", "24", host], exec::LONG)?
    };
    Ok(format!("{}{}", o.stdout, o.stderr))
}

pub fn dns_lookup(name: &str, record: &str) -> AppResult<String> {
    let name = checked_host(name)?;
    if !matches!(record, "A" | "AAAA" | "MX" | "TXT" | "NS" | "CNAME" | "SOA" | "PTR") {
        return Err(AppError::InvalidInput("unknown record type".into()));
    }
    if crate::environment::which("dig").is_some() {
        let args: Vec<&str> = if record == "PTR" { vec!["+noall", "+answer", "-x", name] } else { vec!["+noall", "+answer", name, record] };
        let o = exec::run("dig", &args, exec::LONG)?;
        Ok(if o.stdout.trim().is_empty() { format!("No {record} records found.\n{}", o.stderr) } else { o.stdout })
    } else {
        let o = exec::run("getent", &["ahosts", name], exec::LONG)?;
        Ok(if o.ok() { o.stdout } else { "Not found (install dnsutils for other record types)".into() })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub ok: bool,
    pub detail: String,
}

pub fn connectivity() -> Vec<Check> {
    let mut out = Vec::new();
    let ov = overview().ok();
    let gw = ov.as_ref().and_then(|o| o.gateway.clone());
    out.push(Check { name: "Default route".into(), ok: gw.is_some(), detail: gw.clone().map(|g| format!("gateway {g}")).unwrap_or_else(|| "No default gateway: not connected to a network".into()) });
    if let Some(g) = gw {
        let o = exec::run("ping", &["-c", "2", "-W", "2", &g], exec::LONG).ok();
        out.push(Check { name: "Gateway reachable".into(), ok: o.as_ref().is_some_and(|o| o.ok()), detail: o.map(|o| o.stdout.lines().last().unwrap_or("").to_string()).unwrap_or_default() });
    }
    let o = exec::run("ping", &["-c", "2", "-W", "2", "1.1.1.1"], exec::LONG).ok();
    out.push(Check { name: "Internet (1.1.1.1)".into(), ok: o.as_ref().is_some_and(|o| o.ok()), detail: o.map(|o| o.stdout.lines().last().unwrap_or("").to_string()).unwrap_or_default() });
    let o = exec::run("getent", &["ahosts", "debian.org"], exec::LONG).ok();
    out.push(Check { name: "DNS resolution".into(), ok: o.as_ref().is_some_and(|o| o.ok()), detail: o.map(|o| o.stdout.lines().next().unwrap_or("Failed").to_string()).unwrap_or_default() });
    if crate::environment::which("nmcli").is_some() {
        let s = exec::run_ok("nmcli", &["networking", "connectivity", "check"], exec::LONG).unwrap_or_default();
        out.push(Check { name: "NetworkManager check".into(), ok: s.trim() == "full", detail: s.trim().to_string() });
    }
    out
}

/// Public IP through ipify. Only runs when the user asks; the request reveals your IP to ipify.
pub fn public_ip() -> AppResult<String> {
    Ok(exec::run_ok("curl", &["-fsS", "--max-time", "8", "https://api.ipify.org"], exec::LONG)?.trim().to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speed {
    pub download_bps: f64,
    pub upload_bps: f64,
    pub latency_ms: Option<f64>,
}

/// Download 25 MB from and upload 10 MB to Cloudflare's public speed test endpoints.
pub fn speed_test() -> AppResult<Speed> {
    let down = exec::run_ok("curl", &["-fsS", "--max-time", "60", "-o", "/dev/null", "-w", "%{speed_download} %{time_connect}", "https://speed.cloudflare.com/__down?bytes=25000000"], exec::LONG)?;
    let mut it = down.split_whitespace();
    let download_bps: f64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let latency_ms = it.next().and_then(|v| v.parse::<f64>().ok()).map(|s| s * 1000.0);
    let tmp = std::env::temp_dir().join(format!("deck-upload-{}", std::process::id()));
    fs::write(&tmp, vec![0u8; 10_000_000])?;
    let up = exec::run_ok("curl", &["-fsS", "--max-time", "60", "-o", "/dev/null", "-w", "%{speed_upload}", "--data-binary", &format!("@{}", tmp.display()), "https://speed.cloudflare.com/__up"], exec::LONG);
    let _ = fs::remove_file(&tmp);
    Ok(Speed { download_bps, upload_bps: up?.trim().parse().unwrap_or(0.0), latency_ms })
}

// ---------------------------------------------------------------------------------------------
// Bluetooth

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bluetooth {
    pub available: bool,
    pub controller: Option<String>,
    pub powered: bool,
    pub discoverable: bool,
    pub devices: Vec<BtDevice>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BtDevice {
    pub mac: String,
    pub name: String,
    pub paired: bool,
    pub connected: bool,
    pub trusted: bool,
    pub icon: Option<String>,
    pub battery: Option<u32>,
}

fn bt_info(mac: &str) -> BtDevice {
    let o = exec::run_ok("bluetoothctl", &["info", mac], exec::SHORT).unwrap_or_default();
    let get = |k: &str| o.lines().find_map(|l| l.trim().strip_prefix(k)).map(|v| v.trim().to_string());
    BtDevice {
        mac: mac.into(),
        name: get("Name:").or_else(|| get("Alias:")).unwrap_or_else(|| mac.into()),
        paired: get("Paired:").as_deref() == Some("yes"),
        connected: get("Connected:").as_deref() == Some("yes"),
        trusted: get("Trusted:").as_deref() == Some("yes"),
        icon: get("Icon:"),
        battery: get("Battery Percentage:").and_then(|v| v.split('(').nth(1).and_then(|x| x.trim_end_matches(')').parse().ok())),
    }
}

pub fn bluetooth() -> AppResult<Bluetooth> {
    if crate::environment::which("bluetoothctl").is_none() {
        return Ok(Bluetooth { available: false, controller: None, powered: false, discoverable: false, devices: Vec::new() });
    }
    let show = exec::run_ok("bluetoothctl", &["show"], exec::SHORT).unwrap_or_default();
    if show.contains("No default controller") || show.trim().is_empty() {
        return Ok(Bluetooth { available: false, controller: None, powered: false, discoverable: false, devices: Vec::new() });
    }
    let get = |k: &str| show.lines().find_map(|l| l.trim().strip_prefix(k)).map(|v| v.trim().to_string());
    let list = exec::run_ok("bluetoothctl", &["devices"], exec::SHORT).unwrap_or_default();
    let devices = list.lines().filter_map(|l| l.strip_prefix("Device ")).filter_map(|l| l.split_whitespace().next()).map(bt_info).collect();
    Ok(Bluetooth { available: true, controller: get("Name:").or(get("Alias:")), powered: get("Powered:").as_deref() == Some("yes"), discoverable: get("Discoverable:").as_deref() == Some("yes"), devices })
}

fn checked_mac(m: &str) -> AppResult<&str> {
    if m.len() == 17 && m.chars().enumerate().all(|(i, c)| if i % 3 == 2 { c == ':' } else { c.is_ascii_hexdigit() }) {
        Ok(m)
    } else {
        Err(AppError::InvalidInput("invalid Bluetooth address".into()))
    }
}

pub fn bluetooth_action(action: &str, mac: Option<&str>) -> AppResult<String> {
    match (action, mac) {
        ("power-on", _) => exec::run_ok("bluetoothctl", &["power", "on"], exec::LONG),
        ("power-off", _) => exec::run_ok("bluetoothctl", &["power", "off"], exec::LONG),
        ("scan", _) => exec::run_ok("bluetoothctl", &["--timeout", "8", "scan", "on"], exec::LONG),
        ("connect", Some(m)) => exec::run_ok("bluetoothctl", &["connect", checked_mac(m)?], exec::LONG),
        ("disconnect", Some(m)) => exec::run_ok("bluetoothctl", &["disconnect", checked_mac(m)?], exec::LONG),
        ("pair", Some(m)) => exec::run_ok("bluetoothctl", &["pair", checked_mac(m)?], exec::LONG),
        ("remove", Some(m)) => exec::run_ok("bluetoothctl", &["remove", checked_mac(m)?], exec::LONG),
        _ => Err(AppError::InvalidInput("unknown action".into())),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn terse_split() {
        assert_eq!(super::split_terse("yes:My\\:Net:75"), vec!["yes", "My:Net", "75"]);
        assert!(super::checked_host("example.com").is_ok());
        assert!(super::checked_host("-c 9 x").is_err());
        assert!(super::checked_mac("90:BF:D9:5D:19:33").is_ok());
        assert!(super::checked_mac("90:BF").is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn net_overview() -> AppResult<Overview> {
    blocking(overview).await
}

#[tauri::command]
pub async fn net_connection(app: AppHandle, action: String, name: String) -> AppResult<String> {
    let target = format!("{action} {name}");
    let r = blocking(move || connection(&action, &name)).await;
    record_in(&app, "network", "connection", &target, &r);
    r
}

#[tauri::command]
pub async fn net_wifi(app: AppHandle, on: Option<bool>, rescan: bool) -> AppResult<()> {
    let r = blocking(move || {
        if let Some(v) = on {
            wifi_radio(v)?;
        }
        if rescan {
            wifi_rescan()?;
        }
        Ok(())
    })
    .await;
    if let Some(v) = on {
        record_in(&app, "network", "wifi radio", if v { "on" } else { "off" }, &r);
    }
    r
}

#[tauri::command]
pub async fn net_ping(host: String, count: u32) -> AppResult<String> {
    blocking(move || ping(&host, count)).await
}

#[tauri::command]
pub async fn net_traceroute(host: String) -> AppResult<String> {
    blocking(move || traceroute(&host)).await
}

#[tauri::command]
pub async fn net_dns(name: String, record: String) -> AppResult<String> {
    blocking(move || dns_lookup(&name, &record)).await
}

#[tauri::command]
pub async fn net_connectivity() -> AppResult<Vec<Check>> {
    blocking(|| Ok(connectivity())).await
}

#[tauri::command]
pub async fn net_public_ip() -> AppResult<String> {
    blocking(public_ip).await
}

#[tauri::command]
pub async fn net_speed_test() -> AppResult<Speed> {
    blocking(speed_test).await
}

#[tauri::command]
pub async fn bt_status() -> AppResult<Bluetooth> {
    blocking(bluetooth).await
}

#[tauri::command]
pub async fn bt_action(app: AppHandle, action: String, mac: Option<String>) -> AppResult<String> {
    let target = format!("{action} {}", mac.clone().unwrap_or_default());
    let r = blocking(move || bluetooth_action(&action, mac.as_deref())).await;
    record_in(&app, "bluetooth", "action", &target, &r);
    r
}
