// Every resource as a tile with its live value and sparkline; the chosen one opens below with
// its chart, window average and peak, and figures.
import { useMemo, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button, cx, Notice, PageHeader, Skeleton } from "../../components/ui";
import { errorMessage, exportText } from "../../services/api";
import { useMetrics, useMetricsHistory } from "../../stores/metrics";
import { bytes, duration, mhz, percent, rate, ratio } from "../../utils/format";
import type { Metrics } from "../../types/system";

type Series = { key: string; label: string; color: string; dashed?: boolean };
type Resource = {
  id: string;
  title: string;
  sub: string;
  value: string;
  /** Values per sample for the chart, keyed by series. */
  point: (m: Metrics) => Record<string, number> | null;
  series: Series[];
  max?: number;
  format: (v: number) => string;
  details: (m: Metrics) => [string, ReactNode][];
};

const ACCENT = "var(--accent)";
const SECOND = "var(--chart-2)";
const VIRTUAL = /^(veth|br-|docker|virbr|vnet|cni|flannel|lo$)/;

function resources(m: Metrics): Resource[] {
  const list: Resource[] = [
    {
      id: "cpu",
      title: "CPU",
      sub: m.cpu.model,
      value: percent(m.cpu.usage),
      point: (x) => ({ usage: x.cpu.usage }),
      series: [{ key: "usage", label: "Usage", color: ACCENT }],
      max: 100,
      format: (v) => percent(v),
      details: (x) => [
        ["Usage", percent(x.cpu.usage, 1)],
        ["Threads", x.cpu.cores.length],
        ["Frequency", x.cpu.frequencyMhz ? mhz(x.cpu.frequencyMhz) : "Not reported"],
        ["Governor", x.cpu.governor ?? "Not reported"],
        ["Load average", x.cpu.load.map((l) => l.toFixed(2)).join("  ")],
        ["Temperature", x.cpu.temperature != null ? `${x.cpu.temperature.toFixed(0)} °C` : "No CPU sensor"],
        ["Pressure (PSI)", x.cpu.pressure != null ? `${percent(x.cpu.pressure, 1)} stalled` : "Not available"],
        ["Processes", x.processCount],
        ["Uptime", duration(x.uptime)],
      ],
    },
    {
      id: "memory",
      title: "Memory",
      sub: `${bytes(m.memory.total)} total`,
      value: percent(ratio(m.memory.used, m.memory.total)),
      point: (x) => ({ used: ratio(x.memory.used, x.memory.total), swap: ratio(x.memory.swapUsed, x.memory.swapTotal) }),
      series: [
        { key: "used", label: "RAM", color: ACCENT },
        { key: "swap", label: "Swap", color: SECOND, dashed: true },
      ],
      max: 100,
      format: (v) => percent(v),
      details: (x) => [
        ["Used", bytes(x.memory.used)],
        ["Available", bytes(x.memory.available)],
        ["Cache", bytes(x.memory.cached)],
        ["Buffers", bytes(x.memory.buffers)],
        ["Swap", x.memory.swapTotal ? `${bytes(x.memory.swapUsed)} of ${bytes(x.memory.swapTotal)}` : "None"],
        ["Pressure (PSI)", x.memory.pressure != null ? `${percent(x.memory.pressure, 1)} stalled` : "Not available"],
      ],
    },
  ];
  for (const d of m.disks) {
    list.push({
      id: `disk:${d.name}`,
      title: `Disk ${d.name}`,
      sub: "Read and write",
      value: `${percent(d.busy)} busy`,
      point: (x) => {
        const s = x.disks.find((y) => y.name === d.name);
        return s ? { read: s.readBps, write: s.writeBps } : null;
      },
      series: [
        { key: "read", label: "Read", color: ACCENT },
        { key: "write", label: "Write", color: SECOND, dashed: true },
      ],
      format: rate,
      details: (x) => {
        const s = x.disks.find((y) => y.name === d.name);
        return s
          ? [
              ["Read", rate(s.readBps)],
              ["Write", rate(s.writeBps)],
              ["Busy", percent(s.busy, 1)],
              ["Average latency", s.latencyMs != null ? `${s.latencyMs.toFixed(2)} ms` : "No I/O this interval"],
            ]
          : [];
      },
    });
  }
  for (const n of m.network.filter((x) => !VIRTUAL.test(x.name) && x.rxTotal + x.txTotal > 0)) {
    list.push({
      id: `net:${n.name}`,
      title: n.name,
      sub: "Network",
      value: rate(n.rxBps + n.txBps),
      point: (x) => {
        const s = x.network.find((y) => y.name === n.name);
        return s ? { rx: s.rxBps, tx: s.txBps } : null;
      },
      series: [
        { key: "rx", label: "Download", color: ACCENT },
        { key: "tx", label: "Upload", color: SECOND, dashed: true },
      ],
      format: rate,
      details: (x) => {
        const s = x.network.find((y) => y.name === n.name);
        return s
          ? [
              ["Download", rate(s.rxBps)],
              ["Upload", rate(s.txBps)],
              ["Received since boot", bytes(s.rxTotal)],
              ["Sent since boot", bytes(s.txTotal)],
            ]
          : [];
      },
    });
  }
  m.gpus.forEach((g, i) => {
    const hasBusy = g.busyPercent != null;
    list.push({
      id: `gpu:${i}`,
      title: `GPU ${i}`,
      sub: g.name,
      value: hasBusy ? percent(g.busyPercent!) : g.freqMhz != null ? mhz(g.freqMhz) : "—",
      point: (x): Record<string, number> | null => {
        const s = x.gpus[i];
        if (!s) return null;
        return hasBusy ? { busy: s.busyPercent ?? 0 } : { freq: s.freqMhz ?? 0 };
      },
      series: [hasBusy ? { key: "busy", label: "Busy", color: ACCENT } : { key: "freq", label: "Frequency", color: ACCENT }],
      max: hasBusy ? 100 : (g.maxFreqMhz ?? undefined),
      format: hasBusy ? (v) => percent(v) : (v) => mhz(v),
      details: (x) => {
        const s = x.gpus[i];
        if (!s) return [];
        return [
          ["Name", s.name],
          ["Driver", s.driver ?? "Unknown"],
          ["PCI slot", s.pciSlot ?? "Unknown"],
          ["Busy", s.busyPercent != null ? percent(s.busyPercent) : "Not reported by this driver"],
          ["Frequency", s.freqMhz != null ? `${mhz(s.freqMhz)}${s.maxFreqMhz ? ` of ${mhz(s.maxFreqMhz)}` : ""}` : "Not reported"],
          ["Video memory", s.vramTotal != null ? `${bytes(s.vramUsed ?? 0)} of ${bytes(s.vramTotal)}` : "Shared with system RAM or not reported"],
          ["Temperature", s.temperature != null ? `${s.temperature.toFixed(0)} °C` : "Not reported"],
          ["Power", s.powerWatts != null ? `${s.powerWatts.toFixed(1)} W` : "Not reported"],
        ];
      },
    });
  });
  if (m.temperatures.length) {
    const hottest = Math.max(...m.temperatures.map((t) => t.celsius));
    list.push({
      id: "sensors",
      title: "Temperatures",
      sub: `${m.temperatures.length} sensors`,
      value: `${hottest.toFixed(0)} °C max`,
      point: (x) => (x.temperatures.length ? { max: Math.max(...x.temperatures.map((t) => t.celsius)), cpu: x.cpu.temperature ?? 0 } : null),
      series: [
        { key: "max", label: "Hottest sensor", color: ACCENT },
        { key: "cpu", label: "CPU", color: SECOND, dashed: true },
      ],
      format: (v) => `${v.toFixed(0)} °C`,
      details: (x) => [
        ...x.temperatures.map((t): [string, ReactNode] => [`${t.chip} · ${t.label}`, `${t.celsius.toFixed(0)} °C${t.high ? ` (high ${t.high.toFixed(0)})` : ""}`]),
        ...x.fans.map((f): [string, ReactNode] => [`${f.chip} · ${f.label}`, `${f.rpm} RPM`]),
      ],
    });
  }
  return list;
}

