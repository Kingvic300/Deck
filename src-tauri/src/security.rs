//! Security and privacy: UFW firewall, an audit whose findings separate confirmed issues from
//! potential risks (each with the evidence it is based on), auth logs, SSH, app permissions,
//! and privacy tools (recent files, shell history, camera/microphone use).

use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;
use crate::sysfs::{list_dir, read_trim};

// ---------------------------------------------------------------------------------------------
// Firewall

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Firewall {
    pub ufw_installed: bool,
    /// From /etc/ufw/ufw.conf, readable without root.
    pub enabled: Option<bool>,
    pub other_tools: Vec<String>,
}

pub fn firewall() -> Firewall {
    let conf = fs::read_to_string("/etc/ufw/ufw.conf").ok();
    Firewall {
        ufw_installed: crate::environment::which("ufw").is_some(),
        enabled: conf.map(|c| c.lines().any(|l| l.trim().eq_ignore_ascii_case("ENABLED=yes"))),
        other_tools: ["firewalld", "nft", "iptables"].iter().filter(|t| crate::environment::which(t).is_some()).map(|t| t.to_string()).collect(),
    }
}

/// `ufw status verbose` and numbered rules need root; asked for on demand.
pub fn ufw_status() -> AppResult<String> {
    let verbose = exec::privileged("ufw", &["status", "verbose"], exec::LONG)?;
    let numbered = exec::privileged("ufw", &["status", "numbered"], exec::LONG).unwrap_or_default();
    Ok(format!("{verbose}\n{numbered}"))
}

fn checked_port(p: &str) -> AppResult<&str> {
    // 22, 8000:8100, 53/udp, ssh
    let ok = !p.is_empty() && p.len() < 40 && !p.starts_with('-') && p.chars().all(|c| c.is_ascii_alphanumeric() || ":/".contains(c));
    if ok {
        Ok(p)
    } else {
        Err(AppError::InvalidInput("enter a port like 22, 8000:8100/tcp or a service name like ssh".into()))
    }
}

fn checked_ip(s: &str) -> AppResult<&str> {
    let ok = !s.is_empty() && s.len() < 50 && s.chars().all(|c| c.is_ascii_hexdigit() || ".:/".contains(c));
    if ok {
        Ok(s)
    } else {
        Err(AppError::InvalidInput("enter an IP address or network like 192.168.1.0/24".into()))
    }
}

pub fn ufw_action(action: &str, port: Option<&str>, from: Option<&str>, number: Option<u32>) -> AppResult<String> {
    match action {
        "enable" => exec::privileged("ufw", &["--force", "enable"], exec::LONG),
        "disable" => exec::privileged("ufw", &["disable"], exec::LONG),
        "allow" | "deny" | "limit" => {
            let port = checked_port(port.unwrap_or(""))?;
            match from.filter(|f| !f.is_empty()) {
                Some(f) => {
                    let f = checked_ip(f)?;
                    let (p, proto) = port.split_once('/').map(|(a, b)| (a, Some(b))).unwrap_or((port, None));
                    let mut args = vec![action, "from", f, "to", "any", "port", p];
                    if let Some(pr) = proto {
                        args.extend(["proto", pr]);
                    }
                    exec::privileged("ufw", &args, exec::LONG)
                }
                None => exec::privileged("ufw", &[action, port], exec::LONG),
            }
        }
        "delete" => {
            let n = number.ok_or_else(|| AppError::InvalidInput("rule number missing".into()))?.to_string();
            exec::privileged("ufw", &["--force", "delete", &n], exec::LONG)
        }
        _ => Err(AppError::InvalidInput("unknown firewall action".into())),
    }
}

// ---------------------------------------------------------------------------------------------
// Audit

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub id: String,
    pub title: String,
    /// "issue" = confirmed misconfiguration, "risk" = potential risk that depends on how the
    /// machine is used, "ok" = checked and fine, "info" = context only.
    pub severity: &'static str,
    pub evidence: Vec<String>,
    pub cause: Option<String>,
    pub recommendation: Option<String>,
}

fn sysctl(name: &str) -> Option<String> {
    read_trim(format!("/proc/sys/{}", name.replace('.', "/")))
}

