//! Long file jobs: each runs on its own thread, reports progress to the window about ten times
//! a second, and can be paused, cancelled, or stopped by a question about names that exist.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::copy::{self, Conflict, Resolve};
use super::undo::{self, Step};
use crate::commands::{record, summary};
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::checked;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Running,
    Asking,
    Done,
    Cancelled,
    Failed,
}

/// What the window shows of a job.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobView {
    id: u64,
    kind: &'static str,
    title: String,
    phase: Phase,
    paused: bool,
    items: u64,
    total_items: u64,
    bytes: u64,
    total_bytes: u64,
    current: String,
    /// Bytes per second over the whole run, pauses left out.
    rate: u64,
    error: Option<String>,
    /// An archive that needs a password: the window asks and starts the job again.
    needs_password: bool,
    question: Option<Vec<Conflict>>,
    /// Where the result is, to open or select.
    result: Vec<String>,
    notes: Vec<String>,
}

struct State_ {
    view: JobView,
    last_sent: Option<Instant>,
    active: Duration,
    since: Instant,
}

pub struct Job {
    app: Option<AppHandle>,
    state: Mutex<State_>,
    cancelled: AtomicBool,
    paused: AtomicBool,
    limit: AtomicU64,
    reply: Mutex<Option<mpsc::Sender<Option<Vec<Resolve>>>>>,
}

impl Job {
    fn new(app: Option<AppHandle>, id: u64, kind: &'static str, title: String) -> Job {
        let view = JobView {
            id,
            kind,
            title,
            phase: Phase::Running,
            paused: false,
            items: 0,
            total_items: 0,
            bytes: 0,
            total_bytes: 0,
            current: String::new(),
            rate: 0,
            error: None,
            needs_password: false,
            question: None,
            result: Vec::new(),
            notes: Vec::new(),
        };
        Job {
            app,
            state: Mutex::new(State_ { view, last_sent: None, active: Duration::ZERO, since: Instant::now() }),
            cancelled: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            limit: AtomicU64::new(0),
            reply: Mutex::new(None),
        }
    }

    /// A job nobody watches: for undo and tests.
    pub fn silent() -> Job {
        Job::new(None, 0, "copy", String::new())
    }

    fn change(&self, now: bool, f: impl FnOnce(&mut JobView)) {
        let view = {
            let mut s = self.state.lock().unwrap();
            f(&mut s.view);
            let Some(_) = &self.app else { return };
            if !now && s.last_sent.is_some_and(|t| t.elapsed() < Duration::from_millis(100)) {
                return;
            }
            s.last_sent = Some(Instant::now());
            let secs = (s.active + if s.view.paused { Duration::ZERO } else { s.since.elapsed() }).as_secs_f64();
            s.view.rate = if secs > 0.2 { (s.view.bytes as f64 / secs) as u64 } else { 0 };
            s.view.clone()
        };
        if let Some(app) = &self.app {
            let _ = app.emit("files-job", view);
        }
    }

