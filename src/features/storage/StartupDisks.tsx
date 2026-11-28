// Storage tab: drives mounted when the computer starts (/etc/fstab). Deck adds entries with
// nofail, checks the file before saving and keeps a backup; system entries cannot be removed.
import { useState } from "react";
import { HardDrive, Lock, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, Panel, Skeleton } from "../../components/ui";
import { ConfirmDialog, Modal } from "../../components/dialog";
import type { StartupDisks as T } from "../../types/system";

type Candidate = T["candidates"][number];
type Entry = T["entries"][number];

const suggestMount = (c: Candidate) => `/mnt/${(c.label ?? c.device.split("/").pop() ?? "disk").replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "disk"}`;

export default function StartupDisks() {
  const { data, error, refresh } = usePoll(api.startupDisks, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [adding, setAdding] = useState<Candidate | null>(null);
  const [remove, setRemove] = useState<Entry | null>(null);

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={5} />;
  return (
    <div className="space-y-5">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="Mounted at startup" meta="/etc/fstab">
        <ul className="divide-y divide-line-soft">
          {data.entries.map((e) => (
            <li key={e.line} className="flex flex-wrap items-center gap-3 py-2.5">
              <HardDrive className={cx("size-4 shrink-0", e.mounted ? "text-accent" : "text-fg-3")} />
              <span className="min-w-0 flex-1 basis-56">
                <span className="block truncate font-medium">
                  {e.fstype === "swap" ? "Swap" : e.mountpoint} {e.byDeck && <span className="text-meta font-normal text-fg-3">added in Deck</span>}
                </span>
                <span className="block truncate font-mono text-meta text-fg-3" title={e.options}>
                  {[e.label, e.device ?? e.source, e.fstype, e.mounted ? "mounted" : "not mounted"].filter(Boolean).join(" · ")}
                </span>
              </span>
              {e.protected ? (
                <span className="flex items-center gap-1 text-meta text-fg-3" title="Needed to start the computer">
                  <Lock className="size-3.5" /> System
                </span>
              ) : (
                <Button className="h-7" variant="ghost" title="Stop mounting at startup" onClick={() => setRemove(e)}>
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Other drives" meta="Partitions not mounted at startup">
        {data.candidates.length === 0 ? (
          <Empty>Every partition with a file system is already listed above.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {data.candidates.map((c) => (
              <li key={c.uuid} className="flex flex-wrap items-center gap-3 py-2.5">
                <HardDrive className="size-4 shrink-0 text-fg-3" />
                <span className="min-w-0 flex-1 basis-56">
                  <span className="block truncate font-medium">{c.label ?? c.device}</span>
                  <span className="block truncate font-mono text-meta text-fg-3">
                    {[c.device, c.fstype, c.size, c.mountpoint && `now at ${c.mountpoint}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                <Button className="h-7" onClick={() => setAdding(c)}>
                  <Plus /> Mount at startup
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <p className="text-meta text-fg-3">
        Deck checks the whole file with findmnt before saving, adds drives with “nofail” so a missing drive never stops the computer from starting, and keeps the previous file
        {data.backup ? ` as ${data.backup}` : " as /etc/fstab.deck-backup"}.
      </p>
      {adding && (
        <AddDialog
          c={adding}
          onClose={() => setAdding(null)}
          onDone={(mp) => {
            setMsg({ tone: "info", text: `${adding.label ?? adding.device} is mounted at ${mp} and will be from now on.` });
            refresh();
          }}
        />
      )}
      {remove && (
        <ConfirmDialog
          title={`Stop mounting ${remove.mountpoint} at startup?`}
          body="The entry is removed from /etc/fstab. The drive stays mounted until you unmount it or restart; its files are not touched."
          confirm="Remove"
          danger
          onClose={() => setRemove(null)}
          onConfirm={() =>
            api
              .fstabRemove(remove.line)
              .then(() => {
                setMsg({ tone: "info", text: `${remove.mountpoint} will no longer be mounted at startup.` });
                refresh();
              })
              .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
          }
        />
      )}
    </div>
  );
}

function AddDialog({ c, onClose, onDone }: { c: Candidate; onClose: () => void; onDone: (mp: string) => void }) {
  const [mp, setMp] = useState(suggestMount(c));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\/(mnt|media|srv|home)\/[A-Za-z0-9_./-]+$/.test(mp) && !mp.includes("..") && !mp.endsWith("/");
  const submit = () => {
    setBusy(true);
    setError(null);
    api
      .fstabAdd(c.uuid, mp)
      .then(() => {
        onDone(mp);
        onClose();
      })
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title={`Mount ${c.label ?? c.device} at startup`} onClose={onClose}>
      <p className="mb-3 text-fg-2">
        {c.fstype} · {c.size}. Deck mounts it now and every time the computer starts{c.fstype === "ntfs" || c.fstype === "exfat" || c.fstype === "vfat" ? ", owned by you so you can write to it" : ""}.
      </p>
      <label className="block">
        <span className="mb-1 block text-meta text-fg-3">Folder</span>
        <input autoFocus value={mp} onChange={(e) => setMp(e.target.value.trim())} className="h-9 w-full rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none" spellCheck={false} />
      </label>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error ?? (!valid ? "Use a folder under /mnt, /media, /srv or /home, with letters, digits, - _ and ." : null)}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !valid} onClick={submit}>
          {busy ? "Saving…" : "Mount at startup"}
        </Button>
      </div>
    </Modal>
  );
}
