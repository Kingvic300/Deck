// Move to the Trash at once and offer Undo, instead of asking first: the Trash is the safety net.
import { api } from "../services/api";
import { files } from "../services/files";
import { undoToast } from "../components/Toast";

export async function trashWithUndo(paths: string[], onChanged?: () => void) {
  await api.trash(paths);
  onChanged?.();
  const n = paths.length;
  undoToast(n === 1 ? `Moved ${paths[0].split("/").pop()} to Trash.` : `Moved ${n} items to Trash.`, async () => {
    // Still the last thing done: take it back through the file manager's undo, so Ctrl+Z and
    // this button never undo the same thing twice.
    if ((await files.undoState()).undo === "Move to Trash") {
      await files.undo(false);
      return onChanged?.();
    }
    // The newest Trash entry for each path is the one just moved there.
    const wanted = new Set(paths);
    const latest = new Map<string, { id: string; at: number }>();
    for (const e of await api.trashList()) {
      if (!wanted.has(e.originalPath)) continue;
      const cur = latest.get(e.originalPath);
      if (!cur || e.deletedAt > cur.at) latest.set(e.originalPath, { id: e.id, at: e.deletedAt });
    }
    if (!latest.size) throw new Error("Those items are no longer in the Trash.");
    await api.trashRestore([...latest.values()].map((x) => x.id));
    onChanged?.();
  }, n === 1 ? "Restored." : `Restored ${n} items.`);
}
