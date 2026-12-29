// The file manager's dialogs for archives, conversion and comparing two files.
import { useEffect, useState } from "react";
import { files, type ConvertTarget } from "../../services/files";
import { errorMessage } from "../../services/api";
import { Button, cx, Toggle } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { Select } from "../../components/Select";
import { baseName } from "./tabs";

export const field = "h-8 w-full rounded-md border border-line-strong bg-raised px-2.5 focus-visible:border-accent focus-visible:outline-none";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] items-center gap-3 py-1.5">
      <span className="text-fg-2">{label}</span>
      {children}
    </div>
  );
}

function Foot({ error, busy, ready = true, action, onClose, onSubmit }: { error: string | null; busy: boolean; ready?: boolean; action: string; onClose: () => void; onSubmit: () => void }) {
  return (
    <>
      <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
        {error}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !ready} onClick={onSubmit}>
          {action}
        </Button>
      </div>
    </>
  );
}

const FORMATS = [
  { value: "zip", label: "ZIP", hint: "opens everywhere" },
  { value: "7z", label: "7z", hint: "smallest" },
  { value: "tar.zst", label: "tar.zst", hint: "fastest" },
  { value: "tar.gz", label: "tar.gz", hint: "keeps permissions" },
  { value: "tar", label: "tar", hint: "not compressed" },
];

export function ArchiveDialog({ paths, dest, onClose }: { paths: string[]; dest: string; onClose: () => void }) {
  const [name, setName] = useState(paths.length === 1 ? baseName(paths[0]).replace(/(.)\.[^.]+$/, "$1") : baseName(dest) || "Archive");
  const [format, setFormat] = useState("zip");
  const [level, setLevel] = useState(6);
  const [password, setPassword] = useState("");
  const [volume, setVolume] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locks = format === "zip" || format === "7z";
  const submit = () => {
    setBusy(true);
    files
      .archiveCreate({ paths, dest, name, format, level, password: locks && password ? password : null, volumeMb: Number(volume) > 0 ? Math.round(Number(volume)) : null })
      .then(onClose)
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title={`Compress ${paths.length === 1 ? `“${baseName(paths[0])}”` : `${paths.length} items`}`} onClose={onClose}>
      <Row label="Name">
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && !busy && submit()} className={field} spellCheck={false} />
      </Row>
      <Row label="Format">
        <Select label="Format" value={format} onChange={setFormat} options={FORMATS} />
      </Row>
      {format !== "tar" && (
        <Row label="Compression">
          <Select label="Compression" value={level} onChange={setLevel} options={[{ value: 1, label: "Fast" }, { value: 6, label: "Normal" }, { value: 9, label: "Smallest" }]} />
        </Row>
      )}
      {locks && (
        <Row label="Password">
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Optional" className={field} />
        </Row>
      )}
      <Row label="Split into parts">
        <input type="number" min={0} value={volume} onChange={(e) => setVolume(e.target.value)} placeholder="Size of a part in MiB" className={field} />
      </Row>
      <Foot error={error} busy={busy} ready={!!name.trim()} action="Compress" onClose={onClose} onSubmit={submit} />
    </Modal>
  );
}

