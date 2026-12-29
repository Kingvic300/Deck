// The file manager's tabs. A tab shows a folder, or one file in Deck's viewer. The state lives
// outside the component so tabs survive switching modules, and so anything can open a tab: a
// finished download, "Open with Deck", search results, recent files.
import { navigate } from "../../hooks/useRoute";
import { api } from "../../services/api";

/** `file` is set on a file tab; `left` and `right` are then the folder that holds it. */
export type Tab = { id: number; left: string; right: string; file?: string; name?: string; pinned?: boolean };
export type TabState = { tabs: Tab[]; active: number; dual: boolean };

let saved: TabState | null = null;
let nextId = 1;
const listeners = new Set<(s: TabState) => void>();

export const savedTabs = () => saved;
export const saveTabs = (s: TabState) => void (saved = s);
export const newTabId = () => nextId++;

/* Sessions: the open tabs as they are kept between runs, or under a name. */
export type Session = { tabs: Omit<Tab, "id">[]; active: number; dual: boolean };
export const toSession = (s: TabState): Session => ({ tabs: s.tabs.map(({ id: _, ...t }) => t), active: Math.max(0, s.tabs.findIndex((t) => t.id === s.active)), dual: s.dual });
/** Reads a stored session; whatever is not a tab is left out. */
export function fromSession(v: unknown): TabState | null {
  const s = v as Partial<Session> | null;
  if (!s || !Array.isArray(s.tabs)) return null;
  const tabs = s.tabs.filter((t) => t && typeof t.left === "string" && typeof t.right === "string").map((t) => ({ ...t, id: nextId++ }));
  if (!tabs.length) return null;
  return { tabs, active: (tabs[Number(s.active) || 0] ?? tabs[0]).id, dual: !!s.dual };
}
let restored = false;
/** The tabs of the last run, once; tabs opened before the file manager was on screen follow. */
export function restore(session: unknown): TabState | null {
  if (restored) return saved;
  restored = true;
  const old = fromSession(session);
  if (old) saved = saved ? { ...saved, tabs: [...old.tabs, ...saved.tabs] } : old;
  return saved;
}
/** Tells the file manager, when it is on screen, that something outside it changed the tabs. */
export function onTabs(cb: (s: TabState) => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

export const baseName = (p: string) => p.split("/").pop() || p;
export const dirName = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

/** Adds `tab` after the open one (so closing it goes back there) and shows it. */
function add(tab: Tab) {
  const tabs = saved?.tabs ?? [];
  const at = tabs.findIndex((t) => t.id === saved?.active);
  const next = { tabs: at < 0 ? [...tabs, tab] : [...tabs.slice(0, at + 1), tab, ...tabs.slice(at + 1)], active: tab.id, dual: saved?.dual ?? false };
  saved = next;
  listeners.forEach((l) => l(next));
  navigate("files");
}

/** Opens `dir` in a new file manager tab and switches to it. */
export function showInFiles(dir: string) {
  add({ id: nextId++, left: dir, right: dir });
}

/** Opens `path` in a file tab, or switches to the tab that already shows it. */
export function openInViewer(path: string) {
  const open = saved?.tabs.find((t) => t.file === path);
  if (open && saved) {
    const next = { ...saved, active: open.id };
    saved = next;
    listeners.forEach((l) => l(next));
    return navigate("files");
  }
  const dir = dirName(path);
  add({ id: nextId++, left: dir, right: dir, file: path });
}

// Things to run, install or mount, and formats Deck has no reader for. Everything else opens in
// Deck: documents, PDFs, images, video, audio, code, Markdown, fonts and archives.
const EXTERNAL = /\.(deb|rpm|appimage|flatpakref|flatpakrepo|snap|run|bin|exe|msi|dmg|iso|img|vmdk|vdi|qcow2|ova|torrent|desktop|doc|ppt|pub|one|psd|xcf|ai|eps|kra|blend|sketch|fig|heic|heif|tiff?|jxl|raw|cr2|nef|arw|dng|kdbx|sqlite3?|db|7z|rar)$/i;

/** Opens a file the way a double-click does: in Deck when it can show it, else its default app. */
export async function openFile(path: string): Promise<void> {
  if (EXTERNAL.test(path)) return api.open(path);
  openInViewer(path);
}

/** Opens a file or a folder, for lists that don't know which one they hold. */
export async function openPath(path: string, isDir: boolean): Promise<void> {
  return isDir ? showInFiles(path) : openFile(path);
}
