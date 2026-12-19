import { useEffect, useMemo, useRef, useState } from "react";
import { useRouteParams } from "../../hooks/useRoute";
import { Download, Pause, Play, RefreshCw } from "lucide-react";
import { api, errorMessage, exportText } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, Skeleton } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { NoMatches, SearchField } from "../../components/Filters";
import { Select } from "../../components/Select";
import { bytes, fmtDate } from "../../utils/format";
import type { LogEntry, LogQuery } from "../../types/system";

const PRIO = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"];
const PRIO_CLS = (p: number) => (p <= 3 ? "text-bad" : p === 4 ? "text-warn" : p === 5 ? "text-fg" : "text-fg-2");
const timeFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function Logs() {
  const [tab, setTab] = useState<"journal" | "files">("journal");
  // Opened from another page: #/logs?unit=nginx.service&grep=error.
  const [seed, setSeed] = useState({ unit: "", grep: "", n: 0 });
  useRouteParams((p) => {
    setTab("journal");
    setSeed((s) => ({ unit: p.unit ?? "", grep: p.grep ?? "", n: s.n + 1 }));
  });
  return (
    <div className="flex h-full min-h-0 flex-col px-6 pt-5">
      <h1 className="mb-1 text-page font-semibold">Logs</h1>
      <p className="mb-3 text-fg-2">The systemd journal and readable log files. Some entries need the adm or systemd-journal group.</p>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "journal", label: "Journal" }, { id: "files", label: "Log files" }]} />
      {tab === "journal" ? <Journal key={seed.n} initialUnit={seed.unit} initialGrep={seed.grep} /> : <Files />}
    </div>
  );
}

