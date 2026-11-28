//! Printers through CUPS: printers and their queues, finding printers on the network or USB,
//! adding one with driverless printing (IPP Everywhere), default printer, test page, cancelling
//! jobs. Admin changes run as you when you are in the lpadmin group, otherwise through Polkit.

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Printer {
    pub name: String,
    /// "idle", "printing", "disabled"
    pub state: String,
    pub detail: Option<String>,
    pub uri: Option<String>,
    pub is_default: bool,
    pub accepting: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub printer: String,
    pub user: String,
    pub size: u64,
    pub submitted: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Printing {
    pub installed: bool,
    pub running: bool,
    pub printers: Vec<Printer>,
    pub jobs: Vec<Job>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub uri: String,
    pub name: String,
    /// "network" or "usb"
    pub kind: String,
}

fn lp(args: &[&str]) -> String {
    exec::run("lpstat", args, exec::SHORT).map(|o| o.stdout).unwrap_or_default()
}

pub fn status() -> AppResult<Printing> {
    if crate::environment::which("lpstat").is_none() {
        return Ok(Printing { installed: false, running: false, printers: Vec::new(), jobs: Vec::new() });
    }
    let running = exec::run("systemctl", &["is-active", "cups"], exec::SHORT).is_ok_and(|o| o.stdout.trim() == "active") || exec::run("lpstat", &["-r"], exec::SHORT).is_ok_and(|o| o.stdout.contains("is running"));
    if !running {
        return Ok(Printing { installed: true, running: false, printers: Vec::new(), jobs: Vec::new() });
    }
    let default = lp(&["-d"]).lines().find_map(|l| l.strip_prefix("system default destination: ").map(|s| s.trim().to_string()));
    let uris = lp(&["-v"]);
    let accepting = lp(&["-a"]);
    let printers = lp(&["-p"])
        .lines()
        .filter_map(|l| l.strip_prefix("printer "))
        .filter_map(|l| {
            let (name, rest) = l.split_once(' ')?;
            let state = if rest.contains("disabled") {
                "disabled"
            } else if rest.contains("now printing") {
                "printing"
            } else {
                "idle"
            };
            Some(Printer {
                state: state.into(),
                detail: rest.split_once(".  ").map(|(_, d)| d.trim().to_string()).filter(|d| !d.is_empty() && !d.starts_with("enabled since")),
                uri: uris.lines().find_map(|u| u.strip_prefix(&format!("device for {name}: ")).map(|s| s.trim().to_string())),
                is_default: default.as_deref() == Some(name),
                accepting: accepting.lines().any(|a| a.starts_with(&format!("{name} accepting"))),
                name: name.into(),
            })
        })
        .collect();
    let jobs = lp(&["-o"])
        .lines()
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let id = it.next()?.to_string();
            let user = it.next()?.to_string();
            let size = it.next()?.parse().unwrap_or(0);
            let submitted = it.collect::<Vec<_>>().join(" ");
            let printer = id.rsplit_once('-').map(|(p, _)| p.to_string()).unwrap_or_default();
            Some(Job { id, printer, user, size, submitted })
        })
        .collect();
    Ok(Printing { installed: true, running, printers, jobs })
}

fn checked_name(n: &str) -> AppResult<&str> {
    if !n.is_empty() && n.len() <= 127 && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        Ok(n)
    } else {
        Err(AppError::InvalidInput("printer names use letters, digits, - and _".into()))
    }
}

/// Run an admin command as the user first (lpadmin group), then through Polkit.
fn admin(program: &str, args: &[&str]) -> AppResult<String> {
    let o = exec::run(program, args, exec::LONG)?;
    if o.ok() {
        return Ok(o.stdout);
    }
    let err = o.stderr.to_lowercase();
    if err.contains("forbidden") || err.contains("not authorized") || err.contains("permission") || err.contains("unauthorized") {
        exec::privileged(program, args, exec::LONG)
    } else {
        Err(AppError::Other(o.stderr.trim().lines().last().unwrap_or("CUPS refused the request").trim_start_matches(&format!("{program}: ")).to_string()))
    }
}

pub fn start_service() -> AppResult<()> {
    exec::privileged("systemctl", &["enable", "--now", "cups"], exec::LONG)?;
    Ok(())
}

fn uri_name(uri: &str) -> String {
    let body = uri.split_once("://").map(|x| x.1).unwrap_or(uri);
    let first = body.split(['/', '?']).next().unwrap_or(body);
    let name = urlencoding::decode(first).map(|s| s.into_owned()).unwrap_or_else(|_| first.to_string());
    let name = name.split("._").next().unwrap_or(&name).to_string();
    if uri.starts_with("usb://") {
        urlencoding::decode(body.split('?').next().unwrap_or(body)).map(|s| s.replace('/', " ")).unwrap_or_default()
    } else {
        name
    }
}

