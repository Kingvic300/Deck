//! Copy and move. Everything is planned first: folders that meet a folder of the same name are
//! merged, every other name that is taken becomes one question, and the answers come back in one
//! go. A replaced item goes to the Trash, never away for good, so every job can be undone.
//! Adapted from rustyfiles' Linux engine (MIT, (c) 2026 Özer Güzel).

use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::jobs::Job;
use super::undo::{trash_with_ids, Step};
use crate::error::{AppError, AppResult};

/// A name that is taken where something is about to arrive.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conflict {
    pub src: String,
    pub dst: String,
    pub src_dir: bool,
    pub dst_dir: bool,
    pub src_size: u64,
    pub dst_size: u64,
    pub src_time: i64,
    pub dst_time: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resolve {
    Replace,
    Skip,
    KeepBoth,
}

pub fn exists(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok()
}

fn is_real_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.is_dir())
}

fn time(m: &fs::Metadata) -> i64 {
    m.mtime() * 1000
}

/// `name (2).ext`, `name (3).ext`… the first one free, also among the names already promised.
pub fn free_name(dir: &Path, name: &str, is_dir: bool, taken: &HashSet<PathBuf>) -> PathBuf {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 && !is_dir => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !exists(p) && !taken.contains(p)).expect("unbounded search")
}

/// Renames without ever replacing something that is there.
pub fn rename_no_replace(from: &Path, to: &Path) -> std::io::Result<()> {
    let c = |p: &Path| std::ffi::CString::new(p.as_os_str().as_bytes()).map_err(|_| std::io::Error::from(ErrorKind::InvalidInput));
    let (f, t) = (c(from)?, c(to)?);
    // SAFETY: both strings are NUL-terminated and outlive the call.
    let r = unsafe { libc::syscall(libc::SYS_renameat2, libc::AT_FDCWD, f.as_ptr(), libc::AT_FDCWD, t.as_ptr(), libc::RENAME_NOREPLACE) };
    if r == 0 {
        return Ok(());
    }
    let e = std::io::Error::last_os_error();
    // Some file systems (FUSE, older NFS) don't know the flag.
    if matches!(e.raw_os_error(), Some(libc::EINVAL | libc::ENOSYS)) {
        if exists(to) {
            return Err(ErrorKind::AlreadyExists.into());
        }
        return fs::rename(from, to);
    }
    Err(e)
}

struct Item {
    src: PathBuf,
    dst: PathBuf,
}

#[derive(Default)]
struct Plan {
    items: Vec<Item>,
    /// Folders whose content is merged into one that is there; a move removes them when empty.
    merged: Vec<PathBuf>,
    conflicts: Vec<(usize, Conflict)>,
}

fn plan_one(src: &Path, dst: PathBuf, plan: &mut Plan) -> std::io::Result<()> {
    let sm = fs::symlink_metadata(src)?;
    let Ok(dm) = fs::symlink_metadata(&dst) else {
        plan.items.push(Item { src: src.into(), dst });
        return Ok(());
    };
    if sm.is_dir() && dm.is_dir() {
        let mut children: Vec<_> = fs::read_dir(src)?.collect::<Result<_, _>>()?;
        children.sort_by_key(|e| e.file_name());
        for c in children {
            plan_one(&c.path(), dst.join(c.file_name()), plan)?;
        }
        plan.merged.push(src.into());
        return Ok(());
    }
    plan.conflicts.push((
        plan.items.len(),
        Conflict {
            src: src.to_string_lossy().into_owned(),
            dst: dst.to_string_lossy().into_owned(),
            src_dir: sm.is_dir(),
            dst_dir: dm.is_dir(),
            src_size: sm.len(),
            dst_size: dm.len(),
            src_time: time(&sm),
            dst_time: time(&dm),
        },
    ));
    plan.items.push(Item { src: src.into(), dst });
    Ok(())
}

fn measure(p: &Path, items: &mut u64, bytes: &mut u64) {
    let Ok(m) = fs::symlink_metadata(p) else { return };
    *items += 1;
    if m.is_dir() {
        for e in fs::read_dir(p).into_iter().flatten().flatten() {
            measure(&e.path(), items, bytes);
        }
    } else if m.is_file() {
        *bytes += m.len();
    }
}

