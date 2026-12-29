//! SQLite storage for settings and the operation history. The database lives in the app data
//! directory (~/.local/share/io.github.kingvic300.deck/deck.db).

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::error::AppResult;

/// Schema migrations, applied in order. Never edit a shipped migration; append a new one.
const MIGRATIONS: &[&str] = &[
    "CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    CREATE TABLE operations (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        at        INTEGER NOT NULL,
        module    TEXT NOT NULL,
        action    TEXT NOT NULL,
        target    TEXT,
        outcome   TEXT NOT NULL,
        detail    TEXT
    );
    CREATE INDEX operations_at ON operations(at DESC);",
    "CREATE TABLE battery_history (
        at      INTEGER NOT NULL,
        percent REAL NOT NULL,
        status  TEXT NOT NULL,
        watts   REAL
    );
    CREATE INDEX battery_history_at ON battery_history(at);",
    "CREATE TABLE backup_jobs (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        json TEXT NOT NULL
    );
    CREATE TABLE backup_runs (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id   INTEGER NOT NULL,
        action   TEXT NOT NULL,
        started  INTEGER NOT NULL,
        finished INTEGER,
        status   TEXT NOT NULL,
        output   TEXT NOT NULL
    );
    CREATE TABLE automations (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        json TEXT NOT NULL
    );
    CREATE TABLE automation_runs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        rule_id    INTEGER NOT NULL,
        at         INTEGER NOT NULL,
        status     TEXT NOT NULL,
        detail     TEXT NOT NULL
    );
    CREATE TABLE notes (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        title    TEXT NOT NULL,
        body     TEXT NOT NULL,
        updated  INTEGER NOT NULL
    );
    CREATE TABLE clipboard (
        id    INTEGER PRIMARY KEY AUTOINCREMENT,
        at    INTEGER NOT NULL,
        text  TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE notifications (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        at     INTEGER NOT NULL,
        title  TEXT NOT NULL,
        body   TEXT NOT NULL,
        source TEXT NOT NULL,
        read   INTEGER NOT NULL DEFAULT 0
    );",
    "ALTER TABLE clipboard ADD COLUMN image TEXT;",
    "CREATE TABLE file_tags (
        path TEXT NOT NULL,
        tag  TEXT NOT NULL,
        PRIMARY KEY (path, tag)
    ) WITHOUT ROWID;
    CREATE TABLE file_rules (
        id   INTEGER PRIMARY KEY AUTOINCREMENT,
        json TEXT NOT NULL
    );",
];

pub struct Db(Mutex<Connection>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub id: i64,
    pub at: i64,
    pub module: String,
    pub action: String,
    pub target: Option<String>,
    pub outcome: String,
    pub detail: Option<String>,
}

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    /// Direct access for modules that keep their own tables (backups, automations, notes…).
    pub fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap()
    }

    #[cfg(test)]
    pub fn in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        let tx = conn.transaction()?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        }
        tx.commit()?;
        Ok(Db(Mutex::new(conn)))
    }

    pub fn setting(&self, key: &str) -> AppResult<Option<Value>> {
        let conn = self.0.lock().unwrap();
        let raw: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?;
        Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
    }

    pub fn settings(&self) -> AppResult<serde_json::Map<String, Value>> {
        let conn = self.0.lock().unwrap();
        let mut stmt = conn.prepare("SELECT key, value FROM settings")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut map = serde_json::Map::new();
        for row in rows {
            let (k, v) = row?;
            if let Ok(v) = serde_json::from_str(&v) {
                map.insert(k, v);
            }
        }
        Ok(map)
    }

    pub fn set_setting(&self, key: &str, value: &Value) -> AppResult<()> {
        let conn = self.0.lock().unwrap();
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, serde_json::to_string(value)?],
        )?;
        Ok(())
    }

    pub fn log(&self, module: &str, action: &str, target: Option<&str>, outcome: &str, detail: Option<&str>) -> AppResult<()> {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let conn = self.0.lock().unwrap();
        conn.execute(
            "INSERT INTO operations (at, module, action, target, outcome, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![at, module, action, target, outcome, detail],
        )?;
        Ok(())
    }

    pub fn record_battery(&self, percent: f64, status: &str, watts: Option<f64>) -> AppResult<()> {
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
        let conn = self.0.lock().unwrap();
        conn.execute("INSERT INTO battery_history (at, percent, status, watts) VALUES (?1, ?2, ?3, ?4)", params![at, percent, status, watts])?;
        // Keep 30 days.
        conn.execute("DELETE FROM battery_history WHERE at < ?1", params![at - 30 * 24 * 3600 * 1000])?;
        Ok(())
    }

    pub fn battery_history(&self, hours: u32) -> AppResult<Vec<(i64, f64, String, Option<f64>)>> {
        let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0) - hours as i64 * 3600 * 1000;
        let conn = self.0.lock().unwrap();
        let mut stmt = conn.prepare("SELECT at, percent, status, watts FROM battery_history WHERE at >= ?1 ORDER BY at")?;
        let rows = stmt.query_map([since], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn clear_operations(&self) -> AppResult<()> {
        self.0.lock().unwrap().execute("DELETE FROM operations", [])?;
        Ok(())
    }

    pub fn operations(&self, limit: u32) -> AppResult<Vec<Operation>> {
        let conn = self.0.lock().unwrap();
        let mut stmt = conn.prepare("SELECT id, at, module, action, target, outcome, detail FROM operations ORDER BY at DESC, id DESC LIMIT ?1")?;
        let rows = stmt.query_map([limit], |r| {
            Ok(Operation {
                id: r.get(0)?,
                at: r.get(1)?,
                module: r.get(2)?,
                action: r.get(3)?,
                target: r.get(4)?,
                outcome: r.get(5)?,
                detail: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_roundtrip() {
        let db = Db::in_memory().unwrap();
        assert!(db.setting("x").unwrap().is_none());
        db.set_setting("x", &serde_json::json!(5)).unwrap();
        db.set_setting("x", &serde_json::json!({"a": true})).unwrap();
        assert_eq!(db.setting("x").unwrap(), Some(serde_json::json!({"a": true})));
        assert_eq!(db.settings().unwrap().len(), 1);
    }

    #[test]
    fn operations_newest_first() {
        let db = Db::in_memory().unwrap();
        db.log("settings", "change", Some("a"), "ok", None).unwrap();
        db.log("settings", "change", Some("b"), "ok", None).unwrap();
        let ops = db.operations(10).unwrap();
        assert_eq!(ops.len(), 2);
        assert_eq!(ops[0].target.as_deref(), Some("b"));
    }
}
