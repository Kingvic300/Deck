// Media previews: lazy thumbnails for the grid, an inline player for the properties panel, and
// a full-window quick look (Space) that steps through the folder with the arrow keys.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Play, X } from "lucide-react";
import { api, assetUrl, MEDIA } from "../../services/api";
import { bytes } from "../../utils/format";
import type { FileEntry, Preview } from "../../types/system";
import { cx } from "../../components/ui";

export const mediaKind = (name: string): "image" | "video" | "audio" | null => (MEDIA.image.test(name) ? "image" : MEDIA.video.test(name) ? "video" : MEDIA.audio.test(name) ? "audio" : null);

/** Grid tile picture: asks for a thumbnail only when the tile scrolls into view. */
export function Thumbnail({ entry, fallback }: { entry: FileEntry; fallback: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const kind = mediaKind(entry.name);
  const wanted = entry.kind === "file" && (kind === "image" || kind === "video" || /\.pdf$/i.test(entry.name));
  useEffect(() => {
    if (!wanted) return;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        io.disconnect();
        api
          .thumbnail(entry.path)
          .then((p) => setSrc(p ? assetUrl(p) : null))
          .catch(() => setSrc(null));
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [entry.path, wanted]);
  if (!wanted || src === null) return <>{fallback}</>;
  return (
    <div ref={ref} className="relative grid h-16 w-full place-items-center overflow-hidden rounded">
      {src ? <img src={src} alt="" loading="lazy" className="max-h-16 max-w-full rounded object-contain" onError={() => setSrc(null)} /> : <div className="skeleton h-16 w-full rounded" />}
      {kind === "video" && src && (
        <span className="absolute grid size-6 place-items-center rounded-full bg-black/60 text-white">
          <Play className="size-3 fill-current" />
        </span>
      )}
    </div>
  );
}

/** Image, video or audio player for one file; null for other files. */
export function MediaView({ path, name, className, autoPlay }: { path: string; name: string; className?: string; autoPlay?: boolean }) {
  const kind = mediaKind(name);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [path]);
  if (!kind) return null;
  if (failed) return <p className="text-meta text-fg-3">This {kind} cannot be played here. The system’s codecs may not support it; open it with your default app.</p>;
  const src = assetUrl(path);
  if (kind === "image") return <img src={src} alt={name} className={cx("object-contain", className)} onError={() => setFailed(true)} />;
  if (kind === "video") return <video key={src} src={src} controls autoPlay={autoPlay} preload="metadata" className={cx("bg-black", className)} onError={() => setFailed(true)} />;
  return <audio key={src} src={src} controls autoPlay={autoPlay} className={cx("w-full", className)} onError={() => setFailed(true)} />;
}

/** Full-window preview. Arrow keys move through the files in the folder, Esc or Space closes. */
export function QuickLook({ entries, start, onClose }: { entries: FileEntry[]; start: number; onClose: () => void }) {
  const files = entries.filter((e) => e.kind === "file");
  const [i, setI] = useState(Math.max(0, files.findIndex((f) => f.path === entries[start]?.path)));
  const [text, setText] = useState<Preview | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const f = files[i];
  const kind = f ? mediaKind(f.name) : null;

  useEffect(() => {
    setText(null);
    setThumb(null);
    if (!f || kind) return;
    api.preview(f.path).then(setText).catch(() => {});
    if (/\.pdf$/i.test(f.name)) api.thumbnail(f.path).then((t) => t && setThumb(assetUrl(t))).catch(() => {});
  }, [f?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " ") {
        // Space inside a playing video would pause it; let the video have it.
        if (e.key === " " && (e.target as HTMLElement).tagName === "VIDEO") return;
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") setI((x) => Math.min(files.length - 1, x + 1));
      else if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
      else return;
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [files.length, onClose]);

  if (!f) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/85" onMouseDown={onClose}>
      <div className="flex h-12 shrink-0 items-center gap-3 px-4 text-white" onMouseDown={(e) => e.stopPropagation()}>
        <span className="truncate font-medium">{f.name}</span>
        <span className="text-meta text-white/60">
          {bytes(f.size)} · {i + 1} of {files.length}
        </span>
        <button type="button" onClick={() => api.open(f.path)} className="ml-auto flex items-center gap-1.5 rounded px-2 py-1 text-meta text-white/80 hover:bg-white/10">
          <ExternalLink className="size-3.5" /> Open with default app
        </button>
        <button type="button" aria-label="Close" onClick={onClose} className="grid size-8 place-items-center rounded text-white/80 hover:bg-white/10">
          <X className="size-4" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-16 pb-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <button type="button" aria-label="Previous file" disabled={i === 0} onMouseDown={(e) => e.stopPropagation()} onClick={() => setI(i - 1)} className="absolute left-3 grid size-10 place-items-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-20">
          <ChevronLeft className="size-6" />
        </button>
        <div className="flex max-h-full max-w-full items-center justify-center" onMouseDown={(e) => e.stopPropagation()}>
          {kind ? (
            <MediaView path={f.path} name={f.name} autoPlay className={kind === "audio" ? "w-2xl max-w-full" : "view-max max-w-full rounded"} />
          ) : thumb ? (
            <img src={thumb} alt="" className="view-max rounded bg-white" />
          ) : text?.kind === "text" ? (
            <pre className="selectable view-max w-4xl max-w-full overflow-auto rounded bg-surface p-4 font-mono text-meta whitespace-pre-wrap text-fg">{text.text}</pre>
          ) : text?.kind === "image" ? (
            <img src={text.dataUrl} alt="" className="view-max" />
          ) : (
            <p className="text-white/70">{text ? `No preview for this kind of file (${f.name.split(".").pop()}).` : "Loading…"}</p>
          )}
        </div>
        <button type="button" aria-label="Next file" disabled={i >= files.length - 1} onMouseDown={(e) => e.stopPropagation()} onClick={() => setI(i + 1)} className="absolute right-3 grid size-10 place-items-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-20">
          <ChevronRight className="size-6" />
        </button>
      </div>
    </div>
  );
}
