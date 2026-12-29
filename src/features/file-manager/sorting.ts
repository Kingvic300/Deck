// Order and groups of the items in a folder.
import type { FileEntry } from "../../types/system";
import type { Settings, SortBy } from "../../services/api";
import { ext, isDirLike, typeLabel } from "./icons";
import { capital } from "./locations";

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then by each key in turn; equal items by name. `sizes` has known folder sizes. */
export function sortEntries(list: FileEntry[], sort: SortBy[], sizes: ReadonlyMap<string, number> = new Map()): FileEntry[] {
  const size = (e: FileEntry) => (isDirLike(e) ? (sizes.get(e.path) ?? -1) : e.size);
  return [...list].sort((a, b) => {
    const folders = Number(isDirLike(b)) - Number(isDirLike(a));
    if (folders) return folders;
    for (const { key, dir } of sort) {
      const r = key === "name" ? byName.compare(a.name, b.name) : key === "size" ? size(a) - size(b) : key === "modified" ? (a.modified ?? 0) - (b.modified ?? 0) : typeLabel(a).localeCompare(typeLabel(b)) || ext(a.name).localeCompare(ext(b.name));
      if (r) return r * dir;
    }
    return byName.compare(a.name, b.name);
  });
}

/** A click on a column heading: sort by it, or turn it round. With Shift it joins the others. */
export function nextSort(sort: SortBy[], key: SortBy["key"], add: boolean): SortBy[] {
  const cur = sort.find((s) => s.key === key);
  const flipped: SortBy = { key, dir: cur ? (-cur.dir as 1 | -1) : 1 };
  if (!add) return [sort.length === 1 && cur ? flipped : { key, dir: sort.length > 1 ? (cur?.dir ?? 1) : 1 }];
  return cur ? sort.map((s) => (s.key === key ? flipped : s)) : [...sort, flipped];
}

export type Group = { label: string; items: FileEntry[] };

const DAY = 86400000;
function dateGroup(ms: number | null, now: number): [number, string] {
  if (ms == null) return [99, "Unknown"];
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= midnight) return [0, "Today"];
  if (ms >= midnight - DAY) return [1, "Yesterday"];
  if (ms >= midnight - 6 * DAY) return [2, "Earlier this week"];
  if (ms >= midnight - 30 * DAY) return [3, "The last 30 days"];
  if (new Date(ms).getFullYear() === new Date(now).getFullYear()) return [4, "Earlier this year"];
  return [5, "Older"];
}

/** Splits an already sorted list; the order inside a group stays. */
export function groupEntries(list: FileEntry[], by: Settings["filesGroup"], tags: Record<string, string[]>, now = Date.now()): Group[] | null {
  if (by === "none") return null;
  const of = (e: FileEntry): [number | string, string] => {
    if (by === "tag") {
      const t = tags[e.path]?.[0];
      return t ? [0, capital(t)] : [1, "No tag"];
    }
    if (by === "modified") return dateGroup(e.modified, now);
    if (by === "name") {
      const c = e.name.charAt(0).toUpperCase();
      return /\p{L}/u.test(c) ? [c, c] : [" ", "0–9 and signs"];
    }
    if (isDirLike(e)) return [" ", "Folders"];
    if (by === "size") {
      const mb = e.size / 1048576;
      return e.size === 0 ? ["0", "Empty"] : mb < 1 ? ["1", "Under 1 MiB"] : mb < 100 ? ["2", "1 to 100 MiB"] : mb < 1024 ? ["3", "100 MiB to 1 GiB"] : ["4", "Over 1 GiB"];
    }
    const label = typeLabel(e);
    return [label, label];
  };
  const groups = new Map<string, { rank: number | string; items: FileEntry[] }>();
  for (const e of list) {
    const [rank, label] = of(e);
    const g = groups.get(label);
    if (g) g.items.push(e);
    else groups.set(label, { rank, items: [e] });
  }
  return [...groups]
    .sort(([la, a], [lb, b]) => (typeof a.rank === "number" && typeof b.rank === "number" ? a.rank - b.rank : byName.compare(String(a.rank), String(b.rank))) || la.localeCompare(lb))
    .map(([label, g]) => ({ label, items: g.items }));
}
