// Resource list on the left (each with a live mini chart), detail chart and figures on the right.
import { useMemo, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button, cx, Meter, Notice, PageHeader, Readout, Skeleton } from "../../components/ui";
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

function Mini({ data, color }: { data: { v: number }[]; color: string }) {
  return (
    <div className="h-8 w-20 shrink-0">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 1, right: 0, bottom: 1, left: 0 }}>
          <YAxis hide domain={[0, "auto"]} />
          <Area type="linear" dataKey="v" stroke={color} strokeWidth={1} fill={color} fillOpacity={0.1} isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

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

  if (!m || !r) return <Skeleton variant="page" label="Waiting for the first sample" />;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="System Monitor"
        subtitle="History for the last few minutes. The window grows to 300 samples at your monitoring interval."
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
      <div className="grid min-h-0 grid-cols-1 gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <ul className="space-y-1">
          {list.map((x) => {
            const series = x.series[0];
            const mini = hist.map((h) => ({ v: x.point(h)?.[series.key] ?? 0 }));
            return (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => setSel(x.id)}
                  aria-current={x.id === r.id}
                  className={cx("flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left", x.id === r.id ? "border-line-strong bg-surface" : "border-transparent hover:bg-hover")}
                >
                  <Mini data={mini} color={x.id === r.id ? ACCENT : "var(--fg-3)"} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{x.title}</span>
                    <span className="num block truncate text-meta text-fg-3">{x.value}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        <section className="rounded-lg border border-line bg-surface p-4">
          <header className="mb-3 flex items-baseline gap-3">
            <h2 className="text-title font-semibold">{r.title}</h2>
            <span className="truncate text-meta text-fg-3">{r.sub}</span>
            <span className="ml-auto flex gap-4 text-meta text-fg-2">
              {r.series.map((s) => (
                <span key={s.key} className="flex items-center gap-1.5">
                  <svg width="16" height="2" aria-hidden>
                    <line x1="0" y1="1" x2="16" y2="1" stroke={s.color} strokeWidth="2" strokeDasharray={s.dashed ? "3 2" : undefined} />
                  </svg>
                  {s.label}
                </span>
              ))}
            </span>
          </header>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="t" tickFormatter={(v) => (v === 0 ? "now" : `${v}s`)} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} minTickGap={40} />
                <YAxis domain={[0, r.max ?? "auto"]} tickFormatter={r.format} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} width={72} />
                <Tooltip
                  contentStyle={{ background: "var(--raised)", border: "1px solid var(--line-strong)", borderRadius: 6, fontSize: 12 }}
                  labelFormatter={(v) => (v === 0 ? "now" : `${v} s`)}
                  formatter={(v, name) => [r.format(Number(v)), r.series.find((s) => s.key === name)?.label ?? String(name)]}
                />
                {r.series.map((s) => (
                  <Area key={s.key} type="linear" dataKey={s.key} stroke={s.color} strokeWidth={1.5} strokeDasharray={s.dashed ? "4 3" : undefined} fill={s.color} fillOpacity={s.dashed ? 0 : 0.1} isAnimationActive={false} dot={false} />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {r.id === "cpu" && (
            <div className="mt-4 grid gap-x-4 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(9rem, 1fr))" }}>
              {m.cpu.cores.map((c, i) => (
                <div key={i}>
                  <div className="num mb-1 flex justify-between text-meta">
                    <span className="text-fg-3">Thread {i}</span>
                    <span className="font-mono">{c.toFixed(0)}%</span>
                  </div>
                  <Meter value={c} warn={95} crit={101} />
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 flex items-start gap-8 border-t border-line-soft pt-4">
            <div className="w-28 shrink-0"><Readout value={r.value.split(" ")[0]} unit={r.value.split(" ").slice(1).join(" ")} label="now" /></div>
            <dl className="grid flex-1 grid-cols-1 gap-x-8 gap-y-1.5 md:grid-cols-2">
              {r.details(m).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-line-soft py-1">
                  <dt className="truncate text-fg-3">{k}</dt>
                  <dd className="num selectable truncate text-right">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </div>
    </div>
  );
}
