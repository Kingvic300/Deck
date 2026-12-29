//! Sharing files with devices on the same network (rustyfiles' "Ferry", so the two find each
//! other): mDNS discovery, encrypted transfer straight between the devices, no server. Off until
//! the user turns it on; an unknown device's files are always asked about first.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use rf_nearby::{Config, LinkKind, Nearby, NearbyListener, NetStatus, Offer, Peer, SpeedResult, TransferResult, Visibility};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use super::jobs::checked_all;
use crate::commands::{blocking, record, summary};
use crate::database::Db;
use crate::error::{AppError, AppResult};

#[derive(Default)]
pub struct Sharing(Mutex<Option<Arc<Nearby>>>);

struct Events(AppHandle);

impl Events {
    fn send(&self, kind: &str, mut v: Value) {
        v["kind"] = kind.into();
        let _ = self.0.emit("files-nearby", v);
    }
}

fn peer(p: &Peer) -> Value {
    let link = match p.link_kind {
        LinkKind::Wifi => "Wi-Fi",
        LinkKind::Ethernet => "Ethernet",
        _ => "",
    };
    json!({ "id": p.id, "name": p.name, "os": p.os, "trusted": p.trusted, "link": link, "estimate": p.estimate_bps, "rtt": p.rtt_ms })
}

fn offer(o: &Offer) -> Value {
    json!({ "id": o.id, "transfer": o.transfer, "fromId": o.from_id, "from": o.from_name, "os": o.from_os, "trusted": o.trusted, "names": o.names.iter().take(20).collect::<Vec<_>>(), "files": o.file_count, "bytes": o.total_bytes })
}

fn visibility(v: Visibility) -> &'static str {
    match v {
        Visibility::Off => "off",
        Visibility::Trusted => "trusted",
        Visibility::Everyone => "everyone",
    }
}

impl NearbyListener for Events {
    fn peers_changed(&self, peers: Vec<Peer>) {
        self.send("peers", json!({ "peers": peers.iter().map(peer).collect::<Vec<_>>() }));
    }
    fn offer(&self, o: Offer) {
        self.send("offer", json!({ "offer": offer(&o) }));
    }
    fn receiving(&self, o: Offer) {
        self.send("receiving", json!({ "offer": offer(&o) }));
    }
    fn progress(&self, transfer: u64, done: u64, total: u64) {
        self.send("progress", json!({ "transfer": transfer, "done": done, "total": total }));
    }
    fn finished(&self, transfer: u64, r: TransferResult) {
        let logged = match (&r.error, r.ok) {
            (_, true) => Ok(()),
            (e, _) => Err(AppError::Other(e.clone().unwrap_or("cancelled".into()))),
        };
        record(&self.0, "network sharing", &if r.paths.is_empty() { "sent files".into() } else { summary(&r.paths) }, &logged);
        self.send("finished", json!({ "transfer": transfer, "ok": r.ok, "cancelled": r.cancelled, "error": r.error, "paths": r.paths }));
        let _ = self.0.emit("files-changed", ());
    }
    fn pairing_code(&self, peer: String, code: String) {
        self.send("code", json!({ "peer": peer, "code": code }));
    }
    fn paired(&self, peer: String, ok: bool) {
        self.send("paired", json!({ "peer": peer, "ok": ok }));
    }
    fn visibility_changed(&self, v: Visibility) {
        self.send("visibility", json!({ "visibility": visibility(v) }));
    }
    fn speed_measured(&self, peer: String, r: SpeedResult) {
        self.send("speed", json!({ "peer": peer, "ok": r.ok, "up": r.up_bps, "down": r.down_bps, "rtt": r.rtt_ms, "error": r.error }));
    }
    fn status(&self, s: NetStatus) {
        let reason = match s {
            NetStatus::Ready => None,
            NetStatus::DiscoveryUnavailable { reason } => Some(reason),
        };
        self.send("status", json!({ "problem": reason }));
    }
}

fn inbox() -> PathBuf {
    let p = crate::filesystem::places().into_iter().find(|p| p.id == "downloads").map(|p| PathBuf::from(p.path));
    p.unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap_or("/tmp".into())))
}

