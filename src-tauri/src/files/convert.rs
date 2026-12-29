//! The Convert command: pictures, audio, video, tables, text, documents and archives into other
//! formats. Results are new files beside the source; nothing is ever replaced. Video and AAC go
//! through ffmpeg when it is installed, the rest through the vendored engines.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rf_convert::audio::{self, AudioFormat, AudioOptions};
use rf_convert::doc::{self, DocFormat};
use rf_convert::{Metadata, Picture, PictureFormat, PictureOptions, PicturePdf, TableFormat, TableOptions, TextFormat};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::copy::finish;
use super::jobs::{checked_all, count, start, Job};
use super::other;
use super::undo::Step;
use crate::commands::summary;
use crate::environment::which;
use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize, Clone)]
pub struct Target {
    /// "picture:webp", "video:mp4"…
    id: String,
    label: String,
    /// The options that mean something for it: "quality", "size", "metadata", "bitrate".
    options: Vec<&'static str>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ConvertOptions {
    quality: Option<u8>,
    max_side: Option<u32>,
    keep_metadata: bool,
    bitrate: Option<u32>,
}

/// What Deck can decode itself, plus what ffmpeg adds for reading.
const PICTURES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tif", "tiff", "qoi"];
const PICTURES_FFMPEG: &[&str] = &["avif", "jxl", "heic", "heif", "psd", "tga"];
const AUDIO: &[&str] = &["mp3", "flac", "wav", "m4a", "aac", "ogg", "oga", "aiff", "aif"];
const AUDIO_FFMPEG: &[&str] = &["opus", "wma", "ac3", "amr", "mka"];
const VIDEO: &[&str] = &["mp4", "mkv", "webm", "avi", "mov", "wmv", "flv", "m4v", "mpg", "mpeg", "ts", "3gp"];

const VIDEO_TARGETS: &[(&str, &str)] = &[
    ("mp4", "MP4 video (H.264)"),
    ("webm", "WebM video (VP9)"),
    ("mkv", "MKV video (H.264)"),
    ("gif", "Animated GIF"),
    ("mp3", "Sound only (MP3)"),
    ("m4a", "Sound only (AAC)"),
    ("png", "Picture of the first frame (PNG)"),
];

