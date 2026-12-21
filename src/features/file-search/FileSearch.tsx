// Advanced search: the Command Center (Ctrl+Space) finds files by name in your home folder; this
// page adds a scope, hidden files and filters by type, size and date.
import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, FolderOpen, Search } from "lucide-react";
import { Select } from "../../components/Select";
import { api, errorMessage } from "../../services/api";
import { Button, cx, Empty, Notice, PageHeader } from "../../components/ui";
import { bytes, fmtDate } from "../../utils/format";
import type { FileEntry, Place, SearchResult } from "../../types/system";
import { iconFor, isDirLike, typeLabel } from "../file-manager/icons";

type Kind = "any" | "folder" | "file" | "Image" | "Video" | "Audio" | "Document" | "Archive" | "Code";
const KINDS: { value: Kind; label: string }[] = [
  { value: "any", label: "Any type" },
  { value: "folder", label: "Folders" },
  { value: "file", label: "Files" },
  { value: "Document", label: "Documents" },
  { value: "Image", label: "Images" },
  { value: "Video", label: "Videos" },
  { value: "Audio", label: "Audio" },
  { value: "Archive", label: "Archives" },
  { value: "Code", label: "Code" },
];
const SIZES = [
  { value: 0, label: "Any size" },
  { value: 2 ** 20, label: "Over 1 MB" },
  { value: 100 * 2 ** 20, label: "Over 100 MB" },
  { value: 2 ** 30, label: "Over 1 GB" },
];
const DAY = 86_400_000;
const AGES = [
  { value: 0, label: "Any time" },
  { value: DAY, label: "Today" },
  { value: 7 * DAY, label: "Past week" },
  { value: 30 * DAY, label: "Past month" },
  { value: 365 * DAY, label: "Past year" },
];

function matches(e: FileEntry, kind: Kind, minSize: number, maxAge: number, now: number): boolean {
  const dir = isDirLike(e);
  if (kind === "folder" ? !dir : kind !== "any" && (dir || (kind !== "file" && !typeLabel(e).startsWith(kind)))) return false;
  if (minSize && (dir || e.size < minSize)) return false;
  if (maxAge && (e.modified == null || now - e.modified > maxAge)) return false;
  return true;
}
import { openPath, showInFiles } from "../file-manager/tabs";

