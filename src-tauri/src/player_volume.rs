//! Volume past 100% for the player, done the way VLC does it with PulseAudio (see VolumeSet in
//! VLC's modules/audio_output/pulse.c): the level goes on the sound server's stream for Deck's
//! web view, which can be set above 100%. The sound keeps its normal path, so there is no extra
//! buffer to lag behind the picture, hold sound after pause or crackle when it runs dry, as an
//! amplifier inside the page did.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc;
use std::time::Duration;

use tauri::{AppHandle, Emitter};

use crate::{error::AppResult, pulse, sound};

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
    pulse::set_streams(level, ours)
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
    std::thread::spawn(move || loop {
        let _ = changed.send(());
        let _ = pulse::watch(|c| match c {
            pulse::Change::Output => {
                let _ = changed.send(());
            }
            pulse::Change::Stream => {
                let boost = BOOST.load(Ordering::Relaxed);
                if boost > 0 {
                    let _ = apply(boost);
                }
            }
        });
        // The sound server went away, as when it restarts, or isn't up yet.
        std::thread::sleep(Duration::from_secs(3));
    });
}

/// Sets Deck's stream level in percent, up to MAX. Past 100 it is a boost that new streams get
/// as well; at or under 100 it ends the boost. Returns false when it can't be done (no sound server), so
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
