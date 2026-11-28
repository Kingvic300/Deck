//! Data use per app, without root: the kernel keeps byte counters on every TCP connection
//! (`ss -ti`), and each connection names its process. Deck samples them while the page is open
//! and adds up what each app sent and received since it started watching.
//! Limits: TCP only (QUIC and other UDP traffic, used by some browsers and video calls, is not
//! counted), and other users' processes have no name.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;

use crate::error::AppResult;
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUse {
    pub app: String,
    pub pids: Vec<u32>,
    pub connections: u32,
    pub down_bps: f64,
    pub up_bps: f64,
    /// Bytes since Deck started watching.
    pub down_total: u64,
    pub up_total: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataUse {
    pub apps: Vec<AppUse>,
    /// Seconds since Deck started counting.
    pub since_secs: u64,
}

struct Conn {
    app: String,
    pid: Option<u32>,
    sent: u64,
    received: u64,
}

#[derive(Default)]
struct Tracker {
    started: Option<Instant>,
    last: Option<Instant>,
    conns: HashMap<String, (u64, u64)>,
    totals: HashMap<String, (u64, u64)>,
}

static TRACKER: Mutex<Option<Tracker>> = Mutex::new(None);

fn field(s: &str, key: &str) -> Option<u64> {
    s.split_whitespace().find_map(|w| w.strip_prefix(key)).and_then(|v| v.parse().ok())
}

fn is_local(addr: &str) -> bool {
    addr.starts_with("127.") || addr.starts_with("[::1]") || addr.starts_with("[::ffff:127.")
}

/// Parse `ss -tinpH`: a line per connection, then an indented line of TCP details.
fn parse(out: &str) -> HashMap<String, Conn> {
    let mut map = HashMap::new();
    let mut lines = out.lines().peekable();
    while let Some(head) = lines.next() {
        if head.starts_with(char::is_whitespace) {
            continue;
        }
        let info = match lines.peek() {
            Some(l) if l.starts_with(char::is_whitespace) => lines.next().unwrap_or(""),
            _ => "",
        };
        let cols: Vec<&str> = head.split_whitespace().collect();
        if cols.len() < 4 || is_local(cols[3]) {
            continue;
        }
        let key = format!("{} {}", cols[2], cols[3]);
        let users = head.split_once("users:((").map(|x| x.1).unwrap_or("");
        let app = users.split('"').nth(1).filter(|a| !a.is_empty()).map(String::from).unwrap_or_else(|| "Other users".into());
        let pid = users.split("pid=").nth(1).and_then(|p| p.split([',', ')']).next()).and_then(|p| p.parse().ok());
        map.insert(key, Conn { app, pid, sent: field(info, "bytes_acked:").or_else(|| field(info, "bytes_sent:")).unwrap_or(0), received: field(info, "bytes_received:").unwrap_or(0) });
    }
    map
}

pub fn sample() -> AppResult<DataUse> {
    let out = exec::run_ok("ss", &["-tinpH", "state", "established"], exec::SHORT)?;
    let conns = parse(&out);
    let now = Instant::now();
    let mut guard = TRACKER.lock().unwrap();
    let t = guard.get_or_insert_with(Tracker::default);
    let first = t.started.is_none();
    let started = *t.started.get_or_insert(now);
    let dt = t.last.map(|l| now.duration_since(l).as_secs_f64()).unwrap_or(0.0);
    let mut rate: HashMap<String, (u64, u64)> = HashMap::new();
    let mut per_app: HashMap<String, (Vec<u32>, u32)> = HashMap::new();
    for (key, c) in &conns {
        // A connection seen before counts what it moved since; a new one counts everything
        // (it opened after the last look). The very first look only sets the baseline.
        let (ds, dr) = match t.conns.get(key) {
            Some(&(s, r)) => (c.sent.saturating_sub(s), c.received.saturating_sub(r)),
            None if first => (0, 0),
            None => (c.sent, c.received),
        };
        let tot = t.totals.entry(c.app.clone()).or_default();
        tot.0 += ds;
        tot.1 += dr;
        let r = rate.entry(c.app.clone()).or_default();
        r.0 += ds;
        r.1 += dr;
        let a = per_app.entry(c.app.clone()).or_default();
        if let Some(p) = c.pid.filter(|p| !a.0.contains(p)) {
            a.0.push(p);
        }
        a.1 += 1;
    }
    t.conns = conns.into_iter().map(|(k, c)| (k, (c.sent, c.received))).collect();
    t.last = Some(now);
    let mut apps: Vec<AppUse> = t
        .totals
        .iter()
        .map(|(app, &(up, down))| {
            let (pids, connections) = per_app.remove(app).unwrap_or_default();
            let (ru, rd) = rate.get(app).copied().unwrap_or_default();
            let per_sec = |b: u64| if dt > 0.0 { b as f64 / dt } else { 0.0 };
            AppUse { app: app.clone(), pids, connections, down_bps: per_sec(rd), up_bps: per_sec(ru), down_total: down, up_total: up }
        })
        .filter(|a| a.connections > 0 || a.down_total + a.up_total > 0)
        .collect();
    apps.sort_by(|a, b| (b.down_bps + b.up_bps).total_cmp(&(a.down_bps + a.up_bps)).then((b.down_total + b.up_total).cmp(&(a.down_total + a.up_total))));
    Ok(DataUse { apps, since_secs: now.duration_since(started).as_secs() })
}

pub fn reset() {
    *TRACKER.lock().unwrap() = None;
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_ss() {
        let out = "0 0 192.168.1.20:51318 203.0.113.10:443 users:((\"firefox\",pid=27981,fd=21))\n\t cubic bytes_sent:1449019 bytes_acked:1441288 bytes_received:45919 segs_out:1\n0 0 127.0.0.1:1 127.0.0.1:2 users:((\"x\",pid=1,fd=1))\n\t bytes_received:9\n";
        let m = super::parse(out);
        assert_eq!(m.len(), 1);
        let c = m.values().next().unwrap();
        assert_eq!((c.app.as_str(), c.pid, c.sent, c.received), ("firefox", Some(27981), 1441288, 45919));
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::blocking;

#[tauri::command]
pub async fn net_data_use() -> AppResult<DataUse> {
    blocking(sample).await
}

#[tauri::command]
pub fn net_data_use_reset() {
    reset();
}
