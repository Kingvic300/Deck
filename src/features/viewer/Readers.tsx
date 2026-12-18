// Renderers for the formats Deck converts itself (src-tauri/src/filesystem/viewer.rs): code
// and plain text, Markdown, Word and OpenDocument text, spreadsheets, slides, archives, fonts
// and a hex dump for everything else. Converted documents arrive as data, not HTML; Markdown
// is rendered to HTML here and sanitized before it is shown.
import { useEffect, useMemo, useRef, useState } from "react";
import { File, Folder, WrapText } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, assetUrl } from "../../services/api";
import { bytes } from "../../utils/format";
import { cx } from "../../components/ui";
import type { ArchiveEntry, DocBlock, Run, SheetData, SlideData } from "../../types/system";
import { dirName, openInViewer } from "../file-manager/tabs";
import { Tool } from "./ImageView";

// ---------------------------------------------------------------------------------------------
// Code and text

type Hljs = typeof import("highlight.js/lib/core").default;
let hljsLoad: Promise<Hljs> | null = null;
/** highlight.js with the languages Deck recognises, loaded on first use. */
export function highlighter(): Promise<Hljs> {
  hljsLoad ??= (async () => {
    const core = (await import("highlight.js/lib/core")).default;
    const langs: Record<string, () => Promise<{ default: unknown }>> = {
      rust: () => import("highlight.js/lib/languages/rust"),
      javascript: () => import("highlight.js/lib/languages/javascript"),
      typescript: () => import("highlight.js/lib/languages/typescript"),
      python: () => import("highlight.js/lib/languages/python"),
      go: () => import("highlight.js/lib/languages/go"),
      c: () => import("highlight.js/lib/languages/c"),
      cpp: () => import("highlight.js/lib/languages/cpp"),
      csharp: () => import("highlight.js/lib/languages/csharp"),
      java: () => import("highlight.js/lib/languages/java"),
      kotlin: () => import("highlight.js/lib/languages/kotlin"),
      swift: () => import("highlight.js/lib/languages/swift"),
      ruby: () => import("highlight.js/lib/languages/ruby"),
      php: () => import("highlight.js/lib/languages/php"),
      lua: () => import("highlight.js/lib/languages/lua"),
      bash: () => import("highlight.js/lib/languages/bash"),
      powershell: () => import("highlight.js/lib/languages/powershell"),
      sql: () => import("highlight.js/lib/languages/sql"),
      xml: () => import("highlight.js/lib/languages/xml"),
      css: () => import("highlight.js/lib/languages/css"),
      scss: () => import("highlight.js/lib/languages/scss"),
      json: () => import("highlight.js/lib/languages/json"),
      yaml: () => import("highlight.js/lib/languages/yaml"),
      ini: () => import("highlight.js/lib/languages/ini"),
      diff: () => import("highlight.js/lib/languages/diff"),
      dart: () => import("highlight.js/lib/languages/dart"),
      r: () => import("highlight.js/lib/languages/r"),
      perl: () => import("highlight.js/lib/languages/perl"),
      haskell: () => import("highlight.js/lib/languages/haskell"),
      elixir: () => import("highlight.js/lib/languages/elixir"),
      erlang: () => import("highlight.js/lib/languages/erlang"),
      nix: () => import("highlight.js/lib/languages/nix"),
      groovy: () => import("highlight.js/lib/languages/groovy"),
      protobuf: () => import("highlight.js/lib/languages/protobuf"),
      latex: () => import("highlight.js/lib/languages/latex"),
      dockerfile: () => import("highlight.js/lib/languages/dockerfile"),
      makefile: () => import("highlight.js/lib/languages/makefile"),
      cmake: () => import("highlight.js/lib/languages/cmake"),
      markdown: () => import("highlight.js/lib/languages/markdown"),
    };
    const loaded = await Promise.all(Object.entries(langs).map(async ([n, load]) => [n, (await load()).default] as const));
    for (const [n, def] of loaded) core.registerLanguage(n, def as Parameters<Hljs["registerLanguage"]>[1]);
    return core;
  })();
  return hljsLoad;
}

const HIGHLIGHT_LIMIT = 300 * 1024;

