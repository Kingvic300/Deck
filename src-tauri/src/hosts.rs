//! Hosts file and DNS. Deck edits only its own marked section of /etc/hosts (block a site with
//! 0.0.0.0, or give a local device a name); every other line stays as it is, and the previous
//! file is kept as /etc/hosts.deck-backup. DNS servers are set per connection in NetworkManager,
//! with presets for common public resolvers.

use std::fs;
use std::net::IpAddr;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

const HOSTS: &str = "/etc/hosts";
const BEGIN: &str = "# >>> Deck: entries below are managed in Deck (Network Manager > DNS and hosts)";
const END: &str = "# <<< Deck";

#[derive(Debug, Serialize, serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HostEntry {
    pub ip: String,
    pub name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dns {
    pub uuid: String,
    pub connection: String,
    pub device: Option<String>,
    /// Servers set by hand; empty means the network's own (automatic).
    pub servers: Vec<String>,
    /// Servers in use now (automatic or not).
    pub active: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostsDns {
    /// Deck's own entries (editable).
    pub entries: Vec<HostEntry>,
    /// Other entries in /etc/hosts (shown, not changed).
    pub system: Vec<HostEntry>,
    pub dns: Vec<Dns>,
}

fn split(text: &str) -> (Vec<String>, Vec<HostEntry>) {
    let mut other = Vec::new();
    let mut ours = Vec::new();
    let mut inside = false;
    for l in text.lines() {
        if l.trim() == BEGIN {
            inside = true;
        } else if l.trim() == END {
            inside = false;
        } else if inside {
            let mut it = l.split_whitespace();
            if let (Some(ip), Some(name)) = (it.next(), it.next()) {
                if !ip.starts_with('#') {
                    ours.push(HostEntry { ip: ip.into(), name: name.into() });
                }
            }
        } else {
            other.push(l.to_string());
        }
    }
    (other, ours)
}

fn system_entries(lines: &[String]) -> Vec<HostEntry> {
    lines
        .iter()
        .filter_map(|l| {
            let l = l.split('#').next()?.trim();
            let mut it = l.split_whitespace();
            let ip = it.next()?;
            Some(it.map(|n| HostEntry { ip: ip.into(), name: n.into() }).collect::<Vec<_>>())
        })
        .flatten()
        .collect()
}

fn connections() -> Vec<Dns> {
    let list = exec::run_ok("nmcli", &["-t", "-f", "UUID,TYPE,DEVICE,NAME", "con", "show", "--active"], exec::SHORT).unwrap_or_default();
    list.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.splitn(4, ':').collect();
            if f.len() < 4 || !matches!(f[1], "802-11-wireless" | "802-3-ethernet" | "gsm" | "vpn" | "wireguard") {
                return None;
            }
            let get = |k: &str| exec::run_ok("nmcli", &["--escape", "no", "-g", k, "con", "show", "uuid", f[0]], exec::SHORT).unwrap_or_default().trim().to_string();
            let servers: Vec<String> = [get("ipv4.dns"), get("ipv6.dns")].iter().flat_map(|s| s.split([',', ' ']).filter(|x| !x.is_empty()).map(String::from).collect::<Vec<_>>()).collect();
            let active = if f[2].is_empty() {
                Vec::new()
            } else {
                exec::run_ok("nmcli", &["-g", "IP4.DNS,IP6.DNS", "dev", "show", f[2]], exec::SHORT).unwrap_or_default().split(['\n', '|']).map(str::trim).filter(|x| !x.is_empty()).map(String::from).collect()
            };
            Some(Dns { uuid: f[0].into(), connection: f[3].replace("\\:", ":"), device: Some(f[2].to_string()).filter(|d| !d.is_empty()), servers, active })
        })
        .collect()
}

pub fn status() -> AppResult<HostsDns> {
    let text = fs::read_to_string(HOSTS)?;
    let (other, entries) = split(&text);
    Ok(HostsDns { entries, system: system_entries(&other), dns: connections() })
}

fn checked_entry(e: &HostEntry) -> AppResult<()> {
    e.ip.parse::<IpAddr>().map_err(|_| AppError::InvalidInput(format!("{} is not an IP address", e.ip)))?;
    let n = &e.name;
    let ok = !n.is_empty() && n.len() <= 253 && !n.starts_with(['-', '.']) && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if !ok {
        return Err(AppError::InvalidInput(format!("{n} is not a valid host name")));
    }
    Ok(())
}