fn sshd_config() -> HashMap<String, String> {
    let mut m = HashMap::new();
    let mut files = vec![PathBuf::from("/etc/ssh/sshd_config")];
    files.extend(list_dir("/etc/ssh/sshd_config.d").into_iter().filter(|p| p.extension().is_some_and(|e| e == "conf")));
    // sshd uses the first value it sees, and Include'd files come first on Debian.
    files.rotate_left(1);
    for f in files {
        for l in fs::read_to_string(&f).unwrap_or_default().lines().map(str::trim) {
            if l.starts_with('#') || l.is_empty() || l.to_lowercase().starts_with("match ") {
                continue;
            }
            if let Some((k, v)) = l.split_once(char::is_whitespace) {
                m.entry(k.to_lowercase()).or_insert_with(|| v.trim().to_string());
            }
        }
    }
    m
}

/// SUID/SGID files and the package that owns each (unowned ones deserve a closer look).
pub fn suid_files() -> Vec<(String, Option<String>)> {
    let mut found = Vec::new();
    // /bin and /sbin are symlinks into /usr on merged-/usr systems; scan them only when real.
    let mut stack: Vec<PathBuf> = ["/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/local", "/opt", "/bin", "/sbin"]
        .iter()
        .map(PathBuf::from)
        .filter(|p| !fs::symlink_metadata(p).map(|m| m.file_type().is_symlink()).unwrap_or(true))
        .collect();
    let mut seen = std::collections::HashSet::new();
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(m) = fs::symlink_metadata(e.path()) else { continue };
            if m.is_dir() {
                stack.push(e.path());
            } else if m.is_file() && m.permissions().mode() & 0o6000 != 0 && seen.insert(m.ino()) {
                found.push(e.path().to_string_lossy().into_owned());
            }
        }
    }
    let owners: HashMap<String, String> = if found.is_empty() {
        HashMap::new()
    } else {
        let args: Vec<&str> = std::iter::once("-S").chain(found.iter().map(String::as_str)).collect();
        exec::run("dpkg", &args, exec::LONG)
            .map(|o| o.stdout.lines().filter_map(|l| l.split_once(": ").map(|(pkg, path)| (path.trim().to_string(), pkg.split(':').next().unwrap_or(pkg).to_string()))).collect())
            .unwrap_or_default()
    };
    let mut out: Vec<(String, Option<String>)> = found.into_iter().map(|p| {
        // dpkg may know the /bin path while we found /usr/bin (merged /usr).
        let o = owners.get(&p).or_else(|| owners.get(p.strip_prefix("/usr").unwrap_or(&p))).or_else(|| owners.get(&format!("/usr{p}"))).cloned();
        (p, o)
    }).collect();
    out.sort();
    out
}

fn world_writable(roots: &[&str], limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(m) = fs::symlink_metadata(e.path()) else { continue };
            let mode = m.permissions().mode();
            if m.file_type().is_symlink() {
                continue;
            }
            // World-writable without the sticky bit (sticky dirs like /tmp are fine).
            if mode & 0o002 != 0 && !(m.is_dir() && mode & 0o1000 != 0) {
                out.push(e.path().to_string_lossy().into_owned());
                if out.len() >= limit {
                    return out;
                }
            }
            if m.is_dir() {
                stack.push(e.path());
            }
        }
    }
    out
}

fn failed_logins() -> Option<Vec<String>> {
    let o = exec::run("journalctl", &["-q", "--no-pager", "--since=-7d", "-o", "short-iso", "SYSLOG_FACILITY=4", "SYSLOG_FACILITY=10"], exec::LONG).ok()?;
    if !o.ok() {
        return None;
    }
    let pats = ["authentication failure", "Failed password", "FAILED SU", "incorrect password", "Invalid user"];
    Some(o.stdout.lines().filter(|l| pats.iter().any(|p| l.contains(p))).map(String::from).collect())
}

