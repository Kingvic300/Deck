// State shared by every pane and tab: the clipboard, the shelf, jobs, tags and folder sizes.
// It lives outside the components, so leaving the file manager loses nothing.
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, errorMessage, isTauri } from "../../services/api";
import { files, type Job, type UndoState } from "../../services/files";
import { toast } from "../../components/Toast";
import type { DirSize } from "../../types/system";

function store<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      subs.forEach((s) => s());
    },
    subscribe(cb: () => void) {
      subs.add(cb);
      return () => void subs.delete(cb);
    },
  };
}
function useStore<T>(s: ReturnType<typeof store<T>>): T {
  return useSyncExternalStore(s.subscribe, s.get);
}

/* Clipboard. Files also go to the system clipboard, so other programs can paste them. */
const clip = store<{ paths: string[]; cut: boolean } | null>(null);
export const useClipboard = () => useStore(clip);
export function setClipboard(paths: string[], cut: boolean) {
  clip.set({ paths, cut });
  files.clipSet(paths).catch(() => {});
}
/** Pastes into `dest`: files copied here or in another program, else text or a picture as a file. */
export async function pasteInto(dest: string): Promise<void> {
  const own = clip.get();
  const sys = await files.clipGet().catch(() => ({ files: [] as string[], other: null }));
  // What another program copied last wins over what was copied here before that.
  const foreign = sys.files.length ? sys.files.join("\n") !== own?.paths.join("\n") : !!sys.other;
  if (own && !foreign) {
    if (own.cut) clip.set(null);
    await files.transfer(own.paths, dest, own.cut);
  } else if (sys.files.length) await files.transfer(sys.files, dest, false);
  else if (sys.other) await files.clipPaste(dest).then(changed);
  else throw new Error("The clipboard is empty.");
}

/* Shelf: things picked up in several folders, to drop together somewhere else. */
const shelf = store<string[]>([]);
export const useShelf = () => useStore(shelf);
export const addToShelf = (paths: string[]) => shelf.set([...new Set([...shelf.get(), ...paths])]);
export const removeFromShelf = (paths?: string[]) => shelf.set(paths ? shelf.get().filter((p) => !paths.includes(p)) : []);

/* Something on disk changed because of Deck: panes reload. */
const version = store(0);
export const useVersion = () => useStore(version);
export const changed = () => {
  version.set(version.get() + 1);
  loadTags();
};

/* Tags by path. */
const tags = store<Record<string, string[]>>({});
export const useTags = () => useStore(tags);
export const loadTags = () => (isTauri ? files.tags().then(tags.set, () => {}) : undefined);
export async function toggleTag(paths: string[], tag: string) {
  const all = paths.every((p) => tags.get()[p]?.includes(tag));
  await files.tag(paths, tag, !all);
  await loadTags();
}

/* Undo. */
const undo = store<UndoState>({ undo: null, redo: null });
export const useUndo = () => useStore(undo);
export const runUndo = (redo: boolean) =>
  files
    .undo(redo)
    .then((label) => toast(`${redo ? "Redid" : "Undid"}: ${label}`))
    .catch((e) => toast(errorMessage(e), { tone: "warn" }))
    .then(changed);

/* Folder sizes that were worked out, kept between runs. A size is only as fresh as its folder's
   own date; the details view shows when it was counted. */
type Known = Record<string, { bytes: number; at: number; modified: number | null }>;
const KEY = "deck.folderSizes";
const readSizes = (): Known => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Known;
  } catch {
    return {};
  }
};
const sizes = store<Known>(readSizes());
const counting = store<ReadonlySet<string>>(new Set());
export const useSizes = () => useStore(sizes);
export const useCounting = () => useStore(counting);
export async function countSize(path: string, modified: number | null): Promise<DirSize | null> {
  if (counting.get().has(path)) return null;
  counting.set(new Set([...counting.get(), path]));
  try {
    const s = await api.dirSize(path);
    if (!s.cancelled) {
      const all = Object.entries({ ...sizes.get(), [path]: { bytes: s.bytes, at: Date.now(), modified } });
      sizes.set(Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, 2000)));
      localStorage.setItem(KEY, JSON.stringify(sizes.get()));
    }
    return s;
  } finally {
    counting.set(new Set([...counting.get()].filter((p) => p !== path)));
  }
}

/* Jobs. */
const jobs = store<Job[]>([]);
export const useJobs = () => useStore(jobs);
export const active = (j: Job) => j.phase === "running" || j.phase === "asking";
export function dismissJob(id: number) {
  jobs.set(jobs.get().filter((j) => j.id !== id || active(j)));
  files.control(id, "dismiss").catch(() => {});
}
/** Called with every job that ends, so a pane can select what arrived. */
export const jobEnded = new Set<(j: Job) => void>();

function onJob(j: Job) {
  const old = jobs.get().find((x) => x.id === j.id);
  // Events can overtake the list that was asked for at the start: an ended job stays ended.
  if (old && !active(old)) return;
  jobs.set(old ? jobs.get().map((x) => (x.id === j.id ? j : x)) : [...jobs.get(), j]);
  if (!active(j)) {
    jobEnded.forEach((cb) => cb(j));
    if (j.phase === "failed") toast(`${j.title}: ${j.error}`, { tone: "warn", ms: 9000 });
    else if (j.notes.length) toast(j.notes.join(" "), { ms: 9000 });
  }
}

let started = false;
/** Listens for the backend's events; once, for as long as Deck runs. */
export function startStore() {
  if (started || !isTauri) return;
  started = true;
  files.onJob(onJob);
  files.onUndo(undo.set);
  files.onChanged(changed);
  files.jobs().then((list) => list.forEach(onJob), () => {});
  files.undoState().then(undo.set, () => {});
  loadTags();
}

/** Seconds that tick while `on`, for relative dates and countdowns. */
export function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
