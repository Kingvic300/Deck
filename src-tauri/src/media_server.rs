//! A small HTTP server on 127.0.0.1 for video and audio.
//!
//! WebKitGTK plays media through GStreamer, which can't read Tauri's asset:// scheme, so the
//! player gets an http://127.0.0.1 address instead. Only files the page asked for through
//! `media_url` are served, each under a random 128-bit token; requests are GET or HEAD, with
//! byte ranges so seeking works and large files are never loaded into memory. Nothing outside
//! Deck is involved.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::error::{AppError, AppResult};

pub struct MediaServer {
    port: u16,
    files: Mutex<HashMap<String, PathBuf>>,
}

fn token() -> String {
    let mut b = [0u8; 16];
    // getrandom(2) straight from the kernel.
    // SAFETY: the buffer is valid for its full length.
    let n = unsafe { libc::getrandom(b.as_mut_ptr().cast(), b.len(), 0) };
    if n != b.len() as isize {
        // Fall back to /dev/urandom, then to the clock (still unguessable from outside in practice).
        if File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).is_err() {
            let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
            b.copy_from_slice(&t.to_le_bytes());
        }
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn mime(path: &PathBuf) -> &'static str {
    match path.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("mp4" | "m4v") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        Some("avi") => "video/x-msvideo",
        Some("ogv") => "video/ogg",
        Some("mpg" | "mpeg") => "video/mpeg",
        Some("3gp") => "video/3gpp",
        Some("wmv") => "video/x-ms-wmv",
        Some("flv") => "video/x-flv",
        Some("ts" | "m2ts") => "video/mp2t",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga") => "audio/ogg",
        Some("opus") => "audio/opus",
        Some("flac") => "audio/flac",
        Some("m4a") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("weba") => "audio/webm",
        Some("wma") => "audio/x-ms-wma",
        Some("aif" | "aiff") => "audio/aiff",
        _ => "application/octet-stream",
    }
}

impl MediaServer {
    pub fn start() -> AppResult<Arc<Self>> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        let server = Arc::new(MediaServer { port, files: Mutex::new(HashMap::new()) });
        let s = server.clone();
        std::thread::Builder::new()
            .name("media-server".into())
            .spawn(move || {
                for conn in listener.incoming().flatten() {
                    let s = s.clone();
                    let _ = std::thread::Builder::new().name("media-conn".into()).spawn(move || {
                        let _ = s.handle(conn);
                    });
                }
            })
            .map_err(|e| AppError::Other(e.to_string()))?;
        Ok(server)
    }

    /// An address the player can stream `path` from.
    pub fn url_for(&self, path: PathBuf) -> String {
        let name = path.file_name().map(|n| urlencoding::encode(&n.to_string_lossy()).into_owned()).unwrap_or_default();
        let mut files = self.files.lock().unwrap_or_else(|e| e.into_inner());
        // One token per file is enough; reuse it so the browser cache works.
        let t = files.iter().find(|(_, p)| **p == path).map(|(t, _)| t.clone()).unwrap_or_else(|| {
            let t = token();
            files.insert(t.clone(), path);
            t
        });
        format!("http://127.0.0.1:{}/{t}/{name}", self.port)
    }

    fn handle(&self, mut conn: TcpStream) -> std::io::Result<()> {
        conn.set_read_timeout(Some(Duration::from_secs(15)))?;
        // Each response closes the connection; players reconnect for the next range.
        let mut reader = BufReader::new(conn.try_clone()?);
        let mut request_line = String::new();
        reader.by_ref().take(8192).read_line(&mut request_line)?;
        let mut range: Option<(u64, Option<u64>)> = None;
        let mut header_bytes = request_line.len();
        loop {
            let mut line = String::new();
            let n = reader.by_ref().take(8192).read_line(&mut line)?;
            header_bytes += n;
            if n == 0 || line == "\r\n" || line == "\n" || header_bytes > 32 * 1024 {
                break;
            }
            if let Some(v) = line.strip_prefix("Range:").or_else(|| line.strip_prefix("range:")) {
                if let Some(spec) = v.trim().strip_prefix("bytes=") {
                    let (a, b) = spec.split_once('-').unwrap_or((spec, ""));
                    if let Ok(start) = a.trim().parse::<u64>() {
                        range = Some((start, b.trim().parse::<u64>().ok()));
                    }
                }
            }
        }
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("");
        let head = method == "HEAD";
        if method != "GET" && !head {
            return reply(&mut conn, "405 Method Not Allowed", &[]);
        }
        let tok = target.trim_start_matches('/').split('/').next().unwrap_or("");
        let path = self.files.lock().unwrap_or_else(|e| e.into_inner()).get(tok).cloned();
        let Some(path) = path else {
            return reply(&mut conn, "404 Not Found", &[]);
        };
        let Ok(mut file) = File::open(&path) else {
            return reply(&mut conn, "404 Not Found", &[]);
        };
        let len = file.metadata()?.len();
        let ty = mime(&path);
        let (status, start, end) = match range {
            Some((s, _)) if s >= len && len > 0 => {
                return reply(&mut conn, "416 Range Not Satisfiable", &[("Content-Range", format!("bytes */{len}"))]);
            }
            Some((s, e)) => ("206 Partial Content", s, e.unwrap_or(len.saturating_sub(1)).min(len.saturating_sub(1))),
            None => ("200 OK", 0, len.saturating_sub(1)),
        };
        let count = if len == 0 { 0 } else { end - start + 1 };
        let mut headers = vec![("Content-Type", ty.to_string()), ("Content-Length", count.to_string()), ("Accept-Ranges", "bytes".into()), ("Cache-Control", "no-cache".into())];
        if status.starts_with("206") {
            headers.push(("Content-Range", format!("bytes {start}-{end}/{len}")));
        }
        reply(&mut conn, status, &headers)?;
        if !head && count > 0 {
            file.seek(SeekFrom::Start(start))?;
            // A closed connection (the player seeking elsewhere) just ends the copy.
            let _ = std::io::copy(&mut file.take(count), &mut conn);
        }
        Ok(())
    }
}

