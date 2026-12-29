//! Small things the file manager needs: the system clipboard, comparing, links, picture facts.

use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

use super::copy::exists;
use super::jobs::checked_all;
use super::undo::{self, Step};
use crate::commands::{blocking, record};
use crate::error::{AppError, AppResult};
use crate::filesystem::{checked, checked_name};

fn board() -> AppResult<arboard::Clipboard> {
    arboard::Clipboard::new().map_err(|e| AppError::Other(e.to_string()))
}

/// Puts files on the system clipboard, so other programs can paste them too.
#[tauri::command]
pub async fn files_clip_set(paths: Vec<String>) -> AppResult<()> {
    let list = checked_all(&paths)?;
    // X11 clipboards live as long as their owner: a thread keeps it until something else is copied.
    std::thread::spawn(move || {
        use arboard::SetExtLinux;
        if let Ok(mut b) = board() {
            let _ = b.set().wait().file_list(&list);
        }
    });
    Ok(())
}

#[derive(Serialize, Default)]
pub struct Clip {
    files: Vec<String>,
    /// "text" or "image" when there is something a new file can be made of.
    other: Option<&'static str>,
}

#[tauri::command]
pub async fn files_clip_get() -> AppResult<Clip> {
    blocking(|| {
        let mut b = board()?;
        if let Ok(files) = b.get().file_list() {
            let files: Vec<String> = files.into_iter().filter(|p| exists(p)).map(|p| p.to_string_lossy().into_owned()).collect();
            if !files.is_empty() {
                return Ok(Clip { files, other: None });
            }
        }
        let other = if b.get_text().is_ok_and(|t| !t.is_empty()) { Some("text") } else { b.get_image().is_ok().then_some("image") };
        Ok(Clip { files: vec![], other })
    })
    .await
}

/// Makes a file of the text or picture on the clipboard.
#[tauri::command]
pub async fn files_clip_paste(app: AppHandle, dest: String) -> AppResult<String> {
    let r = blocking(move || {
        let dir = checked(&dest)?;
        let mut b = board()?;
        let (name, data) = match b.get_text() {
            Ok(t) if !t.is_empty() => ("Pasted text.txt", t.into_bytes()),
            _ => {
                let img = b.get_image().map_err(|_| AppError::InvalidInput("there is no text or picture on the clipboard".into()))?;
                let pixels = image::RgbaImage::from_raw(img.width as u32, img.height as u32, img.bytes.into_owned()).ok_or_else(|| AppError::Other("the picture on the clipboard is damaged".into()))?;
                let mut out = std::io::Cursor::new(Vec::new());
                pixels.write_to(&mut out, image::ImageFormat::Png).map_err(|e| AppError::Other(e.to_string()))?;
                ("Pasted image.png", out.into_inner())
            }
        };
        Ok(rf_convert::write_new(&dir, name, &data)?)
    })
    .await;
    if let Ok(p) = &r {
        undo::push(&app, "Paste", vec![Step::Appeared { path: p.clone() }]);
    }
    let r = r.map(|p| p.to_string_lossy().into_owned());
    record(&app, "paste as file", r.as_deref().unwrap_or("?"), &r);
    r
}

/// Symbolic links to `paths` in `dest`.
#[tauri::command]
pub async fn files_link(app: AppHandle, paths: Vec<String>, dest: String) -> AppResult<()> {
    let (list, to) = (checked_all(&paths)?, checked(&dest)?);
    let mut steps = Vec::new();
    let r = (|| {
        for p in &list {
            let name = p.file_name().ok_or_else(|| AppError::InvalidInput("cannot link /".into()))?.to_string_lossy().into_owned();
            let mut link = to.join(&name);
            if exists(&link) {
                link = super::copy::free_name(&to, &name, p.is_dir(), &Default::default());
            }
            std::os::unix::fs::symlink(p, &link)?;
            steps.push(Step::Appeared { path: link });
        }
        Ok(())
    })();
    undo::push(&app, "Create link", steps);
    record(&app, "create link", &dest, &r);
    r
}

