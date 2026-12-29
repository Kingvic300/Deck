//! Colour tags on files and folders, kept in Deck's database by path. They follow items that
//! are renamed or moved in Deck.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::params;
use tauri::State;

use crate::database::Db;
use crate::error::{AppError, AppResult};
use crate::filesystem::{checked, entry, Entry};

pub const TAGS: [&str; 7] = ["red", "orange", "yellow", "green", "blue", "purple", "gray"];

fn known(tag: &str) -> AppResult<()> {
    if TAGS.contains(&tag) {
        Ok(())
    } else {
        Err(AppError::InvalidInput("unknown tag".into()))
    }
}

pub fn set(db: &Db, paths: &[String], tag: &str, on: bool) -> AppResult<()> {
    known(tag)?;
    let mut conn = db.conn();
    let tx = conn.transaction()?;
    for p in paths {
        let p = checked(p)?.to_string_lossy().into_owned();
        let sql = if on { "INSERT OR IGNORE INTO file_tags (path, tag) VALUES (?1, ?2)" } else { "DELETE FROM file_tags WHERE path = ?1 AND tag = ?2" };
        tx.execute(sql, params![p, tag])?;
    }
    Ok(tx.commit()?)
}

/// An item moved: its tags and those of everything inside it go with it.
pub fn moved(db: &Db, from: &Path, to: &Path) -> AppResult<()> {
    let (from, to) = (from.to_string_lossy(), to.to_string_lossy());
    let inside = format!("{from}/");
    let conn = db.conn();
    // substr counts characters, as length() does, so names with accents are cut right.
    conn.execute(
        "UPDATE OR REPLACE file_tags SET path = ?2 || substr(path, length(?1) + 1) WHERE path = ?1 OR substr(path, 1, length(?3)) = ?3",
        params![from, to, inside],
    )?;
    Ok(())
}

#[tauri::command]
pub fn files_tags(db: State<Db>) -> AppResult<HashMap<String, Vec<String>>> {
    let conn = db.conn();
    let mut q = conn.prepare("SELECT path, tag FROM file_tags ORDER BY path")?;
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for r in q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (p, t) = r?;
        out.entry(p).or_default().push(t);
    }
    Ok(out)
}

#[tauri::command]
pub fn files_tag(db: State<Db>, paths: Vec<String>, tag: String, on: bool) -> AppResult<()> {
    set(&db, &paths, &tag, on)
}

/// Everything with this tag that still exists.
#[tauri::command]
pub fn files_tagged(db: State<Db>, tag: String) -> AppResult<Vec<Entry>> {
    known(&tag)?;
    let paths: Vec<String> = {
        let conn = db.conn();
        let mut q = conn.prepare("SELECT path FROM file_tags WHERE tag = ?1 ORDER BY path")?;
        let rows = q.query_map([&tag], |r| r.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    Ok(paths.iter().filter_map(|p| std::fs::symlink_metadata(p).ok().map(|m| entry(Path::new(p), &m))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_follow_a_folder_but_not_its_neighbour() {
        let db = Db::in_memory().unwrap();
        let list = ["/a/été".to_string(), "/a/été/x_1".into(), "/a/été2".into()];
        set(&db, &list, "red", true).unwrap();
        assert!(set(&db, &list, "pink", true).is_err());
        moved(&db, Path::new("/a/été"), Path::new("/b/new")).unwrap();
        let conn = db.conn();
        let mut q = conn.prepare("SELECT path FROM file_tags ORDER BY path").unwrap();
        let got: Vec<String> = q.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(got, ["/a/été2", "/b/new", "/b/new/x_1"]);
    }
}