/// Printers CUPS can see on the network (Bonjour/IPP) and on USB.
pub fn discover() -> AppResult<Vec<Found>> {
    let out = admin("lpinfo", &["--include-schemes", "dnssd,ipp,ipps,usb,socket,lpd", "-v"])?;
    let mut found: Vec<Found> = out
        .lines()
        .filter_map(|l| l.split_once(' '))
        .filter(|(_, uri)| uri.contains("://"))
        .map(|(class, uri)| Found { name: uri_name(uri), uri: uri.to_string(), kind: if class == "direct" { "usb" } else { "network" }.into() })
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found.dedup_by(|a, b| a.uri == b.uri);
    Ok(found)
}

/// Add a printer with driverless printing (IPP Everywhere), which most printers made since
/// about 2012 support.
pub fn add(name: &str, uri: &str) -> AppResult<()> {
    let name = checked_name(name)?;
    let scheme = uri.split_once("://").map(|x| x.0).unwrap_or("");
    if !matches!(scheme, "dnssd" | "ipp" | "ipps" | "usb" | "socket" | "lpd" | "http" | "https") || uri.contains(['\n', ' ', '\0']) || uri.len() > 1024 {
        return Err(AppError::InvalidInput("enter a printer address such as ipp://192.168.1.20/ipp/print".into()));
    }
    admin("lpadmin", &["-p", name, "-E", "-v", uri, "-m", "everywhere"]).map_err(|e| AppError::Other(format!("{e}. If the printer does not support driverless printing, install its driver package (for example printer-driver-all) and add it from the desktop's printer settings.")))?;
    Ok(())
}

pub fn action(action: &str, target: &str) -> AppResult<String> {
    match action {
        "default" => admin("lpadmin", &["-d", checked_name(target)?]),
        "remove" => admin("lpadmin", &["-x", checked_name(target)?]),
        "test" => {
            let page = ["/usr/share/cups/data/testprint", "/usr/share/cups/data/default-testpage.pdf"].into_iter().find(|p| std::path::Path::new(p).exists()).ok_or_else(|| AppError::Unsupported("the CUPS test page is not installed".into()))?;
            exec::run_ok("lp", &["-d", checked_name(target)?, "-t", "Deck test page", page], exec::SHORT)
        }
        "enable" => admin("cupsenable", &[checked_name(target)?]).and_then(|_| admin("cupsaccept", &[target])),
        "disable" => admin("cupsdisable", &[checked_name(target)?]),
        "cancel" => {
            // Job ids look like Printer-123.
            let ok = target.rsplit_once('-').is_some_and(|(p, n)| checked_name(p).is_ok() && n.chars().all(|c| c.is_ascii_digit()));
            if !ok {
                return Err(AppError::InvalidInput("invalid job".into()));
            }
            exec::run_ok("cancel", &[target], exec::SHORT)
        }
        "cancel-all" => exec::run_ok("cancel", &["-a", checked_name(target)?], exec::SHORT),
        _ => Err(AppError::InvalidInput("unknown action".into())),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn names() {
        assert_eq!(super::uri_name("dnssd://HP%20LaserJet%20M15._ipp._tcp.local/?uuid=1"), "HP LaserJet M15");
        assert_eq!(super::uri_name("ipp://192.168.1.20/ipp/print"), "192.168.1.20");
        assert!(super::checked_name("Office_HP").is_ok());
        assert!(super::checked_name("a b").is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn print_status() -> AppResult<Printing> {
    blocking(status).await
}

#[tauri::command]
pub async fn print_start(app: AppHandle) -> AppResult<()> {
    let r = blocking(start_service).await;
    record_in(&app, "printers", "start CUPS", "cups", &r);
    r
}

#[tauri::command]
pub async fn print_discover() -> AppResult<Vec<Found>> {
    blocking(discover).await
}

#[tauri::command]
pub async fn print_add(app: AppHandle, name: String, uri: String) -> AppResult<()> {
    let target = name.clone();
    let r = blocking(move || add(&name, &uri)).await;
    record_in(&app, "printers", "add printer", &target, &r);
    r
}

#[tauri::command]
pub async fn print_action(app: AppHandle, action: String, target: String) -> AppResult<String> {
    let t = format!("{action} {target}");
    let r = blocking(move || self::action(&action, &target)).await;
    record_in(&app, "printers", "printer", &t, &r);
    r
}
