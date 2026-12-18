import { useMemo, useState } from "react";
import { Download, RefreshCw, ShieldAlert } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Readout, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { duration } from "../../utils/format";
import { FilterBar, FilterChip, NoMatches, ResultCount, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import type { Update } from "../../types/system";

export default function Updates() {
  const { data, error, loading, refresh } = usePoll(api.updates, { interval: null });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [onlySecurity, setOnlySecurity] = useState(false);
  const [confirm, setConfirm] = useState<Update[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);

  const updates = data?.updates ?? [];
  const key = (u: Update) => `${u.source}:${u.name}`;
  const match = useMemo(() => matcher(q), [q]);
  const list = useMemo(() => updates.filter((u) => match(u.name, u.source) && (!onlySecurity || u.security)).sort((a, b) => Number(b.security) - Number(a.security) || a.name.localeCompare(b.name)), [updates, match, onlySecurity]);
  const filtered = list.length !== updates.length;
  const allShown = list.length > 0 && list.every((u) => sel.has(key(u)));
  // What the main button installs: the ticked updates, else the ones the filters show.
  const target = sel.size ? updates.filter((u) => sel.has(key(u))) : list;
  const security = updates.filter((u) => u.security).length;
  const age = data?.listsAgeSecs;

  const install = (items: Update[]) => {
    const bySource = new Map<string, string[]>();
    for (const u of items) bySource.set(u.source, [...(bySource.get(u.source) ?? []), u.name]);
    setBusy("install");
    setMsg({ tone: "info", text: `Installing ${items.length} updates. This can take a while…` });
    (async () => {
      for (const [source, names] of bySource) await api.updatesInstall(source, names);
    })()
      .then(() => {
        setMsg({ tone: "info", text: `Installed ${items.length} updates.` });
        setSel(new Set());
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(null));
  };

  return (
    <div>
      <PageHeader
        title="Updates"
        subtitle="Review pending updates before installing them. Nothing installs automatically."
        actions={
          <>
            <Button
              disabled={busy !== null}
              title="Runs apt-get update (asks for your password)"
              onClick={() => {
                setBusy("refresh");
                api
                  .updatesRefresh()
                  .then(() => refresh())
                  .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
                  .finally(() => setBusy(null));
              }}
            >
              <RefreshCw /> {busy === "refresh" ? "Checking…" : "Check for updates"}
            </Button>
            <Button variant="primary" disabled={busy !== null || !target.length} onClick={() => setConfirm(target)}>
              <Download /> {sel.size ? `Install ${target.length} selected` : filtered ? `Install ${target.length} shown` : "Install all"}
            </Button>
          </>
        }
      />
      {error && <Notice tone="warn">{error}</Notice>}
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {loading && !data && <Skeleton label="Reading pending updates…" />}
      {data && (
        <>
          <div className="mb-4 flex items-end gap-10">
            <Readout value={updates.length} unit="updates" label={age != null ? `package lists refreshed ${duration(age)} ago` : undefined} />
            <Readout value={security} unit="security" label={security ? "from security repositories" : "none marked as security"} tone={security ? "warn" : undefined} />
          </div>
          {age != null && age > 86400 * 3 && (
            <div className="mb-3">
              <Notice>The package lists are {duration(age)} old, so this list may be incomplete. Use “Check for updates” to refresh them.</Notice>
            </div>
          )}
          {updates.length > 0 && (
            <FilterBar>
              <SearchField value={q} onChange={setQ} placeholder="Filter packages" />
              <FilterChip pressed={onlySecurity} onChange={setOnlySecurity}>
                <ShieldAlert /> Security only
              </FilterChip>
              {sel.size > 0 && (
                <Button variant="ghost" onClick={() => setSel(new Set())}>
                  Clear selection
                </Button>
              )}
              <ResultCount shown={list.length} total={updates.length} noun="updates" className="ml-auto" />
            </FilterBar>
          )}
          {updates.length === 0 ? (
            <Empty>Everything is up to date.</Empty>
          ) : list.length === 0 ? (
            <NoMatches query={q} noun="updates" onClear={() => { setQ(""); setOnlySecurity(false); }} />
          ) : (
            <table className="num w-full">
              <thead className="text-meta text-fg-3">
                <tr>
                  <th className="w-8 pb-1 text-left font-normal">
                    <input type="checkbox" aria-label="Select all shown"
                      checked={allShown}
                      onChange={() => {
                        const n = new Set(sel);
                        for (const u of list) allShown ? n.delete(key(u)) : n.add(key(u));
                        setSel(n);
                      }} />
                  </th>
                  <th className="text-left font-normal">Package</th>
                  <th className="text-left font-normal">Installed</th>
                  <th className="text-left font-normal">New</th>
                  <th className="text-left font-normal">From</th>
                </tr>
              </thead>
              <tbody>
                {list.map((u) => {
                  const k = key(u);
                  return (
                    <tr key={k} className={cx("border-t border-line-soft", sel.has(k) && "bg-accent/10")}>
                      <td className="py-1.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${u.name}`}
                          checked={sel.has(k)}
                          onChange={() => {
                            const n = new Set(sel);
                            if (n.has(k)) n.delete(k);
                            else n.add(k);
                            setSel(n);
                          }}
                        />
                      </td>
                      <td>
                        <span className="flex items-center gap-2">
                          {u.security && <ShieldAlert className="size-3.5 text-warn" aria-label="Security update" />}
                          <span className="font-medium">{u.name}</span>
                          <span className="text-meta text-fg-3">{u.source}</span>
                        </span>
                      </td>
                      <td className="font-mono text-meta text-fg-3">{u.current ?? "—"}</td>
                      <td className="font-mono text-meta">{u.available}</td>
                      <td className="text-meta text-fg-3">{u.origin}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Install ${confirm.length} updates?`}
          body={`${confirm.filter((u) => u.source === "apt").length} APT, ${confirm.filter((u) => u.source === "flatpak").length} Flatpak and ${confirm.filter((u) => u.source === "snap").length} Snap updates. APT asks for your password. Running apps keep their old version until restarted.`}
          confirm="Install"
          onClose={() => setConfirm(null)}
          onConfirm={() => install(confirm)}
        />
      )}
    </div>
  );
}
