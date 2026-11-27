import { useMemo, type ReactNode } from "react";
import { Empty, KV, Meter, Readout, Skeleton } from "../../components/ui";
import { useMetrics, useMetricsHistory } from "../../stores/metrics";
import { useEnvironment } from "../../stores/environment";
import { bytes, duration, mhz, percent, rate, ratio } from "../../utils/format";
import type { Metrics } from "../../types/system";
import { Spark } from "./charts";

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

export const WIDGETS: WidgetDef[] = [
  { id: "cpu", title: "CPU", meta: (m) => m?.cpu.model, render: () => <CpuWidget /> },
  { id: "memory", title: "Memory", render: () => <MemoryWidget /> },
  { id: "network", title: "Network", render: () => <NetworkWidget /> },
  { id: "storage", title: "Storage", render: () => <StorageWidget /> },
  { id: "disk-io", title: "Disk activity", render: () => <DiskIoWidget /> },
  { id: "sensors", title: "Sensors", render: () => <SensorsWidget /> },
  { id: "battery", title: "Battery", render: () => <BatteryWidget /> },
  { id: "system", title: "System", render: () => <SystemWidget /> },
];
