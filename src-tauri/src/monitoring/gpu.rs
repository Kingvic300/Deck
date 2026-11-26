//! GPUs from /sys/class/drm. What can be read depends on the driver:
//! amdgpu reports busy %, VRAM and temperature; i915/xe report current and max frequency;
//! NVIDIA's proprietary driver exposes nothing in sysfs, so `nvidia-smi` is used when present.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::sysfs::{list_dir, read_i64, read_trim, read_u64};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub card: String,
    pub name: String,
    pub vendor: String,
    pub driver: Option<String>,
    pub pci_slot: Option<String>,
    pub busy_percent: Option<f64>,
    pub vram_used: Option<u64>,
    pub vram_total: Option<u64>,
    pub freq_mhz: Option<u64>,
    pub max_freq_mhz: Option<u64>,
    pub temperature: Option<f64>,
    pub power_watts: Option<f64>,
}

/// Static facts found once at startup; readings are refreshed every sample.
#[derive(Debug, Clone)]
pub struct GpuDevice {
    card: PathBuf,
    name: String,
    vendor: String,
    driver: Option<String>,
    slot: Option<String>,
}

fn vendor_name(id: &str) -> &'static str {
    match id {
        "0x8086" => "Intel",
        "0x1002" => "AMD",
        "0x10de" => "NVIDIA",
        "0x1af4" => "Virtio",
        "0x15ad" => "VMware",
        _ => "Unknown",
    }
}

/// Human name from `lspci -mm -s <slot>` (device column), falling back to the vendor.
fn device_name(slot: Option<&str>, vendor: &str) -> String {
    if let Some(slot) = slot {
        if let Ok(o) = crate::exec::run("lspci", &["-mm", "-s", slot], Duration::from_secs(3)) {
            // Fields are quoted: slot "class" "vendor" "device" …
            let fields: Vec<&str> = o.stdout.split('"').filter(|s| !s.trim().is_empty()).collect();
            if let Some(dev) = fields.get(3) {
                return format!("{vendor} {}", dev.trim());
            }
        }
    }
    format!("{vendor} GPU")
}

pub fn discover() -> Vec<GpuDevice> {
    list_dir("/sys/class/drm")
        .into_iter()
        .filter(|p| {
            let n = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            n.starts_with("card") && !n.contains('-')
        })
        .filter_map(|card| {
            let dev = card.join("device");
            let vendor = vendor_name(&read_trim(dev.join("vendor"))?).to_string();
            let driver = std::fs::read_link(dev.join("driver")).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
            let slot = std::fs::canonicalize(&dev).ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
            Some(GpuDevice { name: device_name(slot.as_deref(), &vendor), card, vendor, driver, slot })
        })
        .collect()
}

fn hwmon(dev: &Path) -> Option<PathBuf> {
    list_dir(dev.join("hwmon")).into_iter().next()
}

pub fn read(devices: &[GpuDevice], nvidia: bool) -> Vec<Gpu> {
    let mut out: Vec<Gpu> = devices
        .iter()
        .map(|d| {
            let dev = d.card.join("device");
            let hw = hwmon(&dev);
            Gpu {
                card: d.card.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                name: d.name.clone(),
                vendor: d.vendor.clone(),
                driver: d.driver.clone(),
                pci_slot: d.slot.clone(),
                busy_percent: read_u64(dev.join("gpu_busy_percent")).map(|v| v as f64),
                vram_used: read_u64(dev.join("mem_info_vram_used")),
                vram_total: read_u64(dev.join("mem_info_vram_total")),
                freq_mhz: read_u64(d.card.join("gt_act_freq_mhz")).or_else(|| read_u64(d.card.join("gt_cur_freq_mhz"))),
                max_freq_mhz: read_u64(d.card.join("gt_max_freq_mhz")),
                temperature: hw.as_ref().and_then(|h| read_i64(h.join("temp1_input"))).map(|v| v as f64 / 1000.0),
                power_watts: hw.as_ref().and_then(|h| read_u64(h.join("power1_average")).or_else(|| read_u64(h.join("power1_input")))).map(|v| v as f64 / 1e6),
            }
        })
        .collect();
    if nvidia {
        merge_nvidia(&mut out);
    }
    out
}

/// Fill NVIDIA readings from nvidia-smi (one call for all cards).
fn merge_nvidia(gpus: &mut Vec<Gpu>) {
    let Ok(o) = crate::exec::run(
        "nvidia-smi",
        &["--query-gpu=pci.bus_id,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.gr,clocks.max.gr", "--format=csv,noheader,nounits"],
        Duration::from_secs(3),
    ) else {
        return;
    };
    for line in o.stdout.lines() {
        let f: Vec<&str> = line.split(',').map(str::trim).collect();
        if f.len() < 9 {
            continue;
        }
        let num = |s: &str| s.parse::<f64>().ok();
        // nvidia-smi prints 00000000:01:00.0; sysfs uses 0000:01:00.0.
        let bus = f[0].to_lowercase();
        let slot = bus.get(bus.len().saturating_sub(12)..).unwrap_or(&bus).to_string();
        let g = match gpus.iter_mut().find(|g| g.pci_slot.as_deref() == Some(slot.as_str())) {
            Some(g) => g,
            None => {
                gpus.push(Gpu { card: slot.clone(), name: String::new(), vendor: "NVIDIA".into(), driver: Some("nvidia".into()), pci_slot: Some(slot), busy_percent: None, vram_used: None, vram_total: None, freq_mhz: None, max_freq_mhz: None, temperature: None, power_watts: None });
                gpus.last_mut().unwrap()
            }
        };
        g.name = f[1].to_string();
        g.busy_percent = num(f[2]);
        g.vram_used = num(f[3]).map(|m| (m * 1048576.0) as u64);
        g.vram_total = num(f[4]).map(|m| (m * 1048576.0) as u64);
        g.temperature = num(f[5]);
        g.power_watts = num(f[6]);
        g.freq_mhz = num(f[7]).map(|v| v as u64);
        g.max_freq_mhz = num(f[8]).map(|v| v as u64);
    }
}
