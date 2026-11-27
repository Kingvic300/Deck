import { useEffect, useState } from "react";
import { Calculator, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import type { DirSize, FileEntry, FileProperties, Preview } from "../../types/system";
import { bytes, fmtDate } from "../../utils/format";
import { Button } from "../../components/ui";
import { typeLabel } from "./icons";
import { MediaView, mediaKind } from "./Media";

type Algo = "md5" | "sha256" | "sha512";

export function PropertiesPanel({ entry, folder, onClose }: { entry: FileEntry | null; folder: string | null; onClose: () => void }) {
  const target = entry?.path ?? folder;
  const [props, setProps] = useState<FileProperties | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [size, setSize] = useState<DirSize | "loading" | null>(null);
  const [sums, setSums] = useState<Partial<Record<Algo, string>>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    setError(null);
    setPreview(null);
    setSize(null);
    setSums({});
    api
      .properties(target)
      .then((p) => {
        if (!alive) return;
        setProps(p);
        // Previews load only for the selected file and are dropped when the selection changes.
        // Images, video and audio stream through the asset protocol instead.
        if (p.entry.kind === "file" && !mediaKind(p.entry.name)) api.preview(target).then((pv) => alive && setPreview(pv)).catch(() => {});
      })
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [target]);

  const isDir = props?.entry.kind === "dir";
  const rows: [string, string | number | null][] = props
    ? [
        ["Type", typeLabel(props.entry)],
        ["Size", isDir ? (props.children != null ? `${props.children} items inside` : "No access") : `${bytes(props.entry.size)} (${props.entry.size.toLocaleString()} bytes)`],
        ["Link target", props.linkTarget],
        ["Modified", fmtDate(props.entry.modified)],
        ["Accessed", fmtDate(props.accessed)],
        ["Created", fmtDate(props.created)],
        ["Permissions", `${props.permissions}  ${props.octal}`],
        ["Owner", `${props.owner} (${props.uid})`],
        ["Group", `${props.group} (${props.gid})`],
        ["Hard links", props.hardLinks],
        ["Inode", props.inode],
      ]
    : [];

  const sum = (algo: Algo) => {
    if (!target) return;
    setSums((s) => ({ ...s, [algo]: "Calculating…" }));
    api
      .checksum(target, algo)
      .then((h) => setSums((s) => ({ ...s, [algo]: h })))
      .catch((e) => setSums((s) => ({ ...s, [algo]: errorMessage(e) })));
  };

  return (
    <aside className="w-80 shrink-0 overflow-y-auto border-l border-line p-4" aria-label="Properties">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold" title={props?.entry.name}>
            {props?.entry.name ?? "Properties"}
          </h2>
          <p className="selectable font-mono text-meta break-all text-fg-3">{props?.entry.path}</p>
        </div>
        <button type="button" aria-label="Close properties" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      {error && <p className="text-bad">{error}</p>}

      {props?.entry.kind === "file" && mediaKind(props.entry.name) && (
        <div className="mb-4">
          <MediaView path={props.entry.path} name={props.entry.name} className="max-h-64 w-full rounded border border-line bg-raised" />
          <p className="mt-1 text-meta text-fg-3">Space opens a large preview.</p>
        </div>
      )}
      {preview?.kind === "image" && <img src={preview.dataUrl} alt="" className="mb-4 max-h-64 w-full rounded border border-line bg-raised object-contain" />}
      {preview?.kind === "text" && (
        <pre className="selectable mb-4 max-h-72 overflow-auto rounded border border-line bg-raised p-2 font-mono text-meta whitespace-pre-wrap text-fg-2">
          {preview.text || "(empty file)"}
          {preview.truncated && "\n… (preview shows the first 256 KiB)"}
        </pre>
      )}
      {preview?.kind === "tooLarge" && <p className="mb-4 text-meta text-fg-3">Too large to preview ({bytes(preview.size)}).</p>}

      <dl className="space-y-2">
        {rows
          .filter(([, v]) => v != null)
          .map(([k, v]) => (
            <div key={k}>
              <dt className="text-meta text-fg-3">{k}</dt>
              <dd className="selectable num font-mono text-meta break-all">{v}</dd>
            </div>
          ))}
      </dl>

      {isDir && (
        <div className="mt-4">
          {size == null && (
            <Button
              onClick={() => {
                if (!target) return;
                setSize("loading");
                api.dirSize(target).then(setSize).catch((e) => setError(errorMessage(e)));
              }}
            >
              <Calculator /> Calculate folder size
            </Button>
          )}
          {size === "loading" && (
            <div className="flex items-center gap-3 text-fg-2">
              Counting…
              <Button variant="ghost" onClick={() => api.cancelScans()}>
                Stop
              </Button>
            </div>
          )}
          {size && size !== "loading" && (
            <div className="num text-meta">
              <div className="text-fg-3">Total size{size.cancelled && " (stopped early)"}</div>
              <div className="font-mono">
                {bytes(size.bytes)} in {size.files.toLocaleString()} files, {size.dirs.toLocaleString()} folders
              </div>
              {size.unreadable > 0 && <div className="text-fg-3">{size.unreadable} folders could not be read and are not counted.</div>}
            </div>
          )}
        </div>
      )}

      {props?.entry.kind === "file" && (
        <div className="mt-4">
          <div className="mb-1.5 text-meta text-fg-3">Checksums</div>
          {(["md5", "sha256", "sha512"] as Algo[]).map((a) => (
            <div key={a} className="mb-2">
              {sums[a] ? (
                <>
                  <div className="text-meta text-fg-3">{a.toUpperCase()}</div>
                  <div className="selectable font-mono text-meta break-all">{sums[a]}</div>
                </>
              ) : (
                <button type="button" onClick={() => sum(a)} className="text-meta text-accent hover:underline">
                  Calculate {a.toUpperCase()}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {!entry && <p className="mt-4 text-meta text-fg-3">Showing the current folder. Select one item to see its details and preview.</p>}
    </aside>
  );
}
