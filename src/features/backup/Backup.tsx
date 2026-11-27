import { useState } from "react";
import { Archive, CheckCircle2, CircleDashed, History, Pencil, Play, Plus, RotateCcw, ShieldCheck, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { ConfirmDialog, PromptDialog } from "../../components/dialog";
import { fmtDate, timeAgo } from "../../utils/format";
import type { BackupJob, Snapshot } from "../../types/system";

const PRESETS: { label: string; paths: string[] }[] = [
  { label: "Documents and pictures", paths: ["~/Documents", "~/Pictures"] },
  { label: "App settings", paths: ["~/.config", "~/.local/share/keyrings"] },
  { label: "SSH and Git", paths: ["~/.ssh", "~/.gitconfig"] },
  { label: "Shell and dev tools", paths: ["~/.bashrc", "~/.zshrc", "~/.profile", "~/.npmrc", "~/.cargo/config.toml"] },
];

type Action = "init" | "backup" | "list" | "check" | "prune" | "restore";
type Pending = { job: BackupJob; action: Action; extra?: string } | null;

export default function Backup() {
  const { data, error, refresh } = usePoll(api.backupOverview, { interval: 15000 });
  const [editing, setEditing] = useState<BackupJob | "new" | null>(null);
  const [ask, setAsk] = useState<Pending>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [snaps, setSnaps] = useState<{ job: BackupJob; list: Snapshot[] } | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; body: string; run: () => void } | null>(null);
  const [home, setHome] = useState("");
  usePoll(() => api.places().then((p) => setHome(p[0]?.path ?? "")), { interval: null });

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  const [tools, jobs, runs] = data;

  const run = (job: BackupJob, action: Action, password: string | null, extra?: string) => {
    setBusy(`${job.id}${action}`);
    setMsg({ tone: "info", text: `${job.name}: ${action === "backup" ? "backing up" : action === "check" ? "verifying" : action === "restore" ? "restoring" : action}…` });
    api
      .backupRun(job.id, action, password, extra)
      .then((r) => {
        if (action === "list") {
          setSnaps({ job, list: r.snapshots ?? [] });
          setMsg(null);
        } else setMsg({ tone: "info", text: `${job.name}: ${action} finished.\n${r.summary}` });
        refresh();
      })
      .catch((e) => {
        const t = errorMessage(e);
        if (t.includes("password is needed")) setAsk({ job, action, extra });
        else setMsg({ tone: "warn", text: `${job.name}: ${t}` });
      })
      .finally(() => setBusy(null));
  };
  const start = (job: BackupJob, action: Action, extra?: string) => (job.keyring ? run(job, action, null, extra) : setAsk({ job, action, extra }));
  const installed = (t: "restic" | "borg") => !!tools[t];

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Backup and Recovery"
        subtitle="Encrypted, deduplicated backups with restic or BorgBackup, and system snapshots with Timeshift."
        actions={
          <Button variant="primary" disabled={!tools.restic && !tools.borg} onClick={() => setEditing("new")}>
            <Plus /> New backup
          </Button>
        }
      />
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-meta">
        {(
          [
            ["restic", tools.restic, "sudo apt install restic"],
            ["BorgBackup", tools.borg, "sudo apt install borgbackup"],
            ["Timeshift", tools.timeshift, "sudo apt install timeshift"],
            ["Keyring (secret-tool)", tools.secretTool ? "available" : null, "sudo apt install libsecret-tools"],
          ] as const
        ).map(([n, v, hint]) => (
          <span key={n} className="flex items-center gap-1.5">
            {v ? <CheckCircle2 className="size-3.5 text-ok" /> : <CircleDashed className="size-3.5 text-fg-3" />}
            <span className={v ? "text-fg-2" : "text-fg-3"}>{n}</span>
            {!v && <code className="selectable font-mono text-fg-3">{hint}</code>}
          </span>
        ))}
      </div>
      {!tools.restic && !tools.borg && <Notice>Install restic or BorgBackup to create file backups. Deck uses them as the backup engine; it does not invent its own format, so your backups stay readable without Deck.</Notice>}
      {msg && <Notice tone={msg.tone}><span className="whitespace-pre-wrap">{msg.text}</span></Notice>}

      <Panel title="Backups">
        {jobs.length === 0 ? (
          <Empty>No backups yet.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {jobs.map((j) => (
              <li key={j.id} className="flex items-start gap-4 py-3">
                <Archive className="mt-0.5 size-4 shrink-0 text-fg-3" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium">{j.name}</span>
                    <span className="text-meta text-fg-3">
                      {j.tool} · {j.schedule === "manual" ? "manual" : `${j.schedule}${j.keyring ? "" : " (needs remembered password)"}`}
                    </span>
                  </div>
                  <div className="truncate font-mono text-meta text-fg-3">
                    {j.sources.map((s) => s.replace(home, "~")).join(", ")} → {j.repository}
                  </div>
                  <div className={cx("text-meta", j.lastStatus === "failed" ? "text-bad" : j.lastStatus === "warning" ? "text-warn" : "text-fg-2")}>
                    {j.lastRun ? `Last backup ${timeAgo(j.lastRun)} · ${j.lastStatus}` : "Never backed up"}
                  </div>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button disabled={busy !== null || !installed(j.tool)} onClick={() => start(j, "backup")}>
                    <Play /> {busy === `${j.id}backup` ? "Backing up…" : "Back up now"}
                  </Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => start(j, "list")} title="Snapshots and restore">
                    <History />
                  </Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => start(j, "check")} title="Verify the repository">
                    <ShieldCheck />
                  </Button>
                  <Button variant="ghost" onClick={() => setEditing(j)} title="Edit">
                    <Pencil />
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirm({ title: `Delete the backup job “${j.name}”?`, body: "Only Deck’s job settings are removed. The repository and its snapshots stay on disk.", run: () => api.backupDelete(j.id).then(refresh) })} title="Delete job">
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {snaps && (
        <Panel
          title={`Snapshots of “${snaps.job.name}”`}
          meta={`${snaps.list.length} kept · policy ${snaps.job.keepDaily} daily, ${snaps.job.keepWeekly} weekly, ${snaps.job.keepMonthly} monthly`}
          actions={
            <>
              <Button className="h-7" onClick={() => setConfirm({ title: "Apply the retention policy?", body: `Snapshots beyond ${snaps.job.keepDaily} daily, ${snaps.job.keepWeekly} weekly and ${snaps.job.keepMonthly} monthly are deleted from the repository.`, run: () => start(snaps.job, "prune") })}>
                Prune old snapshots
              </Button>
              <button type="button" aria-label="Close" onClick={() => setSnaps(null)} className="text-fg-3 hover:text-fg">
                <X className="size-4" />
              </button>
            </>
          }
        >
          {snaps.list.length === 0 ? (
            <Empty>No snapshots in this repository yet.</Empty>
          ) : (
            <table className="w-full">
              <tbody>
                {snaps.list
                  .slice()
                  .reverse()
                  .map((s) => (
                    <tr key={s.id} className="border-t border-line-soft first:border-0">
                      <td className="py-1.5 font-mono text-meta">{s.id}</td>
                      <td className="text-fg-2">{fmtDate(Date.parse(s.time))}</td>
                      <td className="truncate font-mono text-meta text-fg-3">{s.paths.join(", ")}</td>
                      <td className="text-right">
                        <Button variant="ghost" onClick={() => setConfirm({ title: `Restore snapshot ${s.id}?`, body: "Files are restored into a new folder in Downloads. Nothing existing is overwritten.", run: () => start(snaps.job, "restore", s.id) })}>
                          <RotateCcw /> Restore
                        </Button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}

      <Timeshift installed={!!tools.timeshift} onMsg={setMsg} />

      <Panel title="History" meta="every backup, verification, prune and restore">
        {runs.length === 0 ? (
          <Empty>Nothing has run yet.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {runs.map((r) => (
              <li key={r.id}>
                <details>
                  <summary className="flex cursor-default items-center gap-3 py-1.5">
                    <span className={cx("w-16 text-meta font-medium", r.status === "success" ? "text-ok" : r.status === "failed" ? "text-bad" : r.status === "running" ? "text-accent" : "text-warn")}>{r.status}</span>
                    <span className="w-20 text-meta">{r.action}</span>
                    <span className="flex-1 truncate">{jobs.find((j) => j.id === r.jobId)?.name ?? `job ${r.jobId}`}</span>
                    <span className="num text-meta text-fg-3">{fmtDate(r.started)}</span>
                  </summary>
                  <pre className="selectable mb-2 max-h-60 overflow-auto rounded border border-line bg-raised p-2 font-mono text-meta whitespace-pre-wrap text-fg-2">{r.output || "No output."}</pre>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editing && <JobEditor job={editing === "new" ? null : editing} tools={tools} home={home} onClose={() => setEditing(null)} onSaved={(id, init, pw) => {
            setEditing(null);
            refresh();
            if (init)
              api
                .backupRun(id, "init", pw)
                .then(() => setMsg({ tone: "info", text: "Repository created. You can back up now." }))
                .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));
          }} />}
      {ask && (
        <PromptDialog
          title={`Password for “${ask.job.name}”`}
          label="Repository password (used for this run only)"
          confirm="Continue"
          secret
          onClose={() => setAsk(null)}
          onSubmit={async (pw) => {
            const p = ask;
            setAsk(null);
            run(p.job, p.action, pw, p.extra);
          }}
        />
      )}
      {confirm && <ConfirmDialog title={confirm.title} body={confirm.body} confirm="Continue" onClose={() => setConfirm(null)} onConfirm={confirm.run} />}
    </div>
  );
}

function JobEditor({ job, tools, home, onClose, onSaved }: { job: BackupJob | null; tools: { restic: string | null; borg: string | null; secretTool: boolean }; home: string; onClose: () => void; onSaved: (id: number, init: boolean, password: string | null) => void }) {
  const m = useMetrics();
  const [j, setJ] = useState<BackupJob>(
    job ?? { id: 0, name: "", tool: tools.restic ? "restic" : "borg", repository: "", sources: [], excludes: ["*.tmp", "node_modules", ".cache"], schedule: "manual", keepDaily: 7, keepWeekly: 4, keepMonthly: 6, lastRun: null, lastStatus: null, keyring: false },
  );
  const [source, setSource] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(job?.keyring ?? false);
  const [init, setInit] = useState(!job);
  const [error, setError] = useState<string | null>(null);
  const expand = (p: string) => p.replace(/^~/, home);
  const set = <K extends keyof BackupJob>(k: K, v: BackupJob[K]) => setJ((x) => ({ ...x, [k]: v }));
  const drives = (m?.mounts ?? []).filter((d) => d.removable || d.mountPoint.startsWith("/media") || d.mountPoint.startsWith("/mnt"));
  const field = "mt-1 block h-8 w-full rounded-md border border-line-strong bg-raised px-2 text-body text-fg focus-visible:border-accent focus-visible:outline-none";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/50 p-6" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" className="w-[640px] max-w-full rounded-lg border border-line-strong bg-surface p-5" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-4 text-title font-semibold">{job ? "Edit backup" : "New backup"}</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-meta text-fg-3">
            Name
            <input value={j.name} onChange={(e) => set("name", e.target.value)} placeholder="Documents to USB drive" className={field} />
          </label>
          <label className="text-meta text-fg-3">
            Engine
            <div className="mt-1">
              <Select label="Engine" value={j.tool} onChange={(v) => set("tool", v)} className="w-full" options={[{ value: "restic" as const, label: "restic", hint: tools.restic ? "installed" : "not installed" }, { value: "borg" as const, label: "BorgBackup", hint: tools.borg ? "installed" : "not installed" }]} />
            </div>
          </label>
          <label className="col-span-2 text-meta text-fg-3">
            Repository folder (where backups are stored)
            <input value={j.repository} onChange={(e) => set("repository", e.target.value)} placeholder="/media/you/USB/deck-backup" className={cx(field, "font-mono")} />
            {drives.length > 0 && (
              <span className="mt-1 flex flex-wrap gap-1.5">
                {drives.map((d) => (
                  <button key={d.mountPoint} type="button" onClick={() => set("repository", `${d.mountPoint}/deck-backup`)} className="rounded border border-line px-1.5 py-0.5 font-mono text-fg-2 hover:bg-hover">
                    {d.mountPoint}
                  </button>
                ))}
              </span>
            )}
          </label>
          <div className="col-span-2 text-meta text-fg-3">
            What to back up
            <ul className="mt-1 space-y-1">
              {j.sources.map((s) => (
                <li key={s} className="flex items-center gap-2 rounded bg-raised px-2 py-1 font-mono text-fg">
                  <span className="flex-1 truncate">{s.replace(home, "~")}</span>
                  <button type="button" aria-label={`Remove ${s}`} onClick={() => set("sources", j.sources.filter((x) => x !== s))} className="text-fg-3 hover:text-bad">
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-1.5 flex gap-2">
              <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="~/Projects" className={cx(field, "mt-0 font-mono")} />
              <Button disabled={!source.trim()} onClick={() => { set("sources", [...new Set([...j.sources, expand(source.trim())])]); setSource(""); }}>
                Add
              </Button>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button key={p.label} type="button" onClick={() => set("sources", [...new Set([...j.sources, ...p.paths.map(expand)])])} className="rounded border border-line px-1.5 py-0.5 text-fg-2 hover:bg-hover">
                  + {p.label}
                </button>
              ))}
            </div>
          </div>
          <label className="col-span-2 text-meta text-fg-3">
            Exclude (comma separated patterns)
            <input value={j.excludes.join(", ")} onChange={(e) => set("excludes", e.target.value.split(",").map((x) => x.trim()).filter(Boolean))} className={cx(field, "font-mono")} />
          </label>
          <label className="text-meta text-fg-3">
            Schedule
            <div className="mt-1">
              <Select label="Schedule" value={j.schedule} onChange={(v) => set("schedule", v)} className="w-full" options={[{ value: "manual" as const, label: "Only when I click Back up" }, { value: "daily" as const, label: "Daily", hint: "while Deck is running" }, { value: "weekly" as const, label: "Weekly", hint: "while Deck is running" }]} />
            </div>
          </label>
          <div className="text-meta text-fg-3">
            Keep snapshots
            <div className="mt-1 flex items-center gap-2 text-fg-2">
              {(["keepDaily", "keepWeekly", "keepMonthly"] as const).map((k) => (
                <label key={k} className="flex items-center gap-1">
                  <input type="number" min={0} max={365} value={j[k]} onChange={(e) => set(k, Math.max(0, Number(e.target.value)))} className="h-8 w-14 rounded-md border border-line-strong bg-raised px-1.5 text-fg" />
                  {k.replace("keep", "").toLowerCase()}
                </label>
              ))}
            </div>
          </div>
          <label className="text-meta text-fg-3">
            Repository password{job ? " (leave empty to keep)" : ""}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className={field} />
          </label>
          <div className="space-y-2 pt-5 text-meta">
            <label className="flex items-center gap-2 text-fg-2">
              <Toggle label="Remember in keyring" checked={remember} onChange={setRemember} />
              Remember in the keyring {!tools.secretTool && <span className="text-fg-3">(needs libsecret-tools)</span>}
            </label>
            {!job && (
              <label className="flex items-center gap-2 text-fg-2">
                <Toggle label="Create the repository" checked={init} onChange={setInit} /> Create a new repository there
              </label>
            )}
          </div>
        </div>
        <p className="mt-3 text-meta text-fg-3">Scheduled backups run only with a remembered password. Without the password, the backups cannot be read by anyone, including you: keep it somewhere safe.</p>
        {error && <p className="mt-2 text-meta text-bad">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!j.name.trim() || !j.repository.trim() || !j.sources.length || (!job && !password)}
            onClick={() =>
              api
                .backupSave({ ...j, repository: expand(j.repository.trim()) }, password || null, remember)
                .then((id) => onSaved(id, init && !job, password || null))
                .catch((e) => setError(errorMessage(e)))
            }
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}

function Timeshift({ installed, onMsg }: { installed: boolean; onMsg: (m: { tone: "info" | "warn"; text: string }) => void }) {
  const [list, setList] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<string | null>(null);
  const names = (list ?? "").split("\n").map((l) => l.match(/^\s*\d+\s+>\s+(\S+)\s+(.*)$/)).filter((x): x is RegExpMatchArray => !!x).map((m) => ({ name: m[1], rest: m[2].trim() }));
  const load = () =>
    api
      .timeshiftList()
      .then(setList)
      .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }));
  if (!installed)
    return (
      <Panel title="System snapshots (Timeshift)">
        <Empty>Timeshift is not installed. It snapshots the system files so a broken update can be rolled back. Install with `sudo apt install timeshift`.</Empty>
      </Panel>
    );
  return (
    <Panel
      title="System snapshots (Timeshift)"
      actions={
        <>
          <Button className="h-7" disabled={busy} onClick={load}>
            Show snapshots
          </Button>
          <Button
            className="h-7"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onMsg({ tone: "info", text: "Creating a system snapshot. This can take several minutes…" });
              api
                .timeshiftAction("create", "Created with Deck")
                .then(() => {
                  onMsg({ tone: "info", text: "Snapshot created." });
                  load();
                })
                .catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))
                .finally(() => setBusy(false));
            }}
          >
            <Plus /> Create snapshot
          </Button>
        </>
      }
    >
      {list == null ? (
        <Empty>Listing snapshots needs administrator rights.</Empty>
      ) : names.length === 0 ? (
        <pre className="font-mono text-meta whitespace-pre-wrap text-fg-2">{list}</pre>
      ) : (
        <ul className="divide-y divide-line-soft">
          {names.map((s) => (
            <li key={s.name} className="flex items-center gap-3 py-1.5">
              <span className="font-mono text-meta">{s.name}</span>
              <span className="flex-1 truncate text-meta text-fg-3">{s.rest}</span>
              <Button variant="ghost" onClick={() => setDel(s.name)}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-meta text-fg-3">To restore a system snapshot, open the Timeshift app: restoring replaces system files and needs a reboot.</p>
      {del && <ConfirmDialog title={`Delete snapshot ${del}?`} body="The snapshot is removed permanently." confirm="Delete" danger onClose={() => setDel(null)} onConfirm={() => api.timeshiftAction("delete", del).then(load).catch((e) => onMsg({ tone: "warn", text: errorMessage(e) }))} />}
    </Panel>
  );
}