pub fn audit() -> Vec<Finding> {
    let mut f: Vec<Finding> = Vec::new();
    let add = |f: &mut Vec<Finding>, id: &str, title: String, severity: &'static str, evidence: Vec<String>, cause: Option<&str>, rec: Option<&str>| {
        f.push(Finding { id: id.into(), title, severity, evidence, cause: cause.map(String::from), recommendation: rec.map(String::from) });
    };

    // Exposed services and firewall
    let socks = crate::sockets::all();
    let exposed: Vec<String> = socks
        .iter()
        .filter(|s| s.state == "LISTEN" && !s.local_address.starts_with("127.") && s.local_address != "::1")
        .map(|s| format!("{} {}:{} {}", s.protocol, s.local_address, s.local_port, s.process.clone().unwrap_or_else(|| "(another user's process)".into())))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    let fw = firewall();
    match (fw.enabled, exposed.is_empty()) {
        (Some(true), _) => add(&mut f, "firewall", "UFW firewall is enabled".into(), "ok", vec!["ENABLED=yes in /etc/ufw/ufw.conf".into()], None, None),
        (_, false) => add(
            &mut f,
            "firewall",
            format!("No active firewall while {} services accept network connections", exposed.len()),
            "risk",
            exposed.clone(),
            Some(if fw.ufw_installed { "UFW is installed but disabled." } else { "No UFW installed (another firewall such as nftables rules may still be in place)." }),
            Some(if fw.ufw_installed { "Enable UFW in Security → Firewall. It denies incoming connections by default; allow only what you need." } else { "Install UFW (sudo apt install ufw) or confirm your nftables rules." }),
        ),
        (_, true) => add(&mut f, "firewall", "No firewall, but nothing listens on the network".into(), "info", vec!["All listening sockets are bound to localhost.".into()], None, Some("A firewall is still useful if you start network services later.")),
    }
    if !exposed.is_empty() {
        add(&mut f, "exposed", format!("{} services reachable from other machines", exposed.len()), "info", exposed, None, Some("Review that each one should be reachable. Stop unused ones in Services."));
    }

    // SSH server
    let sshd_active = ["ssh.service", "sshd.service"].iter().any(|u| exec::run_ok("systemctl", &["is-active", u], exec::SHORT).map(|s| s.trim() == "active").unwrap_or(false));
    if sshd_active {
        let c = sshd_config();
        let root = c.get("permitrootlogin").cloned().unwrap_or_else(|| "prohibit-password".into());
        let pass = c.get("passwordauthentication").cloned().unwrap_or_else(|| "yes".into());
        if root.eq_ignore_ascii_case("yes") {
            add(&mut f, "ssh-root", "SSH allows root to log in with a password".into(), "issue", vec![format!("PermitRootLogin {root}")], None, Some("Set PermitRootLogin no (or prohibit-password) in /etc/ssh/sshd_config and restart ssh."));
        }
        if pass.eq_ignore_ascii_case("yes") {
            add(&mut f, "ssh-password", "SSH accepts password logins".into(), "risk", vec![format!("PasswordAuthentication {pass} (default when unset)")], Some("Passwords can be guessed by bots scanning port 22."), Some("Use SSH keys and set PasswordAuthentication no."));
        }
        add(&mut f, "ssh", "SSH server is running".into(), "info", vec![format!("Port {}", c.get("port").cloned().unwrap_or_else(|| "22".into()))], None, None);
    }

    // Kernel hardening
    let checks: [(&str, &str, &str, &'static str, &str); 4] = [
        ("kernel.randomize_va_space", "2", "Address space layout randomization is not fully enabled", "issue", "Set kernel.randomize_va_space = 2 in /etc/sysctl.d/."),
        ("net.ipv4.tcp_syncookies", "1", "TCP SYN cookies are disabled", "risk", "Set net.ipv4.tcp_syncookies = 1 in /etc/sysctl.d/."),
        ("kernel.kptr_restrict", "1", "Kernel addresses are visible to all users", "risk", "Set kernel.kptr_restrict = 1 to hide kernel pointers from unprivileged users."),
        ("kernel.dmesg_restrict", "1", "Any user can read the kernel log", "risk", "Set kernel.dmesg_restrict = 1 if other people use this machine."),
    ];
    for (k, want, title, sev, rec) in checks {
        if let Some(v) = sysctl(k) {
            let good = if k == "kernel.kptr_restrict" { v != "0" } else { v == want };
            if !good {
                add(&mut f, k, title.into(), sev, vec![format!("{k} = {v}")], None, Some(rec));
            }
        }
    }

    // MAC framework
    match read_trim("/sys/module/apparmor/parameters/enabled").as_deref() {
        Some("Y") => add(&mut f, "apparmor", "AppArmor is enabled".into(), "ok", vec!["/sys/module/apparmor/parameters/enabled = Y".into()], None, None),
        _ if Path::new("/sys/fs/selinux").exists() => add(&mut f, "selinux", "SELinux is present".into(), "ok", vec![], None, None),
        _ => add(&mut f, "mac", "No AppArmor or SELinux confinement".into(), "risk", vec!["AppArmor module not enabled".into()], None, Some("Debian and Ubuntu ship AppArmor; enable it with the apparmor=1 security=apparmor boot parameters.")),
    }

    // File permissions
    if let Ok(m) = fs::metadata("/etc/shadow") {
        if m.permissions().mode() & 0o004 != 0 {
            add(&mut f, "shadow", "/etc/shadow is readable by every user".into(), "issue", vec![format!("mode {:o}", m.permissions().mode() & 0o777)], None, Some("Run: sudo chmod 640 /etc/shadow"));
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        if let Ok(m) = fs::metadata(&home) {
            let mode = m.permissions().mode() & 0o777;
            if mode & 0o007 != 0 {
                add(&mut f, "home", "Other users can open your home folder".into(), "risk", vec![format!("{home} mode {mode:o}")], None, Some(&format!("Run: chmod 700 {home}")));
            }
        }
        let ssh = format!("{home}/.ssh");
        for p in list_dir(&ssh) {
            let n = p.file_name().unwrap().to_string_lossy().into_owned();
            if let Ok(m) = fs::metadata(&p) {
                if m.is_file() && n.starts_with("id_") && !n.ends_with(".pub") && m.permissions().mode() & 0o077 != 0 {
                    add(&mut f, &format!("key-{n}"), format!("Private SSH key {n} is readable by others"), "issue", vec![format!("{} mode {:o}", p.display(), m.permissions().mode() & 0o777)], None, Some(&format!("Run: chmod 600 {}", p.display())));
                }
            }
        }
    }
    let ww = world_writable(&["/etc", "/usr/local", "/opt"], 50);
    if !ww.is_empty() {
        add(&mut f, "world-writable", format!("{} world-writable files or folders in system locations", ww.len()), "issue", ww, Some("Any user or program can change these."), Some("Remove the write bit for others: sudo chmod o-w <path>."));
    }
    let suid = suid_files();
    let unowned: Vec<String> = suid.iter().filter(|(_, o)| o.is_none()).map(|(p, _)| p.clone()).collect();
    if !unowned.is_empty() {
        add(&mut f, "suid-unowned", format!("{} SUID/SGID programs not installed by any package", unowned.len()), "risk", unowned, Some("Programs that run with their owner's rights (often root) but are not tracked by APT."), Some("Check where each came from. Remove the bit with sudo chmod u-s,g-s <path> if it is not needed."));
    }
    add(&mut f, "suid", format!("{} SUID/SGID programs from installed packages", suid.len() - suid.iter().filter(|(_, o)| o.is_none()).count()), "info", suid.iter().filter_map(|(p, o)| o.as_ref().map(|o| format!("{p} ({o})"))).collect(), None, None);

    // Logins
    match failed_logins() {
        Some(l) if l.len() >= 20 => add(&mut f, "failed-logins", format!("{} failed login attempts in the last 7 days", l.len()), "risk", l.into_iter().rev().take(30).collect(), Some("Repeated failures can be someone guessing passwords."), Some("Check the sources in Logs. Consider fail2ban if SSH is exposed.")),
        Some(l) if !l.is_empty() => add(&mut f, "failed-logins", format!("{} failed login attempts in the last 7 days", l.len()), "info", l.into_iter().rev().take(30).collect(), None, None),
        Some(_) => add(&mut f, "failed-logins", "No failed logins in the last 7 days".into(), "ok", vec![], None, None),
        None => add(&mut f, "failed-logins", "Authentication logs are not readable".into(), "info", vec![], None, Some("Add your user to the adm or systemd-journal group to let Deck read them.")),
    }

    // Updates
    if let Ok(u) = crate::packages::updates() {
        let sec: Vec<String> = u.iter().filter(|x| x.security).map(|x| x.name.clone()).collect();
        if !sec.is_empty() {
            add(&mut f, "security-updates", format!("{} security updates are waiting", sec.len()), "issue", sec, None, Some("Install them in System → Updates."));
        } else if u.len() > 100 {
            add(&mut f, "updates", format!("{} updates are waiting", u.len()), "risk", vec![], Some("This distribution does not label security updates separately, so some of these may fix vulnerabilities."), Some("Install updates regularly in System → Updates."));
        }
    }

    // Encryption and boot
    let lsblk = exec::run_ok("lsblk", &["-rno", "TYPE,FSTYPE,MOUNTPOINTS"], exec::SHORT).unwrap_or_default();
    let crypt = lsblk.lines().any(|l| l.starts_with("crypt") || l.contains("crypto_LUKS"));
    let laptop = Path::new("/sys/class/power_supply").read_dir().map(|r| r.flatten().any(|e| read_trim(e.path().join("type")).as_deref() == Some("Battery"))).unwrap_or(false);
    if crypt {
        add(&mut f, "encryption", "Disk encryption (LUKS) is in use".into(), "ok", vec![], None, None);
    } else {
        add(&mut f, "encryption", "Disks are not encrypted".into(), if laptop { "risk" } else { "info" }, vec!["No LUKS or dm-crypt devices found by lsblk".into()], laptop.then_some("On a laptop, anyone with the device can read the disk."), Some("Encryption is set up when installing the system; back up and reinstall with encryption to enable it."));
    }
    let sb = list_dir("/sys/firmware/efi/efivars").into_iter().find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("SecureBoot-"))).and_then(|p| fs::read(p).ok()).and_then(|b| b.get(4).copied());
    match sb {
        Some(1) => add(&mut f, "secure-boot", "Secure Boot is enabled".into(), "ok", vec![], None, None),
        Some(0) => add(&mut f, "secure-boot", "Secure Boot is disabled".into(), "info", vec!["SecureBoot EFI variable = 0".into()], None, Some("Optional: enabling it in firmware blocks unsigned boot loaders and kernels.")),
        _ => {}
    }
    let order = |s: &str| match s {
        "issue" => 0,
        "risk" => 1,
        "info" => 2,
        _ => 3,
    };
    f.sort_by_key(|x| order(x.severity));
    f
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizedKey {
    pub kind: String,
    pub comment: String,
    pub fingerprint: Option<String>,
}

