//! Deck's own updates. The updater plugin's JavaScript API can't set a connect timeout, so on a
//! network that drops some connections one dead attempt used up the whole update. These commands
//! give up on a dead connection quickly and try again. The plugin still verifies the signature.

use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::error::{AppError, AppResult};

const ATTEMPTS: u32 = 6;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Longest silence allowed mid-transfer. There is no limit on the whole download, so a slow
/// connection can still finish.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const RETRY_PAUSE: Duration = Duration::from_secs(2);

/// The update found by the last check, and its verified bytes once downloaded.
#[derive(Default)]
pub struct Pending(Mutex<Option<(Update, Option<Vec<u8>>)>>);

#[derive(Serialize)]
pub struct Available {
    version: String,
    notes: Option<String>,
}

/// Connection trouble is worth another try; a bad signature or a malformed release is not.
fn retryable(e: &Error) -> bool {
    matches!(e, Error::Reqwest(_) | Error::Network(_))
}

fn app_error(e: Error) -> AppError {
    AppError::Other(match e {
        Error::Reqwest(_) => "Couldn’t reach GitHub. Check your internet connection and try again.".into(),
        e => e.to_string(),
    })
}

async fn with_retries<T, F: Future<Output = Result<T, Error>>>(pause: Duration, mut attempt: impl FnMut() -> F) -> Result<T, Error> {
    let mut n = 1;
    loop {
        match attempt().await {
            Err(e) if n < ATTEMPTS && retryable(&e) => {
                log::warn!("update attempt {n} of {ATTEMPTS} failed: {e:?}");
                n += 1;
                let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(pause)).await;
            }
            result => return result,
        }
    }
}

#[tauri::command]
pub async fn update_check(app: AppHandle, pending: State<'_, Pending>) -> AppResult<Option<Available>> {
    let updater = app
        .updater_builder()
        .configure_client(|c| c.connect_timeout(CONNECT_TIMEOUT).read_timeout(READ_TIMEOUT))
        .build()
        .map_err(app_error)?;
    let update = with_retries(RETRY_PAUSE, || updater.check()).await.map_err(app_error)?;
    let found = update.as_ref().map(|u| Available { version: u.version.clone(), notes: u.body.clone() });
    *pending.0.lock().unwrap() = update.map(|u| (u, None));
    Ok(found)
}

/// Downloads the update found by `update_check`, reporting percent done (null if unknown).
#[tauri::command]
pub async fn update_download(pending: State<'_, Pending>, on_progress: Channel<Option<u64>>) -> AppResult<()> {
    let update = pending.0.lock().unwrap().as_ref().map(|(u, _)| u.clone());
    let update = update.ok_or_else(|| AppError::InvalidInput("no update to download".into()))?;
    let bytes = with_retries(RETRY_PAUSE, || {
        let (update, on_progress) = (&update, &on_progress);
        async move {
            let mut done = 0u64;
            let mut last = None;
            let _ = on_progress.send(None);
            update
                .download(
                    |chunk, total| {
                        done += chunk as u64;
                        let percent = total.filter(|t| *t > 0).map(|t| done * 100 / t);
                        if percent != last {
                            last = percent;
                            let _ = on_progress.send(percent);
                        }
                    },
                    || {},
                )
                .await
        }
    })
    .await
    .map_err(app_error)?;
    *pending.0.lock().unwrap() = Some((update, Some(bytes)));
    Ok(())
}

/// Installs the downloaded update. The update stays available if this fails, for example when
/// the password prompt is dismissed.
#[tauri::command]
pub async fn update_install(pending: State<'_, Pending>) -> AppResult<()> {
    let ready = pending.0.lock().unwrap().clone();
    let Some((update, Some(bytes))) = ready else {
        return Err(AppError::InvalidInput("no downloaded update to install".into()));
    };
    tauri::async_runtime::spawn_blocking(move || update.install(bytes))
        .await
        .map_err(|e| AppError::Other(e.to_string()))?
        .map_err(app_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn run(fail_times: u32, error: fn() -> Error) -> (bool, u32) {
        let calls = Cell::new(0);
        let result = tauri::async_runtime::block_on(with_retries(Duration::ZERO, || {
            calls.set(calls.get() + 1);
            let fail = calls.get() <= fail_times;
            async move { if fail { Err(error()) } else { Ok(()) } }
        }));
        (result.is_ok(), calls.get())
    }

    #[test]
    fn retries_network_errors_only() {
        let network = || Error::Network("dropped".into());
        assert_eq!(run(0, network), (true, 1));
        assert_eq!(run(3, network), (true, 4));
        assert_eq!(run(u32::MAX, network), (false, ATTEMPTS));
        assert_eq!(run(1, || Error::ReleaseNotFound), (false, 1));
    }
}
