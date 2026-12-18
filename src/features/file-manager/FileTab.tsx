// A file tab: one file full size in Deck's viewer, with its name, size and folder above it.
import { useEffect, useState } from "react";
import { Copy, ExternalLink, FolderOpen } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Button } from "../../components/ui";
import { bytes, fmtDate } from "../../utils/format";
import type { FileEntry } from "../../types/system";
import { Viewer } from "../viewer/Viewer";
import { baseName, dirName, showInFiles } from "./tabs";

export function FileTab({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
  const [info, setInfo] = useState<FileEntry | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setInfo(null);
    setMsg(null);
    api
      .properties(path)
      .then((p) => alive && setInfo(p.entry))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [path]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
        <div className="min-w-0">
          <h1 className="truncate font-semibold" title={baseName(path)}>
            {baseName(path)}
          </h1>
          <div className="num truncate text-meta text-fg-3" title={dirName(path)}>
            {info ? `${bytes(info.size)} · ${info.modified ? `${fmtDate(info.modified)} · ` : ""}` : ""}
            {dirName(path)}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {msg && (
            <span role="status" className="mr-2 text-meta text-fg-2">
              {msg}
            </span>
          )}
          <Button variant="ghost" onClick={() => navigator.clipboard.writeText(path).then(() => setMsg("Path copied"), (e) => setMsg(errorMessage(e)))}>
            <Copy /> Copy path
          </Button>
          <Button variant="ghost" onClick={() => showInFiles(dirName(path))}>
            <FolderOpen /> Show in folder
          </Button>
          <Button onClick={() => api.open(path).catch((e) => setMsg(errorMessage(e)))}>
            <ExternalLink /> Open with default app
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1">
        <Viewer key={path} path={path} name={baseName(path)} onOpen={onOpen} />
      </div>
    </section>
  );
}