/// Copies one file through a hidden part file, so a broken copy never sits under the real name.
/// `Ok(false)`: cancelled.
fn copy_file(src: &Path, dst: &Path, flush: bool, job: &Job) -> std::io::Result<bool> {
    let m = fs::symlink_metadata(src)?;
    if m.file_type().is_symlink() {
        std::os::unix::fs::symlink(fs::read_link(src)?, dst)?;
        return Ok(true);
    }
    if !m.is_file() {
        return Err(std::io::Error::other("sockets, pipes and devices are not copied"));
    }
    let mut from = fs::File::open(src)?;
    let name = dst.file_name().unwrap_or_default().to_string_lossy();
    // A long name leaves no room for the suffix, so the part file has a short name of its own.
    let part = dst.with_file_name(format!(".deck-part-{}-{}", std::process::id(), name.chars().take(40).collect::<String>()));
    let mut to = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&part)?;
    let done = (|| -> std::io::Result<bool> {
        let mut buf = vec![0u8; 1 << 20];
        let (started, mut copied) = (Instant::now(), 0u64);
        loop {
            if job.stopped() {
                return Ok(false);
            }
            let n = match from.read(&mut buf) {
                Ok(n) => n,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            if n == 0 {
                break;
            }
            to.write_all(&buf[..n])?;
            copied += n as u64;
            job.add_bytes(n as u64);
            if let Some(limit) = job.limit() {
                let due = Duration::from_secs_f64(copied as f64 / limit as f64);
                if let Some(wait) = due.checked_sub(started.elapsed()) {
                    std::thread::sleep(wait.min(Duration::from_secs(1)));
                }
            }
        }
        to.set_permissions(fs::Permissions::from_mode(m.mode() & 0o7777))?;
        if let (Ok(a), Ok(t)) = (m.accessed(), m.modified()) {
            let _ = to.set_times(fs::FileTimes::new().set_accessed(a).set_modified(t));
        }
        if flush {
            to.sync_all()?;
        }
        rename_no_replace(&part, dst)?;
        Ok(true)
    })();
    if !matches!(done, Ok(true)) {
        let _ = fs::remove_file(&part);
    }
    done
}

/// Copies a file or a folder to a name that is free. `false`: cancelled.
fn copy_tree(src: &Path, dst: &Path, flush: bool, job: &Job, errors: &mut Vec<String>) -> bool {
    if job.stopped() {
        return false;
    }
    let mut fail = |p: &Path, e: std::io::Error| errors.push(format!("{}: {e}", p.display()));
    let m = match fs::symlink_metadata(src) {
        Ok(m) => m,
        Err(e) => {
            fail(src, e);
            return true;
        }
    };
    job.step(src);
    if !m.is_dir() {
        return match copy_file(src, dst, flush, job) {
            Ok(done) => done,
            Err(e) => {
                fail(src, e);
                true
            }
        };
    }
    if let Err(e) = fs::create_dir(dst) {
        fail(dst, e);
        return true;
    }
    let children: Vec<_> = match fs::read_dir(src) {
        Ok(r) => r.flatten().collect(),
        Err(e) => {
            fail(src, e);
            return true;
        }
    };
    for c in children {
        if !copy_tree(&c.path(), &dst.join(c.file_name()), flush, job, errors) {
            return false;
        }
    }
    // Last, or a read-only folder could not be filled.
    let _ = fs::set_permissions(dst, fs::Permissions::from_mode(m.mode() & 0o7777));
    true
}

fn remove(p: &Path) -> std::io::Result<()> {
    if is_real_dir(p) {
        fs::remove_dir_all(p)
    } else {
        fs::remove_file(p)
    }
}

/// Where each source goes: a folder, or a name of its own (duplicates, rules).
pub fn into_folder(sources: &[PathBuf], dest: &Path, mv: bool) -> AppResult<Vec<(PathBuf, PathBuf)>> {
    if !dest.is_dir() {
        return Err(AppError::InvalidInput("the destination is not a folder".into()));
    }
    // An item inside another selected folder travels with it.
    let chosen: HashSet<&Path> = sources.iter().map(PathBuf::as_path).collect();
    let mut taken = HashSet::new();
    let mut out = Vec::new();
    for src in sources {
        if mv && src.ancestors().skip(1).any(|a| chosen.contains(a)) {
            continue;
        }
        let name = src.file_name().ok_or_else(|| AppError::InvalidInput("the file system itself cannot be copied".into()))?;
        if dest.starts_with(src) && is_real_dir(src) {
            if mv && src.parent() == Some(dest) {
                continue;
            }
            return Err(AppError::InvalidInput(format!("cannot put “{}” inside itself", name.to_string_lossy())));
        }
        let mut to = dest.join(name);
        if to == *src || taken.contains(&to) {
            if to == *src && mv {
                continue;
            }
            // A copy beside itself, or two sources with one name, keep both without a question.
            to = free_name(dest, &name.to_string_lossy(), is_real_dir(src), &taken);
        }
        taken.insert(to.clone());
        out.push((src.clone(), to));
    }
    Ok(out)
}

