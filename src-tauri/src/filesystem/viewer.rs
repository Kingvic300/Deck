//! Deck's own file viewer. `inspect` sorts a file into a kind and, where the browser can't draw
//! the format itself, converts it into plain data the page renders: Word and OpenDocument text
//! become blocks of styled runs, spreadsheets become rows, slides become titled outlines,
//! archives become listings and anything else becomes a hex dump. Nothing here produces HTML,
//! so a document can't inject markup into the app, and nothing calls an outside program: every
//! format is read by Deck itself.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufReader, Read};
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;

use base64::Engine;
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::Serialize;

use super::checked;
use crate::error::{AppError, AppResult};

const TEXT_LIMIT: usize = 512 * 1024;
const MAX_ROWS: usize = 1000;
const MAX_COLS: usize = 64;
const MAX_ENTRIES: usize = 3000;
const IMAGE_BYTES_LIMIT: usize = 24 * 1024 * 1024;
const DATA_URL_LIMIT: u64 = 60 * 1024 * 1024;

#[derive(Debug, Serialize, Default, Clone)]
pub struct Run {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum Block {
    Heading { level: u8, runs: Vec<Run> },
    Paragraph { runs: Vec<Run> },
    ListItem { level: u8, runs: Vec<Run> },
    Table { rows: Vec<Vec<String>> },
    Image { src: String },
}

#[derive(Debug, Serialize)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    #[serde(rename = "totalRows")]
    pub total_rows: usize,
    #[serde(rename = "totalCols")]
    pub total_cols: usize,
}

#[derive(Debug, Serialize)]
pub struct Slide {
    pub title: Option<String>,
    /// (indent level, text)
    pub lines: Vec<(u8, String)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Viewable {
    Image,
    Video,
    Audio,
    Pdf,
    Font,
    Text { text: String, truncated: bool, lang: Option<String>, lines: usize },
    Markdown { text: String, truncated: bool },
    Document { blocks: Vec<Block>, format: String },
    Sheets { sheets: Vec<Sheet>, format: String },
    Slides { slides: Vec<Slide>, format: String },
    Archive { entries: Vec<ArchiveEntry>, total: usize, format: String },
    Binary { hex: String, description: Option<String> },
    Empty,
    Folder,
}

fn ext_of(p: &Path) -> String {
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    for double in [".tar.gz", ".tar.xz", ".tar.bz2", ".tar.zst"] {
        if name.ends_with(double) {
            return double[1..].to_string();
        }
    }
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Language name for syntax highlighting, from the extension or a well-known file name.
fn language(p: &Path, ext: &str) -> Option<&'static str> {
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    Some(match name.as_str() {
        "dockerfile" | "containerfile" => return Some("dockerfile"),
        "makefile" | "gnumakefile" => return Some("makefile"),
        "cmakelists.txt" => return Some("cmake"),
        ".bashrc" | ".zshrc" | ".profile" | ".bash_profile" | ".bash_aliases" => return Some("bash"),
        ".gitconfig" | ".editorconfig" => return Some("ini"),
        _ => match ext {
            "rs" => "rust",
            "js" | "mjs" | "cjs" | "jsx" => "javascript",
            "ts" | "tsx" | "mts" | "cts" => "typescript",
            "py" | "pyw" => "python",
            "go" => "go",
            "c" | "h" => "c",
            "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" => "cpp",
            "cs" => "csharp",
            "java" => "java",
            "kt" | "kts" => "kotlin",
            "swift" => "swift",
            "rb" => "ruby",
            "php" => "php",
            "lua" => "lua",
            "sh" | "bash" | "zsh" | "fish" => "bash",
            "ps1" => "powershell",
            "sql" => "sql",
            "html" | "htm" | "xhtml" | "xml" | "svg" | "plist" | "xsd" | "xsl" => "xml",
            "css" => "css",
            "scss" | "sass" => "scss",
            "json" | "jsonc" | "json5" | "geojson" | "ipynb" => "json",
            "yaml" | "yml" => "yaml",
            "toml" => "ini",
            "ini" | "cfg" | "conf" | "desktop" | "service" | "timer" | "socket" | "mount" => "ini",
            "diff" | "patch" => "diff",
            "dart" => "dart",
            "r" => "r",
            "pl" | "pm" => "perl",
            "hs" => "haskell",
            "ex" | "exs" => "elixir",
            "erl" => "erlang",
            "vue" | "svelte" => "xml",
            "nix" => "nix",
            "gradle" | "groovy" => "groovy",
            "proto" => "protobuf",
            "tex" => "latex",
            _ => return None,
        },
    })
}

const IMAGE: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif", "apng", "jfif", "pjpeg"];
const VIDEO: &[&str] = &["mp4", "m4v", "webm", "mkv", "mov", "avi", "ogv", "mpg", "mpeg", "3gp", "wmv", "flv", "ts", "m2ts"];
const AUDIO: &[&str] = &["mp3", "wav", "ogg", "oga", "opus", "flac", "m4a", "aac", "weba", "wma", "aiff", "aif"];
const FONT: &[&str] = &["ttf", "otf", "woff", "woff2"];

pub fn inspect(path: &str) -> AppResult<Viewable> {
    let p = checked(path)?;
    let meta = fs::metadata(&p)?;
    if meta.is_dir() {
        return Ok(Viewable::Folder);
    }
    if meta.len() == 0 {
        return Ok(Viewable::Empty);
    }
    let ext = ext_of(&p);
    let e = ext.as_str();
    if IMAGE.contains(&e) {
        return Ok(Viewable::Image);
    }
    // .ts is TypeScript far more often than a video stream on a desktop; let the bytes decide.
    if VIDEO.contains(&e) && !(e == "ts" && looks_like_text(&p)) {
        return Ok(Viewable::Video);
    }
    if AUDIO.contains(&e) {
        return Ok(Viewable::Audio);
    }
    if FONT.contains(&e) {
        return Ok(Viewable::Font);
    }
    let converted = match e {
        "pdf" => return Ok(Viewable::Pdf),
        "docx" | "docm" | "dotx" => docx(&p).map(|blocks| Viewable::Document { blocks, format: "Word document".into() }),
        "odt" | "ott" => odt(&p).map(|blocks| Viewable::Document { blocks, format: "OpenDocument text".into() }),
        "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" => sheets(&p).map(|sheets| Viewable::Sheets { sheets, format: if e == "ods" { "OpenDocument spreadsheet".into() } else { "Excel workbook".into() } }),
        "csv" | "tsv" => delimited(&p, if e == "tsv" { b'\t' } else { b',' }).map(|sheets| Viewable::Sheets { sheets, format: e.to_uppercase() }),
        "pptx" | "pptm" => pptx(&p).map(|slides| Viewable::Slides { slides, format: "PowerPoint presentation".into() }),
        "odp" => odp(&p).map(|slides| Viewable::Slides { slides, format: "OpenDocument presentation".into() }),
        "zip" | "jar" | "apk" | "war" | "epub" | "xpi" | "whl" | "nupkg" | "vsix" => zip_listing(&p).map(|(entries, total)| Viewable::Archive { entries, total, format: e.to_uppercase() }),
        "tar" | "tar.gz" | "tgz" | "tar.xz" | "tar.bz2" | "tar.zst" => tar_listing(&p, e).map(|(entries, total)| Viewable::Archive { entries, total, format: e.to_uppercase() }),
        "md" | "markdown" | "mdx" => {
            let (text, truncated) = read_text(&p)?;
            return Ok(Viewable::Markdown { text, truncated });
        }
        _ => Err(AppError::Other(String::new())),
    };
    match converted {
        Ok(v) => return Ok(v),
        // A file named .docx that isn't one, or a damaged archive: say why instead of failing.
        Err(err) if !err.to_string().is_empty() && !matches!(e, "csv" | "tsv") => {
            if matches!(e, "docx" | "docm" | "dotx" | "odt" | "ott" | "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" | "pptx" | "pptm" | "odp" | "zip" | "jar" | "apk" | "war" | "epub" | "xpi" | "whl" | "nupkg" | "vsix" | "tar" | "tar.gz" | "tgz" | "tar.xz" | "tar.bz2" | "tar.zst") {
                return Ok(Viewable::Binary { hex: hex_dump(&p)?, description: Some(format!("Couldn't read this file: {err}")) });
            }
        }
        Err(_) => {}
    }
    if looks_like_text(&p) {
        let (text, truncated) = read_text(&p)?;
        let lines = text.lines().count();
        return Ok(Viewable::Text { text, truncated, lang: language(&p, e).map(String::from), lines });
    }
    Ok(Viewable::Binary { hex: hex_dump(&p)?, description: describe(&p) })
}

fn looks_like_text(p: &Path) -> bool {
    let mut buf = Vec::with_capacity(8192);
    if File::open(p).and_then(|f| f.take(8192).read_to_end(&mut buf)).is_err() {
        return false;
    }
    if buf.contains(&0) {
        return false;
    }
    let s = String::from_utf8_lossy(&buf);
    s.chars().filter(|c| *c == '\u{FFFD}').count() <= s.len() / 50 + 1
}

fn read_text(p: &Path) -> AppResult<(String, bool)> {
    let len = fs::metadata(p)?.len() as usize;
    let mut buf = Vec::with_capacity(TEXT_LIMIT.min(len));
    File::open(p)?.take(TEXT_LIMIT as u64).read_to_end(&mut buf)?;
    Ok((String::from_utf8_lossy(&buf).into_owned(), len > TEXT_LIMIT))
}

/// The first 4 KiB as offset, hex and printable columns.
fn hex_dump(p: &Path) -> AppResult<String> {
    let mut buf = Vec::with_capacity(4096);
    File::open(p)?.take(4096).read_to_end(&mut buf)?;
    let mut out = String::with_capacity(buf.len() * 5);
    for (i, chunk) in buf.chunks(16).enumerate() {
        out.push_str(&format!("{:08x}  ", i * 16));
        for j in 0..16 {
            match chunk.get(j) {
                Some(b) => out.push_str(&format!("{b:02x} ")),
                None => out.push_str("   "),
            }
            if j == 7 {
                out.push(' ');
            }
        }
        out.push_str(" │");
        out.extend(chunk.iter().map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '·' }));
        out.push_str("│\n");
    }
    Ok(out)
}

