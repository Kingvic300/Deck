// Media previews: lazy thumbnails for the grid, an inline player for the properties panel, and
// a full-window quick look (Space) that steps through the folder with the arrow keys.
// Video and PDF thumbnails are drawn by Deck itself (viewer/thumbs.ts); HTML files show the page,
// scaled down in a sandboxed frame with scripts off.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Maximize2, Play, X } from "lucide-react";
import { api, assetUrl, MEDIA } from "../../services/api";
import { bytes } from "../../utils/format";
import type { FileEntry } from "../../types/system";
import { Viewer } from "../viewer/Viewer";
import { openInViewer } from "./tabs";
import { drawThumbnail } from "../viewer/thumbs";
import { cx } from "../../components/ui";
import { isDirLike } from "./icons";

export const mediaKind = (name: string): "image" | "video" | "audio" | null => (MEDIA.image.test(name) ? "image" : MEDIA.video.test(name) ? "video" : MEDIA.audio.test(name) ? "audio" : null);

const HTML = /\.x?html?$/i;

/** Asset URL with the path's slashes left as slashes, so the page's relative links (CSS,
 *  images, fonts) resolve beside it. The asset protocol drops one leading "/" from the path. */
function pageUrl(path: string) {
  return assetUrl("").replace(/\/$/, "") + "/" + path.split("/").map(encodeURIComponent).join("/");
}

/** Width the page is laid out at before it is scaled down to the tile. */
const PAGE_W = 1024;

/** Grid tile for an HTML file: the page itself, loaded only when the tile scrolls into view. */
function PageThumb({ path, fallback }: { path: string; fallback: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        io.disconnect();
        setShown(true);
      }
    });
    io.observe(el);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);
  const scale = width / PAGE_W;
  return (
    <div ref={ref} className="relative h-16 w-full overflow-hidden rounded border border-line bg-white">
      {shown && width > 0 ? (
        <iframe
          src={pageUrl(path)}
          title=""
          tabIndex={-1}
          aria-hidden
          sandbox=""
          loading="lazy"
          className="pointer-events-none absolute top-0 left-0 origin-top-left border-0"
          style={{ width: PAGE_W, height: 64 / scale, transform: `scale(${scale})` }}
        />
      ) : (
        <div className="grid h-full place-items-center bg-surface">{fallback}</div>
      )}
    </div>
  );
}

/** Grid tile picture: asks for a thumbnail only when the tile scrolls into view. */
export function Thumbnail({ entry, fallback, big }: { entry: FileEntry; fallback: React.ReactNode; big?: boolean }) {
  if (entry.kind === "file" && HTML.test(entry.name) && !big) return <PageThumb path={entry.path} fallback={fallback} />;
  return <MediaThumb entry={entry} fallback={fallback} big={big} />;
}

