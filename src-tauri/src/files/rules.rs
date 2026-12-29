//! Folder rules: "PDFs older than 30 days in Downloads go to Documents/Archive". A rule is
//! always previewed first, moves are undoable, and hidden files, unfinished downloads and
//! folders of the system are never touched. Rules marked automatic run once a minute.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::copy::{self, Resolve};
use super::jobs::{start, Job};
use super::undo::{self, trash_with_ids, Step};
use crate::commands::{blocking, record};
use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::checked;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "value")]
pub enum Condition {
    /// "pdf, docx"
    Extension(String),
    NameContains(String),
    /// "*" and "?" as in a shell.
    NameLike(String),
    LargerMb(f64),
    SmallerMb(f64),
    OlderDays(f64),
    NewerDays(f64),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Action {
    /// `{ext}`, `{year}` and `{month}` in the folder are filled in for each file.
    Move { folder: String },
    Copy { folder: String },
    Tag { tag: String },
    Trash,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: i64,
    pub name: String,
    pub enabled: bool,
    pub folder: String,
    pub subfolders: bool,
    /// Every condition, or any of them.
    pub all: bool,
    pub conditions: Vec<Condition>,
    pub action: Action,
    pub auto: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Planned {
    path: String,
    size: u64,
    /// The folder it goes to; `null` for a tag or the Trash.
    to: Option<String>,
}

const LIMIT: usize = 5000;
const UNFINISHED: &[&str] = &["part", "crdownload", "download", "partial", "tmp", "aria2", "!ut"];

/// Places a rule may work in: below the home folder, or on another disk.
fn allowed(p: &Path) -> bool {
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let inside = (p.starts_with(&home) && home.components().count() > 1) || ["/mnt", "/media", "/run/media"].iter().any(|r| p.starts_with(r) && p != Path::new(r));
    // No configuration, keys or program data: anything below a hidden folder is off limits.
    inside && p.strip_prefix(&home).unwrap_or(p).components().all(|c| !c.as_os_str().to_string_lossy().starts_with('.'))
}

fn validate(r: &Rule) -> AppResult<()> {
    let bad = |m: &str| Err(AppError::InvalidInput(format!("{}: {m}", if r.name.is_empty() { "rule" } else { &r.name })));
    if r.name.trim().is_empty() || r.name.len() > 200 {
        return bad("give the rule a name");
    }
    if !allowed(&checked(&r.folder)?) {
        return bad("rules only work in your own folders and on other disks, not in hidden or system folders");
    }
    if r.conditions.is_empty() || r.conditions.len() > 20 {
        return bad("add at least one condition, so the rule cannot match everything");
    }
    for c in &r.conditions {
        match c {
            Condition::Extension(s) | Condition::NameContains(s) | Condition::NameLike(s) if s.trim().is_empty() => return bad("a condition is empty"),
            Condition::LargerMb(n) | Condition::SmallerMb(n) | Condition::OlderDays(n) | Condition::NewerDays(n) if !n.is_finite() || *n < 0.0 => return bad("a number is not valid"),
            _ => {}
        }
    }
    match &r.action {
        Action::Move { folder } | Action::Copy { folder } => {
            if !allowed(&checked(folder)?) {
                return bad("the destination must be one of your own folders or on another disk");
            }
        }
        Action::Tag { tag } if !super::tags::TAGS.contains(&tag.as_str()) => return bad("unknown tag"),
        _ => {}
    }
    Ok(())
}

/// "*" and "?" matching, without regard to case.
fn like(pattern: &str, name: &str) -> bool {
    let (p, n): (Vec<char>, Vec<char>) = (pattern.to_lowercase().chars().collect(), name.to_lowercase().chars().collect());
    let (mut i, mut j, mut star) = (0, 0, None);
    while j < n.len() {
        if i < p.len() && p[i] == '*' {
            star = Some((i, j));
            i += 1;
        } else if i < p.len() && (p[i] == '?' || p[i] == n[j]) {
            i += 1;
            j += 1;
        } else if let Some((si, sj)) = star {
            (i, j) = (si + 1, sj + 1);
            star = Some((si, sj + 1));
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

fn holds(c: &Condition, name: &str, size: u64, age_days: f64) -> bool {
    let mb = size as f64 / 1048576.0;
    match c {
        Condition::Extension(list) => {
            let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
            list.split([',', ' ', ';']).map(|e| e.trim().trim_start_matches('.').to_lowercase()).any(|e| !e.is_empty() && e == ext)
        }
        Condition::NameContains(s) => name.to_lowercase().contains(&s.trim().to_lowercase()),
        Condition::NameLike(s) => like(s.trim(), name),
        Condition::LargerMb(n) => mb > *n,
        Condition::SmallerMb(n) => mb < *n,
        Condition::OlderDays(n) => age_days > *n,
        Condition::NewerDays(n) => age_days < *n,
    }
}

/// Year and month of a time, without a date crate: civil date from days since 1970.
fn year_month(t: SystemTime) -> (i64, i64) {
    let days = t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs() as i64 / 86400).unwrap_or(0) + 719_468;
    let era = days.div_euclid(146_097);
    let doe = days.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let mp = (5 * (doe - (365 * yoe + yoe / 4 - yoe / 100)) + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2), month)
}

fn walk(dir: &Path, deep: bool, skip: Option<&Path>, out: &mut Vec<PathBuf>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() >= LIMIT {
            return;
        }
        let (p, name) = (e.path(), e.file_name());
        // file_type does not follow links, so a link never leads a rule out of its folder.
        let Ok(t) = e.file_type() else { continue };
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        if t.is_file() {
            out.push(p);
        } else if t.is_dir() && deep && Some(p.as_path()) != skip && !p.join(".git").exists() {
            walk(&p, deep, skip, out);
        }
    }
}

fn plan(r: &Rule, settled: Duration) -> AppResult<Vec<Planned>> {
    validate(r)?;
    let folder = checked(&r.folder)?;
    let template = match &r.action {
        Action::Move { folder } | Action::Copy { folder } => Some(folder.as_str()),
        _ => None,
    };
    // Files already in the destination stay: its fixed part, before the first "{".
    let fixed = template.map(|t| PathBuf::from(t.split('{').next().unwrap_or(t).trim_end_matches('/')));
    let mut files = Vec::new();
    walk(&folder, r.subfolders, fixed.as_deref().filter(|f| *f != folder), &mut files);
    let mut out = Vec::new();
    for p in files {
        let Ok(m) = fs::metadata(&p) else { continue };
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let changed = m.modified().unwrap_or(SystemTime::now());
        let age = changed.elapsed().unwrap_or_default();
        if UNFINISHED.contains(&ext.as_str()) || age < settled {
            continue;
        }
        let test = |c: &Condition| holds(c, &name, m.len(), age.as_secs_f64() / 86400.0);
        if !(if r.all { r.conditions.iter().all(test) } else { r.conditions.iter().any(test) }) {
            continue;
        }
        let to = template.map(|t| {
            let (y, mo) = year_month(changed);
            t.replace("{ext}", if ext.is_empty() { "other" } else { &ext }).replace("{year}", &y.to_string()).replace("{month}", &format!("{mo:02}"))
        });
        if to.as_deref().is_some_and(|t| p.parent() == Some(Path::new(t))) {
            continue;
        }
        out.push(Planned { path: p.to_string_lossy().into_owned(), size: m.len(), to });
    }
    Ok(out)
}

/// Carries out what was planned. Names that are taken keep both; nothing is replaced.
fn apply(db: &Db, r: &Rule, list: &[Planned], job: &Job, steps: &mut Vec<Step>) -> AppResult<()> {
    match &r.action {
        Action::Trash => steps.extend(trash_with_ids(&list.iter().map(|p| PathBuf::from(&p.path)).collect::<Vec<_>>())?),
        Action::Tag { tag } => super::tags::set(db, &list.iter().map(|p| p.path.clone()).collect::<Vec<_>>(), tag, true)?,
        a => {
            let (mut pairs, mut taken) = (Vec::new(), HashSet::new());
            for p in list {
                let (src, to) = (PathBuf::from(&p.path), PathBuf::from(p.to.as_deref().unwrap_or_default()));
                fs::create_dir_all(&to)?;
                let name = src.file_name().unwrap_or_default().to_string_lossy().into_owned();
                let mut dst = to.join(&name);
                if taken.contains(&dst) {
                    dst = copy::free_name(&to, &name, false, &taken);
                }
                taken.insert(dst.clone());
                pairs.push((src, dst));
            }
            copy::transfer(pairs, matches!(a, Action::Move { .. }), &mut |c| Some(vec![Resolve::KeepBoth; c.len()]), job, steps)?;
        }
    }
    Ok(())
}

fn load(db: &Db) -> AppResult<Vec<Rule>> {
    let conn = db.conn();
    let mut q = conn.prepare("SELECT id, json FROM file_rules ORDER BY id")?;
    let rows = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    Ok(rows.filter_map(|r| r.ok()).filter_map(|(id, j)| serde_json::from_str::<Rule>(&j).ok().map(|r| Rule { id, ..r })).collect())
}

#[tauri::command]
pub fn files_rules(db: State<Db>) -> AppResult<Vec<Rule>> {
    load(&db)
}

#[tauri::command]
pub fn files_rule_save(db: State<Db>, rule: Rule) -> AppResult<i64> {
    validate(&rule)?;
    // A copy repeats every time the rule runs, so on its own it would fill the disk.
    if rule.auto && matches!(rule.action, Action::Copy { .. }) {
        return Err(AppError::InvalidInput("a rule that copies cannot run by itself: it would copy the same files again and again".into()));
    }
    let json = serde_json::to_string(&rule)?;
    let conn = db.conn();
    if rule.id > 0 {
        conn.execute("UPDATE file_rules SET json = ?2 WHERE id = ?1", rusqlite::params![rule.id, json])?;
        return Ok(rule.id);
    }
    conn.execute("INSERT INTO file_rules (json) VALUES (?1)", [json])?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn files_rule_delete(db: State<Db>, id: i64) -> AppResult<()> {
    db.conn().execute("DELETE FROM file_rules WHERE id = ?1", [id])?;
    Ok(())
}

#[tauri::command]
pub async fn files_rule_preview(rule: Rule) -> AppResult<Vec<Planned>> {
    blocking(move || plan(&rule, Duration::ZERO)).await
}

/// Runs a rule on the files the user saw in the preview, and only on those that still match.
#[tauri::command]
pub fn files_rule_run(app: AppHandle, rule: Rule, paths: Vec<String>) -> AppResult<u64> {
    validate(&rule)?;
    let a = app.clone();
    Ok(start(&app, "folder rule", format!("Rule “{}”", rule.name), rule.folder.clone(), move |job, steps| {
        let chosen: HashSet<String> = paths.into_iter().collect();
        let list: Vec<_> = plan(&rule, Duration::ZERO)?.into_iter().filter(|p| chosen.contains(&p.path)).collect();
        apply(&a.state::<Db>(), &rule, &list, job, steps)
    }))
}

/// Automatic rules, once a minute, on files that have been still for a minute.
pub fn spawn(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        let db = app.state::<Db>();
        for r in load(&db).unwrap_or_default().into_iter().filter(|r| r.enabled && r.auto) {
            let Ok(mut list) = plan(&r, Duration::from_secs(60)) else { continue };
            if let Action::Tag { tag } = &r.action {
                let conn = db.conn();
                list.retain(|p| !conn.query_row("SELECT 1 FROM file_tags WHERE path = ?1 AND tag = ?2", [&p.path, tag], |_| Ok(())).is_ok());
            }
            if list.is_empty() {
                continue;
            }
            let mut steps = Vec::new();
            let result = apply(&db, &r, &list, &Job::silent(), &mut steps);
            undo::push(&app, format!("Rule “{}”", r.name), steps);
            record(&app, "folder rule", &format!("{}: {} files", r.name, list.len()), &result);
            use tauri::Emitter;
            let _ = app.emit("files-changed", ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matching() {
        assert!(like("*.PDF", "a.b.pdf") && like("re?ort*", "report 1") && like("*", "") && !like("a*b", "ac"));
        assert!(like("*a*b*c*", "xxaxxbxxc") && !like("?", ""));
        assert!(holds(&Condition::Extension(".pdf, docx".into()), "X.DOCX", 0, 0.0));
        assert!(!holds(&Condition::Extension("pdf".into()), "pdf", 0, 0.0));
        assert!(holds(&Condition::OlderDays(3.0), "a", 0, 3.5) && !holds(&Condition::LargerMb(1.0), "a", 1048576, 0.0));
        let at = |s| SystemTime::UNIX_EPOCH + Duration::from_secs(s);
        assert_eq!(year_month(at(951_782_400)), (2000, 2)); // 29 February 2000
        assert_eq!(year_month(at(1_798_675_200)), (2026, 12));
    }

    #[test]
    fn system_and_hidden_folders_are_refused() {
        let home = std::env::var("HOME").unwrap();
        for p in ["/", "/etc", "/usr/share", "/media", &format!("{home}/.ssh"), &format!("{home}/a/.config")] {
            assert!(!allowed(Path::new(p)), "{p}");
        }
        assert!(allowed(Path::new(&format!("{home}/Downloads"))) && allowed(Path::new("/media/me/stick")));
    }
}
