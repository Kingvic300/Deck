// Left column of the file manager: user folders, mounted drives with free space, and the trash.
import { useEffect, useState } from "react";
import { Download, FileText, Film, HardDrive, Home, Image, Monitor, Music, Trash2, Usb, type LucideIcon } from "lucide-react";
import { api } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { cx, Meter } from "../../components/ui";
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

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      <div className="mb-1 px-2.5 text-meta font-medium text-fg-3">{label}</div>
      <ul>{children}</ul>
    </div>
  );
}

function Row({ icon: Icon, label, active, onClick, children, title }: { icon: LucideIcon; label: string; active: boolean; onClick: () => void; children?: React.ReactNode; title?: string }) {
  return (
    <li>
      <button
        type="button"
        title={title}
        onClick={onClick}
        aria-current={active ? "location" : undefined}
        className={cx("w-full rounded-md px-2.5 py-1.5 text-left", active ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
      >
        <span className="flex items-center gap-2.5">
          <Icon className={cx("size-4 shrink-0", active ? "text-accent" : "text-fg-3")} />
          <span className={cx("truncate", active && "font-medium")}>{label}</span>
        </span>
        {children}
      </button>
    </li>
  );
}

export function Places({ places, current, inTrash, trashCount, onGo, onTrash }: { places: Place[]; current: string | null; inTrash: boolean; trashCount: number | null; onGo: (p: string) => void; onTrash: () => void }) {
  const metrics = useMetrics();
  const user = places.filter((p) => p.id !== "root");
  const mounts = metrics?.mounts ?? [];

  return (
    <aside className="w-56 shrink-0 overflow-y-auto border-r border-line bg-chrome px-2 py-3" aria-label="Places">
      <Group label="Places">
        {user.map((p) => (
          <Row key={p.id} icon={PLACE_ICON[p.id] ?? FileText} label={p.label} title={p.path} active={!inTrash && current === p.path} onClick={() => onGo(p.path)} />
        ))}
      </Group>

      <Group label="Devices">
        {mounts.length === 0 && <li className="px-2.5 text-meta text-fg-3">Waiting for drive list…</li>}
        {mounts.map((m) => {
          const used = ratio(m.total - m.available, m.total);
          const label = m.mountPoint === "/" ? "File System" : (m.mountPoint.split("/").pop() ?? m.mountPoint);
          return (
            <Row key={m.mountPoint} icon={m.removable ? Usb : HardDrive} label={label} title={`${m.device} on ${m.mountPoint} (${m.fileSystem})`} active={!inTrash && current === m.mountPoint} onClick={() => onGo(m.mountPoint)}>
              <span className="mt-1.5 block pl-6.5">
                <Meter value={used} warn={85} crit={95} />
                <span className="num mt-1 block text-meta text-fg-3">
                  {bytes(m.available)} free of {bytes(m.total)}
                </span>
              </span>
            </Row>
          );
        })}
      </Group>

      <NetworkPlaces current={inTrash ? null : current} onGo={onGo} />

      <ul>
        <Row icon={Trash2} label="Trash" active={inTrash} onClick={onTrash}>
          {trashCount != null && trashCount > 0 && <span className="num mt-0.5 block pl-6.5 text-meta text-fg-3">{trashCount} items</span>}
        </Row>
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