/// What a binary file is, from its first bytes. Built in, so it works without the `file` tool.
fn describe(p: &Path) -> Option<String> {
    let mut head = Vec::with_capacity(512);
    File::open(p).ok()?.take(512).read_to_end(&mut head).ok()?;
    let h = head.as_slice();
    let at = |off: usize, sig: &[u8]| h.len() >= off + sig.len() && &h[off..off + sig.len()] == sig;
    Some(
        if at(0, b"\x7fELF") {
            let class = if h.get(4) == Some(&2) { "64-bit" } else { "32-bit" };
            let kind = match h.get(16) {
                Some(2) => "executable",
                Some(3) => "executable or shared library",
                Some(1) => "object file",
                Some(4) => "core dump",
                _ => "file",
            };
            format!("Linux program (ELF {class} {kind})")
        } else if at(0, b"MZ") {
            "Windows program (PE executable)".into()
        } else if at(0, b"\x1f\x8b") {
            "gzip-compressed data".into()
        } else if at(0, b"\xfd7zXZ\x00") {
            "xz-compressed data".into()
        } else if at(0, b"\x28\xb5\x2f\xfd") {
            "Zstandard-compressed data".into()
        } else if at(0, b"BZh") {
            "bzip2-compressed data".into()
        } else if at(0, b"7z\xbc\xaf\x27\x1c") {
            "7-Zip archive".into()
        } else if at(0, b"Rar!\x1a\x07") {
            "RAR archive".into()
        } else if at(0, b"!<arch>\ndebian") {
            "Debian package".into()
        } else if at(0, b"!<arch>") {
            "ar archive or static library".into()
        } else if at(0, b"\xed\xab\xee\xdb") {
            "RPM package".into()
        } else if at(0, b"SQLite format 3\x00") {
            "SQLite database".into()
        } else if at(0, b"\xca\xfe\xba\xbe") {
            "Java class file or macOS universal binary".into()
        } else if at(0, b"\x00asm") {
            "WebAssembly module".into()
        } else if at(0, b"PK\x03\x04") {
            "ZIP-based archive".into()
        } else if at(257, b"ustar") {
            "tar archive".into()
        } else if at(0, b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") {
            "Old Microsoft Office document (OLE)".into()
        } else if at(0, b"{\\rtf") {
            "Rich Text document".into()
        } else if at(0, b"OggS") {
            "Ogg media".into()
        } else if at(0, b"ID3") || at(0, b"\xff\xfb") {
            "MP3 audio".into()
        } else if at(4, b"ftyp") {
            "MP4 or QuickTime media".into()
        } else if at(0, b"\x1a\x45\xdf\xa3") {
            "Matroska or WebM media".into()
        } else if at(0, b"RIFF") && at(8, b"WAVE") {
            "WAV audio".into()
        } else if at(0, b"RIFF") && at(8, b"AVI ") {
            "AVI video".into()
        } else if at(0, b"%PDF") {
            "PDF document".into()
        } else if at(0, b"\x89PNG") {
            "PNG image".into()
        } else if at(0, b"\xff\xd8\xff") {
            "JPEG image".into()
        } else if at(0, b"GIF8") {
            "GIF image".into()
        } else if at(0, b"wOFF") || at(0, b"wOF2") || at(0, b"\x00\x01\x00\x00") || at(0, b"OTTO") {
            "Font".into()
        } else if at(0, b"LUKS\xba\xbe") {
            "LUKS encrypted volume".into()
        } else if at(0x8001, b"CD001") {
            "ISO 9660 disc image".into()
        } else {
            return None;
        },
    )
}

