// Which file the Viewer page shows, and the files opened recently. Anything can open a file in
// the viewer: the file manager, a finished download, or "Open with Deck" from another app.
import { useSyncExternalStore } from "react";
import { navigate } from "../../hooks/useRoute";

type State = { current: string | null; recent: string[] };
let state: State = { current: null, recent: [] };
const listeners = new Set<() => void>();

export function openInViewer(path: string) {
  state = { current: path, recent: [path, ...state.recent.filter((p) => p !== path)].slice(0, 30) };
  listeners.forEach((l) => l());
  navigate("viewer");
}

export function useViewer(): State {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

export const baseName = (p: string) => p.split("/").pop() || p;
export const dirName = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