/** `big` fills the box it is in (grid and photo views); otherwise a small tile. */
function MediaThumb({ entry, fallback, big }: { entry: FileEntry; fallback: React.ReactNode; big?: boolean }) {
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
    <div ref={ref} className={cx("relative grid w-full place-items-center overflow-hidden rounded", big ? "h-full" : "h-16")}>
      {src ? <img src={src} alt="" loading="lazy" className={cx("rounded", big ? "size-full object-cover" : "max-h-16 max-w-full object-contain")} onError={() => setSrc(null)} /> : <div className={cx("skeleton w-full rounded", big ? "h-full" : "h-16")} />}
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
            <Maximize2 className="size-3.5" /> Open in a tab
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

/* ---------- Folder tiles: an open folder that says what it holds ---------- */

type Peek = { name: string; dir: boolean; src: string | null; ext: string };
type Look = { back: string; flap: string; ink: string };
type FolderInfo = { peeks: Peek[]; count: number; tag: string | null; look: Look; git: boolean };

// Folder colours: back panel, front flap, text on the flap.
const LOOKS: Record<string, Look> = {
  plain: { back: "#b8862c", flap: "#e9b54a", ink: "#4a3410" },
  ts: { back: "#24508f", flap: "#3a78c9", ink: "#eaf2ff" },
  js: { back: "#a88a12", flap: "#e6c93a", ink: "#3d3205" },
  rust: { back: "#93401b", flap: "#cc6430", ink: "#fff1e8" },
  python: { back: "#2b5a84", flap: "#3f79ad", ink: "#ffe680" },
  go: { back: "#0d6f83", flap: "#1c9fb8", ink: "#eafcff" },
  java: { back: "#8e3f25", flap: "#c2643b", ink: "#fff0e8" },
  php: { back: "#4c5190", flap: "#6c73bd", ink: "#f0f1ff" },
  dart: { back: "#11618f", flap: "#2490c8", ink: "#eaf7ff" },
  csharp: { back: "#4f2a7c", flap: "#7443ad", ink: "#f4ecff" },
  ruby: { back: "#8c1c27", flap: "#c3323e", ink: "#ffecee" },
  photos: { back: "#6b3fa0", flap: "#9264cc", ink: "#f6efff" },
  video: { back: "#9c3253", flap: "#cf5378", ink: "#fff0f4" },
  music: { back: "#1b7a54", flap: "#2ba673", ink: "#eafff5" },
};

// Project markers, checked in order; the first found names the folder.
const MARKERS: [RegExp, string, string][] = [
  [/^tsconfig(\..+)?\.json$/i, "ts", "TypeScript"],
  [/^Cargo\.toml$/, "rust", "Rust"],
  [/^go\.mod$/, "go", "Go"],
  [/^(pyproject\.toml|requirements\.txt|setup\.py|Pipfile)$/, "python", "Python"],
  [/^pubspec\.yaml$/, "dart", "Flutter"],
  [/^(pom\.xml|build\.gradle(\.kts)?)$/, "java", "Java"],
  [/^composer\.json$/, "php", "PHP"],
  [/\.(sln|csproj)$/i, "csharp", "C#"],
  [/^Gemfile$/, "ruby", "Ruby"],
  [/^package\.json$/, "js", "JavaScript"],
];

// Colour of the type chip on each page.
const EXT_COLOR: Record<string, string> = {
  ts: "#3a78c9", tsx: "#3a78c9", js: "#c9a714", jsx: "#c9a714", mjs: "#c9a714", json: "#7d7a70", md: "#4b5563",
  rs: "#cc6430", py: "#3f79ad", go: "#1c9fb8", java: "#c2643b", kt: "#8a5cd6", php: "#6c73bd", dart: "#2490c8",
  cs: "#7443ad", rb: "#c3323e", c: "#5c6b80", h: "#5c6b80", cpp: "#5c6b80", sh: "#2f8a4f", html: "#d4572a",
  css: "#7a4fd1", scss: "#c34b86", sql: "#b07a19", pdf: "#d0383a", doc: "#2b5fb4", docx: "#2b5fb4", xls: "#1f7a46",
  xlsx: "#1f7a46", ppt: "#c8532a", pptx: "#c8532a", txt: "#7d7a70", zip: "#8a6d3b", deb: "#a83a4a", sol: "#5b5f6b",
  toml: "#7d7a70", yaml: "#a0522d", yml: "#a0522d", lock: "#7d7a70", env: "#5a7d2f", mp3: "#2ba673", wav: "#2ba673",
  mp4: "#cf5378", mov: "#cf5378", mkv: "#cf5378",
};
const extOf = (name: string) => (name.includes(".") && !name.startsWith(".") ? name.split(".").pop()!.toLowerCase() : "");

// What each folder holds, kept while Deck runs; keyed on the folder's modified time so a
// change shows up next time it is drawn.
const infoCache = new Map<string, FolderInfo>();
const cacheKey = (e: FileEntry) => `${e.path}:${e.modified ?? 0}`;
// A few folders at a time, so opening a big directory does not fire hundreds of listings.
let running = 0;
const waiting: (() => void)[] = [];
function slot<T>(job: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = () => {
      running++;
      job()
        .then(resolve, reject)
        .finally(() => {
          running--;
          waiting.shift()?.();
        });
    };
    if (running < 4) start();
    else waiting.push(start);
  });
}

