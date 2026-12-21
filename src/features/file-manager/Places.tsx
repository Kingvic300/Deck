// Left column of the file manager: user folders, mounted drives with free space, plugged-in USB
// drives waiting to be mounted (with eject), and the trash.
import { useEffect, useMemo, useState } from "react";
import { Download, Eject, FileText, Film, HardDrive, Home, Image, Monitor, Music, Trash2, Usb, type LucideIcon } from "lucide-react";
import { api } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { cx } from "../../components/ui";
import { bytes, ratio } from "../../utils/format";
import type { BlockDevice, Place } from "../../types/system";
import { NetworkPlaces } from "./Network";
import { ejectable, flatten, isUsbDisk, mount, unmounted, useDisks } from "./drives";

const PLACE_ICON: Record<string, LucideIcon> = {
  home: Home,
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  pictures: Image,
  music: Music,
  videos: Film,
};

/** Mounts people browse: not the boot partition, not AppImage or snap images, not tiny system volumes (small USB sticks still count). */
const isUserDrive = (m: { mountPoint: string; fileSystem: string; total: number; removable: boolean }) =>
  !/\/\.mount_|^\/boot|^\/snap\/|^\/run\/credentials/.test(m.mountPoint) && m.fileSystem !== "squashfs" && (m.removable || m.total >= 2 ** 30);

/** "In use by" message for an eject that failed because programs still hold files on the drive. */
async function busyMessage(disk: BlockDevice, parts: BlockDevice[]): Promise<string> {
  const mounts = parts.flatMap((p) => p.mountpoints).filter(Boolean);
  const users = (await Promise.all(mounts.map((m) => api.driveUsers(m).catch(() => [])))).flat();
  const name = disk.label ?? disk.model ?? disk.name;
  if (!users.length) return `Can't eject ${name}: a program still has files open on it. Close anything using the drive and try again.`;
  // One entry per program, with its process ids.
  const byName = new Map<string, number[]>();
  for (const u of users) byName.set(u.name, [...(byName.get(u.name) ?? []), u.pid]);
  const list = [...byName].map(([n, pids]) => `${n} (${[...new Set(pids)].join(", ")})`).join(", ");
  return `Can't eject ${name}: in use by ${list}. Close ${byName.size > 1 ? "them" : "it"} and try again.`;
}