export function ConvertDialog({ paths, onClose }: { paths: string[]; onClose: () => void }) {
  const [targets, setTargets] = useState<ConvertTarget[] | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [quality, setQuality] = useState(85);
  const [side, setSide] = useState("");
  const [keep, setKeep] = useState(false);
  const [bitrate, setBitrate] = useState(192);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    files.convertTargets(paths).then(
      (t) => {
        setTargets(t);
        setId(t[0]?.id ?? null);
      },
      (e) => {
        setTargets([]);
        setError(errorMessage(e));
      },
    );
  }, [paths]);
  const target = targets?.find((t) => t.id === id);
  const has = (o: ConvertTarget["options"][number]) => target?.options.includes(o);
  const submit = () => {
    if (!id) return;
    setBusy(true);
    files
      .convert(paths, id, { quality: has("quality") ? quality : undefined, maxSide: has("size") && Number(side) > 0 ? Math.round(Number(side)) : undefined, keepMetadata: has("metadata") && keep, bitrate: has("bitrate") ? bitrate : undefined })
      .then(onClose)
      .catch((e) => {
        setError(errorMessage(e));
        setBusy(false);
      });
  };
  return (
    <Modal title={`Convert ${paths.length === 1 ? `“${baseName(paths[0])}”` : `${paths.length} files`}`} onClose={onClose}>
      {targets?.length === 0 && !error && <p className="text-fg-2">Deck has no other format for {paths.length === 1 ? "this file" : "all of these files together"}. Pictures, sound, video, tables, text, documents and archives can be converted.</p>}
      {targets && targets.length > 0 && (
        <>
          <div className="mb-3 grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto" role="radiogroup" aria-label="Format">
            {targets.map((t) => (
              <button key={t.id} type="button" role="radio" aria-checked={t.id === id} onClick={() => setId(t.id)} className={cx("truncate rounded-md border px-3 py-1.5 text-left", t.id === id ? "border-accent bg-accent/10" : "border-line text-fg-2 hover:bg-hover")} title={t.label}>
                {t.label}
              </button>
            ))}
          </div>
          {has("quality") && (
            <Row label={`Quality ${quality}`}>
              <input type="range" min={10} max={100} value={quality} onChange={(e) => setQuality(Number(e.target.value))} aria-label="Quality" className="sound-range" style={{ "--fill": `${((quality - 10) / 90) * 100}%` } as React.CSSProperties} />
            </Row>
          )}
          {has("bitrate") && (
            <Row label="Bit rate">
              <Select label="Bit rate" value={bitrate} onChange={setBitrate} options={[96, 128, 192, 256, 320].map((v) => ({ value: v, label: `${v} kbit/s` }))} />
            </Row>
          )}
          {has("size") && (
            <Row label="Longest side">
              <input type="number" min={0} value={side} onChange={(e) => setSide(e.target.value)} placeholder="As it is, in pixels" className={field} />
            </Row>
          )}
          {has("metadata") && (
            <Row label="Keep camera data">
              <span className="flex items-center gap-3 text-meta text-fg-3">
                <Toggle checked={keep} onChange={setKeep} label="Keep camera data" /> Camera, time and place
              </span>
            </Row>
          )}
        </>
      )}
      <p className="mt-2 text-meta text-fg-3">New files are written beside the originals. Nothing is replaced.</p>
      <Foot error={error} busy={busy} ready={!!target} action="Convert" onClose={onClose} onSubmit={submit} />
    </Modal>
  );
}

export function DiffDialog({ a, b, onClose }: { a: string; b: string; onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    files.diff(a, b).then(setText, (e) => setError(errorMessage(e)));
  }, [a, b]);
  // The first two lines only repeat the file names.
  const lines = text?.split("\n").slice(2) ?? [];
  return (
    <Modal wide title={`${baseName(a)} and ${baseName(b)}`} onClose={onClose}>
      {error && <p className="text-bad">{error}</p>}
      {text == null && !error && <p className="text-fg-3">Comparing…</p>}
      {text === "" && <p className="text-fg-2">The two files are the same.</p>}
      {text?.startsWith("Binary") && <p className="text-fg-2">These files are not text, and they are different.</p>}
      {text && !text.startsWith("Binary") && (
        <pre className="selectable max-h-[65vh] overflow-auto rounded-md border border-line bg-bg font-mono text-meta">
          {lines.slice(0, 5000).map((l, i) => (
            <div key={i} className={cx("px-3", l.startsWith("+") ? "bg-ok/12" : l.startsWith("-") ? "bg-bad/12" : l.startsWith("@@") && "bg-raised text-fg-3")}>
              {l || " "}
            </div>
          ))}
          {lines.length > 5000 && <div className="px-3 text-fg-3">The first 5,000 lines are shown.</div>}
        </pre>
      )}
    </Modal>
  );
}
