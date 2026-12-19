import { useEffect, useMemo, useState } from "react";
import { useRouteParams } from "../../hooks/useRoute";
import { Play, RotateCw, Square, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Notice, PageHeader, Skeleton } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { FilterBar, NoMatches, ResultCount, SearchField, Segmented } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { fmtDate } from "../../utils/format";
import type { Service } from "../../types/system";

type Tab = "services" | "timers" | "boot";

export default function Services() {
  const [tab, setTab] = useState<Tab>("services");
  // Opened from another page: #/services?unit=ssh.service or ?q=docker.
  const [seed, setSeed] = useState<{ q: string; unit: string | null; n: number }>({ q: "", unit: null, n: 0 });
  useRouteParams((p) => {
    setTab("services");
    setSeed((s) => ({ q: p.q ?? p.unit ?? "", unit: p.unit ?? null, n: s.n + 1 }));
  });
  return (
    <div>
      <PageHeader title="Services" subtitle="systemd units on this machine. Changing system services asks for your password." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "services", label: "Services" }, { id: "timers", label: "Timers" }, { id: "boot", label: "Boot time" }]} />
      {tab === "services" && <ServiceList key={seed.n} initialQuery={seed.q} openUnit={seed.unit} />}
      {tab === "timers" && <Timers />}
      {tab === "boot" && <BootTab />}
    </div>
  );
}

const stateTone = (s: Service) => (s.active === "failed" ? "text-bad" : s.active === "active" ? "text-ok" : "text-fg-3");

