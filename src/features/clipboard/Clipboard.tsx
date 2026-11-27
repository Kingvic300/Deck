import { useEffect, useMemo, useState } from "react";
import { Copy, Pin, PinOff, Search, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useSettings } from "../../stores/settings";
import { Button, cx, Empty, Notice, PageHeader, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { timeAgo } from "../../utils/format";

export default function Clipboard() {
  const { settings, set } = useSettings();
  const { data, error, refresh } = usePoll(api.clipboard, { interval: null });
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [clear, setClear] = useState(false);
  const [exclude, setExclude] = useState("");

  useEffect(() => {
    let un: (() => void) | undefined;
    api.onClipboard(refresh).then((u) => (un = u));
    return () => un?.();
  }, [refresh]);
  useEffect(() => {
    if (data) setExclude(data[1].join(", "));
  }, [data]);

  const items = useMemo(() => (data?.[0] ?? []).filter((i) => !q || i.text.toLowerCase().includes(q.toLowerCase())), [data, q]);
  if (error) return <Notice tone="warn">{error}</Notice>;

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Clipboard" subtitle="History of text you copy, stored only on this computer. Off until you turn it on." />
      {msg && <Notice>{msg}</Notice>}
      <Panel>
        <SettingRow title="Keep clipboard history" description="Deck checks the clipboard once a second while it is running and keeps the last 200 texts. Images are not stored.">
          <Toggle label="Clipboard history" checked={settings.clipboardHistory} onChange={(v) => set("clipboardHistory", v)} />
        </SettingRow>
        <SettingRow title="Never record from these apps" description="Copies made while one of these windows is active are skipped (window class, comma separated). Password managers are listed by default.">
          <span className="flex gap-2">
            <input value={exclude} onChange={(e) => setExclude(e.target.value)} className="h-8 w-72 rounded-md border border-line-strong bg-raised px-2 font-mono text-meta focus-visible:border-accent focus-visible:outline-none" />
            <Button onClick={() => api.clipExclude(exclude.split(",").map((s) => s.trim()).filter(Boolean)).then(() => setMsg("Exclusions saved.")).catch((e) => setMsg(errorMessage(e)))}>Save</Button>
          </span>
        </SettingRow>
      </Panel>
      <Panel
        title="History"
        meta={data ? `${data[0].length} items` : undefined}
        actions={
          <>
            <label className="flex h-7 w-56 items-center gap-2 rounded-md border border-line bg-surface px-2 focus-within:border-accent">
              <Search className="size-3.5 text-fg-3" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search history" className="w-full bg-transparent text-fg focus-visible:outline-none" />
            </label>
            <Button className="h-7" variant="ghost" disabled={!data?.[0].length} onClick={() => setClear(true)}>
              Clear all
            </Button>
          </>
        }
      >
        {!data ? (
          <Skeleton count={6} />
        ) : items.length === 0 ? (
          <Empty>{settings.clipboardHistory ? "Nothing copied yet." : "History is off."}</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {items.map((i) => (
              <li key={i.id} className="group flex items-start gap-3 py-2">
                <pre className={cx("selectable max-h-24 min-w-0 flex-1 overflow-hidden font-mono text-meta whitespace-pre-wrap", i.pinned ? "text-fg" : "text-fg-2")}>{i.text.length > 600 ? `${i.text.slice(0, 600)}…` : i.text}</pre>
                <span className="w-20 shrink-0 text-right text-meta text-fg-3">{timeAgo(i.at)}</span>
                <span className="flex shrink-0 gap-0.5">
                  <button type="button" title="Copy again" aria-label="Copy again" onClick={() => api.clipCopy(i.id).then(() => setMsg("Copied to the clipboard.")).catch((e) => setMsg(errorMessage(e)))} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg">
                    <Copy className="size-4" />
                  </button>
                  <button type="button" title={i.pinned ? "Unpin" : "Pin (kept when clearing old items)"} aria-label={i.pinned ? "Unpin" : "Pin"} onClick={() => api.clipPin(i.id, !i.pinned).then(refresh)} className={cx("grid size-7 place-items-center rounded hover:bg-hover hover:text-fg", i.pinned ? "text-accent" : "text-fg-3")}>
                    {i.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                  </button>
                  <button type="button" title="Delete" aria-label="Delete" onClick={() => api.clipDelete(i.id).then(refresh)} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                    <Trash2 className="size-4" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {clear && <ConfirmDialog title="Clear the clipboard history?" body="All stored items, including pinned ones, are deleted." confirm="Clear" danger onClose={() => setClear(false)} onConfirm={() => api.clipDelete(null).then(refresh)} />}
    </div>
  );
}
