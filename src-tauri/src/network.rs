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

fn checked_ssid(s: &str) -> AppResult<&str> {
    if !s.is_empty() && s.len() <= 32 && !s.contains(['\n', '\r', '\0']) {
        Ok(s)
    } else {
        Err(AppError::InvalidInput("a network name is 1 to 32 bytes".into()))
    }
}

/// Key management for a network's SECURITY column as nmcli prints it ("WPA2", "WPA1 WPA2",
/// "WPA3", "WPA2 802.1X", "" for open). `None` means an open network.
fn key_mgmt(security: &str) -> AppResult<Option<&'static str>> {
    let s = security.trim();
    if s.is_empty() || s == "--" {
        Ok(None)
    } else if s.contains("802.1X") {
        Err(AppError::Unsupported("this is an enterprise (802.1X) network: join it from your desktop's network settings".into()))
    } else if s.contains("WEP") {
        Err(AppError::Unsupported("WEP networks are not supported: join it from your desktop's network settings".into()))
    } else if s.contains("WPA3") && !s.contains("WPA2") && !s.contains("WPA1") {
        Ok(Some("sae"))
    } else {
        Ok(Some("wpa-psk"))
    }
}

fn checked_password(pw: &str, mgmt: &str) -> AppResult<()> {
    if pw.is_empty() {
        return Err(AppError::InvalidInput("enter the network's password".into()));
    }
    if pw.contains(['\n', '\r', '\0']) {
        return Err(AppError::InvalidInput("the password cannot contain line breaks".into()));
    }
    if mgmt == "wpa-psk" && !(8..=63).contains(&pw.len()) && !(pw.len() == 64 && pw.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err(AppError::InvalidInput("Wi-Fi passwords are 8 to 63 characters".into()));
    }
    Ok(())
}

/// UUID of a saved Wi-Fi profile for this SSID (profile names do not have to match the SSID).
fn saved_wifi(ssid: &str) -> Option<String> {
    let list = exec::run_ok("nmcli", &["-t", "-f", "UUID,TYPE", "con", "show"], exec::SHORT).ok()?;
    list.lines().map(split_terse).filter(|f| f.len() >= 2 && f[1] == "802-11-wireless").map(|f| f[0].clone()).find(|uuid| {
        profile_field(uuid, "802-11-wireless.ssid", false).is_some_and(|s| s == ssid)
    })
}

/// One property of a saved profile, unescaped. `secret` asks NetworkManager for secrets too.
fn profile_field(uuid: &str, field: &str, secret: bool) -> Option<String> {
    let mut args = vec!["--escape", "no", "-g", field, "con", "show", "uuid", uuid];
    if secret {
        args.insert(0, "-s");
    }
    exec::run_ok("nmcli", &args, exec::SHORT).ok().map(|s| s.trim_end_matches('\n').to_string())
}

fn checked_uuid(u: &str) -> AppResult<&str> {
    if u.len() == 36 && u.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        Ok(u)
    } else {
        Err(AppError::InvalidInput("invalid connection id".into()))
    }
}

