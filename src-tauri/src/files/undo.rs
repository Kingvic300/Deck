//! Undo and redo for file operations. What an operation did is a list of steps; undoing them
//! gives the list that does it again. Nothing is ever deleted for good here: taking back a copy
//! moves it to the Trash.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use super::copy::{exists, rename_no_replace};
use crate::commands::{blocking, record};
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::trash;

#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    Moved { from: PathBuf, to: PathBuf },
    Appeared { path: PathBuf },
    Trashed { path: PathBuf, id: String },
}

struct Entry {
    label: String,
    steps: Vec<Step>,
}

#[derive(Default)]
struct Stacks {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
}

#[derive(Default)]
pub struct Undo(Mutex<Stacks>);

const KEEP: usize = 100;

#[derive(Serialize, Clone)]
pub struct UndoState {
    undo: Option<String>,
    redo: Option<String>,
}

fn state(app: &AppHandle) -> UndoState {
    let undo = app.state::<Undo>();
    let s = undo.0.lock().unwrap();
    UndoState { undo: s.undo.last().map(|e| e.label.clone()), redo: s.redo.last().map(|e| e.label.clone()) }
}

/// Remembers an operation. Tags follow items that moved.
pub fn push(app: &AppHandle, label: impl Into<String>, steps: Vec<Step>) {
    if steps.is_empty() {
        return;
    }
    follow(app, &steps);
    {
        let undo = app.state::<Undo>();
        let mut s = undo.0.lock().unwrap();
        s.undo.push(Entry { label: label.into(), steps });
        let extra = s.undo.len().saturating_sub(KEEP);
        s.undo.drain(..extra);
        s.redo.clear();
    }
    let _ = app.emit("files-undo", state(app));
}

fn follow(app: &AppHandle, steps: &[Step]) {
    let db = app.state::<Db>();
    for s in steps {
        if let Step::Moved { from, to } = s {
            let _ = super::tags::moved(&db, from, to);
        }
    }
}

/// Moves items to the Trash and finds the entries they became, so undo restores exactly those.
pub fn trash_with_ids(paths: &[PathBuf]) -> AppResult<Vec<Step>> {
    let before: HashSet<String> = trash::list()?.into_iter().map(|e| e.id).collect();
    let text: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
    let moved = trash::move_to_trash(&text);
    let mut steps = Vec::new();
    for e in trash::list()? {
        let path = PathBuf::from(&e.original_path);
        if !before.contains(&e.id) && paths.contains(&path) {
            steps.push(Step::Trashed { path, id: e.id });
        }
    }
    match moved {
        // Some went and some did not: what went can still be undone by the caller.
        Err(e) if steps.is_empty() => Err(e),
        Err(e) => {
            log::warn!("move to trash stopped half way: {e}");
            Ok(steps)
        }
        Ok(()) => Ok(steps),
    }
}

/// Takes the steps back, last first. Returns the steps that would do them again, and what failed.
fn revert(steps: &[Step]) -> (Vec<Step>, Option<AppError>) {
    let mut back = Vec::new();
    for s in steps.iter().rev() {
        let r: AppResult<Step> = match s {
            Step::Moved { from, to } => (|| {
                if exists(from) {
                    return Err(AppError::Other(format!("“{}” exists again", name(from))));
                }
                if let Some(p) = from.parent() {
                    std::fs::create_dir_all(p)?;
                }
                move_back(to, from)?;
                Ok(Step::Moved { from: to.clone(), to: from.clone() })
            })(),
            Step::Appeared { path } if exists(path) => trash_with_ids(std::slice::from_ref(path)).and_then(|v| v.into_iter().next().ok_or_else(|| AppError::Other(format!("“{}” could not be moved to the Trash", name(path))))),
            Step::Appeared { path } => Err(AppError::Other(format!("“{}” is no longer there", name(path)))),
            Step::Trashed { path, id } => {
                if exists(path) {
                    Err(AppError::Other(format!("“{}” exists again", name(path))))
                } else {
                    trash::restore(std::slice::from_ref(id)).map(|_| Step::Appeared { path: path.clone() })
                }
            }
        };
        match r {
            Ok(step) => back.push(step),
            Err(e) => return (back, Some(e)),
        }
    }
    (back, None)
}

fn name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| p.display().to_string())
}

/// A rename, or for something that crossed file systems a copy and then a delete.
fn move_back(from: &Path, to: &Path) -> AppResult<()> {
    match rename_no_replace(from, to) {
        Err(e) if e.raw_os_error() == Some(libc::EXDEV) => {
            super::copy::transfer(vec![(from.to_path_buf(), to.to_path_buf())], true, &mut |_| None, &super::jobs::Job::silent(), &mut Vec::new())
        }
        r => Ok(r?),
    }
}

fn apply(app: &AppHandle, redo: bool) -> AppResult<String> {
    let entry = {
        let undo = app.state::<Undo>();
        let mut s = undo.0.lock().unwrap();
        if redo { s.redo.pop() } else { s.undo.pop() }
    }
    .ok_or_else(|| AppError::InvalidInput(if redo { "nothing to redo" } else { "nothing to undo" }.into()))?;
    let (back, error) = revert(&entry.steps);
    follow(app, &back);
    let label = entry.label;
    {
        let undo = app.state::<Undo>();
        let mut s = undo.0.lock().unwrap();
        if !back.is_empty() {
            let e = Entry { label: label.clone(), steps: back };
            if redo { s.undo.push(e) } else { s.redo.push(e) }
        }
    }
    let _ = app.emit("files-undo", state(app));
    match error {
        Some(e) => Err(AppError::Other(format!("Could not {} all of “{label}”: {e}", if redo { "redo" } else { "undo" }))),
        None => Ok(label),
    }
}

#[tauri::command]
pub async fn files_undo(app: AppHandle, redo: bool) -> AppResult<String> {
    let a = app.clone();
    let r = blocking(move || apply(&a, redo)).await;
    record(&app, if redo { "redo" } else { "undo" }, r.as_deref().unwrap_or("?"), &r);
    r
}

#[tauri::command]
pub fn files_undo_state(app: AppHandle) -> UndoState {
    state(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn move_steps_go_back_and_forth() {
        let d = std::env::temp_dir().join(format!("deck-undo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("b")).unwrap();
        std::fs::write(d.join("b/x"), "1").unwrap();
        let steps = vec![Step::Moved { from: d.join("gone/x"), to: d.join("b/x") }];
        let (back, e) = revert(&steps);
        assert!(e.is_none() && d.join("gone/x").exists());
        let (again, e) = revert(&back);
        assert!(e.is_none() && d.join("b/x").exists());
        assert_eq!(again, steps);
        // A name that is taken again stops the undo instead of replacing it.
        std::fs::write(d.join("gone/x"), "other").unwrap();
        assert!(revert(&steps).1.is_some());
        assert_eq!(std::fs::read_to_string(d.join("gone/x")).unwrap(), "other");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
