// The ways to show a folder's items: details, grid, cards, list, photos and columns.
import { useEffect, useState, type HTMLAttributes, type ReactNode } from "react";
import { ChevronRight, Loader } from "lucide-react";
import { api, type FilesView, type SortBy } from "../../services/api";
import type { Difference, GitState } from "../../services/files";
import { cx } from "../../components/ui";
import { bytes, fmtDate, timeAgo } from "../../utils/format";
import type { FileEntry } from "../../types/system";
import { iconFor, isDirLike, typeLabel } from "./icons";
import { FolderThumb, mediaKind, Thumbnail } from "./Media";
import { isReal, parentLocation, TAG_COLOR } from "./locations";
import { sortEntries, type Group } from "./sorting";

export type ViewProps = {
  view: FilesView;
  location: string;
  entries: FileEntry[];
  groups: Group[] | null;
  selected: ReadonlySet<string>;
  cut: ReadonlySet<string>;
  dropTarget: string | null;
  tags: Record<string, string[]>;
  git: Record<string, GitState> | null;
  diff: Record<string, Difference> | null;
  side: "left" | "right";
  sizes: Record<string, { bytes: number; at: number; modified: number | null }>;
  counting: ReadonlySet<string>;
  /** Where each item is, for search results and tags. */
  showFolder: boolean;
  fullDates: boolean;
  sort: SortBy[];
  showHidden: boolean;
  onSort: (key: SortBy["key"], add: boolean) => void;
  onCount: (e: FileEntry) => void;
  onGo: (p: string) => void;
  itemProps: (e: FileEntry) => HTMLAttributes<HTMLElement> & { draggable: boolean };
};

const GIT: Record<GitState, [string, string]> = {
  modified: ["M", "text-warn"],
  added: ["A", "text-ok"],
  deleted: ["D", "text-bad"],
  renamed: ["R", "text-accent"],
  conflict: ["!", "text-bad"],
  untracked: ["U", "text-ok"],
  ignored: ["·", "text-fg-3"],
};

/** What the comparison with the other pane says about an item, from this pane's side. */
function diffLabel(d: Difference | undefined, side: "left" | "right"): [string, string] | null {
  if (!d) return null;
  if (d === side) return ["only here", "text-ok"];
  if (d === "different") return ["different", "text-warn"];
  if (d === "newerLeft" || d === "newerRight") return (d === "newerLeft") === (side === "left") ? ["newer", "text-accent"] : ["older", "text-fg-3"];
  return null;
}

/** "5 d ago" for the last month, then the date. */
export function when(ms: number | null, full: boolean): string {
  if (ms == null) return "—";
  const s = (Date.now() - ms) / 1000;
  if (full || s < 0 || s >= 30 * 86400) return fmtDate(ms);
  return s < 86400 ? timeAgo(ms) : `${Math.floor(s / 86400)} d ago`;
}

export function Dots({ tags }: { tags: string[] | undefined }) {
  if (!tags?.length) return null;
  return (
    <span className="flex shrink-0 -space-x-1" title={`Tags: ${tags.join(", ")}`}>
      {tags.map((t) => (
        <span key={t} className="size-2.5 rounded-full ring-2 ring-bg" style={{ background: TAG_COLOR[t] }} />
      ))}
    </span>
  );
}

export function ItemIcon({ e, className }: { e: FileEntry; className?: string }) {
  const Icon = iconFor(e);
  // Folders are yellow and filled, as in the sidebar of any desktop; files stay quiet.
  return <Icon className={cx("shrink-0", isDirLike(e) ? "fill-[#ecc35a] text-[#d9a434]" : "text-fg-3", className)} strokeWidth={isDirLike(e) ? 1.25 : 1.75} />;
}

export function Items(p: ViewProps) {
  if (p.view === "columns" && isReal(p.location)) return <Columns {...p} />;
  const Body = p.view === "grid" ? Grid : p.view === "photos" ? Photos : p.view === "cards" ? Cards : p.view === "compact" ? Compact : Details;
  return (
    <>
      {(p.view === "list" || p.view === "columns") && <Head {...p} />}
      {p.groups
        ? p.groups.map((g) => (
            <section key={g.label}>
              <h3 className="px-5 pt-4 pb-1 text-meta font-medium text-fg-2" data-bg="1">
                {g.label} <span className="num font-normal text-fg-3">{g.items.length}</span>
              </h3>
              <Body {...p} entries={g.items} />
            </section>
          ))
        : <Body {...p} />}
    </>
  );
}

const state = (p: ViewProps, e: FileEntry) =>
  cx(
    p.dropTarget === e.path ? "bg-accent/24" : p.selected.has(e.path) ? "bg-accent/14 inset-ring inset-ring-accent/40" : "hover:bg-hover",
    (e.hidden || p.cut.has(e.path)) && "opacity-55",
  );

