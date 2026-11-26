//! Readers for /proc counters that sysinfo does not expose the way Deck needs them.

use std::collections::HashMap;

use crate::sysfs::read_trim;

/// Fields of /proc/meminfo, in bytes.
#[derive(Debug, Default, Clone, Copy)]
pub struct MemInfo {
    pub total: u64,
    pub available: u64,
    pub free: u64,
    pub cached: u64,
    pub buffers: u64,
    pub shmem: u64,
    pub sreclaimable: u64,
    pub swap_total: u64,
    pub swap_free: u64,
}

pub fn meminfo() -> Option<MemInfo> {
    parse_meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

pub fn parse_meminfo(text: &str) -> Option<MemInfo> {
    let mut m = MemInfo::default();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        let (Some(key), Some(val)) = (it.next(), it.next()) else { continue };
        let Ok(kb) = val.parse::<u64>() else { continue };
        let b = kb * 1024;
        match key {
            "MemTotal:" => m.total = b,
            "MemAvailable:" => m.available = b,
            "MemFree:" => m.free = b,
            "Cached:" => m.cached = b,
            "Buffers:" => m.buffers = b,
            "Shmem:" => m.shmem = b,
            "SReclaimable:" => m.sreclaimable = b,
            "SwapTotal:" => m.swap_total = b,
            "SwapFree:" => m.swap_free = b,
            _ => {}
        }
    }
    (m.total > 0).then_some(m)
}

/// `some avg10` from /proc/pressure/<resource>: share of the last 10 s in which at least one
/// task was stalled waiting for that resource. `None` if the kernel lacks PSI.
pub fn pressure_some_avg10(resource: &str) -> Option<f64> {
    let text = read_trim(format!("/proc/pressure/{resource}"))?;
    let line = text.lines().find(|l| l.starts_with("some"))?;
    line.split_whitespace().find_map(|f| f.strip_prefix("avg10=")).and_then(|v| v.parse().ok())
}

/// Cumulative per-interface byte counters from /proc/net/dev.
pub fn net_dev() -> HashMap<String, (u64, u64)> {
    std::fs::read_to_string("/proc/net/dev").map(|t| parse_net_dev(&t)).unwrap_or_default()
}

pub fn parse_net_dev(text: &str) -> HashMap<String, (u64, u64)> {
    text.lines()
        .skip(2)
        .filter_map(|l| {
            let (name, rest) = l.split_once(':')?;
            let f: Vec<u64> = rest.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            // Receive bytes is field 0, transmit bytes is field 8.
            Some((name.trim().to_string(), (*f.first()?, *f.get(8)?)))
        })
        .collect()
}

/// Cumulative sectors read/written and milliseconds spent doing I/O, per whole disk.
#[derive(Debug, Clone, Copy, Default)]
pub struct DiskCounters {
    pub read_sectors: u64,
    pub write_sectors: u64,
    pub io_ms: u64,
    pub reads: u64,
    pub writes: u64,
    pub read_ms: u64,
    pub write_ms: u64,
}

/// Whole disks only (entries under /sys/block), skipping loop, ram and zram devices.
pub fn disk_stats() -> HashMap<String, DiskCounters> {
    let whole: Vec<String> = crate::sysfs::list_dir("/sys/block")
        .into_iter()
        .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .filter(|n| !n.starts_with("loop") && !n.starts_with("ram") && !n.starts_with("zram"))
        .collect();
    let text = std::fs::read_to_string("/proc/diskstats").unwrap_or_default();
    parse_diskstats(&text).into_iter().filter(|(n, _)| whole.contains(n)).collect()
}

pub fn parse_diskstats(text: &str) -> HashMap<String, DiskCounters> {
    text.lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() < 14 {
                return None;
            }
            let n = |i: usize| f[i].parse::<u64>().unwrap_or(0);
            Some((
                f[2].to_string(),
                DiskCounters {
                    reads: n(3),
                    read_sectors: n(5),
                    read_ms: n(6),
                    writes: n(7),
                    write_sectors: n(9),
                    write_ms: n(10),
                    io_ms: n(12),
                },
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meminfo_parses() {
        let m = parse_meminfo("MemTotal:       16000000 kB\nMemAvailable:    8000000 kB\nCached: 100 kB\n").unwrap();
        assert_eq!(m.total, 16_000_000 * 1024);
        assert_eq!(m.available, 8_000_000 * 1024);
        assert_eq!(m.cached, 102_400);
    }

    #[test]
    fn net_dev_parses() {
        let t = "Inter-|   Receive\n face |bytes\n  eth0: 100 2 0 0 0 0 0 0 200 3 0 0 0 0 0 0\n    lo: 5 1 0 0 0 0 0 0 5 1 0 0 0 0 0 0\n";
        let m = parse_net_dev(t);
        assert_eq!(m["eth0"], (100, 200));
        assert_eq!(m["lo"], (5, 5));
    }

    #[test]
    fn diskstats_parses() {
        let t = "   8       0 sda 10 0 80 5 20 0 160 7 0 30 12 0 0 0 0\n";
        let m = parse_diskstats(t);
        let d = m["sda"];
        assert_eq!((d.reads, d.read_sectors, d.writes, d.write_sectors, d.io_ms), (10, 80, 20, 160, 30));
    }
}
