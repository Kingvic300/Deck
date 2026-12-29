// The row above the files: back, forward, up, refresh and the pill with the path. The pill
// turns into a text field (Ctrl+L) that completes folders, or into the search box (Ctrl+F).
import { useEffect, useRef, useState, type DragEvent } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Home, RotateCw, Search, SquareTerminal, X } from "lucide-react";
import { api } from "../../services/api";
import { cx } from "../../components/ui";
import { isDirLike } from "./icons";
import { crumbs, HOME, isReal, locationName, resolveTyped } from "./locations";

export type SearchState = { text: string; deep: boolean } | null;

export function AddressBar({
  location,
  home,
  canBack,
  canForward,
  canUp,
  onBack,
  onForward,
  onUp,
  onRefresh,
  onGo,
  onTerminal,
  editing,
  setEditing,
  search,
  setSearch,
  searching,
  dropTarget,
  dragOver,
  drop,
}: {
  location: string;
  home: string | null;
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onRefresh: () => void;
  onGo: (p: string) => void;
  onTerminal: () => void;
  editing: boolean;
  setEditing: (v: boolean) => void;
  search: SearchState;
  setSearch: (s: SearchState) => void;
  searching: boolean;
  dropTarget: string | null;
  dragOver: (e: DragEvent, dest: string) => void;
  drop: (e: DragEvent, dest: string) => void;
}) {
  const list = crumbs(location, home);
  const nav = "grid size-9 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent [&>svg]:size-4";
  const inside = "grid size-7 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-hover hover:text-fg disabled:opacity-30 [&>svg]:size-4";
  const input = useRef<HTMLInputElement>(null);
  const open = search != null;
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  return (
    <div className="flex h-12 min-w-0 flex-1 items-center gap-0.5">
      <button type="button" className={nav} title="Back (Alt ←)" aria-label="Back" disabled={!canBack} onClick={onBack}>
        <ArrowLeft />
      </button>
      <button type="button" className={nav} title="Forward (Alt →)" aria-label="Forward" disabled={!canForward} onClick={onForward}>
        <ArrowRight />
      </button>
      <button type="button" className={nav} title="Up (Alt ↑)" aria-label="Up" disabled={!canUp} onClick={onUp}>
        <ArrowUp />
      </button>
      <button type="button" className={nav} title="Refresh (F5)" aria-label="Refresh" onClick={onRefresh}>
        <RotateCw />
      </button>
      <div className="ml-1.5 flex h-9 min-w-0 flex-1 items-center rounded-full border border-line bg-surface/60 pr-1 pl-1.5 focus-within:border-line-strong">
        {editing ? (
          <PathInput location={location} home={home} onGo={onGo} onClose={() => setEditing(false)} />
        ) : open ? (
          <>
            <Search className="ml-1.5 size-4 shrink-0 text-fg-3" />
            <input
              ref={input}
              data-files-search
              value={search.text}
              onChange={(e) => setSearch({ ...search, text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") setSearch(null);
                else if (e.key === "Enter") setSearch({ ...search, deep: true });
                else return;
                e.stopPropagation();
              }}
              placeholder={search.deep ? "Search in subfolders too" : "Filter this folder. Enter searches the subfolders too."}
              aria-label="Search files"
              className="h-full min-w-0 flex-1 bg-transparent px-2.5 focus:outline-none"
              spellCheck={false}
            />
            {isReal(location) && (
              <button type="button" aria-pressed={search.deep} onClick={() => setSearch({ ...search, deep: !search.deep })} className={cx("h-7 shrink-0 rounded-full px-3 text-meta", search.deep ? "bg-accent text-on-accent" : "text-fg-2 hover:bg-hover")}>
                {searching ? "Searching…" : "Subfolders"}
              </button>
            )}
            <button type="button" className={inside} title="Close search (Esc)" aria-label="Close search" onClick={() => setSearch(null)}>
              <X />
            </button>
          </>
        ) : (
          <>
            <button type="button" className={inside} title="Home" aria-label="Home" onClick={() => onGo(HOME)}>
              <Home />
            </button>
            <nav className="flex h-full min-w-0 flex-1 items-center" aria-label="Path" onClick={(e) => e.target === e.currentTarget && setEditing(true)} title="Click the empty part, or press Ctrl L, to type a path">
              {!list.length && <span className="pointer-events-none px-1.5 font-semibold">{locationName(location)}</span>}
              {list.map((c, i) => {
                const last = i === list.length - 1;
                return (
                  <span key={c.to} className={cx("flex min-w-0 items-center", last ? "shrink" : "shrink-[3]")}>
                    <ChevronRight className="mx-0.5 size-3.5 shrink-0 text-fg-3" />
                    <button
                      type="button"
                      onClick={() => onGo(c.to)}
                      onDragOver={isReal(c.to) ? (e) => dragOver(e, c.to) : undefined}
                      onDrop={isReal(c.to) ? (e) => drop(e, c.to) : undefined}
                      className={cx("truncate rounded-full px-2 py-0.5 hover:bg-hover", last ? "font-semibold text-fg" : "text-fg-2 hover:text-fg", dropTarget === c.to && "bg-accent/24")}
                    >
                      {c.name}
                    </button>
                  </span>
                );
              })}
            </nav>
            <span className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />
            <button type="button" className={inside} title="Open a terminal here (Ctrl `)" aria-label="Open a terminal here" disabled={!isReal(location)} onClick={onTerminal}>
              <SquareTerminal />
            </button>
            <button type="button" className={inside} title="Search (Ctrl F)" aria-label="Search" onClick={() => setSearch({ text: "", deep: false })}>
              <Search />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PathInput({ location, home, onGo, onClose }: { location: string; home: string | null; onGo: (p: string) => void; onClose: () => void }) {
  const [text, setText] = useState(isReal(location) && location !== "/" ? `${location}/` : isReal(location) ? "/" : "");
  const [options, setOptions] = useState<string[]>([]);
  const [pick, setPick] = useState(-1);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.select(), []);
  useEffect(() => {
    // Folders that begin with what comes after the last slash.
    let live = true;
    const cut = text.lastIndexOf("/");
    const dir = resolveTyped(cut >= 0 ? text.slice(0, cut + 1) || "/" : ".", location, home);
    const start = text.slice(cut + 1).toLowerCase();
    if (!isReal(dir)) return;
    api.list(dir, start.startsWith(".")).then(
      (l) => {
        if (!live) return;
        setPick(-1);
        setOptions(l.entries.filter((e) => isDirLike(e) && e.name.toLowerCase().startsWith(start)).map((e) => e.path).sort().slice(0, 12));
      },
      () => live && setOptions([]),
    );
    return () => {
      live = false;
    };
  }, [text, location, home]);
  const go = (p: string) => {
    onClose();
    onGo(p);
  };
  return (
    <div className="relative min-w-0 flex-1">
      <input
        ref={ref}
        value={text}
        aria-label="Path"
        role="combobox"
        aria-expanded={options.length > 0}
        onChange={(e) => setText(e.target.value)}
        onBlur={onClose}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") onClose();
          else if (e.key === "Enter") go(options[pick] ?? resolveTyped(text, location, home));
          else if (e.key === "ArrowDown") setPick((i) => Math.min(options.length - 1, i + 1));
          else if (e.key === "ArrowUp") setPick((i) => Math.max(-1, i - 1));
          else if (e.key === "Tab" && options.length) setText(`${options[Math.max(0, pick)]}/`);
          else return;
          e.preventDefault();
        }}
        className="h-8 w-full bg-transparent px-2.5 font-mono text-body focus:outline-none"
        spellCheck={false}
      />
      {options.length > 0 && (
        <ul className="absolute top-9 right-0 left-0 z-40 rounded-lg border border-line-strong bg-surface p-1 shadow-xl shadow-black/40" role="listbox">
          {options.map((o, i) => (
            <li key={o} role="option" aria-selected={i === pick} onMouseDown={(e) => (e.preventDefault(), go(o))} className={cx("truncate rounded-md px-2.5 py-1 font-mono text-meta", i === pick ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover")}>
              {o}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