function report(m: Metrics, hist: Metrics[]): string {
  const avg = (f: (x: Metrics) => number) => (hist.length ? hist.reduce((s, x) => s + f(x), 0) / hist.length : 0);
  const peak = (f: (x: Metrics) => number) => Math.max(0, ...hist.map(f));
  const span = hist.length > 1 ? Math.round((hist[hist.length - 1].timestamp - hist[0].timestamp) / 1000) : 0;
  const lines = [
    `Deck monitoring report — ${new Date(m.timestamp).toLocaleString()}`,
    `Window: ${hist.length} samples over ${span} s`,
    "",
    `CPU ${m.cpu.model}, ${m.cpu.cores.length} threads`,
    `  now ${percent(m.cpu.usage, 1)}, average ${percent(avg((x) => x.cpu.usage), 1)}, peak ${percent(peak((x) => x.cpu.usage), 1)}`,
    `  load ${m.cpu.load.join(" ")}, temperature ${m.cpu.temperature ?? "n/a"} °C`,
    `Memory ${bytes(m.memory.used)} of ${bytes(m.memory.total)} (peak ${percent(peak((x) => ratio(x.memory.used, x.memory.total)), 1)}), swap ${bytes(m.memory.swapUsed)} of ${bytes(m.memory.swapTotal)}`,
    ...m.mounts.map((d) => `Filesystem ${d.mountPoint} (${d.fileSystem}): ${bytes(d.available)} free of ${bytes(d.total)}`),
    ...m.disks.map((d) => `Disk ${d.name}: peak read ${rate(peak((x) => x.disks.find((y) => y.name === d.name)?.readBps ?? 0))}, peak write ${rate(peak((x) => x.disks.find((y) => y.name === d.name)?.writeBps ?? 0))}`),
    ...m.network.filter((n) => n.rxTotal + n.txTotal > 0).map((n) => `Network ${n.name}: ${bytes(n.rxTotal)} received, ${bytes(n.txTotal)} sent since boot`),
    ...m.gpus.map((g) => `GPU ${g.name} (${g.driver ?? "unknown driver"})`),
    ...m.temperatures.map((t) => `Sensor ${t.chip}/${t.label}: ${t.celsius} °C`),
    ...m.batteries.map((b) => `Battery ${b.name}: ${b.percent ?? "?"}% ${b.status}, health ${b.healthPercent?.toFixed(0) ?? "?"}%`),
  ];
  return lines.join("\n") + "\n";
}

