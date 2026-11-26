// Hash routing: #/<module-id>. Enough for a desktop app and survives reloads in dev.
import { useSyncExternalStore } from "react";
import { moduleById } from "../features/registry";

const DEFAULT = "dashboard";

function current(): string {
  const id = window.location.hash.replace(/^#\/?/, "");
  return moduleById(id) ? id : DEFAULT;
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

export function useRoute(): string {
  return useSyncExternalStore(subscribe, current);
}

export function navigate(id: string) {
  window.location.hash = `/${id}`;
}
