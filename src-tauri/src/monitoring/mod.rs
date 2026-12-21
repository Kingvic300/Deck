//! Live system metrics. One background thread samples at a configurable interval and emits a
//! `metrics` event; the frontend only listens. Sampling pauses while the window is hidden or
//! minimized unless background monitoring is turned on.

pub mod gpu;
pub mod procfs;
pub mod sensors;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sysinfo::{CpuRefreshKind, Disks, MemoryRefreshKind, RefreshKind, System};
use tauri::{AppHandle, Emitter, Manager};

use crate::sysfs::read_trim;
use sensors::{Battery, Fan, Temperature};

pub const MIN_INTERVAL_MS: u64 = 500;
pub const MAX_INTERVAL_MS: u64 = 60_000;
const HISTORY_LEN: usize = 300;
const BATTERY_EVERY: Duration = Duration::from_secs(300);
/// Mounted filesystems change rarely; re-list them every this many samples.
const DISK_LIST_EVERY: u64 = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuMetrics {
    pub usage: f32,
    pub cores: Vec<f32>,
    pub model: String,
    pub frequency_mhz: u64,
    pub governor: Option<String>,
    pub load: [f64; 3],
    pub temperature: Option<f64>,
    pub pressure: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryMetrics {
    pub total: u64,
    pub used: u64,
    pub available: u64,
    pub cached: u64,
    pub buffers: u64,
    pub swap_total: u64,
    pub swap_used: u64,
    /// PSI `some avg10` for memory, in percent.
    pub pressure: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mount {
    pub device: String,
    pub mount_point: String,
    pub file_system: String,
    pub total: u64,
    pub available: u64,
    pub removable: bool,
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskIo {
    pub name: String,
    pub read_bps: f64,
    pub write_bps: f64,
    /// Share of the interval the disk was busy, 0-100.
    pub busy: f64,
    /// Average milliseconds per completed I/O during the interval.
    pub latency_ms: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetIo {
    pub name: String,
    pub rx_bps: f64,
    pub tx_bps: f64,
    pub rx_total: u64,
    pub tx_total: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub timestamp: u64,
    pub uptime: u64,
    pub process_count: usize,
    pub cpu: CpuMetrics,
    pub memory: MemoryMetrics,
    pub mounts: Vec<Mount>,
    pub disks: Vec<DiskIo>,
    pub network: Vec<NetIo>,
    pub temperatures: Vec<Temperature>,
    pub fans: Vec<Fan>,
    pub batteries: Vec<Battery>,
    pub gpus: Vec<gpu::Gpu>,
}

/// Filesystems that are not interesting as storage (kernel and container plumbing). /run is
/// runtime state, except /run/media, where udisks mounts USB drives.
fn is_real_fs(fs: &str, mount: &str) -> bool {
    const SKIP: &[&str] = &["tmpfs", "devtmpfs", "squashfs", "overlay", "efivarfs", "ramfs", "proc", "sysfs", "cgroup2"];
    let runtime = mount.starts_with("/run/") && !mount.starts_with("/run/media/");
    !SKIP.contains(&fs) && !mount.starts_with("/snap/") && !runtime && !mount.starts_with("/var/lib/docker")
}

struct Sampler {
    sys: System,
    disks: Disks,
    ticks: u64,
    last: Instant,
    prev_disk: HashMap<String, procfs::DiskCounters>,
    prev_net: HashMap<String, (u64, u64)>,
    gpus: Vec<gpu::GpuDevice>,
    nvidia: bool,
    last_gpus: Vec<gpu::Gpu>,
}

impl Sampler {
    fn new() -> Self {
        let kind = RefreshKind::nothing()
            .with_cpu(CpuRefreshKind::nothing().with_usage().with_frequency())
            .with_memory(MemoryRefreshKind::everything());
        let sys = System::new_with_specifics(kind).unwrap_or_else(|_| System::new().expect("sysinfo unavailable"));
        Sampler {
            sys,
            disks: Disks::new_with_refreshed_list().unwrap_or_else(|_| Disks::new().expect("sysinfo disks unavailable")),
            ticks: 0,
            last: Instant::now(),
            prev_disk: procfs::disk_stats(),
            prev_net: procfs::net_dev(),
            gpus: gpu::discover(),
            nvidia: crate::environment::which("nvidia-smi").is_some(),
            last_gpus: Vec::new(),
        }
    }

    fn sample(&mut self) -> Metrics {
        let now = Instant::now();
        let dt = now.duration_since(self.last).as_secs_f64().max(0.001);
        self.last = now;
        self.ticks += 1;

        self.sys.refresh_cpu_specifics(CpuRefreshKind::nothing().with_usage().with_frequency());
        // Free space changes slowly; refreshing it (and the mount list) every tick is wasted work.
        if self.ticks % DISK_LIST_EVERY == 0 {
            self.disks.refresh(true);
        }

        let cpus = self.sys.cpus();
        let cores: Vec<f32> = cpus.iter().map(|c| c.usage()).collect();
        let freq = if cpus.is_empty() { 0 } else { cpus.iter().map(|c| c.frequency()).sum::<u64>() / cpus.len() as u64 };
        let load = System::load_average().map(|l| [l.one, l.five, l.fifteen]).unwrap_or_default();
        let sensors = sensors::read_sensors();

        let mem = procfs::meminfo().unwrap_or_default();
        // Matches `free`: used = total - available.
        let used = mem.total.saturating_sub(mem.available);

        let mut seen = std::collections::HashSet::new();
        let mounts = self
            .disks
            .iter()
            .filter(|d| is_real_fs(&d.file_system().to_string_lossy(), &d.mount_point().to_string_lossy()))
            // Btrfs subvolumes and bind mounts repeat the same device; keep the first mount.
            .filter(|d| seen.insert(d.name().to_string_lossy().into_owned()) || d.mount_point() == std::path::Path::new("/"))
            .map(|d| Mount {
                device: d.name().to_string_lossy().into_owned(),
                mount_point: d.mount_point().to_string_lossy().into_owned(),
                file_system: d.file_system().to_string_lossy().into_owned(),
                total: d.total_space(),
                available: d.available_space(),
                removable: d.is_removable(),
                read_only: d.is_read_only(),
            })
            .collect();

        let disk_now = procfs::disk_stats();
        let mut disks: Vec<DiskIo> = disk_now
            .iter()
            .map(|(name, c)| {
                let p = self.prev_disk.get(name).copied().unwrap_or(*c);
                let ios = (c.reads + c.writes).saturating_sub(p.reads + p.writes);
                let io_ms = (c.read_ms + c.write_ms).saturating_sub(p.read_ms + p.write_ms);
                DiskIo {
                    name: name.clone(),
                    // /proc/diskstats always counts 512-byte sectors.
                    read_bps: c.read_sectors.saturating_sub(p.read_sectors) as f64 * 512.0 / dt,
                    write_bps: c.write_sectors.saturating_sub(p.write_sectors) as f64 * 512.0 / dt,
                    busy: (c.io_ms.saturating_sub(p.io_ms) as f64 / (dt * 1000.0) * 100.0).min(100.0),
                    latency_ms: (ios > 0).then(|| io_ms as f64 / ios as f64),
                }
            })
            .collect();
        disks.sort_by(|a, b| a.name.cmp(&b.name));
        self.prev_disk = disk_now;

        // nvidia-smi costs ~50 ms; with NVIDIA present, read GPUs every third sample.
        if !self.nvidia || self.ticks % 3 == 1 {
            self.last_gpus = gpu::read(&self.gpus, self.nvidia);
        }

        let net_now = procfs::net_dev();
        let mut network: Vec<NetIo> = net_now
            .iter()
            .filter(|(n, _)| n.as_str() != "lo")
            .map(|(name, &(rx, tx))| {
                let (prx, ptx) = self.prev_net.get(name).copied().unwrap_or((rx, tx));
                NetIo {
                    name: name.clone(),
                    rx_bps: rx.saturating_sub(prx) as f64 / dt,
                    tx_bps: tx.saturating_sub(ptx) as f64 / dt,
                    rx_total: rx,
                    tx_total: tx,
                }
            })
            .collect();
        network.sort_by(|a, b| a.name.cmp(&b.name));
        self.prev_net = net_now;

        Metrics {
            timestamp: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
            uptime: System::uptime().unwrap_or(0),
            process_count: count_processes(),
            cpu: CpuMetrics {
                usage: self.sys.global_cpu_usage(),
                cores,
                model: cpus.first().map(|c| c.brand().trim().to_string()).unwrap_or_default(),
                frequency_mhz: freq,
                governor: read_trim("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor"),
                load,
                temperature: sensors::cpu_temperature(&sensors),
                pressure: procfs::pressure_some_avg10("cpu"),
            },
            memory: MemoryMetrics {
                total: mem.total,
                used,
                available: mem.available,
                cached: (mem.cached + mem.sreclaimable).saturating_sub(mem.shmem),
                buffers: mem.buffers,
                swap_total: mem.swap_total,
                swap_used: mem.swap_total.saturating_sub(mem.swap_free),
                pressure: procfs::pressure_some_avg10("memory"),
            },
            mounts,
            disks,
            network,
            temperatures: sensors.temperatures,
            fans: sensors.fans,
            batteries: sensors::read_batteries(),
            gpus: self.last_gpus.clone(),
        }
    }
}

/// Counting numeric /proc entries is far cheaper than refreshing every process.
fn count_processes() -> usize {
    std::fs::read_dir("/proc")
        .map(|rd| rd.filter_map(Result::ok).filter(|e| e.file_name().to_string_lossy().bytes().all(|b| b.is_ascii_digit())).count())
        .unwrap_or(0)
}

/// Shared monitor state, managed by Tauri.
pub struct Monitor {
    interval_ms: AtomicU64,
    background: AtomicBool,
    history: Mutex<VecDeque<Metrics>>,
    sampler: Mutex<Sampler>,
}

impl Monitor {
    pub fn new(interval_ms: u64, background: bool) -> Arc<Self> {
        Arc::new(Monitor {
            interval_ms: AtomicU64::new(interval_ms.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS)),
            background: AtomicBool::new(background),
            history: Mutex::new(VecDeque::with_capacity(HISTORY_LEN)),
            sampler: Mutex::new(Sampler::new()),
        })
    }

    pub fn configure(&self, interval_ms: Option<u64>, background: Option<bool>) {
        if let Some(i) = interval_ms {
            self.interval_ms.store(i.clamp(MIN_INTERVAL_MS, MAX_INTERVAL_MS), Ordering::Relaxed);
        }
        if let Some(b) = background {
            self.background.store(b, Ordering::Relaxed);
        }
    }

    pub fn interval_ms(&self) -> u64 {
        self.interval_ms.load(Ordering::Relaxed)
    }

    pub fn history(&self) -> Vec<Metrics> {
        self.history.lock().unwrap().iter().cloned().collect()
    }

    pub fn latest(&self) -> Option<Metrics> {
        self.history.lock().unwrap().back().cloned()
    }

    fn tick(&self) -> Metrics {
        let m = self.sampler.lock().unwrap().sample();
        let mut h = self.history.lock().unwrap();
        if h.len() == HISTORY_LEN {
            h.pop_front();
        }
        h.push_back(m.clone());
        m
    }

    /// Start the sampling thread. It runs for the lifetime of the app.
    pub fn spawn(self: &Arc<Self>, app: AppHandle) {
        let me = Arc::clone(self);
        std::thread::Builder::new()
            .name("deck-monitor".into())
            .spawn(move || {
                // sysinfo needs two CPU samples to compute usage.
                std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
                let mut last_battery = std::time::Instant::now() - BATTERY_EVERY;
                loop {
                    // Battery history is recorded every 5 minutes even while the window is hidden.
                    if last_battery.elapsed() >= BATTERY_EVERY {
                        last_battery = std::time::Instant::now();
                        if let Some(b) = sensors::read_batteries().first() {
                            if let Some(p) = b.percent {
                                let _ = app.state::<crate::database::Db>().record_battery(p, &b.status, b.power_watts);
                            }
                        }
                    }
                    if me.background.load(Ordering::Relaxed) || window_visible(&app) {
                        let m = me.tick();
                        let _ = app.emit("metrics", &m);
                    }
                    std::thread::sleep(Duration::from_millis(me.interval_ms()));
                }
            })
            .expect("failed to start monitor thread");
    }
}

fn window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| w.is_visible().unwrap_or(true) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

#[cfg(test)]
mod mount_filter_tests {
    use super::is_real_fs;

    #[test]
    fn usb_mounts_under_run_media_are_kept() {
        assert!(is_real_fs("vfat", "/run/media/me/STICK"));
        assert!(is_real_fs("ext4", "/media/me/data"));
        assert!(!is_real_fs("ext4", "/run/user/1000/doc"));
        assert!(!is_real_fs("tmpfs", "/run/media/me/x"));
    }
}