export function CodeView({ text, lang, truncated, lines, compact }: { text: string; lang: string | null; truncated: boolean; lines: number; compact?: boolean }) {
  const [html, setHtml] = useState<string | null>(null);
  const [wrap, setWrap] = useState(!lang);
  useEffect(() => {
    setHtml(null);
    if (!lang || text.length > HIGHLIGHT_LIMIT) return;
    let alive = true;
    // highlight.js escapes the source, so its output is safe to insert.
    highlighter().then((h) => alive && h.getLanguage(lang) && setHtml(h.highlight(text, { language: lang, ignoreIllegals: true }).value));
    return () => {
      alive = false;
    };
  }, [text, lang]);
  const numbers = useMemo(() => Array.from({ length: Math.max(1, text.split("\n").length - (text.endsWith("\n") ? 1 : 0)) }, (_, i) => i + 1).join("\n"), [text]);
  const body = html != null ? <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>;

  if (compact) return <pre className="selectable max-h-64 overflow-auto rounded-md border border-line bg-surface p-3 font-mono text-meta leading-5 whitespace-pre-wrap text-fg-2">{body}</pre>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 overflow-auto bg-surface font-mono text-[13px] leading-[21px]">
        {!wrap && <pre className="num sticky left-0 shrink-0 border-r border-line-soft bg-surface px-3 py-4 text-right text-fg-3 select-none">{numbers}</pre>}
        <pre className={cx("selectable min-w-0 flex-1 px-4 py-4 text-fg", wrap ? "break-words whitespace-pre-wrap" : "whitespace-pre")}>{body}</pre>
      </div>
      <div className="flex h-11 shrink-0 items-center gap-3 border-t border-line px-3 text-meta text-fg-3">
        <span className="num font-mono">{lines.toLocaleString()} lines</span>
        {lang && <span className="font-mono">{lang}</span>}
        {truncated && <span className="text-warn">Showing the first 512 KiB</span>}
        <div className="ml-auto text-fg-2">
          <Tool label={wrap ? "Don’t wrap lines" : "Wrap lines"} onClick={() => setWrap((w) => !w)} active={wrap}>
            <WrapText />
          </Tool>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Markdown

export function MarkdownView({ text, path, compact }: { text: string; path: string; compact?: boolean }) {
  const [html, setHtml] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const [{ marked }, purify] = await Promise.all([import("marked"), import("dompurify")]);
      const DOMPurify = purify.default;
      const base = dirName(path);
      // Relative images load from the file's folder; remote images stay blocked (no tracking).
      DOMPurify.addHook("afterSanitizeAttributes", (node) => {
        if (node.tagName === "IMG") {
          const src = node.getAttribute("src") ?? "";
          if (!/^[a-z]+:/i.test(src)) node.setAttribute("src", assetUrl(src.startsWith("/") ? src : `${base}/${decodeURIComponent(src)}`));
        }
      });
      const raw = await marked.parse(text, { gfm: true });
      const clean = DOMPurify.sanitize(raw, { FORBID_TAGS: ["style", "form", "input", "button", "iframe", "object", "embed"], FORBID_ATTR: ["style"] });
      DOMPurify.removeHook("afterSanitizeAttributes");
      if (alive) setHtml(clean);
    })();
    return () => {
      alive = false;
    };
  }, [text, path]);

  // Code blocks get the same highlighting as code files.
  useEffect(() => {
    if (!html || !box.current) return;
    const blocks = box.current.querySelectorAll<HTMLElement>("pre code[class*='language-']");
    if (!blocks.length) return;
    highlighter().then((h) =>
      blocks.forEach((b) => {
        const lang = /language-([\w-]+)/.exec(b.className)?.[1];
        if (lang && h.getLanguage(lang)) {
          b.innerHTML = h.highlight(b.textContent ?? "", { language: lang, ignoreIllegals: true }).value;
          b.classList.add("hljs");
        }
      }),
    );
  }, [html]);

  // Links: web pages open in the browser, other Markdown files open here.
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^https?:/i.test(href)) openUrl(href).catch(() => {});
    else if (href.startsWith("#")) box.current?.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView();
    else if (href && !/^[a-z]+:/i.test(href)) openInViewer(href.startsWith("/") ? href : `${dirName(path)}/${decodeURIComponent(href.split("#")[0])}`);
  };

  if (compact) return <div className={cx("markdown selectable max-h-64 overflow-auto rounded-md border border-line bg-surface p-4 text-body")} onClick={onClick} dangerouslySetInnerHTML={{ __html: html ?? "" }} />;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        {source ? (
          <CodeView text={text} lang="markdown" truncated={false} lines={text.split("\n").length} compact />
        ) : (
          <div ref={box} onClick={onClick} className="markdown selectable mx-auto max-w-3xl px-8 py-8" dangerouslySetInnerHTML={{ __html: html ?? "" }} />
        )}
      </div>
      <div className="flex h-11 shrink-0 items-center gap-1 border-t border-line px-3 text-meta">
        <Seg value={source ? "source" : "rendered"} onChange={(v) => setSource(v === "source")} options={[["rendered", "Rendered"], ["source", "Source"]]} />
      </div>
    </div>
  );
}

