//! FreeDesktop trash (the same trash Thunar, Nautilus and Dolphin use), via the `trash` crate.

use serde::Serialize;
use trash::os_limited;

use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    /// Path of the item's .trashinfo file; stable identifier for restore and delete.
    pub id: String,
    pub name: String,
    pub original_path: String,
    /// Milliseconds since the epoch.
    pub deleted_at: i64,
    pub is_dir: bool,
    /// Bytes for files, number of entries for folders.
    pub size: Option<u64>,
    pub entries: Option<usize>,
}

fn err(e: trash::Error) -> AppError {
    match e {
        trash::Error::FileSystem { source, .. } => AppError::Io(source),
        other => AppError::Other(other.to_string()),
    }
}

pub fn move_to_trash(paths: &[String]) -> AppResult<()> {
    let checked: Vec<_> = paths.iter().map(|p| super::checked(p)).collect::<AppResult<_>>()?;
    trash::delete_all(checked).map_err(err)
}

pub fn list() -> AppResult<Vec<TrashEntry>> {
    let mut items: Vec<TrashEntry> = os_limited::list()
        .map_err(err)?
        .into_iter()
        .map(|item| {
            let meta = os_limited::metadata(&item).ok();
            TrashEntry {
                id: item.id.to_string_lossy().into_owned(),
                name: item.name.to_string_lossy().into_owned(),
                original_path: item.original_path().to_string_lossy().into_owned(),
                deleted_at: item.time_deleted * 1000,
                is_dir: meta.is_some_and(|m| m.size.entries().is_some()),
                size: meta.and_then(|m| m.size.size()),
                entries: meta.and_then(|m| m.size.entries()),
            }
        })
        .collect();
    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    Ok(items)
}

fn select(ids: &[String]) -> AppResult<Vec<trash::TrashItem>> {
    let all = os_limited::list().map_err(err)?;
    let chosen: Vec<_> = all.into_iter().filter(|i| ids.iter().any(|id| i.id.to_string_lossy() == id.as_str())).collect();
    if chosen.len() != ids.len() {
        return Err(AppError::InvalidInput("some items are no longer in the trash; refresh and try again".into()));
    }
    Ok(chosen)
}

pub fn restore(ids: &[String]) -> AppResult<()> {
    os_limited::restore_all(select(ids)?).map_err(|e| match e {
        trash::Error::RestoreCollision { path, .. } => AppError::InvalidInput(format!("cannot restore: “{}” already exists", path.display())),
        other => err(other),
    })
}

pub fn purge(ids: &[String]) -> AppResult<usize> {
    let items = select(ids)?;
    let n = items.len();
    os_limited::purge_all(items).map_err(err)?;
    Ok(n)
}

pub fn empty() -> AppResult<usize> {
    let items = os_limited::list().map_err(err)?;
    let n = items.len();
    os_limited::purge_all(items).map_err(err)?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    /// Uses the real user trash, so it only runs on request: `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn trash_restore_purge_roundtrip() {
        let home = std::env::var("HOME").unwrap();
        let path = format!("{home}/.cache/deck-trash-test-{}.txt", std::process::id());
        std::fs::write(&path, "deck").unwrap();

        super::move_to_trash(&[path.clone()]).unwrap();
        assert!(!std::path::Path::new(&path).exists());
        let item = super::list().unwrap().into_iter().find(|i| i.original_path == path).expect("item in trash");
        assert_eq!(item.size, Some(4));

        super::restore(&[item.id]).unwrap();
        assert!(std::path::Path::new(&path).exists());

        super::move_to_trash(&[path.clone()]).unwrap();
        let item = super::list().unwrap().into_iter().find(|i| i.original_path == path).unwrap();
        assert_eq!(super::purge(&[item.id]).unwrap(), 1);
        assert!(super::list().unwrap().iter().all(|i| i.original_path != path));
    }
}
