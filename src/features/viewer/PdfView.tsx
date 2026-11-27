// PDF viewer on pdf.js: pages render as they scroll into view, at the screen's pixel density,
// with a text layer so text can be selected and copied. Zoom, fit width and page jump.
import { useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { ChevronDown, ChevronUp, Minus, MoveHorizontal, Plus } from "lucide-react";
import { errorMessage } from "../../services/api";
import { Skeleton } from "../../components/ui";
import { openPdf, pdfjs } from "./pdf";
import { Tool } from "./ImageView";

type Size = { w: number; h: number };

export function PdfView({ path, compact }: { path: string; compact?: boolean }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null); // null = fit width
  const [width, setWidth] = useState(800);
  const [page, setPage] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let loaded: PDFDocumentProxy | null = null;
    setDoc(null);
    setSizes([]);
    setError(null);
    setPage(1);
    openPdf(path)
      .then(async (d) => {
        loaded = d;
        // Page sizes up front so the scroll height is right before pages render.
        const n = compact ? 1 : d.numPages;
        const s: Size[] = [];
        for (let i = 1; i <= n; i++) {
          const vp = (await d.getPage(i)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        if (alive) {
          setDoc(d);
          setSizes(s);
        }
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
      loaded?.loadingTask.destroy();
    };
  }, [path, compact]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  const widest = useMemo(() => Math.max(1, ...sizes.map((s) => s.w)), [sizes]);
  const fitScale = (width - (compact ? 0 : 64)) / widest;
  const scale = compact ? fitScale : (zoom ?? Math.min(fitScale, 1.5));

  const goTo = (n: number) => {
    const target = scroller.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
    target?.scrollIntoView({ block: "start" });
  };

  // Track the page in view for the page counter.
  useEffect(() => {
    const el = scroller.current;
    if (!el || compact) return;
    const io = new IntersectionObserver(
      (entries) => {
        const best = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (best) setPage(Number((best.target as HTMLElement).dataset.page));
      },
      { root: el, threshold: [0.25, 0.5, 0.75] },
    );
    el.querySelectorAll("[data-page]").forEach((p) => io.observe(p));
    return () => io.disconnect();
  }, [sizes, compact, scale]);

  if (error) return <p className="p-6 text-fg-2">This PDF couldn’t be opened: {error}</p>;
  if (!doc) return <div className="p-6">{compact ? <div className="skeleton h-64 rounded-md" /> : <Skeleton variant="page" label="Opening PDF" />}</div>;

  if (compact) {
    return (
      <div ref={scroller} className="overflow-hidden rounded-md border border-line">
        <Page doc={doc} n={1} size={sizes[0]} scale={scale} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-chrome" tabIndex={0}>
        <div className="flex flex-col items-center gap-4 px-8 py-6">
          {sizes.map((s, i) => (
            <Page key={i} doc={doc} n={i + 1} size={s} scale={scale} />
          ))}
        </div>
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-3 text-fg-2">
        <Tool label="Previous page" onClick={() => goTo(Math.max(1, page - 1))} disabled={page <= 1}>
          <ChevronUp />
        </Tool>
        <Tool label="Next page" onClick={() => goTo(Math.min(doc.numPages, page + 1))} disabled={page >= doc.numPages}>
          <ChevronDown />
        </Tool>
        <form
          className="flex items-center gap-1.5 text-meta"
          onSubmit={(e) => {
            e.preventDefault();
            const v = Number(new FormData(e.currentTarget).get("p"));
            if (v >= 1 && v <= doc.numPages) goTo(v);
          }}
        >
          <input key={page} name="p" defaultValue={page} aria-label="Page" className="num h-7 w-12 rounded-md border border-line bg-surface text-center font-mono focus-visible:border-accent focus-visible:outline-none" />
          <span className="num font-mono text-fg-3">of {doc.numPages}</span>
        </form>
        <div className="ml-auto flex items-center gap-1">
          <Tool label="Zoom out" onClick={() => setZoom(Math.max(0.25, scale / 1.2))}>
            <Minus />
          </Tool>
          <span className="num w-14 text-center font-mono text-meta">{Math.round(scale * 100)}%</span>
          <Tool label="Zoom in" onClick={() => setZoom(Math.min(5, scale * 1.2))}>
            <Plus />
          </Tool>
          <Tool label="Fit width" onClick={() => setZoom(null)} active={zoom == null}>
            <MoveHorizontal />
          </Tool>
        </div>
      </div>
    </div>
  );
}

function Page({ doc, n, size, scale }: { doc: PDFDocumentProxy; n: number; size: Size; scale: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => setVisible(e.some((x) => x.isIntersecting)), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    let pageRef: PDFPageProxy | null = null;
    (async () => {
      const [m, page] = await Promise.all([pdfjs(), doc.getPage(n)]);
      pageRef = page;
      if (cancelled || !canvas.current) return;
      const dpr = window.devicePixelRatio || 1;
      const vp = page.getViewport({ scale });
      const c = canvas.current;
      c.width = Math.floor(vp.width * dpr);
      c.height = Math.floor(vp.height * dpr);
      c.style.width = `${vp.width}px`;
      c.style.height = `${vp.height}px`;
      const render = page.render({ canvas: c, viewport: page.getViewport({ scale: scale * dpr }) });
      task = render;
      await render.promise.catch(() => {});
      if (cancelled || !text.current) return;
      text.current.replaceChildren();
      text.current.style.setProperty("--scale-factor", String(scale));
      text.current.style.setProperty("--total-scale-factor", String(scale));
      const layer = new m.TextLayer({ textContentSource: page.streamTextContent(), container: text.current, viewport: vp });
      await layer.render().catch(() => {});
    })();
    return () => {
      cancelled = true;
      task?.cancel();
      pageRef?.cleanup();
    };
  }, [visible, doc, n, scale]);

  return (
    <div ref={holder} data-page={n} className="relative shrink-0 bg-white shadow-[0_1px_3px_rgba(0,0,0,.4),0_8px_24px_-8px_rgba(0,0,0,.5)]" style={{ width: size.w * scale, height: size.h * scale }}>
      <canvas ref={canvas} className="absolute inset-0" />
      <div ref={text} className="textLayer" />
    </div>
  );
}
