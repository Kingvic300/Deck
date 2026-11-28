//! Firmware updates through fwupd (`fwupdmgr`): BIOS/UEFI, SSDs, docks, Thunderbolt, mice and
//! other devices whose makers publish updates on the Linux Vendor Firmware Service (LVFS).
//! fwupd asks for authorization itself (Polkit) when an update is installed.

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FwDevice {
    pub id: String,
    pub name: String,
    pub vendor: Option<String>,
    pub version: Option<String>,
    pub summary: Option<String>,
    pub updatable: bool,
    pub internal: bool,
    /// Present when an update is available.
    pub update: Option<FwRelease>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FwRelease {
    pub version: String,
    pub summary: Option<String>,
    /// Release notes as plain text (fwupd sends simple HTML).
    pub notes: Option<String>,
    pub size: Option<u64>,
    pub urgency: Option<String>,
    pub needs_reboot: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Firmware {
    pub available: bool,
    pub devices: Vec<FwDevice>,
    /// Why updates could not be listed (for example, metadata never downloaded).
    pub note: Option<String>,
}

/// fwupdmgr can print status lines before its JSON.
fn json_of(out: &str) -> Option<Value> {
    serde_json::from_str(&out[out.find('{')?..]).ok()
}

fn strip_html(s: &str) -> String {
    let mut out = String::new();
    let mut tag: Option<String> = None;
    for c in s.chars() {
        match (&mut tag, c) {
            (None, '<') => tag = Some(String::new()),
            (Some(t), '>') => {
                let name = t.trim_start_matches('/').split_whitespace().next().unwrap_or("").to_lowercase();
                if matches!(name.as_str(), "p" | "li" | "br" | "ul" | "ol" | "div") && !out.ends_with('\n') {
                    out.push('\n');
                }
                if name == "li" && !t.starts_with('/') {
                    out.push_str("• ");
                }
                tag = None;
            }
            (Some(t), c) => t.push(c),
            (None, c) => out.push(c),
        }
    }
    decode_entities(&out.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n"))
}

/// &quot;, &amp;, &#39; and friends, which fwupd leaves in its release notes.
fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        let decoded = tail.find(';').filter(|j| *j <= 8).and_then(|j| {
            let name = &tail[..j];
            let c = match name {
                "quot" => Some('"'),
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                n if n.starts_with("#x") || n.starts_with("#X") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32),
                n if n.starts_with('#') => n[1..].parse().ok().and_then(char::from_u32),
                _ => None,
            }?;
            Some((c, j))
        });
        match decoded {
            Some((c, j)) => {
                out.push(c);
                rest = &tail[j + 1..];
            }
            None => {
                out.push('&');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

fn flags(d: &Value) -> Vec<&str> {
    d["Flags"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default()
}

pub fn status() -> AppResult<Firmware> {
    if crate::environment::which("fwupdmgr").is_none() {
        return Ok(Firmware { available: false, devices: Vec::new(), note: None });
    }
    let devices = exec::run("fwupdmgr", &["get-devices", "--json"], exec::LONG)?;
    let devices = json_of(&devices.stdout).ok_or_else(|| AppError::Other("fwupd did not answer. Is the fwupd service running?".into()))?;
    let upd = exec::run("fwupdmgr", &["get-updates", "--json"], exec::LONG)?;
    let updates = json_of(&upd.stdout);
    let note = if updates.is_none() {
        let msg = format!("{}{}", upd.stdout, upd.stderr);
        if msg.contains("No updatable devices") || msg.contains("No updates available") || msg.contains("no updates") {
            None
        } else if msg.to_lowercase().contains("metadata") || msg.contains("refresh") {
            Some("Update information has not been downloaded yet. Press Check for updates.".into())
        } else {
            msg.lines().map(str::trim).rfind(|l| !l.is_empty()).map(String::from)
        }
    } else {
        None
    };
    let release_for = |id: &str| -> Option<FwRelease> {
        let d = updates.as_ref()?["Devices"].as_array()?.iter().find(|d| d["DeviceId"].as_str() == Some(id))?;
        let r = d["Releases"].as_array()?.first()?;
        Some(FwRelease {
            version: r["Version"].as_str().unwrap_or("").into(),
            summary: r["Summary"].as_str().map(String::from),
            notes: r["Description"].as_str().map(strip_html).filter(|s| !s.is_empty()),
            size: r["Size"].as_u64(),
            urgency: r["Urgency"].as_str().map(String::from),
            needs_reboot: flags(d).contains(&"needs-reboot"),
        })
    };
    let mut list: Vec<FwDevice> = devices["Devices"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|d| {
                    let f = flags(d);
                    let id = d["DeviceId"].as_str().unwrap_or("").to_string();
                    FwDevice {
                        update: release_for(&id),
                        name: d["Name"].as_str().unwrap_or("Unknown device").into(),
                        vendor: d["Vendor"].as_str().map(String::from).filter(|v| v != "Unknown"),
                        version: d["Version"].as_str().map(String::from),
                        summary: d["Summary"].as_str().map(String::from),
                        updatable: f.contains(&"updatable"),
                        internal: f.contains(&"internal"),
                        id,
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    // Updates first, then devices that can be updated, then the rest.
    list.sort_by_key(|d| (d.update.is_none(), !d.updatable, d.name.to_lowercase()));
    Ok(Firmware { available: true, devices: list, note })
}

/// Download the latest update information from the LVFS.
pub fn refresh() -> AppResult<()> {
    let o = exec::run("fwupdmgr", &["refresh", "--force"], exec::LONG)?;
    if o.ok() || format!("{}{}", o.stdout, o.stderr).contains("up to date") {
        Ok(())
    } else {
        Err(AppError::Other(o.stderr.trim().lines().last().unwrap_or("Could not download update information.").to_string()))
    }
}

/// Install the update for one device. Some updates finish on the next restart.
pub fn update(id: &str) -> AppResult<String> {
    if id.len() != 40 || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::InvalidInput("invalid device id".into()));
    }
    let o = exec::run("fwupdmgr", &["update", id, "--assume-yes", "--no-reboot-check"], exec::VERY_LONG)?;
    let out = format!("{}{}", o.stdout, o.stderr);
    if o.ok() {
        Ok(if out.contains("restart") || out.contains("reboot") { "Installed. Restart the computer to finish the update.".into() } else { "Firmware updated.".into() })
    } else {
        Err(AppError::Other(out.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("The update failed.").to_string()))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses() {
        assert_eq!(super::strip_html("<p>Fixes <b>boot</b>.</p><ul><li>One</li></ul>"), "Fixes boot.\n• One");
        assert_eq!(super::strip_html("<p>Updates the &quot;db&quot; &amp; dbx &#8212; R&D</p>"), "Updates the \"db\" & dbx \u{2014} R&D");
        assert!(super::json_of("Idle…\n{\"Devices\":[]}").is_some());
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn fw_status() -> AppResult<Firmware> {
    blocking(status).await
}

#[tauri::command]
pub async fn fw_refresh() -> AppResult<()> {
    blocking(refresh).await
}

#[tauri::command]
pub async fn fw_update(app: AppHandle, id: String) -> AppResult<String> {
    let target = id.clone();
    let r = blocking(move || update(&id)).await;
    record_in(&app, "updates", "firmware update", &target, &r);
    r
}