/* Details: one grid for the headings and every row, so the columns line up. */
const cols = (p: ViewProps) => cx("grid items-center gap-x-4", p.git ? "grid-cols-[minmax(0,1fr)_1rem_9rem_9rem_7rem]" : "grid-cols-[minmax(0,1fr)_9rem_9rem_7rem]", "@max-xl:grid-cols-[minmax(0,1fr)_8rem_6rem]");

function Head(p: ViewProps) {
  const head = (k: SortBy["key"], label: string, className?: string) => {
    const i = p.sort.findIndex((s) => s.key === k);
    const s = p.sort[i];
    return (
      <button type="button" onClick={(e) => p.onSort(k, e.shiftKey)} title={`Sort by ${label.toLowerCase()}. Hold Shift to sort by several columns.`} aria-label={`${label}${s ? `, sorted ${s.dir === 1 ? "up" : "down"}` : ""}`} className={cx("flex min-w-0 items-center gap-1 hover:text-fg", className)}>
        {label}
        {s && <span aria-hidden>{s.dir === 1 ? "↑" : "↓"}{p.sort.length > 1 ? i + 1 : ""}</span>}
      </button>
    );
  };
  return (
    <div className={cx(cols(p), "px-5 sticky top-0 z-10 h-9 border-b border-line bg-bg text-meta text-fg-2")}>
      {head("name", "Name")}
      {p.git && <span className="@max-xl:hidden" title="Git status" />}
      {head("modified", "Date modified")}
      {head("type", "Type", "@max-xl:hidden")}
      {head("size", "Size", "justify-self-end")}
    </div>
  );
}

function Details(p: ViewProps) {
  return (
    <div className="px-1 py-1" data-bg="1" role="listbox" aria-multiselectable="true" aria-label="Files">
      {p.entries.map((e) => {
        const dir = isDirLike(e);
        const g = p.git?.[e.name];
        const d = diffLabel(p.diff?.[e.name], p.side);
        return (
          <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} {...p.itemProps(e)} className={cx(cols(p), "num mx-0 h-[30px] cursor-default rounded-md px-4 [contain-intrinsic-size:auto_30px] [content-visibility:auto]", state(p, e))}>
            <span className="flex min-w-0 items-center gap-2.5">
              <ItemIcon e={e} className="size-4" />
              <span className="truncate" title={e.name}>
                {e.name}
              </span>
              <Dots tags={p.tags[e.path]} />
              {p.showFolder && <span className="min-w-0 shrink-[4] truncate text-meta text-fg-3">{parentLocation(e.path)}</span>}
              {d && <span className={cx("shrink-0 text-meta", d[1])}>{d[0]}</span>}
              {!e.readable && <span className="shrink-0 text-meta text-fg-3">no access</span>}
            </span>
            {p.git && (
              <span className={cx("font-mono text-meta @max-xl:hidden", g && GIT[g][1])} title={g && `Git: ${g}`}>
                {g && GIT[g][0]}
              </span>
            )}
            <span className="truncate text-fg-2" title={fmtDate(e.modified)}>
              {when(e.modified, p.fullDates)}
            </span>
            <span className="truncate text-fg-2 @max-xl:hidden">{typeLabel(e)}</span>
            <span className="justify-self-end text-fg-2">{dir ? <FolderSize e={e} p={p} /> : bytes(e.size)}</span>
          </div>
        );
      })}
    </div>
  );
}

function FolderSize({ e, p }: { e: FileEntry; p: ViewProps }) {
  if (!isReal(e.path) || !e.readable) return null;
  if (p.counting.has(e.path)) return <Loader className="size-3.5 animate-spin text-fg-3" aria-label="Counting" />;
  const known = p.sizes[e.path];
  return (
    <button
      type="button"
      className={cx("hover:text-fg hover:underline", !known && "text-meta text-fg-3")}
      title={known ? `Counted ${timeAgo(known.at)}. Click to count again.` : "Count everything inside this folder"}
      onDoubleClick={(ev) => ev.stopPropagation()}
      onClick={(ev) => {
        ev.stopPropagation();
        p.onCount(e);
      }}
    >
      {known ? bytes(known.bytes) : "Calculate size"}
    </button>
  );
}