pub fn authorized_keys() -> Vec<AuthorizedKey> {
    let p = format!("{}/.ssh/authorized_keys", std::env::var("HOME").unwrap_or_default());
    let fp = exec::run("ssh-keygen", &["-lf", &p], exec::SHORT).map(|o| o.stdout).unwrap_or_default();
    let fps: Vec<&str> = fp.lines().collect();
    fs::read_to_string(&p)
        .unwrap_or_default()
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .enumerate()
        .map(|(i, l)| {
            let parts: Vec<&str> = l.split_whitespace().collect();
            let ki = parts.iter().position(|x| x.starts_with("ssh-") || x.starts_with("ecdsa") || x.starts_with("sk-")).unwrap_or(0);
            AuthorizedKey { kind: parts.get(ki).unwrap_or(&"").to_string(), comment: parts.get(ki + 2..).map(|c| c.join(" ")).unwrap_or_default(), fingerprint: fps.get(i).and_then(|f| f.split_whitespace().nth(1)).map(String::from) }
        })
        .collect()
}

pub fn auth_log(limit: usize) -> AppResult<String> {
    let n = limit.min(2000).to_string();
    let o = exec::run("journalctl", &["-q", "--no-pager", "-n", &n, "--since=-14d", "-o", "short-iso", "SYSLOG_FACILITY=4", "SYSLOG_FACILITY=10"], exec::LONG)?;
    if o.stdout.trim().is_empty() {
        return Err(AppError::Unsupported("No authentication log entries are readable. Add your user to the adm or systemd-journal group.".into()));
    }
    Ok(o.stdout)
}

