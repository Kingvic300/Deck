// Left column of the file manager: user folders, mounted drives with free space, and the trash.
import { useEffect, useState } from "react";
import { Download, FileText, Film, HardDrive, Home, Image, Monitor, Music, Trash2, Usb, type LucideIcon } from "lucide-react";
import { api } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { cx } from "../../components/ui";
import { bytes, ratio } from "../../utils/format";
import type { Place } from "../../types/system";
import { NetworkPlaces } from "./Network";

const PLACE_ICON: Record<string, LucideIcon> = {
  home: Home,
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  pictures: Image,
  music: Music,
  videos: Film,
};

/** Mounts people browse: not the boot partition, not AppImage or snap images, not tiny system volumes. */
const isUserDrive = (m: { mountPoint: string; fileSystem: string; total: number }) =>
  !/\/\.mount_|^\/boot|^\/snap\/|^\/run\/credentials/.test(m.mountPoint) && m.fileSystem !== "squashfs" && m.total >= 2 ** 30;

function Row({ icon: Icon, label, active, onClick, aside, title, warn }: { icon: LucideIcon; label: string; active: boolean; onClick: () => void; aside?: React.ReactNode; title?: string; warn?: boolean }) {
  return (
    <li>
      <button
        type="button"
        title={title}
        onClick={onClick}
        aria-current={active ? "location" : undefined}
        className={cx("flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left", active ? "bg-accent/10 text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
      >
        <Icon className={cx("size-4 shrink-0", active ? "text-accent" : "text-fg-3")} />
        <span className={cx("min-w-0 flex-1 truncate", active && "font-medium")}>{label}</span>
        {aside != null && <span className={cx("num shrink-0 text-meta", warn ? "text-warn" : "text-fg-3")}>{aside}</span>}
      </button>
    </li>
  );
}

const Divider = () => <li aria-hidden className="mx-2.5 my-2 h-px bg-line-soft" />;

export function Places({ places, current, inTrash, trashCount, onGo, onTrash }: { places: Place[]; current: string | null; inTrash: boolean; trashCount: number | null; onGo: (p: string) => void; onTrash: () => void }) {
  const metrics = useMetrics();
  const user = places.filter((p) => p.id !== "root");
  const drives = (metrics?.mounts ?? []).filter(isUserDrive);

  return (
    <aside className="flex w-52 shrink-0 flex-col overflow-y-auto border-r border-line bg-chrome px-2 py-3" aria-label="Places">
      <ul className="flex flex-col gap-0.5">
        {user.map((p) => (
          <Row key={p.id} icon={PLACE_ICON[p.id] ?? FileText} label={p.label} title={p.path} active={!inTrash && current === p.path} onClick={() => onGo(p.path)} />
        ))}
        <Divider />
        {drives.map((m) => {
          const used = ratio(m.total - m.available, m.total);
          const label = m.mountPoint === "/" ? "Computer" : (m.mountPoint.split("/").pop() ?? m.mountPoint);
          // Free space is the one number people want; it turns amber when the drive is nearly full.
          return (
            <Row
              key={m.mountPoint}
              icon={m.removable ? Usb : HardDrive}
              label={label}
              aside={`${bytes(m.available)} free`}
              warn={used >= 90}
              title={`${m.device} on ${m.mountPoint} (${m.fileSystem}) · ${bytes(m.available)} free of ${bytes(m.total)}`}
              active={!inTrash && current === m.mountPoint}
              onClick={() => onGo(m.mountPoint)}
            />
          );
        })}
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