function Tiles({ min, gap = "gap-2", children }: { min: number; gap?: string; children: ReactNode }) {
  return (
    <div className={cx("grid p-3", gap)} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))` }} data-bg="1" role="listbox" aria-multiselectable="true" aria-label="Files">
      {children}
    </div>
  );
}

function Grid(p: ViewProps) {
  return (
    <Tiles min={148}>
      {p.entries.map((e) => (
        <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} title={e.name} {...p.itemProps(e)} className={cx("relative flex cursor-default flex-col items-center gap-2 rounded-lg p-2.5 text-center", state(p, e))}>
          <div className="grid h-24 w-full place-items-center">{isDirLike(e) ? isReal(e.path) ? <FolderThumb entry={e} /> : <ItemIcon e={e} className="size-14" /> : <Thumbnail big entry={e} fallback={<ItemIcon e={e} className="size-12" />} />}</div>
          <span className="line-clamp-2 w-full text-meta break-words">{e.name}</span>
          <span className="absolute top-2 right-2">
            <Dots tags={p.tags[e.path]} />
          </span>
        </div>
      ))}
    </Tiles>
  );
}

/** Pictures and videos as a wall; anything else follows as a plain list. */
function Photos(p: ViewProps) {
  const isPhoto = (e: FileEntry) => e.kind === "file" && ["image", "video"].includes(mediaKind(e.name) ?? "");
  const rest = p.entries.filter((e) => !isPhoto(e));
  return (
    <>
      <Tiles min={210} gap="gap-1">
        {p.entries.filter(isPhoto).map((e) => (
          <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} title={e.name} {...p.itemProps(e)} className={cx("relative h-44 cursor-default overflow-hidden rounded-md", p.selected.has(e.path) && "outline-2 outline-offset-1 outline-accent", p.cut.has(e.path) && "opacity-55")}>
            <Thumbnail big entry={e} fallback={<span className="grid size-full place-items-center bg-surface"><ItemIcon e={e} className="size-10" /></span>} />
            <span className="absolute top-2 right-2">
              <Dots tags={p.tags[e.path]} />
            </span>
          </div>
        ))}
      </Tiles>
      {rest.length > 0 && <Compact {...p} entries={rest} />}
    </>
  );
}

function Cards(p: ViewProps) {
  return (
    <Tiles min={250}>
      {p.entries.map((e) => (
        <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} title={e.name} {...p.itemProps(e)} className={cx("flex h-16 cursor-default items-center gap-3 rounded-lg border border-line px-3", state(p, e))}>
          <div className="grid size-11 shrink-0 place-items-center overflow-hidden">{isDirLike(e) ? <ItemIcon e={e} className="size-8" /> : <Thumbnail big entry={e} fallback={<ItemIcon e={e} className="size-7" />} />}</div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate">{e.name}</span>
              <Dots tags={p.tags[e.path]} />
            </div>
            <div className="num truncate text-meta text-fg-3">
              {isDirLike(e) ? "Folder" : `${bytes(e.size)}`} · {when(e.modified, p.fullDates)}
            </div>
          </div>
        </div>
      ))}
    </Tiles>
  );
}

function Compact(p: ViewProps) {
  return (
    <Tiles min={230} gap="gap-x-2">
      {p.entries.map((e) => (
        <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} title={e.name} {...p.itemProps(e)} className={cx("flex h-7 min-w-0 cursor-default items-center gap-2 rounded-md px-2", state(p, e))}>
          <ItemIcon e={e} className="size-4" />
          <span className="truncate">{e.name}</span>
          <Dots tags={p.tags[e.path]} />
        </div>
      ))}
    </Tiles>
  );
}

/** Folders side by side, from up to three levels above to the open one. */
function Columns(p: ViewProps) {
  const chain: string[] = [];
  for (let at = parentLocation(p.location); at && isReal(at) && chain.length < 3; at = parentLocation(at)) chain.unshift(at);
  return (
    <div className="flex h-full overflow-x-auto">
      {chain.map((dir, i) => (
        <Column key={dir} dir={dir} open={chain[i + 1] ?? p.location} p={p} />
      ))}
      <div className="min-w-64 flex-1 overflow-y-auto p-1" data-bg="1" role="listbox" aria-multiselectable="true" aria-label="Files">
        {p.entries.map((e) => (
          <div key={e.path} role="option" aria-selected={p.selected.has(e.path)} {...p.itemProps(e)} className={cx("flex h-7 cursor-default items-center gap-2 rounded-md px-2", state(p, e))}>
            <ItemIcon e={e} className="size-4" />
            <span className="min-w-0 flex-1 truncate">{e.name}</span>
            <Dots tags={p.tags[e.path]} />
            {isDirLike(e) && <ChevronRight className="size-3.5 shrink-0 text-fg-3" />}
          </div>
        ))}
      </div>
    </div>
  );
}

function Column({ dir, open, p }: { dir: string; open: string; p: ViewProps }) {
  const [list, setList] = useState<FileEntry[]>([]);
  useEffect(() => {
    let live = true;
    api.list(dir, p.showHidden).then((l) => live && setList(l.entries), () => live && setList([]));
    return () => {
      live = false;
    };
  }, [dir, p.showHidden]);
  return (
    <div className="w-56 shrink-0 overflow-y-auto border-r border-line p-1">
      {sortEntries(list, p.sort).map((e) => (
        <button
          key={e.path}
          type="button"
          ref={e.path === open ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
          onClick={() => isDirLike(e) ? p.onGo(e.path) : p.onGo(dir)}
          className={cx("flex h-7 w-full items-center gap-2 rounded-md px-2 text-left", e.path === open ? "bg-hover font-medium" : "text-fg-2 hover:bg-hover")}
        >
          <ItemIcon e={e} className="size-4" />
          <span className="min-w-0 flex-1 truncate">{e.name}</span>
          {isDirLike(e) && <ChevronRight className="size-3.5 shrink-0 text-fg-3" />}
        </button>
      ))}
    </div>
  );
}
