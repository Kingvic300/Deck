// The Home page: your folders, the drives, tags and what was opened lately.
import { useEffect, useState } from "react";
import { api } from "../../services/api";
import { useMetrics } from "../../stores/metrics";
import { bytes, ratio, timeAgo } from "../../utils/format";
import type { Place } from "../../types/system";
import { iconFor } from "./icons";
import { capital, TAG_COLOR } from "./locations";
import { isUserDrive, PLACE_ICON, UsageBar } from "./Places";
import { baseName, dirName, openFile } from "./tabs";
import { useTags } from "./store";
import { Folder, HardDrive, Usb } from "lucide-react";

export function HomePage({ places, onGo }: { places: Place[]; onGo: (p: string) => void }) {
  const [recent, setRecent] = useState<[string, number][]>([]);
  useEffect(() => {
    api.recentFiles().then(setRecent, () => {});
  }, []);
  const drives = (useMetrics()?.mounts ?? []).filter(isUserDrive);
  const tags = useTags();
  const counts = new Map<string, number>();
  Object.values(tags).flat().forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1));
  const tile = "flex items-center gap-3 rounded-lg border border-line bg-surface/60 px-3.5 text-left hover:border-line-strong hover:bg-hover";
  const head = "mt-7 mb-2.5 font-semibold first:mt-0";
  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <h2 className={head}>Folders</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2.5">
        {places.filter((p) => p.id !== "root").map((p) => {
          const Icon = PLACE_ICON[p.id] ?? Folder;
          return (
            <button key={p.id} type="button" onClick={() => onGo(p.path)} title={p.path} className={`${tile} h-14`}>
              <Icon className="size-5 shrink-0 text-accent" />
              <span className="truncate font-medium">{p.id === "home" ? baseName(p.path) : p.label}</span>
            </button>
          );
        })}
      </div>
      <h2 className={head}>Drives</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
        {drives.map((m) => {
          const Icon = m.removable ? Usb : HardDrive;
          return (
            <button key={m.mountPoint} type="button" onClick={() => onGo(m.mountPoint)} title={`${m.device} on ${m.mountPoint}`} className={`${tile} py-3`}>
              <Icon className="size-6 shrink-0 text-fg-2" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{m.mountPoint === "/" ? "File System" : baseName(m.mountPoint)}</span>
                <UsageBar value={ratio(m.total - m.available, m.total)} className="my-1.5" />
                <span className="num block text-meta text-fg-3">
                  {bytes(m.available)} free of {bytes(m.total)}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {counts.size > 0 && (
        <>
          <h2 className={head}>Tags</h2>
          <div className="flex flex-wrap gap-2">
            {[...counts].map(([t, n]) => (
              <button key={t} type="button" onClick={() => onGo(`tag:${t}`)} className="flex h-8 items-center gap-2 rounded-full border border-line px-3 hover:bg-hover">
                <span className="size-2.5 rounded-full" style={{ background: TAG_COLOR[t] }} /> {capital(t)} <span className="num text-meta text-fg-3">{n}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <h2 className={head}>Recent files</h2>
      {!recent.length && <p className="text-fg-3">Files you open in any program show up here.</p>}
      <ul>
        {recent.slice(0, 20).map(([path, at]) => {
          const Icon = iconFor({ kind: "file", targetIsDir: false, name: baseName(path) });
          return (
            <li key={path} className="flex items-center gap-1 rounded-md hover:bg-hover">
              <button type="button" onClick={() => openFile(path)} title={path} className="flex h-8 min-w-0 flex-1 items-center gap-2.5 px-2 text-left">
                <Icon className="size-4 shrink-0 text-fg-3" />
                <span className="min-w-0 flex-1 truncate">{baseName(path)}</span>
                <span className="num shrink-0 text-meta text-fg-3">{timeAgo(at)}</span>
              </button>
              <button type="button" onClick={() => onGo(dirName(path))} title="Show in its folder" className="mr-2 w-48 shrink-0 truncate text-left text-meta text-fg-3 hover:text-fg hover:underline">
                {dirName(path)}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
