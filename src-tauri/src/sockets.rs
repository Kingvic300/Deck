//! TCP/UDP sockets from /proc/net/{tcp,tcp6,udp,udp6}, with the owning process found by
//! matching socket inodes in /proc/<pid>/fd. Without root, only your own processes' sockets
//! can be attributed; the rest show no owner instead of a guess.

use std::collections::HashMap;
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Socket {
    pub protocol: &'static str,
    pub local_address: String,
    pub local_port: u16,
    pub remote_address: String,
    pub remote_port: u16,
    pub state: &'static str,
    pub uid: u32,
    pub inode: u64,
    pub pid: Option<u32>,
    pub process: Option<String>,
}

fn tcp_state(code: &str) -> &'static str {
    match code {
        "01" => "ESTABLISHED",
        "02" => "SYN_SENT",
        "03" => "SYN_RECV",
        "04" => "FIN_WAIT1",
        "05" => "FIN_WAIT2",
        "06" => "TIME_WAIT",
        "07" => "CLOSE",
        "08" => "CLOSE_WAIT",
        "09" => "LAST_ACK",
        "0A" => "LISTEN",
        "0B" => "CLOSING",
        _ => "UNKNOWN",
    }
}

/// Kernel prints addresses as little-endian hex words.
fn parse_addr(s: &str) -> Option<(String, u16)> {
    let (ip, port) = s.split_once(':')?;
    let port = u16::from_str_radix(port, 16).ok()?;
    let ip = match ip.len() {
        8 => Ipv4Addr::from(u32::from_str_radix(ip, 16).ok()?.swap_bytes()).to_string(),
        32 => {
            let mut b = [0u8; 16];
            for i in 0..4 {
                let w = u32::from_str_radix(&ip[i * 8..i * 8 + 8], 16).ok()?.swap_bytes();
                b[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes());
            }
            let v6 = Ipv6Addr::from(b);
            v6.to_ipv4_mapped().map(|v4| v4.to_string()).unwrap_or_else(|| v6.to_string())
        }
        _ => return None,
    };
    Some((ip, port))
}

pub fn parse_table(text: &str, protocol: &'static str) -> Vec<Socket> {
    let udp = protocol.starts_with("udp");
    text.lines()
        .skip(1)
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() < 10 {
                return None;
            }
            let (la, lp) = parse_addr(f[1])?;
            let (ra, rp) = parse_addr(f[2])?;
            Some(Socket {
                protocol,
                local_address: la,
                local_port: lp,
                remote_address: ra,
                remote_port: rp,
                // UDP has no connection states; "07" means unconnected, i.e. listening.
                state: if udp { if f[3] == "07" { "LISTEN" } else { "ESTABLISHED" } } else { tcp_state(f[3]) },
                uid: f[7].parse().unwrap_or(0),
                inode: f[9].parse().unwrap_or(0),
                pid: None,
                process: None,
            })
        })
        .collect()
}

/// socket inode -> (pid, process name), for every process whose fds we may read.
pub fn inode_owners() -> HashMap<u64, (u32, String)> {
    let mut map = HashMap::new();
    let Ok(rd) = fs::read_dir("/proc") else { return map };
    for e in rd.flatten() {
        let Ok(pid) = e.file_name().to_string_lossy().parse::<u32>() else { continue };
        let Ok(fds) = fs::read_dir(e.path().join("fd")) else { continue };
        let name = fs::read_to_string(e.path().join("comm")).map(|s| s.trim().to_string()).unwrap_or_default();
        for fd in fds.flatten() {
            if let Ok(target) = fs::read_link(fd.path()) {
                let t = target.to_string_lossy();
                if let Some(inode) = t.strip_prefix("socket:[").and_then(|s| s.strip_suffix(']')).and_then(|s| s.parse().ok()) {
                    map.insert(inode, (pid, name.clone()));
                }
            }
        }
    }
    map
}

pub fn all() -> Vec<Socket> {
    let owners = inode_owners();
    let mut out = Vec::new();
    for (file, proto) in [("tcp", "tcp"), ("tcp6", "tcp6"), ("udp", "udp"), ("udp6", "udp6")] {
        if let Ok(text) = fs::read_to_string(format!("/proc/net/{file}")) {
            out.extend(parse_table(&text, proto));
        }
    }
    for s in &mut out {
        if let Some((pid, name)) = owners.get(&s.inode) {
            s.pid = Some(*pid);
            s.process = Some(name.clone());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tcp_lines() {
        let t = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:0CEA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0 100 0 0 10 0\n";
        let s = parse_table(t, "tcp");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].local_address, "127.0.0.1");
        assert_eq!(s[0].local_port, 3306);
        assert_eq!(s[0].state, "LISTEN");
        assert_eq!(s[0].uid, 1000);
        assert_eq!(s[0].inode, 12345);
    }

    #[test]
    fn parses_ipv6() {
        assert_eq!(parse_addr("00000000000000000000000001000000:0050").unwrap(), ("::1".into(), 80));
        assert_eq!(parse_addr("0000000000000000FFFF00000100007F:0016").unwrap(), ("127.0.0.1".into(), 22));
    }
}
