import { useMemo, type ReactNode } from "react";
import { cx, Empty, KV, Meter, Readout, Skeleton } from "../../components/ui";
import { api } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { timeAgo } from "../../utils/format";
import { useMetrics, useMetricsHistory } from "../../stores/metrics";
import { useEnvironment } from "../../stores/environment";
import { bytes, duration, mhz, percent, rate, ratio } from "../../utils/format";
import type { Metrics } from "../../types/system";
import { Spark } from "./charts";
import { openFile } from "../file-manager/tabs";

const ACCENT = "var(--accent)";
const SECOND = "var(--chart-2)";

export type WidgetDef = { id: string; title: string; meta?: (m: Metrics | null) => ReactNode; render: () => ReactNode };

function Waiting() {
  return <Skeleton variant="readout" label="Waiting for the first sample" />;
}

/** "last 4 min" from the sample timestamps actually on screen. */
function spanOf(hist: Metrics[]): string {
  if (hist.length < 2) return "";
  const s = Math.round((hist[hist.length - 1].timestamp - hist[0].timestamp) / 1000);
  return s < 90 ? `last ${s} s` : `last ${Math.round(s / 60)} min`;
}

/** Split "7.0 GiB" into number and unit for a Readout. */
const parts = (s: string) => {
  const i = s.indexOf(" ");
  return { value: s.slice(0, i), unit: s.slice(i + 1) };
};

function Line({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-t border-line-soft py-1.5 first:border-0">
      <span className="text-fg-3">{label}</span>
      <span className="num truncate text-right">{value}</span>
    </div>
  );
}

function CpuWidget() {
  const m = useMetrics();
  const hist = useMetricsHistory();
  const data = useMemo(() => hist.map((h) => ({ cpu: h.cpu.usage })), [hist]);
  if (!m) return <Waiting />;
  const { cpu } = m;
  const hot = cpu.temperature != null && cpu.temperature >= 90;
  return (
    <div className="space-y-4">
      <div className="flex items-end gap-6">
        <Readout value={cpu.usage.toFixed(0)} unit="%" label={`${cpu.cores.length} threads`} tone={cpu.usage >= 95 ? "warn" : undefined} />
        <div className="grid flex-1 gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(cpu.cores.length, 8)}, minmax(0, 1fr))` }}>
          {cpu.cores.map((c, i) => (
            <div key={i} title={`Thread ${i}: ${percent(c)}`}>
              <div className="num mb-1 font-mono text-meta text-fg-3">{c.toFixed(0)}</div>
              <Meter value={c} warn={95} crit={101} />
            </div>
          ))}
        </div>
      </div>
      <Spark data={data} keys={[{ key: "cpu", color: ACCENT }]} max={100} span={spanOf(hist)} scale="0–100%" />
      <div>
        <Line label="Frequency" value={cpu.frequencyMhz ? `${mhz(cpu.frequencyMhz)}${cpu.governor ? ` · ${cpu.governor}` : ""}` : "Not reported"} />
        <Line label="Load average" value={cpu.load.map((l) => l.toFixed(2)).join("  ")} />
        <Line label="Temperature" value={cpu.temperature != null ? <span className={hot ? "text-bad" : ""}>{cpu.temperature.toFixed(0)} °C{hot ? " high" : ""}</span> : "No CPU sensor"} />
      </div>
    </div>
  );
}

function MemoryWidget() {
  const m = useMetrics();
  const hist = useMetricsHistory();
  const data = useMemo(() => hist.map((h) => ({ mem: ratio(h.memory.used, h.memory.total) })), [hist]);
  if (!m) return <Waiting />;
  const mem = m.memory;
  const used = ratio(mem.used, mem.total);
  const u = parts(bytes(mem.used));
  return (
    <div className="space-y-4">
      <div className="flex items-end gap-6">
        <Readout value={u.value} unit={`${u.unit} used`} label={`${percent(used)} of ${bytes(mem.total)}`} tone={used >= 92 ? "bad" : used >= 80 ? "warn" : undefined} />
        <div className="flex-1 pb-1.5">
          <Meter value={used} />
        </div>
      </div>
      <Spark data={data} keys={[{ key: "mem", color: ACCENT }]} max={100} span={spanOf(hist)} scale="0–100%" />
      <div>
        <Line label="Available" value={bytes(mem.available)} />
        <Line label="Cache and buffers" value={bytes(mem.cached + mem.buffers)} />
        <Line label="Swap" value={mem.swapTotal ? `${bytes(mem.swapUsed)} of ${bytes(mem.swapTotal)}` : "None"} />
        <Line label="Pressure" value={mem.pressure != null ? `${percent(mem.pressure, 1)} stalled, last 10 s` : "Not available"} />
      </div>
    </div>
  );
}