/// Runs the copy or the move. The steps to undo are recorded as they happen, so a job that was
/// cancelled or failed half way can be undone too.
pub fn transfer(pairs: Vec<(PathBuf, PathBuf)>, mv: bool, ask: &mut dyn FnMut(Vec<Conflict>) -> Option<Vec<Resolve>>, job: &Job, steps: &mut Vec<Step>) -> AppResult<()> {
    let mut plan = Plan::default();
    let mut errors = Vec::new();
    for (src, dst) in pairs {
        if let Err(e) = plan_one(&src, dst, &mut plan) {
            errors.push(format!("{}: {e}", src.display()));
        }
    }

    let mut skip = vec![false; plan.items.len()];
    if !plan.conflicts.is_empty() {
        let list: Vec<Conflict> = plan.conflicts.iter().map(|(_, c)| c.clone()).collect();
        let Some(answers) = ask(list) else {
            job.cancel();
            return Ok(());
        };
        let mut taken: HashSet<PathBuf> = plan.items.iter().map(|i| i.dst.clone()).collect();
        let mut replaced = Vec::new();
        for (n, (i, c)) in plan.conflicts.iter().enumerate() {
            match answers.get(n).copied().unwrap_or(Resolve::Skip) {
                Resolve::Skip => skip[*i] = true,
                Resolve::KeepBoth => {
                    let old = &plan.items[*i].dst;
                    let to = free_name(old.parent().unwrap_or(Path::new("/")), &old.file_name().unwrap_or_default().to_string_lossy(), c.src_dir, &taken);
                    taken.insert(to.clone());
                    plan.items[*i].dst = to;
                }
                // Something can be moved over what it is a part of; that would trash the source.
                Resolve::Replace if plan.items[*i].src.starts_with(&plan.items[*i].dst) => {
                    skip[*i] = true;
                    errors.push(format!("{}: it holds the item that should replace it", c.dst));
                }
                Resolve::Replace => replaced.push(plan.items[*i].dst.clone()),
            }
        }
        if !replaced.is_empty() {
            steps.extend(trash_with_ids(&replaced)?);
        }
    }
    let mut n = 0;
    plan.items.retain(|_| {
        n += 1;
        !skip[n - 1]
    });
    let skipped = skip.iter().any(|s| *s);

    let (mut items, mut bytes) = (0, 0);
    for i in &plan.items {
        measure(&i.src, &mut items, &mut bytes);
    }
    job.totals(items, bytes);

    for Item { src, dst } in &plan.items {
        if job.stopped() {
            return Ok(());
        }
        if mv {
            match rename_no_replace(src, dst) {
                Ok(()) => {
                    let (mut i, mut b) = (0, 0);
                    measure(dst, &mut i, &mut b);
                    job.moved(dst, i, b);
                    steps.push(Step::Moved { from: src.clone(), to: dst.clone() });
                    continue;
                }
                Err(e) if e.raw_os_error() == Some(libc::EXDEV) => {}
                Err(e) => {
                    errors.push(format!("{}: {e}", src.display()));
                    continue;
                }
            }
        }
        let before = errors.len();
        let free = !exists(dst);
        let finished = copy_tree(src, dst, mv, job, &mut errors);
        // Only what this job put there is ever undone.
        let arrived = free && exists(dst);
        if !finished {
            if arrived {
                steps.push(Step::Appeared { path: dst.clone() });
            }
            return Ok(());
        }
        // A move between file systems removes the source only when all of it arrived.
        if mv && errors.len() == before {
            match remove(src) {
                Ok(()) => steps.push(Step::Moved { from: src.clone(), to: dst.clone() }),
                Err(e) => {
                    errors.push(format!("{}: {e}", src.display()));
                    steps.push(Step::Appeared { path: dst.clone() });
                }
            }
        } else if arrived {
            steps.push(Step::Appeared { path: dst.clone() });
        }
    }
    if mv && !skipped {
        for d in &plan.merged {
            let _ = fs::remove_dir(d); // only an empty one goes
        }
    }
    finish(errors)
}

/// The errors of a job as one: the first few in words, the rest as a number.
pub fn finish(errors: Vec<String>) -> AppResult<()> {
    if errors.is_empty() {
        return Ok(());
    }
    let more = errors.len().saturating_sub(5);
    let mut text = errors.into_iter().take(5).collect::<Vec<_>>().join("\n");
    if more > 0 {
        text += &format!("\nand {more} more");
    }
    Err(AppError::Other(text))
}

