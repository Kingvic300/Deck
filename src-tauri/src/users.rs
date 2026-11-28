//! Users and groups: people who can log in (UID 1000 and up), administrator rights (the sudo or
//! wheel group), passwords, new users and automatic login (LightDM or SDDM). Every change runs as root
//! through Polkit; passwords reach chpasswd on stdin, never on a command line.

use std::fs;

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

const LIGHTDM_FILE: &str = "/etc/lightdm/lightdm.conf.d/60-deck-autologin.conf";
// Last in name order, so it is read after other drop-ins such as KDE's kde_settings.conf.
const SDDM_FILE: &str = "/etc/sddm.conf.d/zz-deck-autologin.conf";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub name: String,
    pub uid: u32,
    pub full_name: Option<String>,
    pub home: String,
    pub shell: String,
    pub admin: bool,
    pub current: bool,
    pub autologin: bool,
    pub groups: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Users {
    pub users: Vec<User>,
    /// "sudo" (Debian, Ubuntu) or "wheel" (Fedora, Arch).
    pub admin_group: String,
    /// lightdm, gdm3, sddm…
    pub display_manager: Option<String>,
    /// Automatic login can be changed here (LightDM or SDDM).
    pub autologin_supported: bool,
    /// Set when autologin is fixed in the main config file, which overrides Deck's file.
    pub autologin_locked: bool,
}

fn groups() -> Vec<(String, Vec<String>)> {
    fs::read_to_string("/etc/group")
        .unwrap_or_default()
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            (f.len() >= 4).then(|| (f[0].to_string(), f[3].split(',').filter(|m| !m.is_empty()).map(String::from).collect()))
        })
        .collect()
}

fn admin_group() -> String {
    if groups().iter().any(|(g, _)| g == "sudo") { "sudo" } else { "wheel" }.into()
}

/// The login screen systemd starts (display-manager.service), e.g. "lightdm", "sddm", "gdm3".
fn display_manager() -> Option<String> {
    fs::canonicalize("/etc/systemd/system/display-manager.service")
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().into_owned()))
        .or_else(|| fs::read_to_string("/etc/X11/default-display-manager").ok().and_then(|p| p.trim().rsplit('/').next().map(String::from)))
        .filter(|s| !s.is_empty())
}

/// The last `key=` value inside the sections `in_section` accepts, in an INI-style text.
fn ini_value(text: &str, in_section: impl Fn(&str) -> bool, key: &str) -> Option<String> {
    let mut inside = false;
    let mut value = None;
    for l in text.lines().map(str::trim) {
        if l.starts_with('[') {
            inside = in_section(l);
        } else if inside {
            if let Some(v) = l.strip_prefix(key).and_then(|r| r.trim_start().strip_prefix('=')) {
                value = Some(v.trim().to_string());
            }
        }
    }
    value
}

/// Active `autologin-user=` in a LightDM config text (the last one wins).
fn autologin_in(text: &str) -> Option<String> {
    ini_value(text, |s| s.starts_with("[Seat:") || s == "[SeatDefaults]", "autologin-user")
}

fn sddm_autologin_in(text: &str) -> Option<String> {
    ini_value(text, |s| s == "[Autologin]", "User")
}

