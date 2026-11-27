import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeftRight, Copy, Download, Pause, Play, Plus, RotateCcw, Trash2 } from "lucide-react";
import { api, errorMessage, exportText } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { Select } from "../../components/Select";
import { fmtDate, timeAgo } from "../../utils/format";
import { convert, evaluate, format, UNITS } from "./calc";

type Tab = "calc" | "units" | "color" | "qr" | "notes" | "timer" | "workspaces" | "recent";

export default function Productivity() {
  const [tab, setTab] = useState<Tab>("calc");
  return (
    <div className="max-w-5xl">
      <PageHeader title="Productivity Tools" />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "calc", label: "Calculator" },
          { id: "units", label: "Units" },
          { id: "color", label: "Colors" },
          { id: "qr", label: "QR code" },
          { id: "notes", label: "Notes" },
          { id: "timer", label: "Focus timer" },
          { id: "workspaces", label: "Workspaces" },
          { id: "recent", label: "Recent files" },
        ]}
      />
      {tab === "calc" && <Calculator />}
      {tab === "units" && <Units />}
      {tab === "color" && <Colors />}
      {tab === "qr" && <Qr />}
      {tab === "notes" && <Notes />}
      {tab === "timer" && <Timer />}
      {tab === "workspaces" && <Workspaces />}
      {tab === "recent" && <Recent />}
    </div>
  );
}

const copy = (t: string) => navigator.clipboard.writeText(t).catch(() => {});

