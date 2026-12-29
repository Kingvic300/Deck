//! Archives: look inside, extract all or a part, create, and edit in place.

use std::path::{Path, PathBuf};

use rf_archive::{Format, Options, PasswordError, Place, Taken};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::copy::{self, Conflict};
use super::jobs::{checked_all, count, engine_error, start, Job};
use super::undo::Step;
use super::other;
use crate::commands::{blocking, summary};
use crate::error::{AppError, AppResult};
use crate::filesystem::{checked, checked_name};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveItem {
    path: String,
    size: u64,
    packed: u64,
    is_dir: bool,
    modified: Option<i64>,
    encrypted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    items: Vec<ArchiveItem>,
    truncated: bool,
    editable: bool,
    /// "required" or "wrong": nothing could be listed without the right password.
    password: Option<&'static str>,
}

const MAX_SHOWN: usize = 100_000;

fn options(password: Option<String>) -> Options {
    Options { password: password.filter(|p| !p.is_empty()), ..Default::default() }
}

fn list(path: &str, password: Option<String>) -> AppResult<ArchiveListing> {
    let p = checked(path)?;
    let editable = rf_archive::is_editable(&p) && crate::filesystem::writable(p.parent().unwrap_or(Path::new("/")));
    match rf_archive::list_with(&p, &options(password)) {
        Ok(list) => Ok(ArchiveListing {
            truncated: list.len() > MAX_SHOWN,
            items: list
                .into_iter()
                .take(MAX_SHOWN)
                .map(|e| ArchiveItem { path: e.path, size: e.size, packed: e.packed, is_dir: e.is_dir, modified: (e.modified_ms > 0).then_some(e.modified_ms), encrypted: e.encrypted })
                .collect(),
            editable,
            password: None,
        }),
        Err(e) => match e.downcast_ref::<PasswordError>() {
            Some(p) => Ok(ArchiveListing { items: vec![], truncated: false, editable, password: Some(if *p == PasswordError::Wrong { "wrong" } else { "required" }) }),
            None => Err(other(e)),
        },
    }
}

#[tauri::command]
pub async fn files_archive_list(path: String, password: Option<String>) -> AppResult<ArchiveListing> {
    blocking(move || list(&path, password)).await
}

fn run<T>(job: &Job, r: anyhow::Result<T>) -> AppResult<Option<T>> {
    match r {
        Ok(v) => Ok(Some(v)),
        Err(e) if e.downcast_ref::<rf_archive::Cancelled>().is_some() => Ok(None),
        Err(e) => Err(engine_error(job, e)),
    }
}

/// A folder of our own beside the destination, so what is extracted arrives with a rename.
struct Aside(PathBuf);

