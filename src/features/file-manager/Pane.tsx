// One folder view with its own history, selection and dialogs. The file manager shows one or
// two of these (dual pane) per tab. A pane can also be at Home, a tag, or inside an archive.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type HTMLAttributes, type MouseEvent as RMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Archive, ArrowLeftRight, ArrowRightLeft, ArrowUpDown, BetweenVerticalStart, CheckCheck, ChevronDown, CirclePlus, ClipboardPaste, Columns3, Copy, CopyPlus, Disc, Ellipsis, ExternalLink, Eye,
  FilePlus, FolderInput, FolderOpen, FolderPlus, FolderTree, GitBranch, GitCompare, Grid2x2, Images, Inbox, LayoutGrid, Link, List, ListFilter, PackageOpen, PanelRight, PanelTop,
  Pin, Redo2, RefreshCw, Rows3, Scissors, Search, Send, ShieldCheck, SquareTerminal, Tag as TagIcon, TextCursorInput, Trash2, Undo2, Wrench, X, type LucideIcon,
} from "lucide-react";
import { api, errorMessage, type FilesView, type Settings, type SortBy } from "../../services/api";
import { files, type ArchiveListing, type Difference, type GitView } from "../../services/files";
import { navigate } from "../../hooks/useRoute";
import { useEnvironment } from "../../stores/environment";
import { useSettings } from "../../stores/settings";
import { cx, Skeleton } from "../../components/ui";
import { ConfirmDialog, PromptDialog } from "../../components/dialog";
import { toast } from "../../components/Toast";
import { matcher } from "../../utils/filter";
import { trashWithUndo } from "../../utils/trash";
import { bytes } from "../../utils/format";
import type { FileEntry, Place } from "../../types/system";
import { canDrop, dragData, drop as dropFiles, extract, keysFree, passwords, pressed, putInto, warn } from "./actions";
import { AddressBar, type SearchState } from "./AddressBar";
import { BatchRename } from "./BatchRename";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { ArchiveDialog, ConvertDialog, DiffDialog } from "./Dialogs";
import { HomePage } from "./Home";
import { isDirLike } from "./icons";
import { JobStrip } from "./Jobs";
import { ARCHIVE, archiveChildren, archivePath, capital, HOME, isReal, locationName, parentLocation, parseArchive, TAG_COLOR, TAGS } from "./locations";
import { mediaKind, QuickLook } from "./Media";
import { PropertiesPanel } from "./Properties";
import { groupEntries, nextSort, sortEntries } from "./sorting";
import { addToShelf, changed, countSize, jobEnded, pasteInto, runUndo, setClipboard, toggleTag, useClipboard, useCounting, useSizes, useTags, useUndo, useVersion } from "./store";
import { baseName, dirName, openFile } from "./tabs";
import { Items } from "./Views";

type Shown = { at: string; entries: FileEntry[]; hidden: number; writable: boolean; note?: string };
type Dialog =
  | { kind: "new-folder" | "new-file" }
  | { kind: "rename"; entry: FileEntry }
  | { kind: "batch-rename" | "archive" | "convert" | "delete" | "group"; paths: string[] }
  | { kind: "diff"; a: string; b: string }
  | { kind: "password"; file: string; then: () => void };

export type Command = { id: string; label: string; icon: LucideIcon; keys?: string[]; enabled: boolean; run: () => void };
/** What the file manager around it may ask of the focused pane. */
export type PaneHandle = { commands: Command[]; go: (p: string) => void; selected: string[] };
export type NavRequest = { path: string; seq: number } | null;
export type Compared = { left: string; right: string; result: Record<string, Difference> } | null;

export const VIEWS: { id: FilesView; label: string; icon: LucideIcon }[] = [
  { id: "list", label: "Details", icon: Rows3 },
  { id: "compact", label: "List", icon: List },
  { id: "grid", label: "Grid", icon: LayoutGrid },
  { id: "cards", label: "Cards", icon: Grid2x2 },
  { id: "columns", label: "Columns", icon: Columns3 },
  { id: "photos", label: "Photos", icon: Images },
];
const SORTS: { key: SortBy["key"]; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "modified", label: "Date modified" },
  { key: "type", label: "Type" },
  { key: "size", label: "Size" },
];
const GROUPS: { id: Settings["filesGroup"]; label: string }[] = [
  { id: "none", label: "No groups" },
  { id: "name", label: "Name" },
  { id: "modified", label: "Date modified" },
  { id: "type", label: "Type" },
  { id: "size", label: "Size" },
  { id: "tag", label: "Tag" },
];
const DOC = /\.(pdf|docx?|odt|rtf|xlsx?|ods|csv|pptx?|odp|txt|md|epub)$/i;
type Kind = "all" | "folder" | "image" | "video" | "audio" | "document" | "archive";
const KINDS: { id: Kind; label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "folder", label: "Folders" },
  { id: "image", label: "Pictures" },
  { id: "video", label: "Videos" },
  { id: "audio", label: "Sound" },
  { id: "document", label: "Documents" },
  { id: "archive", label: "Archives" },
];
const ofKind = (e: FileEntry, k: Kind) => k === "all" || (k === "folder" ? isDirLike(e) : !isDirLike(e) && (k === "document" ? DOC.test(e.name) : k === "archive" ? ARCHIVE.test(e.name) : mediaKind(e.name) === k));

/** Back and forward of every pane, so switching tabs keeps them. */
const history = new Map<string, { back: string[]; forward: string[] }>();
const NONE: ReadonlySet<string> = new Set();

