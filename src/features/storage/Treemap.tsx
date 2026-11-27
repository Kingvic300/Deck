// Interactive treemap of folder sizes: click a folder to drill in, breadcrumbs to go back.
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Button, Empty, Notice } from "../../components/ui";
import { bytes } from "../../utils/format";
import type { Analysis, Place, SizeNode } from "../../types/system";
import { RootPicker } from "./Storage";

type Rect = { x: number; y: number; w: number; h: number; node: SizeNode };

/** Squarified treemap layout (Bruls, Huizing, van Wijk). */
function squarify(nodes: SizeNode[], x: number, y: number, w: number, h: number): Rect[] {
  const total = nodes.reduce((s, n) => s + n.size, 0);
  if (!total || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const items = nodes.map((n) => ({ n, a: n.size * scale }));
  const out: Rect[] = [];
  let row: typeof items = [];
  const worst = (r: typeof items, side: number) => {
    const s = r.reduce((t, i) => t + i.a, 0);
    const max = Math.max(...r.map((i) => i.a));
    const min = Math.min(...r.map((i) => i.a));
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  const layout = (r: typeof items) => {
    const s = r.reduce((t, i) => t + i.a, 0);
    if (w >= h) {
      const cw = s / h;
      let cy = y;
      for (const i of r) {
        const ch = i.a / cw;
        out.push({ x, y: cy, w: cw, h: ch, node: i.n });
        cy += ch;
      }
      x += cw;
      w -= cw;
    } else {
      const ch = s / w;
      let cx = x;
      for (const i of r) {
        const cw = i.a / ch;
        out.push({ x: cx, y, w: cw, h: ch, node: i.n });
        cx += cw;
      }
      y += ch;
      h -= ch;
    }
  };
  for (const item of items) {
    const side = Math.min(w, h);
    if (!row.length || worst([...row, item], side) <= worst(row, side)) row.push(item);
    else {
      layout(row);
      row = [item];
    }
  }
  if (row.length) layout(row);
  return out;
}

export function Treemap({ initial, places }: { initial: string; places: Place[] }) {
  const [path, setPath] = useState(initial);
  const [data, setData] = useState<Analysis | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 480 });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scan = (p: string) => {
    setPath(p);
    setBusy(true);
    setError(null);
    api
      .analyze(p)
      .then(setData)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };

  const rects = useMemo(() => (data ? squarify(data.children.filter((c) => c.size > 0), 0, 0, size.w, size.h) : []), [data, size]);
  const crumbs = path.split("/").filter(Boolean);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <RootPicker places={places} value={places.some((p) => p.path === path) ? path : ""} onChange={scan} />
        {busy ? <Button onClick={() => api.storageCancel()}>Stop</Button> : <Button variant="primary" onClick={() => scan(path)}>Scan</Button>}
        <nav className="flex min-w-0 items-center font-mono text-meta">
          <button type="button" onClick={() => scan("/")} className="rounded px-1.5 py-1 hover:bg-hover">
            /
          </button>
          {crumbs.map((c, i) => (
            <span key={i} className="flex items-center">
              {i > 0 && <ChevronRight className="size-3 text-fg-3" />}
              <button type="button" onClick={() => scan("/" + crumbs.slice(0, i + 1).join("/"))} className="rounded px-1.5 py-1 hover:bg-hover">
                {c}
              </button>
            </span>
          ))}
        </nav>
        {data && !busy && (
          <span className="num ml-auto text-fg-3">
            {bytes(data.total)} in {data.children.length} items{data.cancelled && " (stopped early)"}
          </span>
        )}
      </div>
      {error && <Notice tone="warn">{error}</Notice>}
      <div ref={box} className="relative view-tall min-h-80 overflow-hidden rounded-lg border border-line bg-surface">
        {!data && !busy && (
          <div className="p-4">
            <Empty>Pick a folder and press Scan. Each box is a file or folder, sized by how much space it uses.</Empty>
          </div>
        )}
        {busy && <div className="p-4 text-fg-3">Measuring {path}…</div>}
        {!busy &&
          rects.map((r) => {
            const share = data ? r.node.size / data.total : 0;
            const big = r.w > 70 && r.h > 34;
            return (
              <button
                key={r.node.path}
                type="button"
                title={`${r.node.path}\n${bytes(r.node.size)}${r.node.isDir ? ` · ${r.node.files.toLocaleString()} files` : ""}`}
                onClick={() => r.node.isDir && scan(r.node.path)}
                className="absolute overflow-hidden border border-bg p-1.5 text-left hover:brightness-125"
                style={{
                  left: r.x,
                  top: r.y,
                  width: r.w,
                  height: r.h,
                  // Folders in the accent, files in the second chart color; larger shares are more opaque.
                  background: `color-mix(in srgb, ${r.node.isDir ? "var(--accent)" : "var(--chart-2)"} ${Math.round(18 + share * 60)}%, var(--surface))`,
                  cursor: r.node.isDir ? "pointer" : "default",
                }}
              >
                {big && (
                  <>
                    <div className="truncate text-meta font-medium text-fg">{r.node.name}</div>
                    <div className="num truncate text-meta text-fg-2">{bytes(r.node.size)}</div>
                  </>
                )}
              </button>
            );
          })}
      </div>
      {data && (
        <p className="mt-2 text-meta text-fg-3">
          Teal boxes are folders (click to open), violet boxes are files. Sizes count file contents only and stay on one filesystem.
        </p>
      )}
    </div>
  );
}
