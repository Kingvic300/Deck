//! File tools: checksums, previews, archives, search and folder sizes. Long scans check a
//! generation counter so starting a new one cancels the previous.

use std::fs::{self, File};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use serde::Serialize;
use sha2::Digest;

use super::{checked, checked_name, entry, Entry};
use crate::error::{AppError, AppResult};

// ---------------------------------------------------------------------------------------------
// Checksums

pub fn checksum(path: &str, algo: &str) -> AppResult<String> {
    let p = checked(path)?;
    let mut r = BufReader::with_capacity(1 << 20, File::open(&p)?);
    let mut buf = vec![0u8; 1 << 20];
    macro_rules! hash {
        ($h:expr) => {{
            let mut h = $h;
            loop {
                let n = r.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                h.update(&buf[..n]);
            }
            h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>()
        }};
    }
    Ok(match algo {
        "md5" => hash!(md5::Md5::new()),
        "sha256" => hash!(sha2::Sha256::new()),
        "sha512" => hash!(sha2::Sha512::new()),
        _ => return Err(AppError::InvalidInput(format!("unknown algorithm {algo}"))),
    })
}

// ---------------------------------------------------------------------------------------------
// Previews

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Preview {
    Text { text: String, truncated: bool },
    Image { data_url: String },
    Binary,
    TooLarge { size: u64 },
}

const TEXT_LIMIT: usize = 256 * 1024;
const IMAGE_LIMIT: u64 = 25 * 1024 * 1024;

fn image_mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return None,
    })
}

pub fn preview(path: &str) -> AppResult<Preview> {
    let p = checked(path)?;
    let meta = fs::metadata(&p)?;
    if !meta.is_file() {
        return Ok(Preview::Binary);
    }
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if let Some(mime) = image_mime(&ext) {
        if meta.len() > IMAGE_LIMIT {
            return Ok(Preview::TooLarge { size: meta.len() });
        }
        let bytes = fs::read(&p)?;
        return Ok(Preview::Image { data_url: format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)) });
    }
    let mut buf = Vec::with_capacity(TEXT_LIMIT.min(meta.len() as usize));
    File::open(&p)?.take(TEXT_LIMIT as u64).read_to_end(&mut buf)?;
    // Treat it as text if there are no NUL bytes in the sample and it decodes mostly cleanly.
    if buf.contains(&0) {
        return Ok(Preview::Binary);
    }
    let text = String::from_utf8_lossy(&buf).into_owned();
    if text.chars().filter(|c| *c == '\u{FFFD}').count() > text.len() / 50 + 1 {
        return Ok(Preview::Binary);
    }
    Ok(Preview::Text { text, truncated: meta.len() as usize > TEXT_LIMIT })
}

// ---------------------------------------------------------------------------------------------
// Archives

fn add_to_zip(zip: &mut zip::ZipWriter<File>, base: &Path, path: &Path) -> AppResult<()> {
    let rel = path.strip_prefix(base).unwrap_or(path).to_string_lossy().into_owned();
    let meta = fs::symlink_metadata(path)?;
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).unix_permissions(std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o7777);
    if meta.is_dir() {
        zip.add_directory(format!("{rel}/"), opts).map_err(|e| AppError::Other(e.to_string()))?;
        for e in fs::read_dir(path)? {
            add_to_zip(zip, base, &e?.path())?;
        }
    } else if meta.is_file() {
        zip.start_file(rel, opts).map_err(|e| AppError::Other(e.to_string()))?;
        std::io::copy(&mut File::open(path)?, zip)?;
    }
    Ok(())
}

/// Create `<dest_dir>/<name>` from `paths`. Format follows the extension: .zip, .tar, .tar.gz/.tgz.
pub fn create_archive(paths: &[String], dest_dir: &str, name: &str) -> AppResult<String> {
    let dest = checked(dest_dir)?.join(checked_name(name)?);
    if dest.exists() {
        return Err(AppError::InvalidInput(format!("“{name}” already exists")));
    }
    let items: Vec<PathBuf> = paths.iter().map(|p| checked(p)).collect::<AppResult<_>>()?;
    let lower = name.to_lowercase();
    let result = (|| -> AppResult<()> {
        if lower.ends_with(".zip") {
            let mut zip = zip::ZipWriter::new(File::create(&dest)?);
            for p in &items {
                add_to_zip(&mut zip, p.parent().unwrap_or(Path::new("/")), p)?;
            }
            zip.finish().map_err(|e| AppError::Other(e.to_string()))?;
        } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") || lower.ends_with(".tar") {
            let file = File::create(&dest)?;
            let w: Box<dyn Write> = if lower.ends_with(".tar") { Box::new(file) } else { Box::new(flate2::write::GzEncoder::new(file, flate2::Compression::default())) };
            let mut tar = tar::Builder::new(w);
            tar.follow_symlinks(false);
            for p in &items {
                let n = p.file_name().ok_or_else(|| AppError::InvalidInput("cannot archive /".into()))?;
                if p.is_dir() {
                    tar.append_dir_all(n, p)?;
                } else {
                    tar.append_path_with_name(p, n)?;
                }
            }
            tar.into_inner()?.flush()?;
        } else {
            return Err(AppError::InvalidInput("use a name ending in .zip, .tar.gz, .tgz or .tar".into()));
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&dest);
    }
    result.map(|_| dest.to_string_lossy().into_owned())
}

