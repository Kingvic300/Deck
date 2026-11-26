//! Temperatures, fans and batteries from sysfs (hwmon, thermal and power_supply classes).
//! Every value is optional because sensor support varies widely between machines.

use serde::Serialize;

use crate::sysfs::{list_dir, read_i64, read_trim, read_u64};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Temperature {
    /// Chip that reports the reading, e.g. "coretemp", "k10temp", "nvme", "acpitz".
    pub chip: String,
    pub label: String,
    pub celsius: f64,
    pub high: Option<f64>,
    pub critical: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fan {
    pub chip: String,
    pub label: String,
    pub rpm: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    pub name: String,
    pub model: Option<String>,
    pub manufacturer: Option<String>,
    pub technology: Option<String>,
    /// "Charging", "Discharging", "Full", "Not charging" or "Unknown", as the kernel reports it.
    pub status: String,
    pub percent: Option<f64>,
    /// Positive while charging, negative while discharging.
    pub power_watts: Option<f64>,
    pub energy_now_wh: Option<f64>,
    pub energy_full_wh: Option<f64>,
    pub energy_full_design_wh: Option<f64>,
    /// energy_full / energy_full_design, as a percentage.
    pub health_percent: Option<f64>,
    pub cycle_count: Option<u64>,
    pub ac_online: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sensors {
    pub temperatures: Vec<Temperature>,
    pub fans: Vec<Fan>,
}

fn milli(v: Option<i64>) -> Option<f64> {
    v.map(|x| x as f64 / 1000.0)
}

pub fn read_sensors() -> Sensors {
    let mut out = Sensors::default();
    for hw in list_dir("/sys/class/hwmon") {
        let chip = read_trim(hw.join("name")).unwrap_or_else(|| "hwmon".into());
        for f in list_dir(&hw) {
            let Some(file) = f.file_name().map(|n| n.to_string_lossy().into_owned()) else { continue };
            if let Some(idx) = file.strip_prefix("temp").and_then(|s| s.strip_suffix("_input")) {
                let Some(c) = milli(read_i64(&f)) else { continue };
                // Disconnected inputs often report absurd values.
                if !(-40.0..=150.0).contains(&c) {
                    continue;
                }
                out.temperatures.push(Temperature {
                    chip: chip.clone(),
                    label: read_trim(hw.join(format!("temp{idx}_label"))).unwrap_or_else(|| format!("temp{idx}")),
                    celsius: c,
                    high: milli(read_i64(hw.join(format!("temp{idx}_max")))).filter(|v| *v > 0.0),
                    critical: milli(read_i64(hw.join(format!("temp{idx}_crit")))).filter(|v| *v > 0.0),
                });
            } else if let Some(idx) = file.strip_prefix("fan").and_then(|s| s.strip_suffix("_input")) {
                if let Some(rpm) = read_u64(&f) {
                    out.fans.push(Fan {
                        chip: chip.clone(),
                        label: read_trim(hw.join(format!("fan{idx}_label"))).unwrap_or_else(|| format!("fan{idx}")),
                        rpm,
                    });
                }
            }
        }
    }
    // Some machines expose temperatures only through thermal zones.
    if out.temperatures.is_empty() {
        for z in list_dir("/sys/class/thermal") {
            if !z.file_name().is_some_and(|n| n.to_string_lossy().starts_with("thermal_zone")) {
                continue;
            }
            if let Some(c) = milli(read_i64(z.join("temp"))) {
                out.temperatures.push(Temperature {
                    chip: "thermal".into(),
                    label: read_trim(z.join("type")).unwrap_or_else(|| "zone".into()),
                    celsius: c,
                    high: None,
                    critical: None,
                });
            }
        }
    }
    out
}

/// Hottest CPU package/die reading, used for the dashboard and health checks.
pub fn cpu_temperature(s: &Sensors) -> Option<f64> {
    let cpu_chips = ["coretemp", "k10temp", "zenpower", "cpu_thermal", "acpitz", "thermal"];
    s.temperatures
        .iter()
        .filter(|t| cpu_chips.contains(&t.chip.as_str()) || t.label.to_lowercase().contains("package"))
        .map(|t| t.celsius)
        .fold(None, |acc: Option<f64>, c| Some(acc.map_or(c, |a| a.max(c))))
}

pub fn read_batteries() -> Vec<Battery> {
    let supplies = list_dir("/sys/class/power_supply");
    let ac_online = supplies
        .iter()
        .find(|p| read_trim(p.join("type")).as_deref() == Some("Mains"))
        .and_then(|p| read_u64(p.join("online")))
        .map(|v| v == 1);
    supplies
        .iter()
        .filter(|p| read_trim(p.join("type")).as_deref() == Some("Battery"))
        // Peripheral batteries (mice, headsets) report scope=Device.
        .filter(|p| read_trim(p.join("scope")).as_deref() != Some("Device"))
        .map(|p| {
            let micro = |f: &str| read_u64(p.join(f)).map(|v| v as f64 / 1e6);
            let voltage = micro("voltage_now");
            // Batteries report either energy (µWh) or charge (µAh); convert charge using voltage.
            let to_wh = |e: &str, c: &str| micro(e).or_else(|| Some(micro(c)? * micro("voltage_min_design").or(voltage)?));
            let now = to_wh("energy_now", "charge_now");
            let full = to_wh("energy_full", "charge_full");
            let design = to_wh("energy_full_design", "charge_full_design");
            let status = read_trim(p.join("status")).unwrap_or_else(|| "Unknown".into());
            let power = micro("power_now").or_else(|| Some(micro("current_now")? * voltage?)).filter(|w| *w > 0.0);
            let signed = power.map(|w| if status == "Discharging" { -w } else { w });
            Battery {
                name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                model: read_trim(p.join("model_name")),
                manufacturer: read_trim(p.join("manufacturer")),
                technology: read_trim(p.join("technology")),
                percent: read_u64(p.join("capacity")).map(|v| v as f64).or_else(|| Some(now? / full? * 100.0)),
                power_watts: signed,
                energy_now_wh: now,
                energy_full_wh: full,
                energy_full_design_wh: design,
                health_percent: match (full, design) {
                    (Some(f), Some(d)) if d > 0.0 => Some(f / d * 100.0),
                    _ => None,
                },
                cycle_count: read_u64(p.join("cycle_count")).filter(|c| *c > 0),
                status,
                ac_online,
            }
        })
        .collect()
}