/// Deletes for good. Only behind a confirmation in the interface.
pub fn delete(paths: &[PathBuf], job: &Job) -> AppResult<()> {
    fn walk(p: &Path, job: &Job, errors: &mut Vec<String>) {
        if job.stopped() {
            return;
        }
        let r = match fs::symlink_metadata(p) {
            Ok(m) if m.is_dir() => {
                match fs::read_dir(p) {
                    Ok(r) => r.flatten().for_each(|e| walk(&e.path(), job, errors)),
                    Err(e) => errors.push(format!("{}: {e}", p.display())),
                }
                if job.stopped() {
                    return;
                }
                fs::remove_dir(p)
            }
            Ok(_) => fs::remove_file(p),
            Err(e) => Err(e),
        };
        job.step(p);
        if let Err(e) = r {
            errors.push(format!("{}: {e}", p.display()));
        }
    }
    let (mut items, mut bytes) = (0, 0);
    paths.iter().for_each(|p| measure(p, &mut items, &mut bytes));
    job.totals(items, 0);
    let mut errors = Vec::new();
    paths.iter().for_each(|p| walk(p, job, &mut errors));
    finish(errors)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("deck-copy-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn run(srcs: &[PathBuf], dest: &Path, mv: bool, answer: Option<Resolve>) -> (AppResult<()>, Vec<Step>, usize) {
        let (mut steps, mut asked) = (Vec::new(), 0);
        let r = transfer(
            into_folder(srcs, dest, mv).unwrap(),
            mv,
            &mut |c| {
                asked = c.len();
                answer.map(|a| vec![a; c.len()])
            },
            &Job::silent(),
            &mut steps,
        );
        (r, steps, asked)
    }

    #[test]
    fn merges_folders_and_asks_about_files_only() {
        let d = dir("merge");
        fs::create_dir_all(d.join("a/box/deep")).unwrap();
        fs::create_dir_all(d.join("b/box/deep")).unwrap();
        fs::write(d.join("a/box/deep/x.txt"), "new").unwrap();
        fs::write(d.join("a/box/only-a.txt"), "a").unwrap();
        fs::write(d.join("b/box/deep/x.txt"), "old").unwrap();
        fs::write(d.join("b/box/only-b.txt"), "b").unwrap();
        let (r, steps, asked) = run(&[d.join("a/box")], &d.join("b"), false, Some(Resolve::KeepBoth));
        r.unwrap();
        assert_eq!(asked, 1);
        assert_eq!(fs::read_to_string(d.join("b/box/deep/x.txt")).unwrap(), "old");
        assert_eq!(fs::read_to_string(d.join("b/box/deep/x (2).txt")).unwrap(), "new");
        assert!(d.join("b/box/only-a.txt").exists() && d.join("b/box/only-b.txt").exists());
        // Undo must name the two new files, never the folder that was there before.
        assert_eq!(steps.len(), 2);
        assert!(steps.iter().all(|s| matches!(s, Step::Appeared { path } if path != &d.join("b/box"))));
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn move_skips_and_keeps_the_source() {
        let d = dir("skip");
        fs::create_dir_all(d.join("to")).unwrap();
        fs::write(d.join("x"), "new").unwrap();
        fs::write(d.join("to/x"), "old").unwrap();
        let (r, steps, _) = run(&[d.join("x")], &d.join("to"), true, Some(Resolve::Skip));
        r.unwrap();
        assert!(steps.is_empty());
        assert_eq!(fs::read_to_string(d.join("x")).unwrap(), "new");
        assert_eq!(fs::read_to_string(d.join("to/x")).unwrap(), "old");
        // No answer at all is a cancel: nothing changes either.
        let (_, steps, _) = run(&[d.join("x")], &d.join("to"), true, None);
        assert!(steps.is_empty() && d.join("x").exists());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn copies_beside_itself_links_and_modes() {
        let d = dir("self");
        fs::write(d.join("run.sh"), "#!/bin/sh").unwrap();
        fs::set_permissions(d.join("run.sh"), fs::Permissions::from_mode(0o750)).unwrap();
        std::os::unix::fs::symlink("run.sh", d.join("link")).unwrap();
        let (r, _, asked) = run(&[d.join("run.sh"), d.join("link")], &d, false, None);
        r.unwrap();
        assert_eq!(asked, 0);
        assert_eq!(fs::metadata(d.join("run (2).sh")).unwrap().mode() & 0o777, 0o750);
        assert_eq!(fs::read_link(d.join("link (2)")).unwrap(), PathBuf::from("run.sh"));
        fs::create_dir(d.join("in")).unwrap();
        assert!(into_folder(&[d.clone()], &d.join("in"), false).is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn rename_never_replaces() {
        let d = dir("noreplace");
        fs::write(d.join("a"), "a").unwrap();
        fs::write(d.join("b"), "b").unwrap();
        assert!(rename_no_replace(&d.join("a"), &d.join("b")).is_err());
        assert_eq!(fs::read_to_string(d.join("b")).unwrap(), "b");
        fs::remove_dir_all(&d).unwrap();
    }
}