function StorageWidget() {
  const m = useMetrics();
  if (!m) return <Waiting />;
  if (!m.mounts.length) return <Empty>No mounted filesystems found.</Empty>;
  return (
    <ul className="space-y-4">
      {m.mounts.map((d) => {
        const p = ratio(d.total - d.available, d.total);
        return (
          <li key={d.mountPoint}>
            <div className="mb-1.5 flex items-baseline gap-2">
              <span className="selectable truncate font-mono" title={d.device}>
                {d.mountPoint}
              </span>
              <span className="text-meta text-fg-3">
                {d.fileSystem}
                {d.removable && " · removable"}
                {d.readOnly && " · read-only"}
              </span>
              <span className="num ml-auto">{bytes(d.available)} free</span>
              <span className="num text-fg-3">of {bytes(d.total)}</span>
            </div>
            <Meter value={p} warn={85} crit={95} />
          </li>
        );
      })}
    </ul>
  );
}

/** Container and VM plumbing: shown only while it carries traffic. */
const VIRTUAL = /^(veth|br-|docker|virbr|vnet|cni|flannel)/;

function NetworkWidget() {
  const m = useMetrics();
  const hist = useMetricsHistory();
  const data = useMemo(
    () => hist.map((h) => ({ rx: h.network.reduce((s, n) => s + n.rxBps, 0), tx: h.network.reduce((s, n) => s + n.txBps, 0) })),
    [hist],
  );
  if (!m) return <Waiting />;
  const shown = m.network.filter((n) => n.rxTotal + n.txTotal > 0 && (!VIRTUAL.test(n.name) || n.rxBps + n.txBps > 0));
  const hidden = m.network.length - shown.length;
  const rx = parts(rate(m.network.reduce((s, n) => s + n.rxBps, 0)));
  const tx = parts(rate(m.network.reduce((s, n) => s + n.txBps, 0)));
  const peak = Math.max(0, ...data.map((d) => Math.max(d.rx, d.tx)));
  return (
    <div className="space-y-4">
      <div className="flex gap-10">
        <Readout value={rx.value} unit={rx.unit} label={<span>Download <span className="text-accent">——</span></span>} />
        <Readout value={tx.value} unit={tx.unit} label={<span>Upload <span className="text-chart-2">- - -</span></span>} />
      </div>
      <Spark data={data} keys={[{ key: "rx", color: ACCENT }, { key: "tx", color: SECOND, dashed: true }]} span={spanOf(hist)} scale={`peak ${rate(peak)}`} />
      <table className="num w-full">
        <thead className="text-meta text-fg-3">
          <tr>
            <th className="pb-1 text-left font-normal">Interface</th>
            <th className="text-right font-normal">Down</th>
            <th className="text-right font-normal">Up</th>
            <th className="text-right font-normal">Received</th>
            <th className="text-right font-normal">Sent</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((n) => (
            <tr key={n.name} className="border-t border-line-soft">
              <td className="selectable py-1.5 font-mono">{n.name}</td>
              <td className="text-right">{rate(n.rxBps)}</td>
              <td className="text-right">{rate(n.txBps)}</td>
              <td className="text-right text-fg-2">{bytes(n.rxTotal)}</td>
              <td className="text-right text-fg-2">{bytes(n.txTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 && <p className="text-meta text-fg-3">{hidden} idle virtual or unused interfaces not shown.</p>}
    </div>
  );
}

function DiskIoWidget() {
  const m = useMetrics();
  if (!m) return <Waiting />;
  if (!m.disks.length) return <Empty>No block devices reported by /proc/diskstats.</Empty>;
  return (
    <table className="num w-full">
      <thead className="text-meta text-fg-3">
        <tr>
          <th className="pb-1 text-left font-normal">Disk</th>
          <th className="text-right font-normal">Read</th>
          <th className="text-right font-normal">Write</th>
          <th className="text-right font-normal">Latency</th>
          <th className="w-24 pl-4 text-left font-normal">Busy</th>
        </tr>
      </thead>
      <tbody>
        {m.disks.map((d) => (
          <tr key={d.name} className="border-t border-line-soft">
            <td className="selectable py-1.5 font-mono">{d.name}</td>
            <td className="text-right">{rate(d.readBps)}</td>
            <td className="text-right">{rate(d.writeBps)}</td>
            <td className="text-right text-fg-2">{d.latencyMs != null ? `${d.latencyMs.toFixed(1)} ms` : "—"}</td>
            <td className="pl-4">
              <Meter value={d.busy} warn={70} crit={90} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function SensorsWidget() {
  const m = useMetrics();
  if (!m) return <Waiting />;
  if (!m.temperatures.length && !m.fans.length) return <Empty>This machine exposes no temperature or fan sensors through /sys/class/hwmon or thermal zones.</Empty>;
  // Group by chip so readings from one device sit together.
  const chips = [...new Set([...m.temperatures.map((t) => t.chip), ...m.fans.map((f) => f.chip)])];
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
      {chips.map((chip) => (
        <div key={chip}>
          <div className="mb-1 font-mono text-meta text-fg-3">{chip}</div>
          {m.temperatures
            .filter((t) => t.chip === chip)
            .map((t, i) => {
              const limit = t.high ?? t.critical;
              const hot = limit != null ? t.celsius >= limit : t.celsius >= 85;
              return <Line key={`t${i}`} label={t.label} value={<span className={hot ? "text-bad" : ""}>{t.celsius.toFixed(0)} °C{hot ? " high" : ""}</span>} />;
            })}
          {m.fans
            .filter((f) => f.chip === chip)
            .map((f, i) => (
              <Line key={`f${i}`} label={f.label} value={`${f.rpm} RPM`} />
            ))}
        </div>
      ))}
    </div>
  );
}

function BatteryWidget() {
  const m = useMetrics();
  if (!m) return <Waiting />;
  if (!m.batteries.length) return <Empty>No battery detected. The machine has none or the kernel does not expose it.</Empty>;
  return (
    <div className="space-y-4">
      {m.batteries.map((b) => {
        const low = b.percent != null && b.percent <= 15 && b.status === "Discharging";
        return (
          <div key={b.name} className="space-y-3">
            <div className="flex items-end gap-6">
              <Readout value={b.percent != null ? b.percent.toFixed(0) : "—"} unit="%" label={b.status} tone={low ? "bad" : undefined} />
              <div className="flex-1 pb-1.5">
                <Meter value={b.percent ?? 0} warn={101} crit={101} />
              </div>
            </div>
            <div>
              <Line label={b.status === "Charging" ? "Charging rate" : "Power draw"} value={b.powerWatts != null ? `${Math.abs(b.powerWatts).toFixed(1)} W` : "Not reported"} />
              <Line
                label="Health"
                value={b.healthPercent != null ? `${percent(b.healthPercent)} (${b.energyFullWh?.toFixed(1)} of ${b.energyFullDesignWh?.toFixed(1)} Wh)` : "Not reported"}
              />
              <Line label="Charge cycles" value={b.cycleCount ?? "Not reported"} />
              <Line label="Model" value={[b.manufacturer, b.model].filter(Boolean).join(" ") || b.name} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SystemWidget() {
  const m = useMetrics();
  const { env, error } = useEnvironment();
  if (error) return <Empty>{error}</Empty>;
  if (!env) return <Waiting />;
  return (
    <KV
      rows={[
        ["Host", env.hostname],
        ["System", env.distro.prettyName],
        ["Kernel", env.kernel],
        ["Desktop", [env.desktop.raw, env.desktop.sessionType].filter(Boolean).join(" · ") || null],
        ["Uptime", m ? duration(m.uptime) : null],
        ["Processes", m?.processCount ?? null],
      ]}
    />
  );
}


function GpuWidget() {
  const m = useMetrics();
  if (!m) return <Waiting />;
  if (!m.gpus.length) return <Empty>No GPU found in /sys/class/drm.</Empty>;
  return (
    <div className="space-y-3">
      {m.gpus.map((g) => (
        <div key={g.card}>
          <div className="mb-1 truncate font-medium" title={g.name}>
            {g.name}
          </div>
          <Line label="Driver" value={g.driver ?? "Unknown"} />
          {g.busyPercent != null && <Line label="Busy" value={percent(g.busyPercent)} />}
          {g.freqMhz != null && <Line label="Frequency" value={`${mhz(g.freqMhz)}${g.maxFreqMhz ? ` of ${mhz(g.maxFreqMhz)}` : ""}`} />}
          {g.vramTotal != null && <Line label="Video memory" value={`${bytes(g.vramUsed ?? 0)} of ${bytes(g.vramTotal)}`} />}
          {g.temperature != null && <Line label="Temperature" value={`${g.temperature.toFixed(0)} °C`} />}
        </div>
      ))}
    </div>
  );
}

function TopProcesses() {
  const m = useMetrics();
  const { data } = usePoll(api.processes, { interval: "monitor" });
  if (!data) return <Skeleton count={5} />;
  const n = m?.cpu.cores.length || 1;
  const top = [...data].sort((a, b) => b.cpu - a.cpu).slice(0, 6);
  return (
    <div>
      <table className="num w-full">
        <tbody>
          {top.map((p) => (
            <tr key={p.pid} className="border-t border-line-soft first:border-0">
              <td className="truncate py-1.5">{p.name}</td>
              <td className="w-16 text-right font-mono text-meta">{percent(p.cpu / n, 1)}</td>
              <td className="w-20 text-right font-mono text-meta text-fg-2">{bytes(p.memory)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={() => navigate("processes")} className="mt-2 text-meta text-accent hover:underline">
        All {data.length} processes
      </button>
    </div>
  );
}

function RecentFiles() {
  const { data } = usePoll(api.recentFiles, { interval: 60000 });
  if (!data) return <Skeleton count={5} />;
  if (!data.length) return <Empty>No recently used files are recorded.</Empty>;
  return (
    <ul className="space-y-0.5">
      {data.slice(0, 7).map(([p, at]) => (
        <li key={p}>
          <button type="button" onClick={() => openFile(p).catch(() => {})} className="flex w-full items-baseline gap-3 rounded px-1 py-1 text-left hover:bg-hover">
            <span className="flex-1 truncate">{p.split("/").pop()}</span>
            <span className="shrink-0 text-meta text-fg-3">{timeAgo(at)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function ServicesWidget() {
  const { data } = usePoll(() => api.services(false), { interval: 60000 });
  if (!data) return <Skeleton count={3} />;
  const running = data.filter((s) => s.sub === "running").length;
  const failed = data.filter((s) => s.active === "failed");
  return (
    <div className="space-y-3">
      <div className="flex gap-8">
        <Readout value={running} label="running" />
        <Readout value={failed.length} label="failed" tone={failed.length ? "bad" : undefined} />
      </div>
      {failed.length > 0 && <div className="font-mono text-meta text-bad">{failed.map((f) => f.unit).join(", ")}</div>}
      <button type="button" onClick={() => navigate("services")} className="text-meta text-accent hover:underline">
        Open Services
      </button>
    </div>
  );
}

function UpdatesWidget() {
  // Listing updates takes a few seconds, so this refreshes every 30 minutes.
  const { data } = usePoll(api.updates, { interval: 30 * 60000 });
  if (!data) return <Skeleton count={2} />;
  const sec = data.updates.filter((u) => u.security).length;
  return (
    <div className="space-y-3">
      <div className="flex gap-8">
        <Readout value={data.updates.length} label="available" tone={data.updates.length > 100 ? "warn" : undefined} />
        <Readout value={sec} label="security" tone={sec ? "warn" : undefined} />
      </div>
      <button type="button" onClick={() => navigate("updates")} className="text-meta text-accent hover:underline">
        Review updates
      </button>
    </div>
  );
}

function HealthWidget() {
  const { data } = usePoll(api.health, { interval: 5 * 60000 });
  if (!data) return <Skeleton count={4} />;
  const bad = data.filter((f) => f.severity === "critical" || f.severity === "warning");
  return (
    <div className="space-y-1.5">
      {bad.length === 0 ? <p className="text-ok">Everything checked looks healthy.</p> : bad.map((f) => (
        <div key={f.id} className={cx("flex items-baseline gap-2", f.severity === "critical" ? "text-bad" : "text-warn")}>
          <span className="size-1.5 shrink-0 self-center rounded-full bg-current" />
          <span>{f.title}</span>
        </div>
      ))}
      <button type="button" onClick={() => navigate("diagnostics")} className="text-meta text-accent hover:underline">
        Details in Diagnostics
      </button>
    </div>
  );
}

export const WIDGETS: WidgetDef[] = [
  { id: "cpu", title: "CPU", meta: (m) => m?.cpu.model, render: () => <CpuWidget /> },
  { id: "memory", title: "Memory", render: () => <MemoryWidget /> },
  { id: "network", title: "Network", render: () => <NetworkWidget /> },
  { id: "storage", title: "Storage", render: () => <StorageWidget /> },
  { id: "disk-io", title: "Disk activity", render: () => <DiskIoWidget /> },
  { id: "sensors", title: "Sensors", render: () => <SensorsWidget /> },
  { id: "battery", title: "Battery", render: () => <BatteryWidget /> },
  { id: "system", title: "System", render: () => <SystemWidget /> },
  { id: "health", title: "System health", render: () => <HealthWidget /> },
  { id: "gpu", title: "Graphics", render: () => <GpuWidget /> },
  { id: "processes", title: "Top processes", meta: () => "by CPU", render: () => <TopProcesses /> },
  { id: "services", title: "Services", render: () => <ServicesWidget /> },
  { id: "updates", title: "Updates", render: () => <UpdatesWidget /> },
  { id: "recent", title: "Recent files", render: () => <RecentFiles /> },
];

/**
 * The first thing the dashboard says: the six readings people check most, in large monospace,
 * divided by hairlines instead of boxes.
 */
export function VitalsStrip() {
  const m = useMetrics();
  if (!m) return <Skeleton variant="readout" />;
  const mem = ratio(m.memory.used, m.memory.total);
  const root = m.mounts.find((d) => d.mountPoint === "/") ?? m.mounts[0];
  const rootUsed = root ? ratio(root.total - root.available, root.total) : 0;
  const rx = m.network.reduce((s, n) => s + n.rxBps, 0);
  const tx = m.network.reduce((s, n) => s + n.txBps, 0);
  const hottest = m.temperatures.length ? Math.max(...m.temperatures.map((t) => t.celsius)) : null;
  const b = m.batteries[0];
  const split = (s: string) => {
    const i = s.indexOf(" ");
    return [s.slice(0, i), s.slice(i + 1)];
  };
  const cells: { label: string; value: string; unit?: string; sub: string; meter?: number; tone?: "warn" | "bad" }[] = [
    { label: "CPU", value: m.cpu.usage.toFixed(0), unit: "%", sub: `${m.cpu.cores.length} threads · load ${m.cpu.load[0].toFixed(2)}`, meter: m.cpu.usage, tone: m.cpu.usage >= 95 ? "warn" : undefined },
    { label: "Memory", value: split(bytes(m.memory.used))[0], unit: split(bytes(m.memory.used))[1], sub: `${percent(mem)} of ${bytes(m.memory.total)}`, meter: mem, tone: mem >= 92 ? "bad" : mem >= 80 ? "warn" : undefined },
    ...(root ? [{ label: `Disk ${root.mountPoint}`, value: split(bytes(root.available))[0], unit: `${split(bytes(root.available))[1]} free`, sub: `${percent(rootUsed)} of ${bytes(root.total)} used`, meter: rootUsed, tone: rootUsed >= 95 ? ("bad" as const) : rootUsed >= 85 ? ("warn" as const) : undefined }] : []),
    { label: "Temperature", value: hottest != null ? hottest.toFixed(0) : "—", unit: hottest != null ? "°C" : undefined, sub: m.cpu.temperature != null ? `CPU ${m.cpu.temperature.toFixed(0)} °C` : "hottest sensor", tone: hottest != null && hottest >= 90 ? "bad" : undefined },
    { label: "Network", value: split(rate(rx))[0], unit: split(rate(rx))[1], sub: `↑ ${rate(tx)}` },
    b ? { label: "Battery", value: b.percent?.toFixed(0) ?? "—", unit: "%", sub: b.status === "Discharging" && b.powerWatts ? `${Math.abs(b.powerWatts).toFixed(1)} W draw` : b.status, meter: b.percent ?? 0, tone: b.percent != null && b.percent <= 15 && b.status === "Discharging" ? "bad" : undefined } : { label: "Uptime", value: duration(m.uptime).split(" ")[0], sub: `${m.processCount} processes` },
  ];
  return (
    <div className="mb-8 grid grid-cols-2 border-y border-line md:grid-cols-3 2xl:grid-cols-6">
      {cells.map((c, i) => (
        <div key={c.label} className={cx("min-w-0 px-5 py-4", i > 0 && "border-l border-line-soft", "max-2xl:[&:nth-child(4)]:border-l-0")}>
          <div className="text-meta text-fg-3">{c.label}</div>
          <div className={cx("mt-1 flex items-baseline gap-1 font-mono", c.tone === "bad" ? "text-bad" : c.tone === "warn" ? "text-warn" : "text-fg")}>
            <span className="num text-readout font-medium tracking-tight">{c.value}</span>
            {c.unit && <span className="text-body text-fg-2">{c.unit}</span>}
          </div>
          <div className="num mt-0.5 truncate text-meta text-fg-3">{c.sub}</div>
          {c.meter != null && <Meter value={c.meter} className="mt-3" warn={c.label === "Battery" ? 101 : 80} crit={c.label === "Battery" ? 101 : 92} />}
        </div>
      ))}
    </div>
  );
}
