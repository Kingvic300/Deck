//! Sound: output and input devices, master volume, volume per app, and switching to a headset
//! when it connects. Talks to the sound server through `pactl`, which works with PulseAudio and
//! with PipeWire (pipewire-pulse), so the same code covers both.

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub index: u64,
    pub name: String,
    pub description: String,
    /// Average of the channels, in percent (100 = no amplification; up to 150 is allowed).
    pub volume: u32,
    pub mute: bool,
    pub is_default: bool,
    /// "bluetooth", "usb", "pci" (built-in), "hdmi"…
    pub bus: Option<String>,
    pub icon: Option<String>,
    pub active_port: Option<String>,
    pub ports: Vec<Port>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Port {
    pub name: String,
    pub description: String,
    pub available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStream {
    pub index: u64,
    pub app: String,
    pub media: Option<String>,
    pub binary: Option<String>,
    pub icon: Option<String>,
    pub volume: u32,
    pub mute: bool,
    /// Index of the output device it plays on.
    pub sink: u64,
    pub corked: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sound {
    pub available: bool,
    pub server: Option<String>,
    pub outputs: Vec<Device>,
    pub inputs: Vec<Device>,
    pub apps: Vec<AppStream>,
}

pub(crate) fn list(kind: &str) -> AppResult<Vec<Value>> {
    let out = exec::run_ok("pactl", &["-f", "json", "list", kind], exec::SHORT)?;
    Ok(serde_json::from_str::<Value>(&out)?.as_array().cloned().unwrap_or_default())
}

fn percent(v: &Value) -> u32 {
    let chans: Vec<u32> = v["volume"].as_object().map(|o| o.values().filter_map(|c| c["value_percent"].as_str()?.trim_end_matches('%').parse().ok()).collect()).unwrap_or_default();
    if chans.is_empty() {
        0
    } else {
        chans.iter().sum::<u32>() / chans.len() as u32
    }
}

fn prop(v: &Value, k: &str) -> Option<String> {
    v["properties"][k].as_str().map(String::from).filter(|s| !s.is_empty())
}

fn device(v: &Value, default: &str) -> Device {
    let name = v["name"].as_str().unwrap_or("").to_string();
    let bus = prop(v, "device.bus").map(|b| if name.contains("hdmi") || prop(v, "device.profile.name").is_some_and(|p| p.contains("hdmi")) { "hdmi".into() } else { b });
    Device {
        index: v["index"].as_u64().unwrap_or(0),
        description: v["description"].as_str().unwrap_or(&name).to_string(),
        volume: percent(v),
        mute: v["mute"].as_bool().unwrap_or(false),
        is_default: name == default,
        bus,
        icon: prop(v, "device.icon_name"),
        active_port: v["active_port"].as_str().map(String::from),
        ports: v["ports"]
            .as_array()
            .map(|a| a.iter().map(|p| Port { name: p["name"].as_str().unwrap_or("").into(), description: p["description"].as_str().unwrap_or("").into(), available: p["availability"].as_str() != Some("not available") }).collect())
            .unwrap_or_default(),
        name,
    }
}

pub fn status() -> AppResult<Sound> {
    if crate::environment::which("pactl").is_none() {
        return Ok(Sound { available: false, server: None, outputs: Vec::new(), inputs: Vec::new(), apps: Vec::new() });
    }
    let server = exec::run_ok("pactl", &["info"], exec::SHORT).ok().and_then(|i| i.lines().find_map(|l| l.strip_prefix("Server Name: ").map(|s| s.trim().to_string())));
    if server.is_none() {
        return Ok(Sound { available: false, server: None, outputs: Vec::new(), inputs: Vec::new(), apps: Vec::new() });
    }
    let def_sink = exec::run_ok("pactl", &["get-default-sink"], exec::SHORT).unwrap_or_default().trim().to_string();
    let def_source = exec::run_ok("pactl", &["get-default-source"], exec::SHORT).unwrap_or_default().trim().to_string();
    let outputs = list("sinks")?.iter().map(|v| device(v, &def_sink)).collect();
    // Monitor sources record what an output plays; they are not microphones.
    let inputs = list("sources")?.iter().filter(|v| prop(v, "device.class").as_deref() != Some("monitor") && !v["name"].as_str().unwrap_or("").ends_with(".monitor")).map(|v| device(v, &def_source)).collect();
    let apps = list("sink-inputs")?
        .iter()
        .map(|v| AppStream {
            index: v["index"].as_u64().unwrap_or(0),
            app: prop(v, "application.name").or_else(|| prop(v, "application.process.binary")).unwrap_or_else(|| "Unknown app".into()),
            media: prop(v, "media.name"),
            binary: prop(v, "application.process.binary"),
            icon: prop(v, "application.icon_name"),
            volume: percent(v),
            mute: v["mute"].as_bool().unwrap_or(false),
            sink: v["sink"].as_u64().unwrap_or(0),
            corked: v["corked"].as_bool().unwrap_or(false),
        })
        .collect();
    Ok(Sound { available: true, server, outputs, inputs, apps })
}

/// The computer's own volume: the level of the default output, the one the volume keys change.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub volume: u32,
    pub mute: bool,
}

/// None when there is no sound server or no output.
pub fn output_level() -> Option<Level> {
    let default = exec::run_ok("pactl", &["get-default-sink"], exec::SHORT).ok()?;
    let sinks = list("sinks").ok()?;
    let sink = sinks.iter().find(|v| v["name"].as_str() == Some(default.trim()))?;
    Some(Level { volume: percent(sink), mute: sink["mute"].as_bool().unwrap_or(false) })
}

/// Device names come from pactl itself; still refuse anything that could read as an option.
fn checked(name: &str) -> AppResult<&str> {
    if !name.is_empty() && name.len() < 512 && !name.starts_with('-') && !name.contains(['\n', '\0', ' ']) {
        Ok(name)
    } else {
        Err(AppError::InvalidInput("invalid device name".into()))
    }
}

/// Make `sink` the default output and move everything playing onto it, so the switch is heard
/// at once instead of only for the next app that starts.
pub fn use_output(sink: &str) -> AppResult<()> {
    let sink = checked(sink)?;
    exec::run_ok("pactl", &["set-default-sink", sink], exec::SHORT)?;
    for s in list("sink-inputs").unwrap_or_default() {
        if let Some(i) = s["index"].as_u64() {
            let _ = exec::run("pactl", &["move-sink-input", &i.to_string(), sink], exec::SHORT);
        }
    }
    Ok(())
}

pub fn use_input(source: &str) -> AppResult<()> {
    let source = checked(source)?;
    exec::run_ok("pactl", &["set-default-source", source], exec::SHORT)?;
    for s in list("source-outputs").unwrap_or_default() {
        if let Some(i) = s["index"].as_u64() {
            let _ = exec::run("pactl", &["move-source-output", &i.to_string(), source], exec::SHORT);
        }
    }
    Ok(())
}

/// One sound change. `target` is a device name, or an app stream index for the `app-*` kinds.
pub fn set(kind: &str, target: &str, volume: Option<u32>, mute: Option<bool>, port: Option<&str>) -> AppResult<()> {
    let (vol_cmd, mute_cmd, port_cmd) = match kind {
        "output" => ("set-sink-volume", "set-sink-mute", Some("set-sink-port")),
        "input" => ("set-source-volume", "set-source-mute", Some("set-source-port")),
        "app" => ("set-sink-input-volume", "set-sink-input-mute", None),
        _ => return Err(AppError::InvalidInput("unknown kind".into())),
    };
    let target = if kind == "app" {
        target.parse::<u64>().map_err(|_| AppError::InvalidInput("invalid stream".into()))?;
        target
    } else {
        checked(target)?
    };
    if let Some(v) = volume {
        exec::run_ok("pactl", &[vol_cmd, target, &format!("{}%", v.min(150))], exec::SHORT)?;
    }
    if let Some(m) = mute {
        exec::run_ok("pactl", &[mute_cmd, target, if m { "1" } else { "0" }], exec::SHORT)?;
    }
    if let (Some(p), Some(cmd)) = (port, port_cmd) {
        exec::run_ok("pactl", &[cmd, target, checked(p)?], exec::SHORT)?;
    }
    Ok(())
}

/// Send one app to another output device.
pub fn move_app(stream: u64, sink: &str) -> AppResult<()> {
    exec::run_ok("pactl", &["move-sink-input", &stream.to_string(), checked(sink)?], exec::SHORT)?;
    Ok(())
}

/// Names of Bluetooth and USB outputs, for the headset auto-switch in `watch`.
pub fn headset_outputs() -> Vec<(String, String)> {
    list("sinks")
        .unwrap_or_default()
        .iter()
        .filter(|v| matches!(prop(v, "device.bus").as_deref(), Some("bluetooth" | "usb")))
        .map(|v| (v["name"].as_str().unwrap_or("").to_string(), v["description"].as_str().unwrap_or("").to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn volume_average_and_names() {
        let v = json!({"volume": {"front-left": {"value_percent": "40%"}, "front-right": {"value_percent": "60%"}}});
        assert_eq!(super::percent(&v), 50);
        assert!(super::checked("alsa_output.pci-0000_00_1f.3.analog-stereo").is_ok());
        assert!(super::checked("-x").is_err());
        assert!(super::checked("a b").is_err());
    }

    /// Needs a running sound server: cargo test --lib sound -- --ignored
    #[test]
    #[ignore]
    fn live_status() {
        let s = super::status().unwrap();
        assert!(s.available);
        assert!(s.outputs.iter().any(|o| o.is_default));
        assert!(s.inputs.iter().all(|i| !i.name.ends_with(".monitor")));
        eprintln!("{} outputs, {} inputs, {} apps on {:?}", s.outputs.len(), s.inputs.len(), s.apps.len(), s.server);
    }
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::blocking;

#[tauri::command]
pub async fn sound_status() -> AppResult<Sound> {
    blocking(status).await
}

#[tauri::command]
pub async fn sound_level() -> AppResult<Option<Level>> {
    blocking(|| Ok(output_level())).await
}

#[tauri::command]
pub async fn sound_use(kind: String, name: String) -> AppResult<()> {
    blocking(move || if kind == "input" { use_input(&name) } else { use_output(&name) }).await
}

#[tauri::command]
pub async fn sound_set(kind: String, target: String, volume: Option<u32>, mute: Option<bool>, port: Option<String>) -> AppResult<()> {
    blocking(move || set(&kind, &target, volume, mute, port.as_deref())).await
}

#[tauri::command]
pub async fn sound_move_app(stream: u64, sink: String) -> AppResult<()> {
    blocking(move || move_app(stream, &sink)).await
}