async function inspect(entry: FileEntry): Promise<FolderInfo> {
  const hit = infoCache.get(cacheKey(entry));
  if (hit) return hit;
  // Hidden files too: .git and dotfiles say what a folder is, though they are not shown.
  const all = (await slot(() => api.list(entry.path, true))).entries;
  const names = all.map((e) => e.name);
  const visible = all.filter((e) => !e.hidden);
  const files = visible.filter((e) => e.kind === "file");

  let kind = "plain";
  let tag: string | null = null;
  for (const [re, k, label] of MARKERS) {
    if (names.some((n) => re.test(n))) {
      kind = k;
      tag = label;
      break;
    }
  }
  if (kind === "plain" && files.length >= 3) {
    // A folder that is mostly one kind of media wears that kind.
    const share = (k: "image" | "video" | "audio") => files.filter((f) => mediaKind(f.name) === k).length / files.length;
    if (share("image") >= 0.6) [kind, tag] = ["photos", "Photos"];
    else if (share("video") >= 0.6) [kind, tag] = ["video", "Videos"];
    else if (share("audio") >= 0.6) [kind, tag] = ["music", "Music"];
  }

  // Pictures first (they make the best preview), then other files, then subfolders.
  const rank = (e: FileEntry) => (e.kind === "file" && mediaKind(e.name) === "image" ? 0 : e.kind === "file" ? 1 : 2);
  const top = [...visible].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 3);
  const peeks = await Promise.all(
    top.map(async (e): Promise<Peek> => {
      const img = e.kind === "file" && mediaKind(e.name) === "image";
      const thumb = img ? await slot(() => api.thumbnail(e.path)).catch(() => null) : null;
      return { name: e.name, dir: isDirLike(e), src: thumb ? assetUrl(thumb) : null, ext: extOf(e.name) };
    }),
  );
  const info = { peeks, count: visible.length, tag, look: LOOKS[kind], git: names.includes(".git") };
  infoCache.set(cacheKey(entry), info);
  return info;
}

/** One page standing in the folder: a picture, a mini folder, or paper with its file type. */
function Page({ p }: { p: Peek }) {
  if (p.src) return <img src={p.src} alt="" loading="lazy" className="size-full object-cover" />;
  if (p.dir)
    return (
      <div className="px-1 pt-1.5">
        <div className="h-1 w-2.5 rounded-t-[1px] bg-[#d9a434]" />
        <div className="h-3.5 rounded-[1px] rounded-tl-none bg-[#ecc35a]" />
      </div>
    );
  const color = EXT_COLOR[p.ext] ?? "#8a857a";
  return (
    <div className="px-1 pt-1">
      {p.ext ? (
        <span className="block w-fit max-w-full truncate rounded-[2px] px-[3px] font-mono text-[6.5px] leading-[9px] font-bold tracking-wide text-white uppercase" style={{ background: color }}>
          {p.ext.slice(0, 4)}
        </span>
      ) : (
        <div className="h-[3px] w-3/5 rounded bg-[#b9b4a8]" />
      )}
      <div className="mt-[3px] space-y-[2.5px]">
        <div className="h-[1.5px] w-full rounded bg-[#d3cec2]" />
        <div className="h-[1.5px] w-4/5 rounded bg-[#d3cec2]" />
        <div className="h-[1.5px] w-full rounded bg-[#d3cec2]" />
      </div>
    </div>
  );
}

