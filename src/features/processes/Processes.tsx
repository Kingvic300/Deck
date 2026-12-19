import { useEffect, useMemo, useRef, useState } from "react";
import { useRouteParams } from "../../hooks/useRoute";
import { ChevronDown, ChevronRight, ListTree, Pause, Play, Skull, Square, User, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useEnvironment } from "../../stores/environment";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Notice, Skeleton } from "../../components/ui";
import { FilterChip, NoMatches, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { ConfirmDialog } from "../../components/dialog";
import { Select } from "../../components/Select";
import { bytes, duration, percent, rate } from "../../utils/format";
import type { ProcessDetails, ProcessRow } from "../../types/system";
import { Spark } from "../dashboard/charts";

type SortKey = "name" | "pid" | "user" | "cpu" | "memory" | "threads";
const COLS: { key: SortKey; label: string; right?: boolean; w?: string }[] = [
  { key: "name", label: "Name" },
  { key: "cpu", label: "CPU", right: true, w: "w-36" },
  { key: "memory", label: "Memory", right: true, w: "w-36" },
  { key: "threads", label: "Threads", right: true, w: "w-20" },
  { key: "user", label: "User", w: "w-32 pl-5" },
  { key: "pid", label: "PID", right: true, w: "w-20" },
];

/** The arguments after the program, so the name column says what each process is doing. */
function args(p: ProcessRow): string {
  const c = p.command.trim();
  if (!c) return "";
  const [first, ...rest] = c.split(/\s+/);
  const base = first.split("/").pop() ?? first;
  // A path that adds nothing beyond the name is noise; keep it only when it says more. Two
  // arguments say what it is (a script, a profile, a --type); the rest is in the tooltip.
  if (!rest.length) return base === p.name ? "" : c;
  return rest.slice(0, 2).map((a) => (a.length > 48 ? `${a.slice(0, 47)}…` : a)).join(" ");
}

/** A value with a thin bar under it: how much of the machine this process takes. */
function BarCell({ text, value, warn }: { text: string; value: number; warn?: boolean }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <td className="pl-4 text-right">
      <div className={cx("font-mono", warn ? "text-warn" : v < 0.05 ? "text-fg-3" : "text-fg")}>{text}</div>
      {v >= 0.5 && (
        <div className="mt-0.5 flex h-0.5 justify-end">
          <div className={cx("h-full rounded-full", warn ? "bg-warn" : "bg-accent/60")} style={{ width: `${Math.max(3, v)}%` }} />
        </div>
      )}
    </td>
  );
}

