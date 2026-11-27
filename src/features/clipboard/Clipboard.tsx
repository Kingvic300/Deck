import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Image as ImageIcon, Pin, PinOff, Search, Trash2, Type, X } from "lucide-react";
import { api, assetUrl, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useSettings } from "../../stores/settings";
import { Button, cx, Empty, Notice, PageHeader, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { fmtDate, timeAgo } from "../../utils/format";

type Item = { id: number; at: number; text: string; image: string | null; pinned: boolean };
type Filter = "all" | "text" | "image";

const blank = (t: string) => t.trim() === "";
const describeText = (t: string) => {
  const lines = t.split("\n").length;
  return `${t.length.toLocaleString()} characters${lines > 1 ? ` · ${lines} lines` : ""}`;
};

export default function Clipboard() {
  const { settings, set } = useSettings();
  const { data, error, refresh } = usePoll(api.clipboard, { interval: null });
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [msg, setMsg] = useState<string | null>(null);
  const [clear, setClear] = useState(false);
  const [exclude, setExclude] = useState("");
  const [view, setView] = useState<number | null>(null);

  useEffect(() => {
    let un: (() => void) | undefined;
    api.onClipboard(refresh).then((u) => (un = u));
    return () => un?.();
  }, [refresh]);
  useEffect(() => {
    if (data) setExclude(data[1].join(", "));
  }, [data]);

  const all = data?.[0] ?? [];
  const items = useMemo(
    () =>
      all.filter((i) => {
        if (filter === "text" && i.image) return false;
        if (filter === "image" && !i.image) return false;
        return !q || (!i.image && i.text.toLowerCase().includes(q.toLowerCase()));
      }),
    [all, q, filter],
  );
  const counts = { all: all.length, text: all.filter((i) => !i.image).length, image: all.filter((i) => i.image).length };

  const copy = (i: Item) => api.clipCopy(i.id).then(() => setMsg(i.image ? "Image copied to the clipboard." : "Text copied to the clipboard.")).catch((e) => setMsg(errorMessage(e)));
  const pin = (i: Item) => api.clipPin(i.id, !i.pinned).then(refresh);
  const remove = (i: Item) => api.clipDelete(i.id).then(refresh);

  if (error) return <Notice tone="warn">{error}</Notice>;

  return (
    <div className="space-y-4">
      <PageHeader title="Clipboard" subtitle="Text and images you copy, stored only on this computer. Off until you turn it on." />
      {msg && <Notice>{msg}</Notice>}
      <Panel>
        <SettingRow title="Keep clipboard history" description="Deck checks the clipboard once a second while it is running and keeps the last 200 items, including copied images and screenshots.">
          <Toggle label="Clipboard history" checked={settings.clipboardHistory} onChange={(v) => set("clipboardHistory", v)} />
        </SettingRow>
        <SettingRow title="Never record from these apps" description="Copies made while one of these windows is active are skipped (window class, comma separated). Password managers are listed by default.">
          <span className="flex gap-2">
            <input value={exclude} onChange={(e) => setExclude(e.target.value)} className="h-8 w-96 rounded-md border border-line-strong bg-raised px-2 font-mono text-meta focus-visible:border-accent focus-visible:outline-none" />
            <Button onClick={() => api.clipExclude(exclude.split(",").map((s) => s.trim()).filter(Boolean)).then(() => setMsg("Exclusions saved.")).catch((e) => setMsg(errorMessage(e)))}>Save</Button>
          </span>
        </SettingRow>
      </Panel>

      <section>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-title font-semibold">History</h2>
          <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Show">
            {(
              [
                ["all", "All"],
                ["text", "Text"],
                ["image", "Images"],
              ] as [Filter, string][]
            ).map(([f, label]) => (
              <button key={f} type="button" role="radio" aria-checked={filter === f} onClick={() => setFilter(f)} className={cx("flex h-7 items-center gap-1.5 rounded px-2.5", filter === f ? "bg-hover text-fg" : "text-fg-2 hover:text-fg")}>
                {label}
                <span className="num text-meta text-fg-3">{counts[f]}</span>
              </button>
            ))}
          </div>
          <label className="flex h-8 w-64 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 focus-within:border-accent">
            <Search className="size-3.5 text-fg-3" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search text" className="w-full bg-transparent focus-visible:outline-none" />
          </label>
          <Button variant="ghost" className="ml-auto" disabled={!all.length} onClick={() => setClear(true)}>
            <Trash2 /> Clear all
          </Button>
        </div>

        {!data ? (
          <Skeleton variant="cards" count={8} />
        ) : items.length === 0 ? (
          <Empty>{!settings.clipboardHistory ? "History is off." : all.length ? "Nothing matches." : "Nothing copied yet."}</Empty>
        ) : (
          <ul className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(15rem, 1fr))" }}>
            {items.map((i, n) => (
              <li key={i.id} className={cx("group flex flex-col overflow-hidden rounded-md border bg-surface", i.pinned ? "border-accent/50" : "border-line hover:border-line-strong")}>
                <button type="button" onClick={() => setView(n)} title="Open" className="block h-36 w-full overflow-hidden text-left">
                  {i.image ? (
                    <img src={assetUrl(i.image)} alt="Copied image" loading="lazy" className="size-full bg-raised object-cover object-top" />
                  ) : blank(i.text) ? (
                    <span className="grid size-full place-items-center text-meta text-fg-3">Only spaces or line breaks</span>
                  ) : (
                    <pre className="line-clamp-7 size-full p-3 font-mono text-meta whitespace-pre-wrap text-fg-2">{i.text.slice(0, 800)}</pre>
                  )}
                </button>
                <div className="flex h-9 items-center gap-2 border-t border-line-soft px-3">
                  {i.image ? <ImageIcon className="size-3.5 shrink-0 text-fg-3" /> : <Type className="size-3.5 shrink-0 text-fg-3" />}
                  <span className="min-w-0 flex-1 truncate text-meta text-fg-3" title={fmtDate(i.at)}>
                    {timeAgo(i.at)}
                    {!i.image && !blank(i.text) && ` · ${i.text.length.toLocaleString()} chars`}
                  </span>
                  {i.pinned && <Pin className="size-3.5 text-accent group-hover:hidden" aria-label="Pinned" />}
                  <span className="hidden gap-0.5 group-focus-within:flex group-hover:flex">
                    <IconBtn label="Copy again" onClick={() => copy(i)}>
                      <Copy />
                    </IconBtn>
                    <IconBtn label={i.pinned ? "Unpin" : "Pin"} onClick={() => pin(i)}>
                      {i.pinned ? <PinOff /> : <Pin />}
                    </IconBtn>
                    <IconBtn label="Delete" danger onClick={() => remove(i)}>
                      <Trash2 />
                    </IconBtn>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {view != null && items[view] && <Viewer items={items} index={view} onIndex={setView} onClose={() => setView(null)} onCopy={copy} onPin={pin} onDelete={(i) => remove(i).then(() => setView(null))} />}
      {clear && <ConfirmDialog title="Clear the clipboard history?" body="All stored items, including pinned ones and saved images, are deleted." confirm="Clear" danger onClose={() => setClear(false)} onConfirm={() => api.clipDelete(null).then(refresh)} />}
    </div>
  );
}

function IconBtn({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className={cx("grid size-6 place-items-center rounded text-fg-3 hover:bg-hover [&>svg]:size-3.5", danger ? "hover:text-bad" : "hover:text-fg")}>
      {children}
    </button>
  );
}

/** Full view of one item; arrow keys move through the history, Enter copies, Esc closes. */
function Viewer({ items, index, onIndex, onClose, onCopy, onPin, onDelete }: { items: Item[]; index: number; onIndex: (n: number) => void; onClose: () => void; onCopy: (i: Item) => void; onPin: (i: Item) => void; onDelete: (i: Item) => void }) {
  const i = items[index];
  const [dims, setDims] = useState<string | null>(null);
  useEffect(() => setDims(null), [i.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
      else if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      else if (e.key === "Enter") onCopy(i);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, i, onClose, onCopy, onIndex]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/80" onMouseDown={onClose}>
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-4" onMouseDown={(e) => e.stopPropagation()}>
        {i.image ? <ImageIcon className="size-4 text-fg-3" /> : <Type className="size-4 text-fg-3" />}
        <span className="font-medium">{i.image ? "Image" : "Text"}</span>
        <span className="text-meta text-fg-3">
          {fmtDate(i.at)}
          {i.image ? (dims ? ` · ${dims}` : "") : ` · ${describeText(i.text)}`} · {index + 1} of {items.length}
        </span>
        <span className="ml-auto flex gap-2">
          <Button variant="primary" onClick={() => onCopy(i)}>
            <Copy /> Copy
          </Button>
          <Button onClick={() => onPin(i)}>
            {i.pinned ? <PinOff /> : <Pin />}
            {i.pinned ? "Unpin" : "Pin"}
          </Button>
          <Button onClick={() => onDelete(i)}>
            <Trash2 /> Delete
          </Button>
          <button type="button" aria-label="Close" onClick={onClose} className="grid size-8 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg">
            <X className="size-4" />
          </button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-8" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <button type="button" aria-label="Previous item" disabled={index === 0} onMouseDown={(e) => e.stopPropagation()} onClick={() => onIndex(index - 1)} className="absolute left-3 grid size-10 place-items-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-20">
          <ChevronLeft className="size-6" />
        </button>
        <div className="flex max-h-full max-w-full" onMouseDown={(e) => e.stopPropagation()}>
          {i.image ? (
            <img src={assetUrl(i.image)} alt="Copied image" onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} className="view-max max-w-full rounded bg-raised object-contain" />
          ) : (
            <pre className="selectable view-max w-4xl max-w-full overflow-auto rounded-lg border border-line bg-surface p-4 font-mono text-body whitespace-pre-wrap text-fg">{blank(i.text) ? <span className="text-fg-3">(only spaces or line breaks)</span> : i.text}</pre>
          )}
        </div>
        <button type="button" aria-label="Next item" disabled={index >= items.length - 1} onMouseDown={(e) => e.stopPropagation()} onClick={() => onIndex(index + 1)} className="absolute right-3 grid size-10 place-items-center rounded-full text-white/70 hover:bg-white/10 disabled:opacity-20">
          <ChevronRight className="size-6" />
        </button>
      </div>
    </div>
  );
}
