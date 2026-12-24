//! A direct connection to the sound server (PulseAudio, or PipeWire's pipewire-pulse) for the
//! player's volume. One connection stays open, where starting `pactl` twice for each change takes long
//! enough to see the volume bar trail a held volume key.

use std::io::BufReader;
use std::os::unix::net::UnixStream;
use std::sync::Mutex;
use std::time::Duration;

use pulseaudio::protocol::{self as p, Command};

use crate::error::{AppError, AppResult};

fn err(e: impl std::fmt::Display) -> AppError {
    AppError::Other(format!("sound server: {e}"))
}

struct Conn {
    sock: BufReader<UnixStream>,
    version: u16,
    seq: u32,
}

impl Conn {
    fn open() -> AppResult<Self> {
        let path = pulseaudio::socket_path_from_env().ok_or_else(|| err("not running"))?;
        let sock = UnixStream::connect(path)?;
        sock.set_read_timeout(Some(Duration::from_secs(2)))?;
        sock.set_write_timeout(Some(Duration::from_secs(2)))?;
        let mut c = Conn { sock: BufReader::new(sock), version: p::MAX_VERSION, seq: 0 };
        let cookie = pulseaudio::cookie_path_from_env().and_then(|f| std::fs::read(f).ok()).unwrap_or_default();
        let auth: p::AuthReply = c.ask(Command::Auth(p::AuthParams { version: p::MAX_VERSION, supports_shm: false, supports_memfd: false, cookie }))?;
        c.version = p::MAX_VERSION.min(auth.version);
        let mut props = p::Props::new();
        props.set(p::Prop::ApplicationName, c"Deck volume");
        let _: p::SetClientNameReply = c.ask(Command::SetClientName(props))?;
        Ok(c)
    }

    fn send(&mut self, command: Command) -> AppResult<()> {
        self.seq += 1;
        p::write_command_message(self.sock.get_mut(), self.seq, &command, self.version).map_err(err)
    }

    fn ask<T: p::CommandReply>(&mut self, command: Command) -> AppResult<T> {
        self.send(command)?;
        p::read_reply_message(&mut self.sock, self.version).map(|(_, r)| r).map_err(err)
    }

    fn tell(&mut self, command: Command) -> AppResult<()> {
        self.send(command)?;
        p::read_ack_message(&mut self.sock).map(|_| ()).map_err(err)
    }

    fn default_sink(&mut self) -> AppResult<p::SinkInfo> {
        let server: p::ServerInfo = self.ask(Command::GetServerInfo)?;
        let name = server.default_sink_name.ok_or_else(|| err("no output"))?;
        self.ask(Command::GetSinkInfo(p::GetSinkInfo { index: None, name: Some(name) }))
    }
}

static CONN: Mutex<Option<Conn>> = Mutex::new(None);

/// Runs `f` on the open connection. After a failure the connection is dropped, and one that had
/// been open a while (the server may have restarted) is replaced and tried once more.
fn with<T>(f: impl Fn(&mut Conn) -> AppResult<T>) -> AppResult<T> {
    let mut slot = CONN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(c) = slot.as_mut() {
        if let Ok(v) = f(c) {
            return Ok(v);
        }
        *slot = None;
    }
    let mut c = Conn::open()?;
    let v = f(&mut c)?;
    *slot = Some(c);
    Ok(v)
}

fn percent(v: &p::ChannelVolume) -> u32 {
    let c = v.channels();
    let sum: u64 = c.iter().map(|v| u64::from(v.as_u32())).sum();
    let norm = u64::from(p::Volume::NORM.as_u32());
    ((sum * 100 / c.len().max(1) as u64 + norm / 2) / norm) as u32
}

fn volume(channels: usize, percent: u32) -> p::ChannelVolume {
    let mut v = p::ChannelVolume::empty();
    for _ in 0..channels {
        v.push(p::Volume::from_u32_clamped((u64::from(percent) * u64::from(p::Volume::NORM.as_u32()) / 100) as u32));
    }
    v
}

/// Level in percent and mute of the default output, the one the volume keys change.
pub fn output_level() -> AppResult<(u32, bool)> {
    with(|c| c.default_sink().map(|s| (percent(&s.cvolume), s.muted)))
}

