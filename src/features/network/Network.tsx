import { useMemo, useState } from "react";
import { Globe, Lock, RefreshCw, Wifi, WifiOff } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Empty, KV, Notice, PageHeader, Panel, Toggle } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { bytes, rate } from "../../utils/format";
import type { Socket } from "../../types/system";

type Tab = "overview" | "wifi" | "ports" | "connections" | "devices";

export default function Network() {
  const { data, error, refresh } = usePoll(api.netOverview, { interval: 10000 });
  const [tab, setTab] = useState<Tab>("overview");
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [publicIp, setPublicIp] = useState<string | null>(null);
  const m = useMetrics();

  const act = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Empty>Reading network configuration…</Empty>;

  const active = data.wifi.find((w) => w.active);
  const physical = data.interfaces.filter((i) => i.kind !== "Loopback" && !i.kind.startsWith("Virtual"));
  const vpns = data.connections.filter((c) => c.vpn);

  return (
    <div>
      <PageHeader
        title="Network Manager"
        subtitle={[data.hostname, data.gateway && `gateway ${data.gateway} via ${data.gatewayDevice}`, active && `Wi-Fi ${active.ssid}`].filter(Boolean).join(" · ") || "Not connected"}
        actions={
          <Button variant="ghost" onClick={refresh}>
            <RefreshCw /> Refresh
          </Button>
        }
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "overview", label: "Overview" },
          { id: "wifi", label: "Wi-Fi" },
          { id: "ports", label: "Listening ports" },
          { id: "connections", label: "Active connections" },
          { id: "devices", label: "Devices on network" },
        ]}
      />
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}

      {tab === "overview" && (
        <div className="gap-3 lg:columns-2">
          <Panel title="Addresses" className="mb-3 inline-block w-full">
            <KV
              rows={[
                ["Gateway", data.gateway ?? "None"],
                ["DNS servers", data.dns.join(", ") || "None"],
                [
                  "Public IP",
                  publicIp ?? (
                    <button type="button" className="text-accent hover:underline" onClick={() => api.publicIp().then(setPublicIp).catch((e) => setPublicIp(errorMessage(e)))}>
                      Look up (asks api.ipify.org)
                    </button>
                  ),
                ],
                ["VPN", vpns.length ? vpns.map((v) => `${v.name} (${v.active ? "connected" : "off"})`).join(", ") : "No VPN connections configured"],
              ]}
            />
          </Panel>
          {physical.concat(data.interfaces.filter((i) => i.kind.startsWith("VPN"))).filter((v, i, a) => a.indexOf(v) === i).map((i) => {
            const live = m?.network.find((n) => n.name === i.name);
            return (
              <Panel key={i.name} title={<span className="font-mono">{i.name}</span>} meta={`${i.kind} · ${i.state.toLowerCase()}`} className="mb-3 inline-block w-full">
                <KV
                  rows={[
                    ["Addresses", i.addresses.join(", ") || "None"],
                    ["MAC", i.mac],
                    ["Driver", i.driver],
                    ["Link speed", i.speedMbps ? `${i.speedMbps} Mbit/s` : null],
                    ["MTU", String(i.mtu)],
                    ["Now", live ? `↓ ${rate(live.rxBps)}  ↑ ${rate(live.txBps)}` : null],
                    ["Since boot", `${bytes(i.rxBytes)} received, ${bytes(i.txBytes)} sent`],
                    ["Errors", i.rxErrors + i.txErrors ? `${i.rxErrors} receive, ${i.txErrors} send` : "None"],
                  ].filter(([, v]) => v != null) as [string, string][]}
                />
              </Panel>
            );
          })}
          {data.connections.length > 0 && (
            <Panel title="Saved connections" meta="NetworkManager" className="mb-3 inline-block w-full">
              <ul className="divide-y divide-line-soft">
                {data.connections.map((c) => (
                  <li key={c.name} className="flex items-center gap-3 py-2">
                    <Toggle label={`${c.active ? "Disconnect" : "Connect"} ${c.name}`} checked={c.active} onChange={(on) => act(api.netConnection(on ? "up" : "down", c.name), `${c.name} ${on ? "connected" : "disconnected"}.`)} />
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="text-meta text-fg-3">
                      {c.kind.replace("802-11-wireless", "Wi-Fi").replace("802-3-ethernet", "Ethernet")}
                      {c.device && ` · ${c.device}`}
                    </span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      )}

      {tab === "wifi" && (
        <div className="max-w-4xl">
          {!data.networkManager ? (
            <Notice>Wi-Fi is managed by NetworkManager, which is not installed. Install it with `sudo apt install network-manager`.</Notice>
          ) : (
            <>
              <div className="mb-3 flex items-center gap-3">
                <label className="flex items-center gap-2">
                  <Toggle label="Wi-Fi" checked={!!data.wifiEnabled} onChange={(on) => act(api.netWifi(on, false), `Wi-Fi turned ${on ? "on" : "off"}.`)} /> Wi-Fi
                </label>
                <Button variant="ghost" onClick={() => act(api.netWifi(null, true), "Scan finished.")}>
                  <RefreshCw /> Scan
                </Button>
                <span className="text-meta text-fg-3">Saved passwords are never shown or read by Deck.</span>
              </div>
              {data.wifi.length === 0 ? (
                <Empty>{data.wifiEnabled ? "No networks found. Try Scan." : "Wi-Fi is off."}</Empty>
              ) : (
                <table className="num w-full">
                  <tbody>
                    {data.wifi.map((w) => (
                      <tr key={w.bssid} className={cx("border-t border-line-soft", w.active && "bg-accent/10")}>
                        <td className="w-8 py-2">{w.signal > 30 ? <Wifi className={cx("size-4", w.active ? "text-accent" : "text-fg-3")} /> : <WifiOff className="size-4 text-fg-3" />}</td>
                        <td className="font-medium">
                          {w.ssid} {w.active && <span className="text-meta font-normal text-accent">connected</span>}
                        </td>
                        <td className="w-40">
                          <span className="flex items-center gap-2">
                            <span className="h-1 w-16 rounded-full bg-line">
                              <span className="block h-full rounded-full bg-fg-3" style={{ width: `${w.signal}%` }} />
                            </span>
                            <span className="text-meta text-fg-2">{w.signal}%</span>
                          </span>
                        </td>
                        <td className="w-32 text-meta text-fg-2">{w.security ? <span className="flex items-center gap-1"><Lock className="size-3" />{w.security}</span> : <span className="text-warn">Open</span>}</td>
                        <td className="w-20 text-meta text-fg-3">ch {w.channel}</td>
                        <td className="w-28 text-meta text-fg-3">{w.rate}</td>
                        <td className="w-40 font-mono text-meta text-fg-3">{w.bssid}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="mt-3 text-meta text-fg-3">To join a new network, use your desktop’s network applet; Deck lists networks and switches saved connections.</p>
            </>
          )}
        </div>
      )}

      {(tab === "ports" || tab === "connections") && <Sockets listening={tab === "ports"} />}

      {tab === "devices" && (
        <div className="max-w-3xl">
          <p className="mb-3 text-fg-2">Devices this machine has talked to recently (the kernel’s neighbour table). Deck does not scan the network.</p>
          <table className="w-full">
            <tbody>
              {data.neighbours.map((n) => (
                <tr key={`${n.device}${n.ip}`} className="border-t border-line-soft">
                  <td className="py-1.5 font-mono">{n.ip}</td>
                  <td className="font-mono text-meta text-fg-2">{n.mac ?? "—"}</td>
                  <td className="text-meta text-fg-3">{n.device}</td>
                  <td className="text-meta text-fg-3">{n.state.toLowerCase()}</td>
                  <td className="text-meta text-fg-3">{n.ip === data.gateway ? "Router" : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const LOCAL = /^(127\.|::1$|localhost)/;

export function Sockets({ listening }: { listening: boolean }) {
  const { data, error } = usePoll(api.sockets, { interval: 5000 });
  const [q, setQ] = useState("");
  const list = useMemo(() => {
    const x = (data ?? []).filter((s) => (listening ? s.state === "LISTEN" : s.state !== "LISTEN" && s.state !== "CLOSE"));
    const f = q.toLowerCase();
    return x
      .filter((s) => !f || String(s.localPort).includes(f) || s.process?.toLowerCase().includes(f) || s.remoteAddress.includes(f))
      .sort((a, b) => a.localPort - b.localPort);
  }, [data, listening, q]);
  if (error) return <Notice tone="warn">{error}</Notice>;
  const exposed = (s: Socket) => s.state === "LISTEN" && !LOCAL.test(s.localAddress);
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by port, process or address" className="h-8 w-72 rounded-md border border-line bg-surface px-2.5 focus-visible:border-accent focus-visible:outline-none" />
        <span className="text-fg-3">{list.length} sockets</span>
        {listening && (
          <span className="flex items-center gap-1.5 text-meta text-fg-3">
            <Globe className="size-3.5 text-warn" /> reachable from other machines
          </span>
        )}
      </div>
      <table className="num w-full">
        <thead className="text-meta text-fg-3">
          <tr>
            <th className="pb-1 text-left font-normal">Protocol</th>
            <th className="text-left font-normal">Local</th>
            {!listening && <th className="text-left font-normal">Remote</th>}
            {!listening && <th className="text-left font-normal">State</th>}
            <th className="text-left font-normal">Process</th>
          </tr>
        </thead>
        <tbody>
          {list.map((s) => (
            <tr key={`${s.protocol}${s.inode}${s.localPort}${s.remotePort}`} className="border-t border-line-soft">
              <td className="py-1.5 text-meta text-fg-3">{s.protocol}</td>
              <td className="font-mono text-meta">
                <span className="flex items-center gap-1.5">
                  {exposed(s) && <Globe className="size-3.5 text-warn" aria-label="Reachable from the network" />}
                  {s.localAddress}:{s.localPort}
                </span>
              </td>
              {!listening && (
                <td className="font-mono text-meta text-fg-2">
                  {s.remoteAddress}:{s.remotePort}
                </td>
              )}
              {!listening && <td className="text-meta text-fg-3">{s.state}</td>}
              <td className="text-fg-2">{s.process ? `${s.process} (${s.pid})` : <span className="text-fg-3">another user’s process</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
