// Hash routing: #/<module-id>, optionally #/<module-id>?key=value&… so one page can open another
// at a given item (a process, a unit, a port). Enough for a desktop app and survives reloads in dev.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { moduleById } from "../features/registry";

const DEFAULT = "dashboard";

export type RouteParams = Record<string, string>;

function split(hash: string): { id: string; query: string } {
  const raw = hash.replace(/^#\/?/, "");
  const i = raw.indexOf("?");
  return i < 0 ? { id: raw, query: "" } : { id: raw.slice(0, i), query: raw.slice(i + 1) };
}

function current(): string {
  const { id } = split(window.location.hash);
  return moduleById(id) ? id : DEFAULT;
}

const rawQuery = () => split(window.location.hash).query;

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

/** The open module's id (parameters ignored). */
export function useRoute(): string {
  return useSyncExternalStore(subscribe, current);
}

/** Link target for a module, with optional parameters. Empty values are left out. */
export function href(id: string, params?: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) if (v != null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `#/${id}${s ? `?${s}` : ""}`;
}

export function navigate(id: string, params?: Record<string, string | number | null | undefined>) {
  window.location.hash = href(id, params).slice(1);
}

/**
 * Hand the page the parameters it was opened with, then drop them from the address, so the same
 * link works again when clicked twice and a reload does not re-apply a stale filter. Runs on mount
 * and whenever a link is followed to this page while it is already open.
 */
export function useRouteParams(apply: (p: RouteParams) => void) {
  const query = useSyncExternalStore(subscribe, rawQuery);
  const fn = useRef(apply);
  fn.current = apply;
  useEffect(() => {
    if (!query) return;
    fn.current(Object.fromEntries(new URLSearchParams(query)));
    const { id } = split(window.location.hash);
    // replaceState fires no hashchange, so nothing re-renders for the cleanup itself.
    history.replaceState(history.state, "", `#/${id}`);
  }, [query]);
}