/**
 * A folder drawn open: back panel and tab, up to three items standing up out of it, and the
 * front flap tipped towards you. Its colour says what kind of folder it is (a TypeScript or
 * Rust project, a photo folder…), the flap names it and counts what is inside, and a small
 * mark shows a git repository. Empty or unreadable folders are drawn closed.
 */
export function FolderThumb({ entry }: { entry: FileEntry }) {
  const ref = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<FolderInfo | null>(() => infoCache.get(cacheKey(entry)) ?? null);
  useEffect(() => {
    if (info || !entry.readable) return;
    const el = ref.current;
    if (!el) return;
    let live = true;
    const io = new IntersectionObserver((e) => {
      if (!e.some((x) => x.isIntersecting)) return;
      io.disconnect();
      inspect(entry)
        .then((i) => live && setInfo(i))
        .catch(() => live && setInfo({ peeks: [], count: 0, tag: null, look: LOOKS.plain, git: false }));
    });
    io.observe(el);
    return () => {
      live = false;
      io.disconnect();
    };
  }, [entry, info]);

  const look = info?.look ?? LOOKS.plain;
  const items = info?.peeks ?? [];
  const open = items.length > 0;
  const pose = items.length === 1 ? ["rotate-0"] : items.length === 2 ? ["-rotate-[7deg] -translate-x-2", "rotate-[5deg] translate-x-2"] : ["-rotate-[9deg] -translate-x-3.5 translate-y-px", "rotate-0 -translate-y-0.5", "rotate-[8deg] translate-x-3.5 translate-y-px"];
  return (
    <div ref={ref} className={cx("relative h-[70px] w-[88px] transition-opacity", !info && "opacity-70")} style={{ perspective: "180px" }} aria-hidden>
      {/* Back panel and its tab */}
      <div className="absolute top-1 left-1.5 h-3 w-8 rounded-t-[4px]" style={{ background: look.back }} />
      <div className="absolute inset-x-1.5 top-3.5 bottom-1.5 rounded-[5px] rounded-tl-none" style={{ background: look.back }} />
      {/* What is inside */}
      <div className="absolute inset-x-4 top-1.5 bottom-4 flex items-end justify-center">
        {items.map((p, i) => (
          <div key={p.name} className={cx("absolute bottom-0 h-12 w-9 origin-bottom overflow-hidden rounded-[3px] bg-[#f6f3ec] shadow-[0_1px_3px_rgba(0,0,0,0.4)]", pose[i])}>
            <Page p={p} />
          </div>
        ))}
      </div>
      {/* Front flap, tipped forward when there is something inside */}
      <div
        className="absolute inset-x-1.5 bottom-1.5 flex origin-bottom flex-col justify-end overflow-hidden rounded-[5px] px-1.5 pb-1 shadow-[0_1px_0_rgba(255,255,255,0.35)_inset,0_-2px_6px_rgba(0,0,0,0.18)]"
        style={{ height: open ? 30 : 42, background: `linear-gradient(165deg, color-mix(in srgb, ${look.flap} 82%, white) 0%, ${look.flap} 45%, color-mix(in srgb, ${look.flap} 88%, black) 100%)`, transform: open ? "rotateX(-14deg)" : undefined, color: look.ink }}
      >
        <div className="flex items-end justify-between gap-1 text-[8px] leading-none font-semibold">
          <span className="truncate">{info?.tag ?? ""}</span>
          <span className="flex shrink-0 items-center gap-1 font-mono opacity-80">
            {info?.git && <GitMark />}
            {info && info.count > 0 ? info.count : ""}
          </span>
        </div>
      </div>
    </div>
  );
}

/** A tiny git branch mark, drawn rather than an icon so it reads at 8px. */
function GitMark() {
  return (
    <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.1">
      <circle cx="2" cy="1.6" r="1" />
      <circle cx="2" cy="6.4" r="1" />
      <circle cx="6" cy="3" r="1" />
      <path d="M2 2.6v2.8M6 4c0 1.2-1.6 1.4-3.2 2" />
    </svg>
  );
}
