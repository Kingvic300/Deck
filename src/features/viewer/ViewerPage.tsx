// The Viewer module: any file, full size, with the Downloads folder and recently opened files
// beside it. Finished downloads and "Open with Deck" land here.
import { useCallback, useEffect, useState } from "react";
import { Copy, Download, ExternalLink, FileSearch, FolderOpen, History } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api, errorMessage } from "../../services/api";
import { bytes, fmtDate } from "../../utils/format";
import { Button, cx, Empty } from "../../components/ui";
import type { FileEntry } from "../../types/system";
import { showInFiles } from "../file-manager/FileManager";
import { Viewer } from "./Viewer";
import { baseName, dirName, openInViewer, useViewer } from "./store";

export default function ViewerPage() {
  const { current, recent } = useViewer();
  const [downloads, setDownloads] = useState<FileEntry[] | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [info, setInfo] = useState<FileEntry | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadDownloads = useCallback(() => {
    api
      .downloadFolder()
      .then(async (dir) => {
        setFolder(dir);
        if (!dir) return setDownloads([]);
        const l = await api.list(dir, false);
        setDownloads(l.entries.filter((e) => e.kind === "file").sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0)).slice(0, 60));
      })
      .catch(() => setDownloads([]));
  }, []);
  useEffect(() => {
    loadDownloads();
    let un: (() => void) | undefined;
    api.onDownload(loadDownloads).then((u) => (un = u));
    return () => un?.();
  }, [loadDownloads]);

  useEffect(() => {
    setInfo(null);
    setMsg(null);
    if (!current) return;
    api
      .properties(current)
      .then((p) => setInfo(p.entry))
      .catch(() => {});
  }, [current]);

  const pick = () =>
    openDialog({ multiple: false, directory: false })
      .then((p) => typeof p === "string" && openInViewer(p))
      .catch((e) => setMsg(errorMessage(e)));

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-chrome">
        <div className="p-3">
          <Button className="w-full justify-center" onClick={pick}>
            <FileSearch /> Open a file…
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-3">
          {recent.length > 1 && (
            <List title="Opened recently" icon={<History className="size-3.5" />}>
              {recent.slice(0, 8).map((p) => (
                <Item key={p} name={baseName(p)} hint={dirName(p).replace(/^\/home\/[^/]+/, "~")} active={p === current} onClick={() => openInViewer(p)} />
              ))}
            </List>
          )}
          <List title="Downloads" icon={<Download className="size-3.5" />}>
            {downloads == null ? (
              <div className="space-y-2 px-3 py-1">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="skeleton h-8 rounded" />
                ))}
              </div>
            ) : downloads.length === 0 ? (
              <p className="px-4 py-1 text-meta text-fg-3">{folder ? "Nothing downloaded yet." : "No Downloads folder found."}</p>
            ) : (
              downloads.map((f) => <Item key={f.path} name={f.name} hint={`${bytes(f.size)} · ${f.modified ? fmtDate(f.modified) : ""}`} active={f.path === current} onClick={() => openInViewer(f.path)} />)
            )}
          </List>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        {current ? (
          <>
            <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
              <div className="min-w-0">
                <div className="truncate font-semibold">{baseName(current)}</div>
                <div className="num truncate text-meta text-fg-3">
                  {info ? `${bytes(info.size)} · ${info.modified ? fmtDate(info.modified) : ""} · ` : ""}
                  {dirName(current)}
                </div>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {msg && <span className="mr-2 text-meta text-fg-3">{msg}</span>}
                <Button variant="ghost" title="Copy path" onClick={() => navigator.clipboard.writeText(current).then(() => setMsg("Path copied"))}>
                  <Copy />
                </Button>
                <Button variant="ghost" onClick={() => showInFiles(dirName(current))}>
                  <FolderOpen /> Show in folder
                </Button>
                <Button onClick={() => api.open(current).catch((e) => setMsg(errorMessage(e)))}>
                  <ExternalLink /> Open with default app
                </Button>
              </div>
            </header>
            <div className="min-h-0 flex-1">
              <Viewer key={current} path={current} name={baseName(current)} onOpen={openInViewer} />
            </div>
          </>
        ) : (
          <div className="grid flex-1 place-items-center p-10">
            <div className="max-w-md text-center">
              <h1 className="text-page font-semibold tracking-tight">Viewer</h1>
              <p className="mt-2 text-fg-2">Opens PDFs, Word, Excel and PowerPoint files, OpenDocument files, images, video, audio, code, Markdown, CSV, fonts and archives, all inside Deck. Pick a file, choose one from Downloads, or press Space on a file in the file manager.</p>
              <div className="mt-5 flex justify-center">
                <Button variant="primary" onClick={pick}>
                  <FileSearch /> Open a file…
                </Button>
              </div>
              {msg && <Empty>{msg}</Empty>}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

function List({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mt-2">
      <div className="flex items-center gap-1.5 px-4 pt-2 pb-1.5 text-meta text-fg-3">
        {icon}
        {title}
      </div>
      {children}
    </div>
  );
}

function Item({ name, hint, active, onClick }: { name: string; hint: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={name} className={cx("block w-full px-4 py-1.5 text-left", active ? "bg-hover" : "hover:bg-hover")}>
      <div className={cx("truncate", active ? "text-fg" : "text-fg-2")}>{name}</div>
      <div className="num truncate text-meta text-fg-3">{hint}</div>
    </button>
  );
}