/// The file as a data: URL, for formats the page needs as bytes when the file sits outside the
/// folders the asset protocol may read (system fonts, files under /usr or /etc).
pub fn data_url(path: &str) -> AppResult<String> {
    let p = checked(path)?;
    let len = fs::metadata(&p)?.len();
    if len > DATA_URL_LIMIT {
        return Err(AppError::InvalidInput(format!("too large to load here ({} MB)", len / 1_048_576)));
    }
    let mime = match ext_of(&p).as_str() {
        "png" | "apng" => "image/png",
        "jpg" | "jpeg" | "jfif" | "pjpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(fs::read(&p)?)))
}

// ---------------------------------------------------------------------------------------------
// XML helpers shared by the Office and OpenDocument readers

fn attr(e: &BytesStart, local: &[u8]) -> Option<String> {
    e.attributes().flatten().find(|a| a.key.local_name().as_ref() == local).map(|a| unescape(&String::from_utf8_lossy(&a.value)))
}

/// Attribute text with entity and character references resolved.
fn unescape(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        match rest[i + 1..].find(';') {
            Some(j) if j <= 10 => {
                out.push_str(&reference(&rest[i + 1..i + 1 + j]));
                rest = &rest[i + j + 2..];
            }
            _ => {
                out.push('&');
                rest = &rest[i + 1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn zip_text(z: &mut zip::ZipArchive<File>, name: &str) -> AppResult<String> {
    let mut f = z.by_name(name).map_err(|e| AppError::Other(format!("{name}: {e}")))?;
    let mut s = String::new();
    f.read_to_string(&mut s)?;
    Ok(s)
}

fn open_zip(p: &Path) -> AppResult<zip::ZipArchive<File>> {
    zip::ZipArchive::new(File::open(p)?).map_err(|e| AppError::Other(format!("not a valid package: {e}")))
}

/// An embedded picture as a data: URL, within an overall budget so a photo-heavy document
/// doesn't send hundreds of megabytes to the page.
fn embed_image(z: &mut zip::ZipArchive<File>, name: &str, budget: &mut usize) -> Option<String> {
    let mut f = z.by_name(name).ok()?;
    let size = f.size() as usize;
    if size > *budget {
        return None;
    }
    let mut bytes = Vec::with_capacity(size);
    f.read_to_end(&mut bytes).ok()?;
    *budget -= bytes.len();
    let lower = name.to_lowercase();
    let mime = if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else {
        // EMF and WMF drawings: the webview can't show them.
        return None;
    };
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Text of a character or entity reference such as &amp; or &#8217;.
fn reference(name: &str) -> String {
    match name {
        "amp" => "&".into(),
        "lt" => "<".into(),
        "gt" => ">".into(),
        "quot" => "\"".into(),
        "apos" => "'".into(),
        n if n.starts_with("#x") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32).map(String::from).unwrap_or_default(),
        n if n.starts_with('#') => n[1..].parse::<u32>().ok().and_then(char::from_u32).map(String::from).unwrap_or_default(),
        _ => String::new(),
    }
}

/// Pushes text onto the last run, or starts a run when the formatting changed.
fn push_run(runs: &mut Vec<Run>, text: &str, fmt: (bool, bool, bool)) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = runs.last_mut() {
        if (last.bold, last.italic, last.underline) == fmt {
            last.text.push_str(text);
            return;
        }
    }
    runs.push(Run { text: text.to_string(), bold: fmt.0, italic: fmt.1, underline: fmt.2 });
}

fn plain(runs: &[Run]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}

fn on(e: &BytesStart) -> bool {
    !matches!(attr(e, b"val").as_deref(), Some("0" | "false" | "none" | "off"))
}

// ---------------------------------------------------------------------------------------------
// Word (.docx)

fn rels(z: &mut zip::ZipArchive<File>, path: &str, base: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(xml) = zip_text(z, path) else { return map };
    let mut r = Reader::from_str(&xml);
    loop {
        match r.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) if e.local_name().as_ref() == b"Relationship" => {
                if let (Some(id), Some(target)) = (attr(&e, b"Id"), attr(&e, b"Target")) {
                    let full = if let Some(abs) = target.strip_prefix('/') { abs.to_string() } else { normalize(&format!("{base}/{target}")) };
                    map.insert(id, full);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    map
}

/// Resolves "word/../media/x.png" style paths inside a package.
fn normalize(path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn docx(p: &Path) -> AppResult<Vec<Block>> {
    let mut z = open_zip(p)?;
    let xml = zip_text(&mut z, "word/document.xml")?;
    let rel = rels(&mut z, "word/_rels/document.xml.rels", "word");
    let mut budget = IMAGE_BYTES_LIMIT;
    let mut blocks = Vec::new();
    let mut r = Reader::from_str(&xml);

    let mut runs: Vec<Run> = Vec::new();
    let (mut bold, mut italic, mut underline) = (false, false, false);
    let mut in_rpr = false;
    let mut in_text = false;
    let mut style: Option<String> = None;
    let mut list_level: Option<u8> = None;
    let mut pending_images: Vec<String> = Vec::new();
    // Tables: rows of cells; text inside a cell collects into the cell, not into blocks.
    let mut tables: Vec<Vec<Vec<String>>> = Vec::new();
    let mut cell: Option<String> = None;

    loop {
        let ev = match r.read_event() {
            Ok(ev) => ev,
            Err(e) => return Err(AppError::Other(format!("document.xml: {e}"))),
        };
        match ev {
            Event::Start(e) => match e.local_name().as_ref() {
                b"p" => {
                    runs.clear();
                    style = None;
                    list_level = None;
                }
                b"r" => (bold, italic, underline) = (false, false, false),
                b"rPr" => in_rpr = true,
                b"t" => in_text = true,
                b"tbl" => tables.push(Vec::new()),
                b"tr" => {
                    if let Some(t) = tables.last_mut() {
                        t.push(Vec::new());
                    }
                }
                b"tc" => cell = Some(String::new()),
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                b"b" if in_rpr => bold = on(&e),
                b"i" if in_rpr => italic = on(&e),
                b"u" if in_rpr => underline = on(&e),
                b"pStyle" => style = attr(&e, b"val"),
                b"ilvl" => list_level = Some(attr(&e, b"val").and_then(|v| v.parse().ok()).unwrap_or(0)),
                b"numId" => {
                    if list_level.is_none() {
                        list_level = Some(0);
                    }
                }
                b"tab" if !in_rpr => push_run(&mut runs, "\t", (bold, italic, underline)),
                b"br" | b"cr" => push_run(&mut runs, "\n", (bold, italic, underline)),
                b"blip" => {
                    if let Some(target) = attr(&e, b"embed").and_then(|id| rel.get(&id).cloned()) {
                        if let Some(src) = embed_image(&mut z, &target, &mut budget) {
                            pending_images.push(src);
                        }
                    }
                }
                _ => {}
            },
            Event::Text(t) if in_text => {
                let s = t.decode().map(|c| c.into_owned()).unwrap_or_default();
                push_run(&mut runs, &s, (bold, italic, underline));
            }
            Event::GeneralRef(g) if in_text => {
                let name = g.decode().map(|c| c.into_owned()).unwrap_or_default();
                push_run(&mut runs, &reference(&name), (bold, italic, underline));
            }
            Event::End(e) => match e.local_name().as_ref() {
                b"rPr" => in_rpr = false,
                b"t" => in_text = false,
                b"p" => {
                    if let Some(c) = cell.as_mut() {
                        if !c.is_empty() {
                            c.push('\n');
                        }
                        c.push_str(&plain(&runs));
                    } else {
                        let text = std::mem::take(&mut runs);
                        let heading = style.as_deref().and_then(|s| {
                            let s = s.to_lowercase();
                            if s == "title" {
                                Some(1)
                            } else if s == "subtitle" {
                                Some(2)
                            } else {
                                s.strip_prefix("heading").and_then(|n| n.trim().parse::<u8>().ok()).map(|n| n.clamp(1, 6))
                            }
                        });
                        if !plain(&text).trim().is_empty() {
                            blocks.push(match (heading, list_level) {
                                (Some(level), _) => Block::Heading { level, runs: text },
                                (None, Some(level)) => Block::ListItem { level, runs: text },
                                _ => Block::Paragraph { runs: text },
                            });
                        }
                        for src in pending_images.drain(..) {
                            blocks.push(Block::Image { src });
                        }
                    }
                    runs.clear();
                }
                b"tc" => {
                    if let (Some(c), Some(row)) = (cell.take(), tables.last_mut().and_then(|t| t.last_mut())) {
                        row.push(c);
                    }
                }
                b"tbl" => {
                    if let Some(rows) = tables.pop() {
                        if tables.is_empty() {
                            blocks.push(Block::Table { rows });
                            for src in pending_images.drain(..) {
                                blocks.push(Block::Image { src });
                            }
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(blocks)
}

// ---------------------------------------------------------------------------------------------
// OpenDocument text (.odt)

/// Bold, italic and underline per automatic style name.
fn od_styles(xml: &str) -> HashMap<String, (bool, bool, bool)> {
    let mut map = HashMap::new();
    let mut r = Reader::from_str(xml);
    let mut current: Option<String> = None;
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) if e.local_name().as_ref() == b"style" => current = attr(&e, b"name"),
            Ok(Event::Empty(e)) if e.local_name().as_ref() == b"text-properties" => {
                if let Some(name) = current.clone() {
                    let bold = attr(&e, b"font-weight").is_some_and(|w| w == "bold" || w.parse::<u32>().is_ok_and(|n| n >= 600));
                    let italic = attr(&e, b"font-style").is_some_and(|s| s == "italic" || s == "oblique");
                    let underline = attr(&e, b"text-underline-style").is_some_and(|s| s != "none");
                    map.insert(name, (bold, italic, underline));
                }
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == b"style" => current = None,
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    map
}

fn odt(p: &Path) -> AppResult<Vec<Block>> {
    let mut z = open_zip(p)?;
    let xml = zip_text(&mut z, "content.xml")?;
    let styles = od_styles(&xml);
    let mut budget = IMAGE_BYTES_LIMIT;
    let mut blocks = Vec::new();
    let mut r = Reader::from_str(&xml);

    let mut runs: Vec<Run> = Vec::new();
    // Paragraph kind while inside one: heading level, or list depth.
    let mut para: Option<(Option<u8>, Option<u8>)> = None;
    let mut list_depth: u8 = 0;
    let mut fmt_stack: Vec<(bool, bool, bool)> = Vec::new();
    let mut tables: Vec<Vec<Vec<String>>> = Vec::new();
    let mut cell: Option<String> = None;
    let mut in_body = false;

    let fmt = |stack: &Vec<(bool, bool, bool)>| stack.last().copied().unwrap_or_default();
    loop {
        let ev = match r.read_event() {
            Ok(ev) => ev,
            Err(e) => return Err(AppError::Other(format!("content.xml: {e}"))),
        };
        match ev {
            Event::Start(e) => match e.local_name().as_ref() {
                b"body" => in_body = true,
                b"h" | b"p" if in_body => {
                    runs.clear();
                    let level = (e.local_name().as_ref() == b"h").then(|| attr(&e, b"outline-level").and_then(|v| v.parse().ok()).unwrap_or(1u8).clamp(1, 6));
                    para = Some((level, (list_depth > 0).then(|| list_depth - 1)));
                    fmt_stack = vec![attr(&e, b"style-name").and_then(|s| styles.get(&s).copied()).unwrap_or_default()];
                }
                b"span" => {
                    let parent = fmt(&fmt_stack);
                    let own = attr(&e, b"style-name").and_then(|s| styles.get(&s).copied()).unwrap_or_default();
                    fmt_stack.push((parent.0 || own.0, parent.1 || own.1, parent.2 || own.2));
                }
                b"list" => list_depth += 1,
                b"table" => tables.push(Vec::new()),
                b"table-row" => {
                    if let Some(t) = tables.last_mut() {
                        t.push(Vec::new());
                    }
                }
                b"table-cell" => cell = Some(String::new()),
                _ => {}
            },
            Event::Empty(e) => match e.local_name().as_ref() {
                b"s" if para.is_some() => {
                    let n = attr(&e, b"c").and_then(|c| c.parse::<usize>().ok()).unwrap_or(1).min(200);
                    push_run(&mut runs, &" ".repeat(n), fmt(&fmt_stack));
                }
                b"tab" if para.is_some() => push_run(&mut runs, "\t", fmt(&fmt_stack)),
                b"line-break" if para.is_some() => push_run(&mut runs, "\n", fmt(&fmt_stack)),
                b"image" => {
                    if let Some(href) = attr(&e, b"href") {
                        if let Some(src) = embed_image(&mut z, &href, &mut budget) {
                            blocks.push(Block::Image { src });
                        }
                    }
                }
                b"table-cell" => {
                    if let Some(row) = tables.last_mut().and_then(|t| t.last_mut()) {
                        row.push(String::new());
                    }
                }
                _ => {}
            },
            Event::Text(t) if para.is_some() => {
                let s = t.decode().map(|c| c.into_owned()).unwrap_or_default();
                push_run(&mut runs, &s, fmt(&fmt_stack));
            }
            Event::GeneralRef(g) if para.is_some() => {
                let name = g.decode().map(|c| c.into_owned()).unwrap_or_default();
                push_run(&mut runs, &reference(&name), fmt(&fmt_stack));
            }
            Event::End(e) => match e.local_name().as_ref() {
                b"span" => {
                    if fmt_stack.len() > 1 {
                        fmt_stack.pop();
                    }
                }
                b"h" | b"p" => {
                    if let Some((heading, list)) = para.take() {
                        let text = std::mem::take(&mut runs);
                        if let Some(c) = cell.as_mut() {
                            if !c.is_empty() {
                                c.push('\n');
                            }
                            c.push_str(&plain(&text));
                        } else if !plain(&text).trim().is_empty() {
                            blocks.push(match (heading, list) {
                                (Some(level), _) => Block::Heading { level, runs: text },
                                (None, Some(level)) => Block::ListItem { level, runs: text },
                                _ => Block::Paragraph { runs: text },
                            });
                        }
                    }
                }
                b"list" => list_depth = list_depth.saturating_sub(1),
                b"table-cell" => {
                    if let (Some(c), Some(row)) = (cell.take(), tables.last_mut().and_then(|t| t.last_mut())) {
                        row.push(c);
                    }
                }
                b"table" => {
                    if let Some(rows) = tables.pop() {
                        if tables.is_empty() {
                            blocks.push(Block::Table { rows });
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(blocks)
}

// ---------------------------------------------------------------------------------------------
// Spreadsheets

fn sheets(p: &Path) -> AppResult<Vec<Sheet>> {
    use calamine::{open_workbook_auto, Data, Reader as _};
    let mut wb = open_workbook_auto(p).map_err(|e| AppError::Other(e.to_string()))?;
    let names = wb.sheet_names().to_vec();
    let mut out = Vec::new();
    for name in names.into_iter().take(32) {
        let Ok(range) = wb.worksheet_range(&name) else { continue };
        let (h, w) = range.get_size();
        let rows = range
            .rows()
            .take(MAX_ROWS)
            .map(|row| {
                row.iter()
                    .take(MAX_COLS)
                    .map(|c| match c {
                        Data::Empty => String::new(),
                        Data::Float(f) if f.fract() == 0.0 && f.abs() < 1e15 => format!("{}", *f as i64),
                        Data::DateTime(d) => d
                            .as_datetime()
                            .map(|dt| {
                                let s = dt.to_string();
                                s.strip_suffix(" 00:00:00").map(String::from).unwrap_or_else(|| s.trim_end_matches(":00").to_string())
                            })
                            .unwrap_or_else(|| d.to_string()),
                        Data::Error(e) => format!("#{e:?}"),
                        other => other.to_string(),
                    })
                    .collect()
            })
            .collect();
        out.push(Sheet { name, rows, total_rows: h, total_cols: w });
    }
    if out.is_empty() {
        return Err(AppError::Other("the workbook has no readable sheets".into()));
    }
    Ok(out)
}

/// CSV and TSV with quoted fields, doubled quotes and line breaks inside quotes.
fn delimited(p: &Path, sep: u8) -> AppResult<Vec<Sheet>> {
    let (text, _) = read_text(p)?;
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut total = 0usize;
    let mut chars = text.chars().peekable();
    let sep = sep as char;
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(c);
            }
        } else if c == '"' && field.is_empty() {
            quoted = true;
        } else if c == sep {
            row.push(std::mem::take(&mut field));
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            total += 1;
            if rows.len() < MAX_ROWS {
                row.truncate(MAX_COLS);
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            field.push(c);
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        total += 1;
        if rows.len() < MAX_ROWS {
            rows.push(row);
        }
    }
    let cols = rows.iter().map(Vec::len).max().unwrap_or(0);
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(vec![Sheet { name, rows, total_rows: total, total_cols: cols }])
}

// ---------------------------------------------------------------------------------------------
// Presentations

fn pptx(p: &Path) -> AppResult<Vec<Slide>> {
    let mut z = open_zip(p)?;
    // Slide order comes from presentation.xml; the file names don't have to match it.
    let pres = zip_text(&mut z, "ppt/presentation.xml")?;
    let rel = rels(&mut z, "ppt/_rels/presentation.xml.rels", "ppt");
    let mut order = Vec::new();
    let mut r = Reader::from_str(&pres);
    loop {
        match r.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) if e.local_name().as_ref() == b"sldId" => {
                if let Some(target) = attr(&e, b"id").filter(|_| true).and_then(|_| {
                    // r:id is the relationship id; plain "id" is a number. Find the r: one.
                    e.attributes().flatten().find(|a| a.key.as_ref().ends_with(b":id")).map(|a| unescape(&String::from_utf8_lossy(&a.value))).and_then(|id| rel.get(&id).cloned())
                }) {
                    order.push(target);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let mut slides = Vec::new();
    for path in order.into_iter().take(500) {
        let Ok(xml) = zip_text(&mut z, &path) else { continue };
        let mut r = Reader::from_str(&xml);
        let mut title: Option<String> = None;
        let mut lines = Vec::new();
        let mut is_title = false;
        let mut in_text = false;
        let mut level = 0u8;
        let mut para = String::new();
        loop {
            match r.read_event() {
                Ok(Event::Start(e)) => match e.local_name().as_ref() {
                    b"sp" => is_title = false,
                    b"t" => in_text = true,
                    b"p" => {
                        para.clear();
                        level = 0;
                    }
                    b"pPr" => level = attr(&e, b"lvl").and_then(|v| v.parse().ok()).unwrap_or(0),
                    _ => {}
                },
                Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                    b"ph" => is_title = matches!(attr(&e, b"type").as_deref(), Some("title" | "ctrTitle")),
                    b"pPr" => level = attr(&e, b"lvl").and_then(|v| v.parse().ok()).unwrap_or(0),
                    b"br" => para.push('\n'),
                    _ => {}
                },
                Ok(Event::Text(t)) if in_text => para.push_str(&t.decode().map(|c| c.into_owned()).unwrap_or_default()),
                Ok(Event::GeneralRef(g)) if in_text => para.push_str(&reference(&g.decode().map(|c| c.into_owned()).unwrap_or_default())),
                Ok(Event::End(e)) => match e.local_name().as_ref() {
                    b"t" => in_text = false,
                    b"p" => {
                        let text = para.trim().to_string();
                        if !text.is_empty() {
                            if is_title && title.is_none() {
                                title = Some(text);
                            } else {
                                lines.push((level, text));
                            }
                        }
                    }
                    _ => {}
                },
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
        slides.push(Slide { title, lines });
    }
    if slides.is_empty() {
        return Err(AppError::Other("no slides found".into()));
    }
    Ok(slides)
}

fn odp(p: &Path) -> AppResult<Vec<Slide>> {
    let mut z = open_zip(p)?;
    let xml = zip_text(&mut z, "content.xml")?;
    let mut r = Reader::from_str(&xml);
    let mut slides = Vec::new();
    let mut current: Option<Slide> = None;
    let mut frame_is_title = false;
    let mut depth = 0u8;
    let mut in_para = false;
    let mut para = String::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                b"page" => current = Some(Slide { title: None, lines: Vec::new() }),
                b"frame" => frame_is_title = matches!(attr(&e, b"class").as_deref(), Some("title")),
                b"list" => depth += 1,
                b"p" | b"h" => {
                    in_para = true;
                    para.clear();
                }
                _ => {}
            },
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"s" if in_para => para.push(' '),
                b"line-break" if in_para => para.push('\n'),
                _ => {}
            },
            Ok(Event::Text(t)) if in_para => para.push_str(&t.decode().map(|c| c.into_owned()).unwrap_or_default()),
            Ok(Event::GeneralRef(g)) if in_para => para.push_str(&reference(&g.decode().map(|c| c.into_owned()).unwrap_or_default())),
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                b"p" | b"h" => {
                    in_para = false;
                    let text = para.trim().to_string();
                    if let (false, Some(s)) = (text.is_empty(), current.as_mut()) {
                        if frame_is_title && s.title.is_none() {
                            s.title = Some(text);
                        } else {
                            s.lines.push((depth.saturating_sub(1), text));
                        }
                    }
                }
                b"list" => depth = depth.saturating_sub(1),
                b"frame" => frame_is_title = false,
                b"page" => {
                    if let Some(s) = current.take() {
                        slides.push(s);
                    }
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    if slides.is_empty() {
        return Err(AppError::Other("no slides found".into()));
    }
    Ok(slides)
}

// ---------------------------------------------------------------------------------------------
// Archives

fn zip_listing(p: &Path) -> AppResult<(Vec<ArchiveEntry>, usize)> {
    let mut z = open_zip(p)?;
    let total = z.len();
    let mut out = Vec::with_capacity(total.min(MAX_ENTRIES));
    for i in 0..total.min(MAX_ENTRIES) {
        let f = z.by_index_raw(i).map_err(|e| AppError::Other(e.to_string()))?;
        out.push(ArchiveEntry { name: f.name().to_string(), size: f.size(), dir: f.is_dir() });
    }
    Ok((out, total))
}

/// Reads tar headers out of a byte stream as it is decompressed, skipping file contents, so
/// listing a large archive never holds it in memory.
struct TarScanner {
    buf: Vec<u8>,
    skip: u64,
    long_name: Option<String>,
    reading_long_name: Option<usize>,
    entries: Vec<ArchiveEntry>,
    total: usize,
    done: bool,
}

impl TarScanner {
    fn new() -> Self {
        TarScanner { buf: Vec::with_capacity(512), skip: 0, long_name: None, reading_long_name: None, entries: Vec::new(), total: 0, done: false }
    }

    fn octal(field: &[u8]) -> u64 {
        // GNU base-256 for files over 8 GiB.
        if field.first().is_some_and(|b| b & 0x80 != 0) {
            return field[1..].iter().fold(0u64, |n, &b| (n << 8) | b as u64);
        }
        let s: String = field.iter().take_while(|&&b| b != 0 && b != b' ').map(|&b| b as char).collect();
        u64::from_str_radix(s.trim(), 8).unwrap_or(0)
    }

    fn header(&mut self, h: &[u8]) {
        if h.iter().all(|&b| b == 0) {
            self.done = true;
            return;
        }
        let size = Self::octal(&h[124..136]);
        let kind = h[156];
        let padded = size.div_ceil(512) * 512;
        let field = |r: std::ops::Range<usize>| String::from_utf8_lossy(&h[r]).trim_end_matches('\0').to_string();
        if kind == b'L' {
            // GNU long name: the next `size` bytes are the name of the following entry.
            self.reading_long_name = Some(size as usize);
            self.skip = padded;
            return;
        }
        if kind == b'x' || kind == b'g' {
            self.skip = padded;
            return;
        }
        let name = self.long_name.take().unwrap_or_else(|| {
            let prefix = if &h[257..262] == b"ustar" { field(345..500) } else { String::new() };
            let base = field(0..100);
            if prefix.is_empty() { base } else { format!("{prefix}/{base}") }
        });
        self.total += 1;
        if self.entries.len() < MAX_ENTRIES {
            self.entries.push(ArchiveEntry { dir: kind == b'5' || name.ends_with('/'), name, size });
        }
        self.skip = padded;
    }
}

impl std::io::Write for TarScanner {
    fn write(&mut self, mut data: &[u8]) -> std::io::Result<usize> {
        let n = data.len();
        while !data.is_empty() && !self.done {
            if self.skip > 0 {
                let take = (self.skip as usize).min(data.len());
                if let Some(want) = self.reading_long_name {
                    let have = self.buf.len();
                    if have < want {
                        let add = (want - have).min(take);
                        self.buf.extend_from_slice(&data[..add]);
                    }
                }
                self.skip -= take as u64;
                data = &data[take..];
                if self.skip == 0 {
                    if self.reading_long_name.take().is_some() {
                        self.long_name = Some(String::from_utf8_lossy(&self.buf).trim_end_matches('\0').to_string());
                    }
                    self.buf.clear();
                }
                continue;
            }
            let take = (512 - self.buf.len()).min(data.len());
            self.buf.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.buf.len() == 512 {
                let h = std::mem::take(&mut self.buf);
                self.header(&h);
            }
        }
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn tar_listing(p: &Path, ext: &str) -> AppResult<(Vec<ArchiveEntry>, usize)> {
    let mut file = BufReader::new(File::open(p)?);
    let mut scan = TarScanner::new();
    let err = |e: std::io::Error| AppError::Other(format!("couldn't decompress: {e}"));
    match ext {
        "tar" => std::io::copy(&mut file, &mut scan).map(|_| ()).map_err(err)?,
        "tar.gz" | "tgz" => std::io::copy(&mut flate2::read::GzDecoder::new(file), &mut scan).map(|_| ()).map_err(err)?,
        "tar.bz2" => std::io::copy(&mut bzip2_rs::DecoderReader::new(file), &mut scan).map(|_| ()).map_err(err)?,
        "tar.zst" => {
            let mut d = ruzstd::decoding::StreamingDecoder::new(file).map_err(|e| AppError::Other(format!("couldn't decompress: {e}")))?;
            std::io::copy(&mut d, &mut scan).map(|_| ()).map_err(err)?
        }
        // liblzma is compiled into Deck (the "static" feature), not taken from the system.
        "tar.xz" => std::io::copy(&mut liblzma::read::XzDecoder::new(file), &mut scan).map(|_| ()).map_err(err)?,
        _ => return Err(AppError::InvalidInput(format!("unknown archive type {ext}"))),
    }
    if scan.total == 0 && !scan.done {
        return Err(AppError::Other("not a tar archive".into()));
    }
    Ok((scan.entries, scan.total))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("deck-viewer-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        d.join(name)
    }

    fn package(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let p = tmp(name);
        let mut z = zip::ZipWriter::new(File::create(&p).unwrap());
        for (n, body) in files {
            z.start_file(*n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        p
    }

    #[test]
    fn reads_docx_headings_runs_lists_and_tables() {
        let doc = r#"<?xml version="1.0"?><w:document xmlns:w="w"><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Report</w:t></w:r></w:p>
            <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t xml:space="preserve"> and plain &amp; more</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            </w:body></w:document>"#;
        let p = package("t.docx", &[("word/document.xml", doc)]);
        let Viewable::Document { blocks, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not a document") };
        assert!(matches!(&blocks[0], Block::Heading { level: 1, runs } if plain(runs) == "Report"));
        match &blocks[1] {
            Block::Paragraph { runs } => {
                assert_eq!(runs.len(), 2);
                assert!(runs[0].bold && runs[0].text == "Bold");
                assert_eq!(runs[1].text, " and plain & more");
            }
            b => panic!("{b:?}"),
        }
        assert!(matches!(&blocks[2], Block::ListItem { level: 1, .. }));
        assert!(matches!(&blocks[3], Block::Table { rows } if rows == &vec![vec!["A1".to_string(), "B1".to_string()]]));
    }

    #[test]
    fn reads_odt_with_styles() {
        let content = r#"<?xml version="1.0"?><office:document-content xmlns:office="o" xmlns:style="s" xmlns:text="t" xmlns:fo="f">
            <office:automatic-styles><style:style style:name="T1"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>
            <office:body><office:text>
            <text:h text:outline-level="2">Title</text:h>
            <text:p>Hello <text:span text:style-name="T1">world</text:span><text:s text:c="2"/>!</text:p>
            <text:list><text:list-item><text:p>One</text:p></text:list-item></text:list>
            </office:text></office:body></office:document-content>"#;
        let p = package("t.odt", &[("content.xml", content)]);
        let Viewable::Document { blocks, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not a document") };
        assert!(matches!(&blocks[0], Block::Heading { level: 2, .. }));
        match &blocks[1] {
            Block::Paragraph { runs } => {
                assert_eq!(plain(runs), "Hello world  !");
                assert!(runs.iter().any(|r| r.bold && r.text == "world"));
            }
            b => panic!("{b:?}"),
        }
        assert!(matches!(&blocks[2], Block::ListItem { level: 0, .. }));
    }

    #[test]
    fn reads_csv_with_quotes() {
        let p = tmp("t.csv");
        fs::write(&p, "name,note\n\"Smith, J\",\"said \"\"hi\"\"\"\nx,\"two\nlines\"\n").unwrap();
        let Viewable::Sheets { sheets, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not sheets") };
        assert_eq!(sheets[0].rows[1], vec!["Smith, J", "said \"hi\""]);
        assert_eq!(sheets[0].rows[2][1], "two\nlines");
        assert_eq!(sheets[0].total_rows, 3);
    }

    #[test]
    fn reads_pptx_titles_and_bullets() {
        let pres = r#"<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>"#;
        let rels = r#"<Relationships><Relationship Id="rId2" Target="slides/slide1.xml"/></Relationships>"#;
        let slide = r#"<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Plan</a:t></a:r></a:p></p:txBody></p:sp>
            <p:sp><p:txBody><a:p><a:r><a:t>First</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Detail</a:t></a:r></a:p></p:txBody></p:sp>
            </p:spTree></p:cSld></p:sld>"#;
        let p = package("t.pptx", &[("ppt/presentation.xml", pres), ("ppt/_rels/presentation.xml.rels", rels), ("ppt/slides/slide1.xml", slide)]);
        let Viewable::Slides { slides, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not slides") };
        assert_eq!(slides[0].title.as_deref(), Some("Plan"));
        assert_eq!(slides[0].lines, vec![(0, "First".to_string()), (1, "Detail".to_string())]);
    }

    #[test]
    fn lists_zip_and_falls_back_to_hex() {
        let p = package("t.zip", &[("a.txt", "hello"), ("dir/b.txt", "x")]);
        let Viewable::Archive { entries, total, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not an archive") };
        assert_eq!(total, 2);
        assert_eq!(entries[0].name, "a.txt");

        let b = tmp("blob.bin");
        fs::write(&b, [0u8, 1, 2, 255, b'A']).unwrap();
        let Viewable::Binary { hex, .. } = inspect(b.to_str().unwrap()).unwrap() else { panic!("not binary") };
        assert!(hex.starts_with("00000000  00 01 02 ff 41"));

        let broken = tmp("broken.docx");
        fs::write(&broken, "not a zip").unwrap();
        assert!(matches!(inspect(broken.to_str().unwrap()).unwrap(), Viewable::Binary { description: Some(_), .. }));
    }

    #[test]
    fn lists_tar_gz_with_long_names() {
        let long = format!("{}/file.txt", "deep".repeat(40));
        let p = tmp("t.tar.gz");
        {
            let gz = flate2::write::GzEncoder::new(File::create(&p).unwrap(), flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            for (name, body) in [("a.txt", "hello".as_bytes()), (long.as_str(), b"x".as_slice())] {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o644);
                h.set_cksum();
                b.append_data(&mut h, name, body).unwrap();
            }
            b.into_inner().unwrap().finish().unwrap();
        }
        let Viewable::Archive { entries, total, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not an archive") };
        assert_eq!(total, 2);
        assert_eq!(entries[0].name, "a.txt");
        assert_eq!(entries[0].size, 5);
        assert_eq!(entries[1].name, long);
    }

    #[test]
    fn lists_tar_xz_without_outside_tools() {
        let mut raw = Vec::new();
        {
            let mut b = tar::Builder::new(&mut raw);
            let mut h = tar::Header::new_ustar();
            h.set_size(3);
            h.set_mode(0o644);
            h.set_cksum();
            b.append_data(&mut h, "dir/one.txt", b"abc".as_slice()).unwrap();
            b.finish().unwrap();
        }
        let mut xz = Vec::new();
        std::io::copy(&mut liblzma::read::XzEncoder::new(raw.as_slice(), 6), &mut xz).unwrap();
        let p = tmp("t.tar.xz");
        fs::write(&p, xz).unwrap();
        let Viewable::Archive { entries, total, .. } = inspect(p.to_str().unwrap()).unwrap() else { panic!("not an archive") };
        assert_eq!(total, 1);
        assert_eq!(entries[0].name, "dir/one.txt");
        assert_eq!(entries[0].size, 3);
    }

    #[test]
    fn describes_binaries_without_outside_tools() {
        let b = tmp("prog");
        fs::write(&b, b"\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\x00").unwrap();
        assert_eq!(describe(&b).as_deref(), Some("Linux program (ELF 64-bit executable or shared library)"));
    }

    #[test]
    fn code_gets_a_language() {
        let p = tmp("main.rs");
        fs::write(&p, "fn main() {}\n").unwrap();
        assert!(matches!(inspect(p.to_str().unwrap()).unwrap(), Viewable::Text { lang: Some(l), lines: 1, .. } if l == "rust"));
        let ts = tmp("app.ts");
        fs::write(&ts, "export const x = 1;\n").unwrap();
        assert!(matches!(inspect(ts.to_str().unwrap()).unwrap(), Viewable::Text { lang: Some(l), .. } if l == "typescript"));
    }
}

#[cfg(test)]
mod real_files {
    /// Summarises how real files are read: `DECK_VIEW_FILES=a:b cargo test real_files -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn summarise() {
        let list = std::env::var("DECK_VIEW_FILES").unwrap_or_default();
        for path in list.split('\n').filter(|p| !p.is_empty()) {
            let t = std::time::Instant::now();
            let summary = match super::inspect(path) {
                Ok(super::Viewable::Document { blocks, format }) => {
                    let (mut h, mut p, mut l, mut tb, mut im) = (0, 0, 0, 0, 0);
                    for b in &blocks {
                        match b {
                            super::Block::Heading { .. } => h += 1,
                            super::Block::Paragraph { .. } => p += 1,
                            super::Block::ListItem { .. } => l += 1,
                            super::Block::Table { .. } => tb += 1,
                            super::Block::Image { .. } => im += 1,
                        }
                    }
                    format!("{format}: {h} headings, {p} paragraphs, {l} list items, {tb} tables, {im} images")
                }
                Ok(super::Viewable::Sheets { sheets, format }) => format!("{format}: {} sheets, first {}x{} (total rows {})", sheets.len(), sheets[0].rows.len(), sheets[0].total_cols, sheets[0].total_rows),
                Ok(super::Viewable::Slides { slides, format }) => format!("{format}: {} slides, {} with titles, {} lines", slides.len(), slides.iter().filter(|s| s.title.is_some()).count(), slides.iter().map(|s| s.lines.len()).sum::<usize>()),
                Ok(super::Viewable::Archive { total, format, entries }) => format!("{format}: {total} entries, listed {}", entries.len()),
                Ok(v) => format!("{:?}", serde_json::to_value(&v).unwrap().get("kind").unwrap()),
                Err(e) => format!("ERROR {e}"),
            };
            let ext = path.rsplit('.').next().unwrap_or("");
            println!("[{ext}] {summary}  ({} ms)", t.elapsed().as_millis());
        }
    }
}
