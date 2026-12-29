//! The file manager's heavier work: copy and move jobs with progress and questions, undo,
//! archives, conversion, colour tags, folder rules, Git status and sharing on the local network.
//! The engines behind archives, conversion and sharing are vendored from rustyfiles (MIT, see
//! `crates/README.md`); the copy engine follows its Linux one.

pub mod archives;
pub mod convert;
pub mod copy;
pub mod git;
pub mod jobs;
pub mod misc;
pub mod nearby;
pub mod rules;
pub mod tags;
pub mod undo;

use crate::error::AppError;

/// The engines report with `anyhow`; the whole chain is shown so the cause is not lost.
pub fn other(e: anyhow::Error) -> AppError {
    AppError::Other(format!("{e:#}"))
}