/// Replace Deck's section of /etc/hosts with `entries`.
pub fn set_entries(entries: &[HostEntry]) -> AppResult<()> {
    if entries.len() > 5000 {
        return Err(AppError::InvalidInput("too many entries".into()));
    }
    for e in entries {
        checked_entry(e)?;
    }
    let text = fs::read_to_string(HOSTS)?;
    let (mut other, _) = split(&text);
    while other.last().is_some_and(|l| l.trim().is_empty()) {
        other.pop();
    }
    let mut out = other.join("\n");
    out.push('\n');
    if !entries.is_empty() {
        out.push('\n');
        out.push_str(BEGIN);
        out.push('\n');
        for e in entries {
            out.push_str(&format!("{}\t{}\n", e.ip, e.name));
        }
        out.push_str(END);
        out.push('\n');
    }
    exec::privileged_write(HOSTS, out.as_bytes(), Some("/etc/hosts.deck-backup"))
}

/// DNS servers for one connection; an empty list goes back to the network's own servers.
/// Applied at once without dropping the connection.
pub fn set_dns(uuid: &str, servers: &[String]) -> AppResult<()> {
    if uuid.len() != 36 || !uuid.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err(AppError::InvalidInput("invalid connection".into()));
    }
    let mut v4 = Vec::new();
    let mut v6 = Vec::new();
    for s in servers {
        match s.trim().parse::<IpAddr>() {
            Ok(IpAddr::V4(a)) => v4.push(a.to_string()),
            Ok(IpAddr::V6(a)) => v6.push(a.to_string()),
            Err(_) => return Err(AppError::InvalidInput(format!("{s} is not an IP address"))),
        }
    }
    let manual = !servers.is_empty();
    let (d4, d6) = (v4.join(" "), v6.join(" "));
    let yes_no = |b: bool| if b { "yes" } else { "no" };
    exec::run_ok("nmcli", &["con", "modify", "uuid", uuid, "ipv4.dns", &d4, "ipv4.ignore-auto-dns", yes_no(manual), "ipv6.dns", &d6, "ipv6.ignore-auto-dns", yes_no(manual && !v6.is_empty())], exec::SHORT)?;
    let dev = exec::run_ok("nmcli", &["-g", "GENERAL.DEVICES", "con", "show", "uuid", uuid], exec::SHORT).unwrap_or_default();
    let dev = dev.trim();
    if dev.is_empty() || exec::run_ok("nmcli", &["dev", "reapply", dev], exec::LONG).is_err() {
        exec::run_ok("nmcli", &["con", "up", "uuid", uuid], exec::LONG)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_other_lines() {
        let text = format!("127.0.0.1 localhost\n::1 localhost\n\n{BEGIN}\n0.0.0.0\texample.com\n{END}\n");
        let (other, ours) = split(&text);
        assert_eq!(ours, vec![HostEntry { ip: "0.0.0.0".into(), name: "example.com".into() }]);
        assert_eq!(other, vec!["127.0.0.1 localhost", "::1 localhost", ""]);
        assert_eq!(system_entries(&other).len(), 2);
        assert!(checked_entry(&HostEntry { ip: "0.0.0.0".into(), name: "ads.example.com".into() }).is_ok());
        assert!(checked_entry(&HostEntry { ip: "x".into(), name: "a".into() }).is_err());
        assert!(checked_entry(&HostEntry { ip: "1.2.3.4".into(), name: "a b".into() }).is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn hosts_status() -> AppResult<HostsDns> {
    blocking(status).await
}

#[tauri::command]
pub async fn hosts_set(app: AppHandle, entries: Vec<HostEntry>) -> AppResult<()> {
    let target = format!("{} entries", entries.len());
    let r = blocking(move || set_entries(&entries)).await;
    record_in(&app, "network", "hosts file", &target, &r);
    r
}

#[tauri::command]
pub async fn dns_set(app: AppHandle, uuid: String, servers: Vec<String>) -> AppResult<()> {
    let target = if servers.is_empty() { "automatic".to_string() } else { servers.join(" ") };
    let r = blocking(move || set_dns(&uuid, &servers)).await;
    record_in(&app, "network", "dns servers", &target, &r);
    r
}