    /// Waits while paused; true once cancelled.
    pub fn stopped(&self) -> bool {
        while self.paused.load(Relaxed) && !self.cancelled.load(Relaxed) {
            std::thread::sleep(Duration::from_millis(80));
        }
        self.cancelled.load(Relaxed)
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Relaxed)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Relaxed);
        if let Some(tx) = self.reply.lock().unwrap().take() {
            let _ = tx.send(None);
        }
    }

    fn pause(&self, on: bool) {
        self.paused.store(on, Relaxed);
        {
            let mut s = self.state.lock().unwrap();
            if on && !s.view.paused {
                let ran = s.since.elapsed();
                s.active += ran;
            }
            s.since = Instant::now();
        }
        self.change(true, |v| v.paused = on);
    }

    /// Bytes per second, when the user set a limit.
    pub fn limit(&self) -> Option<u64> {
        Some(self.limit.load(Relaxed)).filter(|l| *l > 0)
    }

    pub fn totals(&self, items: u64, bytes: u64) {
        self.change(true, |v| (v.total_items, v.total_bytes) = (items, bytes));
    }

    pub fn step(&self, p: &Path) {
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        self.change(false, |v| {
            v.items += 1;
            v.current = name;
        });
    }

    pub fn add_bytes(&self, n: u64) {
        self.change(false, |v| v.bytes += n);
    }

    /// An item that was renamed instead of copied: its bytes leave the total, or the speed lies.
    pub fn moved(&self, p: &Path, items: u64, bytes: u64) {
        let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        self.change(false, |v| {
            v.items += items;
            v.total_bytes = v.total_bytes.saturating_sub(bytes);
            v.current = name;
        });
    }

    pub fn progress(&self, bytes: u64, total: u64, current: &str) {
        self.change(false, |v| {
            (v.bytes, v.total_bytes) = (bytes, total);
            if !current.is_empty() {
                v.current = current.to_string();
            }
        });
    }

    pub fn result(&self, paths: impl IntoIterator<Item = PathBuf>) {
        let list: Vec<String> = paths.into_iter().map(|p| p.to_string_lossy().into_owned()).collect();
        self.state.lock().unwrap().view.result = list;
    }

    pub fn note(&self, text: String) {
        self.state.lock().unwrap().view.notes.push(text);
    }

    /// Shows the taken names in the window and waits. `None`: cancelled.
    pub fn ask(&self, conflicts: Vec<Conflict>) -> Option<Vec<Resolve>> {
        let (tx, rx) = mpsc::channel();
        *self.reply.lock().unwrap() = Some(tx);
        if self.is_cancelled() {
            return None;
        }
        self.change(true, |v| {
            v.phase = Phase::Asking;
            v.question = Some(conflicts);
        });
        let answer = rx.recv().ok().flatten();
        self.change(true, |v| {
            v.phase = Phase::Running;
            v.question = None;
        });
        self.state.lock().unwrap().since = Instant::now();
        answer
    }
}

#[derive(Default)]
pub struct Jobs {
    list: Mutex<Vec<Arc<Job>>>,
    next: AtomicU64,
}

impl Jobs {
    fn find(&self, id: u64) -> AppResult<Arc<Job>> {
        self.list.lock().unwrap().iter().find(|j| j.state.lock().unwrap().view.id == id).cloned().ok_or_else(|| AppError::InvalidInput("that job is gone".into()))
    }
}

/// Starts a job. `work` fills the undo steps; they are kept whatever the outcome.
pub fn start(app: &AppHandle, kind: &'static str, title: String, target: String, work: impl FnOnce(&Job, &mut Vec<Step>) -> AppResult<()> + Send + 'static) -> u64 {
    let jobs = app.state::<Jobs>();
    let id = jobs.next.fetch_add(1, Relaxed) + 1;
    let job = Arc::new(Job::new(Some(app.clone()), id, kind, title.clone()));
    let mb = app.state::<Db>().setting("filesSpeedLimit").ok().flatten().and_then(|v| v.as_u64()).unwrap_or(0);
    job.limit.store(mb * 1024 * 1024, Relaxed);
    {
        let mut list = jobs.list.lock().unwrap();
        // Finished jobs stay for the status center, up to a point.
        while list.len() > 60 {
            let Some(i) = list.iter().position(|j| !matches!(j.state.lock().unwrap().view.phase, Phase::Running | Phase::Asking)) else { break };
            list.remove(i);
        }
        list.push(job.clone());
    }
    job.change(true, |_| {});
    let app = app.clone();
    std::thread::spawn(move || {
        let mut steps = Vec::new();
        // A crash in a decoder must end as a failed job, not as one that runs forever.
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&job, &mut steps))).unwrap_or_else(|_| Err(AppError::Other("this file made the job stop unexpectedly".into())));
        undo::push(&app, title, steps);
        let cancelled = job.is_cancelled();
        let logged = if cancelled { Err(AppError::Other("cancelled".into())) } else { r };
        record(&app, kind, &target, &logged);
        job.change(true, |v| {
            v.question = None;
            v.phase = match &logged {
                _ if cancelled => Phase::Cancelled,
                Ok(()) => Phase::Done,
                Err(e) => {
                    v.error = Some(e.to_string());
                    Phase::Failed
                }
            };
        });
        let _ = app.emit("files-changed", ());
    });
    id
}

