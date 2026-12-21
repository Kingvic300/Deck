//! Storage manager: drives and partitions (lsblk), SMART health (smartctl through Polkit),
//! mount/unmount/eject (udisks), formatting removable partitions, a simple benchmark, and
//! disk-usage analysis (folder sizes, large files, duplicates, empty folders).

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::unix::io::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;
use serde_json::Value;
use sha2::Digest;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::filesystem::checked;

// ---------------------------------------------------------------------------------------------
// Drives

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockDevice {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub size: u64,
    pub fs_type: Option<String>,
    pub fs_version: Option<String>,
    pub label: Option<String>,
    pub uuid: Option<String>,
    pub mountpoints: Vec<String>,
    pub model: Option<String>,
    pub serial: Option<String>,
    pub transport: Option<String>,
    pub removable: bool,
    pub read_only: bool,
    pub rotational: bool,
    pub fs_used: Option<u64>,
    pub fs_avail: Option<u64>,
    pub part_type: Option<String>,
    pub children: Vec<BlockDevice>,
}

fn s(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(|x| x.as_str()).map(|x| x.trim().to_string()).filter(|x| !x.is_empty())
}
fn n(v: &Value, k: &str) -> Option<u64> {
    v.get(k).and_then(|x| x.as_u64().or_else(|| x.as_str().and_then(|s| s.parse().ok())))
}
fn b(v: &Value, k: &str) -> bool {
    v.get(k).map(|x| x.as_bool().unwrap_or(x.as_str() == Some("1"))).unwrap_or(false)
}

