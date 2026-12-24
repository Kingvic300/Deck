//! Volume past 100% for the player, done the way VLC does it with PulseAudio (see VolumeSet in
//! VLC's modules/audio_output/pulse.c): the level goes on the sound server's stream for Deck's
//! web view, which can be set above 100%. The sound keeps its normal path, so there is no extra
//! buffer to lag behind the picture, hold sound after pause or crackle when it runs dry, as an
//! amplifier inside the page did.

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::{error::AppResult, exec, sound};

/// The boost, in percent, that new streams get; 0 when there is none. Under 100% the stream is left
/// to WebKit, which sets it from the player's own volume (the same setting, on a cube-root scale).
static BOOST: AtomicU32 = AtomicU32::new(0);
/// VLC's own top (its qt-max-volume). The server's scale is cubic, so this is about twice the file's
/// level (+6 dB); 200% would be 8 times it, which clips most sound and muffles it.
pub const MAX: u32 = 125;

fn parent(pid: u32) -> Option<u32> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name in parentheses may hold spaces; the parent pid is the second field after it.
    stat.rsplit_once(')')?.1.split_whitespace().nth(1)?.parse().ok()
}

/// Whether a process is Deck or was started by it, such as the WebKit process that plays sound.
fn ours(mut pid: u32) -> bool {
    let me = std::process::id();
    for _ in 0..16 {
        if pid == me {
            return true;
        }
        match parent(pid) {
            Some(p) if p > 1 => pid = p,
            _ => return false,
        }
    }
    false
}

/// Sets every one of Deck's playback streams that isn't at it yet to a level in percent.
fn apply(level: u32) -> AppResult<()> {
    for s in sound::list("sink-inputs")? {
        let pid = s["properties"]["application.process.id"].as_str().and_then(|p| p.parse().ok());
        let at = s["volume"].as_object().and_then(|o| o.values().next()).and_then(|c| c["value_percent"].as_str()).map(|p| p.trim_end_matches('%').parse::<u32>().ok());
        if at.flatten() == Some(level) {
            continue;
        }
        if let (Some(pid), Some(i)) = (pid, s["index"].as_u64()) {
            if ours(pid) {
                exec::run_ok("pactl", &["set-sink-input-volume", &i.to_string(), &format!("{level}%")], exec::SHORT)?;
            }
        }
    }
    Ok(())
}

/// Watches the sound server. While a boost is on it puts it back on Deck's streams: WebKit resets the
/// stream to the element's volume when playback resumes or seeks, and a stream that opens later
/// needs it too. It also tells the player when the computer's volume changes, whichever key, panel
/// or app changed it, with an `output-level` event.
pub fn spawn_watcher(app: AppHandle) {
    let (changed, changes) = mpsc::channel::<()>();
    std::thread::spawn(move || {
        let mut last = None;
        while changes.recv().is_ok() {
            // A held volume key sends many changes; one read covers all that are waiting.
            while changes.try_recv().is_ok() {}
            let now = sound::output_level();
            if now.is_some() && now != last {
                let _ = app.emit("output-level", &now);
                last = now;
            }
        }
    });
    std::thread::spawn(move || {
        while crate::environment::which("pactl").is_some() {
            watch(&changed);
            // The sound server went away, as when it restarts; follow the new one.
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

fn watch(changed: &mpsc::Sender<()>) {
    let Ok(mut child) = Command::new("pactl").arg("subscribe").env("LC_ALL", "C").stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return };
    if let Some(out) = child.stdout.take() {
        let _ = changed.send(());
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            // "server" changes include a new default output.
            if line.contains("'change' on sink #") || line.contains("'change' on server") {
                let _ = changed.send(());
            }
            let boost = BOOST.load(Ordering::Relaxed);
            if boost > 0 && (line.contains("'new' on sink-input") || line.contains("'change' on sink-input")) {
                let _ = apply(boost);
            }
        }
    }
    let _ = child.wait();
}

/// Sets Deck's stream level in percent, up to MAX. Past 100 it is a boost that new streams get
/// as well; at or under 100 it ends the boost. Returns false when it can't be done (no pactl), so
/// the player keeps to 100%.
#[tauri::command]
pub async fn player_volume(level: u32) -> AppResult<bool> {
    let level = level.min(MAX);
    BOOST.store(if level > 100 { level } else { 0 }, Ordering::Relaxed);
    crate::commands::blocking(move || Ok(apply(level).is_ok())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_process_is_ours() {
        assert!(ours(std::process::id()));
        assert!(!ours(1));
    }
}