pub fn flatpak_permissions() -> Vec<(String, String)> {
    let Ok(list) = exec::run_ok("flatpak", &["list", "--app", "--columns=application"], exec::SHORT) else { return Vec::new() };
    list.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|app| (app.to_string(), exec::run_ok("flatpak", &["info", "--show-permissions", app], exec::SHORT).unwrap_or_default()))
        .collect()
}

// ---------------------------------------------------------------------------------------------
// Privacy

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryFile {
    pub id: String,
    pub label: String,
    pub path: String,
    pub size: u64,
    pub entries: usize,
}

const HISTORY: [(&str, &str); 9] = [
    ("recent", ".local/share/recently-used.xbel"),
    ("bash", ".bash_history"),
    ("zsh", ".zsh_history"),
    ("python", ".python_history"),
    ("less", ".lesshst"),
    ("mysql", ".mysql_history"),
    ("psql", ".psql_history"),
    ("node", ".node_repl_history"),
    ("sqlite", ".sqlite_history"),
];

pub fn history_files() -> Vec<HistoryFile> {
    let home = std::env::var("HOME").unwrap_or_default();
    HISTORY
        .iter()
        .filter_map(|(id, rel)| {
            let p = format!("{home}/{rel}");
            let m = fs::metadata(&p).ok()?;
            let text = fs::read(&p).unwrap_or_default();
            let entries = if *id == "recent" { String::from_utf8_lossy(&text).matches("<bookmark ").count() } else { text.split(|b| *b == b'\n').filter(|l| !l.is_empty()).count() };
            let label = match *id {
                "recent" => "Recently used files (desktop)",
                "bash" => "Bash command history",
                "zsh" => "Zsh command history",
                "python" => "Python shell history",
                "less" => "less search history",
                "mysql" => "MySQL client history",
                "psql" => "PostgreSQL client history",
                "node" => "Node.js REPL history",
                _ => "SQLite shell history",
            };
            Some(HistoryFile { id: id.to_string(), label: label.into(), path: p, size: m.len(), entries })
        })
        .collect()
}

