// The Network Manager's first tab: how this machine is online right now, then each adapter,
// then the addresses and saved profiles. Live rates come from the metrics stream.
import { useEffect, useState, type ReactNode } from "react";
import { undoToast } from "../../components/Toast";
import { ArrowDown, ArrowUp, BatteryCharging, BatteryLow, BatteryMedium, ChevronRight, EthernetPort, Globe, Router, ShieldCheck, Wifi, WifiOff } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { cx, KV, Panel, Toggle } from "../../components/ui";
import { bytes, rate } from "../../utils/format";
import type { NetInterface, NetOverview } from "../../types/system";

type RouterBattery = { percent: number; approximate: boolean; charging: boolean | null; network: string | null };

const isWifi = (kind: string) => kind === "802-11-wireless" || kind === "wifi";
const isUp = (i: NetInterface) => i.state.toLowerCase() === "up";
const kindLabel = (k: string) => k.replace("802-11-wireless", "Wi-Fi").replace("802-3-ethernet", "Ethernet").replace("wireguard", "WireGuard").replace("vpn", "VPN");
// IPv4 first: it is the address people look for.
const sortAddrs = (a: string[]) => [...a].sort((x, y) => Number(x.includes(":")) - Number(y.includes(":")));

/** "5.8 KiB/s" → value and unit, so the number can sit in the big readout type. */
function splitRate(bps: number): [string, string] {
  const s = rate(bps);
  const i = s.indexOf(" ");
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
}