export function Pane({
  id,
  side,
  initialPath,
  request,
  focused,
  active,
  places,
  bar,
  onFocus,
  onPath,
  onOpenTab,
  other,
  compared,
  onCompare,
  onSend,
  onRules,
  handle,
}: {
  id: string;
  side: "left" | "right";
  initialPath: string;
  request: NavRequest;
  focused: boolean;
  /** Is the pane on screen and not behind an open file? Keys do nothing otherwise. */
  active: boolean;
  places: Place[];
  /** Where the address bar goes; only the focused pane shows one. */
  bar: HTMLElement | null;
  onFocus: () => void;
  onPath: (p: string) => void;
  onOpenTab: (p: string) => void;
  /** Where the other pane is, when there is one. */
  other: string | null;
  compared: Compared;
  onCompare: (how: { contents: boolean; deep: boolean } | null) => void;
  onSend: (paths: string[]) => void;
  onRules: (folder: string) => void;
  handle: { current: PaneHandle | null };
}) {
  const { settings, set } = useSettings();
  const { env } = useEnvironment();
  const home = env?.home ?? places.find((p) => p.id === "home")?.path ?? null;
  const [loc, setLoc] = useState(initialPath);
  const [back, setBack] = useState<string[]>(() => history.get(id)?.back ?? []);
  const [forward, setForward] = useState<string[]>(() => history.get(id)?.forward ?? []);
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(NONE);
  const [search, setSearch] = useState<SearchState>(null);
  const [found, setFound] = useState<{ text: string; entries: FileEntry[]; truncated: boolean } | null>(null);
  const [searching, setSearching] = useState(false);
  const [kind, setKind] = useState<Kind>("all");
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [look, setLook] = useState<number | null>(null);
  const [git, setGit] = useState<GitView | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const cursor = useRef<string | null>(null);

  const version = useVersion();
  const clipboard = useClipboard();
  const undo = useUndo();
  const tags = useTags();
  const sizes = useSizes();
  const counting = useCounting();

  const arc = parseArchive(loc);
  const real = isReal(loc);
  const showHidden = settings.filesShowHidden;
  const view = settings.filesFolderViews[loc] ?? settings.filesView;
  const cut = useMemo(() => new Set(clipboard?.cut ? clipboard.paths : []), [clipboard]);

  useEffect(() => void history.set(id, { back, forward }), [id, back, forward]);

  /* ------------------------------------------------------------ loading */
  const seq = useRef(0);
  const listed = useRef<{ file: string; list: ArchiveListing } | null>(null);
  const load = useCallback(
    async (fresh: boolean) => {
      const n = ++seq.current;
      setLoading(true);
      const read = async (): Promise<Shown> => {
        if (loc === HOME) return { at: loc, entries: [], hidden: 0, writable: false };
        if (loc.startsWith("tag:")) return { at: loc, entries: await files.tagged(loc.slice(4)), hidden: 0, writable: false };
        const a = parseArchive(loc);
        if (a) {
          let list = !fresh && listed.current?.file === a.file ? listed.current.list : null;
          list ??= await files.archiveList(a.file, passwords.get(a.file) ?? null);
          if (list.password) {
            if (n === seq.current) setDialog({ kind: "password", file: a.file, then: () => load(true) });
            throw new Error(list.password === "wrong" ? "That password does not open this archive." : "This archive has a password.");
          }
          listed.current = { file: a.file, list };
          const entries = archiveChildren(list.items, a.inner).map((c): FileEntry => ({ name: c.name, path: archivePath(a.file, c.path), kind: c.isDir ? "dir" : "file", targetIsDir: false, size: c.size, modified: c.modified, mode: 0, hidden: false, readable: true }));
          return { at: loc, entries, hidden: 0, writable: list.editable, note: list.truncated ? "This archive holds more than Deck lists." : undefined };
        }
        const l = await api.list(loc, showHidden);
        return { at: loc, entries: l.entries, hidden: l.hiddenCount, writable: l.writable };
      };
      try {
        const s = await read();
        if (n !== seq.current) return;
        setShown(s);
        setError(null);
      } catch (e) {
        if (n !== seq.current) return;
        // Never leave another folder's items under this address.
        setShown({ at: loc, entries: [], hidden: 0, writable: false });
        setError(errorMessage(e));
      }
      setLoading(false);
    },
    [loc, showHidden],
  );
  useEffect(() => void load(false), [load]);
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    load(true);
  }, [version, load]);
  // Another program may have changed the folder meanwhile.
  useEffect(() => {
    const again = () => load(false);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [load]);
  useEffect(() => onPath(loc), [loc, onPath]);

  const wantGit = settings.filesGit && real;
  useEffect(() => {
    let live = true;
    if (!wantGit) return setGit(null);
    files.git(loc).then((g) => live && setGit(g), () => live && setGit(null));
    return () => {
      live = false;
    };
  }, [loc, wantGit, shown]);

  /* --------------------------------------------------------- navigation */
  const place = useRef(loc);
  const show = useCallback((p: string) => {
    place.current = p;
    setSelected(NONE);
    setSearch(null);
    setKind("all");
    setError(null);
    anchor.current = cursor.current = null;
    listRef.current?.scrollTo(0, 0);
    setLoc(p);
  }, []);
  const go = useCallback(
    (p: string) => {
      const cur = place.current;
      if (p === cur) return;
      setBack((b) => [...b.slice(-99), cur]);
      setForward([]);
      show(p);
    },
    [show],
  );
  // The places column and the palette navigate this pane through a request.
  useEffect(() => {
    if (request) go(request.path);
  }, [request, go]);
  const goBack = () => {
    const prev = back[back.length - 1];
    if (prev == null) return;
    setBack((b) => b.slice(0, -1));
    setForward((f) => [loc, ...f]);
    show(prev);
  };
  const goForward = () => {
    const next = forward[0];
    if (next == null) return;
    setForward((f) => f.slice(1));
    setBack((b) => [...b, loc]);
    show(next);
  };
  const up = parentLocation(loc);
  const goUp = () => {
    if (!up) return;
    go(up);
    // The folder just left is selected, so Enter goes back in.
    setSelected(new Set([arc && !arc.inner ? arc.file : loc]));
  };
  // Typed by hand: a file opens, its folder shows.
  const goTyped = async (p: string) => {
    if (isReal(p)) {
      const e = await api.properties(p).then((x) => x.entry, () => null);
      if (e && !isDirLike(e)) return ARCHIVE.test(p) ? go(archivePath(p)) : openFile(p).catch(warn);
    }
    go(p);
  };

  /* ------------------------------------------------------------- search */
  const deepText = search?.deep && real ? search.text.trim() : "";
  useEffect(() => {
    if (deepText.length < 2) {
      setFound(null);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      api
        .search(loc, deepText, showHidden)
        .then((r) => live && !r.cancelled && setFound({ text: deepText, entries: r.entries, truncated: r.truncated }))
        .catch((e) => live && warn(e))
        .finally(() => live && setSearching(false));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [deepText, loc, showHidden, version]);

  const deep = !!deepText && !!found;
  const entries = useMemo(() => {
    const known = new Map(Object.entries(sizes).map(([p, s]) => [p, s.bytes]));
    const list = deep ? found!.entries : (shown?.entries ?? []);
    const match = matcher(deep ? "" : (search?.text ?? ""));
    return sortEntries(list.filter((e) => match(e.name) && ofKind(e, kind)), settings.filesSort, known);
  }, [shown, deep, found, search, kind, settings.filesSort, sizes]);
  const groups = useMemo(() => (loc === HOME ? null : groupEntries(entries, settings.filesGroup, tags)), [entries, settings.filesGroup, tags, loc]);
  const picked = useMemo(() => entries.filter((e) => selected.has(e.path)), [entries, selected]);
  const one = picked.length === 1 ? picked[0] : null;
  const paths = picked.map((e) => e.path);
  const canWrite = !!shown?.writable && shown.at === loc;
  const names = (l: FileEntry[]) => (l.length === 1 ? `“${l[0].name}”` : `${l.length} items`);

  /* ------------------------------------------------------------ actions */
  const act = (p: Promise<unknown>, done?: string) =>
    p.then(
      () => {
        if (done) toast(done);
        changed();
      },
      (e) => {
        warn(e);
        changed();
      },
    );

  const open = async (e: FileEntry) => {
    if (isDirLike(e)) return e.readable ? go(e.path) : warn(new Error(`You don’t have permission to open “${e.name}”.`));
    const a = parseArchive(e.path);
    if (a) {
      const peek = () => files.archivePeek(a.file, a.inner, passwords.get(a.file) ?? null).then(openFile);
      const locked = listed.current?.list.items.some((i) => i.path === a.inner && i.encrypted);
      if (locked && !passwords.has(a.file)) return setDialog({ kind: "password", file: a.file, then: () => peek().catch((x) => (passwords.delete(a.file), warn(x))) });
      return peek().catch(warn);
    }
    if (ARCHIVE.test(e.name)) return go(archivePath(e.path));
    openFile(e.path).catch(warn);
  };

  const unpack = async (file: string, dest: string, only: string[] = [], named = false) => {
    try {
      if ((await extract(file, dest, only, named)) === "password") setDialog({ kind: "password", file, then: () => extract(file, dest, only, named).catch(warn) });
    } catch (e) {
      warn(e);
    }
  };
  const archivesPicked = real && picked.length > 0 && picked.every((e) => !isDirLike(e) && ARCHIVE.test(e.name));

  const copy = (isCut: boolean) => {
    if (arc) return warn(new Error("Drag items out of the archive, or use Extract."));
    setClipboard(paths, isCut);
    toast(`${isCut ? "Cut" : "Copied"} ${names(picked)}.`, { ms: 2500 });
  };
  const paste = (dest = loc) => {
    const a = parseArchive(dest);
    if (!a) return void pasteInto(dest).catch(warn);
    if (!clipboard) return warn(new Error("Copy files in Deck first."));
    putInto(clipboard.paths, dest, true).catch(warn);
  };
  const remove = () => {
    if (!picked.length) return;
    if (arc) return setDialog({ kind: "delete", paths });
    setSelected(NONE);
    // Straight to the Trash with an Undo toast; nothing is lost, so no question first.
    trashWithUndo(paths, changed).catch(warn);
  };
  const editArchive = (action: "delete" | "rename" | "folder", items: string[], at: string) => files.archiveEdit(arc!.file, action, items, at, passwords.get(arc!.file) ?? null);

  const setView = (v: FilesView) => {
    const all = Object.entries({ ...settings.filesFolderViews }).filter(([k]) => k !== loc);
    if (v !== settings.filesView) all.push([loc, v]);
    set("filesFolderViews", Object.fromEntries(all.slice(-500))).catch(warn);
  };
  const terminal = () => navigate("terminal", { cwd: loc });
  const pins = settings.filesPinned.length ? settings.filesPinned : places.filter((p) => p.id !== "root" && p.id !== "home").map((p) => p.path);
  const pin = one && isDirLike(one) ? one.path : loc;

  const some = picked.length > 0;
  const own = some && !arc;
  const toOther = other != null && isReal(other);
  const C = (id: string, label: string, icon: LucideIcon, keys: string[] | undefined, enabled: boolean, run: () => void): Command => ({ id, label, icon, keys, enabled, run });
  const commands: Command[] = [
    C("open", "Open", FolderOpen, ["Enter"], !!one, () => open(one!)),
    C("openTab", "Open in a new tab", PanelTop, ["Ctrl+Enter"], !!one && isDirLike(one), () => onOpenTab(one!.path)),
    C("openWith", "Open with the default app", ExternalLink, undefined, !!one && own && !isDirLike(one), () => act(api.open(one!.path))),
    C("look", "Quick look", Eye, ["Space"], !!one && own && one.kind === "file", () => setLook(entries.indexOf(one!))),
    C("newFolder", "New folder…", FolderPlus, ["Ctrl+Shift+N"], canWrite, () => setDialog({ kind: "new-folder" })),
    C("newFile", "New empty file…", FilePlus, undefined, canWrite && real, () => setDialog({ kind: "new-file" })),
    C("cut", "Cut", Scissors, ["Ctrl+X"], own, () => copy(true)),
    C("copy", "Copy", Copy, ["Ctrl+C"], own, () => copy(false)),
    C("paste", "Paste", ClipboardPaste, ["Ctrl+V"], canWrite, () => paste()),
    C("rename", picked.length > 1 ? `Rename ${picked.length} items…` : "Rename…", TextCursorInput, ["F2"], arc ? !!one && canWrite : some, () => setDialog(one ? { kind: "rename", entry: one } : { kind: "batch-rename", paths })),
    C("trash", arc ? "Delete from the archive…" : "Move to Trash", Trash2, ["Delete"], some && (!arc || canWrite), remove),
    C("delete", "Delete for good…", X, ["Shift+Delete"], own, () => setDialog({ kind: "delete", paths })),
    C("duplicate", "Duplicate", CopyPlus, ["Ctrl+Alt+D"], own, () => files.duplicate(paths).catch(warn)),
    C("link", "Make a link", Link, undefined, own && canWrite, () => act(files.link(paths, loc))),
    C("group", "Put in a new folder…", FolderInput, ["Ctrl+G"], own && canWrite, () => setDialog({ kind: "group", paths })),
    C("copyPath", "Copy path", BetweenVerticalStart, ["Ctrl+Shift+C"], some || real, () => navigator.clipboard.writeText((some ? paths : [loc]).join("\n")).then(() => toast("Path copied.", { ms: 2000 }), warn)),
    C("compress", "Compress…", Archive, undefined, own && real && canWrite, () => setDialog({ kind: "archive", paths })),
    C("extract", arc ? (some ? "Extract the selection beside the archive" : "Extract beside the archive") : "Extract here", PackageOpen, undefined, arc ? true : archivesPicked, () => (arc ? unpack(arc.file, dirName(arc.file), picked.map((e) => parseArchive(e.path)!.inner)) : picked.forEach((e) => unpack(e.path, loc)))),
    C("extractTo", "Extract to its own folder", PackageOpen, undefined, archivesPicked, () => picked.forEach((e) => unpack(e.path, loc, [], true))),
    C("convert", "Convert…", ArrowRightLeft, undefined, own && picked.every((e) => e.kind === "file"), () => setDialog({ kind: "convert", paths })),
    C("mount", "Mount disk image", Disc, undefined, !!one && own && /\.(iso|img)$/i.test(one.name), () => act(api.imageMount(one!.path).then(go), `Mounted “${one?.name}” (read-only).`)),
    C("copyOther", "Copy to the other pane", ArrowLeftRight, ["Shift+F5"], some && toOther, () => putInto(paths, other!, true).catch(warn)),
    C("moveOther", "Move to the other pane", ArrowLeftRight, ["Shift+F6"], own && toOther, () => putInto(paths, other!, false).catch(warn)),
    C("compare", compared ? "Stop comparing the panes" : "Compare the two panes", GitCompare, ["Shift+F2"], real && toOther, () => onCompare(compared ? null : { contents: false, deep: false })),
    C("compareAll", "Compare the panes with contents and subfolders", GitCompare, undefined, real && toOther, () => onCompare({ contents: true, deep: true })),
    C("diff", "Compare the two files", GitCompare, undefined, own && picked.length === 2 && picked.every((e) => e.kind === "file"), () => setDialog({ kind: "diff", a: paths[0], b: paths[1] })),
    C("shelf", "Put on the shelf", Inbox, ["Ctrl+Shift+S"], own, () => addToShelf(paths)),
    C("send", "Send to a nearby device…", Send, undefined, own, () => onSend(paths)),
    C("sandbox", "Open in a sandbox", ShieldCheck, undefined, own, () => navigate("terminal", { sandbox: paths.join("\n") })),
    C("terminal", "Open a terminal here", SquareTerminal, ["Ctrl+`"], real, terminal),
    C("rules", "Folder rules…", FolderTree, undefined, true, () => onRules(real ? loc : (home ?? "/"))),
    C("pin", pins.includes(pin) ? "Unpin from the sidebar" : "Pin to the sidebar", Pin, undefined, isReal(pin), () => set("filesPinned", pins.includes(pin) ? pins.filter((p) => p !== pin) : [...pins, pin]).catch(warn)),
    C("all", "Select all", CheckCheck, ["Ctrl+A"], entries.length > 0, () => setSelected(new Set(entries.map((e) => e.path)))),
    C("invert", "Invert the selection", CheckCheck, ["Ctrl+Shift+I"], entries.length > 0, () => setSelected(new Set(entries.filter((e) => !selected.has(e.path)).map((e) => e.path)))),
    C("undo", undo.undo ? `Undo: ${undo.undo}` : "Undo", Undo2, ["Ctrl+Z"], !!undo.undo, () => runUndo(false)),
    C("redo", undo.redo ? `Redo: ${undo.redo}` : "Redo", Redo2, ["Ctrl+Y", "Ctrl+Shift+Z"], !!undo.redo, () => runUndo(true)),
    C("hidden", showHidden ? "Hide hidden files" : "Show hidden files", Eye, ["Ctrl+H"], true, () => set("filesShowHidden", !showHidden).catch(warn)),
    C("preview", settings.filesPreview ? "Hide the preview" : "Show the preview and details", PanelRight, ["Alt+P", "Alt+Enter"], loc !== HOME, () => set("filesPreview", !settings.filesPreview).catch(warn)),
    C("search", "Search", Search, ["Ctrl+F"], loc !== HOME, () => (setEditing(false), setSearch((s) => s ?? { text: "", deep: false }))),
    C("path", "Type a path", TextCursorInput, ["Ctrl+L"], true, () => (setSearch(null), setEditing(true))),
    C("refresh", "Refresh", RefreshCw, ["F5"], true, () => load(true)),
    C("back", "Back", Undo2, ["Alt+ArrowLeft"], back.length > 0, goBack),
    C("forward", "Forward", Redo2, ["Alt+ArrowRight"], forward.length > 0, goForward),
    C("up", "Up", FolderOpen, ["Alt+ArrowUp", "Backspace"], !!up, goUp),
    ...VIEWS.map((v, i) => C(`view-${v.id}`, `View: ${v.label}`, v.icon, [`Ctrl+Shift+${i + 1}`], loc !== HOME, () => setView(v.id))),
  ];
  const cmd = (id: string) => commands.find((c) => c.id === id)!;
  if (focused) handle.current = { commands, go, selected: arc ? [] : paths };

  // What a finished job made in this folder is selected.
  const at = useRef(loc);
  at.current = loc;
  useEffect(() => {
    if (!focused) return;
    const cb = (j: { phase: string; result: string[] }) => {
      const here = j.phase === "done" ? j.result.filter((p) => dirName(p) === at.current) : [];
      if (here.length) setSelected(new Set(here));
    };
    jobEnded.add(cb);
    return () => void jobEnded.delete(cb);
  }, [focused]);

  /* ---------------------------------------------------- mouse and keys */
  const nodes = () => [...(listRef.current?.querySelectorAll<HTMLElement>("[data-path]") ?? [])];
  const range = (from: string, to: string) => {
    const order = nodes().map((n) => n.dataset.path!);
    const [a, b] = [order.indexOf(from), order.indexOf(to)];
    return a < 0 || b < 0 ? [to] : order.slice(Math.min(a, b), Math.max(a, b) + 1);
  };
  const click = (ev: RMouseEvent, e: FileEntry) => {
    if (settings.filesSingleClick && !ev.ctrlKey && !ev.shiftKey) return void open(e);
    const next = new Set(ev.ctrlKey ? selected : NONE);
    if (ev.shiftKey && anchor.current) range(anchor.current, e.path).forEach((p) => next.add(p));
    else if (ev.ctrlKey && selected.has(e.path)) next.delete(e.path);
    else next.add(e.path);
    if (!ev.shiftKey) anchor.current = e.path;
    cursor.current = e.path;
    setSelected(next);
  };
  const moveTo = (node: HTMLElement | undefined, extend: boolean) => {
    const p = node?.dataset.path;
    if (!p) return;
    if (extend && anchor.current) setSelected(new Set(range(anchor.current, p)));
    else {
      anchor.current = p;
      setSelected(new Set([p]));
    }
    cursor.current = p;
    node!.scrollIntoView({ block: "nearest" });
  };
  const arrow = (key: string, extend: boolean) => {
    const list = nodes();
    const i = list.findIndex((n) => n.dataset.path === (cursor.current ?? paths[0]));
    if (i < 0) return moveTo(list[0], false);
    if (key === "Home") return moveTo(list[0], extend);
    if (key === "End") return moveTo(list[list.length - 1], extend);
    if (key === "ArrowLeft" || key === "ArrowRight") {
      if (view === "columns") return key === "ArrowLeft" ? goUp() : one && isDirLike(one) ? void open(one) : undefined;
      if (view === "list") return;
      return moveTo(list[i + (key === "ArrowLeft" ? -1 : 1)], extend);
    }
    // The nearest item in the next row; one column makes that simply the next item.
    const d = key === "ArrowUp" ? -1 : 1;
    const from = list[i].getBoundingClientRect();
    let row: number | null = null;
    let best: HTMLElement | undefined;
    let gap = Infinity;
    for (let n = i + d; n >= 0 && n < list.length; n += d) {
      const r = list[n].getBoundingClientRect();
      if (Math.abs(r.top - from.top) < 4) continue;
      if (row != null && Math.abs(r.top - row) > 4) break;
      row = r.top;
      if (Math.abs(r.left - from.left) < gap) [gap, best] = [Math.abs(r.left - from.left), list[n]];
    }
    moveTo(best, extend);
  };
  const typed = useRef({ text: "", at: 0 });
  const onKey = (e: KeyboardEvent) => {
    if (!keysFree(e) || look != null) return;
    const onButton = !!(e.target as HTMLElement).closest?.("button, a");
    if (onButton && (e.key === "Enter" || e.key === " ")) return;
    const c = commands.find((x) => x.enabled && x.keys?.some((k) => pressed(e, k)));
    if (c) {
      e.preventDefault();
      return c.run();
    }
    if (loc === HOME || e.ctrlKey || e.altKey || e.metaKey) return;
    if (/^Arrow|^Home$|^End$/.test(e.key)) arrow(e.key, e.shiftKey);
    else if (e.key === "Escape") {
      if (compared) onCompare(null);
      setSelected(NONE);
      setSearch(null);
    } else if (e.key.length === 1 && e.key !== " ") {
      // Typing goes to the next item whose name begins like that.
      const t = typed.current;
      t.text = e.timeStamp - t.at > 900 ? e.key : t.text + e.key;
      t.at = e.timeStamp;
      const q = t.text.toLowerCase();
      moveTo(nodes().find((n) => baseName(n.dataset.path!).toLowerCase().startsWith(q)), false);
    } else return;
    e.preventDefault();
  };
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    if (!focused || !active) return;
    const cb = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", cb);
    return () => window.removeEventListener("keydown", cb);
  }, [focused, active]);

  const dragOver = (ev: DragEvent, dest: string) => {
    if (!canDrop(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = ev.ctrlKey ? "copy" : "move";
    if (dropTarget !== dest) setDropTarget(dest);
  };
  const drop = (ev: DragEvent, dest: string) => {
    setDropTarget(null);
    dropFiles(ev, dest);
  };

  // A drag that starts on empty space draws a box; what it touches is selected.
  const isBack = (t: EventTarget, el: HTMLElement) => t === el || !!(t as HTMLElement).dataset?.bg;
  const drawBox = (ev: RMouseEvent<HTMLDivElement>) => {
    const el = ev.currentTarget;
    if (ev.button !== 0 || !isBack(ev.target, el) || loc === HOME) return;
    const r = el.getBoundingClientRect();
    if (ev.clientX - r.left > el.clientWidth) return; // the scroll bar
    ev.preventDefault();
    el.focus({ preventScroll: true });
    const base = ev.ctrlKey ? selected : NONE;
    setSelected(base);
    const [sx, sy] = [ev.clientX - r.left + el.scrollLeft, ev.clientY - r.top + el.scrollTop];
    const move = (m: MouseEvent) => {
      const [x, y] = [m.clientX - r.left + el.scrollLeft, m.clientY - r.top + el.scrollTop];
      if (m.clientY > r.bottom - 24) el.scrollTop += 12;
      else if (m.clientY < r.top + 24) el.scrollTop -= 12;
      const b = { x: Math.min(x, sx), y: Math.min(y, sy), w: Math.abs(x - sx), h: Math.abs(y - sy) };
      setBox(b);
      const hit = nodes().filter((n) => {
        const q = n.getBoundingClientRect();
        const [nx, ny] = [q.left - r.left + el.scrollLeft, q.top - r.top + el.scrollTop];
        return nx < b.x + b.w && nx + q.width > b.x && ny < b.y + b.h && ny + q.height > b.y;
      });
      setSelected(new Set([...base, ...hit.map((n) => n.dataset.path!)]));
    };
    const end = () => {
      setBox(null);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
  };

  /* -------------------------------------------------------------- menus */
  const item = (id: string, over: Partial<Exclude<MenuItem, { separator: true }>> = {}): MenuItem => {
    const c = cmd(id);
    return { label: c.label, icon: c.icon, run: c.run, disabled: !c.enabled, shortcut: c.keys?.[0].replace(/\+/g, " ").replace("Arrow", "").replace("Delete", "Del"), ...over };
  };
  /** Only when it can be used. */
  const maybe = (id: string, over: Partial<Exclude<MenuItem, { separator: true }>> = {}) => item(id, { hidden: !cmd(id).enabled, ...over });
  const line: MenuItem = { separator: true };
  const tagMenu: MenuItem[] = TAGS.map((t) => ({ label: capital(t), dot: TAG_COLOR[t], checked: some && paths.every((p) => tags[p]?.includes(t)), run: () => toggleTag(paths, t).catch(warn) }));
  const sortMenu: MenuItem[] = [
    ...SORTS.map((s): MenuItem => ({ label: s.label, checked: settings.filesSort[0]?.key === s.key, run: () => set("filesSort", [{ key: s.key, dir: settings.filesSort[0]?.dir ?? 1 }]).catch(warn) })),
    line,
    ...([1, -1] as const).map((d): MenuItem => ({ label: d === 1 ? "Ascending" : "Descending", checked: (settings.filesSort[0]?.dir ?? 1) === d, run: () => set("filesSort", settings.filesSort.map((s, i) => (i ? s : { ...s, dir: d }))).catch(warn) })),
    line,
    { label: "Group by", icon: Rows3, sub: GROUPS.map((g) => ({ label: g.label, checked: settings.filesGroup === g.id, run: () => set("filesGroup", g.id).catch(warn) })) },
  ];
  const viewMenu: MenuItem[] = [
    ...VIEWS.map((v, i): MenuItem => ({ label: v.label, icon: v.icon, checked: view === v.id, shortcut: `Ctrl Shift ${i + 1}`, run: () => setView(v.id) })),
    line,
    { label: "Use this view for every folder", run: () => set("filesView", view).then(() => set("filesFolderViews", {})).catch(warn) },
  ];
  const filterMenu: MenuItem[] = [...KINDS.map((k): MenuItem => ({ label: k.label, checked: kind === k.id, run: () => setKind(k.id) })), line, item("hidden")];
  const newMenu: MenuItem[] = [item("newFolder"), item("newFile")];
  const toolMenu: MenuItem[] = [item("compress"), item("extract"), maybe("extractTo"), item("convert"), item("diff"), line, item("link"), item("group"), item("duplicate"), line, item("terminal"), item("sandbox"), maybe("mount"), line, item("rules")];
  const moreMenu: MenuItem[] = [item("undo"), item("redo"), line, item("all"), item("invert"), item("copyPath"), line, item("shelf"), item("pin"), maybe("copyOther"), maybe("moveOther"), maybe("compare"), maybe("compareAll"), line, item("hidden"), item("delete", { danger: true })];

  const entryMenu = (e: FileEntry): MenuItem[] => [
    maybe("open"),
    maybe("openTab"),
    maybe("openWith"),
    maybe("look"),
    ...(deep || loc.startsWith("tag:") ? [{ label: "Show in its folder", icon: FolderOpen, run: () => (go(dirName(e.path)), setSelected(new Set([e.path]))) } as MenuItem] : []),
    line,
    maybe("cut"),
    maybe("copy"),
    { label: "Paste into the folder", icon: ClipboardPaste, run: () => paste(e.path), hidden: !one || !isDirLike(e) || !!arc },
    maybe("duplicate"),
    maybe("copyPath"),
    maybe("copyOther"),
    maybe("moveOther"),
    line,
    maybe("rename"),
    { label: "Tags", icon: TagIcon, sub: tagMenu, hidden: !!arc },
    { label: "More", icon: Wrench, sub: [maybe("link"), maybe("group"), maybe("shelf"), maybe("send"), maybe("sandbox"), maybe("diff"), maybe("pin", { hidden: !one || !isDirLike(e) })], hidden: !!arc },
    line,
    maybe("compress"),
    maybe("extract"),
    maybe("extractTo"),
    maybe("convert"),
    maybe("mount"),
    line,
    maybe("trash", { danger: true }),
    { label: "Details", icon: PanelRight, run: cmd("preview").run, hidden: settings.filesPreview || !!arc },
  ];
  const backMenu: MenuItem[] = [maybe("newFolder"), maybe("newFile"), line, maybe("paste"), maybe("undo"), line, { label: "View", icon: LayoutGrid, sub: viewMenu }, { label: "Sort", icon: ArrowUpDown, sub: sortMenu }, item("hidden"), line, maybe("extract", { hidden: !arc }), maybe("terminal"), maybe("rules", { hidden: !real }), maybe("pin", { hidden: !real }), item("refresh")];

  const itemProps = (e: FileEntry) =>
    ({
      "data-path": e.path,
      draggable: true,
      onDragStart: (ev: DragEvent) => {
        const list = selected.has(e.path) ? paths : [e.path];
        if (!selected.has(e.path)) setSelected(new Set([e.path]));
        dragData(ev, list);
      },
      onDragOver: isDirLike(e) ? (ev: DragEvent) => dragOver(ev, e.path) : undefined,
      onDragLeave: () => setDropTarget(null),
      onDrop: isDirLike(e) ? (ev: DragEvent) => drop(ev, e.path) : undefined,
      onClick: (ev: RMouseEvent) => click(ev, e),
      onDoubleClick: () => !settings.filesSingleClick && open(e),
      onMouseDown: (ev: RMouseEvent) => ev.button === 1 && ev.preventDefault(),
      onAuxClick: (ev: RMouseEvent) => {
        // The middle button: a folder in a new tab, a file to another format.
        if (ev.button !== 1) return;
        if (isDirLike(e)) onOpenTab(e.path);
        else if (isReal(e.path)) setDialog({ kind: "convert", paths: [e.path] });
      },
      onContextMenu: (ev: RMouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!selected.has(e.path)) setSelected(new Set([e.path]));
        anchor.current = cursor.current = e.path;
        setMenuAt({ x: ev.clientX, y: ev.clientY, path: e.path });
      },
    }) as HTMLAttributes<HTMLElement> & { draggable: boolean };
  // The menu for an item is built after the click has selected it.
  const [menuAt, setMenuAt] = useState<{ x: number; y: number; path: string } | null>(null);
  const menuEntry = menuAt && entries.find((e) => e.path === menuAt.path);

  // Plain functions, not components: a component made in here would be new on every render, and a
  // button replaced between press and release never gets its click.
  const dropDown = (items: MenuItem[], label: string, Icon: LucideIcon, children?: ReactNode) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-haspopup="menu"
      onMouseDown={(e) => menu && e.stopPropagation()}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { x: r.left, y: r.bottom + 4, items });
      }}
      className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-fg-2 hover:bg-hover hover:text-fg [&>svg]:size-4"
    >
      <Icon />
      {children}
      <ChevronDown className="size-3! text-fg-3" />
    </button>
  );
  const button = (which: string, on?: boolean) => {
    const c = cmd(which);
    return (
      <Tool label={c.keys ? `${c.label} (${c.keys[0].replace(/\+/g, " ")})` : c.label} onClick={c.run} disabled={!c.enabled} pressed={on}>
        <c.icon />
      </Tool>
    );
  };
  const kindLabel = KINDS.find((k) => k.id === kind)!.label;
  const rule = <span className="mx-1.5 h-5 w-px shrink-0 bg-line" aria-hidden />;
  const isFolderPage = loc !== HOME;
  const total = deep ? found!.entries.length : (shown?.entries.length ?? 0);
  const shownHere = shown?.at === loc;
  const diff = compared && compared[side] === loc ? compared.result : null;

  return (
    <div className={cx("@container flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-bg", focused && other != null ? "border-line-strong" : "border-line")} onMouseDownCapture={onFocus} role="group" aria-label={locationName(loc)}>
      {focused &&
        bar &&
        createPortal(
          <AddressBar
            location={loc}
            home={home}
            canBack={back.length > 0}
            canForward={forward.length > 0}
            canUp={!!up}
            onBack={goBack}
            onForward={goForward}
            onUp={goUp}
            onRefresh={() => load(true)}
            onGo={goTyped}
            onTerminal={terminal}
            editing={editing}
            setEditing={setEditing}
            search={search}
            setSearch={setSearch}
            searching={searching}
            dropTarget={dropTarget}
            dragOver={dragOver}
            drop={drop}
          />,
          bar,
        )}

      {isFolderPage && (
        <div className="flex h-11 shrink-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-line px-2 [&::-webkit-scrollbar]:hidden" role="toolbar" aria-label="Commands">
          {dropDown(newMenu, "New", CirclePlus, <span className="text-fg">New</span>)}
          {rule}
          <span className="@max-lg:hidden">{button("cut")}</span>
          {button("copy")}
          {button("paste")}
          <span className="@max-xl:hidden">{button("rename")}</span>
          <span className="@max-2xl:hidden">{button("send")}</span>
          {button("trash")}
          {dropDown(toolMenu, "Tools", Wrench)}
          {dropDown(moreMenu, "More", Ellipsis)}
          <span className="flex-1" />
          {dropDown(filterMenu, `Filter: ${kindLabel}`, ListFilter, kind !== "all" && <span className="text-meta text-accent">{kindLabel}</span>)}
          {dropDown(sortMenu, "Sort and group", ArrowUpDown)}
          {dropDown(viewMenu, "View", VIEWS.find((v) => v.id === view)!.icon)}
          {rule}
          {button("preview", settings.filesPreview)}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {loc === HOME ? (
          <div className="min-w-0 flex-1">
            <HomePage places={places} onGo={go} />
          </div>
        ) : (
          <div
            ref={listRef}
            tabIndex={0}
            className={cx("relative min-w-0 flex-1 overflow-auto focus-visible:outline-none", dropTarget === loc && "bg-accent/5")}
            onMouseDown={drawBox}
            onDragOver={(ev) => dragOver(ev, loc)}
            onDragLeave={(ev) => ev.target === ev.currentTarget && setDropTarget(null)}
            onDrop={(ev) => drop(ev, loc)}
            onContextMenu={(e) => {
              e.preventDefault();
              setSelected(NONE);
              setMenu({ x: e.clientX, y: e.clientY, items: backMenu });
            }}
          >
            {!shown && loading && (
              <div className="px-4">
                <Skeleton count={14} />
              </div>
            )}
            {error && (
              <div className="p-6" role="alert">
                <p className="mb-3">{error}</p>
                {up && (
                  <button type="button" className="text-accent hover:underline" onClick={goUp}>
                    Go up
                  </button>
                )}
              </div>
            )}
            {entries.length > 0 && (
              <Items
                view={view}
                location={loc}
                entries={entries}
                groups={groups}
                selected={selected}
                cut={cut}
                dropTarget={dropTarget}
                tags={tags}
                git={git && !deep ? git.states : null}
                diff={diff}
                side={side}
                sizes={sizes}
                counting={counting}
                showFolder={deep || loc.startsWith("tag:")}
                fullDates={settings.filesFullDates}
                sort={settings.filesSort}
                showHidden={showHidden}
                onSort={(k, add) => set("filesSort", nextSort(settings.filesSort, k, add)).catch(warn)}
                onCount={(e) => countSize(e.path, e.modified).catch(warn)}
                onGo={go}
                itemProps={itemProps}
              />
            )}
            {!entries.length && !error && shownHere && !loading && !searching && (
              <p className="px-6 py-6 text-fg-3" data-bg="1">
                {search?.text.trim() || kind !== "all"
                  ? `Nothing here fits${search?.text.trim() ? ` “${search.text.trim()}”` : " the filter"}.${real && search?.text.trim() && !search.deep ? " Press Enter to search the subfolders." : ""}`
                  : loc.startsWith("tag:")
                    ? "Nothing has this tag yet. Right-click a file and pick Tags."
                    : shown?.hidden
                      ? `Only hidden files here (${shown.hidden}). Press Ctrl H to show them.`
                      : "This folder is empty."}
              </p>
            )}
            {box && <div className="pointer-events-none absolute z-20 rounded-sm border border-accent bg-accent/15" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
          </div>
        )}
        {settings.filesPreview && isFolderPage && !arc && <PropertiesPanel entry={one} folder={real ? loc : null} onClose={cmd("preview").run} />}
      </div>

      {isFolderPage && (
        <div className="num flex h-8 shrink-0 items-center gap-3 border-t border-line px-4 text-meta whitespace-nowrap text-fg-3">
          <span>
            {entries.length !== total ? `${entries.length} of ${total}` : total} {total === 1 ? "item" : "items"}
            {some && ` · ${picked.length} selected`}
            {some && picked.every((e) => e.kind === "file") && ` (${bytes(picked.reduce((s, e) => s + e.size, 0))})`}
          </span>
          {deep && found?.truncated && <span>The first results only</span>}
          {!deep && shownHere && !showHidden && !!shown?.hidden && <span>{shown.hidden} hidden</span>}
          {real && shownHere && !error && !shown?.writable && <span>Read-only folder</span>}
          {shown?.note && <span>{shown.note}</span>}
          {diff && <span>{Object.keys(diff).length ? `${Object.keys(diff).length} differences` : "Both panes hold the same"}</span>}
          <span className="ml-auto flex min-w-0 items-center gap-3">
            {focused && <JobStrip />}
            {git && (
              <span className="flex min-w-0 items-center gap-1.5" title={git.root}>
                <GitBranch className="size-3.5 shrink-0" />
                <span className="truncate">{git.branch}</span>
                {git.ahead > 0 && <span>↑{git.ahead}</span>}
                {git.behind > 0 && <span>↓{git.behind}</span>}
              </span>
            )}
          </span>
        </div>
      )}

      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {menuAt && menuEntry && <ContextMenu x={menuAt.x} y={menuAt.y} items={entryMenu(menuEntry)} onClose={() => setMenuAt(null)} />}
      {look != null && <QuickLook entries={entries} start={look} onClose={() => setLook(null)} />}

      {dialog?.kind === "new-folder" && (
        <PromptDialog
          title="New folder"
          label="Name"
          initial="New folder"
          confirm="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            if (arc) return void (await editArchive("folder", [name], arc.inner));
            const made = await api.createFolder(loc, name);
            setSelected(new Set([made]));
            changed();
          }}
        />
      )}
      {dialog?.kind === "new-file" && (
        <PromptDialog
          title="New empty file"
          label="Name"
          initial="Untitled.txt"
          confirm="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const made = await api.createFile(loc, name);
            setSelected(new Set([made]));
            changed();
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <PromptDialog
          title="Rename"
          label={`New name for “${dialog.entry.name}”`}
          initial={dialog.entry.name}
          confirm="Rename"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const a = parseArchive(dialog.entry.path);
            if (a) return void (await editArchive("rename", [a.inner], name));
            const to = await api.rename(dialog.entry.path, name);
            setSelected(new Set([to]));
            changed();
          }}
        />
      )}
      {dialog?.kind === "group" && (
        <PromptDialog
          title={`Put ${dialog.paths.length === 1 ? "1 item" : `${dialog.paths.length} items`} in a new folder`}
          label="Name of the folder"
          initial="New folder"
          confirm="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const made = await files.group(dialog.paths, name);
            setSelected(new Set([made]));
            changed();
          }}
        />
      )}
      {dialog?.kind === "password" && (
        <PromptDialog
          secret
          title={`Password for “${baseName(dialog.file)}”`}
          label="Password"
          confirm="Open"
          onClose={() => setDialog((d) => (d === dialog ? null : d))}
          onSubmit={async (pw) => {
            passwords.set(dialog.file, pw);
            if ((await files.archiveList(dialog.file, pw)).password === "wrong") {
              passwords.delete(dialog.file);
              throw new Error("That is not the password.");
            }
            dialog.then();
          }}
        />
      )}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          danger
          title={arc ? "Delete from the archive?" : "Delete for good?"}
          body={`${dialog.paths.length === 1 ? `“${baseName(dialog.paths[0])}”` : `${dialog.paths.length} items`} will be gone. This can’t be undone${arc ? "" : ", and nothing goes to the Trash"}.`}
          confirm="Delete"
          onClose={() => setDialog(null)}
          onConfirm={() => {
            setSelected(NONE);
            (arc ? editArchive("delete", dialog.paths.map((p) => parseArchive(p)!.inner), "") : files.remove(dialog.paths)).catch(warn);
          }}
        />
      )}
      {dialog?.kind === "batch-rename" && (
        <BatchRename
          paths={dialog.paths}
          onClose={() => setDialog(null)}
          onDone={(n) => {
            setSelected(NONE);
            toast(`Renamed ${n} item${n === 1 ? "" : "s"}.`);
            changed();
          }}
        />
      )}
      {dialog?.kind === "archive" && <ArchiveDialog paths={dialog.paths} dest={loc} onClose={() => setDialog(null)} />}
      {dialog?.kind === "convert" && <ConvertDialog paths={dialog.paths} onClose={() => setDialog(null)} />}
      {dialog?.kind === "diff" && <DiffDialog a={dialog.a} b={dialog.b} onClose={() => setDialog(null)} />}
    </div>
  );
}

export function Tool({ label, onClick, disabled, pressed: on, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      disabled={disabled}
      className={cx("grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent [&>svg]:size-4", on && "bg-hover text-fg")}
    >
      {children}
    </button>
  );
}
