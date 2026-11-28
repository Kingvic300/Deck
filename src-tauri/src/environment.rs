//! Detects the Linux environment Deck is running on: distribution, desktop environment,
//! kernel, package managers, installed utilities and hardware capabilities. Modules use this
//! to decide which features to offer, so nothing is assumed from the distribution name alone.

use std::env;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::sysfs::{list_dir, parse_kv, read_trim};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Distro {
    pub id: String,
    pub id_like: Vec<String>,
    pub name: String,
    pub pretty_name: String,
    pub version: Option<String>,
    pub family: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Desktop {
    /// Normalized: "xfce", "gnome", "kde", "other" or "unknown".
    pub kind: String,
    /// Raw value of XDG_CURRENT_DESKTOP.
    pub raw: Option<String>,
    pub session_type: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    pub purpose: String,
    pub path: Option<String>,
    /// Debian package that provides the tool, used for install hints.
    pub package: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub systemd: bool,
    pub battery: bool,
    pub hwmon_sensors: usize,
    pub thermal_zones: usize,
    pub cpufreq: bool,
    pub pressure_stall: bool,
    pub polkit: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub hostname: Option<String>,
    pub username: Option<String>,
    pub home: Option<String>,
    pub shell: Option<String>,
    pub kernel: Option<String>,
    pub arch: String,
    pub distro: Distro,
    pub desktop: Desktop,
    pub package_managers: Vec<Tool>,
    pub tools: Vec<Tool>,
    pub capabilities: Capabilities,
}

/// Look a program up on PATH without spawning a shell.
pub fn which(name: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;
    // Desktop launchers sometimes start apps with a short PATH; also check the usual sbin dirs.
    let extra = ["/usr/local/sbin", "/usr/sbin", "/sbin"].map(PathBuf::from);
    env::split_paths(&path).chain(extra).map(|d| d.join(name)).find(|p| is_executable(p))
}

fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn distro() -> Distro {
    let text = std::fs::read_to_string("/etc/os-release")
        .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
        .unwrap_or_default();
    let kv = parse_kv(&text);
    let get = |k: &str| kv.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
    let id = get("ID").unwrap_or_else(|| "linux".into());
    let id_like: Vec<String> = get("ID_LIKE").map(|s| s.split_whitespace().map(String::from).collect()).unwrap_or_default();
    let all: Vec<&str> = std::iter::once(id.as_str()).chain(id_like.iter().map(String::as_str)).collect();
    let family = if all.iter().any(|i| matches!(*i, "debian" | "ubuntu")) {
        "debian"
    } else if all.iter().any(|i| matches!(*i, "fedora" | "rhel" | "centos")) {
        "fedora"
    } else if all.iter().any(|i| matches!(*i, "arch")) {
        "arch"
    } else if all.iter().any(|i| i.starts_with("opensuse") || *i == "suse") {
        "suse"
    } else {
        "unknown"
    };
    Distro {
        name: get("NAME").unwrap_or_else(|| "Linux".into()),
        pretty_name: get("PRETTY_NAME").or_else(|| get("NAME")).unwrap_or_else(|| "Linux".into()),
        version: get("VERSION_ID").or_else(|| get("VERSION")),
        family: family.into(),
        id,
        id_like,
    }
}

fn desktop() -> Desktop {
    let raw = env::var("XDG_CURRENT_DESKTOP").ok().or_else(|| env::var("DESKTOP_SESSION").ok());
    let lower = raw.clone().unwrap_or_default().to_lowercase();
    let kind = if lower.is_empty() {
        "unknown"
    } else if lower.contains("xfce") {
        "xfce"
    } else if lower.contains("gnome") || lower.contains("unity") || lower.contains("ubuntu") {
        "gnome"
    } else if lower.contains("kde") || lower.contains("plasma") {
        "kde"
    } else {
        "other"
    };
    Desktop { kind: kind.into(), raw, session_type: env::var("XDG_SESSION_TYPE").ok() }
}

const PACKAGE_MANAGERS: &[(&str, &str, Option<&str>)] = &[
    ("apt", "Debian packages", None),
    ("dpkg", "Debian package database", None),
    ("flatpak", "Flatpak applications", Some("flatpak")),
    ("snap", "Snap packages", Some("snapd")),
    ("dnf", "Fedora packages", None),
    ("pacman", "Arch packages", None),
    ("zypper", "openSUSE packages", None),
];

/// Utilities that later modules rely on, with the Debian package that provides each.
const TOOLS: &[(&str, &str, &str)] = &[
    ("systemctl", "Service management", "systemd"),
    ("journalctl", "System logs", "systemd"),
    ("pkexec", "Authorization for privileged actions", "pkexec"),
    ("lsblk", "Block devices", "util-linux"),
    ("smartctl", "Disk health (SMART)", "smartmontools"),
    ("udisksctl", "Mount and eject drives", "udisks2"),
    ("sensors", "Hardware sensors", "lm-sensors"),
    ("nmcli", "Network configuration", "network-manager"),
    ("ip", "Network interfaces", "iproute2"),
    ("ss", "Sockets and ports", "iproute2"),
    ("ping", "Connectivity tests", "iputils-ping"),
    ("traceroute", "Route tracing", "traceroute"),
    ("bluetoothctl", "Bluetooth", "bluez"),
    ("ufw", "Firewall", "ufw"),
    ("powerprofilesctl", "Power profiles", "power-profiles-daemon"),
    ("tlp", "Laptop power management", "tlp"),
    ("lspci", "PCI devices", "pciutils"),
    ("lsusb", "USB devices", "usbutils"),
    ("git", "Version control", "git"),
    ("gh", "GitHub CLI", "gh"),
    ("docker", "Containers", "docker.io"),
    ("borg", "Backups (BorgBackup)", "borgbackup"),
    ("restic", "Backups (Restic)", "restic"),
    ("timeshift", "System snapshots", "timeshift"),
    ("xdg-open", "Open files with default apps", "xdg-utils"),
    ("pactl", "Sound devices and volume", "pulseaudio-utils"),
    ("fwupdmgr", "Firmware updates", "fwupd"),
    ("lpstat", "Printers (CUPS)", "cups-client"),
    ("lpadmin", "Adding printers (CUPS)", "cups"),
    ("timedatectl", "Date, time and time zone", "systemd"),
    ("localectl", "Language and keyboard", "systemd"),
    ("gio", "Network shares (SFTP, SMB)", "gvfs-backends"),
    ("xrandr", "Display settings and night light (X11)", "x11-xserver-utils"),
    ("findmnt", "Checking /etc/fstab", "util-linux"),
];

fn tool(name: &str, purpose: &str, package: Option<&str>) -> Tool {
    Tool {
        name: name.into(),
        purpose: purpose.into(),
        path: which(name).map(|p| p.display().to_string()),
        package: package.map(String::from),
    }
}

fn capabilities() -> Capabilities {
    let power = list_dir("/sys/class/power_supply");
    Capabilities {
        systemd: Path::new("/run/systemd/system").is_dir(),
        battery: power.iter().any(|p| read_trim(p.join("type")).as_deref() == Some("Battery")),
        hwmon_sensors: list_dir("/sys/class/hwmon").len(),
        thermal_zones: list_dir("/sys/class/thermal")
            .iter()
            .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("thermal_zone")))
            .count(),
        cpufreq: Path::new("/sys/devices/system/cpu/cpu0/cpufreq").is_dir(),
        pressure_stall: Path::new("/proc/pressure/memory").exists(),
        polkit: which("pkexec").is_some(),
    }
}

pub fn detect() -> Environment {
    Environment {
        hostname: sysinfo::System::host_name().ok(),
        username: env::var("USER").ok(),
        home: env::var("HOME").ok(),
        shell: env::var("SHELL").ok(),
        kernel: read_trim("/proc/sys/kernel/osrelease"),
        arch: sysinfo::System::cpu_arch(),
        distro: distro(),
        desktop: desktop(),
        package_managers: PACKAGE_MANAGERS.iter().map(|(n, p, pkg)| tool(n, p, *pkg)).filter(|t| t.path.is_some()).collect(),
        tools: TOOLS.iter().map(|(n, p, pkg)| tool(n, p, Some(pkg))).collect(),
        capabilities: capabilities(),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn detects_something() {
        let env = super::detect();
        assert!(!env.distro.id.is_empty());
        assert!(super::which("sh").is_some());
    }
}
