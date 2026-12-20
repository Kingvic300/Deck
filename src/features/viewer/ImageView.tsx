// Image viewer: fits the window, zooms around the cursor with the wheel or keys, pans by
// dragging, rotates, and shows transparency on a checkerboard. In a file tab, the side arrows
// (or the Left and Right keys) move through the other pictures in the same folder.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, RotateCw, Scan } from "lucide-react";
import { api, assetUrl, MEDIA } from "../../services/api";
import { cx } from "../../components/ui";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Give it `key={path}`: a new file starts from a fresh state. Resetting in an effect instead
 *  loses the size of an image that loads before the effect runs, and leaves it invisible. */
export function ImageView({ path, compact, onOpen }: { path: string; compact?: boolean; onOpen?: (path: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState(() => assetUrl(path));
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  // null scale means "fit".
  const [scale, setScale] = useState<number | null>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [rot, setRot] = useState(0);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [fit, setFit] = useState(1);

  // Other pictures in the folder, in name order, for the side arrows.
  const [siblings, setSiblings] = useState<string[]>([]);
  useEffect(() => {
    if (!onOpen || compact) return;
    let alive = true;
    api
      .list(path.slice(0, path.lastIndexOf("/")) || "/", false)
      .then((l) => alive && setSiblings(l.entries.filter((e) => e.kind === "file" && MEDIA.image.test(e.name)).map((e) => e.path).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [path, compact, onOpen]);
  const at = siblings.indexOf(path);
  const prevFile = at > 0 ? siblings[at - 1] : null;
  const nextFile = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : null;
  const go = (p: string | null) => p && onOpen?.(p);

  // The scale that fits the image (rotated) inside the box, never enlarging small images.
  const measure = useCallback(() => {
    const el = box.current;
    if (!el || !natural) return;
    const turned = rot % 180 !== 0;
    const w = turned ? natural.h : natural.w;
    const h = turned ? natural.w : natural.h;
    setFit(Math.min(1, (el.clientWidth - 32) / w, (el.clientHeight - 32) / h));
  }, [natural, rot]);
  useEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [measure]);

  const current = scale ?? fit;
  const zoomTo = (next: number, at?: { x: number; y: number }) => {
    const s = clamp(next, 0.05, 32);
    if (at && box.current) {
      // Keep the point under the cursor where it is.
      const r = box.current.getBoundingClientRect();
      const cx0 = at.x - r.left - r.width / 2;
      const cy0 = at.y - r.top - r.height / 2;
      const k = s / current;
      setOffset((o) => ({ x: cx0 - (cx0 - o.x) * k, y: cy0 - (cy0 - o.y) * k }));
    }
    setScale(s);
  };
  const reset = () => {
    setScale(null);
    setOffset({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (compact) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      if (e.key === "+" || e.key === "=") zoomTo(current * 1.25);
      else if (e.key === "-") zoomTo(current / 1.25);
      else if (e.key === "0") reset();
      else if (e.key === "1") zoomTo(1);
      else if (e.key.toLowerCase() === "r") setRot((r) => (r + 90) % 360);
      else if (e.key === "ArrowLeft" && prevFile) go(prevFile);
      else if (e.key === "ArrowRight" && nextFile) go(nextFile);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (failed) return <p className="p-6 text-fg-3">This image couldn’t be decoded.</p>;

  const img = (
    <img
      src={src}
      alt=""
      draggable={false}
      onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
      onError={() => {
        // Outside the asset protocol's folders: load the bytes through Deck instead.
        if (src.startsWith("data:")) setFailed(true);
        else api.dataUrl(path).then(setSrc).catch(() => setFailed(true));
      }}
      className={cx("max-w-none select-none", !natural && "opacity-0")}
      style={natural ? { width: natural.w * current, height: natural.h * current, transform: `translate(${offset.x}px, ${offset.y}px) rotate(${rot}deg)` } : undefined}
    />
  );

  if (compact) {
    return (
      <div className="checker grid h-56 place-items-center overflow-hidden rounded-md border border-line">
        <img src={src} alt="" className="max-h-56 max-w-full object-contain" onError={() => !src.startsWith("data:") && api.dataUrl(path).then(setSrc).catch(() => setFailed(true))} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={box}
        className={cx("checker relative grid min-h-0 flex-1 place-items-center overflow-hidden", scale != null && "cursor-grab active:cursor-grabbing")}
        onWheel={(e) => zoomTo(current * (e.deltaY < 0 ? 1.15 : 1 / 1.15), { x: e.clientX, y: e.clientY })}
        onDoubleClick={(e) => (scale == null ? zoomTo(1, { x: e.clientX, y: e.clientY }) : reset())}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => drag.current && setOffset({ x: drag.current.ox + e.clientX - drag.current.x, y: drag.current.oy + e.clientY - drag.current.y })}
        onPointerUp={() => (drag.current = null)}
      >
        {img}
        {onOpen && siblings.length > 1 && (
          <>
            <Arrow side="left" file={prevFile} onClick={() => go(prevFile)} />
            <Arrow side="right" file={nextFile} onClick={() => go(nextFile)} />
          </>
        )}
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-3 text-fg-2">
        <span className="num font-mono text-meta text-fg-3">
          {natural ? `${natural.w} × ${natural.h} px` : ""}
          {at >= 0 && siblings.length > 1 ? ` · ${at + 1} of ${siblings.length}` : ""}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Tool label="Zoom out (−)" onClick={() => zoomTo(current / 1.25)}>
            <Minus />
          </Tool>
          <button type="button" onClick={() => zoomTo(1)} title="Actual size (1)" className="num w-14 rounded px-1 py-1 text-center font-mono text-meta hover:bg-hover">
            {Math.round(current * 100)}%
          </button>
          <Tool label="Zoom in (+)" onClick={() => zoomTo(current * 1.25)}>
            <Plus />
          </Tool>
          <Tool label="Fit to window (0)" onClick={reset} active={scale == null}>
            <Maximize />
          </Tool>
          <Tool label="Actual size (1)" onClick={() => zoomTo(1)} active={scale === 1}>
            <Scan />
          </Tool>
          <Tool label="Rotate (R)" onClick={() => setRot((r) => (r + 90) % 360)}>
            <RotateCw />
          </Tool>
        </div>
      </div>
    </div>
  );
}

function Arrow({ side, file, onClick }: { side: "left" | "right"; file: string | null; onClick: () => void }) {
  const label = file ? `${side === "left" ? "Previous" : "Next"}: ${file.split("/").pop()} (${side === "left" ? "←" : "→"})` : side === "left" ? "No previous picture" : "No next picture";
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={!file}
      onClick={onClick}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className={cx(
        "absolute top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-opacity hover:bg-black/70 disabled:pointer-events-none disabled:opacity-0 [&>svg]:size-6",
        side === "left" ? "left-3" : "right-3",
      )}
    >
      {side === "left" ? <ChevronLeft /> : <ChevronRight />}
    </button>
  );
}

export function Tool({ label, onClick, active, children, disabled }: { label: string; onClick: () => void; active?: boolean; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick} className={cx("grid size-8 place-items-center rounded-md hover:bg-hover hover:text-fg disabled:opacity-40 [&>svg]:size-4", active && "bg-hover text-fg")}>
      {children}
    </button>
  );
}