const HOTSPOT_NAME: &str = "Deck Hotspot";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWifi {
    pub uuid: String,
    pub name: String,
    pub ssid: String,
    pub autoconnect: bool,
    pub priority: i32,
    pub active: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hotspot {
    pub ssid: String,
    pub active: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiSaved {
    pub networks: Vec<SavedWifi>,
    pub hotspot: Option<Hotspot>,
    /// The Wi-Fi adapter a hotspot would use.
    pub device: Option<String>,
}

fn wifi_device() -> Option<String> {
    exec::run_ok("nmcli", &["-t", "-f", "DEVICE,TYPE", "dev"], exec::SHORT).ok()?.lines().map(split_terse).find(|f| f.len() >= 2 && f[1] == "wifi").map(|f| f[0].clone())
}

/// Saved Wi-Fi profiles (highest auto-connect priority first) and Deck's hotspot profile.
pub fn wifi_saved() -> AppResult<WifiSaved> {
    let list = exec::run_ok("nmcli", &["-t", "-f", "NAME,UUID,TYPE,AUTOCONNECT,AUTOCONNECT-PRIORITY,ACTIVE", "con", "show"], exec::SHORT)?;
    let mut networks = Vec::new();
    let mut hotspot = None;
    for f in list.lines().map(split_terse).filter(|f| f.len() >= 6 && f[2] == "802-11-wireless") {
        let ssid = profile_field(&f[1], "802-11-wireless.ssid", false).unwrap_or_default();
        if profile_field(&f[1], "802-11-wireless.mode", false).as_deref() == Some("ap") {
            if f[0] == HOTSPOT_NAME {
                hotspot = Some(Hotspot { ssid, active: f[5] == "yes" });
            }
            continue;
        }
        networks.push(SavedWifi { uuid: f[1].clone(), name: f[0].clone(), ssid, autoconnect: f[3] == "yes", priority: f[4].parse().unwrap_or(0), active: f[5] == "yes" });
    }
    networks.sort_by(|a, b| b.priority.cmp(&a.priority).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(WifiSaved { networks, hotspot, device: wifi_device() })
}

/// Auto-connect on or off, and its priority (higher wins when several saved networks are in range).
pub fn wifi_profile(uuid: &str, autoconnect: bool, priority: i32) -> AppResult<()> {
    let p = priority.clamp(-999, 999).to_string();
    exec::run_ok("nmcli", &["con", "modify", "uuid", checked_uuid(uuid)?, "connection.autoconnect", if autoconnect { "yes" } else { "no" }, "connection.autoconnect-priority", &p], exec::SHORT)?;
    Ok(())
}

pub fn wifi_forget(uuid: &str) -> AppResult<()> {
    exec::run_ok("nmcli", &["con", "delete", "uuid", checked_uuid(uuid)?], exec::SHORT)?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WifiShare {
    pub ssid: String,
    pub password: Option<String>,
    /// QR code phones scan to join (the standard WIFI: format).
    pub svg: String,
}

/// Escape for the WIFI: QR format: backslash before \ ; , : and ".
fn qr_escape(s: &str) -> String {
    s.chars().fold(String::new(), |mut o, c| {
        if "\\;,:\"".contains(c) {
            o.push('\\');
        }
        o.push(c);
        o
    })
}

/// The saved password and a join QR code for one network. This is the only place Deck reads a
/// Wi-Fi password, and only when the user presses Share.
pub fn wifi_share(uuid: &str) -> AppResult<WifiShare> {
    let uuid = checked_uuid(uuid)?;
    let ssid = profile_field(uuid, "802-11-wireless.ssid", false).ok_or_else(|| AppError::Other("network not found".into()))?;
    let mgmt = profile_field(uuid, "802-11-wireless-security.key-mgmt", false).unwrap_or_default();
    let hidden = profile_field(uuid, "802-11-wireless.hidden", false).as_deref() == Some("yes");
    let password = if mgmt.is_empty() {
        None
    } else {
        let pw = profile_field(uuid, "802-11-wireless-security.psk", true).unwrap_or_default();
        if pw.is_empty() {
            return Err(AppError::Unsupported("the password is kept in your desktop's keyring, which Deck cannot read. Share it from your desktop's Wi-Fi settings".into()));
        }
        Some(pw)
    };
    let text = match &password {
        Some(pw) => format!("WIFI:T:WPA;S:{};P:{};{};", qr_escape(&ssid), qr_escape(pw), if hidden { "H:true;" } else { "" }),
        None => format!("WIFI:T:nopass;S:{};{};", qr_escape(&ssid), if hidden { "H:true;" } else { "" }),
    };
    Ok(WifiShare { svg: crate::utilities::qr_svg(&text)?, ssid, password })
}

/// Share this computer's connection over Wi-Fi. Deck keeps one hotspot profile, created on
/// first use; the password goes to NetworkManager on stdin. Most adapters cannot join a network
/// and host one at once, so starting the hotspot drops the current Wi-Fi connection.
pub fn hotspot(on: bool, ssid: Option<&str>, password: Option<&str>) -> AppResult<()> {
    let existing = exec::run_ok("nmcli", &["-t", "-f", "NAME,UUID", "con", "show"], exec::SHORT)?.lines().map(split_terse).find(|f| f.len() >= 2 && f[0] == HOTSPOT_NAME).map(|f| f[1].clone());
    if !on {
        if let Some(u) = existing {
            exec::run_ok("nmcli", &["con", "down", "uuid", &u], exec::LONG)?;
        }
        return Ok(());
    }
    let ssid = checked_ssid(ssid.unwrap_or(""))?;
    let password = password.unwrap_or("");
    checked_password(password, "wpa-psk")?;
    let dev = wifi_device().ok_or_else(|| AppError::Unsupported("no Wi-Fi adapter found".into()))?;
    let uuid = match existing {
        Some(u) => {
            exec::run_ok("nmcli", &["con", "modify", "uuid", &u, "802-11-wireless.ssid", ssid, "connection.interface-name", &dev], exec::SHORT)?;
            u
        }
        None => {
            let added = exec::run_ok(
                "nmcli",
                &["con", "add", "type", "wifi", "ifname", &dev, "con-name", HOTSPOT_NAME, "autoconnect", "no", "ssid", ssid, "802-11-wireless.mode", "ap", "802-11-wireless.band", "bg", "ipv4.method", "shared", "ipv6.method", "ignore", "wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.proto", "rsn", "wifi-sec.pairwise", "ccmp", "wifi-sec.group", "ccmp"],
                exec::SHORT,
            )?;
            added.rsplit_once('(').and_then(|(_, r)| r.split_once(')')).map(|(u, _)| u.to_string()).ok_or_else(|| AppError::Other("nmcli did not report the new connection".into()))?
        }
    };
    activate(&uuid, Some(password)).map(|_| ())
}

/// Activate a profile. A password goes to nmcli on stdin (`passwd-file /dev/stdin`) so it never
/// appears on a command line other users can read.
fn activate(uuid: &str, password: Option<&str>) -> AppResult<String> {
    let mut args = vec!["--wait", "45", "con", "up", "uuid", uuid];
    let secret = password.map(|pw| format!("802-11-wireless-security.psk:{pw}\n"));
    if secret.is_some() {
        args.extend(["passwd-file", "/dev/stdin"]);
    }
    let o = exec::run_full("nmcli", &args, &[], None, secret.as_deref().map(str::as_bytes), exec::LONG)?;
    if o.ok() {
        return Ok(o.stdout);
    }
    let err = o.stderr.trim();
    Err(AppError::Other(if err.contains("Secrets were required") || err.contains("802-11-wireless-security.psk") || err.contains("No secrets") {
        "Wrong password, or the network refused the connection.".into()
    } else if err.contains("No network with SSID") || err.contains("Timeout expired") {
        "Could not reach the network. Move closer or scan again.".into()
    } else {
        err.lines().last().unwrap_or("nmcli failed").trim_start_matches("Error: ").to_string()
    }))
}

/// Join a Wi-Fi network. A saved profile for the SSID is reused (with a new password if one is
/// given). Otherwise Deck adds a profile; if the first connection fails the profile is removed,
/// so a mistyped password leaves nothing behind.
pub fn wifi_connect(ssid: &str, password: Option<&str>, security: &str, hidden: bool) -> AppResult<String> {
    let ssid = checked_ssid(ssid)?;
    let password = password.filter(|p| !p.is_empty());
    if let Some(uuid) = saved_wifi(ssid) {
        return activate(&uuid, password);
    }
    let mgmt = key_mgmt(security)?;
    if let Some(m) = mgmt {
        checked_password(password.unwrap_or(""), m)?;
    }
    let mut args = vec!["con", "add", "type", "wifi", "ifname", "*", "con-name", ssid, "ssid", ssid];
    if hidden {
        args.extend(["802-11-wireless.hidden", "yes"]);
    }
    if let Some(m) = mgmt {
        args.extend(["wifi-sec.key-mgmt", m]);
    }
    let added = exec::run_ok("nmcli", &args, exec::SHORT)?;
    // "Connection 'name' (uuid) successfully added."
    let uuid = added.rsplit_once('(').and_then(|(_, r)| r.split_once(')')).map(|(u, _)| u.to_string()).ok_or_else(|| AppError::Other("nmcli did not report the new connection".into()))?;
    let r = activate(&uuid, mgmt.and(password));
    if r.is_err() {
        let _ = exec::run("nmcli", &["con", "delete", "uuid", &uuid], exec::SHORT);
    }
    r
}

// ---------------------------------------------------------------------------------------------
// Pocket router (MiFi) battery

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterBattery {
    pub percent: u32,
    /// The router reported only a level (0 to 4 bars), as some do while charging.
    pub approximate: bool,
    pub charging: Option<bool>,
    /// "LTE", "4G"… when the router reports it.
    pub network: Option<String>,
}

fn private_ipv4(ip: &str) -> bool {
    let o: Vec<u8> = ip.split('.').filter_map(|x| x.parse().ok()).collect();
    o.len() == 4 && (o[0] == 10 || (o[0] == 192 && o[1] == 168) || (o[0] == 172 && (16..32).contains(&o[1])))
}

/// Plain HTTP GET to a device on the local network (a router's web UI), done in-process: no curl.
/// Only private IPv4 addresses are accepted, and the whole exchange is limited to 3 seconds.
fn local_get(url: &str, referer: &str) -> Option<String> {
    use std::io::{Read, Write};
    let rest = url.strip_prefix("http://")?;
    let (host, path) = rest.split_once('/').map(|(h, p)| (h, format!("/{p}"))).unwrap_or((rest, "/".into()));
    let (ip, port) = host.split_once(':').map(|(h, p)| (h, p.parse().unwrap_or(80))).unwrap_or((host, 80u16));
    if !private_ipv4(ip) {
        return None;
    }
    let addr: std::net::SocketAddr = format!("{ip}:{port}").parse().ok()?;
    let timeout = std::time::Duration::from_secs(3);
    let mut conn = std::net::TcpStream::connect_timeout(&addr, timeout).ok()?;
    conn.set_read_timeout(Some(timeout)).ok()?;
    conn.set_write_timeout(Some(timeout)).ok()?;
    // One write: small embedded web servers read only the first packet of a request.
    let request = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\nReferer: {referer}\r\nAccept: */*\r\nConnection: close\r\n\r\n");
    conn.write_all(request.as_bytes()).ok()?;
    // Small router web servers often reset the connection right after replying; keep what
    // arrived instead of treating the reset as a failure.
    let mut raw = Vec::new();
    let mut buf = [0u8; 8192];
    while raw.len() < 1 << 20 {
        match conn.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(_) if !raw.is_empty() => break,
            Err(_) => return None,
        }
    }
    // Some router web servers end header lines with a bare \n; accept both.
    let (split, gap) = match (raw.windows(4).position(|w| w == b"\r\n\r\n"), raw.windows(2).position(|w| w == b"\n\n")) {
        (Some(a), Some(b)) if b < a => (b, 2),
        (Some(a), _) => (a, 4),
        (None, Some(b)) => (b, 2),
        (None, None) => return None,
    };
    let head = String::from_utf8_lossy(&raw[..split]).to_lowercase();
    if !head.starts_with("http/1.1 200") && !head.starts_with("http/1.0 200") {
        return None;
    }
    let body = &raw[split + gap..];
    let body = if head.contains("transfer-encoding: chunked") { dechunk(body)? } else { body.to_vec() };
    Some(String::from_utf8_lossy(&body).into_owned())
}

/// Decodes an HTTP/1.1 chunked body.
fn dechunk(mut b: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let eol = b.windows(2).position(|w| w == b"\r\n")?;
        let size = usize::from_str_radix(String::from_utf8_lossy(&b[..eol]).split(';').next()?.trim(), 16).ok()?;
        b = &b[eol + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(b.get(..size)?);
        b = b.get(size + 2..)?;
    }
}

/// The default IPv4 gateway, from the kernel's routing table (no `ip` command).
fn default_gateway() -> Option<String> {
    let table = std::fs::read_to_string("/proc/net/route").ok()?;
    table.lines().skip(1).find_map(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        // Destination 00000000 is the default route; the gateway is little-endian hex.
        (f.get(1) == Some(&"00000000")).then(|| u32::from_str_radix(f.get(2)?, 16).ok()).flatten().filter(|g| *g != 0).map(|g| std::net::Ipv4Addr::from(g.to_le_bytes()).to_string())
    })
}

/// Battery of the pocket router this computer is connected through, read from the router's own
/// web interface on the local network (ZTE-style and Huawei HiLink devices, which cover most
/// MiFi units). Only private gateway addresses are ever contacted. `None` when the gateway is
/// not such a router.
pub fn router_battery() -> Option<RouterBattery> {
    let gw = default_gateway()?;
    if !private_ipv4(&gw) {
        return None;
    }
    let base = format!("http://{gw}");
    let referer = format!("{base}/index.html");
    // ZTE-style web UI (also sold under carrier brands).
    for path in ["/reqproc/proc_get", "/goform/goform_get_cmd_process"] {
        let url = format!("{base}{path}?isTest=false&cmd=battery_vol_percent%2Cbattery_charging%2Cbattery_pers%2Cnetwork_type&multi_data=1");
        if let Some(v) = local_get(&url, &referer).and_then(|b| serde_json::from_str::<Value>(&b).ok()) {
            let exact = v["battery_vol_percent"].as_str().and_then(|p| p.parse::<u32>().ok());
            // While charging some models report only bars (0 to 4).
            let bars = v["battery_pers"].as_str().and_then(|p| p.parse::<u32>().ok()).filter(|b| *b <= 4);
            if let Some(percent) = exact.or(bars.map(|b| b * 25)) {
                return Some(RouterBattery { percent: percent.min(100), approximate: exact.is_none(), charging: v["battery_charging"].as_str().map(|c| c == "1"), network: v["network_type"].as_str().map(String::from).filter(|n| !n.is_empty()) });
            }
        }
    }
    // Huawei HiLink.
    let xml = local_get(&format!("{base}/api/monitoring/status"), &referer)?;
    let tag = |t: &str| xml.split(&format!("<{t}>")).nth(1)?.split(&format!("</{t}>")).next().map(str::to_string);
    let p = tag("BatteryPercent")?.parse::<u32>().ok()?;
    Some(RouterBattery { percent: p.min(100), approximate: false, charging: tag("BatteryStatus").map(|s| s == "1"), network: None })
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

pub(crate) fn bt_info(mac: &str) -> BtDevice {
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

/// Pair, trust and connect, so the device reconnects by itself later. Pairing uses a
/// no-input agent ("just works"), which covers headphones, speakers, mice and most controllers;
/// devices that need a PIN typed in must be paired from the desktop's Bluetooth settings.
fn pair(mac: &str) -> AppResult<String> {
    let try_pair = || exec::run("bluetoothctl", &["--agent", "NoInputNoOutput", "--timeout", "25", "pair", mac], exec::LONG);
    let mut o = try_pair()?;
    // BlueZ forgets unpaired devices about 30 s after a scan ends: look for it again once.
    if !o.ok() && format!("{}{}", o.stdout, o.stderr).contains("not available") {
        let _ = exec::run("bluetoothctl", &["--timeout", "6", "scan", "on"], exec::LONG);
        o = try_pair()?;
    }
    let out = format!("{}{}", o.stdout, o.stderr);
    if !out.contains("Pairing successful") && !out.contains("AlreadyExists") {
        let line = out.lines().rev().find(|l| l.contains("Failed") || l.contains("not available") || l.contains("Error")).unwrap_or("Pairing failed");
        return Err(AppError::Other(if line.contains("not available") { "The device is no longer visible. Put it in pairing mode and scan again.".into() } else { line.trim().to_string() }));
    }
    let _ = exec::run("bluetoothctl", &["trust", mac], exec::SHORT);
    // Some devices (keyboards, phones) pair without accepting a connection; pairing still counts.
    let _ = exec::run("bluetoothctl", &["--timeout", "20", "connect", mac], exec::LONG);
    Ok(out)
}

pub fn bluetooth_action(action: &str, mac: Option<&str>) -> AppResult<String> {
    match (action, mac) {
        ("power-on", _) => exec::run_ok("bluetoothctl", &["power", "on"], exec::LONG),
        ("power-off", _) => exec::run_ok("bluetoothctl", &["power", "off"], exec::LONG),
        ("scan", _) => exec::run_ok("bluetoothctl", &["--timeout", "8", "scan", "on"], exec::LONG),
        ("connect", Some(m)) => exec::run_ok("bluetoothctl", &["--timeout", "20", "connect", checked_mac(m)?], exec::LONG),
        ("disconnect", Some(m)) => exec::run_ok("bluetoothctl", &["disconnect", checked_mac(m)?], exec::LONG),
        ("pair", Some(m)) => pair(checked_mac(m)?),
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
        assert_eq!(super::key_mgmt("").unwrap(), None);
        assert_eq!(super::key_mgmt("WPA1 WPA2").unwrap(), Some("wpa-psk"));
        assert_eq!(super::key_mgmt("WPA3").unwrap(), Some("sae"));
        assert_eq!(super::key_mgmt("WPA2 WPA3").unwrap(), Some("wpa-psk"));
        assert!(super::key_mgmt("WPA2 802.1X").is_err());
        assert!(super::checked_password("short", "wpa-psk").is_err());
        assert!(super::checked_password("long enough", "wpa-psk").is_ok());
        assert!(super::checked_password("a\nb", "sae").is_err());
        assert!(super::checked_ssid("").is_err());
        assert!(super::checked_ssid("Home-mifi").is_ok());
        assert_eq!(super::dechunk(b"4\r\nWiki\r\n5\r\npedia\r\n0\r\n\r\n").as_deref(), Some(b"Wikipedia".as_slice()));
        assert!(super::local_get("http://8.8.8.8/", "x").is_none(), "public addresses are refused");
        assert_eq!(super::qr_escape("a;b:c\\"), "a\\;b\\:c\\\\");
        assert!(super::checked_uuid("f6a33793-c337-4820-8d96-6aff0ccafd58").is_ok());
        assert!(super::checked_uuid("--help").is_err());
        assert!(super::private_ipv4("192.168.8.1") && super::private_ipv4("172.20.0.1") && !super::private_ipv4("8.8.8.8"));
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
pub async fn net_wifi_connect(app: AppHandle, ssid: String, password: Option<String>, security: String, hidden: bool) -> AppResult<String> {
    let target = ssid.clone();
    let r = blocking(move || wifi_connect(&ssid, password.as_deref(), &security, hidden)).await;
    record_in(&app, "network", "wifi connect", &target, &r);
    r
}

#[tauri::command]
pub async fn net_wifi_saved() -> AppResult<WifiSaved> {
    blocking(wifi_saved).await
}

#[tauri::command]
pub async fn net_wifi_profile(app: AppHandle, uuid: String, autoconnect: bool, priority: i32) -> AppResult<()> {
    let target = uuid.clone();
    let r = blocking(move || wifi_profile(&uuid, autoconnect, priority)).await;
    record_in(&app, "network", "wifi auto-connect", &target, &r);
    r
}

#[tauri::command]
pub async fn net_wifi_forget(app: AppHandle, uuid: String) -> AppResult<()> {
    let target = uuid.clone();
    let r = blocking(move || wifi_forget(&uuid)).await;
    record_in(&app, "network", "wifi forget", &target, &r);
    r
}

#[tauri::command]
pub async fn net_wifi_share(uuid: String) -> AppResult<WifiShare> {
    blocking(move || wifi_share(&uuid)).await
}

#[tauri::command]
pub async fn net_hotspot(app: AppHandle, on: bool, ssid: Option<String>, password: Option<String>) -> AppResult<()> {
    let target = ssid.clone().unwrap_or_default();
    let r = blocking(move || hotspot(on, ssid.as_deref(), password.as_deref())).await;
    record_in(&app, "network", if on { "hotspot on" } else { "hotspot off" }, &target, &r);
    r
}

#[tauri::command]
pub async fn net_router_battery() -> AppResult<Option<RouterBattery>> {
    blocking(|| Ok(router_battery())).await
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

#[cfg(test)]
mod router_live {
    /// Reads the real router: `cargo test router_live -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn reads_router() {
        println!("gateway {:?}", super::default_gateway());
        println!("battery {:?}", super::router_battery());
    }
}