/// Extract into a new folder next to the archive, named after it. Entries that would escape
/// the folder (`../`, absolute paths) are refused by the zip and tar crates.
pub fn extract_archive(path: &str) -> AppResult<String> {
    let p = checked(path)?;
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let lower = name.to_lowercase();
    let stem = [".tar.gz", ".tgz", ".tar", ".zip"].iter().find_map(|s| lower.strip_suffix(s).map(|x| name[..x.len()].to_string())).ok_or_else(|| AppError::InvalidInput("Deck can extract .zip, .tar, .tar.gz and .tgz".into()))?;
    let parent = p.parent().unwrap_or(Path::new("/"));
    let mut dest = parent.join(&stem);
    let mut n = 2;
    while dest.exists() {
        dest = parent.join(format!("{stem} ({n})"));
        n += 1;
    }
    fs::create_dir(&dest)?;
    let result = (|| -> AppResult<()> {
        if lower.ends_with(".zip") {
            let mut z = zip::ZipArchive::new(File::open(&p)?).map_err(|e| AppError::Other(e.to_string()))?;
            z.extract(&dest).map_err(|e| AppError::Other(e.to_string()))?;
        } else {
            let f = File::open(&p)?;
            let r: Box<dyn Read> = if lower.ends_with(".tar") { Box::new(f) } else { Box::new(flate2::read::GzDecoder::new(f)) };
            let mut t = tar::Archive::new(r);
            t.set_preserve_permissions(false);
            t.set_overwrite(false);
            for e in t.entries()? {
                // unpack_in refuses paths outside `dest`.
                e?.unpack_in(&dest)?;
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&dest);
    }
    result.map(|_| dest.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------------------------
// Search and sizes

static SCAN_GEN: AtomicU64 = AtomicU64::new(0);

pub fn cancel_scans() {
    SCAN_GEN.fetch_add(1, Ordering::SeqCst);
}

/// Pseudo filesystems that are huge, slow or meaningless to search.
fn skip_dir(p: &Path) -> bool {
    matches!(p.to_str(), Some("/proc" | "/sys" | "/dev" | "/run" | "/snap"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub entries: Vec<Entry>,
    pub scanned: u64,
    pub truncated: bool,
    pub cancelled: bool,
}

pub fn search(root: &str, query: &str, include_hidden: bool, limit: usize) -> AppResult<SearchResult> {
    let root = checked(root)?;
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Err(AppError::InvalidInput("type something to search for".into()));
    }
    let gen = SCAN_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let mut out = SearchResult { entries: Vec::new(), scanned: 0, truncated: false, cancelled: false };
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        if SCAN_GEN.load(Ordering::Relaxed) != gen {
            out.cancelled = true;
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for item in rd.flatten() {
            out.scanned += 1;
            let name = item.file_name().to_string_lossy().into_owned();
            if !include_hidden && name.starts_with('.') {
                continue;
            }
            let path = item.path();
            let Ok(meta) = fs::symlink_metadata(&path) else { continue };
            if name.to_lowercase().contains(&q) {
                out.entries.push(entry(&path, &meta));
                if out.entries.len() >= limit {
                    out.truncated = true;
                    return Ok(out);
                }
            }
            if meta.is_dir() && !skip_dir(&path) {
                stack.push(path);
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirSize {
    pub bytes: u64,
    pub files: u64,
    pub dirs: u64,
    pub unreadable: u64,
    pub cancelled: bool,
}

/// Apparent size of everything under `path`, not following symlinks or crossing into /proc.
pub fn dir_size(path: &str) -> AppResult<DirSize> {
    let root = checked(path)?;
    let gen = SCAN_GEN.load(Ordering::SeqCst);
    let mut s = DirSize { bytes: 0, files: 0, dirs: 0, unreadable: 0, cancelled: false };
    let mut stack = vec![root];
    while let Some(dir) = stack.pop() {
        if SCAN_GEN.load(Ordering::Relaxed) != gen {
            s.cancelled = true;
            break;
        }
        let Ok(rd) = fs::read_dir(&dir) else {
            s.unreadable += 1;
            continue;
        };
        s.dirs += 1;
        for item in rd.flatten() {
            let Ok(meta) = item.metadata() else { continue };
            if meta.is_dir() {
                if !skip_dir(&item.path()) {
                    stack.push(item.path());
                }
            } else {
                s.files += 1;
                s.bytes += meta.len();
            }
        }
    }
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checksums_and_archives() {
        let base = std::env::temp_dir().join(format!("deck-tools-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("d")).unwrap();
        fs::write(base.join("d/a.txt"), "abc").unwrap();
        let a = base.join("d/a.txt").to_string_lossy().into_owned();
        assert_eq!(checksum(&a, "md5").unwrap(), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(checksum(&a, "sha256").unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(matches!(preview(&a).unwrap(), Preview::Text { .. }));

        let b = base.to_string_lossy().into_owned();
        let d = base.join("d").to_string_lossy().into_owned();
        for name in ["x.zip", "x.tar.gz"] {
            let arc = create_archive(&[d.clone()], &b, name).unwrap();
            let out = extract_archive(&arc).unwrap();
            assert_eq!(fs::read_to_string(Path::new(&out).join("d/a.txt")).unwrap(), "abc");
        }
        let found = search(&b, "a.TXT", false, 10).unwrap();
        assert!(found.entries.len() >= 3);
        assert!(dir_size(&b).unwrap().files >= 3);
        fs::remove_dir_all(&base).unwrap();
    }
}

// ---------------------------------------------------------------------------------------------
// Thumbnails

const IMAGE_EXT: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"];
const VIDEO_EXT: &[&str] = &["mp4", "mkv", "webm", "mov", "avi", "m4v", "wmv", "flv", "ogv"];

/// file:// URI as the FreeDesktop thumbnail spec hashes it: every byte outside the unreserved
/// set and "/" is percent-encoded.
fn file_uri(p: &Path) -> String {
    let mut s = String::from("file://");
    for b in p.as_os_str().as_encoded_bytes() {
        let c = *b as char;
        if c.is_ascii_alphanumeric() || "-._~/".contains(c) {
            s.push(c);
        } else {
            s.push_str(&format!("%{b:02X}"));
        }
    }
    s
}

/// A displayable image for `path`: the file itself for images, an existing FreeDesktop
/// thumbnail, or one Deck makes for videos (ffmpeg) and PDFs (pdftoppm). None when there is no
/// way to show it.
pub fn thumbnail(path: &str) -> AppResult<Option<String>> {
    let p = checked(path)?;
    let meta = fs::metadata(&p)?;
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if IMAGE_EXT.contains(&ext.as_str()) {
        return Ok(Some(p.to_string_lossy().into_owned()));
    }
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let hash: String = md5::Md5::digest(file_uri(&p).as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
    for size in ["large", "normal", "x-large"] {
        let t = home.join(".cache/thumbnails").join(size).join(format!("{hash}.png"));
        if t.exists() {
            return Ok(Some(t.to_string_lossy().into_owned()));
        }
    }
    let dir = home.join(".cache/deck/thumbnails");
    fs::create_dir_all(&dir)?;
    let out = dir.join(format!("{hash}.jpg"));
    let fresh = fs::metadata(&out).and_then(|m| m.modified()).ok().zip(meta.modified().ok()).is_some_and(|(t, s)| t >= s);
    if fresh {
        return Ok(Some(out.to_string_lossy().into_owned()));
    }
    let src = p.to_string_lossy().into_owned();
    let dst = out.to_string_lossy().into_owned();
    let made = if VIDEO_EXT.contains(&ext.as_str()) && crate::environment::which("ffmpeg").is_some() {
        // A frame a few seconds in is more telling than a black first frame.
        let o = crate::exec::run("ffmpeg", &["-y", "-loglevel", "error", "-ss", "3", "-i", &src, "-frames:v", "1", "-vf", "scale=384:-2", &dst], std::time::Duration::from_secs(20))?;
        if !o.ok() || !out.exists() {
            crate::exec::run("ffmpeg", &["-y", "-loglevel", "error", "-i", &src, "-frames:v", "1", "-vf", "scale=384:-2", &dst], std::time::Duration::from_secs(20))?;
        }
        out.exists()
    } else if ext == "pdf" && crate::environment::which("pdftoppm").is_some() {
        let stem = dir.join(&hash).to_string_lossy().into_owned();
        crate::exec::run("pdftoppm", &["-jpeg", "-f", "1", "-l", "1", "-singlefile", "-scale-to", "384", &src, &stem], std::time::Duration::from_secs(20))?;
        out.exists()
    } else {
        false
    };
    Ok(made.then_some(dst))
}

#[cfg(test)]
mod thumb_tests {
    #[test]
    fn uri_encoding() {
        assert_eq!(super::file_uri(std::path::Path::new("/home/a b/ü.png")), "file:///home/a%20b/%C3%BC.png");
    }
}

#[cfg(test)]
mod video_thumb_test {
    /// Needs ffmpeg and a test video: `cargo test video_thumbnail -- --ignored`.
    #[test]
    #[ignore]
    fn video_thumbnail() {
        let dir = std::env::temp_dir().join(format!("deck-vid-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let v = dir.join("clip.mp4");
        let ok = std::process::Command::new("ffmpeg").args(["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=5:size=320x180:rate=10", "-pix_fmt", "yuv420p"]).arg(&v).status().map(|s| s.success()).unwrap_or(false);
        if !ok {
            return; // no ffmpeg here
        }
        let t = super::thumbnail(v.to_str().unwrap()).unwrap().expect("thumbnail made");
        assert!(std::fs::metadata(&t).unwrap().len() > 500);
        let _ = std::fs::remove_file(t);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