export function Overview({
  data,
  router,
  publicIp,
  onPublicIp,
  act,
}: {
  data: NetOverview;
  router: RouterBattery | null | undefined;
  publicIp: string | null;
  onPublicIp: (v: string) => void;
  act: (p: Promise<unknown>, ok: string) => void;
}) {
  const m = useMetrics();
  // Optimistic switches: a connection shows its new state at once while NetworkManager works.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  useEffect(() => setPending({}), [data]);
  const flip = (name: string, on: boolean) => {
    setPending((p) => ({ ...p, [name]: on }));
    const run = (up: boolean) => api.netConnection(up ? "up" : "down", name);
    // On failure go back now; on success the next data from NetworkManager replaces it.
    const settle = () => setPending(({ [name]: _, ...rest }) => rest);
    if (on) act(run(true).catch((e) => { settle(); throw e; }), `${name} connected.`);
    else
      run(false)
        .then(() => {
          act(Promise.resolve(), `${name} disconnected.`);
          undoToast(`Disconnected ${name}.`, () => run(true).then(() => act(Promise.resolve(), `${name} connected.`)), `Reconnected ${name}.`);
        })
        .catch((e) => {
          settle();
          act(Promise.reject(e), "");
        });
  };
  const wifi = data.wifi.find((w) => w.active);
  const interfaces = data.interfaces
    .filter((i) => (i.kind !== "Loopback" && !i.kind.startsWith("Virtual")) || i.kind.startsWith("VPN"))
    .sort((a, b) => Number(isUp(b)) - Number(isUp(a)) || Number(b.name === data.gatewayDevice) - Number(a.name === data.gatewayDevice));
  const live = (name: string) => m?.network.find((n) => n.name === name);
  const totals = interfaces.reduce((t, i) => {
    const l = live(i.name);
    return l ? { rx: t.rx + l.rxBps, tx: t.tx + l.txBps } : t;
  }, { rx: 0, tx: 0 });
  const via = interfaces.find((i) => i.name === data.gatewayDevice);
  const vpns = data.connections.filter((c) => c.vpn);
  const saved = [...data.connections].sort((a, b) => Number(b.active) - Number(a.active));
  const [down, downUnit] = splitRate(totals.rx);
  const [up, upUnit] = splitRate(totals.tx);

  return (
    <div className="space-y-6">
      {/* How this machine is online, in one line of readouts. */}
      <section className="grid grid-cols-2 divide-line overflow-hidden rounded-lg border border-line bg-surface md:grid-cols-4 md:divide-x">
        <Cell label="Online through">
          <div className="flex min-w-0 items-center gap-2">
            {wifi ? <Wifi className="size-5 shrink-0 text-accent" /> : via ? <EthernetPort className="size-5 shrink-0 text-accent" /> : <WifiOff className="size-5 shrink-0 text-fg-3" />}
            <span className="truncate text-title font-semibold">{wifi?.ssid ?? (via ? "Wired" : "Offline")}</span>
          </div>
          <div className="num truncate text-meta text-fg-3">
            {via ? [via.name, wifi && `${wifi.signal}% signal`, wifi?.rate].filter(Boolean).join(" · ") : "No default route"}
          </div>
        </Cell>
        <Cell label="Download">
          <Big icon={<ArrowDown className="size-4" />} value={down} unit={downUnit} />
        </Cell>
        <Cell label="Upload">
          <Big icon={<ArrowUp className="size-4" />} value={up} unit={upUnit} />
        </Cell>
        {router && wifi ? (
          <Cell label="Hotspot battery">
            <HotspotBattery b={router} />
          </Cell>
        ) : (
          <Cell label="Gateway">
            <div className="selectable num truncate font-mono text-title">{data.gateway ?? "None"}</div>
            <div className="truncate text-meta text-fg-3">{data.gatewayDevice ? `via ${data.gatewayDevice}` : "No router"}</div>
          </Cell>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="Adapters" meta={`${interfaces.filter(isUp).length} of ${interfaces.length} up`}>
          <ul className="-mx-4 -my-3 divide-y divide-line-soft">
            {interfaces.map((i) => (
              <Adapter key={i.name} i={i} live={live(i.name)} gateway={i.name === data.gatewayDevice} />
            ))}
          </ul>
        </Panel>

        <div className="space-y-6">
          <Panel title="Addresses">
            <KV
              rows={[
                ["Gateway", data.gateway ?? "None"],
                ["DNS servers", data.dns.join(", ") || "None"],
                [
                  "Public IP",
                  publicIp ?? (
                    <button type="button" className="inline-flex items-center gap-1 text-accent hover:underline" onClick={() => api.publicIp().then(onPublicIp).catch((e) => onPublicIp(errorMessage(e)))}>
                      <Globe className="size-3.5" /> Look up
                      <span className="text-fg-3">(asks api.ipify.org)</span>
                    </button>
                  ),
                ],
                ["VPN", vpns.length ? vpns.map((v) => `${v.name} (${v.active ? "connected" : "off"})`).join(", ") : <span className="text-fg-3">None configured</span>],
              ]}
            />
          </Panel>

          {saved.length > 0 && (
            <Panel title="Saved connections" meta={`${saved.length} in NetworkManager`}>
              <ul className="-mx-4 -my-3 divide-y divide-line-soft">
                {saved.map((c) => {
                  const Icon = c.vpn ? ShieldCheck : isWifi(c.kind) ? Wifi : EthernetPort;
                  return (
                    <li key={c.name} className="flex items-center gap-3 px-4 py-2.5">
                      <Icon className={cx("size-4 shrink-0", c.active ? "text-accent" : "text-fg-3")} />
                      <div className="min-w-0 flex-1">
                        <div className={cx("truncate", c.active && "font-medium")}>{c.name}</div>
                        <div className="truncate text-meta text-fg-3">
                          {kindLabel(c.kind)}
                          {c.active && c.device && ` · connected on ${c.device}`}
                        </div>
                      </div>
                      <Toggle label={`${c.active ? "Disconnect" : "Connect"} ${c.name}`} checked={pending[c.name] ?? c.active} onChange={(on) => flip(c.name, on)} />
                    </li>
                  );
                })}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </div>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 border-line px-4 py-3 max-md:odd:border-r max-md:[&:nth-child(-n+2)]:border-b">
      <div className="mb-1 text-meta text-fg-3">{label}</div>
      {children}
    </div>
  );
}

function Big({ icon, value, unit }: { icon: ReactNode; value: string; unit: string }) {
  return (
    <div className="flex items-baseline gap-1.5 font-mono">
      <span className="self-center text-fg-3">{icon}</span>
      <span className="num text-readout font-medium tracking-tight">{value}</span>
      <span className="text-body text-fg-2">{unit}</span>
    </div>
  );
}

function HotspotBattery({ b }: { b: RouterBattery }) {
  const low = b.percent <= 20 && !b.charging;
  const Icon = b.charging ? BatteryCharging : low ? BatteryLow : BatteryMedium;
  return (
    <>
      <div className={cx("flex items-baseline gap-1.5 font-mono", low ? "text-warn" : "text-fg")} title={`Battery of the pocket router you are connected through${b.network ? ` · ${b.network}` : ""}`}>
        <Icon className="size-4 self-center text-fg-3" />
        <span className="num text-readout font-medium tracking-tight">
          {b.approximate && <span className="text-body text-fg-2">~</span>}
          {b.percent}
        </span>
        <span className="text-body text-fg-2">%</span>
      </div>
      <div className="truncate text-meta text-fg-3">{b.charging ? "Charging" : low ? "Low, plug it in" : b.approximate ? "Estimate from the router" : "Pocket router"}</div>
    </>
  );
}

function Adapter({ i, live, gateway }: { i: NetInterface; live?: { rxBps: number; txBps: number }; gateway: boolean }) {
  const on = isUp(i);
  const addrs = sortAddrs(i.addresses);
  const Icon = i.kind.startsWith("VPN") ? ShieldCheck : i.kind.toLowerCase().includes("wi") ? Wifi : EthernetPort;
  const errors = i.rxErrors + i.txErrors;
  return (
    <li className={cx("px-4 py-3", !on && "text-fg-2")}>
      <div className="flex items-center gap-3">
        <span className={cx("grid size-8 shrink-0 place-items-center rounded-md", on ? "bg-accent/12 text-accent" : "bg-raised text-fg-3")}>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-mono font-medium text-fg">{i.name}</span>
            <span className="text-meta text-fg-3">{i.kind}</span>
            {gateway && (
              <span className="inline-flex items-center gap-1 rounded bg-raised px-1.5 text-meta text-fg-2" title="The default route leaves through this adapter">
                <Router className="size-3" /> default route
              </span>
            )}
          </div>
          <div className="selectable num truncate font-mono text-meta text-fg-2">{addrs[0] ?? (on ? "No address" : "Not connected")}</div>
        </div>
        {on && live ? (
          <div className="num shrink-0 text-right font-mono text-meta">
            <div><span className="text-fg-3">↓</span> {rate(live.rxBps)}</div>
            <div><span className="text-fg-3">↑</span> {rate(live.txBps)}</div>
          </div>
        ) : (
          <span className="shrink-0 text-meta text-fg-3">{i.state.toLowerCase()}</span>
        )}
      </div>
      <details className="group mt-2 pl-11" open={on}>
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-meta text-fg-3 hover:text-fg-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" /> Details
        </summary>
        <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">
          <Fact k="MAC" v={i.mac} mono />
          <Fact k="Driver" v={i.driver} />
          <Fact k="MTU" v={String(i.mtu)} mono />
          {i.speedMbps ? <Fact k="Link speed" v={`${i.speedMbps} Mbit/s`} /> : null}
          <Fact k="Received" v={bytes(i.rxBytes)} hint="since boot" />
          <Fact k="Sent" v={bytes(i.txBytes)} hint="since boot" />
          <Fact k="Errors" v={errors ? `${i.rxErrors} in, ${i.txErrors} out` : "None"} warn={errors > 0} />
          {addrs.length > 1 && (
            <div className="col-span-full min-w-0">
              <dt className="text-meta text-fg-3">Other addresses</dt>
              <dd className="selectable num break-all font-mono text-meta">{addrs.slice(1).join(", ")}</dd>
            </div>
          )}
        </dl>
      </details>
    </li>
  );
}

function Fact({ k, v, hint, mono, warn }: { k: string; v: string | null; hint?: string; mono?: boolean; warn?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-meta text-fg-3">
        {k}
        {hint && <span className="text-fg-3/70"> · {hint}</span>}
      </dt>
      <dd className={cx("selectable num truncate", mono && "font-mono", warn && "text-warn", !v && "text-fg-3")}>{v ?? "Unknown"}</dd>
    </div>
  );
}