function Row({ icon: Icon, label, active, onClick, aside, title, warn, onEject }: { icon: LucideIcon; label: string; active: boolean; onClick: () => void; aside?: React.ReactNode; title?: string; warn?: boolean; onEject?: () => void }) {
  return (
    <li className="flex items-center gap-0.5">
      <button
        type="button"
        title={title}
        onClick={onClick}
        aria-current={active ? "location" : undefined}
        className={cx("flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2.5 text-left", active ? "bg-accent/10 text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
      >
        <Icon className={cx("size-4 shrink-0", active ? "text-accent" : "text-fg-3")} />
        <span className={cx("min-w-0 flex-1 truncate", active && "font-medium")}>{label}</span>
        {aside != null && <span className={cx("num shrink-0 text-meta", warn ? "text-warn" : "text-fg-3")}>{aside}</span>}
      </button>
      {onEject && (
        <button type="button" title="Eject" aria-label={`Eject ${label}`} onClick={onEject} className="grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
          <Eject className="size-4" />
        </button>
      )}
    </li>
  );
}

const Divider = () => <li aria-hidden className="mx-2.5 my-2 h-px bg-line-soft" />;

export function Places({ places, current, inTrash, trashCount, onGo, onTrash }: { places: Place[]; current: string | null; inTrash: boolean; trashCount: number | null; onGo: (p: string) => void; onTrash: () => void }) {
  const metrics = useMetrics();
  const user = places.filter((p) => p.id !== "root");
  const drives = (metrics?.mounts ?? []).filter(isUserDrive);
  const [disks, rescan] = useDisks();
  const usb = useMemo(() => unmounted(disks), [disks]);
  /** The disk a mounted device belongs to, when it is safe to eject. */
  const diskOf = (dev: string) => disks.find((d) => ejectable(d) && flatten(d).some((p) => p.path === dev));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // udisks mounts under /media/<user>/<label> without a password for removable drives.
  const connect = async (d: BlockDevice) => {
    setBusy(d.path);
    setError(null);
    try {
      const at = await mount(d);
      rescan();
      if (at) onGo(at);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  // Unmount every partition of the stick, then power it off so it is safe to pull out.
  const eject = async (disk: BlockDevice) => {
    setBusy(disk.path);
    setError(null);
    // Deepest first, so a filesystem inside LUKS or LVM goes before its container.
    const parts = flatten(disk).filter((p) => p.mountpoints.some(Boolean)).reverse();
    try {
      for (const p of parts) await api.udisks("unmount", p.path);
      // Leave the folder that just went away.
      if (current && parts.some((p) => p.mountpoints.some((mp) => mp && current.startsWith(mp)))) onGo(places.find((p) => p.id === "home")?.path ?? "/");
      // Power off only external drives; some card readers refuse, and unmounted is already safe to remove.
      if (isUsbDisk(disk)) await api.udisks("power-off", disk.path).catch(() => {});
      rescan();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/busy/i.test(msg) ? await busyMessage(disk, parts) : msg);
    } finally {
      setBusy(null);
    }
  };

  return (
    <aside className="flex w-52 shrink-0 flex-col overflow-y-auto border-r border-line bg-chrome px-2 py-3" aria-label="Places">
      <ul className="flex flex-col gap-0.5">
        {user.map((p) => (
          <Row key={p.id} icon={PLACE_ICON[p.id] ?? FileText} label={p.label} title={p.path} active={!inTrash && current === p.path} onClick={() => onGo(p.path)} />
        ))}
        <Divider />
        {drives.map((m) => {
          const disk = diskOf(m.device);
          const used = ratio(m.total - m.available, m.total);
          const label = m.mountPoint === "/" ? "Computer" : (m.mountPoint.split("/").pop() ?? m.mountPoint);
          // Free space is the one number people want; it turns amber when the drive is nearly full.
          return (
            <Row
              key={m.mountPoint}
              icon={m.removable || (disk && isUsbDisk(disk)) ? Usb : HardDrive}
              label={label}
              aside={disk && busy === disk.path ? "Ejecting…" : `${bytes(m.available)} free`}
              warn={used >= 90}
              title={`${m.device} on ${m.mountPoint} (${m.fileSystem}) · ${bytes(m.available)} free of ${bytes(m.total)}`}
              active={!inTrash && current === m.mountPoint}
              onClick={() => onGo(m.mountPoint)}
              onEject={disk && !busy ? () => eject(disk) : undefined}
            />
          );
        })}
        {usb.map((d) => (
          <Row
            key={d.path}
            icon={d.removable ? Usb : HardDrive}
            label={d.label ?? d.model ?? d.name}
            aside={busy === d.path ? "Mounting…" : "Connect"}
            title={`${d.path} (${d.fsType}) · ${bytes(d.size)} · click to mount and open`}
            active={false}
            onClick={() => busy || connect(d)}
          />
        ))}
        {error && (
          <li role="alert" className="px-2.5 py-1 text-meta text-warn">
            {error}
          </li>
        )}
      </ul>
      {/* Network shares sit with the drives: they are places to browse too. */}
      <NetworkPlaces current={inTrash ? null : current} onGo={onGo} />
      <ul className="mt-0.5 flex flex-col gap-0.5">
        <Divider />
        <Row icon={Trash2} label="Trash" active={inTrash} onClick={onTrash} aside={trashCount ? trashCount : undefined} />
      </ul>
    </aside>
  );
}

/** Number of items in the trash, refreshed when `key` changes. */
export function useTrashCount(key: unknown): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    api
      .trashList()
      .then((t) => setN(t.length))
      .catch(() => setN(null));
  }, [key]);
  return n;
}
