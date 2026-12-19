import { useEffect, useMemo, useState } from "react";
import { useRouteParams } from "../../hooks/useRoute";
import { ArrowUp, ChevronRight, Download, Minus, Play, Plus, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, KV, Notice, PageHeader, Skeleton } from "../../components/ui";
import { FilterBar, FilterChip, NoMatches, ResultCount, SearchField, Segmented } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { Tabs } from "../../components/Tabs";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { HistoryEntry, Package } from "../../types/system";

type Tab = "apps" | "installed" | "get" | "orphans" | "history" | "repos";
type Msg = { tone: "info" | "warn"; text: string } | null;

const SOURCE_LABEL: Record<string, string> = { apt: "APT", flatpak: "Flatpak", snap: "Snap", appimage: "AppImage" };

export default function Applications() {
  const [tab, setTab] = useState<Tab>("apps");
  const [msg, setMsg] = useState<Msg>(null);
  // Opened from another page: #/applications?q=firefox (apps) or ?pkg=nginx (installed packages).
  const [seed, setSeed] = useState({ q: "", n: 0 });
  useRouteParams((p) => {
    setTab(p.pkg ? "installed" : "apps");
    setSeed((s) => ({ q: p.pkg ?? p.q ?? "", n: s.n + 1 }));
  });
  return (
    <div>
      <PageHeader title="Applications" subtitle="Desktop apps and packages from APT, Flatpak, Snap and AppImage. Installing and removing asks for authorization." />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "apps", label: "Apps" },
          { id: "installed", label: "Installed packages" },
          { id: "get", label: "Get apps" },
          { id: "orphans", label: "Unused dependencies" },
          { id: "history", label: "History" },
          { id: "repos", label: "Sources" },
        ]}
      />
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {tab === "apps" && <Apps key={seed.n} onMsg={setMsg} initialQuery={seed.q} />}
      {tab === "installed" && <InstalledTab key={seed.n} onMsg={setMsg} initialQuery={seed.q} />}
      {tab === "get" && <GetApps onMsg={setMsg} />}
      {tab === "orphans" && <Orphans onMsg={setMsg} />}
      {tab === "history" && <History />}
      {tab === "repos" && <Repos />}
    </div>
  );
}

