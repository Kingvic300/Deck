// Where a pane can be: a folder, or one of the file manager's own places. A place is a string
// like a path, so tabs, history and saved sessions hold them the same way.
//   /home/me            a folder
//   home:               the Home page
//   tag:red             everything with a tag
//   archive:/a/b.zip!/  inside an archive ("!/" ends the archive's own path)
export const HOME = "home:";
export const isReal = (p: string) => p.startsWith("/");

export const TAGS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export type Tag = (typeof TAGS)[number];
export const TAG_COLOR: Record<string, string> = { red: "#ff5f57", orange: "#ff9f0a", yellow: "#ffd60a", green: "#32d74b", blue: "#3d9bff", purple: "#bf5af2", gray: "#98989d" };
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Archives Deck can look into. Packages and disk images open in their own apps instead. */
export const ARCHIVE = /\.(zip|7z|rar|cbz|cbr|cb7|tar|tgz|tbz2?|txz|tzst|tar\.(gz|bz2|xz|zst)|jar|war|xpi|7z\.001|zip\.001)$/i;

export function parseArchive(p: string): { file: string; inner: string } | null {
  if (!p.startsWith("archive:")) return null;
  const body = p.slice(8);
  const i = body.indexOf("!/");
  return i < 0 ? { file: body, inner: "" } : { file: body.slice(0, i), inner: body.slice(i + 2).replace(/\/+$/, "") };
}
export const archivePath = (file: string, inner = "") => `archive:${file}!/${inner}`;

const parentOf = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";

export function parentLocation(p: string): string | null {
  const a = parseArchive(p);
  if (a) return a.inner ? archivePath(a.file, a.inner.includes("/") ? parentOf(a.inner) : "") : parentOf(a.file);
  if (!isReal(p)) return p === HOME ? null : HOME;
  return p === "/" ? null : parentOf(p);
}

export function locationName(p: string): string {
  if (p === HOME) return "Home";
  if (p.startsWith("tag:")) return capital(p.slice(4));
  const a = parseArchive(p);
  if (a) return (a.inner || a.file).split("/").pop()!;
  return p === "/" ? "File System" : (p.split("/").pop() ?? p);
}

/** Breadcrumbs. Inside the home folder they start there, not at /home/you. */
export function crumbs(p: string, home: string | null): { name: string; to: string }[] {
  const a = parseArchive(p);
  if (a) {
    const parts = a.inner.split("/").filter(Boolean);
    return [...crumbs(a.file, home).slice(0, -1), { name: locationName(a.file), to: archivePath(a.file) }, ...parts.map((n, i) => ({ name: n, to: archivePath(a.file, parts.slice(0, i + 1).join("/")) }))];
  }
  if (p === HOME) return [];
  if (!isReal(p)) return [{ name: locationName(p), to: p }];
  const inside = !!home && (p === home || p.startsWith(`${home}/`));
  const from = inside ? home!.split("/").filter(Boolean).length - 1 : 0;
  const parts = p.split("/").filter(Boolean);
  const list = parts.map((n, i) => ({ name: n, to: `/${parts.slice(0, i + 1).join("/")}` })).slice(from);
  return inside ? list : [{ name: "/", to: "/" }, ...list];
}

/** What was typed in the address bar as a place: "~", "..", relative names and file:// links. */
export function resolveTyped(text: string, here: string, home: string | null): string {
  let t = text.trim();
  if (!t) return here;
  if (/^home:?$/i.test(t)) return HOME;
  if (/^(tag|archive):/.test(t)) return t;
  if (t.startsWith("file://")) {
    try {
      t = decodeURIComponent(t.slice(7));
    } catch {
      t = t.slice(7);
    }
  }
  if (home && (t === "~" || t.startsWith("~/"))) t = home + t.slice(1);
  if (!t.startsWith("/")) t = `${isReal(here) ? here : (home ?? "")}/${t}`;
  const out: string[] = [];
  for (const c of t.split("/")) {
    if (c === "..") out.pop();
    else if (c && c !== ".") out.push(c);
  }
  return `/${out.join("/")}`;
}

/** The direct children of a folder inside an archive. Folders are often only implied by the
 *  names of the files in them. */
export function archiveChildren<T extends { path: string; size: number; isDir: boolean; modified: number | null }>(items: T[], inner: string): { name: string; path: string; isDir: boolean; size: number; modified: number | null }[] {
  const pre = inner ? `${inner}/` : "";
  const out = new Map<string, { name: string; path: string; isDir: boolean; size: number; modified: number | null }>();
  for (const it of items) {
    const p = it.path.replace(/^\.?\//, "").replace(/\/+$/, "");
    if (!p.startsWith(pre) || p === inner) continue;
    const rest = p.slice(pre.length);
    if (!rest) continue;
    const i = rest.indexOf("/");
    const name = i < 0 ? rest : rest.slice(0, i);
    const isDir = i >= 0 || it.isDir;
    const cur = out.get(name);
    if (!cur) out.set(name, { name, path: pre + name, isDir, size: i < 0 && !it.isDir ? it.size : 0, modified: i < 0 ? it.modified : null });
    else if (isDir) {
      cur.isDir = true;
      if (i < 0) cur.modified = it.modified;
    }
  }
  return [...out.values()];
}

/** How well `query`'s letters fit `text`, in order; null when they don't. Lower is better. */
export function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) return at / 100 + t.length / 10000;
  let i = 0;
  let last = -1;
  let gaps = 0;
  for (const c of q) {
    i = t.indexOf(c, last + 1);
    if (i < 0) return null;
    if (last >= 0) gaps += i - last - 1;
    last = i;
  }
  return 10 + gaps + t.length / 10000;
}
