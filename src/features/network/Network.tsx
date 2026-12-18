import { useEffect, useMemo, useState } from "react";
import { BatteryCharging, BatteryLow, BatteryMedium, Eye, EyeOff, Globe, Lock, Plus, QrCode, Radio, RefreshCw, Trash2, Wifi, WifiOff } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Empty, KV, Notice, PageHeader, Panel, Toggle, Skeleton } from "../../components/ui";
import { FilterBar, NoMatches, ResultCount, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { Tabs } from "../../components/Tabs";
import { ConfirmDialog, Modal, PromptDialog } from "../../components/dialog";
import { Select } from "../../components/Select";
import BluetoothPage from "./BluetoothPage";
import { DataUse, HostsDns } from "./NetExtras";
import { bytes, rate } from "../../utils/format";
import type { NetOverview, Socket, WifiSaved, WifiShare } from "../../types/system";

type Tab = "overview" | "wifi" | "bluetooth" | "usage" | "dns" | "ports" | "connections" | "devices";
type WifiNet = NetOverview["wifi"][number];

const isWifi = (kind: string) => kind === "802-11-wireless" || kind === "wifi";

export default function Network() {
  const { data, error, refresh } = usePoll(api.netOverview, { interval: 10000 });
  const [tab, setTab] = useState<Tab>("overview");
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [publicIp, setPublicIp] = useState<string | null>(null);
  const m = useMetrics();
  const [joining, setJoining] = useState<string | null>(null);
  const [askPassword, setAskPassword] = useState<WifiNet | null>(null);
  const [joinOther, setJoinOther] = useState(false);
  // Battery of a pocket router (MiFi) this computer is connected through, if it reports one.
  const { data: router } = usePoll(api.routerBattery, { interval: 60000 });

  const act = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;

  const active = data.wifi.find((w) => w.active);
  const physical = data.interfaces.filter((i) => i.kind !== "Loopback" && !i.kind.startsWith("Virtual"));
  const vpns = data.connections.filter((c) => c.vpn);
  // One row per network name: the connected access point, else the strongest.
  const networks = Object.values(
    data.wifi.reduce<Record<string, WifiNet>>((acc, w) => {
      const key = w.ssid === "(hidden network)" ? `${w.ssid}${w.bssid}` : w.ssid;
      const cur = acc[key];
      if (!cur || (w.active && !cur.active) || (w.active === cur.active && w.signal > cur.signal)) acc[key] = w;
      return acc;
    }, {}),
  ).sort((a, b) => Number(b.active) - Number(a.active) || b.signal - a.signal);
  const savedWifi = new Set(data.connections.filter((c) => isWifi(c.kind)).map((c) => c.name));
  const activeWifi = data.connections.find((c) => isWifi(c.kind) && c.active);

  const join = (w: WifiNet, password: string | null) => {
    setJoining(w.ssid);
    setMsg(null);
    return api
      .wifiConnect(w.ssid, password, w.security)
      .then(() => {
        setMsg({ tone: "info", text: `Connected to ${w.ssid}.` });
        refresh();
      })
      .finally(() => setJoining(null));
  };
  const connect = (w: WifiNet) => {
    // A protected network Deck has no profile for needs its password first.
    if (w.security && !savedWifi.has(w.ssid)) return setAskPassword(w);
    join(w, null).catch((e) => {
      setMsg({ tone: "warn", text: errorMessage(e) });
      if (w.security) setAskPassword(w);
    });
  };

  return (
    <div>
      <PageHeader
        title="Network Manager"
        subtitle={[data.hostname, data.gateway && `gateway ${data.gateway} via ${data.gatewayDevice}`, active && `Wi-Fi ${active.ssid}`, active && router && `hotspot battery ${router.approximate ? "about " : ""}${router.percent}%`].filter(Boolean).join(" · ") || "Not connected"}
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
          { id: "bluetooth", label: "Bluetooth" },
          { id: "usage", label: "Data use" },
          { id: "dns", label: "DNS and hosts" },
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
        <div className="gap-5 lg:columns-2">
          <Panel title="Addresses" className="masonry-item">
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
              <Panel key={i.name} title={<span className="font-mono">{i.name}</span>} meta={`${i.kind} · ${i.state.toLowerCase()}`} className="masonry-item">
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
            <Panel title="Saved connections" meta="NetworkManager" className="masonry-item">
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
        <div>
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
                <Button variant="ghost" disabled={!data.wifiEnabled || joining !== null} onClick={() => setJoinOther(true)}>
                  <Plus /> Hidden network
                </Button>
                <span className="text-meta text-fg-3">Saved passwords are never shown or read by Deck.</span>
              </div>
              {networks.length === 0 ? (
                <Empty>{data.wifiEnabled ? "No networks found. Try Scan." : "Wi-Fi is off."}</Empty>
              ) : (
                <table className="num w-full">
                  <tbody>
                    {networks.map((w) => {
                      const hidden = w.ssid === "(hidden network)";
                      return (
                        <tr key={w.bssid} className={cx("border-t border-line-soft", w.active && "bg-accent/10")}>
                          <td className="w-8 py-2">{w.signal > 30 ? <Wifi className={cx("size-4", w.active ? "text-accent" : "text-fg-3")} /> : <WifiOff className="size-4 text-fg-3" />}</td>
                          <td className="font-medium">
                            {w.ssid} {w.active ? <span className="text-meta font-normal text-accent">connected</span> : savedWifi.has(w.ssid) && <span className="text-meta font-normal text-fg-3">saved</span>}
                            {w.active && router && <RouterBatteryChip b={router} />}
                          </td>
                          <td className="w-40">
                            <span className="flex items-center gap-2">
                              <span className="h-1 w-16 rounded-full bg-line">
                                <span className="block h-full rounded-full bg-fg-3" style={{ width: `${w.signal}%` }} />
                              </span>
                              <span className="text-meta text-fg-2" title="Signal strength reported by the Wi-Fi adapter (not a battery level)">{w.signal}% signal</span>
                            </span>
                          </td>
                          <td className="w-32 text-meta text-fg-2">{w.security ? <span className="flex items-center gap-1"><Lock className="size-3" />{w.security}</span> : <span className="text-warn">Open</span>}</td>
                          <td className="w-20 text-meta text-fg-3">ch {w.channel}</td>
                          <td className="w-28 text-meta text-fg-3">{w.rate}</td>
                          <td className="w-36 py-1 text-right">
                            {w.active ? (
                              activeWifi && (
                                <Button className="h-7" disabled={joining !== null} onClick={() => act(api.netConnection("down", activeWifi.name), `Disconnected from ${w.ssid}.`)}>
                                  Disconnect
                                </Button>
                              )
                            ) : hidden ? null : (
                              <Button className="h-7" disabled={joining !== null} onClick={() => connect(w)}>
                                {joining === w.ssid ? "Connecting…" : "Connect"}
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <p className="mt-3 text-meta text-fg-3">Passwords go straight to NetworkManager and are saved there for next time. Enterprise (802.1X) networks join from your desktop’s network settings.</p>
              <WifiExtras onChanged={refresh} onMessage={setMsg} />
            </>
          )}
        </div>
      )}

      {tab === "bluetooth" && <BluetoothPage embedded />}
      {tab === "usage" && <DataUse />}
      {tab === "dns" && <HostsDns />}

      {(tab === "ports" || tab === "connections") && <Sockets listening={tab === "ports"} />}

      {askPassword && (
        <PromptDialog
          title={`Connect to ${askPassword.ssid}`}
          label={`Password (${askPassword.security})`}
          confirm="Connect"
          secret
          onClose={() => setAskPassword(null)}
          onSubmit={(pw) =>
            join(askPassword, pw).catch((e) => {
              throw new Error(errorMessage(e));
            })
          }
        />
      )}
      {joinOther && <JoinHidden onClose={() => setJoinOther(false)} onJoined={(ssid) => { setMsg({ tone: "info", text: `Connected to ${ssid}.` }); refresh(); }} />}

      {tab === "devices" && (
        <div>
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
  const { list, total } = useMemo(() => {
    const x = (data ?? []).filter((s) => (listening ? s.state === "LISTEN" : s.state !== "LISTEN" && s.state !== "CLOSE"));
    const match = matcher(q);
    return {
      total: x.length,
      list: x.filter((s) => match(s.localPort, s.process, s.protocol, s.localAddress, s.remoteAddress, listening ? null : s.remotePort)).sort((a, b) => a.localPort - b.localPort),
    };
  }, [data, listening, q]);
  if (error) return <Notice tone="warn">{error}</Notice>;
  const exposed = (s: Socket) => s.state === "LISTEN" && !LOCAL.test(s.localAddress);
  return (
    <div>
      <FilterBar>
        <SearchField value={q} onChange={setQ} placeholder="Filter by port, process or address" />
        {listening && (
          <span className="flex items-center gap-1.5 text-meta text-fg-3">
            <Globe className="size-3.5 text-warn" /> reachable from other machines
          </span>
        )}
        {data && <ResultCount shown={list.length} total={total} noun={listening ? "listening ports" : "connections"} className="ml-auto" />}
      </FilterBar>
      {!data && <Skeleton count={10} />}
      {total > 0 && !list.length && <NoMatches query={q} noun={listening ? "ports" : "connections"} onClear={() => setQ("")} />}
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

/** Join a network that does not broadcast its name. */
function JoinHidden({ onClose, onJoined }: { onClose: () => void; onJoined: (ssid: string) => void }) {
  const [ssid, setSsid] = useState("");
  const [security, setSecurity] = useState("WPA2");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = "h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none";
  const ready = ssid.trim() && (security === "" || password);
  const submit = () => {
    setBusy(true);
    setError(null);
    api
      .wifiConnect(ssid, security ? password : null, security, true)
      .then(() => {
        onJoined(ssid);
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title="Join a hidden network" onClose={onClose}>
      <div className="space-y-3">
        <label className="block">
          <span className="mb-1 block text-meta text-fg-3">Network name (SSID)</span>
          <input autoFocus value={ssid} onChange={(e) => setSsid(e.target.value)} className={field} spellCheck={false} />
        </label>
        <div>
          <span className="mb-1 block text-meta text-fg-3">Security</span>
          <Select label="Security" value={security} onChange={setSecurity} options={[{ value: "WPA2", label: "WPA / WPA2 Personal" }, { value: "WPA3", label: "WPA3 Personal" }, { value: "", label: "None (open)" }]} />
        </div>
        {security && (
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Password</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ready && !busy && submit()} className={field} spellCheck={false} />
          </label>
        )}
      </div>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !ready} onClick={submit}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </div>
    </Modal>
  );
}

type Saved = WifiSaved["networks"][number];

/** Saved networks (auto-connect, priority, share, forget) and the hotspot. */
function WifiExtras({ onChanged, onMessage }: { onChanged: () => void; onMessage: (m: { tone: "info" | "warn"; text: string }) => void }) {
  const { data, refresh } = usePoll(api.wifiSaved, { interval: 15000 });
  const [forget, setForget] = useState<Saved | null>(null);
  const [share, setShare] = useState<WifiShare | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = (key: string, p: Promise<unknown>, ok?: string) => {
    setBusy(key);
    return p
      .then(() => ok && onMessage({ tone: "info", text: ok }))
      .catch((e) => onMessage({ tone: "warn", text: errorMessage(e) }))
      .finally(() => {
        setBusy(null);
        refresh();
        onChanged();
      });
  };

  if (!data) return null;
  return (
    <div className="mt-5 grid gap-5 lg:grid-cols-[3fr_2fr]">
      <Panel title="Saved networks" meta="Higher priority wins when several are in range">
        {data.networks.length === 0 ? (
          <Empty>No saved Wi-Fi networks.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.networks.map((n) => (
              <li key={n.uuid} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate font-medium">
                    {n.name} {n.active && <span className="text-meta font-normal text-accent">connected</span>}
                  </span>
                  {n.ssid && n.ssid !== n.name && <span className="block truncate text-meta text-fg-3">{n.ssid}</span>}
                </span>
                <label className="flex items-center gap-2 text-meta text-fg-2" title="Join automatically when in range">
                  <Toggle label={`Auto-connect to ${n.name}`} checked={n.autoconnect} onChange={(v) => run(n.uuid, api.wifiProfile(n.uuid, v, n.priority))} /> Auto
                </label>
                <Priority value={n.priority} disabled={!n.autoconnect || busy !== null} onCommit={(p) => run(n.uuid, api.wifiProfile(n.uuid, n.autoconnect, p), `${n.name} priority set to ${p}.`)} />
                <Button className="h-7" variant="ghost" title="Show the password and a QR code to join" disabled={busy !== null} onClick={() => api.wifiShare(n.uuid).then(setShare).catch((e) => onMessage({ tone: "warn", text: errorMessage(e) }))}>
                  <QrCode /> Share
                </Button>
                <Button className="h-7" variant="ghost" title="Forget this network" disabled={busy !== null} onClick={() => setForget(n)}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <HotspotPanel hotspot={data.hotspot} device={data.device} busy={busy === "hotspot"} onRun={(p, ok) => run("hotspot", p, ok)} />
      {forget && (
        <ConfirmDialog
          title={`Forget ${forget.name}?`}
          body="Deck removes the saved network and its password. To join again you will need the password."
          confirm="Forget"
          danger
          onClose={() => setForget(null)}
          onConfirm={() => run(forget.uuid, api.wifiForget(forget.uuid), `${forget.name} forgotten.`)}
        />
      )}
      {share && <ShareDialog share={share} onClose={() => setShare(null)} />}
    </div>
  );
}

function Priority({ value, disabled, onCommit }: { value: number; disabled: boolean; onCommit: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  useEffect(() => setV(String(value)), [value]);
  const commit = () => {
    const n = Math.max(-999, Math.min(999, Math.round(Number(v))));
    if (Number.isFinite(n) && n !== value) onCommit(n);
    else setV(String(value));
  };
  return (
    <label className="flex items-center gap-1.5 text-meta text-fg-3">
      Priority
      <input
        type="number"
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
        className="num h-7 w-16 rounded-md border border-line bg-surface px-2 text-fg focus-visible:border-accent focus-visible:outline-none disabled:opacity-40"
      />
    </label>
  );
}

function ShareDialog({ share, onClose }: { share: WifiShare; onClose: () => void }) {
  const [reveal, setReveal] = useState(false);
  return (
    <Modal title={`Share ${share.ssid}`} onClose={onClose}>
      <p className="mb-4 text-fg-2">Scan with a phone camera to join.</p>
      <div className="mx-auto mb-4 grid size-56 place-items-center rounded-md bg-white p-2">
        <img alt={`QR code to join ${share.ssid}`} className="size-full" src={`data:image/svg+xml;utf8,${encodeURIComponent(share.svg)}`} />
      </div>
      <KV
        rows={[
          ["Network", share.ssid],
          [
            "Password",
            share.password ? (
              <span className="flex items-center gap-2">
                <span className="selectable font-mono">{reveal ? share.password : "•".repeat(Math.min(share.password.length, 16))}</span>
                <button type="button" aria-label={reveal ? "Hide password" : "Show password"} onClick={() => setReveal((r) => !r)} className="text-fg-3 hover:text-fg">
                  {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </span>
            ) : (
              "None (open network)"
            ),
          ],
        ]}
      />
      <div className="mt-5 flex justify-end gap-2">
        {share.password && <Button onClick={() => navigator.clipboard.writeText(share.password!)}>Copy password</Button>}
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}

function HotspotPanel({ hotspot, device, busy, onRun }: { hotspot: WifiSaved["hotspot"]; device: string | null; busy: boolean; onRun: (p: Promise<unknown>, ok: string) => void }) {
  const [ssid, setSsid] = useState(hotspot?.ssid ?? "Deck hotspot");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState(false);
  const on = !!hotspot?.active;
  const field = "h-8 w-full rounded-md border border-line bg-surface px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none";
  const ready = ssid.trim() && password.length >= 8 && password.length <= 63;
  return (
    <Panel title="Hotspot" meta={on ? <span className="text-accent">On · {hotspot?.ssid}</span> : device ? `on ${device}` : undefined}>
      {!device ? (
        <Empty>No Wi-Fi adapter found.</Empty>
      ) : on ? (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-fg-2">
            <Radio className="size-4 text-accent" /> Other devices can join <span className="font-medium text-fg">{hotspot?.ssid}</span> to share this computer’s connection.
          </p>
          <Button disabled={busy} onClick={() => onRun(api.hotspot(false), "Hotspot stopped.")}>
            {busy ? "Stopping…" : "Stop hotspot"}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Network name</span>
            <input value={ssid} onChange={(e) => setSsid(e.target.value)} className={field} spellCheck={false} />
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-fg-3">Password (8 to 63 characters)</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={field} spellCheck={false} />
          </label>
          <Button variant="primary" disabled={!ready || busy} onClick={() => setConfirm(true)}>
            <Radio /> {busy ? "Starting…" : "Start hotspot"}
          </Button>
          <p className="text-meta text-fg-3">Share a wired or mobile connection. Most adapters cannot join a network and host one at the same time.</p>
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title="Start the hotspot?"
          body="If this computer is on Wi-Fi now, that connection drops while the hotspot runs. Stop the hotspot to reconnect."
          confirm="Start hotspot"
          onClose={() => setConfirm(false)}
          onConfirm={() => onRun(api.hotspot(true, ssid, password), `Hotspot ${ssid} is on.`)}
        />
      )}
    </Panel>
  );
}

function RouterBatteryChip({ b }: { b: { percent: number; approximate: boolean; charging: boolean | null; network: string | null } }) {
  const low = b.percent <= 20 && !b.charging;
  const Icon = b.charging ? BatteryCharging : low ? BatteryLow : BatteryMedium;
  return (
    <span className={cx("ml-2 inline-flex items-center gap-1 text-meta font-normal", low ? "text-warn" : "text-fg-2")} title={`Battery of the pocket router you are connected through${b.charging ? " (charging)" : ""}${b.network ? ` · ${b.network}` : ""}`}>
      <Icon className="size-4" /> {b.approximate ? "about " : ""}
      {b.percent}% battery{b.charging ? ", charging" : ""}
    </span>
  );
}
