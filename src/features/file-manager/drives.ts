// Block-device helpers shared by the Places sidebar and the app-wide plug-in watcher.
import { useEffect, useRef, useState } from "react";
import { api, errorMessage, isTauri } from "../../services/api";
import { toast } from "../../components/Toast";
import { bytes } from "../../utils/format";
import type { BlockDevice } from "../../types/system";
import { showInFiles } from "./tabs";

export const isUsbDisk = (d: BlockDevice) => d.kind === "disk" && (d.removable || d.transport === "usb");

/** Every partition under a device, through LVM and LUKS layers. */
export const flatten = (d: BlockDevice): BlockDevice[] => [d, ...d.children.flatMap(flatten)];

/** Mounts Deck may take away: the ones udisks or the user made, never /, /home, /boot or swap. */
const userMount = (mp: string) => /^\/(media|run\/media|mnt)\//.test(mp);

/** A disk whose every mount can be undone, so ejecting it cannot pull the system out. */
export const ejectable = (d: BlockDevice) => flatten(d).every((p) => p.mountpoints.every((mp) => !mp || userMount(mp)));

/** Firmware and vendor partitions nobody browses. */
const SYSTEM_PART = /EFI|BIOS boot|reserved|recovery|swap/i;

/** Partitions of one disk worth browsing: a filesystem, not swap or a container, not tiny. */
function browsable(d: BlockDevice): BlockDevice[] {
  const usb = isUsbDisk(d);
  // A stick formatted without a partition table carries the filesystem on the disk itself.
  return (d.children.length ? d.children : [d])
    .filter((p) => p.fsType && !["swap", "crypto_LUKS", "LVM2_member"].includes(p.fsType) && p.size >= 32 * 2 ** 20 && (usb || !SYSTEM_PART.test(p.partType ?? "")))
    .map((p) => ({ ...p, model: p.model ?? d.model, transport: d.transport, removable: usb }));
}

/**
 * Partitions with a filesystem that are not mounted yet: USB sticks, external SSDs and
 * internal SSDs or drives other than the system one (a Windows partition, a data disk).
 */
export function unmounted(list: BlockDevice[]): BlockDevice[] {
  return list.filter((d) => d.kind === "disk" && ejectable(d)).flatMap((d) => browsable(d).filter((p) => !p.mountpoints.some(Boolean)));
}

/** Mounts a partition through udisks (no password for removable drives) and returns where. */
export async function mount(p: BlockDevice): Promise<string | null> {
  const out = await api.udisks("mount", p.path);
  return /\bat (.+?)\.?$/.exec(out.trim())?.[1] ?? null;
}

/** Polls lsblk every few seconds; `rescan` forces a fresh read now. */
export function useDisks(): [BlockDevice[], () => void] {
  const [list, setList] = useState<BlockDevice[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isTauri) return;
    let live = true;
    const scan = () => api.drives().then((d) => live && setList(d.filter((x) => x.kind === "disk"))).catch(() => {});
    scan();
    const t = setInterval(scan, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [tick]);
  return [list, () => setTick((n) => n + 1)];
}

const diskKey = (d: BlockDevice) => `${d.path}|${d.serial ?? ""}|${d.size}`;

/** Opens a newly plugged-in disk: its mounted partition, or the first one after mounting it. */
async function openDisk(d: BlockDevice) {
  const parts = browsable(d);
  const at = parts.flatMap((p) => p.mountpoints).find(Boolean) ?? (parts[0] ? await mount(parts[0]) : null);
  if (at) showInFiles(at);
  else toast(`${d.model ?? d.name} has no folder Deck can open.`, { tone: "warn" });
}

/**
 * Watches for USB drives being plugged in. While Deck is in front it shows a toast with Open;
 * when Deck is hidden or in the background it sends a desktop notification instead.
 * Drives already plugged in when Deck starts are not announced.
 */
export function useDriveWatcher() {
  const [disks] = useDisks();
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!disks.length) return;
    const usb = disks.filter(isUsbDisk);
    const keys = new Set(usb.map(diskKey));
    const before = known.current;
    known.current = keys;
    if (!before) return;
    for (const d of usb) {
      if (before.has(diskKey(d))) continue;
      const name = d.model ?? browsable(d)[0]?.label ?? "USB drive";
      const text = `${name} (${bytes(d.size)}) connected`;
      if (document.hidden || !document.hasFocus()) api.notify(text, "Open it from the File Manager sidebar.").catch(() => {});
      toast(text, { ms: 10000, action: { label: "Open", run: () => openDisk(d).catch((e) => toast(errorMessage(e), { tone: "warn" })) } });
    }
  }, [disks]);
}