/// Moves the selected items into a new folder in the same place.
#[tauri::command]
pub async fn files_group(app: AppHandle, paths: Vec<String>, name: String) -> AppResult<String> {
    let a = app.clone();
    let r = blocking(move || {
        let list = checked_all(&paths)?;
        let parent = list[0].parent().ok_or_else(|| AppError::InvalidInput("nothing is selected".into()))?;
        let dir = parent.join(checked_name(&name)?);
        fs::create_dir(&dir)?;
        let mut steps = vec![Step::Appeared { path: dir.clone() }];
        let r = super::copy::into_folder(&list, &dir, true).and_then(|p| super::copy::transfer(p, true, &mut |_| None, &super::jobs::Job::silent(), &mut steps));
        undo::push(&a, "New folder with selection", steps);
        r.map(|_| dir.to_string_lossy().into_owned())
    })
    .await;
    record(&app, "new folder with selection", r.as_deref().unwrap_or("?"), &r);
    r
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PictureInfo {
    width: u32,
    height: u32,
    bits: u16,
}

#[tauri::command]
pub async fn files_picture_info(path: String) -> AppResult<Option<PictureInfo>> {
    blocking(move || {
        use image::ImageDecoder;
        let p = checked(&path)?;
        let info = image::ImageReader::open(&p)?.with_guessed_format()?.into_decoder().ok().map(|d| {
            let (width, height) = d.dimensions();
            PictureInfo { width, height, bits: d.original_color_type().bits_per_pixel() }
        });
        Ok(info)
    })
    .await
}

/// "left", "right" (only there), "newerLeft", "newerRight", "different".
pub type Differences = BTreeMap<String, &'static str>;

fn same_bytes(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (mut a, mut b) = (std::io::BufReader::new(fs::File::open(a)?), std::io::BufReader::new(fs::File::open(b)?));
    let (mut x, mut y) = (vec![0; 1 << 16], vec![0; 1 << 16]);
    loop {
        let n = a.by_ref().take(1 << 16).read(&mut x)?;
        if n == 0 {
            return Ok(b.read(&mut y)? == 0);
        }
        match b.read_exact(&mut y[..n]) {
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(false),
            r => r?,
        }
        if x[..n] != y[..n] {
            return Ok(false);
        }
    }
}

/// Names whose items differ between two folders. `deep`: a folder counts as different when
/// something inside it is; otherwise folders on both sides are taken as the same.
fn compare(a: &Path, b: &Path, contents: bool, deep: bool, left: &mut u32) -> AppResult<Differences> {
    let read = |d: &Path| -> AppResult<BTreeMap<String, fs::Metadata>> { Ok(fs::read_dir(d)?.flatten().filter_map(|e| Some((e.file_name().to_string_lossy().into_owned(), e.metadata().ok()?))).collect()) };
    let (l, mut r) = (read(a)?, read(b)?);
    let mut out = Differences::new();
    for (name, m) in l {
        *left = left.checked_sub(1).ok_or_else(|| AppError::Other("these folders hold too much to compare with their subfolders".into()))?;
        let Some(o) = r.remove(&name) else {
            out.insert(name, "left");
            continue;
        };
        let (pa, pb) = (a.join(&name), b.join(&name));
        let state = if m.is_dir() && o.is_dir() {
            (deep && !compare(&pa, &pb, contents, true, left).map_or(true, |d| d.is_empty())).then_some("different")
        } else if m.is_dir() != o.is_dir() || m.is_symlink() != o.is_symlink() {
            Some("different")
        } else if m.is_symlink() {
            (fs::read_link(&pa).ok() != fs::read_link(&pb).ok()).then_some("different")
        } else {
            let (ta, tb) = (m.modified()?, o.modified()?);
            // FAT keeps times in steps of two seconds.
            let apart = ta.duration_since(tb).or_else(|e| Ok::<_, ()>(e.duration())).unwrap_or_default().as_secs() > 2;
            if m.len() == o.len() && (!apart || contents) {
                (contents && m.is_file() && o.is_file() && !same_bytes(&pa, &pb).unwrap_or(false)).then_some("different")
            } else if apart {
                Some(if ta > tb { "newerLeft" } else { "newerRight" })
            } else {
                Some("different")
            }
        };
        if let Some(s) = state {
            out.insert(name, s);
        }
    }
    out.extend(r.into_keys().map(|n| (n, "right")));
    Ok(out)
}

#[tauri::command]
pub async fn files_compare(left: String, right: String, contents: bool, deep: bool) -> AppResult<Differences> {
    blocking(move || compare(&checked(&left)?, &checked(&right)?, contents, deep, &mut 200_000)).await
}

/// Two text files, line by line, as a unified diff.
#[tauri::command]
pub async fn files_diff(a: String, b: String) -> AppResult<String> {
    blocking(move || {
        let (a, b): (PathBuf, PathBuf) = (checked(&a)?, checked(&b)?);
        for p in [&a, &b] {
            if !p.is_file() || fs::metadata(p)?.len() > 10 << 20 {
                return Err(AppError::InvalidInput("only files up to 10 MiB can be compared".into()));
            }
        }
        let o = crate::exec::run("diff", &["-u", "--", &a.to_string_lossy(), &b.to_string_lossy()], crate::exec::SHORT)?;
        match o.status {
            Some(0 | 1) => Ok(o.stdout),
            // Status 2 is also "binary files differ".
            _ if o.stdout.starts_with("Binary") => Ok(o.stdout),
            _ => Err(AppError::Other(o.stderr.trim().to_string())),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_two_folders() {
        let d = std::env::temp_dir().join(format!("deck-cmp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        for s in ["a/in", "b/in"] {
            fs::create_dir_all(d.join(s)).unwrap();
        }
        for (f, t) in [("a/same", "x"), ("b/same", "x"), ("a/only", "x"), ("b/there", "x"), ("a/bytes", "aa"), ("b/bytes", "ab"), ("a/in/f", "1"), ("b/in/f", "22")] {
            fs::write(d.join(f), t).unwrap();
        }
        let run = |contents, deep| compare(&d.join("a"), &d.join("b"), contents, deep, &mut 100).unwrap();
        assert_eq!(run(false, false).into_iter().collect::<Vec<_>>(), [("only".to_string(), "left"), ("there".into(), "right")]);
        let all = run(true, true);
        assert_eq!((all.get("bytes"), all.get("in"), all.get("same")), (Some(&"different"), Some(&"different"), None));
        assert!(compare(&d.join("a"), &d.join("b"), false, true, &mut 1).is_err());
        fs::remove_dir_all(&d).unwrap();
    }
}
