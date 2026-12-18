import { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Button, cx } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import type { TrashEntry } from "../../types/system";
import { bytes, fmtDate } from "../../utils/format";
import { iconFor } from "./icons";

export function TrashView({ onNotice, onError }: { onNotice: (s: string | null) => void; onError: (s: string | null) => void }) {
  const [items, setItems] = useState<TrashEntry[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<"delete" | "empty" | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api
      .trashList()
      .then((t) => {
        setItems(t);
        setSelected((s) => new Set([...s].filter((id) => t.some((x) => x.id === id))));
      })
      .catch((e) => onError(errorMessage(e)));
  }, [onError]);
  useEffect(load, [load]);

  const total = useMemo(() => (items ?? []).reduce((s, i) => s + (i.size ?? 0), 0), [items]);
  const ids = [...selected];

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      onNotice(msg);
      onError(null);
    } catch (e) {
      onError(errorMessage(e));
    }
    setBusy(false);
    load();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line-soft px-4">
        <span className="num text-fg-2">
          {items == null ? "Loading…" : items.length === 0 ? "Trash is empty" : `${items.length} items · ${bytes(total)} in files`}
        </span>
        <div className="ml-auto flex gap-2">
          <Button disabled={!ids.length || busy} onClick={() => act(() => api.trashRestore(ids), `Restored ${ids.length === 1 ? "1 item" : `${ids.length} items`} to where ${ids.length === 1 ? "it was" : "they were"}.`)}>
            <RotateCcw /> Restore
          </Button>
          <Button disabled={!ids.length || busy} onClick={() => setConfirm("delete")}>
            Delete permanently
          </Button>
          <Button disabled={!items?.length || busy} onClick={() => setConfirm("empty")}>
            <Trash2 /> Empty Trash
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="num w-full border-separate border-spacing-0 whitespace-nowrap">
          <thead className="sticky top-0 bg-bg text-meta text-fg-3">
            <tr>
              <th className="w-10 border-b border-line py-1.5 pl-4 text-left font-normal">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={!!items?.length && selected.size === items.length}
                  onChange={(e) => setSelected(new Set(e.target.checked ? items?.map((i) => i.id) : []))}
                />
              </th>
              <th className="border-b border-line text-left font-normal">Name</th>
              <th className="border-b border-line text-left font-normal">Original location</th>
              <th className="w-24 border-b border-line pr-4 text-right font-normal">Size</th>
              <th className="w-44 border-b border-line pr-4 text-left font-normal">Deleted</th>
            </tr>
          </thead>
          <tbody>
            {items?.map((t) => {
              const Icon = iconFor({ kind: t.isDir ? "dir" : "file", targetIsDir: false, name: t.name });
              const sel = selected.has(t.id);
              const toggle = () => {
                const n = new Set(selected);
                if (sel) n.delete(t.id);
                else n.add(t.id);
                setSelected(n);
              };
              return (
                <tr key={t.id} onClick={toggle} className={cx("cursor-default", sel ? "bg-accent/14" : "hover:bg-hover")}>
                  <td className="py-1 pl-4">
                    <input type="checkbox" checked={sel} onChange={toggle} onClick={(e) => e.stopPropagation()} aria-label={`Select ${t.name}`} />
                  </td>
                  <td>
                    <span className="flex items-center gap-2.5">
                      <Icon className={cx("size-4 shrink-0", t.isDir ? "text-accent" : "text-fg-3")} />
                      <span className="max-w-96 truncate" title={t.name}>{t.name}</span>
                    </span>
                  </td>
                  <td className="selectable w-full max-w-0 truncate font-mono text-meta text-fg-3" title={t.originalPath}>
                    {t.originalPath.slice(0, t.originalPath.length - t.name.length - 1) || "/"}
                  </td>
                  <td className="pr-4 text-right text-fg-2">{t.size != null ? bytes(t.size) : t.entries != null ? `${t.entries} items` : "—"}</td>
                  <td className="pr-4 text-fg-2">{fmtDate(t.deletedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {items?.length === 0 && <p className="px-4 py-6 text-fg-3">Items you move to the Trash from Deck or any other file manager appear here.</p>}
      </div>

      {confirm === "delete" && (
        <ConfirmDialog
          title={`Delete ${ids.length === 1 ? "1 item" : `${ids.length} items`} permanently?`}
          body="This cannot be undone. The files are removed from disk, not moved anywhere."
          confirm="Delete permanently"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() => act(() => api.trashDelete(ids), `Deleted ${ids.length === 1 ? "1 item" : `${ids.length} items`} permanently.`)}
        />
      )}
      {confirm === "empty" && (
        <ConfirmDialog
          title="Empty the Trash?"
          body={`All ${items?.length ?? 0} items (${bytes(total)} in files) will be deleted permanently. This cannot be undone.`}
          confirm="Empty Trash"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={() => act(() => api.trashEmpty(), "Trash emptied.")}
        />
      )}
    </div>
  );
}