fn reply(conn: &mut TcpStream, status: &str, headers: &[(&str, String)]) -> std::io::Result<()> {
    let mut out = format!("HTTP/1.1 {status}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n");
    for (k, v) in headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    if !headers.iter().any(|(k, _)| *k == "Content-Length") {
        out.push_str("Content-Length: 0\r\n");
    }
    out.push_str("\r\n");
    conn.write_all(out.as_bytes())
}

#[tauri::command]
pub fn media_url(server: tauri::State<Arc<MediaServer>>, path: String) -> AppResult<String> {
    let p = crate::filesystem::checked(&path)?;
    if !p.is_file() {
        return Err(AppError::InvalidInput("not a file".into()));
    }
    Ok(server.url_for(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(url: &str, range: Option<&str>) -> (String, Vec<u8>) {
        let rest = url.strip_prefix("http://").unwrap();
        let (host, path) = rest.split_once('/').unwrap();
        let mut s = TcpStream::connect(host).unwrap();
        let extra = range.map(|r| format!("Range: {r}\r\n")).unwrap_or_default();
        write!(s, "GET /{path} HTTP/1.1\r\nHost: {host}\r\n{extra}\r\n").unwrap();
        let mut buf = Vec::new();
        s.read_to_end(&mut buf).unwrap();
        let split = buf.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        (String::from_utf8_lossy(&buf[..split]).into_owned(), buf[split + 4..].to_vec())
    }

    #[test]
    fn serves_ranges_and_only_known_tokens() {
        let dir = std::env::temp_dir().join(format!("deck-media-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("clip.mp4");
        std::fs::write(&f, b"0123456789").unwrap();
        let server = MediaServer::start().unwrap();
        let url = server.url_for(f.clone());
        assert_eq!(url, server.url_for(f), "same file keeps its token");

        let (h, body) = get(&url, None);
        assert!(h.starts_with("HTTP/1.1 200"), "{h}");
        assert!(h.contains("Content-Type: video/mp4"));
        assert_eq!(body, b"0123456789");

        let (h, body) = get(&url, Some("bytes=2-5"));
        assert!(h.starts_with("HTTP/1.1 206"), "{h}");
        assert!(h.contains("Content-Range: bytes 2-5/10"));
        assert_eq!(body, b"2345");

        let (h, body) = get(&url, Some("bytes=7-"));
        assert!(h.contains("Content-Range: bytes 7-9/10"));
        assert_eq!(body, b"789");

        let bad = format!("http://127.0.0.1:{}/{}/clip.mp4", server.port, "0".repeat(32));
        assert!(get(&bad, None).0.starts_with("HTTP/1.1 404"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