function ServiceList({ initialQuery = "", openUnit = null }: { initialQuery?: string; openUnit?: string | null }) {
  const [user, setUser] = useState(false);
  const { data, error, loading, refresh } = usePoll(() => api.services(user), { interval: null, deps: [user] });
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState<"all" | "running" | "failed" | "enabled" | "disabled">("all");
  const [sel, setSel] = useState<Service | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Open the unit a link asked for once the list has loaded ("ssh" also finds "ssh.service").
  const [want, setWant] = useState(openUnit);
  useEffect(() => {
    if (!want || !data) return;
    const s = data.find((x) => x.unit === want || x.unit === `${want}.service`);
    if (s) setSel(s);
    setWant(null);
  }, [want, data]);

  // The counts on the choices follow the search, so each says what picking it would show.
  const { list, counts } = useMemo(() => {
    const match = matcher(q);
    const found = (data ?? []).filter((s) => match(s.unit, s.description));
    const is = {
      all: () => true,
      running: (s: Service) => s.sub === "running",
      failed: (s: Service) => s.active === "failed",
      enabled: (s: Service) => s.enabled === "enabled",
      disabled: (s: Service) => s.enabled === "disabled",
    };
    const n = (k: keyof typeof is) => found.filter(is[k]).length;
    return { list: found.filter(is[filter]), counts: { all: found.length, running: n("running"), failed: n("failed"), enabled: n("enabled"), disabled: n("disabled") } };
  }, [data, q, filter]);
  const failed = (data ?? []).filter((s) => s.active === "failed").length;

  const act = (s: Service, verb: "start" | "stop" | "restart" | "enable" | "disable") => {
    setBusy(true);
    api
      .serviceAction(s.unit, verb, s.user)
      .then(() => {
        setMsg({ tone: "info", text: `${verb[0].toUpperCase()}${verb.slice(1)}: ${s.unit} done.` });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex gap-4">
      <div className="min-w-0 flex-1">
        <FilterBar>
          <Segmented label="Service scope" value={user ? "user" : "system"} onChange={(v) => { setUser(v === "user"); setSel(null); }} options={[{ value: "system", label: "System" }, { value: "user", label: "Your user" }]} />
          <SearchField value={q} onChange={setQ} placeholder="Filter services" />
          <Segmented
            label="Show"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "All", count: data ? counts.all : undefined },
              { value: "running", label: "Running", count: data ? counts.running : undefined },
              { value: "failed", label: "Failed", count: data ? counts.failed : undefined, tone: "bad" },
              { value: "enabled", label: "Start at boot", count: data ? counts.enabled : undefined },
              { value: "disabled", label: "Disabled", count: data ? counts.disabled : undefined },
            ]}
          />
          {data && <ResultCount shown={list.length} total={data.length} noun="services" className="ml-auto" />}
        </FilterBar>
        {failed > 0 && filter !== "failed" && (
          <div className="mb-3">
            <Notice tone="warn">
              {failed} service{failed > 1 ? "s have" : " has"} failed.{" "}
              <button type="button" className="text-accent hover:underline" onClick={() => setFilter("failed")}>
                Show failed
              </button>
            </Notice>
          </div>
        )}
        {msg && (
          <div className="mb-3">
            <Notice tone={msg.tone}>{msg.text}</Notice>
          </div>
        )}
        {error && <Notice tone="warn">{error}</Notice>}
        {loading && !data && <Skeleton count={12} />}
        {data && !list.length && <NoMatches query={q} noun="services" onClear={() => { setQ(""); setFilter("all"); }} />}
        {list.length > 0 && <table className="w-full">
          <thead className="text-meta text-fg-3">
            <tr>
              <th className="pb-1.5 pl-2 text-left font-normal">Service</th>
              <th className="px-3 pb-1.5 text-left font-normal">Description</th>
              <th className="pb-1.5 text-left font-normal">State</th>
              <th className="pb-1.5 text-left font-normal">At boot</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => (
              <tr key={s.unit} onClick={() => setSel(s)} className={cx("cursor-default border-t border-line-soft", sel?.unit === s.unit ? "bg-accent/14" : "hover:bg-hover")}>
                <td className="max-w-80 truncate py-1.5 pl-2 font-mono text-meta" title={s.unit}>{s.unit.replace(/\.service$/, "")}</td>
                <td className="w-full max-w-0 truncate px-3 text-fg-2" title={s.description}>{s.description}</td>
                <td className={cx("min-w-36 text-meta whitespace-nowrap", stateTone(s))}>
                  {s.active}
                  {s.sub !== s.active && s.sub !== "dead" ? ` (${s.sub})` : ""}
                </td>
                <td className="min-w-24 pr-2 text-meta text-fg-3">{s.enabled ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>}
      </div>
      {sel && <ServicePanel s={(data ?? []).find((x) => x.unit === sel.unit) ?? sel} busy={busy} onAct={act} onClose={() => setSel(null)} />}
    </div>
  );
}

function ServicePanel({ s, busy, onAct, onClose }: { s: Service; busy: boolean; onAct: (s: Service, v: "start" | "stop" | "restart" | "enable" | "disable") => void; onClose: () => void }) {
  const { data } = usePoll(() => api.serviceDetails(s.unit, s.user), { interval: 10000, deps: [s.unit, s.user, s.active] });
  const running = s.active === "active";
  const canToggle = s.enabled === "enabled" || s.enabled === "disabled";
  return (
    <aside className="sticky top-0 flex panel-tall w-120 shrink-0 flex-col self-start overflow-y-auto rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-mono text-title font-semibold">{s.unit}</h2>
          <p className="text-meta text-fg-2">{s.description}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        {running ? (
          <>
            <Button disabled={busy} onClick={() => onAct(s, "stop")}>
              <Square /> Stop
            </Button>
            <Button disabled={busy} onClick={() => onAct(s, "restart")}>
              <RotateCw /> Restart
            </Button>
          </>
        ) : (
          <Button disabled={busy} onClick={() => onAct(s, "start")}>
            <Play /> Start
          </Button>
        )}
        {canToggle && (
          <Button disabled={busy} onClick={() => onAct(s, s.enabled === "enabled" ? "disable" : "enable")}>
            {s.enabled === "enabled" ? "Don’t start at boot" : "Start at boot"}
          </Button>
        )}
      </div>
      {!canToggle && s.enabled && <p className="mb-3 text-meta text-fg-3">This unit is {s.enabled}: it starts only when another unit needs it, so it cannot be enabled or disabled directly.</p>}
      {data ? (
        <div className="space-y-4 text-meta">
          <dl className="space-y-1">
            {data.properties.map(([k, v]) => (
              <div key={k} className="flex gap-3">
                <dt className="w-36 shrink-0 text-fg-3">{k}</dt>
                <dd className="selectable min-w-0 font-mono break-all">{v}</dd>
              </div>
            ))}
          </dl>
          <div>
            <div className="mb-1 text-fg-3">Requires ({data.requires.length})</div>
            <div className="selectable font-mono text-fg-2">{data.requires.slice(0, 30).join(", ") || "Nothing"}</div>
          </div>
          <div>
            <div className="mb-1 text-fg-3">Needed by ({data.requiredBy.length})</div>
            <div className="selectable font-mono text-fg-2">{data.requiredBy.slice(0, 30).join(", ") || "Nothing"}</div>
          </div>
          <div>
            <div className="mb-1 text-fg-3">Recent log</div>
            <pre className="selectable max-h-80 overflow-auto rounded border border-line bg-raised p-2 font-mono whitespace-pre-wrap text-fg-2">{data.logs.trim() || "No log entries (you may need to be in the adm or systemd-journal group)."}</pre>
          </div>
        </div>
      ) : (
        <Skeleton count={6} />
      )}
    </aside>
  );
}

function Timers() {
  const { data, error } = usePoll(() => api.timers(false), { interval: 30000 });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton />;
  return (
    <table className="num w-full">
      <thead className="text-meta text-fg-3">
        <tr>
          <th className="pb-1 text-left font-normal">Timer</th>
          <th className="text-left font-normal">Runs</th>
          <th className="text-left font-normal">Next</th>
          <th className="text-left font-normal">Last</th>
        </tr>
      </thead>
      <tbody>
        {data.map((t) => (
          <tr key={t.unit} className="border-t border-line-soft">
            <td className="py-1.5 font-mono text-meta">{t.unit}</td>
            <td className="font-mono text-meta text-fg-2">{t.activates}</td>
            <td className="text-fg-2">{t.next ? fmtDate(t.next) : "—"}</td>
            <td className="text-fg-3">{t.last ? fmtDate(t.last) : "Never"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function BootTab() {
  const { data, error, loading } = usePoll(api.boot, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (loading || !data) return <Skeleton label="Analyzing the last boot with systemd-analyze. This takes a few seconds." showLabel />;
  const max = Math.max(1, ...data.blame.map(([, s]) => s));
  const slow = data.blame.filter(([, s]) => s >= 5);
  return (
    <div className="space-y-4">
      <pre className="selectable rounded-lg border border-line bg-surface p-3 font-mono text-meta whitespace-pre-wrap">{data.summary}</pre>
      <p className="text-fg-2">
        Default target: <span className="font-mono">{data.defaultTarget}</span>
      </p>
      {slow.length > 0 && (
        <Notice>
          {slow.map(([u]) => u).join(", ")} took 5 s or more. If you don’t need {slow.length > 1 ? "them" : "it"} at boot, you can disable {slow.length > 1 ? "them" : "it"} in Services.
          {slow.some(([u]) => u.includes("wait-online")) && " NetworkManager-wait-online only matters for services that need the network before login; many desktops can disable it."}
        </Notice>
      )}
      <div>
        <h2 className="mb-2 font-semibold">Slowest units during the last boot</h2>
        <ul className="space-y-1">
          {data.blame.map(([unit, secs]) => (
            <li key={unit} className="grid grid-cols-[18rem_1fr_5rem] items-center gap-3">
              <span className="truncate font-mono text-meta">{unit}</span>
              <span className="h-1.5 rounded-full bg-line">
                <span className={cx("block h-full rounded-full", secs >= 5 ? "bg-warn" : "bg-fg-3")} style={{ width: `${(secs / max) * 100}%` }} />
              </span>
              <span className="num text-right text-meta">{secs.toFixed(2)} s</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