fn ext(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn targets(paths: &[PathBuf]) -> Vec<Target> {
    let exts: Vec<String> = paths.iter().map(|p| ext(p)).collect();
    let all = |lists: &[&[&str]]| exts.iter().all(|e| lists.iter().any(|l| l.contains(&e.as_str())));
    let ffmpeg = which("ffmpeg").is_some();
    let of = || exts.iter().map(String::as_str);
    let t = |kind: &str, ext: &str, label: &str, options: &[&'static str]| Target { id: format!("{kind}:{ext}"), label: label.into(), options: options.to_vec() };
    let same = |e: &str| exts.iter().all(|x| x == e || (e == "jpg" && x == "jpeg"));
    let mut out = Vec::new();
    if all(&[PICTURES]) || (ffmpeg && all(&[PICTURES, PICTURES_FFMPEG])) {
        for f in PictureFormat::ALL {
            // The same format is still useful: smaller, or without its metadata.
            let mut o = vec!["size", "metadata"];
            if f.lossy() {
                o.insert(0, "quality");
            }
            out.push(t("picture", f.ext(), &if same(f.ext()) { format!("{} again", f.label()) } else { f.label().to_string() }, &o));
        }
        out.push(t("picture", "pdf", if paths.len() > 1 { "One PDF, a page for each picture" } else { "PDF" }, &["quality"]));
    } else if all(&[AUDIO]) || (ffmpeg && all(&[AUDIO, AUDIO_FFMPEG])) {
        for f in AudioFormat::ALL {
            // The engine has no AAC encoder of its own.
            if same(f.ext()) || (f == AudioFormat::M4a && !ffmpeg) {
                continue;
            }
            out.push(t("audio", f.ext(), f.label(), if f.lossy() { &["bitrate"] } else { &[] }));
        }
        if ffmpeg && !same("opus") {
            out.push(t("audio", "opus", "Opus", &["bitrate"]));
        }
    } else if ffmpeg && all(&[VIDEO]) {
        out.extend(VIDEO_TARGETS.iter().map(|(e, l)| t("video", e, l, if matches!(*e, "mp4" | "webm" | "mkv" | "gif") { &["quality", "size"] } else { &[] })));
    } else {
        for f in rf_convert::table_targets(of()) {
            out.push(t("table", f.ext(), f.label(), &[]));
        }
        for f in rf_convert::text_targets(of()) {
            out.push(t("text", f.ext(), f.label(), &[]));
        }
        for f in doc::document_targets(of()) {
            if !out.iter().any(|x| x.id.ends_with(&format!(":{}", f.ext()))) {
                out.push(t("document", f.ext(), f.label(), &[]));
            }
        }
        if which("pdftoppm").is_some() && all(&[&["pdf"]]) {
            out.push(t("pages", "png", "Pictures of the pages (PNG)", &[]));
            out.push(t("pages", "jpg", "Pictures of the pages (JPEG)", &[]));
        }
        if paths.iter().all(|p| rf_archive::is_supported(p)) {
            for (f, l) in [("zip", "ZIP archive"), ("7z", "7z archive"), ("tar.zst", "tar.zst archive"), ("tar.gz", "tar.gz archive")] {
                if !paths.iter().all(|p| p.to_string_lossy().to_lowercase().ends_with(&format!(".{f}"))) {
                    out.push(t("archive", f, l, &[]));
                }
            }
        }
    }
    out
}

#[tauri::command]
pub fn files_convert_targets(paths: Vec<String>) -> AppResult<Vec<Target>> {
    let list = checked_all(&paths)?;
    if list.iter().any(|p| !p.is_file()) {
        return Ok(vec![]);
    }
    Ok(targets(&list))
}

/// Runs ffmpeg on `src`. The output is a temporary name that only becomes real when it worked.
/// `None`: cancelled.
fn ffmpeg(src: &Path, target_ext: &str, args: &[String], job: &Job, base: f64, span: f64) -> AppResult<Option<PathBuf>> {
    let dir = src.parent().unwrap_or(Path::new("/"));
    let program = which("ffmpeg").ok_or_else(|| AppError::Unsupported("`ffmpeg` is not installed. Install it with: sudo apt install ffmpeg".into()))?;
    let secs = which("ffprobe").and_then(|_| {
        let s = src.to_string_lossy();
        crate::exec::run_ok("ffprobe", &["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", &format!("file:{s}")], crate::exec::SHORT).ok()?.trim().parse::<f64>().ok()
    });
    let part = dir.join(format!(".deck-convert-{}-{}.{target_ext}", std::process::id(), src.file_stem().unwrap_or_default().to_string_lossy().chars().take(40).collect::<String>()));
    // "file:" keeps a name such as "concat:x" from being read as a protocol.
    let mut child = Command::new(program)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-n", "-progress", "pipe:1", "-protocol_whitelist", "file,pipe", "-i"])
        .arg(format!("file:{}", src.display()))
        .args(args)
        .arg(format!("file:{}", part.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut err = child.stderr.take().unwrap();
    let errors = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = (&mut err).take(64 * 1024).read_to_string(&mut s);
        s
    });
    let name = src.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let mut stopped = false;
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if job.stopped() {
            stopped = true;
            let _ = child.kill();
            break;
        }
        if let (Some(us), Some(total)) = (line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()), secs.filter(|s| *s > 0.0)) {
            percent(job, base + span * (us / 1e6 / total).clamp(0.0, 1.0), &name);
        }
    }
    let status = child.wait()?;
    let errors = errors.join().unwrap_or_default();
    if stopped || !status.success() {
        let _ = std::fs::remove_file(&part);
        if stopped {
            return Ok(None);
        }
        return Err(AppError::Other(format!("ffmpeg: {}", errors.trim().lines().last().unwrap_or("the conversion failed"))));
    }
    let want = rf_convert::target_name(src, target_ext);
    let mut to = dir.join(&want);
    while let Err(e) = super::copy::rename_no_replace(&part, &to) {
        if e.kind() != std::io::ErrorKind::AlreadyExists {
            let _ = std::fs::remove_file(&part);
            return Err(e.into());
        }
        to = super::copy::free_name(dir, &want, false, &Default::default());
    }
    Ok(Some(to))
}