/// (user, set in the main config file itself). Drop-in folders are read in name order and the
/// main file last, so the main file wins.
fn autologin() -> (Option<String>, bool) {
    let (main_file, dir, parse): (&str, &str, fn(&str) -> Option<String>) = match display_manager().as_deref() {
        Some("sddm") => ("/etc/sddm.conf", "/etc/sddm.conf.d", sddm_autologin_in),
        _ => ("/etc/lightdm/lightdm.conf", "/etc/lightdm/lightdm.conf.d", autologin_in),
    };
    if let Some(u) = fs::read_to_string(main_file).ok().and_then(|t| parse(&t)).filter(|u| !u.is_empty()) {
        return (Some(u), true);
    }
    let mut files: Vec<_> = fs::read_dir(dir).map(|d| d.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    files.sort();
    let user = files.iter().filter_map(|p| fs::read_to_string(p).ok().and_then(|t| parse(&t))).next_back();
    (user.filter(|u| !u.is_empty()), false)
}

/// Desktop session SDDM should start for automatic login: the one running now.
fn current_session() -> Option<String> {
    let s = std::env::var("DESKTOP_SESSION").ok()?;
    let s = s.rsplit('/').next()?.to_string();
    ["/usr/share/xsessions", "/usr/share/wayland-sessions"].iter().any(|d| std::path::Path::new(&format!("{d}/{s}.desktop")).exists()).then_some(s)
}

pub fn list() -> AppResult<Users> {
    let me = std::env::var("USER").unwrap_or_default();
    let all_groups = groups();
    let admin = admin_group();
    let dm = display_manager();
    let (auto, locked) = autologin();
    let users = fs::read_to_string("/etc/passwd")?
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split(':').collect();
            let uid: u32 = f.get(2)?.parse().ok()?;
            if !(1000..60000).contains(&uid) || f.len() < 7 || f[6].ends_with("nologin") || f[6].ends_with("false") {
                return None;
            }
            let name = f[0].to_string();
            let gs: Vec<String> = all_groups.iter().filter(|(_, m)| m.contains(&name)).map(|(g, _)| g.clone()).collect();
            Some(User {
                admin: gs.contains(&admin),
                current: name == me,
                autologin: auto.as_deref() == Some(name.as_str()),
                full_name: f[4].split(',').next().map(String::from).filter(|s| !s.is_empty()),
                home: f[5].into(),
                shell: f[6].into(),
                groups: gs,
                uid,
                name,
            })
        })
        .collect();
    Ok(Users { users, admin_group: admin, autologin_supported: matches!(dm.as_deref(), Some("lightdm" | "sddm")), display_manager: dm, autologin_locked: locked })
}

fn existing_user(name: &str) -> AppResult<String> {
    list()?.users.into_iter().find(|u| u.name == name).map(|u| u.name).ok_or_else(|| AppError::InvalidInput("unknown user".into()))
}

fn checked_password(pw: &str) -> AppResult<&str> {
    if pw.chars().count() < 6 {
        return Err(AppError::InvalidInput("use at least 6 characters".into()));
    }
    if pw.contains(['\n', '\r', '\0']) {
        return Err(AppError::InvalidInput("the password cannot contain line breaks".into()));
    }
    Ok(pw)
}

pub fn set_password(user: &str, password: &str) -> AppResult<()> {
    let user = existing_user(user)?;
    let pw = checked_password(password)?;
    exec::privileged_stdin("chpasswd", &[], Some(format!("{user}:{pw}\n").as_bytes()), exec::LONG)?;
    Ok(())
}

pub fn set_admin(user: &str, on: bool) -> AppResult<()> {
    let user = existing_user(user)?;
    let all = list()?;
    let group = all.admin_group.clone();
    if !on && all.users.iter().filter(|u| u.admin).all(|u| u.name == user) {
        return Err(AppError::InvalidInput(format!("{user} is the only administrator. Make someone else an administrator first.")));
    }
    if on {
        exec::privileged("usermod", &["-aG", &group, &user], exec::LONG)?;
    } else {
        exec::privileged("gpasswd", &["-d", &user, &group], exec::LONG)?;
    }
    Ok(())
}

fn checked_username(n: &str) -> AppResult<&str> {
    let mut c = n.chars();
    let first_ok = c.next().is_some_and(|f| f.is_ascii_lowercase() || f == '_');
    if first_ok && n.len() <= 32 && c.all(|x| x.is_ascii_lowercase() || x.is_ascii_digit() || x == '_' || x == '-') {
        Ok(n)
    } else {
        Err(AppError::InvalidInput("user names are lowercase letters, digits, - and _, starting with a letter".into()))
    }
}