impl Aside {
    fn new(dest: &Path) -> std::io::Result<Aside> {
        for n in 0.. {
            let p = dest.join(format!(".deck-extract-{}-{n}", std::process::id()));
            match std::fs::create_dir(&p) {
                Ok(()) => return Ok(Aside(p)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        unreachable!()
    }
}

impl Drop for Aside {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn extract(archive: &Path, dest: &Path, only: Vec<String>, password: Option<String>, named: bool, job: &Job, steps: &mut Vec<Step>) -> AppResult<()> {
    let aside = Aside::new(dest)?;
    let mut opts = options(password);
    opts.only = only.clone();
    let mut progress = |p: rf_archive::Progress| job.progress(p.done_bytes, p.total_bytes, &p.current);
    let stop = || job.stopped();
    // Unpacked aside first: a broken archive or a wrong password leaves nothing half done.
    let inner = if only.is_empty() {
        let place = if named { Place::Named } else { Place::Smart };
        let r = rf_archive::extract_asking(archive, &aside.0, place, &opts, &mut |c| Some(vec![Taken::KeepBoth; c.len()]), &mut progress, &stop);
        if run(job, r)?.is_none() {
            return Ok(());
        }
        std::fs::read_dir(&aside.0)?.flatten().map(|e| e.path()).collect::<Vec<_>>()
    } else {
        if run(job, rf_archive::extract_with(archive, &aside.0, &opts, &mut progress, &stop))?.is_none() {
            return Ok(());
        }
        // The chosen items themselves, without the folders above them in the archive.
        only.iter().map(|o| aside.0.join(o.trim_matches('/'))).filter(|p| copy::exists(p) && p.starts_with(&aside.0)).collect()
    };
    if inner.is_empty() {
        return Err(AppError::Other("the archive gave no files".into()));
    }
    let pairs = copy::into_folder(&inner, dest, true)?;
    let tops: Vec<PathBuf> = pairs.iter().map(|p| p.1.clone()).collect();
    let mut moved = Vec::new();
    let r = copy::transfer(pairs, true, &mut |c| job.ask(from_archive(c, archive)), job, &mut moved);
    // They came out of the archive, not from the folder aside: undo takes them away.
    steps.extend(moved.into_iter().map(|s| match s {
        Step::Moved { to, .. } => Step::Appeared { path: to },
        s => s,
    }));
    r?;
    job.result(tops);
    Ok(())
}

/// In the question, the source is the archive, not our temporary folder.
fn from_archive(mut c: Vec<Conflict>, archive: &Path) -> Vec<Conflict> {
    for c in &mut c {
        c.src = format!("{}/{}", archive.display(), c.src.rsplit('/').next().unwrap_or(""));
    }
    c
}

/// `only` empty: everything. `named`: into a folder named after the archive even for one file.
#[tauri::command]
pub fn files_archive_extract(app: AppHandle, path: String, dest: String, only: Vec<String>, password: Option<String>, named: bool) -> AppResult<u64> {
    let (p, to) = (checked(&path)?, checked(&dest)?);
    if only.iter().any(|o| o.split('/').any(|c| c == "..")) {
        return Err(AppError::InvalidInput("`..` is not allowed in paths".into()));
    }
    Ok(start(&app, "extract archive", format!("Extract {}", count(std::slice::from_ref(&path))), path.clone(), move |job, steps| extract(&p, &to, only, password, named, job, steps)))
}

#[tauri::command]
pub fn files_archive_create(app: AppHandle, paths: Vec<String>, dest: String, name: String, format: String, level: u32, password: Option<String>, volume_mb: Option<u64>) -> AppResult<u64> {
    let sources = checked_all(&paths)?;
    let f = match format.as_str() {
        "zip" => Format::Zip,
        "7z" => Format::SevenZ,
        "tar.zst" => Format::TarZst,
        "tar.gz" => Format::TarGz,
        "tar" => Format::Tar,
        _ => return Err(AppError::InvalidInput("unknown archive format".into())),
    };
    let password = password.filter(|p| !p.is_empty());
    if password.is_some() && !f.encrypts() {
        return Err(AppError::InvalidInput("only .zip and .7z archives can have a password".into()));
    }
    let suffix = format!(".{}", f.extension());
    let name = checked_name(&name)?;
    let to = checked(&dest)?.join(format!("{}{suffix}", name.strip_suffix(&suffix).unwrap_or(name)));
    let opts = rf_archive::CompressOptions { password, dict_size: None, volume_size: volume_mb.filter(|v| *v > 0).map(|v| v * 1024 * 1024) };
    Ok(start(&app, "create archive", format!("Compress {}", count(&paths)), format!("{} -> {}", summary(&paths), to.display()), move |job, steps| {
        let r = rf_archive::compress_with(&sources, &to, f, level.min(9), &opts, &mut |p| job.progress(p.done_bytes, p.total_bytes, &p.current), &|| job.stopped());
        let Some(done) = run(job, r)? else { return Ok(()) };
        // In parts, the result is the first of several files; those are not taken back as one.
        if done.path.exists() {
            steps.push(Step::Appeared { path: done.path.clone() });
        }
        job.result([done.path]);
        Ok(())
    }))
}

/// Changes inside an archive: "add" (`items` are files on disk, `at` the folder inside), "delete"
/// (`items` are inner paths), "rename" (`items[0]` to `at`), "folder" (`items[0]` new in `at`).
#[tauri::command]
pub fn files_archive_edit(app: AppHandle, path: String, action: String, items: Vec<String>, at: String, password: Option<String>) -> AppResult<u64> {
    let p = checked(&path)?;
    if items.is_empty() {
        return Err(AppError::InvalidInput("nothing is selected".into()));
    }
    let what = match action.as_str() {
        "add" => format!("Add {} to", count(&items)),
        "delete" => format!("Delete {} from", count(&items)),
        "rename" => "Rename in".into(),
        "folder" => "New folder in".into(),
        _ => return Err(AppError::InvalidInput("unknown action".into())),
    };
    let sources = if action == "add" { checked_all(&items)? } else { vec![] };
    if sources.iter().any(|s| p.starts_with(s)) {
        return Err(AppError::InvalidInput("an archive cannot be put inside itself".into()));
    }
    Ok(start(&app, "edit archive", format!("{what} {}", count(std::slice::from_ref(&path))), path.clone(), move |job, _| {
        let opts = options(password);
        let mut progress = |x: rf_archive::Progress| job.progress(x.done_bytes, x.total_bytes, &x.current);
        let stop = || job.stopped();
        let r = match action.as_str() {
            "add" => rf_archive::add(&p, &sources, &at, &opts, &mut progress, &stop),
            "delete" => rf_archive::delete(&p, &items, &opts, &mut progress, &stop),
            "rename" => rf_archive::rename(&p, &items[0], &at, &opts, &mut progress, &stop),
            _ => rf_archive::create_dir(&p, &at, &items[0], &opts, &mut progress, &stop),
        };
        run(job, r).map(|_| ())
    }))
}

/// Unpacks one file to Deck's cache to look at it, and returns where it is.
#[tauri::command]
pub async fn files_archive_peek(app: AppHandle, path: String, inner: String, password: Option<String>) -> AppResult<String> {
    let cache = app.path().app_cache_dir().map_err(|e| AppError::Other(e.to_string()))?.join("archive-peek");
    blocking(move || {
        let p = checked(&path)?;
        let rel = Path::new(inner.trim_matches('/'));
        if !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
            return Err(AppError::InvalidInput("invalid name in the archive".into()));
        }
        use sha2::Digest;
        let m = std::fs::metadata(&p)?;
        let key = format!("{:x}", sha2::Sha256::digest(format!("{path}\0{inner}\0{}\0{:?}", m.len(), m.modified().ok()).as_bytes()));
        let dir = cache.join(&key[..24]);
        // Old peeks go, so private files do not pile up in the cache.
        for e in std::fs::read_dir(&cache).into_iter().flatten().flatten() {
            let old = e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|d| d.as_secs() > 24 * 3600));
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
        let file = dir.join(rel);
        if !file.is_file() {
            std::fs::create_dir_all(&dir)?;
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&cache, std::fs::Permissions::from_mode(0o700))?;
            let mut opts = options(password);
            opts.only = vec![inner.clone()];
            opts.max_bytes = Some(2 << 30);
            if let Err(e) = rf_archive::extract_with(&p, &dir, &opts, &mut |_| {}, &|| false) {
                let _ = std::fs::remove_dir_all(&dir);
                return Err(other(e));
            }
        }
        if !file.is_file() {
            return Err(AppError::Other("this item could not be unpacked".into()));
        }
        Ok(file.to_string_lossy().into_owned())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_list_edit_extract() {
        let d = std::env::temp_dir().join(format!("deck-arch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("in/sub")).unwrap();
        std::fs::create_dir_all(d.join("out")).unwrap();
        std::fs::write(d.join("in/a.txt"), "small a").unwrap();
        std::fs::write(d.join("in/A.txt"), "big A").unwrap();
        std::fs::write(d.join("in/sub/b.txt"), "b").unwrap();
        for (f, password) in [(Format::Zip, Some("pw")), (Format::SevenZ, Some("pw")), (Format::TarZst, None), (Format::TarGz, None)] {
            let to = d.join(format!("x.{}", f.extension()));
            let o = rf_archive::CompressOptions { password: password.map(String::from), ..Default::default() };
            rf_archive::compress_with(&[d.join("in")], &to, f, 5, &o, &mut |_| {}, &|| false).unwrap();
            let s = to.to_str().unwrap();
            if password.is_some() {
                assert!(extract(&to, &d.join("out"), vec![], None, false, &Job::silent(), &mut vec![]).is_err());
                assert_eq!(std::fs::read_dir(d.join("out")).unwrap().count(), 0, "{s}: nothing is left behind");
            }
            let pw = password.map(String::from);
            assert!(list(s, pw.clone()).unwrap().items.iter().any(|i| i.path.ends_with("sub/b.txt")));
            // One name must not bring the other that differs only in case.
            let mut steps = vec![];
            extract(&to, &d.join("out"), vec!["in/a.txt".into()], pw.clone(), false, &Job::silent(), &mut steps).unwrap();
            assert_eq!(std::fs::read_dir(d.join("out")).unwrap().count(), 1);
            assert_eq!(steps, vec![Step::Appeared { path: d.join("out/a.txt") }]);
            assert_eq!(std::fs::read_to_string(d.join("out/a.txt")).unwrap(), "small a");
            std::fs::remove_file(d.join("out/a.txt")).unwrap();
            rf_archive::delete(&to, &["in/a.txt".into()], &options(pw.clone()), &mut |_| {}, &|| false).unwrap();
            let left = list(s, pw).unwrap();
            assert!(left.items.iter().any(|i| i.path == "in/A.txt") && !left.items.iter().any(|i| i.path == "in/a.txt"));
        }
        std::fs::remove_dir_all(&d).unwrap();
    }
}