/// Jobs without a size in bytes report in thousandths.
fn percent(job: &Job, f: f64, name: &str) {
    job.progress((f * 1000.0) as u64, 1000, name);
}

/// Pixels, upright. Formats Deck cannot decode come as a PNG from ffmpeg.
fn load(p: &Path) -> AppResult<image::RgbaImage> {
    let open = |p: &Path| -> image::ImageResult<image::RgbaImage> {
        use image::ImageDecoder;
        let mut r = image::ImageReader::open(p)?.with_guessed_format()?;
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(2 << 30);
        r.limits(limits);
        let mut d = r.into_decoder()?;
        let turn = d.orientation()?;
        let mut img = image::DynamicImage::from_decoder(d)?;
        img.apply_orientation(turn);
        Ok(img.into_rgba8())
    };
    if !PICTURES_FFMPEG.contains(&ext(p).as_str()) {
        return open(p).map_err(|e| AppError::Other(e.to_string()));
    }
    let s = format!("file:{}", p.display());
    let tmp = std::env::temp_dir().join(format!("deck-picture-{}-{:?}.png", std::process::id(), std::thread::current().id()));
    let _ = std::fs::remove_file(&tmp);
    let r = crate::exec::run_ok("ffmpeg", &["-v", "error", "-nostdin", "-n", "-i", &s, "-frames:v", "1", &tmp.to_string_lossy()], crate::exec::LONG);
    let img = r.and_then(|_| open(&tmp).map_err(|e| AppError::Other(e.to_string())));
    let _ = std::fs::remove_file(&tmp);
    img
}

fn picture(src: &Path, f: PictureFormat, o: &ConvertOptions) -> AppResult<PathBuf> {
    let img = load(src)?;
    let opts = PictureOptions {
        quality: o.quality.unwrap_or(90).clamp(1, 100),
        max_side: o.max_side.filter(|s| *s > 0),
        metadata: if o.keep_metadata { Metadata::Keep } else { Metadata::Remove },
        first_frame_only: true,
        ..Default::default()
    };
    let exif = if o.keep_metadata { rf_convert::read_exif(src).and_then(|raw| rf_convert::prepare_exif(&raw, opts.metadata)) } else { None };
    let bytes = rf_convert::encode_picture_with(Picture { width: img.width(), height: img.height(), rgba: img.as_raw() }, f, &opts, exif.as_deref()).map_err(other)?;
    Ok(rf_convert::write_new(src.parent().unwrap_or(Path::new("/")), &rf_convert::target_name(src, f.ext()), &bytes)?)
}

