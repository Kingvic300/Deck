//! Git status of the items in a folder. A repository can name programs for git to run (filters,
//! a file system monitor), so everything of that kind it configures is switched off here:
//! looking into a downloaded folder must never start anything.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use serde::Serialize;

use crate::commands::blocking;
use crate::error::AppResult;
use crate::exec;
use crate::filesystem::checked;

#[derive(Debug, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitView {
    root: String,
    branch: String,
    ahead: u32,
    behind: u32,
    /// Name in the folder -> modified, added, deleted, renamed, conflict, untracked, ignored.
    states: HashMap<String, &'static str>,
}

const RANK: [&str; 7] = ["ignored", "untracked", "renamed", "added", "deleted", "modified", "conflict"];

/// `prefix` is the shown folder relative to the repository, "" or "src/app/".
fn parse(out: &str, prefix: &str) -> GitView {
    let mut v = GitView::default();
    let mut oid = "";
    let mut recs = out.split('\0');
    while let Some(rec) = recs.next() {
        if let Some(h) = rec.strip_prefix("# ") {
            if let Some(x) = h.strip_prefix("branch.oid ") {
                oid = x;
            } else if let Some(x) = h.strip_prefix("branch.head ") {
                v.branch = if x == "(detached)" { format!("detached at {}", oid.get(..7).unwrap_or(oid)) } else { x.into() };
            } else if let Some(x) = h.strip_prefix("branch.ab ") {
                let mut n = x.split(' ').map(|s| s.trim_start_matches(['+', '-']).parse().unwrap_or(0));
                (v.ahead, v.behind) = (n.next().unwrap_or(0), n.next().unwrap_or(0));
            }
            continue;
        }
        let xy = rec.get(2..4).unwrap_or("");
        let (state, path) = match rec.as_bytes().first() {
            Some(b'1') => (
                if xy.contains('D') { "deleted" } else if xy.contains('A') { "added" } else { "modified" },
                rec.splitn(9, ' ').nth(8),
            ),
            Some(b'2') => {
                recs.next(); // the old name
                ("renamed", rec.splitn(10, ' ').nth(9))
            }
            Some(b'u') => ("conflict", rec.splitn(11, ' ').nth(10)),
            Some(b'?') => ("untracked", rec.get(2..)),
            Some(b'!') => ("ignored", rec.get(2..)),
            _ => continue,
        };
        let Some(rel) = path.and_then(|p| p.strip_prefix(prefix)) else { continue };
        let name = rel.split('/').next().unwrap_or("");
        if name.is_empty() {
            continue;
        }
        let direct = rel.trim_end_matches('/') == name;
        // A folder that only holds something ignored is not ignored itself.
        if !direct && state == "ignored" {
            continue;
        }
        // A folder shows the most telling state of what is inside; "deleted" inside it is a change.
        let state = if !direct && state == "deleted" { "modified" } else { state };
        let rank = |s: &str| RANK.iter().position(|r| *r == s).unwrap_or(0);
        let cur = v.states.entry(name.to_string()).or_insert(state);
        if rank(state) > rank(cur) {
            *cur = state;
        }
    }
    v
}

fn status(dir: &Path) -> AppResult<Option<GitView>> {
    // Cheap exit: most folders are in no repository.
    let Some(root) = dir.ancestors().find(|a| a.join(".git").exists()) else { return Ok(None) };
    if crate::environment::which("git").is_none() {
        return Ok(None);
    }
    let env = [("GIT_OPTIONAL_LOCKS", "0"), ("GIT_TERMINAL_PROMPT", "0"), ("GIT_NO_LAZY_FETCH", "1"), ("GIT_ALLOW_PROTOCOL", "none")];
    let names = exec::run_full("git", &["config", "--local", "--includes", "--name-only", "-z", "--get-regexp", r"^filter\."], &env, Some(root), None, exec::SHORT)?;
    let mut off = vec!["core.fsmonitor=false".to_string(), "core.hooksPath=/dev/null".into()];
    let filters: BTreeSet<&str> = names.stdout.split('\0').filter_map(|k| k.strip_prefix("filter.")?.rsplit_once('.').map(|x| x.0)).collect();
    for f in filters {
        // `-c` splits at the first "=": such a filter could not be switched off, so look no further.
        if f.contains('=') || f.contains('\n') {
            return Ok(None);
        }
        off.extend(["clean=", "smudge=", "process=", "required=false"].map(|s| format!("filter.{f}.{s}")));
    }
    let mut args: Vec<&str> = off.iter().flat_map(|o| ["-c", o.as_str()]).collect();
    args.extend(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal", "--ignored=matching", "--ignore-submodules=all", "--", "."]);
    let o = exec::run_full("git", &args, &env, Some(dir), None, exec::SHORT)?;
    if !o.ok() {
        return Ok(None); // not a repository after all, or one git does not trust
    }
    let prefix = dir.strip_prefix(root).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let mut v = parse(&o.stdout, &if prefix.is_empty() { prefix } else { format!("{prefix}/") });
    v.root = root.to_string_lossy().into_owned();
    Ok(Some(v))
}

#[tauri::command]
pub async fn files_git(path: String) -> AppResult<Option<GitView>> {
    blocking(move || status(&checked(&path)?)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn states_by_child() {
        let h = "0 0 0 a b";
        let out = format!("# branch.oid abcdef1234\0# branch.head main\0# branch.ab +2 -1\x001 .M N... {h} src/a b.rs\x001 D. N... {h} src/in/x\x002 R. N... {h} R100 src/new.rs\0src/old.rs\0? src/in/new/\0! src/out/\0! src/in/tmp\0? other\0");
        let v = parse(&out, "src/");
        assert_eq!((v.branch.as_str(), v.ahead, v.behind), ("main", 2, 1));
        assert_eq!(v.states.get("a b.rs"), Some(&"modified"));
        assert_eq!(v.states.get("in"), Some(&"modified"));
        assert_eq!(v.states.get("new.rs"), Some(&"renamed"));
        assert_eq!(v.states.get("out"), Some(&"ignored"));
        assert_eq!(v.states.len(), 4);
    }

    #[test]
    fn a_repository_cannot_start_programs() {
        let d = std::env::temp_dir().join(format!("deck-git-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let git = |a: &[&str]| exec::run_full("git", a, &[], Some(&d), None, exec::SHORT).unwrap();
        if !git(&["init", "-q"]).ok() {
            return;
        }
        std::fs::write(d.join("f.txt"), "one").unwrap();
        git(&["add", "."]);
        std::fs::write(d.join(".gitattributes"), "*.txt filter=bad\n").unwrap();
        let mark = d.join("ran");
        git(&["config", "filter.bad.clean", &format!("touch '{}'; cat", mark.display())]);
        git(&["config", "core.fsmonitor", &format!("touch '{}'", mark.display())]);
        std::fs::write(d.join("f.txt"), "two!").unwrap();
        let v = status(&d).unwrap().unwrap();
        assert!(v.states.contains_key("f.txt"));
        assert!(!mark.exists());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
