import { useEffect, useState } from "react";
import { Eject, FolderOpen, Gauge, HardDrive, HeartPulse, RefreshCw, Trash2, Usb } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Button, cx, KV, Meter, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { bytes, fmtDate, rate, ratio } from "../../utils/format";
import type { Benchmark, BlockDevice, DuplicateGroup, FoundFile, Place, Smart } from "../../types/system";
import { Treemap } from "./Treemap";

type Tab = "drives" | "sizes" | "large" | "duplicates" | "empty" | "benchmark";

export default function Storage() {
  const [tab, setTab] = useState<Tab>("drives");
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => {
    api.places().then(setPlaces).catch(() => {});
    return () => {
      api.storageCancel().catch(() => {});
    };
  }, []);
  const home = places[0]?.path ?? "/";
  return (
    <div>
      <PageHeader title="Storage Manager" subtitle="Drives, health and what is using your space. Nothing is deleted without asking." />
      <Tabs
        value={tab}
        onChange={(t) => {
          api.storageCancel().catch(() => {});
          setTab(t);
        }}
        tabs={[
          { id: "drives", label: "Drives" },
          { id: "sizes", label: "Folder sizes" },
          { id: "large", label: "Large files" },
          { id: "duplicates", label: "Duplicates" },
          { id: "empty", label: "Empty folders" },
          { id: "benchmark", label: "Benchmark" },
        ]}
      />
      {tab === "drives" && <Drives />}
      {tab === "sizes" && <Treemap initial={home} places={places} />}
      {tab === "large" && <LargeFiles places={places} />}
      {tab === "duplicates" && <Duplicates places={places} />}
      {tab === "empty" && <EmptyFolders places={places} />}
      {tab === "benchmark" && <BenchmarkTab />}
    </div>
  );
}

export function RootPicker({ places, value, onChange }: { places: Place[]; value: string; onChange: (v: string) => void }) {
  return (
    <Select label="Folder to scan" value={value || null} onChange={onChange} options={places.map((p) => ({ value: p.path, label: p.label, hint: p.path, text: p.label }))} className="min-w-44" />
  );
}

// ---------------------------------------------------------------------------------------------