/// `None`: cancelled.
fn sound(src: &Path, f: AudioFormat, o: &ConvertOptions, job: &Job, base: f64, span: f64) -> AppResult<Option<PathBuf>> {
    let kbps = o.bitrate.unwrap_or(192).clamp(32, 510);
    let args = |codec: &str| [["-vn", "-c:a", codec, "-b:a"].map(String::from).to_vec(), vec![format!("{kbps}k")]].concat();
    if f == AudioFormat::M4a {
        return ffmpeg(src, "m4a", &args("aac"), job, base, span);
    }
    let reader = match audio::AudioReader::open(src) {
        Ok(r) => r,
        // Opus in an Ogg file and the like: ffmpeg reads them.
        Err(_) if which("ffmpeg").is_some() => {
            let a = match f {
                AudioFormat::Mp3 => args("libmp3lame"),
                AudioFormat::Flac => ["-vn", "-c:a", "flac"].map(String::from).to_vec(),
                _ => ["-vn", "-c:a", "pcm_s16le"].map(String::from).to_vec(),
            };
            return ffmpeg(src, f.ext(), &a, job, base, span);
        }
        Err(e) => return Err(other(e)),
    };
    let opts = AudioOptions { bitrate_kbps: kbps.min(320), ..Default::default() };
    // The channel count is known once the first packet is decoded; the header usually has it.
    let (mut rate, channels) = audio::plain_output(reader.sample_rate, reader.channels.max(1), f, &opts);
    if f == AudioFormat::Mp3 {
        rate = *rf_convert::mp3::RATES.iter().min_by_key(|r| r.abs_diff(rate)).unwrap_or(&44100);
    }
    let bits = audio::output_bits(&opts, reader.bits_per_sample);
    let dir = src.parent().unwrap_or(Path::new("/"));
    let (file, to) = audio::create_new_in(dir, &rf_convert::target_name(src, f.ext()))?;
    let w = std::io::BufWriter::new(file);
    let name = src.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let done = (|| {
        let sink: Box<dyn audio::PcmSink> = match f {
            AudioFormat::Mp3 => Box::new(audio::Mp3Sink::new(w, rate, channels, opts.bitrate_kbps)?),
            AudioFormat::Flac => Box::new(audio::FlacSink::new(w, rate, channels, bits)?),
            _ => Box::new(audio::WavSink::new(w, rate, channels, bits)?),
        };
        audio::transcode(reader, rate, channels, sink, &mut |x| percent(job, base + span * x as f64, &name), &|| job.stopped())
    })();
    match done {
        Ok(true) => {
            if let Err(e) = audio::copy_tags(src, &to, f) {
                log::debug!("tags not copied: {e}");
            }
            Ok(Some(to))
        }
        stopped => {
            let _ = std::fs::remove_file(&to);
            stopped.map(|_| None).map_err(other)
        }
    }
}