pub fn set_output(level: Option<u32>, mute: Option<bool>) -> AppResult<()> {
    with(|c| {
        let sink = c.default_sink()?;
        if let Some(l) = level {
            c.tell(Command::SetSinkVolume(p::SetDeviceVolumeParams { device_index: Some(sink.index), device_name: None, volume: volume(sink.cvolume.channels().len(), l) }))?;
        }
        if let Some(mute) = mute {
            c.tell(Command::SetSinkMute(p::SetDeviceMuteParams { device_index: Some(sink.index), device_name: None, mute }))?;
        }
        Ok(())
    })
}

/// Sets every playback stream whose process `ours` accepts to a level in percent, unless it is there.
pub fn set_streams(level: u32, ours: impl Fn(u32) -> bool) -> AppResult<()> {
    with(|c| {
        let streams: p::SinkInputInfoList = c.ask(Command::GetSinkInputInfoList)?;
        for s in streams {
            let pid = s.props.get(p::Prop::ApplicationProcessId).and_then(|b| std::str::from_utf8(b).ok()?.trim_end_matches('\0').parse().ok());
            if percent(&s.cvolume) != level && pid.is_some_and(&ours) {
                // The stream may have ended since the list was read; the others still matter.
                c.send(Command::SetSinkInputVolume(p::SetStreamVolumeParams { index: s.index, volume: volume(s.cvolume.channels().len(), level) }))?;
                match p::read_ack_message(&mut c.sock) {
                    Ok(_) | Err(p::ProtocolError::ServerError(_)) => {}
                    Err(e) => return Err(err(e)),
                }
            }
        }
        Ok(())
    })
}

pub enum Change {
    /// An output, or which one is the default.
    Output,
    Stream,
}

/// Reports changes until the server goes away.
pub fn watch(on: impl Fn(Change)) -> AppResult<()> {
    let mut c = Conn::open()?;
    c.tell(Command::Subscribe(p::SubscriptionMask::SINK | p::SubscriptionMask::SINK_INPUT | p::SubscriptionMask::SERVER))?;
    c.sock.get_ref().set_read_timeout(None)?;
    loop {
        if let (_, Command::SubscribeEvent(e)) = p::read_command_message(&mut c.sock, c.version).map_err(err)? {
            match e.event_facility {
                p::SubscriptionEventFacility::Sink | p::SubscriptionEventFacility::Server => on(Change::Output),
                p::SubscriptionEventFacility::SinkInput if e.event_type != p::SubscriptionEventType::Removed => on(Change::Stream),
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_round_trip() {
        for l in [0, 1, 37, 95, 100, 125] {
            assert_eq!(percent(&volume(2, l)), l);
        }
    }

    /// Changes the volume by one percent and puts it back; needs a running sound server:
    /// cargo test --lib pulse -- --ignored --nocapture
    #[test]
    #[ignore]
    fn live_change_is_reported() {
        let (level, mute) = output_level().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = watch(|c| {
                if matches!(c, Change::Output) {
                    let _ = tx.send(output_level());
                }
            });
        });
        std::thread::sleep(Duration::from_millis(300));
        let other = if level > 0 { level - 1 } else { 1 };
        for to in [other, level, other, level] {
            let t = std::time::Instant::now();
            set_output(Some(to), None).unwrap();
            let set = t.elapsed();
            while rx.recv_timeout(Duration::from_secs(2)).expect("no report").unwrap() != (to, mute) {}
            eprintln!("{to}%: set in {set:?}, reported and read in {:?}", t.elapsed());
        }
        assert_eq!(output_level().unwrap(), (level, mute));
    }

    /// Boosts a silent stream of its own; needs a running sound server and `paplay`.
    #[test]
    #[ignore]
    fn live_stream_boost() {
        let mut play = std::process::Command::new("paplay").args(["--raw", "/dev/zero"]).spawn().unwrap();
        let pid = play.id();
        std::thread::sleep(Duration::from_millis(700));
        let read = || {
            with(|c| c.ask::<p::SinkInputInfoList>(Command::GetSinkInputInfoList)).unwrap().iter().find(|s| s.props.get(p::Prop::ApplicationProcessId).is_some_and(|b| b.starts_with(pid.to_string().as_bytes()))).map(|s| percent(&s.cvolume))
        };
        let set = set_streams(125, |x| x == pid);
        let boosted = read();
        let back = set_streams(100, |x| x == pid);
        let normal = read();
        let _ = play.kill();
        let _ = play.wait();
        set.unwrap();
        back.unwrap();
        assert_eq!((boosted, normal), (Some(125), Some(100)));
    }
}
