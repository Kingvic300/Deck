import { useState } from "react";
import { Pencil, Play, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { fmtDate, timeAgo } from "../../utils/format";
import type { AutoAction, Rule, Trigger } from "../../types/system";

export function describeTrigger(t: Trigger): string {
  switch (t.kind) {
    case "storageBelow":
      return `Free space on ${t.mount} drops below ${t.percent}%`;
    case "cpuTempAbove":
      return `CPU temperature goes above ${t.celsius} °C`;
    case "cpuAbove":
      return `CPU stays above ${t.percent}% for ${t.minutes} min`;
    case "memoryAbove":
      return `Memory use goes above ${t.percent}%`;
    case "serviceFailed":
      return t.unit ? `Service ${t.unit} fails` : "Any service fails";
    case "driveRemoved":
      return "A removable drive disconnects";
    case "processMissing":
      return `Process “${t.name}” is not running`;
    case "interval":
      return `Every ${t.minutes} minutes`;
    case "daily":
      return `Every day at ${t.time}`;
    case "batteryBelow":
      return `Battery drops below ${t.percent}% on battery power`;
  }
}

export function describeAction(a: AutoAction): string {
  switch (a.kind) {
    case "notify":
      return a.message ? `Notify: ${a.message}` : "Show a notification";
    case "runBackup":
      return `Run backup job #${a.jobId}`;
    case "runCommand":
      return `Run ${a.command}`;
    case "writeReport":
      return "Save a system report to ~/Documents/Deck reports";
    case "clearCache":
      return `Clear the ${a.category} cache`;
    case "syncFolder":
      return `Sync ${a.source} → ${a.destination}`;
  }
}

const TRIGGERS: { value: Trigger["kind"]; label: string; make: () => Trigger }[] = [
  { value: "storageBelow", label: "Low disk space", make: () => ({ kind: "storageBelow", mount: "/", percent: 10 }) },
  { value: "cpuTempAbove", label: "CPU temperature", make: () => ({ kind: "cpuTempAbove", celsius: 85 }) },
  { value: "cpuAbove", label: "Sustained CPU use", make: () => ({ kind: "cpuAbove", percent: 90, minutes: 5 }) },
  { value: "memoryAbove", label: "Memory use", make: () => ({ kind: "memoryAbove", percent: 90 }) },
  { value: "batteryBelow", label: "Low battery", make: () => ({ kind: "batteryBelow", percent: 15 }) },
  { value: "serviceFailed", label: "Service failure", make: () => ({ kind: "serviceFailed", unit: null }) },
  { value: "driveRemoved", label: "Drive disconnected", make: () => ({ kind: "driveRemoved" }) },
  { value: "processMissing", label: "Process stopped", make: () => ({ kind: "processMissing", name: "" }) },
  { value: "interval", label: "Every few minutes", make: () => ({ kind: "interval", minutes: 60 }) },
  { value: "daily", label: "Every day", make: () => ({ kind: "daily", time: "09:00" }) },
];
const ACTIONS: { value: AutoAction["kind"]; label: string; make: () => AutoAction }[] = [
  { value: "notify", label: "Show a notification", make: () => ({ kind: "notify", message: "" }) },
  { value: "runBackup", label: "Run a backup", make: () => ({ kind: "runBackup", jobId: 0 }) },
  { value: "writeReport", label: "Save a system report", make: () => ({ kind: "writeReport" }) },
  { value: "clearCache", label: "Clear a cache", make: () => ({ kind: "clearCache", category: "thumbnails" }) },
  { value: "syncFolder", label: "Sync a folder", make: () => ({ kind: "syncFolder", source: "", destination: "" }) },
  { value: "runCommand", label: "Run a command", make: () => ({ kind: "runCommand", command: "" }) },
];

export default function Automation() {
  const { data, error, refresh } = usePoll(api.rules, { interval: 15000 });
  const [edit, setEdit] = useState<Rule | null>(null);
  const [del, setDel] = useState<Rule | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  const [rules, runs] = data;
  const save = (r: Rule) =>
    api
      .saveRule(r)
      .then(() => {
        setEdit(null);
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Automation"
        subtitle="When something happens, do something. Rules run while Deck is open, are checked every 30 seconds, and every run is recorded below."
        actions={
          <Button variant="primary" onClick={() => setEdit({ id: 0, name: "", enabled: true, trigger: TRIGGERS[0].make(), action: ACTIONS[0].make(), cooldownMinutes: 60, lastRun: null })}>
            <Plus /> New rule
          </Button>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="Rules" meta={`${rules.filter((r) => r.enabled).length} of ${rules.length} enabled`}>
        {rules.length === 0 ? (
          <Empty>No rules.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center gap-4 py-2.5">
                <Toggle label={`${r.enabled ? "Disable" : "Enable"} ${r.name}`} checked={r.enabled} onChange={(v) => save({ ...r, enabled: v })} />
                <div className={cx("min-w-0 flex-1", !r.enabled && "opacity-60")}>
                  <div className="font-medium">{r.name}</div>
                  <div className="text-meta text-fg-2">
                    <span className="text-fg-3">When </span>
                    {describeTrigger(r.trigger).replace(/^./, (c) => c.toLowerCase())}
                    <span className="text-fg-3"> → </span>
                    {describeAction(r.action)}
                  </div>
                  <div className="text-meta text-fg-3">
                    {r.lastRun ? `Last ran ${timeAgo(r.lastRun)}` : "Never ran"} · at most every {r.cooldownMinutes} min
                  </div>
                </div>
                <Button variant="ghost" title="Run the action now" onClick={() => api.runRule(r.id).then((t) => { setMsg({ tone: "info", text: `${r.name}: ${t}` }); refresh(); }).catch((e) => { setMsg({ tone: "warn", text: errorMessage(e) }); refresh(); })}>
                  <Play />
                </Button>
                <Button variant="ghost" title="Edit" onClick={() => setEdit(r)}>
                  <Pencil />
                </Button>
                <Button variant="ghost" title="Delete" onClick={() => setDel(r)}>
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Execution history">
        {runs.length === 0 ? (
          <Empty>No rule has run yet.</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {runs.map((x) => (
                <tr key={x.id} className="border-t border-line-soft first:border-0">
                  <td className="num w-44 py-1.5 text-meta text-fg-3">{fmtDate(x.at)}</td>
                  <td className={cx("w-16 text-meta font-medium", x.status === "ok" ? "text-ok" : "text-bad")}>{x.status}</td>
                  <td className="w-56 truncate">{rules.find((r) => r.id === x.ruleId)?.name ?? `rule ${x.ruleId}`}</td>
                  <td className="selectable max-w-0 truncate font-mono text-meta text-fg-2" title={x.detail}>
                    {x.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {edit && <RuleEditor rule={edit} onClose={() => setEdit(null)} onSave={save} />}
      {del && <ConfirmDialog title={`Delete “${del.name}”?`} body="The rule stops running. Its history is kept." confirm="Delete" danger onClose={() => setDel(null)} onConfirm={() => api.deleteRule(del.id).then(refresh)} />}
    </div>
  );
}

function RuleEditor({ rule, onClose, onSave }: { rule: Rule; onClose: () => void; onSave: (r: Rule) => void }) {
  const [r, setR] = useState<Rule>(rule);
  const m = useMetrics();
  const backups = usePoll(api.backupOverview, { interval: null });
  const field = "mt-1 block h-8 w-full rounded-md border border-line-strong bg-raised px-2 text-body text-fg focus-visible:border-accent focus-visible:outline-none";
  const t = r.trigger;
  const a = r.action;
  const setT = (x: Partial<Trigger>) => setR({ ...r, trigger: { ...t, ...x } as Trigger });
  const setA = (x: Partial<AutoAction>) => setR({ ...r, action: { ...a, ...x } as AutoAction });
  const num = (v: string) => Math.max(0, Number(v) || 0);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-6" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" className="w-[580px] max-w-full rounded-lg border border-line-strong bg-surface p-5" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="mb-4 text-title font-semibold">{rule.id ? "Edit rule" : "New rule"}</h2>
        <label className="mb-3 block text-meta text-fg-3">
          Name
          <input value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} className={field} />
        </label>
        <div className="mb-3 rounded-md border border-line p-3">
          <div className="mb-2 text-meta font-medium text-fg-2">When</div>
          <Select label="Trigger" value={t.kind} onChange={(k) => setR({ ...r, trigger: TRIGGERS.find((x) => x.value === k)!.make() })} options={TRIGGERS.map((x) => ({ value: x.value, label: x.label }))} className="w-full" />
          <div className="mt-2 grid grid-cols-2 gap-2 text-meta text-fg-3">
            {t.kind === "storageBelow" && (
              <>
                <label>
                  Drive
                  <div className="mt-1">
                    <Select label="Mount point" value={t.mount} onChange={(v) => setT({ mount: v })} className="w-full" options={(m?.mounts ?? [{ mountPoint: "/" }]).map((d) => ({ value: d.mountPoint, label: d.mountPoint }))} />
                  </div>
                </label>
                <label>
                  Below (% free)
                  <input type="number" value={t.percent} onChange={(e) => setT({ percent: num(e.target.value) })} className={field} />
                </label>
              </>
            )}
            {t.kind === "cpuTempAbove" && (
              <label>
                Above (°C)
                <input type="number" value={t.celsius} onChange={(e) => setT({ celsius: num(e.target.value) })} className={field} />
              </label>
            )}
            {t.kind === "cpuAbove" && (
              <>
                <label>
                  Above (%)
                  <input type="number" value={t.percent} onChange={(e) => setT({ percent: num(e.target.value) })} className={field} />
                </label>
                <label>
                  For (minutes)
                  <input type="number" value={t.minutes} onChange={(e) => setT({ minutes: Math.max(1, num(e.target.value)) })} className={field} />
                </label>
              </>
            )}
            {(t.kind === "memoryAbove" || t.kind === "batteryBelow") && (
              <label>
                {t.kind === "memoryAbove" ? "Above (%)" : "Below (%)"}
                <input type="number" value={t.percent} onChange={(e) => setT({ percent: num(e.target.value) })} className={field} />
              </label>
            )}
            {t.kind === "serviceFailed" && (
              <label className="col-span-2">
                Service (empty for any)
                <input value={t.unit ?? ""} onChange={(e) => setT({ unit: e.target.value || null })} placeholder="nginx.service" className={cx(field, "font-mono")} />
              </label>
            )}
            {t.kind === "processMissing" && (
              <label className="col-span-2">
                Process name (as shown in Processes)
                <input value={t.name} onChange={(e) => setT({ name: e.target.value })} placeholder="syncthing" className={cx(field, "font-mono")} />
              </label>
            )}
            {t.kind === "interval" && (
              <label>
                Every (minutes)
                <input type="number" value={t.minutes} onChange={(e) => setT({ minutes: Math.max(1, num(e.target.value)) })} className={field} />
              </label>
            )}
            {t.kind === "daily" && (
              <label>
                At
                <input type="time" value={t.time} onChange={(e) => setT({ time: e.target.value })} className={field} />
              </label>
            )}
          </div>
        </div>
        <div className="mb-3 rounded-md border border-line p-3">
          <div className="mb-2 text-meta font-medium text-fg-2">Do</div>
          <Select label="Action" value={a.kind} onChange={(k) => setR({ ...r, action: ACTIONS.find((x) => x.value === k)!.make() })} options={ACTIONS.map((x) => ({ value: x.value, label: x.label }))} className="w-full" />
          <div className="mt-2 text-meta text-fg-3">
            {a.kind === "notify" && (
              <label>
                Message (optional)
                <input value={a.message} onChange={(e) => setA({ message: e.target.value })} className={field} />
              </label>
            )}
            {a.kind === "runBackup" && (
              <div className="mt-1">
                <Select label="Backup job" value={a.jobId || null} placeholder="Choose a backup job" onChange={(v) => setA({ jobId: v })} className="w-full" options={(backups.data?.[1] ?? []).map((j) => ({ value: j.id, label: j.name, hint: j.keyring ? undefined : "needs a remembered password" }))} />
              </div>
            )}
            {a.kind === "clearCache" && (
              <div className="mt-1">
                <Select label="Cache" value={a.category} onChange={(v) => setA({ category: v })} className="w-full" options={[{ value: "thumbnails", label: "Thumbnail cache" }, { value: "app-cache", label: "Application caches" }, { value: "browsers", label: "Browser caches" }]} />
              </div>
            )}
            {a.kind === "syncFolder" && (
              <div className="grid grid-cols-2 gap-2">
                <label>
                  From
                  <input value={a.source} onChange={(e) => setA({ source: e.target.value })} placeholder="/home/you/Documents" className={cx(field, "font-mono")} />
                </label>
                <label>
                  To
                  <input value={a.destination} onChange={(e) => setA({ destination: e.target.value })} placeholder="/media/you/USB/Documents" className={cx(field, "font-mono")} />
                </label>
                <p className="col-span-2">Copies new and changed files with rsync. Files are never deleted from the destination.</p>
              </div>
            )}
            {a.kind === "runCommand" && (
              <label>
                Command (run directly, not through a shell)
                <input value={a.command} onChange={(e) => setA({ command: e.target.value })} placeholder="flatpak update -y" className={cx(field, "font-mono")} />
              </label>
            )}
          </div>
        </div>
        <label className="flex items-center gap-2 text-meta text-fg-3">
          Run at most every
          <input type="number" value={r.cooldownMinutes} onChange={(e) => setR({ ...r, cooldownMinutes: num(e.target.value) })} className="h-8 w-20 rounded-md border border-line-strong bg-raised px-2 text-body text-fg" />
          minutes while the condition lasts
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!r.name.trim()} onClick={() => onSave(r)}>
            Save rule
          </Button>
        </div>
      </div>
    </div>
  );
}
