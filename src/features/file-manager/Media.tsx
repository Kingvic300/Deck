// Media previews: lazy thumbnails for the grid, an inline player for the properties panel, and
// a full-window quick look (Space) that steps through the folder with the arrow keys.
// Video and PDF thumbnails are drawn by Deck itself (viewer/thumbs.ts).
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Maximize2, Play, X } from "lucide-react";
import { api, assetUrl, MEDIA } from "../../services/api";
import { bytes } from "../../utils/format";
import type { FileEntry } from "../../types/system";
import { Viewer } from "../viewer/Viewer";
import { openInViewer } from "../viewer/store";
import { drawThumbnail } from "../viewer/thumbs";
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
          // No cached thumbnail for a video or PDF: Deck draws one itself.
          .then((p) => p ?? (kind === "video" ? drawThumbnail(entry.path, "video") : kind !== "image" ? drawThumbnail(entry.path, "pdf") : null))
          .then((p) => setSrc(p ? assetUrl(p) : null))
          .catch(() => setSrc(null));
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [entry.path, wanted, kind]);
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

/** Full-window preview with Deck's viewer. Arrow keys move through the files in the folder
 *  (except inside a player or zoomed image), Esc closes, and so does Space unless a video or
 *  audio file is open (there Space plays and pauses). */
export function QuickLook({ entries, start, onClose }: { entries: FileEntry[]; start: number; onClose: () => void }) {
  const files = entries.filter((e) => e.kind === "file");
  const [i, setI] = useState(Math.max(0, files.findIndex((f) => f.path === entries[start]?.path)));
  const f = files[i];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const inPlayer = (e.target as HTMLElement).closest?.("[data-player], input, textarea");
      // With a video or audio file open, Space plays and pauses instead of closing.
      const hasPlayer = !!document.querySelector("[data-player]");
      if (e.key === "Escape" || (e.key === " " && !inPlayer && !hasPlayer)) {
        e.preventDefault();
        onClose();
      } else if (inPlayer) return;
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") setI((x) => Math.min(files.length - 1, x + 1));
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") setI((x) => Math.max(0, x - 1));
      else return;
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [files.length, onClose]);

  if (!f) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/70 p-6 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col overflow-hidden rounded-xl border border-line-strong bg-bg shadow-2xl">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          <button type="button" aria-label="Previous file (←)" title="Previous file (←)" disabled={i === 0} onClick={() => setI(i - 1)} className="grid size-8 place-items-center rounded-md text-fg-2 hover:bg-hover disabled:opacity-30">
            <ChevronLeft className="size-4" />
          </button>
          <button type="button" aria-label="Next file (→)" title="Next file (→)" disabled={i >= files.length - 1} onClick={() => setI(i + 1)} className="grid size-8 place-items-center rounded-md text-fg-2 hover:bg-hover disabled:opacity-30">
            <ChevronRight className="size-4" />
          </button>
          <span className="ml-1 truncate font-medium">{f.name}</span>
          <span className="num shrink-0 text-meta text-fg-3">
            {bytes(f.size)} · {i + 1} of {files.length}
          </span>
          <button type="button" onClick={() => { openInViewer(f.path); onClose(); }} className="ml-auto flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-meta text-fg-2 hover:bg-hover hover:text-fg">
            <Maximize2 className="size-3.5" /> Open in Viewer
          </button>
          <button type="button" onClick={() => api.open(f.path)} className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-meta text-fg-2 hover:bg-hover hover:text-fg">
            <ExternalLink className="size-3.5" /> Default app
          </button>
          <button type="button" aria-label="Close (Esc)" onClick={onClose} className="grid size-8 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1">
          <Viewer key={f.path} path={f.path} name={f.name} autoPlay />
        </div>
      </div>
    </div>
  );
}