/// Create a user with a home folder, bash as shell, and optionally administrator rights, in one
/// password prompt.
pub fn add(name: &str, full_name: &str, password: &str, admin: bool) -> AppResult<()> {
    let name = checked_username(name)?;
    if fs::read_to_string("/etc/passwd")?.lines().any(|l| l.split(':').next() == Some(name)) {
        return Err(AppError::InvalidInput(format!("{name} already exists")));
    }
    if full_name.contains([':', ',', '\n', '\0']) || full_name.len() > 100 {
        return Err(AppError::InvalidInput("the full name cannot contain : or ,".into()));
    }
    let pw = checked_password(password)?;
    const SCRIPT: &str = r#"set -e; useradd -m -s /bin/bash -c "$2" -- "$1"; chpasswd; if [ "$3" = yes ]; then usermod -aG "$4" -- "$1"; fi"#;
    let group = admin_group();
    exec::privileged_stdin("sh", &["-c", SCRIPT, "sh", name, full_name, if admin { "yes" } else { "no" }, &group], Some(format!("{name}:{pw}\n").as_bytes()), exec::LONG)?;
    Ok(())
}

/// Log `user` in automatically at startup, or nobody with `None`. LightDM and SDDM.
pub fn set_autologin(user: Option<&str>) -> AppResult<()> {
    let dm = display_manager();
    if !matches!(dm.as_deref(), Some("lightdm" | "sddm")) {
        return Err(AppError::Unsupported("automatic login can be set here with the LightDM or SDDM login screen".into()));
    }
    if autologin().1 {
        let file = if dm.as_deref() == Some("sddm") { "/etc/sddm.conf" } else { "/etc/lightdm/lightdm.conf" };
        return Err(AppError::Unsupported(format!("automatic login is set in {file}, which overrides Deck. Change it there")));
    }
    let user = user.map(existing_user).transpose()?;
    if dm.as_deref() == Some("sddm") {
        let body = match &user {
            Some(u) => {
                let session = current_session().ok_or_else(|| AppError::Other("could not tell which desktop session to start".into()))?;
                format!("# Written by Deck (Users).\n[Autologin]\nUser={u}\nSession={session}\n")
            }
            None => "# Written by Deck (Users): automatic login off.\n[Autologin]\nUser=\n".to_string(),
        };
        return exec::privileged_write(SDDM_FILE, body.as_bytes(), None);
    }
    let body = match &user {
        Some(u) => format!("# Written by Deck (Users).\n[Seat:*]\nautologin-user={u}\nautologin-user-timeout=0\n"),
        None => "# Written by Deck (Users): automatic login off.\n[Seat:*]\nautologin-user=\n".to_string(),
    };
    exec::privileged_write(LIGHTDM_FILE, body.as_bytes(), None)
}

#[cfg(test)]
mod tests {
    #[test]
    fn parsing() {
        assert_eq!(super::autologin_in("[Seat:*]\n#autologin-user=x\nautologin-user=kv\n").as_deref(), Some("kv"));
        assert_eq!(super::autologin_in("[Other]\nautologin-user=kv\n"), None);
        assert_eq!(super::sddm_autologin_in("[Theme]\nUser=x\n[Autologin]\nUser = kv\nSession=xfce\n").as_deref(), Some("kv"));
        assert!(super::checked_username("kingvic").is_ok());
        assert!(super::checked_username("-rf").is_err());
        assert!(super::checked_username("Root").is_err());
        assert!(super::checked_password("short").is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn users_list() -> AppResult<Users> {
    blocking(list).await
}

#[tauri::command]
pub async fn users_password(app: AppHandle, user: String, password: String) -> AppResult<()> {
    let target = user.clone();
    let r = blocking(move || set_password(&user, &password)).await;
    record_in(&app, "users", "password", &target, &r);
    r
}

#[tauri::command]
pub async fn users_admin(app: AppHandle, user: String, on: bool) -> AppResult<()> {
    let target = format!("{user} {}", if on { "admin" } else { "standard" });
    let r = blocking(move || set_admin(&user, on)).await;
    record_in(&app, "users", "administrator", &target, &r);
    r
}

#[tauri::command]
pub async fn users_add(app: AppHandle, name: String, full_name: String, password: String, admin: bool) -> AppResult<()> {
    let target = name.clone();
    let r = blocking(move || add(&name, &full_name, &password, admin)).await;
    record_in(&app, "users", "add user", &target, &r);
    r
}

#[tauri::command]
pub async fn users_autologin(app: AppHandle, user: Option<String>) -> AppResult<()> {
    let target = user.clone().unwrap_or_else(|| "off".into());
    let r = blocking(move || set_autologin(user.as_deref())).await;
    record_in(&app, "users", "automatic login", &target, &r);
    r
}
