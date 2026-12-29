import { useEffect, useState } from "react";
import { Calculator, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { files } from "../../services/files";
import type { DirSize, FileEntry, FileProperties } from "../../types/system";
import { bytes, fmtDate } from "../../utils/format";
import { Button } from "../../components/ui";
import { typeLabel } from "./icons";
import { mediaKind } from "./Media";
import { capital, TAG_COLOR, TAGS } from "./locations";
import { toggleTag, useTags } from "./store";
import { Viewer } from "../viewer/Viewer";
import { openInViewer } from "./tabs";

type Algo = "md5" | "sha256" | "sha512";

export function PropertiesPanel({ entry, folder, onClose }: { entry: FileEntry | null; folder: string | null; onClose: () => void }) {
  const target = entry?.path ?? folder;
  const [props, setProps] = useState<FileProperties | null>(null);
  const [size, setSize] = useState<DirSize | "loading" | null>(null);
  const [sums, setSums] = useState<Partial<Record<Algo, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [picture, setPicture] = useState<Awaited<ReturnType<typeof files.pictureInfo>>>(null);
  const tags = useTags();

  useEffect(() => {
    if (!target) return;
    let alive = true;
    setError(null);
    setSize(null);
    setSums({});
    setPicture(null);
    if (mediaKind(target) === "image") files.pictureInfo(target).then((i) => alive && setPicture(i), () => {});
    api
      .properties(target)
      .then((p) => {
        if (!alive) return;
        setProps(p);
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
        ["Dimensions", picture && `${picture.width} × ${picture.height}`],
        ["Bit depth", picture && picture.bits],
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
    <aside className="w-80 shrink-0 overflow-y-auto border-l border-line p-4 @max-3xl:hidden" aria-label="Preview">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold" title={props?.entry.name}>
            {props?.entry.name ?? "Properties"}
          </h2>
          <p className="selectable font-mono text-meta break-all text-fg-3">{props?.entry.path}</p>
        </div>
        <button type="button" aria-label="Close preview" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      {error && <p className="text-bad">{error}</p>}

      {props?.entry.kind === "file" && (
        <div className="mb-4">
          <Viewer key={props.entry.path} path={props.entry.path} name={props.entry.name} compact />
          <p className="mt-1.5 flex gap-3 text-meta text-fg-3">
            <span>Space: large preview</span>
            <button type="button" className="text-accent hover:underline" onClick={() => openInViewer(props.entry.path)}>
              Open in a tab
            </button>
          </p>
        </div>
      )}

      {target && (
        <div className="mb-4 flex gap-1.5" role="group" aria-label="Tags">
          {TAGS.map((t) => {
            const on = !!tags[target]?.includes(t);
            return <button key={t} type="button" aria-pressed={on} aria-label={capital(t)} title={`${capital(t)} tag`} onClick={() => toggleTag([target], t).catch((e) => setError(errorMessage(e)))} className="size-5 rounded-full border-2" style={{ borderColor: TAG_COLOR[t], background: on ? TAG_COLOR[t] : "transparent" }} />;
          })}
        </div>
      )}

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
