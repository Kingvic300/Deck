// What several parts of the file manager do alike: drag and drop, extracting, keyboard combos.
import type { DragEvent } from "react";
import { errorMessage } from "../../services/api";
import { files } from "../../services/files";
import { toast } from "../../components/Toast";
import { isReal, parseArchive } from "./locations";
import { dirName } from "./tabs";
import { jobEnded } from "./store";

export const warn = (e: unknown) => void toast(errorMessage(e), { tone: "warn" });

/* Archive passwords, for as long as Deck runs. */
export const passwords = new Map<string, string>();
jobEnded.add((j) => {
  // A wrong one is forgotten, so the next try asks again.
  if (j.needsPassword) passwords.clear();
});

/** Extracts, or says that a password is needed first. */
export async function extract(file: string, dest: string, only: string[] = [], named = false): Promise<"started" | "password"> {
  if (!passwords.has(file)) {
    const l = await files.archiveList(file, null);
    if (l.password || l.items.some((i) => i.encrypted)) return "password";
  }
  await files.archiveExtract(file, dest, only, passwords.get(file) ?? null, named);
  return "started";
}

/* Drag and drop. */
const DRAG_TYPE = "application/x-deck-paths";

export function dragData(e: DragEvent, paths: string[]) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
  // For other programs.
  const real = paths.filter(isReal);
  if (real.length) e.dataTransfer.setData("text/uri-list", real.map((p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`).join("\r\n"));
  e.dataTransfer.effectAllowed = "copyMove";
}

export const canDrop = (e: DragEvent) => e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes("text/uri-list");

export function dropped(e: DragEvent): string[] {
  const own = e.dataTransfer.getData(DRAG_TYPE);
  if (own) return JSON.parse(own) as string[];
  return e.dataTransfer
    .getData("text/uri-list")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("file://"))
    .flatMap((l) => {
      try {
        return [decodeURIComponent(new URL(l).pathname)];
      } catch {
        return [];
      }
    });
}

/** Puts `paths` into `dest`: a move, or a copy with `copy`; out of or into an archive as needed. */
export async function putInto(paths: string[], dest: string, copy: boolean): Promise<void> {
  const from = paths[0] ? parseArchive(paths[0]) : null;
  const to = parseArchive(dest);
  if (from && to) throw new Error("Extract the items first; they can’t go from one archive into another.");
  if (from) {
    const r = await extract(from.file, dest, paths.map((p) => parseArchive(p)!.inner));
    if (r === "password") throw new Error("This archive needs its password. Open a file in it first.");
    return;
  }
  if (to) return void (await files.archiveEdit(to.file, "add", paths, to.inner, passwords.get(to.file) ?? null));
  if (!isReal(dest)) return;
  const list = paths.filter((p) => p !== dest && !dest.startsWith(`${p}/`) && (copy || dirName(p) !== dest));
  if (list.length) await files.transfer(list, dest, !copy);
}

export const drop = (e: DragEvent, dest: string) => {
  const paths = dropped(e);
  if (!paths.length) return;
  e.preventDefault();
  e.stopPropagation();
  putInto(paths, dest, e.ctrlKey).catch(warn);
};

/** Does the key press fit a combo such as "Ctrl+Shift+N"? */
export function pressed(e: Pick<KeyboardEvent, "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "key" | "code">, combo: string): boolean {
  const parts = combo.split("+");
  const key = parts.pop()!;
  if (e.metaKey || e.ctrlKey !== parts.includes("Ctrl") || e.shiftKey !== parts.includes("Shift") || e.altKey !== parts.includes("Alt")) return false;
  // With Shift the digit keys give signs, which differ by layout.
  if (/^\d$/.test(key)) return e.code === `Digit${key}`;
  if (key === "Space") return e.key === " ";
  return e.key.toLowerCase() === key.toLowerCase();
}

/** Keys belong to the file manager unless a dialog, a menu, or a text field has them. */
export function keysFree(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (e.defaultPrevented || t?.closest?.("input, textarea, select, [contenteditable], .xterm")) return false;
  if (document.querySelector('[aria-modal="true"], [role="menu"]')) return false;
  // Combos work from anywhere in the window; bare keys such as Delete only from the files.
  if (e.ctrlKey || e.altKey || /^F\d/.test(e.key)) return !(e.key.toLowerCase() === "c" && window.getSelection()?.toString());
  return t === document.body || t === document.documentElement || !!t?.closest?.("[data-files]");
}