function Spark({ data, color, id }: { data: { v: number }[]; color: string; id: string }) {
  return (
    <div className="h-10 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide domain={[0, "auto"]} />
          <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.25} fill={`url(#spark-${id})`} isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** "72%" → ["72", "%"], "33.8 KiB/s" → ["33.8", "KiB/s"], "84 °C max" → ["84", "°C max"]. */
function splitValue(v: string): [string, string] {
  const m = /^([\d.,—-]+)\s*(.*)$/.exec(v);
  return m ? [m[1], m[2]] : [v, ""];
}

/** Tone for a reading that deserves attention: busy CPU, full memory, hot sensors. */
function tone(r: Resource, m: Metrics): "warn" | "bad" | undefined {
  const pick = (v: number, w: number, b: number) => (v >= b ? "bad" : v >= w ? "warn" : undefined);
  if (r.id === "cpu") return pick(m.cpu.usage, 85, 97);
  if (r.id === "memory") return pick(ratio(m.memory.used, m.memory.total), 85, 95);
  if (r.id === "sensors") return pick(Math.max(...m.temperatures.map((t) => t.celsius)), 80, 92);
  return undefined;
}
const TONE_TEXT = { warn: "text-warn", bad: "text-bad" } as const;

export default function SystemMonitor() {
  const m = useMetrics();
  const hist = useMetricsHistory();
  const [sel, setSel] = useState("cpu");
  const [msg, setMsg] = useState<string | null>(null);
  const list = useMemo(() => (m ? resources(m) : []), [m]);
  const r = list.find((x) => x.id === sel) ?? list[0];

  const chart = useMemo(() => {
    if (!r) return [];
    const t0 = hist[hist.length - 1]?.timestamp ?? 0;
    return hist.map((h) => ({ t: Math.round((h.timestamp - t0) / 1000), ...(r.point(h) ?? {}) }));
  }, [hist, r]);

  // Average and peak of the main series over the window on screen.
  const stats = useMemo(() => {
    if (!r) return null;
    const key = r.series[0].key;
    const vals = chart.map((p) => (p as Record<string, number>)[key]).filter((v): v is number => typeof v === "number");
    if (!vals.length) return null;
    const span = hist.length > 1 ? Math.round((hist[hist.length - 1].timestamp - hist[0].timestamp) / 1000) : 0;
    return { avg: vals.reduce((a, b) => a + b, 0) / vals.length, peak: Math.max(...vals), span };
  }, [chart, r, hist]);

  if (!m || !r) return <Skeleton variant="page" label="Waiting for the first sample" />;
  const [big, unit] = splitValue(r.value);
  const t = tone(r, m);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="System Monitor"
        subtitle="Live usage and the last few minutes of history. Pick a resource to look closer."
        actions={
          <Button
            onClick={() =>
              exportText(`deck-report-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.txt`, report(m, hist))
                .then((p) => p && setMsg(`Saved ${p}`))
                .catch((e) => setMsg(errorMessage(e)))
            }
          >
            <Download /> Save report
          </Button>
        }
      />
      {msg && <Notice>{msg}</Notice>}

      {/* Every resource at a glance; the chosen one opens below. */}
      <div role="tablist" aria-label="Resources" className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(11rem, 1fr))" }}>
        {list.map((x) => {
          const on = x.id === r.id;
          const [v, u] = splitValue(x.value);
          const xt = tone(x, m);
          const series = x.series[0];
          return (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setSel(x.id)}
              className={cx("group relative overflow-hidden rounded-lg border px-3 pt-2.5 text-left transition-colors", on ? "border-accent/50 bg-surface" : "border-line bg-surface/50 hover:border-line-strong hover:bg-surface")}
            >
              {on && <span className="absolute inset-x-0 top-0 h-0.5 bg-accent" />}
              <div className="flex items-baseline justify-between gap-2">
                <span className={cx("truncate text-meta", on ? "text-fg-2" : "text-fg-3")}>{x.title}</span>
              </div>
              <div className={cx("num mt-0.5 flex items-baseline gap-1 font-mono", xt ? TONE_TEXT[xt] : "text-fg")}>
                <span className="text-title font-medium">{v}</span>
                <span className="truncate text-meta text-fg-3">{u}</span>
              </div>
              <div className="-mx-3 mt-1">
                <Spark id={x.id.replace(/\W/g, "")} data={hist.map((h) => ({ v: x.point(h)?.[series.key] ?? 0 }))} color={on ? ACCENT : "var(--fg-3)"} />
              </div>
            </button>
          );
        })}
      </div>

      <section className="rounded-lg border border-line bg-surface">
        <header className="flex flex-wrap items-end gap-x-8 gap-y-3 border-b border-line-soft px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-title font-semibold">{r.title}</h2>
            <div className="truncate text-meta text-fg-3">{r.sub}</div>
          </div>
          <div className="ml-auto flex items-end gap-8">
            <div className={cx("num flex items-baseline gap-1 font-mono", t ? TONE_TEXT[t] : "text-fg")}>
              <span className="text-readout font-medium tracking-tight">{big}</span>
              <span className="text-body text-fg-2">{unit}</span>
            </div>
            {stats && (
              <>
                <Figure label="Average" value={r.format(stats.avg)} />
                <Figure label="Peak" value={r.format(stats.peak)} />
                <Figure label="Window" value={stats.span ? duration(stats.span) : "—"} />
              </>
            )}
          </div>
        </header>

        <div className="px-5 pt-4">
          <div className="mb-2 flex justify-end gap-4 text-meta text-fg-2">
            {r.series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <svg width="14" height="2" aria-hidden>
                  <line x1="0" y1="1" x2="14" y2="1" stroke={s.color} strokeWidth="2" strokeDasharray={s.dashed ? "3 2" : undefined} />
                </svg>
                {s.label}
              </span>
            ))}
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                <defs>
                  {r.series.map((s) => (
                    <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={s.color} stopOpacity={s.dashed ? 0 : 0.25} />
                      <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid stroke="var(--line-soft)" vertical={false} />
                <XAxis dataKey="t" tickFormatter={(v) => (v === 0 ? "now" : `${v}s`)} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} minTickGap={56} />
                <YAxis domain={[0, r.max ?? "auto"]} tickFormatter={r.format} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} width={64} tickCount={5} />
                <Tooltip
                  cursor={{ stroke: "var(--line-strong)" }}
                  contentStyle={{ background: "var(--raised)", border: "1px solid var(--line-strong)", borderRadius: 6, fontSize: 12 }}
                  labelFormatter={(v) => (v === 0 ? "now" : `${v} s`)}
                  formatter={(v, name) => [r.format(Number(v)), r.series.find((s) => s.key === name)?.label ?? String(name)]}
                />
                {r.series.map((s) => (
                  <Area key={s.key} type="monotone" dataKey={s.key} stroke={s.color} strokeWidth={1.5} strokeDasharray={s.dashed ? "4 3" : undefined} fill={`url(#fill-${s.key})`} isAnimationActive={false} dot={false} />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {r.id === "cpu" && (
          <div className="mx-5 mt-4 border-t border-line-soft pt-4">
            <div className="mb-2 text-meta text-fg-3">Per thread</div>
            <div className="flex h-20 items-end gap-1.5">
              {m.cpu.cores.map((c, i) => (
                <div key={i} className="flex h-full min-w-0 flex-1 flex-col items-center gap-1" title={`Thread ${i}: ${c.toFixed(0)}%`}>
                  <div className="relative w-full flex-1 overflow-hidden rounded-sm bg-raised">
                    <div className={cx("absolute inset-x-0 bottom-0 rounded-sm transition-[height] duration-300", c >= 95 ? "bg-warn" : "bg-accent/70")} style={{ height: `${Math.max(2, c)}%` }} />
                  </div>
                  <span className="num font-mono text-meta text-fg-3">{c.toFixed(0)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <dl className="mt-4 grid border-t border-line-soft" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(13rem, 1fr))" }}>
          {r.details(m).map(([k, v]) => (
            <div key={k} className="min-w-0 border-r border-b border-line-soft px-5 py-3">
              <dt className="truncate text-meta text-fg-3">{k}</dt>
              <dd className="num selectable mt-0.5 truncate">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-meta text-fg-3">{label}</div>
      <div className="num font-mono text-body text-fg-2">{value}</div>
    </div>
  );
}