fn video(src: &Path, to: &str, o: &ConvertOptions, job: &Job, base: f64, span: f64) -> AppResult<Option<PathBuf>> {
    // Quality 1..100 to the encoders' own scale, where less is better.
    let q = o.quality.unwrap_or(75).clamp(1, 100) as f64;
    let x264 = (40.0 - q * 0.23).round().to_string();
    let vp9 = (50.0 - q * 0.25).round().to_string();
    // Never larger than the source, and even sizes: the encoders need them.
    let side = o.max_side.filter(|s| *s >= 16);
    let fit = |side: u32| format!("scale='min({side},iw)':'min({side},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2");
    let even = side.map(fit).unwrap_or("scale=trunc(iw/2)*2:trunc(ih/2)*2".into());
    let gif = format!("fps=12,{},split[a][b];[a]palettegen[p];[b][p]paletteuse", fit(side.unwrap_or(480)));
    let args: Vec<&str> = match to {
        "mp4" => vec!["-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-crf", &x264, "-pix_fmt", "yuv420p", "-vf", &even, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"],
        "mkv" => vec!["-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264", "-crf", &x264, "-pix_fmt", "yuv420p", "-vf", &even, "-c:a", "aac", "-b:a", "160k"],
        "webm" => vec!["-map", "0:v:0", "-map", "0:a?", "-c:v", "libvpx-vp9", "-crf", &vp9, "-b:v", "0", "-row-mt", "1", "-vf", &even, "-c:a", "libopus", "-b:a", "128k"],
        "gif" => vec!["-an", "-vf", &gif],
        "mp3" => vec!["-vn", "-c:a", "libmp3lame", "-b:a", "192k"],
        "m4a" => vec!["-vn", "-c:a", "aac", "-b:a", "192k"],
        "png" => vec!["-an", "-frames:v", "1"],
        _ => return Err(AppError::InvalidInput("unknown format".into())),
    };
    ffmpeg(src, to, &args.into_iter().map(String::from).collect::<Vec<_>>(), job, base, span)
}

/// One file. An empty list: cancelled.
fn one(src: &Path, kind: &str, to: &str, o: &ConvertOptions, job: &Job, base: f64, span: f64) -> AppResult<Vec<PathBuf>> {
    let bad = || AppError::InvalidInput("unknown format".into());
    Ok(match kind {
        "picture" => vec![picture(src, PictureFormat::of_ext(to).ok_or_else(bad)?, o)?],
        "audio" if to == "opus" => {
            let rate = format!("{}k", o.bitrate.unwrap_or(128).clamp(16, 510));
            ffmpeg(src, "opus", &["-vn", "-c:a", "libopus", "-b:a", &rate].map(String::from), job, base, span)?.into_iter().collect()
        }
        "audio" => sound(src, AudioFormat::of_ext(to).ok_or_else(bad)?, o, job, base, span)?.into_iter().collect(),
        "video" => video(src, to, o, job, base, span)?.into_iter().collect(),
        "table" => rf_convert::convert_table_file(src, TableFormat::of_ext(to).ok_or_else(bad)?, &TableOptions::default()).map_err(other)?,
        "text" => vec![rf_convert::convert_text_file(src, TextFormat::of_ext(to).ok_or_else(bad)?).map_err(other)?],
        "document" => {
            let f = [DocFormat::Txt, DocFormat::Md, DocFormat::Html, DocFormat::Docx, DocFormat::Epub, DocFormat::Odt, DocFormat::Pdf].into_iter().find(|f| f.ext() == to).ok_or_else(bad)?;
            let done = doc::convert_document_file(src, f).map_err(other)?;
            done.notes.into_iter().for_each(|n| job.note(n));
            done.files
        }
        "pages" => pages(src, to)?,
        "archive" => {
            let f = match to {
                "zip" => rf_archive::Format::Zip,
                "7z" => rf_archive::Format::SevenZ,
                "tar.zst" => rf_archive::Format::TarZst,
                "tar.gz" => rf_archive::Format::TarGz,
                _ => return Err(bad()),
            };
            match rf_archive::convert(src, f, 6, &mut |p| percent(job, base + span * p.done_bytes as f64 / p.total_bytes.max(1) as f64, &p.current), &|| job.stopped()) {
                Ok(p) => vec![p],
                Err(e) if e.downcast_ref::<rf_archive::Cancelled>().is_some() => vec![],
                Err(e) => return Err(other(e)),
            }
        }
        _ => return Err(bad()),
    })
}

/// A new folder beside the PDF with a picture of every page.
fn pages(src: &Path, to: &str) -> AppResult<Vec<PathBuf>> {
    let dir = src.parent().unwrap_or(Path::new("/"));
    let stem = src.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let mut out = dir.join(&stem);
    if super::copy::exists(&out) {
        out = super::copy::free_name(dir, &stem, true, &Default::default());
    }
    std::fs::create_dir(&out)?;
    let format = if to == "jpg" { "-jpeg" } else { "-png" };
    let r = crate::exec::run_ok("pdftoppm", &["-r", "150", format, &src.to_string_lossy(), &out.join("page").to_string_lossy()], crate::exec::VERY_LONG);
    if let Err(e) = r {
        let _ = std::fs::remove_dir_all(&out);
        return Err(e);
    }
    Ok(vec![out])
}

fn convert(list: &[PathBuf], target: &str, o: &ConvertOptions, job: &Job, steps: &mut Vec<Step>) -> AppResult<()> {
    let (kind, to) = target.split_once(':').ok_or_else(|| AppError::InvalidInput("unknown format".into()))?;
    let (mut made, mut errors) = (Vec::new(), Vec::new());
    let n = list.len() as f64;
    if (kind, to) == ("picture", "pdf") {
        let mut pdf = PicturePdf::new();
        for (i, p) in list.iter().enumerate() {
            if job.stopped() {
                return Ok(());
            }
            percent(job, i as f64 / n, &p.file_name().unwrap_or_default().to_string_lossy());
            let img = load(p)?;
            pdf.add(img.as_raw(), img.width(), img.height(), false, o.quality.unwrap_or(90).clamp(1, 100)).map_err(other)?;
        }
        let first = &list[0];
        let title = first.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        made.push(rf_convert::write_new(first.parent().unwrap_or(Path::new("/")), &rf_convert::target_name(first, "pdf"), &pdf.finish(&title))?);
    } else {
        for (i, p) in list.iter().enumerate() {
            if job.stopped() {
                break;
            }
            percent(job, i as f64 / n, &p.file_name().unwrap_or_default().to_string_lossy());
            match one(p, kind, to, o, job, i as f64 / n, 1.0 / n) {
                Ok(files) => made.extend(files),
                Err(e) => errors.push(format!("{}: {e}", p.file_name().unwrap_or_default().to_string_lossy())),
            }
        }
    }
    steps.extend(made.iter().map(|p| Step::Appeared { path: p.clone() }));
    job.result(made);
    finish(errors)
}

#[tauri::command]
pub fn files_convert(app: AppHandle, paths: Vec<String>, target: String, options: ConvertOptions) -> AppResult<u64> {
    let list = checked_all(&paths)?;
    if !targets(&list).iter().any(|t| t.id == target) {
        return Err(AppError::InvalidInput("these files cannot be turned into that".into()));
    }
    let to = target.split_once(':').map(|x| x.1.to_uppercase()).unwrap_or_default();
    Ok(start(&app, "convert", format!("Convert {} to {to}", count(&paths)), format!("{} -> {to}", summary(&paths)), move |job, steps| convert(&list, &target, &options, job, steps)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_beside_the_source_and_never_replaces() {
        let d = std::env::temp_dir().join(format!("deck-conv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let png = d.join("p.png");
        image::RgbaImage::from_fn(64, 40, |x, y| image::Rgba([x as u8 * 3, y as u8 * 5, 90, 255])).save(&png).unwrap();
        std::fs::write(d.join("p.webp"), "mine").unwrap();
        std::fs::write(d.join("t.csv"), "a,b\n1,2\n").unwrap();
        std::fs::write(d.join("n.md"), "# Title\n\ntext\n").unwrap();
        let run = |f: &str, t: &str| {
            let (job, mut steps) = (Job::silent(), vec![]);
            let r = convert(&[d.join(f)], t, &ConvertOptions { max_side: Some(32), ..Default::default() }, &job, &mut steps);
            r.unwrap_or_else(|e| panic!("{f} -> {t}: {e}"));
            assert_eq!(steps.len(), 1, "{f} -> {t}");
            let Step::Appeared { path } = steps.remove(0) else { panic!() };
            assert!(std::fs::metadata(&path).unwrap().len() > 0);
            path
        };
        let webp = run("p.png", "picture:webp");
        assert_ne!(webp, d.join("p.webp"));
        assert_eq!(std::fs::read_to_string(d.join("p.webp")).unwrap(), "mine");
        assert_eq!(image::image_dimensions(run("p.png", "picture:jpg")).unwrap(), (32, 20));
        for t in ["picture:jxl", "picture:pdf"] {
            run("p.png", t);
        }
        for t in ["table:xlsx", "table:json"] {
            run("t.csv", t);
        }
        run("n.md", "document:docx");
        run("n.md", "text:html");
        // One second of a tone, through the sound encoders.
        let mut w: Box<dyn audio::PcmSink> = Box::new(audio::WavSink::new(std::fs::File::create(d.join("s.wav")).unwrap(), 44100, 2, 16).unwrap());
        w.write(&(0..88200).map(|i| (i as f32 / 40.0).sin() * 0.3).collect::<Vec<_>>()).unwrap();
        w.finish().unwrap();
        run("s.wav", "audio:mp3");
        run("s.wav", "audio:flac");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