fn state(app: &AppHandle) -> Value {
    let s = app.state::<Sharing>();
    let n = s.0.lock().unwrap();
    match &*n {
        None => json!({ "on": false, "visibility": "off", "peers": [], "trusted": [], "inbox": inbox() }),
        Some(n) => json!({
            "on": true,
            "visibility": visibility(n.visibility()),
            "peers": n.peers().iter().map(peer).collect::<Vec<_>>(),
            "trusted": n.trusted().iter().map(peer).collect::<Vec<_>>(),
            "inbox": inbox(),
        }),
    }
}

fn turn(app: &AppHandle, on: bool) -> AppResult<()> {
    let s = app.state::<Sharing>();
    let mut slot = s.0.lock().unwrap();
    if !on {
        if let Some(n) = slot.take() {
            n.stop();
        }
        return Ok(());
    }
    if slot.is_some() {
        return Ok(());
    }
    let dir = app.path().app_data_dir().map_err(|e| AppError::Other(e.to_string()))?.join("nearby");
    std::fs::create_dir_all(&dir)?;
    // The device's private key is kept here.
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default().trim().to_string();
    let db = app.state::<Db>();
    let config = Config {
        name: if host.is_empty() { "Linux".into() } else { host },
        os: "linux".into(),
        state_dir: dir.to_string_lossy().into_owned(),
        inbox: inbox().to_string_lossy().into_owned(),
        auto_accept_trusted: db.setting("nearbyAutoAccept")?.and_then(|v| v.as_bool()).unwrap_or(false),
        port: 0,
        discovery: true,
        everyone_minutes: 10,
        local_only: false,
    };
    let n = Nearby::start(config, Arc::new(Events(app.clone()))).map_err(|e| AppError::Other(e.to_string()))?;
    n.set_visibility(Visibility::Trusted);
    *slot = Some(n);
    Ok(())
}

/// At start, when the user left it on.
pub fn resume(app: AppHandle) {
    std::thread::spawn(move || {
        let on = app.state::<Db>().setting("nearbyEnabled").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false);
        if on {
            if let Err(e) = turn(&app, true) {
                log::warn!("network sharing did not start: {e}");
            }
        }
    });
}

#[tauri::command]
pub async fn nearby_state(app: AppHandle) -> AppResult<Value> {
    blocking(move || Ok(state(&app))).await
}

#[tauri::command]
pub async fn nearby_enable(app: AppHandle, on: bool) -> AppResult<Value> {
    let a = app.clone();
    let r = blocking(move || turn(&a, on).map(|_| state(&a))).await;
    record(&app, if on { "network sharing on" } else { "network sharing off" }, "network sharing", &r);
    r
}

/// `visibility`, `send`, `accept`, `reject`, `pair`, `confirm`, `forget`, `cancel`, `speed`.
#[tauri::command]
pub async fn nearby_do(app: AppHandle, action: String, id: Option<String>, number: Option<u64>, paths: Option<Vec<String>>, yes: Option<bool>) -> AppResult<Value> {
    blocking(move || {
        let n = app.state::<Sharing>().0.lock().unwrap().clone().ok_or_else(|| AppError::InvalidInput("network sharing is off".into()))?;
        let id = id.unwrap_or_default();
        let num = || number.ok_or_else(|| AppError::InvalidInput("missing number".into()));
        let e = |e: rf_nearby::NearbyError| AppError::Other(e.to_string());
        Ok(match action.as_str() {
            "visibility" => {
                n.set_visibility(match id.as_str() {
                    "everyone" => Visibility::Everyone,
                    "trusted" => Visibility::Trusted,
                    _ => return Err(AppError::InvalidInput("unknown visibility".into())),
                });
                state(&app)
            }
            "send" => {
                let list = checked_all(&paths.unwrap_or_default())?;
                json!(n.send(id, list.into_iter().map(|p| p.to_string_lossy().into_owned()).collect()).map_err(e)?)
            }
            // Always into Downloads: the other device never picks the place.
            "accept" => json!(n.accept(num()?, inbox().to_string_lossy().into_owned())),
            "reject" => json!(n.reject(num()?)),
            "pair" => json!(n.pair(id).map_err(e)?),
            "confirm" => json!(n.confirm_pairing(id, yes.unwrap_or(false))),
            "forget" => json!(n.forget(id).map_err(e)?),
            "cancel" => json!(n.cancel(num()?)),
            "speed" => json!(n.measure_speed(id).map_err(e)?),
            _ => return Err(AppError::InvalidInput("unknown action".into())),
        })
    })
    .await
}