function Journal({ initialUnit = "", initialGrep = "" }: { initialUnit?: string; initialGrep?: string }) {
  const [source, setSource] = useState<LogQuery["source"]>("all");
  const [priority, setPriority] = useState(6);
  const [boot, setBoot] = useState<number | "any">(0);
  const [since, setSince] = useState("");
  const [unit, setUnit] = useState(initialUnit);
  const [grep, setGrep] = useState(initialGrep);
  // The typed filters, a moment after typing stops, so each keystroke doesn't run journalctl.
  const [applied, setApplied] = useState({ unit: initialUnit, grep: initialGrep });
  useEffect(() => {
    const next = { unit: unit.trim(), grep: grep.trim() };
    const t = window.setTimeout(() => setApplied((a) => (a.unit === next.unit && a.grep === next.grep ? a : next)), 350);
    return () => window.clearTimeout(t);
  }, [unit, grep]);
  const reset = () => {
    setSource("all");
    setPriority(6);
    setBoot(0);
    setSince("");
    setUnit("");
    setGrep("");
  };
  const filtered = source !== "all" || priority !== 6 || boot !== 0 || since !== "" || unit !== "" || grep !== "";
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [live, setLive] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const boots = usePoll(api.boots, { interval: null });
  const bottom = useRef<HTMLDivElement>(null);

  const query: LogQuery = useMemo(() => ({ source, priority, boot: boot === "any" ? undefined : boot, since: since || undefined, unit: applied.unit || undefined, grep: applied.grep || undefined, limit: 2000 }), [source, priority, boot, since, applied]);

  useEffect(() => {
    if (live) return;
    setLoading(true);
    setError(null);
    api
      .logs(query)
      .then(setEntries)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
  }, [query, live]);

  // Live mode: stream new entries and keep the view scrolled to the end.
  useEffect(() => {
    if (!live) return;
    let un: (() => void) | undefined;
    api.onLogLines((lines) => setEntries((e) => [...(e ?? []), ...lines].slice(-5000))).then((u) => (un = u));
    api.logsFollow(query).catch((e) => setError(errorMessage(e)));
    return () => {
      un?.();
      api.logsStop().catch(() => {});
    };
  }, [live, query]);
  useEffect(() => {
    if (live) bottom.current?.scrollIntoView({ block: "end" });
  }, [entries, live]);

  const counts = useMemo(() => {
    const c = { err: 0, warn: 0 };
    for (const e of entries ?? []) {
      if (e.priority <= 3) c.err++;
      else if (e.priority === 4) c.warn++;
    }
    return c;
  }, [entries]);

  const save = () =>
    exportText(`deck-logs-${new Date().toISOString().slice(0, 16).replace(/:/g, "-")}.txt`, (entries ?? []).map((e) => `${new Date(e.at).toISOString()} ${PRIO[e.priority]} ${e.identifier ?? ""}${e.pid ? `[${e.pid}]` : ""}: ${e.message}`).join("\n") + "\n")
      .then((p) => p && setMsg(`Saved ${p}`))
      .catch((e) => setMsg(errorMessage(e)));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select label="Source" value={source} onChange={setSource} options={[{ value: "all", label: "All system logs" }, { value: "kernel", label: "Kernel" }, { value: "auth", label: "Authentication" }, { value: "user", label: "Your session" }]} />
        <Select label="Severity" value={priority} onChange={setPriority} options={[{ value: 3, label: "Errors and worse" }, { value: 4, label: "Warnings and worse" }, { value: 5, label: "Notices and worse" }, { value: 6, label: "Info and worse" }, { value: 7, label: "Everything (debug)" }]} />
        <Select
          label="Boot"
          value={boot}
          onChange={setBoot}
          options={[
            { value: "any" as const, label: "All boots" },
            ...(boots.data ?? [{ index: 0, first: Date.now(), last: Date.now() }]).map((b) => ({ value: b.index, label: b.index === 0 ? "This boot" : b.index === -1 ? "Previous boot" : `Boot ${b.index}`, hint: `${fmtDate(b.first)} – ${fmtDate(b.last)}` })),
          ]}
        />
        <Select label="Time" value={since} onChange={setSince} options={[{ value: "", label: "Any time" }, { value: "-1h", label: "Last hour" }, { value: "today", label: "Today" }, { value: "-24h", label: "Last 24 hours" }, { value: "-7d", label: "Last 7 days" }]} />
        <SearchField value={unit} onChange={setUnit} placeholder="Unit, e.g. ssh.service" hotkey={false} className="w-52" />
        <SearchField value={grep} onChange={setGrep} placeholder="Filter messages" className="w-60" />
        {filtered && (
          <Button variant="ghost" onClick={reset}>
            Clear filters
          </Button>
        )}
        <span className="ml-auto flex items-center gap-2">
          <Button variant={live ? "primary" : "default"} onClick={() => setLive((l) => !l)} title="Stream new entries as they are written">
            {live ? <Pause /> : <Play />} {live ? "Live" : "Go live"}
          </Button>
          {!live && (
            <Button variant="ghost" onClick={() => setApplied((a) => ({ ...a }))}>
              <RefreshCw />
            </Button>
          )}
          <Button variant="ghost" disabled={!entries?.length} onClick={save}>
            <Download /> Export
          </Button>
        </span>
      </div>
      {msg && (
        <div className="mb-2">
          <Notice>{msg}</Notice>
        </div>
      )}
      {error && (
        <div className="mb-2">
          <Notice tone="warn">{error}</Notice>
        </div>
      )}
      <div className="num mb-1 flex gap-4 text-meta text-fg-3">
        <span role="status">{loading ? "Loading…" : `${(entries?.length ?? 0).toLocaleString()} entries`}{!loading && entries?.length === 2000 && !live ? ", the newest" : ""}</span>
        {counts.err > 0 && <span className="text-bad">{counts.err} errors</span>}
        {counts.warn > 0 && <span className="text-warn">{counts.warn} warnings</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-line bg-surface">
        {loading && !entries ? (
          <div className="p-4">
            <Skeleton count={14} />
          </div>
        ) : entries?.length === 0 ? (
          <div className="p-4">
            {filtered ? <NoMatches noun="entries" onClear={reset} /> : <Empty>The journal has no entries from this boot that Deck can read.</Empty>}
          </div>
        ) : (
          <table className="w-full font-mono text-meta">
            <tbody>
              {entries?.map((e, i) => (
                <tr key={i} className="align-top hover:bg-hover">
                  <td className="w-36 py-0.5 pl-3 whitespace-nowrap text-fg-3">{timeFmt.format(e.at)}</td>
                  <td className={cx("w-16 font-medium", PRIO_CLS(e.priority))}>{PRIO[e.priority]}</td>
                  <td className="w-44 max-w-44 truncate pr-2 text-fg-2" title={e.unit ?? undefined}>
                    {e.identifier ?? e.unit}
                  </td>
                  <td className={cx("selectable pr-3 break-all whitespace-pre-wrap", PRIO_CLS(e.priority))}>{e.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div ref={bottom} />
      </div>
      <div className="h-6" />
    </div>
  );
}

function Files() {
  const { data, error } = usePoll(api.logFiles, { interval: null });
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!sel) return;
    setText(null);
    api
      .logTail(sel, 1000)
      .then(setText)
      .catch((e) => setText(errorMessage(e)));
  }, [sel]);
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div className="flex min-h-0 flex-1 gap-4 pb-6">
      <ul className="w-80 shrink-0 overflow-y-auto rounded-lg border border-line bg-surface">
        {!data && (
          <li className="p-3">
            <Skeleton count={10} />
          </li>
        )}
        {data?.map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => setSel(f.path)} className={cx("w-full px-3 py-1.5 text-left", sel === f.path ? "bg-accent/14" : "hover:bg-hover")}>
              <div className="truncate font-mono text-meta">{f.path.replace(/^\/var\/log\//, "")}</div>
              <div className="num text-meta text-fg-3">
                {bytes(f.size)} · {fmtDate(f.modified)}
              </div>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 flex-1 overflow-auto rounded-lg border border-line bg-surface p-3">
        {!sel ? <Empty>Pick a log file. Deck shows its last 1,000 lines.</Empty> : text == null ? <Skeleton count={14} /> : <pre className="selectable font-mono text-meta whitespace-pre-wrap text-fg-2">{text}</pre>}
      </div>
    </div>
  );
}