export default function Processes() {
  const { env } = useEnvironment();
  const metrics = useMetrics();
  const { data, error, refresh } = usePoll(api.processes, { interval: 3000 });
  const [query, setQuery] = useState("");
  const [mine, setMine] = useState(false);
  const [tree, setTree] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "cpu", dir: -1 });
  const [sel, setSel] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<ProcessRow | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  // Opened from another page: #/processes?pid=123 or ?q=nginx.
  useRouteParams((p) => {
    if (p.pid) {
      setQuery(p.pid);
      setSel(Number(p.pid));
    } else if (p.q != null) setQuery(p.q);
  });
  // Per-process history while the page is open.
  const hist = useRef(new Map<number, { cpu: number; mem: number }[]>());

  const rows = data ?? [];
  useEffect(() => {
    if (!data) return;
    const alive = new Set(data.map((p) => p.pid));
    for (const pid of hist.current.keys()) if (!alive.has(pid)) hist.current.delete(pid);
    for (const p of data) {
      const h = hist.current.get(p.pid) ?? [];
      if (h.length >= 60) h.shift();
      h.push({ cpu: p.cpu, mem: p.memory });
      hist.current.set(p.pid, h);
    }
  }, [data]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const text = matcher(q);
    const me = env?.username;
    const match = (p: ProcessRow) => (text(p.name, p.command) || String(p.pid) === q) && (!mine || p.user === me);
    const cmp = (a: ProcessRow, b: ProcessRow) => {
      const k = sort.key;
      const r = typeof a[k] === "string" ? String(a[k]).localeCompare(String(b[k])) : (a[k] as number) - (b[k] as number);
      return r * sort.dir || a.pid - b.pid;
    };
    if (!tree || q) return rows.filter(match).sort(cmp).map((p) => ({ p, depth: 0, kids: 0 }));
    // Tree: children under parents, in the current sort order within each level.
    const byParent = new Map<number, ProcessRow[]>();
    const pids = new Set(rows.map((r) => r.pid));
    for (const r of rows) {
      const parent = r.ppid != null && pids.has(r.ppid) ? r.ppid : 0;
      byParent.set(parent, [...(byParent.get(parent) ?? []), r]);
    }
    const out: { p: ProcessRow; depth: number; kids: number }[] = [];
    const walk = (parent: number, depth: number) => {
      for (const p of (byParent.get(parent) ?? []).sort(cmp)) {
        const kids = byParent.get(p.pid)?.length ?? 0;
        if (match(p)) out.push({ p, depth, kids });
        if (!collapsed.has(p.pid)) walk(p.pid, depth + 1);
      }
    };
    walk(0, 0);
    return out;
  }, [rows, query, mine, tree, collapsed, sort, env?.username]);

  const selected = rows.find((r) => r.pid === sel) ?? null;
  const totalCpu = rows.reduce((s, r) => s + r.cpu, 0);
  const ncpu = metrics?.cpu.cores.length || 1;
  const ram = metrics?.memory.total || 0;
  const busiest = rows.reduce<ProcessRow | null>((b, r) => (!b || r.cpu > b.cpu ? r : b), null);
  const hungriest = rows.reduce<ProcessRow | null>((b, r) => (!b || r.memory > b.memory ? r : b), null);
  const running = rows.filter((r) => r.status === "Runnable").length;

  const send = async (p: ProcessRow, signal: "TERM" | "KILL" | "STOP" | "CONT") => {
    try {
      await api.signal(p.pid, signal, p.name);
      const words = { TERM: "Asked to end", KILL: "Killed", STOP: "Paused", CONT: "Resumed" };
      setMsg({ tone: "info", text: `${words[signal]} ${p.name} (${p.pid}).` });
      refresh();
    } catch (e) {
      setMsg({ tone: "warn", text: errorMessage(e) });
    }
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* What the machine is doing, before the list of who is doing it. */}
        <div className="grid shrink-0 grid-cols-2 border-b border-line md:grid-cols-4">
          <Summary label="Processes" value={String(rows.length)} hint={`${running} running now`} />
          <Summary label="CPU in use" value={percent(totalCpu / ncpu)} hint={`${ncpu} threads`} warn={totalCpu / ncpu > 85} />
          <Summary label="Memory in use" value={metrics ? bytes(metrics.memory.used) : "—"} hint={ram && metrics ? `${percent((metrics.memory.used / ram) * 100)} of ${bytes(ram)}` : undefined} warn={!!ram && !!metrics && metrics.memory.used / ram > 0.9} />
          <Summary
            label="Busiest"
            value={busiest ? busiest.name : "—"}
            hint={busiest && hungriest ? `${percent(busiest.cpu / ncpu, 1)} CPU · most memory: ${hungriest.name}` : undefined}
            onClick={busiest ? () => setSel(busiest.pid) : undefined}
          />
        </div>
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
          <SearchField value={query} onChange={setQuery} placeholder="Filter by name, command or PID" />
          <FilterChip pressed={mine} onChange={setMine}>
            <User /> My processes
          </FilterChip>
          <FilterChip pressed={tree} onChange={setTree}>
            <ListTree /> Tree
          </FilterChip>
          <span className="num ml-auto text-meta text-fg-3">{visible.length === rows.length ? `${rows.length} processes` : `${visible.length} of ${rows.length} processes`}</span>
        </div>
        {error && (
          <div className="p-3">
            <Notice tone="warn">{error}</Notice>
          </div>
        )}
        {msg && (
          <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-fg-2">
            <span className={cx("flex-1", msg.tone === "warn" && "text-bad")}>{msg.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setMsg(null)} className="text-fg-3 hover:text-fg">
              <X className="size-4" />
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {!data && !error && (
            <div className="px-4">
              <Skeleton count={16} />
            </div>
          )}
          <table className="num w-full border-separate border-spacing-0">
            <thead className="sticky top-0 z-10 bg-bg text-meta text-fg-3">
              <tr>
                {COLS.map((c) => (
                  <th key={c.key} className={cx("border-b border-line py-2 font-normal first:pl-4 last:pr-4", c.w, c.right ? "text-right" : "text-left", sort.key === c.key && "text-fg-2")}>
                    <button
                      type="button"
                      onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (-s.dir as 1 | -1) : c.key === "name" || c.key === "user" ? 1 : -1 }))}
                      className={cx("hover:text-fg", c.right && "ml-auto block")}
                    >
                      {c.label} {sort.key === c.key && (sort.dir === 1 ? "↑" : "↓")}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ p, depth, kids }) => (
                <tr key={p.pid} onClick={() => setSel(p.pid)} className={cx("group cursor-default", sel === p.pid ? "bg-accent/12" : "hover:bg-hover")}>
                  <td className="relative max-w-0 py-1.5 pl-4">
                    {sel === p.pid && <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-accent" />}
                    <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 16 }}>
                      {tree && !query && (kids ? (
                        <button
                          type="button"
                          aria-label={collapsed.has(p.pid) ? "Expand" : "Collapse"}
                          onClick={(e) => {
                            e.stopPropagation();
                            const n = new Set(collapsed);
                            if (n.has(p.pid)) n.delete(p.pid);
                            else n.add(p.pid);
                            setCollapsed(n);
                          }}
                          className="shrink-0 text-fg-3 hover:text-fg"
                        >
                          {collapsed.has(p.pid) ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                        </button>
                      ) : (
                        <span className="w-3.5 shrink-0" />
                      ))}
                      <span className={cx("size-1.5 shrink-0 rounded-full", p.status === "Runnable" ? "bg-ok" : p.status === "Stopped" ? "bg-warn" : p.status === "Zombie" ? "bg-bad" : "bg-line-strong")} title={p.status} />
                      <span className={cx("shrink-0 font-medium", p.status === "Zombie" && "text-fg-3")}>{p.name}</span>
                      {p.status === "Stopped" && <span className="shrink-0 rounded bg-warn/12 px-1 text-meta text-warn">paused</span>}
                      {p.status === "Zombie" && <span className="shrink-0 rounded bg-raised px-1 text-meta text-fg-3">zombie</span>}
                      {!p.command.trim() ? (
                        <span className="shrink-0 rounded bg-raised px-1 text-meta text-fg-3">kernel</span>
                      ) : (
                        <span className="min-w-0 truncate text-meta text-fg-3/80" title={p.command}>
                          {args(p)}
                        </span>
                      )}
                    </span>
                  </td>
                  <BarCell text={percent(p.cpu / ncpu, 1)} value={p.cpu / ncpu} warn={p.cpu / ncpu > 50} />
                  <BarCell text={bytes(p.memory)} value={ram ? (p.memory / ram) * 100 : 0} />
                  <td className="text-right font-mono text-fg-2">{p.threads}</td>
                  <td className={cx("truncate pl-5", p.user === "root" ? "text-fg-3" : "text-fg-2")}>{p.user}</td>
                  <td className="pr-4 text-right font-mono text-meta text-fg-3">{p.pid}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && !visible.length && (
            <div className="px-4">
              <NoMatches query={query} noun="processes" onClear={() => { setQuery(""); setMine(false); }} />
            </div>
          )}
        </div>
      </div>

      {selected && <ProcessPanel p={selected} ncpu={ncpu} history={hist.current.get(selected.pid) ?? []} onClose={() => setSel(null)} onSignal={send} onKill={() => setConfirm(selected)} onMsg={setMsg} />}

      {confirm && (
        <ConfirmDialog
          title={`Force kill ${confirm.name}?`}
          body={
            <>
              SIGKILL stops <b>{confirm.name}</b> (PID {confirm.pid}) immediately. It cannot save its work or clean up. Try <b>End</b> (SIGTERM) first unless the process is stuck.
            </>
          }
          confirm="Kill"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() => send(confirm, "KILL")}
        />
      )}
    </div>
  );
}