/// An engine's `anyhow` error: a password question is marked, so the window can ask.
pub fn engine_error(job: &Job, e: anyhow::Error) -> AppError {
    if e.downcast_ref::<rf_archive::PasswordError>().is_some() {
        job.state.lock().unwrap().view.needs_password = true;
    }
    super::other(e)
}

pub fn checked_all(paths: &[String]) -> AppResult<Vec<PathBuf>> {
    if paths.is_empty() {
        return Err(AppError::InvalidInput("nothing is selected".into()));
    }
    paths.iter().map(|p| checked(p)).collect()
}

pub fn count(paths: &[String]) -> String {
    match paths {
        [one] => format!("“{}”", one.rsplit('/').next().unwrap_or(one)),
        _ => format!("{} items", paths.len()),
    }
}

#[tauri::command]
pub fn files_jobs(jobs: State<Jobs>) -> Vec<JobView> {
    jobs.list.lock().unwrap().iter().map(|j| j.state.lock().unwrap().view.clone()).collect()
}

#[tauri::command]
pub fn files_job_control(jobs: State<Jobs>, id: u64, action: String) -> AppResult<()> {
    let job = jobs.find(id)?;
    match action.as_str() {
        "pause" => job.pause(true),
        "resume" => job.pause(false),
        "cancel" => job.cancel(),
        "dismiss" => jobs.list.lock().unwrap().retain(|j| {
            let v = &j.state.lock().unwrap().view;
            v.id != id || matches!(v.phase, Phase::Running | Phase::Asking)
        }),
        _ => return Err(AppError::InvalidInput("unknown action".into())),
    }
    Ok(())
}

/// The answers to a job's question, in its order; `null` cancels the job.
#[tauri::command]
pub fn files_job_answer(jobs: State<Jobs>, id: u64, answers: Option<Vec<Resolve>>) -> AppResult<()> {
    let job = jobs.find(id)?;
    match answers {
        None => job.cancel(),
        Some(a) => {
            if let Some(tx) = job.reply.lock().unwrap().take() {
                let _ = tx.send(Some(a));
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn files_transfer(app: AppHandle, paths: Vec<String>, dest: String, mv: bool) -> AppResult<u64> {
    let (sources, to) = (checked_all(&paths)?, checked(&dest)?);
    let pairs = copy::into_folder(&sources, &to, mv)?;
    let what = if mv { "Move" } else { "Copy" };
    let title = format!("{what} {} to {}", count(&paths), to.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or("/".into()));
    let target = format!("{} -> {dest}", summary(&paths));
    Ok(start(&app, if mv { "move" } else { "copy" }, title, target, move |job, steps| {
        let tops: Vec<PathBuf> = pairs.iter().map(|p| p.1.clone()).collect();
        copy::transfer(pairs, mv, &mut |c| job.ask(c), job, steps)?;
        job.result(tops);
        Ok(())
    }))
}

/// Copies each item beside itself.
#[tauri::command]
pub fn files_duplicate(app: AppHandle, paths: Vec<String>) -> AppResult<u64> {
    let sources = checked_all(&paths)?;
    Ok(start(&app, "copy", format!("Duplicate {}", count(&paths)), summary(&paths), move |job, steps| {
        let mut pairs = Vec::new();
        for s in &sources {
            pairs.extend(copy::into_folder(std::slice::from_ref(s), s.parent().unwrap_or(Path::new("/")), false)?);
        }
        let tops: Vec<PathBuf> = pairs.iter().map(|p| p.1.clone()).collect();
        copy::transfer(pairs, false, &mut |c| job.ask(c), job, steps)?;
        job.result(tops);
        Ok(())
    }))
}

/// Deletes for good, past the Trash. The window confirms first.
#[tauri::command]
pub fn files_delete(app: AppHandle, paths: Vec<String>) -> AppResult<u64> {
    let list = checked_all(&paths)?;
    let home = std::env::var("HOME").unwrap_or_default();
    // Never the system, the home folder, or anything they are inside of.
    for p in &list {
        if p.components().count() < 3 || Path::new(&home).starts_with(p) {
            return Err(AppError::InvalidInput(format!("Deck does not delete “{}”", p.display())));
        }
    }
    Ok(start(&app, "delete permanently", format!("Delete {}", count(&paths)), summary(&paths), move |job, _| copy::delete(&list, job)))
}