export default function FileSearch() {
  const [places, setPlaces] = useState<Place[]>([]);
  const [root, setRoot] = useState("");
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState(false);
  const [kind, setKind] = useState<Kind>("any");
  const [minSize, setMinSize] = useState(0);
  const [maxAge, setMaxAge] = useState(0);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.places().then((p) => {
      setPlaces(p);
      setRoot((r) => r || p[0]?.path || "/");
    });
    return () => {
      api.cancelScans().catch(() => {});
    };
  }, []);

  const run = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    started.current = performance.now();
    try {
      setResult(await api.search(root, query, hidden));
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  };

  const shown = useMemo(() => {
    const now = Date.now();
    return result?.entries.filter((e) => matches(e, kind, minSize, maxAge, now)) ?? [];
  }, [result, kind, minSize, maxAge]);
  const filtered = kind !== "any" || minSize > 0 || maxAge > 0;

  const elapsed = result ? ((performance.now() - started.current) / 1000).toFixed(1) : null;

  return (
    <div className="space-y-4">
      <PageHeader title="File Search" subtitle="Find files and folders by name, then narrow by type, size and date. Pseudo filesystems (/proc, /sys, /dev, /run) are skipped. For a quick search, press Ctrl+Space anywhere." />
      {/* One bar: query, scope, hidden files and the action share a single control. */}
      <form
        className="flex h-11 items-center rounded-lg border border-line-strong bg-surface pr-1.5 focus-within:border-accent"
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) run();
          else inputRef.current?.focus();
        }}
      >
        <label className="flex h-full min-w-0 flex-1 items-center gap-2.5 pl-3.5">
          <Search className="size-4 shrink-0 text-fg-3" />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search file and folder names"
            aria-label="File name contains"
            className="h-full w-full bg-transparent text-title placeholder:text-fg-3 focus-visible:outline-none"
          />
        </label>
        <div className="mx-1 h-6 w-px bg-line" />
        <Select
          label="Search in"
          prefix="in"
          value={root}
          onChange={setRoot}
          options={places.map((p) => ({ value: p.path, label: p.label, hint: p.path, text: p.label }))}
          className="border-transparent bg-transparent hover:bg-hover"
        />
        <button
          type="button"
          aria-pressed={hidden}
          onClick={() => setHidden((h) => !h)}
          className={cx("flex h-8 items-center gap-1.5 rounded-md px-2.5", hidden ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
        >
          {hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 text-fg-3" />}
          Hidden files
        </button>
        {busy ? (
          <Button className="ml-1" onClick={() => api.cancelScans()}>
            Stop
          </Button>
        ) : (
          <button type="submit" className="ml-1 h-8 rounded-md bg-accent px-4 font-medium text-on-accent hover:brightness-110">
            Search
          </button>
        )}
      </form>
      <div className="flex flex-wrap gap-2">
        <Select label="Type" size="sm" value={kind} onChange={setKind} options={KINDS} />
        <Select label="Size" size="sm" value={minSize} onChange={setMinSize} options={SIZES} />
        <Select label="Modified" size="sm" value={maxAge} onChange={setMaxAge} options={AGES} />
      </div>
      {error && <Notice tone="warn">{error}</Notice>}
      {busy && <p className="text-fg-3">Searching…</p>}
      {result && !busy && (
        <>
          <p className="num text-fg-3">
            {filtered ? `${shown.length.toLocaleString()} of ${result.entries.length.toLocaleString()}` : result.entries.length.toLocaleString()} matches in {result.scanned.toLocaleString()} items, {elapsed} s
            {result.truncated && " · showing the first 2,000"}
            {result.cancelled && " · stopped"}
          </p>
          {shown.length === 0 ? (
            <Empty>{result.entries.length ? "No match passes the filters." : <>Nothing matches “{query}”.</>}</Empty>
          ) : (
            <table className="num w-full whitespace-nowrap rounded-lg border border-line bg-surface">
              <thead className="text-meta text-fg-3">
                <tr>
                  <th className="px-3 py-2 text-left font-normal">Name</th>
                  <th className="text-left font-normal">Folder</th>
                  <th className="pr-3 text-right font-normal">Size</th>
                  <th className="pr-3 text-left font-normal">Modified</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {shown.map((e) => {
                  const Icon = iconFor(e);
                  const folder = e.path.slice(0, e.path.length - e.name.length - 1) || "/";
                  return (
                    <tr key={e.path} className="border-t border-line-soft hover:bg-hover" onDoubleClick={() => openPath(e.path, isDirLike(e)).catch((x) => setError(errorMessage(x)))}>
                      <td className="px-3 py-1.5">
                        <span className="flex items-center gap-2.5" title={typeLabel(e)}>
                          <Icon className={cx("size-4 shrink-0", isDirLike(e) ? "text-accent" : "text-fg-3")} />
                          <span className="selectable max-w-96 truncate" title={e.name}>{e.name}</span>
                        </span>
                      </td>
                      <td className="selectable w-full max-w-0 truncate font-mono text-meta text-fg-3" title={folder}>
                        {folder}
                      </td>
                      <td className="pr-3 text-right text-fg-2">{isDirLike(e) ? "" : bytes(e.size)}</td>
                      <td className="pr-3 text-fg-2">{fmtDate(e.modified)}</td>
                      <td>
                        <button type="button" title="Open folder" aria-label="Open containing folder" onClick={() => showInFiles(folder)} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg">
                          <FolderOpen className="size-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
