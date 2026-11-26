//! Small helpers for reading Linux procfs/sysfs files. Every reader returns `None` instead
//! of failing, because most of these files are optional and hardware-dependent.

use std::fs;
use std::path::Path;

pub fn read_trim(path: impl AsRef<Path>) -> Option<String> {
    let s = fs::read_to_string(path).ok()?;
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

pub fn read_u64(path: impl AsRef<Path>) -> Option<u64> {
    read_trim(path)?.parse().ok()
}

pub fn read_i64(path: impl AsRef<Path>) -> Option<i64> {
    read_trim(path)?.parse().ok()
}

/// Entries of a directory, sorted by name. Empty if the directory is missing or unreadable.
pub fn list_dir(path: impl AsRef<Path>) -> Vec<std::path::PathBuf> {
    let mut v: Vec<_> = fs::read_dir(path)
        .map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).collect())
        .unwrap_or_default();
    v.sort();
    v
}

/// Parse `KEY=value` files such as /etc/os-release. Quotes around values are removed.
pub fn parse_kv(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| {
            let l = l.trim();
            if l.starts_with('#') {
                return None;
            }
            let (k, v) = l.split_once('=')?;
            Some((k.trim().to_string(), v.trim().trim_matches(['"', '\'']).to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_os_release() {
        let kv = parse_kv("# c\nNAME=\"Kali GNU/Linux\"\nID=kali\nVERSION_ID='2026.3'\n");
        assert_eq!(kv[0], ("NAME".into(), "Kali GNU/Linux".into()));
        assert_eq!(kv[1], ("ID".into(), "kali".into()));
        assert_eq!(kv[2], ("VERSION_ID".into(), "2026.3".into()));
    }
}