function Apps({ onMsg, initialQuery = "" }: { onMsg: (m: Msg) => void; initialQuery?: string }) {
  const { data, error } = usePoll(api.apps, { interval: null });
  const [q, setQ] = useState(initialQuery);
  const [icons, setIcons] = useState<Record<string, string>>({});
  useEffect(() => {
    const paths = [...new Set((data ?? []).map((a) => a.iconPath).filter((p): p is string => !!p))];
    if (!paths.length) return;
    api
      .icons(paths)
      .then((urls) => setIcons(Object.fromEntries(paths.map((p, i) => [p, urls[i]]).filter(([, u]) => u) as [string, string][])))
      .catch(() => {});
  }, [data]);
  const match = matcher(q);
  const list = (data ?? []).filter((a) => match(a.name, a.comment));
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div>
      <FilterBar>
        <SearchField value={q} onChange={setQ} placeholder="Filter apps" />
        {data && <ResultCount shown={list.length} total={data.length} noun="apps" className="ml-auto" />}
      </FilterBar>
      {!data && <Skeleton variant="cards" />}
      {data && !list.length && <NoMatches query={q} noun="apps" onClear={() => setQ("")} />}
      <ul className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(17rem, 1fr))" }}>
        {list.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            {a.iconPath && icons[a.iconPath] ? <img src={icons[a.iconPath]} alt="" className="size-9 shrink-0 object-contain" /> : <span className="grid size-9 shrink-0 place-items-center rounded-md bg-raised text-meta font-semibold text-fg-3">{a.name.slice(0, 2)}</span>}
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{a.name}</div>
              <div className="truncate text-meta text-fg-3" title={a.comment ?? a.exec ?? ""}>
                {a.comment ?? a.exec}
              </div>
              <div className="text-meta text-fg-3">{a.source === "system" ? "System" : a.source === "user" ? "Your apps" : SOURCE_LABEL[a.source] ?? a.source}</div>
            </div>
            <button
              type="button"
              title={`Open ${a.name}`}
              aria-label={`Open ${a.name}`}
              onClick={() => api.launch(a.id).then(() => onMsg({ tone: "info", text: `Started ${a.name}.` })).catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))}
              className="grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-accent"
            >
              <Play className="size-4" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InstalledTab({ onMsg, initialQuery = "" }: { onMsg: (m: Msg) => void; initialQuery?: string }) {
  const { data, error, loading, refresh } = usePoll(api.installed, { interval: null });
  const [source, setSource] = useState<"apt" | "flatpak" | "snap" | "appimage">("apt");
  const [q, setQ] = useState(initialQuery);
  // A package a link named may have been installed as a dependency: show all of them.
  const [manual, setManual] = useState(!initialQuery);
  const [sort, setSort] = useState<"name" | "size">("name");
  const [sel, setSel] = useState<Package | null>(null);
  const [remove, setRemove] = useState<Package | null>(null);
  const [busy, setBusy] = useState(false);

  const all = data?.[source] ?? null;
  const list = useMemo(() => {
    const match = matcher(q);
    const x = (all ?? []).filter((p) => match(p.name, p.summary) && (source !== "apt" || !manual || p.manual));
    return x.sort((a, b) => (sort === "size" ? (b.size ?? 0) - (a.size ?? 0) : a.name.localeCompare(b.name)));
  }, [all, q, manual, sort, source]);

  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div className="flex gap-4">
      <div className="min-w-0 flex-1">
        <FilterBar>
          <Select
            label="Package source"
            value={source}
            onChange={(v) => {
              setSource(v);
              setSel(null);
            }}
            options={(["apt", "flatpak", "snap", "appimage"] as const).map((s) => ({ value: s, label: SOURCE_LABEL[s], hint: data ? (data[s] == null ? "Not installed" : `${data[s]!.length} packages`) : undefined }))}
          />
          <SearchField value={q} onChange={setQ} placeholder="Filter by name or description" />
          {source === "apt" && (
            <FilterChip pressed={manual} onChange={setManual}>
              Installed by you
            </FilterChip>
          )}
          <Select label="Sort" value={sort} onChange={setSort} options={[{ value: "name", label: "Sort by name" }, { value: "size", label: "Sort by size" }]} />
          {all && <ResultCount shown={list.length} total={all.length} noun="packages" className="ml-auto" />}
        </FilterBar>
        {loading && !data && <Skeleton count={12} />}
        {all != null && all.length > 0 && !list.length && <NoMatches query={q} noun="packages" onClear={() => { setQ(""); setManual(false); }} />}
        {all == null && !loading && <Empty>{SOURCE_LABEL[source]} is not installed on this system.</Empty>}
        <table className="num w-full">
          <tbody>
            {list.slice(0, 1500).map((p) => (
              <tr key={p.id} onClick={() => setSel(p)} className={cx("cursor-default border-t border-line-soft", sel?.id === p.id ? "bg-accent/14" : "hover:bg-hover")}>
                <td className="max-w-80 truncate py-1.5 pl-2 font-medium" title={p.name}>{p.name}</td>
                <td className="w-full max-w-0 truncate px-3 text-fg-3" title={p.summary || p.origin || undefined}>{p.summary || p.origin}</td>
                <td className="max-w-48 min-w-32 truncate font-mono text-meta text-fg-2" title={p.version}>{p.version}</td>
                <td className="min-w-24 pr-2 text-right whitespace-nowrap text-fg-2">{p.size != null ? bytes(p.size) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length > 1500 && <p className="mt-2 text-fg-3">Showing the first 1,500. Filter to narrow the list.</p>}
      </div>
      {sel && <PackagePanel p={sel} busy={busy} onClose={() => setSel(null)} onRemove={() => setRemove(sel)} />}
      {remove && (
        <ConfirmDialog
          title={`Remove ${remove.name}?`}
          body={remove.source === "appimage" ? "The AppImage file moves to the Trash." : `${SOURCE_LABEL[remove.source]} removes the package. Your personal files and settings are kept. Packages that depend on it may be removed too; APT refuses if essential packages would go.`}
          confirm="Remove"
          danger
          onClose={() => setRemove(null)}
          onConfirm={() => {
            const p = remove;
            setBusy(true);
            onMsg({ tone: "info", text: `Removing ${p.name}…` });
            api
              .pkgRemove(p.source, p.id)
              .then(() => {
                onMsg({ tone: "info", text: `Removed ${p.name}.` });
                setSel(null);
                refresh();
              })
              .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
              .finally(() => setBusy(false));
          }}
        />
      )}
    </div>
  );
}

function PackagePanel({ p, busy, onClose, onRemove }: { p: Package; busy: boolean; onClose: () => void; onRemove: () => void }) {
  const { data } = usePoll(() => (p.source === "apt" ? api.pkgDetails(p.name) : Promise.resolve(null)), { interval: null, deps: [p.id] });
  const field = (k: string) => data?.show.split("\n").find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2);
  return (
    <aside className="w-96 shrink-0 self-start rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-title font-semibold">{p.name}</h2>
          <p className="font-mono text-meta text-fg-3">
            {SOURCE_LABEL[p.source]} · {p.version}
          </p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      {p.summary && <p className="mb-3 text-fg-2">{p.summary}</p>}
      <KV
        rows={[
          ["Size", p.size != null ? bytes(p.size) : null],
          ["Installed by", p.manual == null ? null : p.manual ? "You" : "As a dependency"],
          ["Source", p.origin ?? field("Section") ?? null],
          ["Maintainer", field("Maintainer") ?? null],
          ["Homepage", field("Homepage") ?? null],
        ].filter(([, v]) => v != null) as [string, string][]}
      />
      {data && (
        <div className="mt-4 space-y-3 text-meta">
          <div>
            <div className="mb-1 text-fg-3">Depends on ({data.depends.length})</div>
            <div className="selectable max-h-32 overflow-y-auto font-mono">{data.depends.join(", ") || "Nothing"}</div>
          </div>
          <div>
            <div className="mb-1 text-fg-3">Needed by installed packages ({data.requiredBy.length})</div>
            <div className="selectable max-h-32 overflow-y-auto font-mono">{data.requiredBy.join(", ") || "Nothing"}</div>
          </div>
        </div>
      )}
      <Button className="mt-4 text-bad" disabled={busy} onClick={onRemove}>
        <Trash2 /> Remove…
      </Button>
    </aside>
  );
}

function GetApps({ onMsg }: { onMsg: (m: Msg) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Package[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Package | null>(null);
  const search = () => {
    setBusy(true);
    api
      .pkgSearch(q)
      .then(setResults)
      .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(false));
  };
  return (
    <div>
      <form
        className="mb-4 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <SearchField className="w-96" value={q} onChange={setQ} placeholder="Search APT, Flathub and the Snap Store" />
        <Button type="submit" variant="primary" disabled={busy || q.trim().length < 2}>
          {busy ? "Searching…" : "Search"}
        </Button>
      </form>
      {results && results.length === 0 && <Empty>No packages match “{q}”.</Empty>}
      {results && (
        <table className="w-full">
          <tbody>
            {results.map((p) => (
              <tr key={`${p.source}:${p.id}`} className="border-t border-line-soft">
                <td className="min-w-20 py-2 text-meta whitespace-nowrap text-fg-3">{SOURCE_LABEL[p.source]}</td>
                <td className="max-w-80 truncate font-medium" title={p.name}>{p.name}</td>
                <td className="w-full max-w-0 truncate px-3 text-fg-2" title={p.summary}>
                  {p.summary}
                </td>
                <td className="max-w-40 min-w-28 truncate font-mono text-meta text-fg-3" title={p.version}>{p.version}</td>
                <td className="w-28 text-right">
                  <Button disabled={installing !== null} onClick={() => setConfirm(p)}>
                    <Download /> {installing === p.id ? "Installing…" : "Install"}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Install ${confirm.name}?`}
          body={`${SOURCE_LABEL[confirm.source]} will download and install ${confirm.id}${confirm.source === "apt" ? " and its required dependencies" : ""}. ${confirm.source === "apt" ? "You will be asked for your password." : ""}`}
          confirm="Install"
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const p = confirm;
            setInstalling(p.id);
            onMsg({ tone: "info", text: `Installing ${p.name}. Large apps can take a few minutes…` });
            api
              .pkgInstall(p.source, p.id)
              .then(() => onMsg({ tone: "info", text: `Installed ${p.name}.` }))
              .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
              .finally(() => setInstalling(null));
          }}
        />
      )}
    </div>
  );
}

function Orphans({ onMsg }: { onMsg: (m: Msg) => void }) {
  const { data, error, loading, refresh } = usePoll(api.orphans, { interval: null });
  const [confirm, setConfirm] = useState(false);
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div>
      <p className="mb-3 text-fg-2">Packages installed as dependencies that nothing needs any more, as reported by `apt-get autoremove`.</p>
      {loading && <Skeleton count={6} />}
      {data && data.length === 0 && <Empty>No unused dependencies.</Empty>}
      {data && data.length > 0 && (
        <>
          <ul className="mb-4 columns-2 font-mono text-meta md:columns-3">
            {data.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <Button onClick={() => setConfirm(true)}>Remove {data.length} packages…</Button>
        </>
      )}
      {confirm && data && (
        <ConfirmDialog
          title={`Remove ${data.length} unused packages?`}
          body="Runs apt-get autoremove. Asks for your password."
          confirm="Remove"
          onClose={() => setConfirm(false)}
          onConfirm={() =>
            api
              .autoremove()
              .then(() => {
                onMsg({ tone: "info", text: "Unused dependencies removed." });
                refresh();
              })
              .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
          }
        />
      )}
    </div>
  );
}

type HistoryKind = "install" | "upgrade" | "remove";
const KIND_LOOK: Record<HistoryKind, { verb: string; icon: typeof Plus; tone: string }> = {
  install: { verb: "Installed", icon: Plus, tone: "text-ok bg-ok/12" },
  upgrade: { verb: "Updated", icon: ArrowUp, tone: "text-accent bg-accent/12" },
  remove: { verb: "Removed", icon: Minus, tone: "text-bad bg-bad/12" },
};

/** What apt was asked for, e.g. "install -y ./Txio_1.0.1_amd64.deb vlc" → ["txio", "vlc"]. */
function requested(h: HistoryEntry): string[] {
  const words = (h.command ?? "").split(/\s+/);
  const verb = words.findIndex((w) => /^(install|reinstall|remove|purge|upgrade|full-upgrade|dist-upgrade|autoremove)$/.test(w));
  if (verb < 0) return [];
  const out: string[] = [];
  for (let i = verb + 1; i < words.length; i++) {
    const w = words[i];
    if (!w) continue;
    if (w === "-o") {
      i++;
      continue;
    }
    if (w.startsWith("-")) continue;
    // A .deb file: its name before the version, matched to the package it installed.
    const name = w.endsWith(".deb") ? (w.split("/").pop() ?? w).split("_")[0] : w.replace(/[:=].*$/, "");
    out.push(h.packages.find((p) => p.toLowerCase() === name.toLowerCase()) ?? name.toLowerCase());
  }
  return out;
}

function kindOf(h: HistoryEntry): HistoryKind {
  const a = h.action.toLowerCase();
  return a.startsWith("remove") || a.startsWith("purge") ? "remove" : a.startsWith("install") ? "install" : a.includes("upgrade") ? "upgrade" : "install";
}

const listNames = (n: string[]) => (n.length <= 1 ? n.join("") : n.length === 2 ? `${n[0]} and ${n[1]}` : `${n.slice(0, 2).join(", ")} and ${n.length - 2} more`);

function dayLabel(date: string): string {
  const d = new Date(date.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return date.slice(0, 10);
  const today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: diff < 7 ? "long" : undefined, day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

/** apt's history as a timeline: one plain sentence per change, grouped by day. */
function History() {
  const { data, error } = usePoll(api.pkgHistory, { interval: null });
  const [show, setShow] = useState<"all" | HistoryKind>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<number | null>(null);

  const rows = useMemo(
    () =>
      (data ?? []).map((h, i) => {
        const asked = requested(h);
        const main = asked.length ? asked : h.packages.slice(0, 1);
        return { h, i, kind: kindOf(h), main, extra: Math.max(0, h.packages.length - main.length) };
      }),
    [data],
  );
  const counts = useMemo(() => {
    const c = { all: rows.length, install: 0, upgrade: 0, remove: 0 };
    for (const r of rows) c[r.kind]++;
    return c;
  }, [rows]);
  const match = matcher(q);
  const shown = rows.filter((r) => (show === "all" || r.kind === show) && match(r.h.command, ...r.h.packages));
  // Consecutive rows of the same day share one heading.
  const days: { day: string; items: typeof shown }[] = [];
  for (const r of shown) {
    const day = dayLabel(r.h.date);
    if (days[days.length - 1]?.day !== day) days.push({ day, items: [] });
    days[days.length - 1].items.push(r);
  }

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton />;
  if (!data.length) return <Empty>No APT history on this system.</Empty>;
  return (
    <div>
      <FilterBar>
        <SearchField value={q} onChange={setQ} placeholder="Find a package or command" />
        <Segmented
          label="Kind of change"
          value={show}
          onChange={setShow}
          options={[
            { value: "all", label: "All", count: counts.all },
            { value: "install", label: "Installs", count: counts.install },
            { value: "upgrade", label: "Updates", count: counts.upgrade },
            { value: "remove", label: "Removals", count: counts.remove },
          ]}
        />
      </FilterBar>
      {!shown.length && <NoMatches query={q} noun="changes" onClear={() => { setQ(""); setShow("all"); }} />}
      <div className="space-y-6">
        {days.map(({ day, items }) => (
          <section key={day + items[0].i}>
            <h3 className="mb-2 px-1 text-meta font-medium text-fg-3">{day}</h3>
            <ol className="overflow-hidden rounded-lg border border-line bg-surface">
              {items.map(({ h, i, kind, main, extra }) => {
                const look = KIND_LOOK[kind];
                const expanded = open === i;
                return (
                  <li key={i} className="border-t border-line-soft first:border-t-0">
                    <button type="button" onClick={() => setOpen(expanded ? null : i)} aria-expanded={expanded} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover">
                      <span className={cx("grid size-7 shrink-0 place-items-center rounded-full", look.tone)}>
                        <look.icon className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">
                          <span className="text-fg-2">{look.verb} </span>
                          <span className="font-medium">{listNames(main)}</span>
                        </span>
                        {h.requestedBy && <span className="block truncate text-meta text-fg-3">by {h.requestedBy}</span>}
                      </span>
                      {extra > 0 && <span className="num shrink-0 rounded-full bg-raised px-2 py-0.5 text-meta text-fg-3">+{extra} {extra === 1 ? "dependency" : "dependencies"}</span>}
                      <span className="num w-12 shrink-0 text-right font-mono text-meta text-fg-3">{h.date.slice(11, 16)}</span>
                      <ChevronRight className={cx("size-4 shrink-0 text-fg-3 transition-transform", expanded && "rotate-90")} />
                    </button>
                    {expanded && (
                      <div className="border-t border-line-soft bg-bg/40 px-4 py-3 pl-14">
                        {h.command && <code className="selectable block rounded-md bg-raised px-2.5 py-1.5 font-mono text-meta break-all text-fg-2">{h.command}</code>}
                        <div className="mt-2.5 mb-1.5 text-meta text-fg-3">{h.packages.length === 1 ? "1 package" : `${h.packages.length} packages`} · {h.action}</div>
                        <div className="flex flex-wrap gap-1.5">
                          {h.packages.map((p) => (
                            <span key={p} className={cx("selectable rounded px-1.5 py-0.5 font-mono text-meta", main.includes(p) ? "bg-accent/12 text-fg" : "bg-raised text-fg-2")}>
                              {p}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        ))}
      </div>
    </div>
  );
}

function Repos() {
  const { data, error } = usePoll(api.repositories, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={6} />;
  return (
    <div>
      <p className="mb-3 text-fg-2">Where packages come from. To change them, edit the files below with administrator rights.</p>
      <table className="w-full">
        <tbody>
          {data.map((r, i) => (
            <tr key={i} className="border-t border-line-soft">
              <td className={cx("w-20 py-2 text-meta", r.enabled ? "text-ok" : "text-fg-3")}>{r.enabled ? "Enabled" : "Disabled"}</td>
              <td className="selectable font-mono text-meta break-all">{r.line}</td>
              <td className="w-72 font-mono text-meta text-fg-3">{r.file}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
