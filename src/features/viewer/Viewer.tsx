// One viewer for every file. The backend sorts the file into a kind (viewer.rs); this picks the
// renderer. `compact` is the small preview in the file manager's properties panel.
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../services/api";
import { Skeleton } from "../../components/ui";
import type { Viewable } from "../../types/system";
import { ImageView } from "./ImageView";
import { VideoPlayer } from "./VideoPlayer";
import { PdfView } from "./PdfView";
import { ArchiveView, CodeView, DocumentView, FontView, HexView, MarkdownView, SheetView, SlidesView } from "./Readers";

/** `onOpen` lets the image viewer and video player step to the previous or next file in the folder. */
export function Viewer({ path, name, compact, autoPlay, onOpen }: { path: string; name: string; compact?: boolean; autoPlay?: boolean; onOpen?: (path: string) => void }) {
  const [v, setV] = useState<Viewable | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setV(null);
    setError(null);
    api
      .inspect(path)
      .then((x) => alive && setV(x))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [path]);

  if (error) return <p className={compact ? "text-meta text-fg-3" : "p-6 text-fg-2"}>Couldn’t open this file: {error}</p>;
  if (!v)
    return compact ? (
      <div className="skeleton h-40 rounded-md" />
    ) : (
      <div className="p-6">
        <Skeleton variant="page" label={/\.(tar|tgz|zip|xz|zst|bz2)/i.test(name) ? "Reading the archive. Large compressed archives take a few seconds." : "Opening"} showLabel />
      </div>
    );

  switch (v.kind) {
    case "image":
      return <ImageView key={path} path={path} compact={compact} onOpen={onOpen} />;
    case "video":
    case "audio":
      return <VideoPlayer path={path} name={name} audio={v.kind === "audio"} compact={compact} autoPlay={autoPlay} onOpen={onOpen} />;
    case "pdf":
      return <PdfView path={path} compact={compact} />;
    case "font":
      return <FontView path={path} name={name} compact={compact} />;
    case "text":
      return <CodeView text={v.text} lang={v.lang} truncated={v.truncated} lines={v.lines} compact={compact} />;
    case "markdown":
      return <MarkdownView text={v.text} path={path} compact={compact} />;
    case "document":
      return <DocumentView blocks={v.blocks} compact={compact} />;
    case "sheets":
      return <SheetView sheets={v.sheets} compact={compact} />;
    case "slides":
      return <SlidesView slides={v.slides} compact={compact} />;
    case "archive":
      return <ArchiveView entries={v.entries} total={v.total} format={v.format} path={path} compact={compact} />;
    case "binary":
      return <HexView hex={v.hex} description={v.description} compact={compact} />;
    case "empty":
      return <p className={compact ? "text-meta text-fg-3" : "p-6 text-fg-2"}>This file is empty.</p>;
    case "folder":
      return <p className={compact ? "text-meta text-fg-3" : "p-6 text-fg-2"}>This is a folder.</p>;
  }
}