function Seg<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return (
    <div className="flex rounded-md border border-line p-0.5">
      {options.map(([v, label]) => (
        <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v} className={cx("rounded px-2.5 py-1", value === v ? "bg-raised text-fg" : "text-fg-3 hover:text-fg-2")}>
          {label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Word and OpenDocument text

function Runs({ runs }: { runs: Run[] }) {
  return (
    <>
      {runs.map((r, i) => (
        <span key={i} className={cx(r.bold && "font-semibold", r.italic && "italic", r.underline && "underline")}>
          {r.text}
        </span>
      ))}
    </>
  );
}

const HEADING = ["text-[26px] leading-tight font-semibold mt-2 mb-4", "text-[21px] leading-snug font-semibold mt-6 mb-3", "text-[17px] font-semibold mt-5 mb-2", "text-[15px] font-semibold mt-4 mb-2", "text-[14px] font-semibold mt-3 mb-1", "text-[13px] font-semibold uppercase tracking-wide mt-3 mb-1"];

/** Documents are shown as pages of paper in either theme, like the file will print. */
export function DocumentView({ blocks, compact }: { blocks: DocBlock[]; compact?: boolean }) {
  const shown = compact ? blocks.slice(0, 12) : blocks;
  const body = (
    <article className={cx("selectable mx-auto bg-white text-[14px] leading-[1.6] text-neutral-900 whitespace-pre-wrap", compact ? "rounded-md p-5" : "my-8 max-w-[816px] px-[72px] py-[64px] shadow-[0_1px_3px_rgba(0,0,0,.4),0_12px_32px_-12px_rgba(0,0,0,.6)]")}>
      {shown.length === 0 && <p className="text-neutral-500">This document has no text.</p>}
      {shown.map((b, i) => {
        switch (b.type) {
          case "heading": {
            const H = `h${Math.min(6, b.level)}` as "h1";
            return (
              <H key={i} className={HEADING[Math.min(6, b.level) - 1]}>
                <Runs runs={b.runs} />
              </H>
            );
          }
          case "listItem":
            return (
              <div key={i} className="mb-1 flex gap-2" style={{ paddingLeft: b.level * 22 }}>
                <span className="select-none">{["•", "◦", "▪"][b.level % 3]}</span>
                <span>
                  <Runs runs={b.runs} />
                </span>
              </div>
            );
          case "table":
            return (
              <div key={i} className="my-4 overflow-x-auto">
                <table className="w-full border-collapse text-[13px]">
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r} className={r === 0 ? "bg-neutral-100 font-semibold" : ""}>
                        {row.map((c, j) => (
                          <td key={j} className="border border-neutral-300 px-2.5 py-1.5 align-top">
                            {c}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "image":
            return <img key={i} src={b.src} alt="" className="my-4 max-w-full" />;
          default:
            return (
              <p key={i} className="mb-3">
                <Runs runs={b.runs} />
              </p>
            );
        }
      })}
      {compact && blocks.length > shown.length && <p className="text-neutral-500">…</p>}
    </article>
  );
  if (compact) return <div className="max-h-72 overflow-hidden rounded-md border border-line">{body}</div>;
  return <div className="h-full overflow-auto bg-chrome px-6">{body}</div>;
}

// ---------------------------------------------------------------------------------------------
// Spreadsheets

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

export function SheetView({ sheets, compact }: { sheets: SheetData[]; compact?: boolean }) {
  const [i, setI] = useState(0);
  const s = sheets[Math.min(i, sheets.length - 1)];
  const cols = Math.max(1, ...s.rows.map((r) => r.length));
  const rows = compact ? s.rows.slice(0, 12) : s.rows;
  const table = (
    <table className="border-separate border-spacing-0 font-mono text-meta">
      <thead>
        <tr>
          <th className="sticky top-0 left-0 z-20 w-12 border-r border-b border-line bg-raised" />
          {Array.from({ length: cols }, (_, c) => (
            <th key={c} className="sticky top-0 z-10 min-w-24 border-r border-b border-line bg-raised px-2 py-1 font-medium text-fg-3">
              {colName(c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={ri} className="hover:bg-hover">
            <td className="num sticky left-0 z-10 border-r border-b border-line-soft bg-raised px-2 py-1 text-right text-fg-3">{ri + 1}</td>
            {Array.from({ length: cols }, (_, c) => {
              const v = r[c] ?? "";
              const numeric = v !== "" && !Number.isNaN(Number(v));
              return (
                <td key={c} title={v.length > 40 ? v : undefined} className={cx("max-w-80 truncate border-r border-b border-line-soft px-2 py-1", numeric && "num text-right")}>
                  {v}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (compact) return <div className="selectable max-h-64 overflow-auto rounded-md border border-line bg-surface">{table}</div>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="selectable min-h-0 flex-1 overflow-auto bg-surface">{table}</div>
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-t border-line px-2 text-meta">
        {sheets.map((sh, k) => (
          <button key={sh.name + k} type="button" onClick={() => setI(k)} className={cx("shrink-0 rounded-md px-2.5 py-1", k === i ? "bg-raised text-fg" : "text-fg-3 hover:bg-hover hover:text-fg-2")}>
            {sh.name}
          </button>
        ))}
        <span className="num ml-auto shrink-0 pl-4 font-mono text-fg-3">
          {s.totalRows > s.rows.length ? `first ${s.rows.length.toLocaleString()} of ${s.totalRows.toLocaleString()} rows` : `${s.totalRows.toLocaleString()} rows`} · {s.totalCols} columns
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Presentations

export function SlidesView({ slides, compact }: { slides: SlideData[]; compact?: boolean }) {
  const shown = compact ? slides.slice(0, 2) : slides;
  return (
    <div className={cx(compact ? "space-y-2" : "h-full overflow-auto bg-chrome px-8 py-8")}>
      <div className={cx(!compact && "mx-auto grid max-w-5xl gap-6")}>
        {shown.map((s, i) => (
          <section key={i} className="relative aspect-video overflow-hidden rounded-md bg-white p-[6%] text-neutral-900 shadow-[0_1px_3px_rgba(0,0,0,.4),0_12px_32px_-12px_rgba(0,0,0,.6)]">
            <span className="num absolute top-3 right-4 font-mono text-[11px] text-neutral-400">{i + 1}</span>
            {s.title && <h3 className={cx("mb-[3%] leading-tight font-semibold", compact ? "text-[15px]" : "text-[clamp(18px,2.6vw,32px)]")}>{s.title}</h3>}
            <ul className={cx("space-y-1.5", compact ? "text-[11px]" : "text-[clamp(12px,1.4vw,18px)]")}>
              {s.lines.map(([lvl, t], j) => (
                <li key={j} className="flex gap-2" style={{ paddingLeft: lvl * 24 }}>
                  <span className="text-neutral-400 select-none">{lvl ? "–" : "•"}</span>
                  <span className="selectable whitespace-pre-wrap">{t}</span>
                </li>
              ))}
            </ul>
            {!s.title && !s.lines.length && <p className="text-neutral-400">No text on this slide.</p>}
          </section>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Archives

export function ArchiveView({ entries, total, format, path, compact }: { entries: ArchiveEntry[]; total: number; format: string; path: string; compact?: boolean }) {
  const size = entries.reduce((s, e) => s + e.size, 0);
  const [msg, setMsg] = useState<string | null>(null);
  const list = (
    <ul className="font-mono text-meta">
      {(compact ? entries.slice(0, 14) : entries).map((e, i) => {
        const depth = e.name.replace(/\/$/, "").split("/").length - 1;
        const label = e.name.replace(/\/$/, "").split("/").pop();
        return (
          <li key={i} className="flex items-center gap-2 border-b border-line-soft py-1 pr-3 hover:bg-hover" style={{ paddingLeft: 12 + depth * 16 }}>
            {e.dir ? <Folder className="size-3.5 shrink-0 text-fg-3" /> : <File className="size-3.5 shrink-0 text-fg-3" />}
            <span className="selectable min-w-0 flex-1 truncate" title={e.name}>
              {label}
            </span>
            {!e.dir && <span className="num shrink-0 text-fg-3">{bytes(e.size)}</span>}
          </li>
        );
      })}
    </ul>
  );
  if (compact) return <div className="max-h-64 overflow-auto rounded-md border border-line bg-surface">{list}</div>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto bg-surface">{list}</div>
      <div className="flex h-11 shrink-0 items-center gap-3 border-t border-line px-3 text-meta text-fg-3">
        <span>{format}</span>
        <span className="num font-mono">
          {total.toLocaleString()} items · {bytes(size)} uncompressed{total > entries.length ? ` · listing the first ${entries.length.toLocaleString()}` : ""}
        </span>
        {msg && <span className="text-fg-2">{msg}</span>}
        <button
          type="button"
          className="ml-auto rounded-md border border-line px-2.5 py-1 text-fg-2 hover:bg-hover hover:text-fg"
          onClick={() =>
            api
              .extract(path)
              .then((d) => setMsg(`Extracted to ${d}`))
              .catch((e) => setMsg(String(e?.message ?? e)))
          }
        >
          Extract here
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Fonts

const SAMPLE = "The quick brown fox jumps over the lazy dog";
let fontSeq = 0;

export function FontView({ path, name, compact }: { path: string; name: string; compact?: boolean }) {
  const [family, setFamily] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [sample, setSample] = useState(SAMPLE);
  useEffect(() => {
    let alive = true;
    const fam = `deck-preview-${++fontSeq}`;
    const load = (src: string) => new FontFace(fam, `url("${src}")`).load();
    load(assetUrl(path))
      .catch(() => api.dataUrl(path).then(load))
      .then((f) => {
        document.fonts.add(f);
        if (alive) setFamily(fam);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [path]);
  if (failed) return <p className="p-6 text-fg-2">This font couldn’t be loaded.</p>;
  if (!family) return <div className="skeleton m-6 h-40 rounded-md" />;
  const style = { fontFamily: family };
  if (compact)
    return (
      <div className="rounded-md border border-line bg-surface p-4" style={style}>
        <div className="text-[28px] leading-tight">Aa Bb Cc 123</div>
        <div className="mt-2 text-[15px] text-fg-2">{SAMPLE}</div>
      </div>
    );
  return (
    <div className="h-full overflow-auto px-10 py-8">
      <div className="mb-8 flex items-end gap-6">
        <div className="text-[120px] leading-none" style={style}>
          Aa
        </div>
        <div className="pb-3">
          <div className="text-title font-semibold">{name.replace(/\.[^.]+$/, "")}</div>
          <input value={sample} onChange={(e) => setSample(e.target.value)} aria-label="Sample text" className="mt-2 h-8 w-[28rem] max-w-full rounded-md border border-line bg-surface px-2.5 focus-visible:border-accent focus-visible:outline-none" />
        </div>
      </div>
      <div className="space-y-5" style={style}>
        {[12, 16, 20, 28, 40, 56, 72].map((px) => (
          <div key={px} className="flex items-baseline gap-6 border-b border-line-soft pb-4">
            <span className="num w-10 shrink-0 font-sans font-mono text-meta text-fg-3">{px}</span>
            <span className="min-w-0 truncate" style={{ fontSize: px, lineHeight: 1.2 }}>
              {sample}
            </span>
          </div>
        ))}
        <div className="pt-2 text-[22px] leading-relaxed break-all">
          ABCDEFGHIJKLMNOPQRSTUVWXYZ
          <br />
          abcdefghijklmnopqrstuvwxyz
          <br />
          0123456789 !?&amp;@#%()[]{"{}"}.,;:'"
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Anything else

export function HexView({ hex, description, compact }: { hex: string; description: string | null; compact?: boolean }) {
  return (
    <div className={cx(compact ? "" : "flex h-full min-h-0 flex-col")}>
      <div className={cx("text-fg-2", compact ? "mb-2 text-meta" : "border-b border-line px-6 py-4")}>
        {description ?? "Binary file"}
        {!compact && <span className="ml-2 text-meta text-fg-3">· first 4 KiB shown as bytes</span>}
      </div>
      <pre className={cx("selectable overflow-auto bg-surface font-mono text-meta leading-5 text-fg-2", compact ? "max-h-56 rounded-md border border-line p-3" : "min-h-0 flex-1 px-6 py-4")}>{hex}</pre>
    </div>
  );
}