fn parse_device(v: &Value) -> BlockDevice {
    BlockDevice {
        name: s(v, "name").unwrap_or_default(),
        path: s(v, "path").unwrap_or_default(),
        kind: s(v, "type").unwrap_or_default(),
        size: n(v, "size").unwrap_or(0),
        fs_type: s(v, "fstype"),
        fs_version: s(v, "fsver"),
        label: s(v, "label"),
        uuid: s(v, "uuid"),
        mountpoints: v.get("mountpoints").and_then(|m| m.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        model: s(v, "model"),
        serial: s(v, "serial"),
        transport: s(v, "tran"),
        removable: b(v, "rm"),
        read_only: b(v, "ro"),
        rotational: b(v, "rota"),
        fs_used: n(v, "fsused"),
        fs_avail: n(v, "fsavail"),
        part_type: s(v, "parttypename"),
        children: v.get("children").and_then(|c| c.as_array()).map(|a| a.iter().map(parse_device).collect()).unwrap_or_default(),
    }
}

pub fn drives() -> AppResult<Vec<BlockDevice>> {
    let out = exec::run_ok("lsblk", &["-J", "-b", "-o", "NAME,PATH,TYPE,SIZE,FSTYPE,FSVER,LABEL,UUID,MOUNTPOINTS,MODEL,SERIAL,TRAN,RM,RO,ROTA,FSUSED,FSAVAIL,PARTTYPENAME"], exec::SHORT)?;
    let v: Value = serde_json::from_str(&out)?;
    Ok(v["blockdevices"]
        .as_array()
        // Loop devices are snaps and images; RAM disks are not storage.
        .map(|a| a.iter().map(parse_device).filter(|d| !matches!(d.kind.as_str(), "loop" | "ram" | "zram")).collect())
        .unwrap_or_default())
}

/// A device path we may act on: /dev/<name> that exists in lsblk's current list.
fn known_device(path: &str) -> AppResult<BlockDevice> {
    fn find(list: Vec<BlockDevice>, path: &str) -> Option<BlockDevice> {
        for d in list {
            if d.path == path {
                return Some(d);
            }
            if let Some(x) = find(d.children, path) {
                return Some(x);
            }
        }
        None
    }
    if !path.starts_with("/dev/") || path.contains("..") {
        return Err(AppError::InvalidInput("not a device path".into()));
    }
    find(drives()?, path).ok_or_else(|| AppError::InvalidInput(format!("{path} is not a known block device")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Smart {
    pub device: String,
    pub passed: Option<bool>,
    pub model: Option<String>,
    pub serial: Option<String>,
    pub firmware: Option<String>,
    pub temperature: Option<i64>,
    pub power_on_hours: Option<u64>,
    pub power_cycles: Option<u64>,
    /// NVMe "percentage used" of rated endurance.
    pub percentage_used: Option<u64>,
    pub available_spare: Option<u64>,
    pub media_errors: Option<u64>,
    pub reallocated_sectors: Option<u64>,
    pub pending_sectors: Option<u64>,
    pub data_written_bytes: Option<u64>,
    pub messages: Vec<String>,
}

pub fn smart(device: &str) -> AppResult<Smart> {
    let d = known_device(device)?;
    if d.kind != "disk" {
        return Err(AppError::InvalidInput("SMART is read from whole disks, not partitions".into()));
    }
    // smartctl needs root for raw device access; Polkit asks for the password.
    let o = exec::run("pkexec", &[exec_path("smartctl")?.as_str(), "-j", "-a", device], exec::LONG)?;
    if o.status == Some(126) || o.status == Some(127) {
        return Err(AppError::Other("Authorization was cancelled.".into()));
    }
    // smartctl uses bit flags in its exit status even on success; trust the JSON instead.
    let v: Value = serde_json::from_str(&o.stdout).map_err(|_| AppError::Other(o.stderr.trim().to_string()))?;
    let attr = |id: u64| v["ata_smart_attributes"]["table"].as_array().and_then(|t| t.iter().find(|a| a["id"].as_u64() == Some(id))).and_then(|a| a["raw"]["value"].as_u64());
    let nv = &v["nvme_smart_health_information_log"];
    Ok(Smart {
        device: device.into(),
        passed: v["smart_status"]["passed"].as_bool(),
        model: v["model_name"].as_str().map(String::from),
        serial: v["serial_number"].as_str().map(String::from),
        firmware: v["firmware_version"].as_str().map(String::from),
        temperature: v["temperature"]["current"].as_i64(),
        power_on_hours: v["power_on_time"]["hours"].as_u64(),
        power_cycles: v["power_cycle_count"].as_u64(),
        percentage_used: nv["percentage_used"].as_u64(),
        available_spare: nv["available_spare"].as_u64(),
        media_errors: nv["media_errors"].as_u64(),
        reallocated_sectors: attr(5),
        pending_sectors: attr(197),
        // NVMe counts data units of 512,000 bytes.
        data_written_bytes: nv["data_units_written"].as_u64().map(|u| u * 512_000).or_else(|| attr(241).map(|lbas| lbas * 512)),
        messages: v["smartctl"]["messages"].as_array().map(|a| a.iter().filter_map(|m| m["string"].as_str().map(String::from)).collect()).unwrap_or_default(),
    })
}

fn exec_path(p: &str) -> AppResult<String> {
    crate::environment::which(p).map(|x| x.to_string_lossy().into_owned()).ok_or_else(|| AppError::Unsupported(format!("`{p}` is not installed. Install it with: sudo apt install smartmontools")))
}

/// Mount, unmount or power off through udisks, which applies its own Polkit rules
/// (removable drives usually need no password).
pub fn udisks(action: &str, device: &str) -> AppResult<String> {
    known_device(device)?;
    let args: &[&str] = match action {
        "mount" => &["mount", "-b", device],
        "unmount" => &["unmount", "-b", device],
        "power-off" => &["power-off", "-b", device],
        _ => return Err(AppError::InvalidInput("unknown action".into())),
    };
    let o = exec::run("udisksctl", args, exec::LONG)?;
    if o.ok() {
        Ok(o.stdout.trim().to_string())
    } else {
        Err(AppError::Other(o.stderr.trim().trim_start_matches("Error ").to_string()))
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BusyProcess {
    pub pid: u32,
    pub name: String,
    /// The file or folder under the mount that it holds.
    pub path: String,
}

/// Processes keeping a mount busy: an open file, a working folder or a mapped file under it.
/// Read from /proc, so only processes Deck may inspect (your own) are seen.
pub fn busy(mount: &str) -> AppResult<Vec<BusyProcess>> {
    let root = Path::new(mount);
    if !root.is_absolute() || root == Path::new("/") || mount.contains("..") {
        return Err(AppError::InvalidInput("not a mount point".into()));
    }
    let mut out = Vec::new();
    for entry in fs::read_dir("/proc")?.flatten() {
        let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
        let base = entry.path();
        let link = |p: PathBuf| fs::read_link(p).ok().filter(|t| t.starts_with(root));
        let mut hit = ["cwd", "exe", "root"].into_iter().find_map(|l| link(base.join(l)));
        if hit.is_none() {
            hit = fs::read_dir(base.join("fd")).ok().and_then(|fds| fds.flatten().find_map(|fd| link(fd.path())));
        }
        if hit.is_none() {
            // Mapped files (a library or a video being played) keep the mount busy too.
            hit = fs::read_to_string(base.join("maps"))
                .ok()
                .and_then(|m| m.lines().filter_map(|l| l.find('/').map(|i| PathBuf::from(&l[i..]))).find(|p| p.starts_with(root)));
        }
        if let Some(path) = hit {
            let name = if pid == std::process::id() {
                "Deck".to_string()
            } else {
                fs::read_to_string(base.join("comm")).map(|c| c.trim().to_string()).unwrap_or_else(|_| pid.to_string())
            };
            out.push(BusyProcess { pid, name, path: path.to_string_lossy().into_owned() });
        }
    }
    Ok(out)
}

/// Format a partition. Only unmounted partitions on removable or USB drives are allowed, so
/// the system disk can never be formatted from Deck.
pub fn format(device: &str, fs_type: &str, label: &str) -> AppResult<()> {
    let target = known_device(device)?;
    if target.kind != "part" {
        return Err(AppError::InvalidInput("choose a partition, not a whole disk".into()));
    }
    if !target.mountpoints.is_empty() {
        return Err(AppError::InvalidInput("unmount the partition first".into()));
    }
    let parent = drives()?.into_iter().find(|d| d.children.iter().any(|c| c.path == device)).ok_or_else(|| AppError::InvalidInput("parent disk not found".into()))?;
    if !(parent.removable || parent.transport.as_deref() == Some("usb")) {
        return Err(AppError::InvalidInput("Deck only formats removable or USB drives. Use GParted for internal disks.".into()));
    }
    if label.len() > 11 || label.chars().any(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-' && c != ' ') {
        return Err(AppError::InvalidInput("label: up to 11 letters, digits, spaces, _ or -".into()));
    }
    let (prog, mut args, label_flag): (&str, Vec<&str>, &str) = match fs_type {
        "ext4" => ("mkfs.ext4", vec!["-F"], "-L"),
        "vfat" => ("mkfs.vfat", vec!["-F", "32"], "-n"),
        "exfat" => ("mkfs.exfat", vec![], "-L"),
        _ => return Err(AppError::InvalidInput("choose ext4, FAT32 or exFAT".into())),
    };
    if !label.is_empty() {
        args.extend([label_flag, label]);
    }
    args.push(device);
    exec::privileged(prog, &args, exec::VERY_LONG)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Benchmark

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Benchmark {
    pub directory: String,
    pub size: u64,
    pub write_bps: f64,
    pub read_bps: f64,
    pub read_cached: bool,
}

/// Sequential write (with fsync) and read of a temporary 256 MiB file in `dir`.
pub fn benchmark(dir: &str) -> AppResult<Benchmark> {
    const SIZE: u64 = 256 * 1024 * 1024;
    let dir = checked(dir)?;
    let free = fs2_free(&dir)?;
    if free < SIZE * 2 {
        return Err(AppError::InvalidInput("not enough free space for a 256 MiB test file".into()));
    }
    let file = dir.join(format!(".deck-benchmark-{}", std::process::id()));
    let result = (|| -> AppResult<Benchmark> {
        let chunk = vec![0xA5u8; 4 * 1024 * 1024];
        let t = Instant::now();
        let mut f = File::create(&file)?;
        for _ in 0..(SIZE / chunk.len() as u64) {
            f.write_all(&chunk)?;
        }
        f.sync_all()?;
        let write = SIZE as f64 / t.elapsed().as_secs_f64();
        // Ask the kernel to drop the file from the page cache so the read hits the disk.
        let dropped = unsafe { libc::posix_fadvise(f.as_raw_fd(), 0, 0, libc::POSIX_FADV_DONTNEED) } == 0;
        drop(f);
        let mut buf = vec![0u8; 4 * 1024 * 1024];
        let t = Instant::now();
        let mut r = File::open(&file)?;
        while r.read(&mut buf)? > 0 {}
        let read = SIZE as f64 / t.elapsed().as_secs_f64();
        Ok(Benchmark { directory: dir.to_string_lossy().into_owned(), size: SIZE, write_bps: write, read_bps: read, read_cached: !dropped })
    })();
    let _ = fs::remove_file(&file);
    result
}

fn fs2_free(dir: &Path) -> AppResult<u64> {
    let c = std::ffi::CString::new(dir.as_os_str().as_encoded_bytes()).map_err(|_| AppError::InvalidInput("bad path".into()))?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(st.f_bavail as u64 * st.f_frsize as u64)
}

// ---------------------------------------------------------------------------------------------
// Analysis

static GEN: AtomicU64 = AtomicU64::new(0);

// Live progress of the running scan, polled by the page every few hundred milliseconds.
static P_PHASE: AtomicU8 = AtomicU8::new(0);
static P_ITEMS: AtomicU64 = AtomicU64::new(0);
static P_BYTES: AtomicU64 = AtomicU64::new(0);
static P_DONE: AtomicU64 = AtomicU64::new(0);
static P_TOTAL: AtomicU64 = AtomicU64::new(0);
static P_CURRENT: Mutex<String> = Mutex::new(String::new());

const PHASE_LISTING: u8 = 1;
const PHASE_COMPARING: u8 = 2;

fn progress_start(phase: u8) {
    P_PHASE.store(phase, Ordering::Relaxed);
    for a in [&P_ITEMS, &P_BYTES, &P_DONE, &P_TOTAL] {
        a.store(0, Ordering::Relaxed);
    }
    P_CURRENT.lock().unwrap().clear();
}

fn progress_at(p: &Path) {
    let mut c = P_CURRENT.lock().unwrap();
    c.clear();
    c.push_str(&p.to_string_lossy());
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// "listing" while walking folders, "comparing" while hashing duplicate candidates.
    pub phase: &'static str,
    /// Files (or, for empty folders, folders) looked at so far.
    pub items: u64,
    pub bytes: u64,
    pub done: u64,
    pub total: u64,
    pub current: String,
}

pub fn progress() -> Progress {
    Progress {
        phase: if P_PHASE.load(Ordering::Relaxed) == PHASE_COMPARING { "comparing" } else { "listing" },
        items: P_ITEMS.load(Ordering::Relaxed),
        bytes: P_BYTES.load(Ordering::Relaxed),
        done: P_DONE.load(Ordering::Relaxed),
        total: P_TOTAL.load(Ordering::Relaxed),
        current: P_CURRENT.lock().unwrap().clone(),
    }
}

pub fn cancel() {
    GEN.fetch_add(1, Ordering::SeqCst);
}

fn skip(p: &Path) -> bool {
    matches!(p.to_str(), Some("/proc" | "/sys" | "/dev" | "/run" | "/snap"))
}

/// Walk files under `root` (not following symlinks, staying on one filesystem).
fn walk(root: &Path, gen: u64, mut f: impl FnMut(&Path, &fs::Metadata)) -> bool {
    use std::os::unix::fs::MetadataExt;
    let dev = fs::metadata(root).map(|m| m.dev()).unwrap_or(0);
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if GEN.load(Ordering::Relaxed) != gen {
            return false;
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        progress_at(&dir);
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            let p = e.path();
            if m.is_dir() {
                if m.dev() == dev && !skip(&p) {
                    stack.push(p);
                }
            } else if m.is_file() {
                P_ITEMS.fetch_add(1, Ordering::Relaxed);
                P_BYTES.fetch_add(m.len(), Ordering::Relaxed);
                f(&p, &m);
            }
        }
    }
    true
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeNode {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub files: u64,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Analysis {
    pub path: String,
    pub total: u64,
    pub children: Vec<SizeNode>,
    pub cancelled: bool,
}

pub fn analyze(path: &str) -> AppResult<Analysis> {
    let root = checked(path)?;
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    progress_start(PHASE_LISTING);
    let mut children = Vec::new();
    let mut cancelled = false;
    for e in fs::read_dir(&root)?.flatten() {
        let Ok(m) = fs::symlink_metadata(e.path()) else { continue };
        let p = e.path();
        let (size, files) = if m.is_dir() && !skip(&p) {
            let (mut s, mut n) = (0u64, 0u64);
            if !walk(&p, gen, |_, m| {
                s += m.len();
                n += 1;
            }) {
                cancelled = true;
            }
            (s, n)
        } else {
            (m.len(), 1)
        };
        children.push(SizeNode { name: e.file_name().to_string_lossy().into_owned(), path: p.to_string_lossy().into_owned(), size, files, is_dir: m.is_dir() });
        if cancelled {
            break;
        }
    }
    children.sort_by(|a, b| b.size.cmp(&a.size));
    Ok(Analysis { path: root.to_string_lossy().into_owned(), total: children.iter().map(|c| c.size).sum(), children, cancelled })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFile {
    pub path: String,
    pub size: u64,
    pub modified: Option<i64>,
}

fn found(p: &Path, m: &fs::Metadata) -> FoundFile {
    FoundFile { path: p.to_string_lossy().into_owned(), size: m.len(), modified: m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64) }
}

pub fn large_files(root: &str, min_bytes: u64) -> AppResult<(Vec<FoundFile>, bool)> {
    let root = checked(root)?;
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    progress_start(PHASE_LISTING);
    let mut out = Vec::new();
    let done = walk(&root, gen, |p, m| {
        if m.len() >= min_bytes {
            out.push(found(p, m));
        }
    });
    out.sort_by(|a, b| b.size.cmp(&a.size));
    out.truncate(300);
    Ok((out, !done))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub size: u64,
    pub hash: String,
    pub files: Vec<FoundFile>,
}

fn hash_file(p: &Path, limit: Option<u64>) -> Option<String> {
    let mut f = File::open(p).ok()?;
    let mut h = sha2::Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut left = limit.unwrap_or(u64::MAX);
    while left > 0 {
        let want = buf.len().min(left as usize);
        let n = f.read(&mut buf[..want]).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        left -= n as u64;
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Same size, then same first 64 KiB, then same full SHA-256: only exact copies are reported.
pub fn duplicates(root: &str, min_bytes: u64) -> AppResult<(Vec<DuplicateGroup>, bool)> {
    let root = checked(root)?;
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    progress_start(PHASE_LISTING);
    let mut by_size: HashMap<u64, Vec<FoundFile>> = HashMap::new();
    let done = walk(&root, gen, |p, m| {
        if m.len() >= min_bytes {
            by_size.entry(m.len()).or_default().push(found(p, m));
        }
    });
    let mut groups = Vec::new();
    let candidates: Vec<(u64, Vec<FoundFile>)> = by_size.into_iter().filter(|(_, v)| v.len() > 1).collect();
    P_TOTAL.store(candidates.iter().map(|(_, v)| v.len() as u64).sum(), Ordering::Relaxed);
    P_PHASE.store(PHASE_COMPARING, Ordering::Relaxed);
    for (size, files) in candidates {
        if GEN.load(Ordering::Relaxed) != gen {
            return Ok((groups, true));
        }
        let mut by_head: HashMap<String, Vec<FoundFile>> = HashMap::new();
        for f in files {
            P_DONE.fetch_add(1, Ordering::Relaxed);
            progress_at(Path::new(&f.path));
            if let Some(h) = hash_file(Path::new(&f.path), Some(65536)) {
                by_head.entry(h).or_default().push(f);
            }
        }
        for (_, cands) in by_head.into_iter().filter(|(_, v)| v.len() > 1) {
            let mut by_full: HashMap<String, Vec<FoundFile>> = HashMap::new();
            for f in cands {
                if let Some(h) = hash_file(Path::new(&f.path), None) {
                    by_full.entry(h).or_default().push(f);
                }
            }
            groups.extend(by_full.into_iter().filter(|(_, v)| v.len() > 1).map(|(hash, files)| DuplicateGroup { size, hash, files }));
        }
    }
    groups.sort_by(|a, b| (b.size * (b.files.len() as u64 - 1)).cmp(&(a.size * (a.files.len() as u64 - 1))));
    groups.truncate(500);
    Ok((groups, !done))
}

pub fn empty_folders(root: &str) -> AppResult<(Vec<String>, bool)> {
    let root = checked(root)?;
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    progress_start(PHASE_LISTING);
    let mut out = Vec::new();
    let mut stack: Vec<PathBuf> = vec![root];
    while let Some(dir) = stack.pop() {
        if GEN.load(Ordering::Relaxed) != gen {
            return Ok((out, true));
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        P_ITEMS.fetch_add(1, Ordering::Relaxed);
        progress_at(&dir);
        let mut any = false;
        for e in rd.flatten() {
            any = true;
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !skip(&e.path()) {
                stack.push(e.path());
            }
        }
        if !any {
            out.push(dir.to_string_lossy().into_owned());
        }
        if out.len() >= 2000 {
            break;
        }
    }
    out.sort();
    Ok((out, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn busy_finds_a_process_holding_a_file_open() {
        let dir = std::env::temp_dir().join(format!("deck-busy-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let _held = File::create(dir.join("open.txt")).unwrap();
        let found = busy(dir.to_str().unwrap()).unwrap();
        assert!(found.iter().any(|p| p.pid == std::process::id() && p.path.ends_with("open.txt")));
        assert!(busy("/").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn finds_duplicates_and_empty() {
        let base = std::env::temp_dir().join(format!("deck-storage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("a/empty")).unwrap();
        fs::write(base.join("a/x.bin"), vec![7u8; 5000]).unwrap();
        fs::write(base.join("y.bin"), vec![7u8; 5000]).unwrap();
        fs::write(base.join("z.bin"), vec![8u8; 5000]).unwrap();
        let b = base.to_string_lossy().into_owned();
        let (groups, _) = duplicates(&b, 1).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].files.len(), 2);
        let (empty, _) = empty_folders(&b).unwrap();
        assert!(empty.iter().any(|e| e.ends_with("a/empty")));
        let a = analyze(&b).unwrap();
        assert_eq!(a.total, 15000);
        let (large, _) = large_files(&b, 4000).unwrap();
        assert_eq!(large.len(), 3);
        fs::remove_dir_all(&base).unwrap();
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn storage_drives() -> AppResult<Vec<BlockDevice>> {
    blocking(drives).await
}

#[tauri::command]
pub async fn storage_smart(app: AppHandle, device: String) -> AppResult<Smart> {
    let target = device.clone();
    let r = blocking(move || smart(&device)).await;
    record_in(&app, "storage", "read SMART", &target, &r);
    r
}

#[tauri::command]
pub async fn storage_udisks(app: AppHandle, action: String, device: String) -> AppResult<String> {
    let (a, target) = (action.clone(), device.clone());
    let r = blocking(move || udisks(&action, &device)).await;
    record_in(&app, "storage", &a, &target, &r);
    r
}

#[tauri::command]
pub async fn storage_busy(mount: String) -> AppResult<Vec<BusyProcess>> {
    blocking(move || busy(&mount)).await
}

#[tauri::command]
pub async fn storage_format(app: AppHandle, device: String, fs_type: String, label: String) -> AppResult<()> {
    let target = format!("{device} as {fs_type} \"{label}\"");
    let r = blocking(move || format(&device, &fs_type, &label)).await;
    record_in(&app, "storage", "format", &target, &r);
    r
}

#[tauri::command]
pub async fn storage_benchmark(dir: String) -> AppResult<Benchmark> {
    blocking(move || benchmark(&dir)).await
}

#[tauri::command]
pub async fn storage_analyze(path: String) -> AppResult<Analysis> {
    blocking(move || analyze(&path)).await
}

#[derive(Serialize)]
pub struct Scan<T: Serialize> {
    items: T,
    cancelled: bool,
}

#[tauri::command]
pub async fn storage_large_files(root: String, min_bytes: u64) -> AppResult<Scan<Vec<FoundFile>>> {
    blocking(move || large_files(&root, min_bytes).map(|(items, cancelled)| Scan { items, cancelled })).await
}

#[tauri::command]
pub async fn storage_duplicates(root: String, min_bytes: u64) -> AppResult<Scan<Vec<DuplicateGroup>>> {
    blocking(move || duplicates(&root, min_bytes).map(|(items, cancelled)| Scan { items, cancelled })).await
}

#[tauri::command]
pub async fn storage_empty_folders(root: String) -> AppResult<Scan<Vec<String>>> {
    blocking(move || empty_folders(&root).map(|(items, cancelled)| Scan { items, cancelled })).await
}

#[tauri::command]
pub fn storage_progress() -> Progress {
    progress()
}

#[tauri::command]
pub fn storage_cancel() {
    cancel();
}

/// Remove empty folders the user selected. Each must still be empty.
#[tauri::command]
pub async fn storage_remove_empty(app: AppHandle, paths: Vec<String>) -> AppResult<usize> {
    let target = crate::commands::summary(&paths);
    let r = blocking(move || {
        let mut n = 0;
        for p in &paths {
            let p = checked(p)?;
            if fs::read_dir(&p)?.next().is_none() && fs::remove_dir(&p).is_ok() {
                n += 1;
            }
        }
        Ok(n)
    })
    .await;
    record_in(&app, "storage", "remove empty folders", &target, &r);
    r
}