function Summary({ label, value, hint, warn, onClick }: { label: string; value: string; hint?: string; warn?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <div className="text-meta text-fg-3">{label}</div>
      <div className={cx("num truncate text-title font-semibold", warn && "text-warn")}>{value}</div>
      {hint && <div className="num truncate text-meta text-fg-3">{hint}</div>}
    </>
  );
  const cls = "min-w-0 border-line px-4 py-2.5 text-left md:border-r md:last:border-r-0";
  return onClick ? (
    <button type="button" onClick={onClick} title="Show details" className={cx(cls, "hover:bg-hover")}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function ProcessPanel({
  p,
  ncpu,
  history,
  onClose,
  onSignal,
  onKill,
  onMsg,
}: {
  p: ProcessRow;
  ncpu: number;
  history: { cpu: number; mem: number }[];
  onClose: () => void;
  onSignal: (p: ProcessRow, s: "TERM" | "STOP" | "CONT") => void;
  onKill: () => void;
  onMsg: (m: { tone: "info" | "warn"; text: string }) => void;
}) {
  const { data: d } = usePoll<ProcessDetails>(() => api.processDetails(p.pid), { interval: 5000, deps: [p.pid] });
  const [nice, setNice] = useState<string>("");
  const started = p.startTime ? Date.now() / 1000 - p.startTime : null;

  return (
    <aside className="flex w-104 shrink-0 flex-col overflow-y-auto border-l border-line p-4">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-title font-semibold">{p.name}</h2>
          <p className="num text-meta text-fg-3">
            PID {p.pid} · parent {p.ppid ?? "—"} · {p.user} · {p.status}
            {started != null && ` · running ${duration(started)}`}
          </p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        <Button onClick={() => onSignal(p, "TERM")} title="SIGTERM: ask the process to exit cleanly">
          <Square /> End
        </Button>
        {p.status === "Stopped" ? (
          <Button onClick={() => onSignal(p, "CONT")} title="SIGCONT">
            <Play /> Resume
          </Button>
        ) : (
          <Button onClick={() => onSignal(p, "STOP")} title="SIGSTOP: freeze until resumed">
            <Pause /> Pause
          </Button>
        )}
        <Button onClick={onKill} title="SIGKILL: stop immediately" className="text-bad">
          <Skull /> Kill
        </Button>
      </div>

      <div className="mb-4 space-y-3">
        <div>
          <div className="num mb-1 flex justify-between text-meta">
            <span className="text-fg-3">CPU</span>
            <span className="font-mono">{percent(p.cpu / ncpu, 1)}</span>
          </div>
          <Spark data={history.map((h) => ({ v: h.cpu / ncpu }))} keys={[{ key: "v", color: "var(--accent)" }]} span="since opened" scale={`0–${Math.max(1, Math.ceil(Math.max(...history.map((h) => h.cpu / ncpu))))}%`} height={40} />
        </div>
        <div>
          <div className="num mb-1 flex justify-between text-meta">
            <span className="text-fg-3">Memory (resident)</span>
            <span className="font-mono">{bytes(p.memory)}</span>
          </div>
          <Spark data={history.map((h) => ({ v: h.mem }))} keys={[{ key: "v", color: "var(--chart-2)" }]} span="since opened" scale={`peak ${bytes(Math.max(0, ...history.map((h) => h.mem)))}`} height={40} />
        </div>
        <div className="num flex justify-between text-meta">
          <span className="text-fg-3">Disk I/O this interval</span>
          <span className="font-mono">
            read {rate(p.readBps)} · write {rate(p.writeBps)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-meta">
          <span className="text-fg-3">Priority (nice {p.nice ?? "?"})</span>
          <span className="flex items-center gap-1.5">
            <Select
              size="sm"
              label="New nice value"
              placeholder="Change…"
              value={nice === "" ? null : nice}
              onChange={setNice}
              options={[-10, -5, 0, 5, 10, 19].map((v) => ({ value: String(v), label: String(v), hint: v < 0 ? "Higher, asks for password" : v === 19 ? "Lowest" : v === 0 ? "Default" : undefined }))}
            />
            <Button
              className="h-7"
              disabled={nice === ""}
              onClick={() =>
                api
                  .renice(p.pid, Number(nice))
                  .then(() => onMsg({ tone: "info", text: `Priority of ${p.name} set to ${nice}.` }))
                  .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
              }
            >
              Apply
            </Button>
          </span>
        </div>
      </div>

      {d && (
        <div className="space-y-4 text-meta">
          <Field label="Command line" value={d.cmdline.join(" ") || "(kernel thread)"} />
          {d.exe && <Field label="Executable" value={d.exe} />}
          {d.cwd && <Field label="Working directory" value={d.cwd} />}
          {d.cgroup && <Field label="Control group" value={d.cgroup} />}
          {d.oomScore != null && <Field label="OOM score" value={String(d.oomScore)} />}
          {d.restricted && <p className="text-fg-3">Open files and connections of another user’s process are hidden without root.</p>}
          {d.sockets.length > 0 && (
            <div>
              <div className="mb-1 text-fg-3">Network connections</div>
              <ul className="space-y-0.5 font-mono">
                {d.sockets.map((s) => (
                  <li key={s.inode} className="selectable break-all">
                    {s.protocol} {s.localAddress}:{s.localPort}
                    {s.state !== "LISTEN" ? ` → ${s.remoteAddress}:${s.remotePort}` : ""} <span className="text-fg-3">{s.state}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {d.openFiles && (
            <div>
              <div className="mb-1 text-fg-3">Open files ({d.openFiles.length})</div>
              <ul className="max-h-64 space-y-0.5 overflow-y-auto font-mono">
                {d.openFiles.map((f) => (
                  <li key={f.fd} className="selectable break-all">
                    <span className="text-fg-3">{f.fd}</span> {f.target}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-fg-3">{label}</div>
      <div className="selectable font-mono break-all">{value}</div>
    </div>
  );
}
