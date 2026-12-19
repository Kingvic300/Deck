// One folder view with its own history, selection and dialogs. The file manager shows one or
// two of these (dual pane) per tab.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent } from "react";
import { trashWithUndo } from "../../utils/trash";
import {
  ArrowLeft, ArrowRight, ArrowUp, Archive, ChevronRight, ClipboardPaste, Copy, ExternalLink, Eye, EyeOff, FilePlus, FolderInput, FolderOpen, FolderPlus, Info,
  LayoutGrid, List, PackageOpen, Pencil, RefreshCw, Scissors, Trash2, X, Disc,
  Home as HomeIcon,
  ShieldCheck,
} from "lucide-react";
import { navigate } from "../../hooks/useRoute";
import { useEnvironment } from "../../stores/environment";
import { BatchRename } from "./BatchRename";
import { api, errorMessage } from "../../services/api";
import { useSettings } from "../../stores/settings";
import { cx, Skeleton } from "../../components/ui";
import { NoMatches, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { openFile } from "./tabs";
import { PromptDialog } from "../../components/dialog";
import { bytes, fmtDate } from "../../utils/format";
import type { FileEntry, Listing } from "../../types/system";
import { iconFor, isDirLike, typeLabel } from "./icons";
import { PropertiesPanel } from "./Properties";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { FolderThumb, QuickLook, Thumbnail } from "./Media";

type SortKey = "name" | "size" | "modified" | "type";
type Dialog = { kind: "new-folder" } | { kind: "new-file" } | { kind: "rename"; entry: FileEntry } | { kind: "batch-rename"; paths: string[] } | { kind: "archive"; paths: string[] } | null;

/** Copy/cut buffer shared by every pane and tab. */
let clipboard: { paths: string[]; cut: boolean } | null = null;

const DRAG_TYPE = "application/x-deck-paths";
const ARCHIVE = /\.(zip|tar|tar\.gz|tgz)$/i;

function compare(a: FileEntry, b: FileEntry, key: SortKey, dir: 1 | -1): number {
  const da = isDirLike(a) ? 0 : 1;
  const db = isDirLike(b) ? 0 : 1;
  if (da !== db) return da - db; // folders first, whatever the order
  let r = 0;
  if (key === "size") r = a.size - b.size;
  else if (key === "modified") r = (a.modified ?? 0) - (b.modified ?? 0);
  else if (key === "type") r = typeLabel(a).localeCompare(typeLabel(b));
  if (r === 0) r = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  return r * dir;
}

export type NavRequest = { path: string; seq: number } | null;

export function Pane({
  initialPath,
  request,
  focused,
  onFocus,
  onPath,
  onChanged,
  refreshKey,
  otherPanePath,
  trailing,
}: {
  initialPath: string;
  request: NavRequest;
  focused: boolean;
  onFocus: () => void;
  onPath: (p: string) => void;
  onChanged: () => void;
  /** Extra buttons at the end of this pane's toolbar (new tab, dual pane). */
  trailing?: React.ReactNode;
  /** Changes whenever any pane modified files, so every pane reloads. */
  refreshKey: number;
  /** Folder shown in the other pane, for "Copy to other pane". */
  otherPanePath: string | null;
}) {
  const { settings, set } = useSettings();
  const [path, setPath] = useState(initialPath);
  const [back, setBack] = useState<string[]>([]);
  const [forward, setForward] = useState<string[]>([]);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [showProps, setShowProps] = useState(false);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [look, setLook] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const showHidden = settings.filesShowHidden;
  const view = settings.filesView;

  const load = useCallback(
    async (p: string) => {
      setLoading(true);
      try {
        const l = await api.list(p, showHidden);
        setListing(l);
        setError(null);
        onPath(l.path);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [showHidden, onPath],
  );

  useEffect(() => {
    load(path);
  }, [path, load, refreshKey]);

  const pathRef = useRef(path);
  const go = useCallback((p: string) => {
    const cur = pathRef.current;
    if (p === cur) return;
    pathRef.current = p;
    setBack((b) => [...b, cur]);
    setForward([]);
    setSelected(new Set());
    setFilter("");
    setPath(p);
  }, []);

  // Places column and "open in other pane" navigate this pane through a request.
  useEffect(() => {
    if (request) go(request.path);
  }, [request, go]);

  const goBack = () => {
    const prev = back[back.length - 1];
    if (!prev) return;
    setBack((b) => b.slice(0, -1));
    setForward((f) => [path, ...f]);
    setSelected(new Set());
    setFilter("");
    pathRef.current = prev;
    setPath(prev);
  };
  const goForward = () => {
    const next = forward[0];
    if (!next) return;
    setForward((f) => f.slice(1));
    setBack((b) => [...b, path]);
    setSelected(new Set());
    setFilter("");
    pathRef.current = next;
    setPath(next);
  };
  const goUp = () => listing?.parent && go(listing.parent);

  const entries = useMemo(() => {
    const match = matcher(filter);
    return (listing?.entries ?? []).filter((e) => match(e.name)).sort((a, b) => compare(a, b, sort.key, sort.dir));
  }, [listing, filter, sort]);

  const selectedEntries = entries.filter((e) => selected.has(e.path));

  const run = async (what: () => Promise<unknown>, done?: string) => {
    setNotice(done ? "Working…" : null);
    try {
      await what();
      setNotice(done ?? null);
    } catch (e) {
      setNotice(null);
      setError(errorMessage(e));
    }
    onChanged();
  };

  const open = (e: FileEntry) => {
    if (isDirLike(e)) {
      if (!e.readable) return setError(`You don’t have permission to open “${e.name}”.`);
      go(e.path);
    } else openFile(e.path).catch((x) => setError(errorMessage(x)));
  };

  const copy = (cut: boolean) => {
    if (!selectedEntries.length) return;
    clipboard = { paths: selectedEntries.map((e) => e.path), cut };
    setNotice(`${cut ? "Cut" : "Copied"} ${selectedEntries.length === 1 ? `“${selectedEntries[0].name}”` : `${selectedEntries.length} items`}. Paste in any folder.`);
  };
  const transfer = (paths: string[], dest: string, mv: boolean) =>
    run(() => api.transfer(paths, dest, mv), `${mv ? "Moved" : "Copied"} ${paths.length === 1 ? "1 item" : `${paths.length} items`}.`);
  const paste = () => {
    const c = clipboard;
    if (!c || !listing) return;
    if (c.cut) clipboard = null;
    transfer(c.paths, listing.path, c.cut);
  };
  // Straight to the Trash with an Undo toast; nothing is lost, so no question first.
  const askTrash = () => {
    if (!selectedEntries.length) return;
    const paths = selectedEntries.map((e) => e.path);
    setSelected(new Set());
    trashWithUndo(paths, onChanged).catch((e) => setError(errorMessage(e)));
  };

  const click = (e: RMouseEvent, entry: FileEntry) => {
    const next = new Set(e.ctrlKey ? selected : []);
    if (e.shiftKey && anchor) {
      const a = entries.findIndex((x) => x.path === anchor);
      const b = entries.findIndex((x) => x.path === entry.path);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      entries.slice(lo, hi + 1).forEach((x) => next.add(x.path));
    } else if (e.ctrlKey && selected.has(entry.path)) next.delete(entry.path);
    else next.add(entry.path);
    if (!e.shiftKey) setAnchor(entry.path);
    setSelected(next);
  };

  // Drag and drop: drag items onto a folder (or the other pane) to move; hold Ctrl to copy.
  const dragStart = (ev: DragEvent, entry: FileEntry) => {
    const paths = selected.has(entry.path) ? [...selected] : [entry.path];
    if (!selected.has(entry.path)) setSelected(new Set([entry.path]));
    ev.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
    ev.dataTransfer.effectAllowed = "copyMove";
  };
  const dragOver = (ev: DragEvent, dest: string) => {
    if (!ev.dataTransfer.types.includes(DRAG_TYPE)) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = ev.ctrlKey ? "copy" : "move";
    setDropTarget(dest);
  };
  const drop = (ev: DragEvent, dest: string) => {
    const raw = ev.dataTransfer.getData(DRAG_TYPE);
    setDropTarget(null);
    if (!raw) return;
    ev.preventDefault();
    ev.stopPropagation();
    const paths = (JSON.parse(raw) as string[]).filter((p) => p !== dest && !dest.startsWith(p + "/"));
    if (paths.length) transfer(paths, dest, !ev.ctrlKey);
  };

  const entryMenu = (entry: FileEntry): MenuItem[] => {
    const many = selected.has(entry.path) && selected.size > 1;
    const paths = many ? [...selected] : [entry.path];
    return [
      { label: "Open", icon: FolderOpen, run: () => open(entry), hidden: many, shortcut: "Enter" },
      { label: "Open with default app", icon: ExternalLink, run: () => run(() => api.open(entry.path)), hidden: many || isDirLike(entry) },
      { label: "Rename…", icon: Pencil, run: () => setDialog({ kind: "rename", entry }), hidden: many, shortcut: "F2" },
      { label: `Rename ${selected.size} items…`, icon: Pencil, run: () => setDialog({ kind: "batch-rename", paths }), hidden: !many || !listing?.writable, shortcut: "F2" },
      { label: "Open in sandbox", icon: ShieldCheck, run: () => navigate("terminal", { sandbox: paths.join("\n") }) },
      { label: "Mount disk image", icon: Disc, run: () => run(() => api.imageMount(entry.path).then((dir) => go(dir)), `Mounted “${entry.name}” (read-only).`), hidden: many || !/\.(iso|img)$/i.test(entry.name) },
      { label: "Copy", icon: Copy, run: () => copy(false), shortcut: "Ctrl C" },
      { label: "Cut", icon: Scissors, run: () => copy(true), shortcut: "Ctrl X" },
      { label: "Paste into folder", icon: ClipboardPaste, run: () => clipboard && transfer(clipboard.paths, entry.path, clipboard.cut), hidden: !clipboard || !isDirLike(entry) || many },
      { label: "Copy to other pane", icon: FolderInput, run: () => otherPanePath && transfer(paths, otherPanePath, false), hidden: !otherPanePath },
      { label: "Move to other pane", icon: FolderInput, run: () => otherPanePath && transfer(paths, otherPanePath, true), hidden: !otherPanePath },
      { separator: true },
      { label: "Compress…", icon: Archive, run: () => setDialog({ kind: "archive", paths }), hidden: !listing?.writable },
      { label: "Extract here", icon: PackageOpen, run: () => run(() => api.extract(entry.path), `Extracted “${entry.name}”.`), hidden: many || !ARCHIVE.test(entry.name) || !listing?.writable },
      { label: "Quick look", icon: Eye, run: () => setLook(entries.indexOf(entry)), hidden: many || entry.kind !== "file", shortcut: "Space" },
      { label: "Properties and preview", icon: Info, run: () => setShowProps(true), hidden: many },
      { separator: true },
      { label: many ? `Move ${selected.size} items to Trash` : "Move to Trash", icon: Trash2, run: askTrash, danger: true, shortcut: "Del" },
    ];
  };
  const backgroundMenu = (): MenuItem[] => [
    { label: "New folder…", icon: FolderPlus, run: () => setDialog({ kind: "new-folder" }), hidden: !listing?.writable },
    { label: "New empty file…", icon: FilePlus, run: () => setDialog({ kind: "new-file" }), hidden: !listing?.writable },
    { label: "Paste", icon: ClipboardPaste, run: paste, hidden: !clipboard || !listing?.writable, shortcut: "Ctrl V" },
    { label: showHidden ? "Hide hidden files" : "Show hidden files", icon: showHidden ? EyeOff : Eye, run: () => set("filesShowHidden", !showHidden), shortcut: "Ctrl H" },
    { label: "Refresh", icon: RefreshCw, run: () => load(path), shortcut: "F5" },
  ];

  const onKey = (e: React.KeyboardEvent) => {
    if (dialog || (e.target as HTMLElement).tagName === "INPUT") return;
    const one = selectedEntries.length === 1 ? selectedEntries[0] : null;
    const k = e.key;
    const ctrl = e.ctrlKey && !e.shiftKey;
    if (k === " " && one && one.kind === "file") setLook(entries.indexOf(one));
    else if (k === "Enter" && one) open(one);
    else if (k === "Backspace" || (e.altKey && k === "ArrowUp")) goUp();
    else if (e.altKey && k === "ArrowLeft") goBack();
    else if (e.altKey && k === "ArrowRight") goForward();
    else if (k === "Delete") askTrash();
    else if (k === "F2" && one) setDialog({ kind: "rename", entry: one });
    else if (k === "F2" && selectedEntries.length > 1 && listing?.writable) setDialog({ kind: "batch-rename", paths: selectedEntries.map((x) => x.path) });
    else if (k === "F5") load(path);
    else if (ctrl && k.toLowerCase() === "a") setSelected(new Set(entries.map((x) => x.path)));
    else if (ctrl && k.toLowerCase() === "c") copy(false);
    else if (ctrl && k.toLowerCase() === "x") copy(true);
    else if (ctrl && k.toLowerCase() === "v") paste();
    else if (ctrl && k.toLowerCase() === "h") set("filesShowHidden", !showHidden);
    else if (k === "Escape") setSelected(new Set());
    else if (k === "ArrowDown" || k === "ArrowUp") {
      const i = entries.findIndex((x) => x.path === (anchor ?? ""));
      const next = entries[Math.max(0, Math.min(entries.length - 1, i + (k === "ArrowDown" ? 1 : -1)))];
      if (next) {
        setSelected(new Set([next.path]));
        setAnchor(next.path);
        listRef.current?.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: "nearest" });
      }
    } else return;
    e.preventDefault();
  };

  const { env } = useEnvironment();
  const crumbs = listing ? listing.path.split("/").filter(Boolean) : [];
  const home = env?.home ?? null;
  const homeDepth = home ? home.split("/").filter(Boolean).length : 0;
  const underHome = !!home && !!listing && (listing.path === home || listing.path.startsWith(`${home}/`));
  const SortHead = ({ k, label, className }: { k: SortKey; label: string; className?: string }) => (
    <button
      type="button"
      onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : 1 }))}
      className={cx("flex items-center gap-1 hover:text-fg", className)}
      aria-sort={sort.key === k ? (sort.dir === 1 ? "ascending" : "descending") : undefined}
    >
      {label}
      {sort.key === k && <span aria-hidden>{sort.dir === 1 ? "↑" : "↓"}</span>}
    </button>
  );

  const rowProps = (e: FileEntry) => ({
    "data-path": e.path,
    draggable: true,
    onDragStart: (ev: DragEvent) => dragStart(ev, e),
    onDragOver: isDirLike(e) ? (ev: DragEvent) => dragOver(ev, e.path) : undefined,
    onDragLeave: () => setDropTarget(null),
    onDrop: isDirLike(e) ? (ev: DragEvent) => drop(ev, e.path) : undefined,
    onClick: (ev: RMouseEvent) => click(ev, e),
    onDoubleClick: () => open(e),
    onContextMenu: (ev: RMouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (!selected.has(e.path)) setSelected(new Set([e.path]));
      setAnchor(e.path);
      setMenu({ x: ev.clientX, y: ev.clientY, items: entryMenu(e) });
    },
  });

  return (
    <div className={cx("flex min-w-0 flex-1 flex-col", focused ? "" : "opacity-90")} onKeyDown={onKey} onMouseDownCapture={onFocus}>
      {/* Toolbar */}
      <div className={cx("flex h-12 shrink-0 items-center gap-1 border-b px-3", focused ? "border-line" : "border-line-soft")}>
        <Tool label="Back (Alt ←)" onClick={goBack} disabled={!back.length}>
          <ArrowLeft />
        </Tool>
        <Tool label="Forward (Alt →)" onClick={goForward} disabled={!forward.length}>
          <ArrowRight />
        </Tool>
        <Tool label="Up (Backspace)" onClick={goUp} disabled={!listing?.parent}>
          <ArrowUp />
        </Tool>
        <nav className="ml-2 flex min-w-0 flex-1 items-center overflow-hidden" aria-label="Path">
          {/* Inside your home the path starts at Home, not at /home/you. */}
          {underHome ? (
            <button type="button" onClick={() => go(home!)} title={home!} className={cx("flex shrink-0 items-center gap-1.5 rounded px-1.5 py-1 hover:bg-hover", crumbs.length === homeDepth ? "font-medium text-fg" : "text-fg-2 hover:text-fg")}>
              <HomeIcon className="size-3.5" /> Home
            </button>
          ) : (
            <button type="button" onClick={() => go("/")} title="The whole computer (/)" className="shrink-0 rounded px-1.5 py-1 text-fg-2 hover:bg-hover hover:text-fg">
              Computer
            </button>
          )}
          {crumbs.map((c, i) => {
            if (underHome && i < homeDepth) return null;
            const target = "/" + crumbs.slice(0, i + 1).join("/");
            const last = i === crumbs.length - 1;
            return (
              <span key={target} className={cx("flex min-w-0 items-center", !last && "shrink")}>
                <ChevronRight className="size-3.5 shrink-0 text-fg-3" />
                <button
                  type="button"
                  onClick={() => go(target)}
                  onDragOver={(ev) => dragOver(ev, target)}
                  onDrop={(ev) => drop(ev, target)}
                  className={cx("truncate rounded px-1.5 py-1 hover:bg-hover", last ? "font-medium text-fg" : "text-fg-2 hover:text-fg", dropTarget === target && "bg-accent/14")}
                >
                  {c}
                </button>
              </span>
            );
          })}
        </nav>
        <SearchField value={filter} onChange={setFilter} placeholder="Filter this folder" size="sm" hotkey={focused} className="w-48" />
        <Tool label={showHidden ? "Hide hidden files (Ctrl H)" : "Show hidden files (Ctrl H)"} pressed={showHidden} onClick={() => set("filesShowHidden", !showHidden)}>
          {showHidden ? <Eye /> : <EyeOff />}
        </Tool>
        <Tool label={view === "list" ? "Grid view" : "List view"} onClick={() => set("filesView", view === "list" ? "grid" : "list")}>
          {view === "list" ? <LayoutGrid /> : <List />}
        </Tool>
        <Tool label="New folder" onClick={() => setDialog({ kind: "new-folder" })} disabled={!listing?.writable}>
          <FolderPlus />
        </Tool>
        <Tool label="Properties and preview" pressed={showProps} onClick={() => setShowProps((s) => !s)}>
          <Info />
        </Tool>
        {trailing && <span className="mx-1 h-5 w-px bg-line" aria-hidden />}
        {trailing}
      </div>

      {error && (
        <div className="flex items-center gap-2 border-b border-bad/30 bg-bad/8 px-3 py-2 text-fg" role="alert">
          <span className="flex-1">{error}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setError(null)} className="text-fg-3 hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          tabIndex={0}
          className={cx("min-w-0 flex-1 overflow-auto focus-visible:outline-none", dropTarget === listing?.path && "bg-accent/5")}
          onClick={(e) => e.target === e.currentTarget && setSelected(new Set())}
          onDragOver={(ev) => listing && dragOver(ev, listing.path)}
          onDrop={(ev) => listing && drop(ev, listing.path)}
          onContextMenu={(e) => {
            e.preventDefault();
            if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.bg) setSelected(new Set());
            setMenu({ x: e.clientX, y: e.clientY, items: backgroundMenu() });
          }}
        >
          {!listing && loading && (
            <div className="px-4">
              <Skeleton count={14} />
            </div>
          )}
          {view === "list" ? (
            <table className="num w-full border-separate border-spacing-0">
              <thead className="sticky top-0 z-10 bg-bg text-meta text-fg-3">
                <tr>
                  <th className="border-b border-line py-1.5 pl-4 text-left font-normal">
                    <SortHead k="name" label="Name" />
                  </th>
                  <th className="w-24 border-b border-line pr-4 font-normal">
                    <SortHead k="size" label="Size" className="ml-auto" />
                  </th>
                  <th className="w-40 border-b border-line text-left font-normal">
                    <SortHead k="modified" label="Modified" />
                  </th>
                  <th className="w-36 border-b border-line text-left font-normal">
                    <SortHead k="type" label="Type" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => {
                  const Icon = iconFor(e);
                  const sel = selected.has(e.path);
                  const cut = clipboard?.cut && clipboard.paths.includes(e.path);
                  return (
                    <tr
                      key={e.path}
                      {...rowProps(e)}
                      className={cx("cursor-default", dropTarget === e.path ? "bg-accent/24" : sel ? "bg-accent/14" : "hover:bg-hover", (e.hidden || cut) && "opacity-60")}
                    >
                      <td className="py-1.5 pl-4">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Icon className={cx("size-4 shrink-0", isDirLike(e) ? "text-accent" : "text-fg-3")} />
                          <span className="truncate">{e.name}</span>
                          {!e.readable && <span className="shrink-0 text-meta text-fg-3">no access</span>}
                        </span>
                      </td>
                      <td className="pr-4 text-right text-fg-2">{isDirLike(e) ? "" : bytes(e.size)}</td>
                      <td className="text-fg-3">{fmtDate(e.modified)}</td>
                      {/* Folders already say so with their icon; the type only helps for files. */}
                      <td className="truncate pr-4 text-fg-3">{isDirLike(e) ? "" : typeLabel(e)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <ul className="grid gap-1 p-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))" }} data-bg="1">
              {entries.map((e) => {
                const Icon = iconFor(e);
                const sel = selected.has(e.path);
                return (
                  <li
                    key={e.path}
                    title={e.name}
                    {...rowProps(e)}
                    className={cx("flex cursor-default flex-col items-center gap-1.5 rounded-md p-2 text-center", dropTarget === e.path ? "bg-accent/24" : sel ? "bg-accent/14" : "hover:bg-hover", e.hidden && "opacity-60")}
                  >
                    {isDirLike(e) ? <FolderThumb entry={e} /> : <Thumbnail entry={e} fallback={<Icon className="size-8 text-fg-3" strokeWidth={1.5} />} />}
                    <span className="line-clamp-2 w-full text-meta break-all">{e.name}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {listing && listing.entries.length > 0 && !entries.length && (
            <div className="px-4">
              <NoMatches query={filter} noun="items here" onClear={() => setFilter("")} />
            </div>
          )}
          {listing && !listing.entries.length && !loading && (
            <p className="px-4 py-6 text-fg-3" data-bg="1">
              {listing.hiddenCount ? `Only hidden files here (${listing.hiddenCount}). Press Ctrl H to show them.` : "This folder is empty."}
            </p>
          )}
        </div>
        {showProps && <PropertiesPanel entry={selectedEntries.length === 1 ? selectedEntries[0] : null} folder={listing?.path ?? null} onClose={() => setShowProps(false)} />}
      </div>

      {/* Status bar */}
      <div className="num flex h-8 shrink-0 items-center gap-3 border-t border-line px-4 text-meta text-fg-3">
        <span>
          {filter.trim() && listing ? `${entries.length} of ${listing.entries.length}` : entries.length} {entries.length === 1 && !filter.trim() ? "item" : "items"}
          {selected.size > 0 && ` · ${selected.size} selected`}
          {selectedEntries.length > 0 && selectedEntries.every((e) => e.kind === "file") && ` (${bytes(selectedEntries.reduce((s, e) => s + e.size, 0))})`}
        </span>
        {listing && !showHidden && listing.hiddenCount > 0 && <span>{listing.hiddenCount} hidden</span>}
        {listing && !listing.writable && <span>Read-only folder</span>}
        {loading && <span>Loading…</span>}
        {notice && <span className="ml-auto truncate text-fg-2">{notice}</span>}
      </div>

      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {look != null && <QuickLook entries={entries} start={look} onClose={() => setLook(null)} />}

      {dialog?.kind === "new-folder" && listing && (
        <PromptDialog
          title="New folder"
          label="Name"
          initial="New folder"
          confirm="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await api.createFolder(listing.path, name);
            onChanged();
          }}
        />
      )}
      {dialog?.kind === "new-file" && listing && (
        <PromptDialog
          title="New empty file"
          label="Name"
          initial="Untitled.txt"
          confirm="Create"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await api.createFile(listing.path, name);
            onChanged();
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
            const to = await api.rename(dialog.entry.path, name);
            setSelected(new Set([to]));
            onChanged();
          }}
        />
      )}
      {dialog?.kind === "batch-rename" && (
        <BatchRename
          paths={dialog.paths}
          onClose={() => setDialog(null)}
          onDone={(n) => {
            setSelected(new Set());
            setNotice(`Renamed ${n} item${n === 1 ? "" : "s"}.`);
            onChanged();
          }}
        />
      )}
      {dialog?.kind === "archive" && listing && (
        <PromptDialog
          title="Compress"
          label="Archive name (.zip, .tar.gz or .tar)"
          initial={`${dialog.paths.length === 1 ? dialog.paths[0].split("/").pop() : "Archive"}.zip`}
          confirm="Create archive"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await api.archive(dialog.paths, listing.path, name);
            setNotice(`Created “${name}”.`);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

export function Tool({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
      className={cx("grid size-8 shrink-0 place-items-center rounded-md text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent [&>svg]:size-4", pressed && "bg-hover text-fg")}
    >
      {children}
    </button>
  );
}