pub fn clear_history(id: &str) -> AppResult<()> {
    let f = history_files().into_iter().find(|h| h.id == id).ok_or_else(|| AppError::InvalidInput("unknown history".into()))?;
    let body = if id == "recent" { "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<xbel version=\"1.0\" xmlns:bookmark=\"http://www.freedesktop.org/standards/desktop-bookmarks\" xmlns:mime=\"http://www.freedesktop.org/standards/shared-mime-info\">\n</xbel>\n" } else { "" };
    fs::write(&f.path, body)?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceUse {
    pub device: String,
    pub kind: &'static str,
    pub pid: u32,
    pub process: String,
}

/// Processes that currently hold a camera or a microphone (audio capture) device open.
pub fn devices_in_use() -> Vec<DeviceUse> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir("/proc") else { return out };
    for e in rd.flatten() {
        let Ok(pid) = e.file_name().to_string_lossy().parse::<u32>() else { continue };
        let Ok(fds) = fs::read_dir(e.path().join("fd")) else { continue };
        let name = fs::read_to_string(e.path().join("comm")).map(|s| s.trim().to_string()).unwrap_or_default();
        for fd in fds.flatten() {
            let Ok(t) = fs::read_link(fd.path()) else { continue };
            let t = t.to_string_lossy();
            let kind = if t.starts_with("/dev/video") {
                "camera"
            } else if t.starts_with("/dev/snd/pcm") && t.ends_with('c') {
                "microphone"
            } else {
                continue;
            };
            if !out.iter().any(|d: &DeviceUse| d.pid == pid && d.device == t) {
                out.push(DeviceUse { device: t.into_owned(), kind, pid, process: name.clone() });
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn sec_firewall() -> AppResult<Firewall> {
    blocking(|| Ok(firewall())).await
}

#[tauri::command]
pub async fn sec_ufw_status() -> AppResult<String> {
    blocking(ufw_status).await
}

#[tauri::command]
pub async fn sec_ufw_action(app: AppHandle, action: String, port: Option<String>, from: Option<String>, number: Option<u32>) -> AppResult<String> {
    let target = format!("{action} {} {}", port.clone().unwrap_or_default(), from.clone().unwrap_or_default()).trim().to_string();
    let r = blocking(move || ufw_action(&action, port.as_deref(), from.as_deref(), number)).await;
    record_in(&app, "firewall", "ufw", &target, &r);
    r
}

#[tauri::command]
pub async fn sec_audit() -> AppResult<Vec<Finding>> {
    blocking(|| Ok(audit())).await
}

#[tauri::command]
pub async fn sec_authorized_keys() -> AppResult<Vec<AuthorizedKey>> {
    blocking(|| Ok(authorized_keys())).await
}

#[tauri::command]
pub async fn sec_auth_log() -> AppResult<String> {
    blocking(|| auth_log(500)).await
}

#[tauri::command]
pub async fn sec_flatpak_permissions() -> AppResult<Vec<(String, String)>> {
    blocking(|| Ok(flatpak_permissions())).await
}

#[tauri::command]
pub async fn privacy_history() -> AppResult<Vec<HistoryFile>> {
    blocking(|| Ok(history_files())).await
}

#[tauri::command]
pub async fn privacy_clear(app: AppHandle, id: String) -> AppResult<()> {
    let target = id.clone();
    let r = blocking(move || clear_history(&id)).await;
    record_in(&app, "privacy", "clear history", &target, &r);
    r
}

#[tauri::command]
pub async fn privacy_devices() -> AppResult<Vec<DeviceUse>> {
    blocking(|| Ok(devices_in_use())).await
}

/// Clear Deck's own operation history. This is itself the first entry of the new history.
#[tauri::command]
pub fn privacy_clear_deck_history(app: AppHandle) -> AppResult<()> {
    let db = app.state::<crate::database::Db>();
    db.clear_operations()?;
    db.log("privacy", "clear Deck history", None, "ok", None)
}
