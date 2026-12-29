// Left column of the file manager: Home, pinned folders, mounted drives with a usage bar,
// plugged-in USB drives waiting to be mounted (with eject), network shares, tags and the trash.
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from "react";
import { Download, Eject, FileText, Film, Folder, HardDrive, Home, Image, Monitor, Music, PinOff, Settings2, Tag, Trash2, Usb, type LucideIcon } from "lucide-react";
import { api } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { cx } from "../../components/ui";
import { bytes, ratio } from "../../utils/format";
import type { BlockDevice, Place } from "../../types/system";
import { useSettings } from "../../stores/settings";
import { capital, HOME, TAG_COLOR, TAGS } from "./locations";
import { canDrop, drop as dropOn } from "./actions";
import { NetworkPlaces } from "./Network";
import { baseName } from "./tabs";
import { ejectable, flatten, isUsbDisk, mount, unmounted, useDisks } from "./drives";

export const PLACE_ICON: Record<string, LucideIcon> = {
  home: Home,
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  pictures: Image,
  music: Music,
  videos: Film,
};

/** Mounts people browse: not the boot partition, not AppImage or snap images, not tiny system volumes (small USB sticks still count). */
export const isUserDrive = (m: { mountPoint: string; fileSystem: string; total: number; removable: boolean }) =>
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

export function UsageBar({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cx("block h-[3px] overflow-hidden rounded-full bg-line-strong", className)}>
      <span className={cx("block h-full rounded-full", value >= 90 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, value)}%` }} />
    </span>
  );
}

function Row({ icon: Icon, color, label, active, onClick, aside, title, usage, action, drop, dropping }: { icon: LucideIcon; color?: string; label: string; active: boolean; onClick: () => void; aside?: ReactNode; title?: string; usage?: number; action?: { icon: LucideIcon; label: string; run: () => void }; drop?: DropProps; dropping?: boolean }) {
  return (
    <li className={cx("group relative rounded-xl", active ? "lit" : dropping ? "bg-accent/24" : "hover:bg-hover")} {...drop}>
      <button type="button" title={title} onClick={onClick} aria-current={active ? "location" : undefined} className={cx("flex w-full min-w-0 items-center gap-2.5 px-2.5 text-left", usage == null ? "h-8" : "h-10")}>
        <Icon className="size-4 shrink-0 text-accent" style={color ? { color, fill: `${color}55` } : undefined} />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {aside != null && <span className={cx("num shrink-0 text-meta text-fg-3", action && "group-hover:invisible")}>{aside}</span>}
          </span>
          {usage != null && <UsageBar value={usage} className="mt-1" />}
        </span>
      </button>
      {action && (
        <button type="button" title={action.label} aria-label={`${action.label} ${label}`} onClick={action.run} className="absolute top-1 right-1 grid size-6 place-items-center rounded-md text-fg-3 opacity-0 group-hover:opacity-100 hover:bg-raised hover:text-fg focus-visible:opacity-100">
          <action.icon className="size-3.5" />
        </button>
      )}
    </li>
  );
}

type DropProps = { onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mt-4 mb-1 px-2.5 text-meta font-medium text-fg-3">{title}</h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  );
}

export function Places({ places, current, inTrash, trashCount, onGo, onTrash, onSettings }: { places: Place[]; current: string | null; inTrash: boolean; trashCount: number | null; onGo: (p: string) => void; onTrash: () => void; onSettings: () => void}) {
  const metrics = useMetrics();
  const { settings, set } = useSettings();
  // Your user folders, until something is pinned or unpinned.
  const user = places.filter((p) => p.id !== "root" && p.id !== "home");
  const pinned = settings.filesPinned.length ? settings.filesPinned : user.map((p) => p.path);
  const unpin = (p: string) => set("filesPinned", pinned.filter((x) => x !== p));
  const [over, setOver] = useState<string | null>(null);
  const drop = (dest: string): DropProps => ({
    onDragOver: (e) => {
      if (!canDrop(e)) return;
      e.preventDefault();
      setOver(dest);
    },
    onDragLeave: () => setOver(null),
    onDrop: (e) => {
      setOver(null);
      dropOn(e, dest);
    },
  });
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

  const here = inTrash ? null : current;
  return (
    <aside className="flex w-56 shrink-0 flex-col pr-1 pb-2 pl-3" aria-label="Places">
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <ul>
          <Row icon={Home} label="Home" active={here === HOME} onClick={() => onGo(HOME)} />
        </ul>
        <Section title="Pinned">
          {pinned.map((path) => {
            const p = user.find((x) => x.path === path);
            return <Row key={path} icon={(p && PLACE_ICON[p.id]) ?? Folder} label={p?.label ?? baseName(path)} title={path} active={here === path} onClick={() => onGo(path)} action={pinned.length > 1 ? { icon: PinOff, label: "Unpin", run: () => unpin(path) } : undefined} drop={drop(path)} dropping={over === path} />;
          })}
        </Section>
        <Section title="Drives">
          {drives.map((m) => {
            const disk = diskOf(m.device);
            const label = m.mountPoint === "/" ? "File System" : (m.mountPoint.split("/").pop() ?? m.mountPoint);
            return (
              <Row
                key={m.mountPoint}
                icon={m.removable || (disk && isUsbDisk(disk)) ? Usb : HardDrive}
                label={label}
                aside={disk && busy === disk.path ? "Ejecting…" : bytes(m.available, 0)}
                usage={ratio(m.total - m.available, m.total)}
                title={`${m.device} on ${m.mountPoint} (${m.fileSystem}) · ${bytes(m.available)} free of ${bytes(m.total)}`}
                active={here === m.mountPoint}
                onClick={() => onGo(m.mountPoint)}
                action={disk && !busy ? { icon: Eject, label: "Eject", run: () => eject(disk) } : undefined}
                drop={drop(m.mountPoint)}
                dropping={over === m.mountPoint}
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
        </Section>
        {/* Network shares sit with the drives: they are places to browse too. */}
        <NetworkPlaces current={here} onGo={onGo} />
        <Section title="Tags">
          {TAGS.map((t) => (
            <Row key={t} icon={Tag} color={TAG_COLOR[t]} label={capital(t)} active={here === `tag:${t}`} onClick={() => onGo(`tag:${t}`)} />
          ))}
        </Section>
        <ul className="mt-4">
          <Row icon={Trash2} label="Trash" active={inTrash} onClick={onTrash} aside={trashCount ? trashCount : undefined} />
        </ul>
      </div>
      <ul className="mt-2 border-t border-line pt-2">
        <Row icon={Settings2} label="Settings" active={false} onClick={onSettings} />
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