function Calculator() {
  const [expr, setExpr] = useState("");
  const [hist, setHist] = useState<[string, string][]>([]);
  const live = useMemo(() => {
    try {
      return expr.trim() ? format(evaluate(expr)) : "";
    } catch {
      return null;
    }
  }, [expr]);
  const submit = () => {
    try {
      const r = format(evaluate(expr));
      setHist((h) => [[expr, r] as [string, string], ...h].slice(0, 30));
      setExpr(r);
    } catch (e) {
      setHist((h) => [[expr, `Error: ${errorMessage(e)}`] as [string, string], ...h].slice(0, 30));
    }
  };
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_18rem]">
      <Panel>
        <input
          autoFocus
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder="e.g. (1920*1080*4)/2^20  or  sqrt(2)*pi"
          aria-label="Expression"
          className="h-12 w-full rounded-md border border-line-strong bg-raised px-3 font-mono text-title focus-visible:border-accent focus-visible:outline-none"
        />
        <div className="num mt-3 flex min-h-10 items-baseline justify-end gap-3 font-mono">
          {live === null ? <span className="text-meta text-fg-3">incomplete</span> : live && <span className="text-readout">= {live}</span>}
          {live && (
            <button type="button" aria-label="Copy result" onClick={() => copy(live)} className="text-fg-3 hover:text-fg">
              <Copy className="size-4" />
            </button>
          )}
        </div>
        <p className="mt-2 text-meta text-fg-3">Operators + − × ÷ % ^ and parentheses. Functions: sqrt, abs, round, floor, ceil, sin, cos, tan, asin, acos, atan, log, ln, exp. Constants pi and e. Enter keeps the result.</p>
      </Panel>
      <Panel title="History">
        {hist.length === 0 ? (
          <Empty>Results appear here.</Empty>
        ) : (
          <ul className="space-y-1.5 font-mono text-meta">
            {hist.map(([e, r], i) => (
              <li key={i}>
                <button type="button" onClick={() => setExpr(e)} className="block w-full truncate text-left text-fg-3 hover:text-fg">
                  {e}
                </button>
                <div className={r.startsWith("Error") ? "text-bad" : "text-fg"}>{r}</div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function Units() {
  const [cat, setCat] = useState("Data size");
  const units = Object.keys(UNITS[cat]);
  const [from, setFrom] = useState("GB");
  const [to, setTo] = useState("GiB");
  const [value, setValue] = useState("1");
  useEffect(() => {
    const u = Object.keys(UNITS[cat]);
    setFrom(u[0]);
    setTo(u[1] ?? u[0]);
  }, [cat]);
  let out = "";
  try {
    out = value.trim() ? format(convert(cat, evaluate(value), from, to)) : "";
  } catch {
    out = "—";
  }
  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-3">
        <Select label="Category" value={cat} onChange={setCat} options={Object.keys(UNITS).map((c) => ({ value: c, label: c }))} />
        <input value={value} onChange={(e) => setValue(e.target.value)} aria-label="Value" className="h-10 w-40 rounded-md border border-line-strong bg-raised px-3 text-right font-mono text-title focus-visible:border-accent focus-visible:outline-none" />
        <Select label="From" value={from} onChange={setFrom} options={units.map((u) => ({ value: u, label: u }))} />
        <button
          type="button"
          aria-label="Swap units"
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
          className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
        >
          <ArrowLeftRight className="size-4" />
        </button>
        <Select label="To" value={to} onChange={setTo} options={units.map((u) => ({ value: u, label: u }))} />
        <span className="num font-mono text-readout">{out}</span>
        <span className="text-fg-2">{to}</span>
        {out && out !== "—" && (
          <button type="button" aria-label="Copy" onClick={() => copy(out)} className="text-fg-3 hover:text-fg">
            <Copy className="size-4" />
          </button>
        )}
      </div>
      <p className="mt-3 text-meta text-fg-3">The value can be an expression, e.g. 3*1024.</p>
    </Panel>
  );
}

function hexToRgb(h: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(h.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHsl([r, g, b]: [number, number, number]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [Math.round(h * 60), Math.round(s * 100), Math.round(l * 100)];
}
function luminance([r, g, b]: [number, number, number]) {
  const c = [r, g, b].map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const contrast = (a: [number, number, number], b: [number, number, number]) => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

function Colors() {
  const [hex, setHex] = useState("#3cc8dc");
  const rgb = hexToRgb(hex);
  const hsl = rgb ? rgbToHsl(rgb) : null;
  const rows: [string, string][] = rgb && hsl ? [["HEX", hex.toLowerCase()], ["RGB", `rgb(${rgb.join(", ")})`], ["HSL", `hsl(${hsl[0]}, ${hsl[1]}%, ${hsl[2]}%)`]] : [];
  return (
    <Panel>
      <div className="flex flex-wrap items-start gap-6">
        <label className="relative block size-28 cursor-pointer overflow-hidden rounded-lg border border-line-strong" style={{ background: rgb ? hex : "transparent" }}>
          <input type="color" value={rgb ? hex : "#000000"} onChange={(e) => setHex(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label="Pick a color" />
        </label>
        <div className="space-y-2">
          <input value={hex} onChange={(e) => setHex(e.target.value)} aria-label="Hex color" className="h-8 w-40 rounded-md border border-line-strong bg-raised px-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center gap-3">
              <span className="w-10 text-meta text-fg-3">{k}</span>
              <code className="selectable font-mono">{v}</code>
              <button type="button" aria-label={`Copy ${k}`} onClick={() => copy(v)} className="text-fg-3 hover:text-fg">
                <Copy className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
        {rgb && (
          <div className="space-y-2 text-meta">
            <div className="text-fg-3">Contrast (WCAG)</div>
            {(
              [
                ["on white", [255, 255, 255]],
                ["on black", [0, 0, 0]],
              ] as [string, [number, number, number]][]
            ).map(([label, bg]) => {
              const r = contrast(rgb, bg);
              return (
                <div key={label} className="flex items-center gap-2">
                  <span className="rounded px-2 py-1 font-medium" style={{ background: `rgb(${bg.join(",")})`, color: hex }}>
                    Aa
                  </span>
                  <span className="num font-mono">{r.toFixed(2)}:1</span>
                  <span className={r >= 4.5 ? "text-ok" : r >= 3 ? "text-warn" : "text-bad"}>{r >= 4.5 ? "text OK" : r >= 3 ? "large text only" : "too low"}</span>
                  <span className="text-fg-3">{label}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Panel>
  );
}

function Qr() {
  const [text, setText] = useState("https://");
  const [svg, setSvg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      if (!text) return setSvg(null);
      api
        .qr(text)
        .then((s) => {
          setSvg(s);
          setErr(null);
        })
        .catch((e) => setErr(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <Panel>
      <div className="flex flex-wrap gap-6">
        <div className="min-w-72 flex-1">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} aria-label="Text for the QR code" placeholder="A link, Wi-Fi details or any text" className="w-full rounded-md border border-line-strong bg-raised p-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
          <p className="mt-1 text-meta text-fg-3">Wi-Fi format: WIFI:T:WPA;S:network-name;P:password;;</p>
          {err && <p className="text-meta text-bad">{err}</p>}
        </div>
        <div className="flex flex-col items-center gap-2">
          <div className="grid size-56 place-items-center rounded-md bg-white p-2">{svg ? <img alt="QR code" className="size-full" src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} /> : null}</div>
          <Button disabled={!svg} onClick={() => svg && exportText("qr-code.svg", svg)}>
            <Download /> Save SVG
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function Notes() {
  const { data, refresh } = usePoll(api.notes, { interval: null });
  const [sel, setSel] = useState<number | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saved, setSaved] = useState(true);
  const timer = useRef<number | undefined>(undefined);
  const note = data?.find((n) => n.id === sel);
  useEffect(() => {
    if (note) {
      setTitle(note.title);
      setBody(note.body);
      setSaved(true);
    }
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps
  // Save automatically a moment after typing stops.
  const edit = (t: string, b: string) => {
    setTitle(t);
    setBody(b);
    setSaved(false);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (sel != null) api.saveNote(sel, t, b).then(() => (setSaved(true), refresh()));
    }, 600);
  };
  return (
    <div className="flex h-[65vh] gap-4">
      <div className="flex w-64 shrink-0 flex-col rounded-md border border-line bg-surface">
        <div className="border-b border-line p-2">
          <Button className="w-full justify-center" onClick={() => api.saveNote(null, "Untitled", "").then((id) => { refresh(); setSel(id); })}>
            <Plus /> New note
          </Button>
        </div>
        <ul className="flex-1 overflow-y-auto">
          {!data && <li className="p-3"><Skeleton count={4} /></li>}
          {data?.map((n) => (
            <li key={n.id}>
              <button type="button" onClick={() => setSel(n.id)} className={cx("w-full px-3 py-2 text-left", sel === n.id ? "bg-accent/14" : "hover:bg-hover")}>
                <div className="truncate font-medium">{n.title || "Untitled"}</div>
                <div className="truncate text-meta text-fg-3">{timeAgo(n.updated)} · {n.body.slice(0, 40)}</div>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {note ? (
        <div className="flex min-w-0 flex-1 flex-col rounded-md border border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line px-3">
            <input value={title} onChange={(e) => edit(e.target.value, body)} aria-label="Title" className="h-11 flex-1 bg-transparent text-title font-semibold focus-visible:outline-none" />
            <span className="text-meta text-fg-3">{saved ? `Saved ${fmtDate(note.updated)}` : "Saving…"}</span>
            <button type="button" aria-label="Delete note" onClick={() => api.deleteNote(note.id).then(() => { setSel(null); refresh(); })} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
              <Trash2 className="size-4" />
            </button>
          </div>
          <textarea value={body} onChange={(e) => edit(title, e.target.value)} aria-label="Note" className="selectable min-h-0 flex-1 resize-none bg-transparent p-3 font-mono focus-visible:outline-none" placeholder="Write here. Notes are stored only on this computer." />
        </div>
      ) : (
        <div className="grid flex-1 place-items-center rounded-md border border-dashed border-line text-fg-3">Select or create a note.</div>
      )}
    </div>
  );
}

// Focus timer state lives outside React so it keeps running when you switch pages.
const timerState = { phase: "work" as "work" | "break", left: 25 * 60, running: false, work: 25, rest: 5, rounds: 0, focus: false };
const timerListeners = new Set<() => void>();
let timerSnap = { ...timerState };
const timerEmit = () => {
  timerSnap = { ...timerState };
  timerListeners.forEach((l) => l());
};
setInterval(() => {
  if (!timerState.running) return;
  timerState.left -= 1;
  if (timerState.left <= 0) {
    const done = timerState.phase;
    if (done === "work") timerState.rounds += 1;
    timerState.phase = done === "work" ? "break" : "work";
    timerState.left = (timerState.phase === "work" ? timerState.work : timerState.rest) * 60;
    api.notify(done === "work" ? "Time for a break" : "Back to work", done === "work" ? `${timerState.rest} minute break. ${timerState.rounds} rounds done.` : `${timerState.work} minutes of focus.`).catch(() => {});
    if (timerState.focus) api.focusToggle(timerState.phase === "work").catch(() => {});
  }
  timerEmit();
}, 1000);

function Timer() {
  const t = useSyncExternalStore(
    (l) => {
      timerListeners.add(l);
      return () => timerListeners.delete(l);
    },
    () => timerSnap,
  );
  const focus = usePoll(api.focusStatus, { interval: 5000 });
  const mm = String(Math.floor(t.left / 60)).padStart(2, "0");
  const ss = String(t.left % 60).padStart(2, "0");
  const set = (patch: Partial<typeof timerState>) => {
    Object.assign(timerState, patch);
    timerEmit();
  };
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title={t.phase === "work" ? "Focus" : "Break"} meta={`${t.rounds} rounds completed`}>
        <div className="num font-mono text-6xl leading-none font-medium tracking-tight">
          {mm}:{ss}
        </div>
        <div className="mt-4 flex gap-2">
          <Button
            variant="primary"
            onClick={() => {
              set({ running: !t.running });
              if (!t.running && t.focus && t.phase === "work") api.focusToggle(true).catch(() => {});
            }}
          >
            {t.running ? <Pause /> : <Play />} {t.running ? "Pause" : "Start"}
          </Button>
          <Button onClick={() => set({ running: false, phase: "work", left: t.work * 60 })}>
            <RotateCcw /> Reset
          </Button>
        </div>
        <div className="mt-4 flex items-center gap-3 text-meta text-fg-2">
          Work
          <input type="number" min={1} max={120} value={t.work} onChange={(e) => set({ work: Math.max(1, Number(e.target.value)), ...(t.phase === "work" && !t.running ? { left: Math.max(1, Number(e.target.value)) * 60 } : {}) })} className="h-8 w-16 rounded-md border border-line-strong bg-raised px-2" />
          min · Break
          <input type="number" min={1} max={60} value={t.rest} onChange={(e) => set({ rest: Math.max(1, Number(e.target.value)) })} className="h-8 w-16 rounded-md border border-line-strong bg-raised px-2" />
          min
        </div>
      </Panel>
      <Panel title="Focus mode" meta="desktop do-not-disturb">
        {focus.data == null ? (
          <Empty>Do not disturb can be switched from Deck on XFCE and GNOME.</Empty>
        ) : (
          <div className="space-y-3">
            <label className="flex items-center gap-3">
              <Toggle label="Do not disturb" checked={focus.data} onChange={(v) => api.focusToggle(v).then(focus.refresh)} />
              Do not disturb {focus.data ? "is on: notifications are hidden" : "is off"}
            </label>
            <label className="flex items-center gap-3 text-fg-2">
              <Toggle label="Turn on during focus" checked={t.focus} onChange={(v) => set({ focus: v })} />
              Turn it on automatically during focus periods
            </label>
          </div>
        )}
      </Panel>
    </div>
  );
}

function Workspaces() {
  const { data, error, refresh } = usePoll(api.workspaces, { interval: 3000 });
  if (error) return <Notice>{error.includes("wmctrl") ? "Workspace overview needs wmctrl: sudo apt install wmctrl" : error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={4} />;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {data.map((w) => (
        <Panel key={w.index} title={`${w.index + 1}. ${w.name}`} meta={w.current ? "current" : undefined} actions={!w.current && <Button className="h-7" onClick={() => api.switchWorkspace(w.index, null).then(refresh)}>Switch</Button>}>
          {w.windows.length === 0 ? (
            <Empty>No windows.</Empty>
          ) : (
            <ul className="space-y-1">
              {w.windows.map(([id, title]) => (
                <li key={id}>
                  <button type="button" onClick={() => api.switchWorkspace(null, id).then(refresh)} className="w-full truncate rounded px-2 py-1 text-left hover:bg-hover">
                    {title || id}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ))}
    </div>
  );
}

function Recent() {
  const { data } = usePoll(api.recentFiles, { interval: null });
  if (!data) return <Skeleton count={8} />;
  if (!data.length) return <Empty>No recently used files are recorded.</Empty>;
  return (
    <ul className="divide-y divide-line-soft rounded-md border border-line bg-surface">
      {data.map(([p, at]) => (
        <li key={p}>
          <button type="button" onClick={() => api.open(p)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover">
            <span className="flex-1 truncate">{p.split("/").pop()}</span>
            <span className="max-w-96 truncate font-mono text-meta text-fg-3">{p.slice(0, p.lastIndexOf("/"))}</span>
            <span className="w-24 text-right text-meta text-fg-3">{timeAgo(at)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

