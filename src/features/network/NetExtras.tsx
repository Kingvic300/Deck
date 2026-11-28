// Network Manager tabs: data use per app, and DNS servers plus the hosts file.
import { useEffect, useState } from "react";
import { Ban, Plus, RotateCcw, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, Panel, Skeleton } from "../../components/ui";
import { Select } from "../../components/Select";
import { bytes, rate } from "../../utils/format";
import type { HostEntry } from "../../types/system";

export function DataUse() {
  const { data, error, refresh } = usePoll(api.dataUse, { interval: 2000 });
  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={6} />;
  const mins = Math.floor(data.sinceSecs / 60);
  const totalDown = data.apps.reduce((s, a) => s + a.downTotal, 0);
  const totalUp = data.apps.reduce((s, a) => s + a.upTotal, 0);
  const max = Math.max(1, ...data.apps.map((a) => a.downTotal + a.upTotal));
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-fg-2">
        <span className="num">
          {bytes(totalDown)} down · {bytes(totalUp)} up in the last {mins < 1 ? "minute" : mins === 1 ? "minute" : `${mins} minutes`}
        </span>
        <Button className="ml-auto h-7" variant="ghost" onClick={() => api.dataUseReset().then(refresh)}>
          <RotateCcw /> Start over
        </Button>
      </div>
      {data.apps.length === 0 ? (
        <Empty>No app is using the network right now.</Empty>
      ) : (
        <table className="num w-full">
          <thead className="text-meta text-fg-3">
            <tr>
              <th className="pb-1 text-left font-normal">App</th>
              <th className="w-28 text-right font-normal">Download now</th>
              <th className="w-28 text-right font-normal">Upload now</th>
              <th className="w-56 pl-6 text-left font-normal">Since counting started</th>
            </tr>
          </thead>
          <tbody>
            {data.apps.map((a) => (
              <tr key={a.app} className="border-t border-line-soft">
                <td className="py-1.5">
                  <span className="font-medium">{a.app}</span>
                  <span className="ml-2 text-meta text-fg-3">
                    {a.connections} connection{a.connections === 1 ? "" : "s"}
                    {a.pids.length > 0 && ` · pid ${a.pids.slice(0, 3).join(", ")}`}
                  </span>
                </td>
                <td className={cx("text-right", a.downBps > 0 ? "text-fg" : "text-fg-3")}>{rate(a.downBps)}</td>
                <td className={cx("text-right", a.upBps > 0 ? "text-fg" : "text-fg-3")}>{rate(a.upBps)}</td>
                <td className="pl-6">
                  <span className="flex items-center gap-2">
                    <span className="h-1.5 w-20 overflow-hidden rounded-full bg-line">
                      <span className="block h-full rounded-full bg-accent" style={{ width: `${((a.downTotal + a.upTotal) / max) * 100}%` }} />
                    </span>
                    <span className="text-meta text-fg-2">
                      ↓ {bytes(a.downTotal)} ↑ {bytes(a.upTotal)}
                    </span>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-meta text-fg-3">Counted from the kernel’s TCP connection counters while this tab is open, without admin rights. Traffic over UDP (QUIC, used by some browsers and video calls) is not counted, so real use can be higher.</p>
    </div>
  );
}

const PRESETS: { id: string; label: string; servers: string[]; note?: string }[] = [
  { id: "auto", label: "Automatic (from the network)", servers: [] },
  { id: "cloudflare", label: "Cloudflare 1.1.1.1", servers: ["1.1.1.1", "1.0.0.1"] },
  { id: "cloudflare-family", label: "Cloudflare for Families (blocks malware and adult sites)", servers: ["1.1.1.3", "1.0.0.3"] },
  { id: "google", label: "Google Public DNS", servers: ["8.8.8.8", "8.8.4.4"] },
  { id: "quad9", label: "Quad9 (blocks malware)", servers: ["9.9.9.9", "149.112.112.112"] },
  { id: "adguard", label: "AdGuard DNS (blocks ads and trackers)", servers: ["94.140.14.14", "94.140.15.15"] },
];
const presetOf = (servers: string[]) => PRESETS.find((p) => p.servers.join(",") === servers.join(","))?.id ?? "custom";

export function HostsDns() {
  const { data, error, refresh } = usePoll(api.hostsDns, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [entries, setEntries] = useState<HostEntry[]>([]);
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const [newIp, setNewIp] = useState("");
  const [showSystem, setShowSystem] = useState(false);
  useEffect(() => {
    if (data) setEntries(data.entries);
  }, [data]);

  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={6} />;
  const changed = JSON.stringify(entries) !== JSON.stringify(data.entries);
  const domain = newName.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const add = (ip: string) => {
    if (!domain) return;
    // Blocking example.com also blocks www.example.com.
    const names = ip === "0.0.0.0" && domain.split(".").length === 2 ? [domain, `www.${domain}`] : [domain];
    setEntries([...entries.filter((e) => !names.includes(e.name)), ...names.map((name) => ({ ip, name }))]);
    setNewName("");
    setNewIp("");
  };
  const field = "h-8 rounded-md border border-line bg-surface px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none";

  return (
    <div className="space-y-5">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="DNS servers" meta="Which servers turn names like example.com into addresses">
        {data.dns.length === 0 ? (
          <Empty>No active network connection.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.dns.map((c) => {
              const preset = presetOf(c.servers);
              return (
                <li key={c.uuid} className="flex flex-wrap items-center gap-3 py-2.5">
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block truncate font-medium">{c.connection}</span>
                    <span className="block truncate font-mono text-meta text-fg-3">in use: {c.active.join(", ") || "none"}</span>
                  </span>
                  <Select
                    label={`DNS for ${c.connection}`}
                    value={preset}
                    onChange={(id) => {
                      if (id === "custom") return setCustom({ ...custom, [c.uuid]: c.servers.join(" ") });
                      const p = PRESETS.find((x) => x.id === id)!;
                      run(api.dnsSet(c.uuid, p.servers), `${c.connection} now uses ${p.label}.`);
                    }}
                    options={[...PRESETS.map((p) => ({ value: p.id, label: p.label })), { value: "custom", label: "Custom…" }]}
                    className="min-w-72"
                  />
                  {(preset === "custom" || custom[c.uuid] != null) && (
                    <span className="flex items-center gap-2">
                      <input value={custom[c.uuid] ?? c.servers.join(" ")} onChange={(e) => setCustom({ ...custom, [c.uuid]: e.target.value })} placeholder="1.1.1.1 9.9.9.9" className={cx(field, "w-56")} spellCheck={false} />
                      <Button className="h-8" onClick={() => run(api.dnsSet(c.uuid, (custom[c.uuid] ?? "").split(/[\s,]+/).filter(Boolean)), `DNS servers saved for ${c.connection}.`).then(() => setCustom(({ [c.uuid]: _, ...rest }) => rest))}>
                        Save
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel
        title="Hosts file"
        meta="Block a site on this computer, or give a device on your network a name"
        actions={
          <Button variant="primary" className="h-7" disabled={!changed} onClick={() => run(api.hostsSet(entries), "Hosts file saved. The previous file is kept as /etc/hosts.deck-backup.")}>
            Save changes
          </Button>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !newIp && add("0.0.0.0")} placeholder="example.com or nas.home" className={cx(field, "w-64")} spellCheck={false} />
          <Button className="h-8" disabled={!domain} onClick={() => add("0.0.0.0")}>
            <Ban /> Block site
          </Button>
          <span className="text-meta text-fg-3">or</span>
          <input value={newIp} onChange={(e) => setNewIp(e.target.value)} placeholder="192.168.1.20" className={cx(field, "w-36")} spellCheck={false} />
          <Button className="h-8" disabled={!domain || !newIp.trim()} onClick={() => add(newIp.trim())}>
            <Plus /> Add name
          </Button>
        </div>
        {entries.length === 0 ? (
          <Empty>No sites blocked and no names added yet.</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {entries.map((e) => (
                <tr key={`${e.ip} ${e.name}`} className="border-t border-line-soft">
                  <td className="py-1.5 font-mono">{e.name}</td>
                  <td className="font-mono text-meta text-fg-3">{e.ip === "0.0.0.0" ? "blocked" : e.ip}</td>
                  <td className="w-10 text-right">
                    <button type="button" aria-label={`Remove ${e.name}`} onClick={() => setEntries(entries.filter((x) => x !== e))} className="text-fg-3 hover:text-fg">
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {changed && <p className="mt-2 text-meta text-warn">Not saved yet.</p>}
        <button type="button" className="mt-3 text-meta text-fg-3 hover:text-fg" onClick={() => setShowSystem((s) => !s)}>
          {showSystem ? "Hide" : "Show"} the system’s own entries ({data.system.length})
        </button>
        {showSystem && (
          <ul className="mt-2 font-mono text-meta text-fg-3">
            {data.system.map((e) => (
              <li key={`${e.ip} ${e.name}`}>
                {e.ip} {e.name}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-meta text-fg-3">Deck edits only its own marked section of /etc/hosts; the rest of the file is left as it is. Browsers with their own secure DNS setting may ignore the hosts file.</p>
      </Panel>
    </div>
  );
}