function Drives() {
  const [drives, setDrives] = useState<BlockDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [smart, setSmart] = useState<Record<string, Smart | "loading" | string>>({});
  const [formatTarget, setFormatTarget] = useState<BlockDevice | null>(null);

  const load = () => api.drives().then(setDrives).catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    load();
  }, []);

  const act = (action: "mount" | "unmount" | "power-off", d: BlockDevice) =>
    api
      .udisks(action, d.path)
      .then((out) => {
        setMsg(out || `${action} ${d.path}: done`);
        load();
      })
      .catch((e) => setError(errorMessage(e)));

  if (error && !drives) return <Notice tone="warn">{error}</Notice>;
  if (!drives) return <Skeleton variant="panels" count={2} />;

  return (
    <div className="space-y-3">
      {msg && <Notice>{msg}</Notice>}
      {error && <Notice tone="warn">{error}</Notice>}
      <div className="flex justify-end">
        <Button variant="ghost" onClick={load}>
          <RefreshCw /> Refresh
        </Button>
      </div>
      {drives.map((d) => {
        const s = smart[d.path];
        const external = d.removable || d.transport === "usb";
        return (
          <Panel key={d.path} title={<span className="flex items-center gap-2">{external ? <Usb className="size-4 text-fg-3" /> : <HardDrive className="size-4 text-fg-3" />}{d.model ?? d.name}</span>} meta={`${d.path} · ${bytes(d.size)} · ${d.transport ?? "?"} · ${d.rotational ? "HDD" : "SSD"}${d.removable ? " · removable" : ""}`}>
            <div className="mb-3 flex flex-wrap gap-2">
              {d.kind === "disk" && (
                <Button
                  onClick={() => {
                    setSmart((m) => ({ ...m, [d.path]: "loading" }));
                    api
                      .smart(d.path)
                      .then((r) => setSmart((m) => ({ ...m, [d.path]: r })))
                      .catch((e) => setSmart((m) => ({ ...m, [d.path]: errorMessage(e) })));
                  }}
                  title="Reading SMART data needs your password (Polkit)"
                >
                  <HeartPulse /> Check health (SMART)
                </Button>
              )}
              {external && (
                <Button onClick={() => act("power-off", d)} title="Unmounts every partition and powers the drive off">
                  <Eject /> Safely remove
                </Button>
              )}
            </div>
            {s === "loading" && <p className="mb-3 text-fg-3">Waiting for authorization and reading SMART…</p>}
            {typeof s === "string" && s !== "loading" && <Notice tone="warn">{s}</Notice>}
            {s && typeof s === "object" && <SmartView s={s} />}
            <table className="num w-full">
              <thead className="text-meta text-fg-3">
                <tr>
                  <th className="pb-1 text-left font-normal">Partition</th>
                  <th className="text-left font-normal">Filesystem</th>
                  <th className="text-left font-normal">Mounted at</th>
                  <th className="w-56 text-left font-normal">Used</th>
                  <th className="text-right font-normal">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(d.children.length ? d.children : [d]).map((p) => {
                  const used = p.fsUsed != null && p.fsAvail != null ? ratio(p.fsUsed, p.fsUsed + p.fsAvail) : null;
                  return (
                    <tr key={p.path} className="border-t border-line-soft">
                      <td className="py-2 font-mono">
                        {p.name}
                        <div className="font-sans text-meta text-fg-3">
                          {bytes(p.size)}
                          {p.label && ` · ${p.label}`}
                          {p.partType && ` · ${p.partType}`}
                        </div>
                      </td>
                      <td className="text-fg-2">{p.fsType ? `${p.fsType}${p.fsVersion ? ` ${p.fsVersion}` : ""}` : "—"}</td>
                      <td className="font-mono text-meta">{p.mountpoints.join(", ") || <span className="font-sans text-fg-3">Not mounted</span>}</td>
                      <td className="pr-4">
                        {used != null ? (
                          <>
                            <Meter value={used} warn={85} crit={95} />
                            <div className="mt-1 text-meta text-fg-3">
                              {bytes(p.fsAvail!)} free of {bytes(p.fsUsed! + p.fsAvail!)}
                            </div>
                          </>
                        ) : (
                          <span className="text-fg-3">—</span>
                        )}
                      </td>
                      <td className="text-right whitespace-nowrap">
                        {p.fsType && p.fsType !== "swap" && !p.mountpoints.length && (
                          <Button variant="ghost" onClick={() => act("mount", p)}>
                            Mount
                          </Button>
                        )}
                        {p.mountpoints.length > 0 && !p.mountpoints.some((m) => m === "/" || m.startsWith("/boot")) && (
                          <Button variant="ghost" onClick={() => act("unmount", p)}>
                            Unmount
                          </Button>
                        )}
                        {external && p.kind === "part" && !p.mountpoints.length && (
                          <Button variant="ghost" className="text-bad" onClick={() => setFormatTarget(p)}>
                            Format…
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Panel>
        );
      })}
      <p className="text-meta text-fg-3">To create, resize or delete partitions on internal disks, use GParted. Deck formats only removable and USB drives, so the system disk cannot be erased by mistake.</p>
      {formatTarget && <FormatDialog target={formatTarget} onClose={() => setFormatTarget(null)} onDone={(m) => { setMsg(m); load(); }} onError={setError} />}
    </div>
  );
}

function SmartView({ s }: { s: Smart }) {
  const rows: [string, React.ReactNode][] = [
    ["Overall assessment", s.passed == null ? "Not reported" : s.passed ? <span className="text-ok">Passed</span> : <span className="text-bad">FAILED: back up this drive now</span>],
    ["Model", s.model],
    ["Serial", s.serial],
    ["Firmware", s.firmware],
    ["Temperature", s.temperature != null ? `${s.temperature} °C` : null],
    ["Power-on time", s.powerOnHours != null ? `${s.powerOnHours.toLocaleString()} h` : null],
    ["Power cycles", s.powerCycles?.toLocaleString() ?? null],
  ];
  if (s.percentageUsed != null) rows.push(["Endurance used", `${s.percentageUsed}% of rated writes`]);
  if (s.availableSpare != null) rows.push(["Available spare", `${s.availableSpare}%`]);
  if (s.mediaErrors != null) rows.push(["Media errors", s.mediaErrors]);
  if (s.reallocatedSectors != null) rows.push(["Reallocated sectors", s.reallocatedSectors]);
  if (s.pendingSectors != null) rows.push(["Pending sectors", s.pendingSectors]);
  if (s.dataWrittenBytes != null) rows.push(["Data written", bytes(s.dataWrittenBytes)]);
  return (
    <div className="mb-4 rounded-md border border-line bg-raised p-3">
      <KV rows={rows.filter(([, v]) => v != null)} />
      {s.messages.map((m) => (
        <p key={m} className="mt-2 text-meta text-fg-3">
          {m}
        </p>
      ))}
    </div>
  );
}

function FormatDialog({ target, onClose, onDone, onError }: { target: BlockDevice; onClose: () => void; onDone: (m: string) => void; onError: (m: string) => void }) {
  const [fs, setFs] = useState<"exfat" | "vfat" | "ext4">("exfat");
  const [label, setLabel] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" className="w-[480px] rounded-lg border border-line-strong bg-surface p-5" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-2 text-title font-semibold">Format {target.path}?</h2>
        <p className="mb-4 text-fg-2">
          Everything on this partition ({bytes(target.size)}
          {target.label ? `, “${target.label}”` : ""}) will be erased. This cannot be undone.
        </p>
        <div className="mb-3 grid grid-cols-2 gap-3">
          <label className="text-meta text-fg-3">
            Filesystem
            <Select
              label="Filesystem"
              value={fs}
              onChange={setFs}
              className="mt-1 w-full text-body text-fg"
              options={[
                { value: "exfat", label: "exFAT", hint: "Linux, Windows and macOS" },
                { value: "vfat", label: "FAT32", hint: "Oldest devices, 4 GB file limit" },
                { value: "ext4", label: "ext4", hint: "Linux only" },
              ]}
            />
          </label>
          <label className="text-meta text-fg-3">
            Label (optional)
            <input value={label} maxLength={11} onChange={(e) => setLabel(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-line-strong bg-raised px-2 text-body text-fg" />
          </label>
        </div>
        <label className="mb-4 block text-meta text-fg-3">
          Type <span className="font-mono text-fg">{target.name}</span> to confirm
          <input value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-line-strong bg-raised px-2 font-mono text-body text-fg" />
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <button
            type="button"
            disabled={typed !== target.name || busy}
            onClick={() => {
              setBusy(true);
              api
                .format(target.path, fs, label)
                .then(() => onDone(`Formatted ${target.path} as ${fs}.`))
                .catch((e) => onError(errorMessage(e)))
                .finally(onClose);
            }}
            className="h-8 rounded-md bg-bad px-3 font-medium text-white disabled:opacity-40"
          >
            {busy ? "Formatting…" : "Erase and format"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function useScan<T>(run: () => Promise<{ items: T; cancelled: boolean }>) {
  const [state, setState] = useState<{ items: T; cancelled: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = () => {
    setBusy(true);
    setError(null);
    run()
      .then(setState)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return { state, setState, busy, error, start };
}

function ScanBar({ places, root, setRoot, busy, onStart, children }: { places: Place[]; root: string; setRoot: (r: string) => void; busy: boolean; onStart: () => void; children?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <RootPicker places={places} value={root} onChange={setRoot} />
      {children}
      {busy ? (
        <Button onClick={() => api.storageCancel()}>Stop</Button>
      ) : (
        <Button variant="primary" onClick={onStart}>
          Scan
        </Button>
      )}
      {busy && <span className="text-fg-3">Scanning… large folders can take a minute.</span>}
    </div>
  );
}

function FileRow({ f, onTrash }: { f: FoundFile; onTrash: (p: string) => void }) {
  const folder = f.path.slice(0, f.path.lastIndexOf("/")) || "/";
  return (
    <tr className="border-t border-line-soft">
      <td className="selectable max-w-0 truncate py-1.5 font-mono text-meta" title={f.path}>
        {f.path}
      </td>
      <td className="w-24 text-right">{bytes(f.size)}</td>
      <td className="w-44 pl-4 text-fg-2">{fmtDate(f.modified)}</td>
      <td className="w-20 text-right whitespace-nowrap">
        <button type="button" title="Open folder" aria-label="Open folder" onClick={() => api.open(folder)} className="inline-grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg">
          <FolderOpen className="size-4" />
        </button>
        <button type="button" title="Move to Trash" aria-label="Move to Trash" onClick={() => onTrash(f.path)} className="inline-grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
          <Trash2 className="size-4" />
        </button>
      </td>
    </tr>
  );
}

function useTrashConfirm(onDone: (path: string) => void) {
  const [path, setPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = path && (
    <ConfirmDialog
      title="Move to Trash?"
      body={<span className="font-mono text-meta break-all">{path}</span>}
      confirm="Move to Trash"
      onClose={() => setPath(null)}
      onConfirm={() =>
        api
          .trash([path])
          .then(() => onDone(path))
          .catch((e) => setError(errorMessage(e)))
      }
    />
  );
  return { ask: setPath, dialog, error };
}

function LargeFiles({ places }: { places: Place[] }) {
  const [root, setRoot] = useState(places[0]?.path ?? "/");
  const [min, setMin] = useState(100);
  const scan = useScan(() => api.largeFiles(root, min * 1024 * 1024));
  const trash = useTrashConfirm((p) => scan.setState((s) => s && { ...s, items: s.items.filter((f) => f.path !== p) }));
  return (
    <div>
      <ScanBar places={places} root={root} setRoot={setRoot} busy={scan.busy} onStart={scan.start}>
        <label className="flex items-center gap-2 text-fg-2">
          at least
          <Select label="Minimum size" value={min} onChange={setMin} options={[10, 50, 100, 500, 1024].map((v) => ({ value: v, label: v >= 1024 ? `${v / 1024} GiB` : `${v} MiB` }))} />
        </label>
      </ScanBar>
      {scan.error && <Notice tone="warn">{scan.error}</Notice>}
      {trash.error && <Notice tone="warn">{trash.error}</Notice>}
      {scan.state && (
        <>
          <p className="num mb-2 text-fg-3">
            {scan.state.items.length} files, {bytes(scan.state.items.reduce((s, f) => s + f.size, 0))} in total{scan.state.cancelled && " (stopped early)"}. Largest 300 shown.
          </p>
          <table className="num w-full">
            <tbody>
              {scan.state.items.map((f) => (
                <FileRow key={f.path} f={f} onTrash={trash.ask} />
              ))}
            </tbody>
          </table>
        </>
      )}
      {trash.dialog}
    </div>
  );
}

function Duplicates({ places }: { places: Place[] }) {
  const [root, setRoot] = useState(places[0]?.path ?? "/");
  const scan = useScan(() => api.duplicates(root, 1024 * 1024));
  const trash = useTrashConfirm((p) =>
    scan.setState((s) => s && { ...s, items: s.items.map((g) => ({ ...g, files: g.files.filter((f) => f.path !== p) })).filter((g) => g.files.length > 1) }),
  );
  const wasted = (g: DuplicateGroup) => g.size * (g.files.length - 1);
  return (
    <div>
      <ScanBar places={places} root={root} setRoot={setRoot} busy={scan.busy} onStart={scan.start}>
        <span className="text-meta text-fg-3">Files of 1 MiB or more with identical content (SHA-256).</span>
      </ScanBar>
      {scan.error && <Notice tone="warn">{scan.error}</Notice>}
      {trash.error && <Notice tone="warn">{trash.error}</Notice>}
      {scan.state && (
        <>
          <p className="num mb-3 text-fg-3">
            {scan.state.items.length} groups of identical files. Removing all but one copy would free {bytes(scan.state.items.reduce((s, g) => s + wasted(g), 0))}
            {scan.state.cancelled && " (stopped early)"}.
          </p>
          <div className="space-y-3">
            {scan.state.items.map((g) => (
              <Panel key={g.hash} title={`${g.files.length} copies of ${bytes(g.size)}`} meta={`${bytes(wasted(g))} reclaimable · sha256 ${g.hash.slice(0, 12)}…`}>
                <table className="num w-full">
                  <tbody>
                    {g.files.map((f) => (
                      <FileRow key={f.path} f={f} onTrash={trash.ask} />
                    ))}
                  </tbody>
                </table>
              </Panel>
            ))}
          </div>
        </>
      )}
      {trash.dialog}
    </div>
  );
}

function EmptyFolders({ places }: { places: Place[] }) {
  const [root, setRoot] = useState(places[0]?.path ?? "/");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const scan = useScan(() => api.emptyFolders(root));
  return (
    <div>
      <ScanBar places={places} root={root} setRoot={setRoot} busy={scan.busy} onStart={() => { setSel(new Set()); scan.start(); }}>
        <Button disabled={!sel.size} onClick={() => setConfirm(true)}>
          Remove {sel.size || ""} selected
        </Button>
      </ScanBar>
      {msg && <Notice>{msg}</Notice>}
      {scan.error && <Notice tone="warn">{scan.error}</Notice>}
      {scan.state && (
        <>
          <p className="mb-2 text-fg-3">
            {scan.state.items.length} empty folders. Some programs create empty folders on purpose (for example under ~/.config); review before removing.
          </p>
          <ul className="space-y-0.5 font-mono text-meta">
            {scan.state.items.map((p) => (
              <li key={p}>
                <label className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-hover">
                  <input
                    type="checkbox"
                    checked={sel.has(p)}
                    onChange={() => {
                      const n = new Set(sel);
                      if (n.has(p)) n.delete(p);
                      else n.add(p);
                      setSel(n);
                    }}
                  />
                  <span className="selectable break-all">{p}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Remove ${sel.size} empty folders?`}
          body="Only folders that are still empty are removed."
          confirm="Remove"
          onClose={() => setConfirm(false)}
          onConfirm={() =>
            api
              .removeEmpty([...sel])
              .then((n) => {
                setMsg(`Removed ${n} folders.`);
                scan.setState((s) => s && { ...s, items: s.items.filter((p) => !sel.has(p)) });
                setSel(new Set());
              })
              .catch((e) => setMsg(errorMessage(e)))
          }
        />
      )}
    </div>
  );
}

function BenchmarkTab() {
  const [mounts, setMounts] = useState<BlockDevice[]>([]);
  const [dir, setDir] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Benchmark[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [home, setHome] = useState("");
  useEffect(() => {
    api.places().then((p) => {
      setHome(p[0]?.path ?? "/");
      setDir((d) => d || p[0]?.path || "/");
    });
    api.drives().then((d) => setMounts(d.flatMap((x) => [x, ...x.children]).filter((x) => x.mountpoints.length && !x.readOnly)));
  }, []);
  const options = [home, ...mounts.flatMap((m) => m.mountpoints).filter((m) => m !== "/" && !m.startsWith("/boot"))].filter(Boolean);
  return (
    <div className="max-w-3xl">
      <p className="mb-3 text-fg-2">Writes a 256 MiB test file with fsync, reads it back after dropping it from the page cache, then deletes it. Needs 512 MiB free.</p>
      <div className="mb-4 flex items-center gap-2">
        <Select label="Where to test" value={dir || null} onChange={setDir} options={[...new Set(options)].map((o) => ({ value: o, label: o }))} className="min-w-52 font-mono" />
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            api
              .benchmark(dir)
              .then((r) => setRes((x) => [r, ...x]))
              .catch((e) => setError(errorMessage(e)))
              .finally(() => setBusy(false));
          }}
        >
          <Gauge /> {busy ? "Testing…" : "Run benchmark"}
        </Button>
      </div>
      {error && <Notice tone="warn">{error}</Notice>}
      {res.map((r, i) => (
        <Panel key={i} title={r.directory} className={cx("mb-3")}>
          <KV
            rows={[
              ["Sequential write", rate(r.writeBps)],
              ["Sequential read", `${rate(r.readBps)}${r.readCached ? " (may include cached data)" : ""}`],
              ["Test size", bytes(r.size)],
            ]}
          />
        </Panel>
      ))}
    </div>
  );
}
