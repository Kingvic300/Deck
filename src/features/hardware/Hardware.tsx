import { useState } from "react";
import { MemoryStick } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, Empty, KV, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { bytes } from "../../utils/format";
import type { MemoryModule } from "../../types/system";

export default function Hardware() {
  const { data: hw, error } = usePoll(api.hardware, { interval: null });
  const m = useMetrics();
  const [modules, setModules] = useState<MemoryModule[] | string | null>(null);
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!hw) return <Skeleton variant="panels" count={6} />;
  return (
    <div>
      <PageHeader title="Hardware" subtitle="What is inside this machine, read from the kernel and standard tools." />
      {hw.missing.length > 0 && (
        <div className="mb-3">
          <Notice>Some details need tools that are not installed: {hw.missing.join(", ")}. Install with `sudo apt install pciutils util-linux x11-xserver-utils`.</Notice>
        </div>
      )}
      <div className="gap-3 lg:columns-2">
        <Panel title="Processor" className="mb-3 inline-block w-full">
          <KV rows={hw.cpu} />
        </Panel>
        <Panel title="System" className="mb-3 inline-block w-full">
          <KV rows={[...hw.system, ...hw.firmware]} />
        </Panel>
        <Panel
          title="Memory"
          meta={bytes(hw.memoryTotal)}
          className="mb-3 inline-block w-full"
          actions={
            modules == null && (
              <Button className="h-7" onClick={() => api.memoryModules().then(setModules).catch((e) => setModules(errorMessage(e)))} title="Reading module details needs your password (dmidecode)">
                <MemoryStick /> Show modules
              </Button>
            )
          }
        >
          {typeof modules === "string" && <Notice tone="warn">{modules}</Notice>}
          {Array.isArray(modules) &&
            (modules.length ? (
              <table className="w-full text-meta">
                <tbody>
                  {modules.map((x, i) => (
                    <tr key={i} className="border-t border-line-soft first:border-0">
                      <td className="py-1.5">{x.locator}</td>
                      <td>{x.size}</td>
                      <td>{x.kind}</td>
                      <td>{x.speed}</td>
                      <td className="text-fg-3">
                        {x.manufacturer} {x.partNumber}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <Empty>The firmware reports no memory modules.</Empty>
            ))}
          {modules == null && <p className="text-fg-3">Module type, speed and maker are only readable as administrator.</p>}
        </Panel>
        {m && m.gpus.length > 0 && (
          <Panel title="Graphics" className="mb-3 inline-block w-full">
            <KV rows={m.gpus.flatMap((g): [string, string][] => [[g.card, g.name], ["Driver", g.driver ?? "Unknown"]])} />
          </Panel>
        )}
        <Panel title="Displays" className="mb-3 inline-block w-full">
          <ul className="space-y-2">
            {hw.displays.filter((d) => d.connected).map((d) => (
              <li key={d.output}>
                <div className="font-medium">
                  {d.output} {d.primary && <span className="text-meta text-fg-3">primary</span>}
                </div>
                <div className="num text-meta text-fg-2">
                  {[d.resolution, d.refresh, d.sizeMm].filter(Boolean).join(" · ")}
                </div>
              </li>
            ))}
            {hw.displays.filter((d) => !d.connected).length > 0 && <li className="text-meta text-fg-3">Unused outputs: {hw.displays.filter((d) => !d.connected).map((d) => d.output).join(", ")}</li>}
          </ul>
        </Panel>
        <Panel title="Network adapters" className="mb-3 inline-block w-full">
          <table className="w-full text-meta">
            <tbody>
              {hw.network.map((n) => (
                <tr key={n.name} className="border-t border-line-soft first:border-0">
                  <td className="py-1.5 font-mono">{n.name}</td>
                  <td>{n.kind}</td>
                  <td className="text-fg-2">{n.driver}</td>
                  <td className="font-mono text-fg-3">{n.mac}</td>
                  <td className="text-fg-3">
                    {n.state}
                    {n.speedMbps ? ` · ${n.speedMbps} Mbit/s` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="Sound, input and Bluetooth" className="mb-3 inline-block w-full">
          <KV rows={[["Sound cards", hw.sound.join(", ") || "None"], ["Bluetooth adapters", hw.bluetooth.join(", ") || "None"], ["Input devices", `${hw.input.length}`]]} />
          <ul className="mt-2 text-meta text-fg-3">
            {hw.input.map((i, n) => (
              <li key={n}>{i}</li>
            ))}
          </ul>
        </Panel>
        <Panel title="USB devices" meta={`${hw.usb.length}`} className="mb-3 inline-block w-full">
          <table className="w-full text-meta">
            <tbody>
              {hw.usb.map((d, i) => (
                <tr key={i} className="border-t border-line-soft first:border-0">
                  <td className="py-1.5">{d.name}</td>
                  <td className="text-fg-2">{d.vendor}</td>
                  <td className="text-fg-3">{d.class}</td>
                  <td className="font-mono text-fg-3">{d.slot}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title="PCI devices" meta={`${hw.pci.length}`} className="mb-3 inline-block w-full">
          <table className="w-full text-meta">
            <tbody>
              {hw.pci.map((d) => (
                <tr key={d.slot} className="border-t border-line-soft first:border-0">
                  <td className="py-1.5 font-mono text-fg-3">{d.slot}</td>
                  <td className="text-fg-2">{d.class}</td>
                  <td>
                    {d.vendor} {d.name}
                  </td>
                  <td className="font-mono text-fg-3">{d.driver}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
