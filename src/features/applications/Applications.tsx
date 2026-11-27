import { useEffect, useMemo, useState } from "react";
import { Download, Play, Search, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, KV, Notice, PageHeader, Toggle, Skeleton } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { Package } from "../../types/system";

type Tab = "apps" | "installed" | "get" | "orphans" | "history" | "repos";
type Msg = { tone: "info" | "warn"; text: string } | null;

const SOURCE_LABEL: Record<string, string> = { apt: "APT", flatpak: "Flatpak", snap: "Snap", appimage: "AppImage" };

export default function Applications() {
  const [tab, setTab] = useState<Tab>("apps");
  const [msg, setMsg] = useState<Msg>(null);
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
      {tab === "apps" && <Apps onMsg={setMsg} />}
      {tab === "installed" && <InstalledTab onMsg={setMsg} />}
      {tab === "get" && <GetApps onMsg={setMsg} />}
      {tab === "orphans" && <Orphans onMsg={setMsg} />}
      {tab === "history" && <History />}
      {tab === "repos" && <Repos />}
    </div>
  );
}

function Filter({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="flex h-8 w-72 items-center gap-2 rounded-md border border-line bg-surface px-2.5 focus-within:border-accent">
      <Search className="size-3.5 text-fg-3" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="w-full bg-transparent focus-visible:outline-none" />
    </label>
  );
}

function Apps({ onMsg }: { onMsg: (m: Msg) => void }) {
  const { data, error } = usePoll(api.apps, { interval: null });
  const [q, setQ] = useState("");
  const [icons, setIcons] = useState<Record<string, string>>({});
  useEffect(() => {
    const paths = [...new Set((data ?? []).map((a) => a.iconPath).filter((p): p is string => !!p))];
    if (!paths.length) return;
    api
      .icons(paths)
      .then((urls) => setIcons(Object.fromEntries(paths.map((p, i) => [p, urls[i]]).filter(([, u]) => u) as [string, string][])))
      .catch(() => {});
  }, [data]);
  const list = (data ?? []).filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase()) || a.comment?.toLowerCase().includes(q.toLowerCase()));
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <Filter value={q} onChange={setQ} placeholder="Find an app" />
        <span className="text-fg-3">{list.length} apps</span>
      </div>
      {!data && <Skeleton variant="cards" />}
      <ul className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(17rem, 1fr))" }}>
        {list.map((a) => (
          <li key={a.id} className="flex items-center gap-3 rounded-md border border-line bg-surface px-3 py-2.5">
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

function InstalledTab({ onMsg }: { onMsg: (m: Msg) => void }) {
  const { data, error, loading, refresh } = usePoll(api.installed, { interval: null });
  const [source, setSource] = useState<"apt" | "flatpak" | "snap" | "appimage">("apt");
  const [q, setQ] = useState("");
  const [manual, setManual] = useState(true);
  const [sort, setSort] = useState<"name" | "size">("name");
  const [sel, setSel] = useState<Package | null>(null);
  const [remove, setRemove] = useState<Package | null>(null);
  const [busy, setBusy] = useState(false);

  const all = data?.[source] ?? null;
  const list = useMemo(() => {
    const x = (all ?? []).filter((p) => (!q || p.name.toLowerCase().includes(q.toLowerCase()) || p.summary.toLowerCase().includes(q.toLowerCase())) && (source !== "apt" || !manual || p.manual));
    return x.sort((a, b) => (sort === "size" ? (b.size ?? 0) - (a.size ?? 0) : a.name.localeCompare(b.name)));
  }, [all, q, manual, sort, source]);

  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div className="flex gap-4">
      <div className="min-w-0 flex-1">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Select
            label="Package source"
            value={source}
            onChange={(v) => {
              setSource(v);
              setSel(null);
            }}
            options={(["apt", "flatpak", "snap", "appimage"] as const).map((s) => ({ value: s, label: SOURCE_LABEL[s], hint: data ? (data[s] == null ? "Not installed" : `${data[s]!.length} packages`) : undefined }))}
          />
          <Filter value={q} onChange={setQ} placeholder="Filter by name or description" />
          {source === "apt" && (
            <label className="flex items-center gap-2 text-fg-2">
              <Toggle label="Only packages you installed" checked={manual} onChange={setManual} /> Installed by you
            </label>
          )}
          <Select label="Sort" value={sort} onChange={setSort} options={[{ value: "name", label: "Sort by name" }, { value: "size", label: "Sort by size" }]} />
          <span className="text-fg-3">{loading ? "Loading…" : `${list.length} shown`}</span>
        </div>
        {loading && !data && <Skeleton count={12} />}
        {all == null && !loading && <Empty>{SOURCE_LABEL[source]} is not installed on this system.</Empty>}
        <table className="num w-full">
          <tbody>
            {list.slice(0, 1500).map((p) => (
              <tr key={p.id} onClick={() => setSel(p)} className={cx("cursor-default border-t border-line-soft", sel?.id === p.id ? "bg-accent/14" : "hover:bg-hover")}>
                <td className="py-1.5 pl-2 font-medium">{p.name}</td>
                <td className="max-w-0 truncate px-3 text-fg-3">{p.summary || p.origin}</td>
                <td className="w-40 truncate font-mono text-meta text-fg-2">{p.version}</td>
                <td className="w-24 pr-2 text-right text-fg-2">{p.size != null ? bytes(p.size) : ""}</td>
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
    <aside className="w-96 shrink-0 self-start rounded-md border border-line bg-surface p-4">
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
        <Filter value={q} onChange={setQ} placeholder="Search APT, Flathub and the Snap Store" />
        <Button variant="primary" disabled={busy || q.trim().length < 2}>
          {busy ? "Searching…" : "Search"}
        </Button>
      </form>
      {results && results.length === 0 && <Empty>No packages match “{q}”.</Empty>}
      {results && (
        <table className="w-full">
          <tbody>
            {results.map((p) => (
              <tr key={`${p.source}:${p.id}`} className="border-t border-line-soft">
                <td className="w-20 py-2 text-meta text-fg-3">{SOURCE_LABEL[p.source]}</td>
                <td className="font-medium">{p.name}</td>
                <td className="max-w-0 truncate px-3 text-fg-2" title={p.summary}>
                  {p.summary}
                </td>
                <td className="w-28 truncate font-mono text-meta text-fg-3">{p.version}</td>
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
    <div className="max-w-3xl">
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

function History() {
  const { data, error } = usePoll(api.pkgHistory, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton />;
  if (!data.length) return <Empty>No APT history on this system.</Empty>;
  return (
    <ul className="divide-y divide-line-soft rounded-md border border-line bg-surface">
      {data.map((h, i) => (
        <li key={i} className="px-4 py-2.5">
          <div className="flex items-baseline gap-3">
            <span className="font-medium">{h.action || "Command"}</span>
            <span className="text-meta text-fg-3">{h.packages.length} packages</span>
            <span className="num ml-auto text-meta text-fg-3">{h.date}</span>
          </div>
          {h.command && <div className="selectable truncate font-mono text-meta text-fg-2">{h.command}</div>}
          <div className="selectable mt-0.5 line-clamp-2 font-mono text-meta text-fg-3">{h.packages.join(", ")}</div>
        </li>
      ))}
    </ul>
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
