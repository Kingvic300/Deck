// Folder rules: what to do with files that match, with a preview of every file before it runs.
import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { open as pickFolder } from "@tauri-apps/plugin-dialog";
import { files, type Condition, type FolderRule, type Planned, type RuleAction } from "../../services/files";
import { errorMessage } from "../../services/api";
import { Button, cx, Toggle } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { Select } from "../../components/Select";
import { bytes } from "../../utils/format";
import { capital, TAGS } from "./locations";
import { field } from "./Dialogs";
import { baseName } from "./tabs";

const KINDS: { value: Condition["kind"]; label: string; words: boolean; hint: string }[] = [
  { value: "extension", label: "Type is", words: true, hint: "pdf, docx" },
  { value: "nameContains", label: "Name contains", words: true, hint: "invoice" },
  { value: "nameLike", label: "Name looks like", words: true, hint: "Screenshot*.png" },
  { value: "olderDays", label: "Older than (days)", words: false, hint: "" },
  { value: "newerDays", label: "Newer than (days)", words: false, hint: "" },
  { value: "largerMb", label: "Larger than (MiB)", words: false, hint: "" },
  { value: "smallerMb", label: "Smaller than (MiB)", words: false, hint: "" },
];
const isText = (k: Condition["kind"]) => KINDS.find((x) => x.value === k)!.words;
const ACTIONS: { value: RuleAction["kind"]; label: string }[] = [
  { value: "move", label: "Move to a folder" },
  { value: "copy", label: "Copy to a folder" },
  { value: "tag", label: "Give a tag" },
  { value: "trash", label: "Move to Trash" },
];

const fresh = (folder: string): FolderRule => ({ id: 0, name: "", enabled: true, folder, subfolders: false, all: true, conditions: [{ kind: "extension", value: "" }], action: { kind: "move", folder: "" }, auto: false });

export function RulesDialog({ folder, onClose }: { folder: string; onClose: () => void }) {
  const [rules, setRules] = useState<FolderRule[] | null>(null);
  const [edit, setEdit] = useState<FolderRule | null>(null);
  const [plan, setPlan] = useState<{ rule: FolderRule; list: Planned[]; off: Set<string> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown) => setError(errorMessage(e));
  const load = useCallback(() => files.rules().then(setRules, fail), []);
  useEffect(() => void load(), [load]);
  const preview = (rule: FolderRule) => {
    setError(null);
    files.rulePreview(rule).then((list) => setPlan({ rule, list, off: new Set() }), fail);
  };
  const err = (
    <p className="mt-1.5 min-h-4 text-meta text-bad" role="alert">
      {error}
    </p>
  );

  if (plan) {
    const chosen = plan.list.filter((p) => !plan.off.has(p.path));
    return (
      <Modal wide title={`“${plan.rule.name}” would change ${plan.list.length} file${plan.list.length === 1 ? "" : "s"}`} onClose={() => setPlan(null)}>
        <ul className="max-h-[55vh] overflow-y-auto rounded-md border border-line">
          {!plan.list.length && <li className="p-3 text-fg-3">No file matches right now.</li>}
          {plan.list.slice(0, 1000).map((p) => (
            <li key={p.path} className="border-b border-line-soft last:border-0">
              <label className="flex items-center gap-3 px-3 py-1.5 hover:bg-hover">
                <input
                  type="checkbox"
                  checked={!plan.off.has(p.path)}
                  onChange={() => {
                    const off = new Set(plan.off);
                    if (!off.delete(p.path)) off.add(p.path);
                    setPlan({ ...plan, off });
                  }}
                />
                <span className="min-w-0 flex-1 truncate" title={p.path}>
                  {baseName(p.path)}
                </span>
                <span className="num shrink-0 text-meta text-fg-3">{bytes(p.size)}</span>
                {p.to && (
                  <span className="max-w-64 shrink-0 truncate font-mono text-meta text-fg-2" title={p.to}>
                    → {p.to}
                  </span>
                )}
              </label>
            </li>
          ))}
          {plan.list.length > 1000 && <li className="p-3 text-meta text-fg-3">And {plan.list.length - 1000} more.</li>}
        </ul>
        {err}
        <div className="mt-3 flex justify-end gap-2">
          <Button onClick={() => setPlan(null)}>Back</Button>
          <Button variant="primary" disabled={!chosen.length} onClick={() => files.ruleRun(plan.rule, chosen.map((p) => p.path)).then(onClose, fail)}>
            Apply to {chosen.length}
          </Button>
        </div>
      </Modal>
    );
  }
  if (edit) return <Editor rule={edit} error={err} onClose={() => (setEdit(null), setError(null))} onPreview={preview} onSave={(r) => files.ruleSave(r).then(() => (setEdit(null), setError(null), load()), fail)} />;
  return (
    <Modal wide title="Folder rules" onClose={onClose}>
      <p className="mb-3 text-fg-2">Sort files into folders by type, name, age or size. You see every file before anything moves, and Undo takes it back.</p>
      <ul className="rounded-md border border-line">
        {rules?.length === 0 && <li className="p-4 text-fg-3">No rules yet.</li>}
        {rules?.map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-b border-line-soft px-3 py-2 last:border-0">
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEdit(r)} title="Change this rule">
              <span className="block truncate font-medium">{r.name}</span>
              <span className="block truncate text-meta text-fg-3">
                {r.folder}
                {r.auto && (r.enabled ? " · runs by itself" : " · paused")}
              </span>
            </button>
            {r.auto && <Toggle label={`Run ${r.name} by itself`} checked={r.enabled} onChange={(enabled) => files.ruleSave({ ...r, enabled }).then(load, fail)} />}
            <Button onClick={() => preview(r)}>Preview and run</Button>
            <button type="button" aria-label={`Delete ${r.name}`} title="Delete rule" className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-bad" onClick={() => files.ruleDelete(r.id).then(load, fail)}>
              <Trash2 className="size-4" />
            </button>
          </li>
        ))}
      </ul>
      {err}
      <div className="mt-3 flex justify-between">
        <Button onClick={() => setEdit(fresh(folder))}>
          <Plus /> New rule
        </Button>
        <Button onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}

function Folder({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <span className="flex min-w-0 flex-1 gap-2">
      <input value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder="/home/you/Documents" className={cx(field, "font-mono")} spellCheck={false} />
      <Button onClick={() => pickFolder({ directory: true, defaultPath: value.split("{")[0] || undefined }).then((p) => typeof p === "string" && onChange(p))}>Browse…</Button>
    </span>
  );
}

function Editor({ rule, error, onClose, onSave, onPreview }: { rule: FolderRule; error: React.ReactNode; onClose: () => void; onSave: (r: FolderRule) => void; onPreview: (r: FolderRule) => void }) {
  const [r, setR] = useState(rule);
  const change = (p: Partial<FolderRule>) => setR((x) => ({ ...x, ...p }));
  const cond = (i: number, c: Condition) => change({ conditions: r.conditions.map((x, n) => (n === i ? c : x)) });
  const label = "mt-3 mb-1 text-meta text-fg-3";
  return (
    <Modal wide title={rule.id ? "Change rule" : "New rule"} onClose={onClose}>
      <div className={label}>Name</div>
      <input autoFocus value={r.name} onChange={(e) => change({ name: e.target.value })} placeholder="Invoices to Documents" aria-label="Name" className={field} />
      <div className={label}>In this folder</div>
      <div className="flex items-center gap-3">
        <Folder label="Folder" value={r.folder} onChange={(folder) => change({ folder })} />
        <label className="flex shrink-0 items-center gap-2 text-meta text-fg-2">
          <Toggle label="Subfolders too" checked={r.subfolders} onChange={(subfolders) => change({ subfolders })} /> Subfolders too
        </label>
      </div>
      <div className="mt-3 mb-1 flex items-center gap-2 text-meta text-fg-3">
        Files where <Select size="sm" label="Match" value={r.all ? "all" : "any"} onChange={(v) => change({ all: v === "all" })} options={[{ value: "all", label: "all of these are true" }, { value: "any", label: "any of these is true" }]} />
      </div>
      <div className="space-y-2">
        {r.conditions.map((c, i) => (
          <div key={i} className="flex gap-2">
            <Select
              label="Condition"
              className="w-52 shrink-0"
              value={c.kind}
              onChange={(kind) => cond(i, (isText(kind) === isText(c.kind) ? { kind, value: c.value } : { kind, value: isText(kind) ? "" : 30 }) as Condition)}
              options={KINDS}
            />
            <input
              type={isText(c.kind) ? "text" : "number"}
              min={0}
              value={c.value}
              placeholder={KINDS.find((k) => k.value === c.kind)!.hint}
              aria-label="Value"
              onChange={(e) => cond(i, { kind: c.kind, value: isText(c.kind) ? e.target.value : Number(e.target.value) } as Condition)}
              className={field}
              spellCheck={false}
            />
            <button type="button" aria-label="Remove condition" disabled={r.conditions.length === 1} onClick={() => change({ conditions: r.conditions.filter((_, n) => n !== i) })} className="grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover disabled:opacity-30">
              <X className="size-4" />
            </button>
          </div>
        ))}
        <Button variant="ghost" onClick={() => change({ conditions: [...r.conditions, { kind: "nameContains", value: "" }] })}>
          <Plus /> Condition
        </Button>
      </div>
      <div className={label}>Do this</div>
      <div className="flex gap-2">
        <Select
          label="Action"
          className="w-52 shrink-0"
          value={r.action.kind}
          onChange={(kind) => change({ action: kind === "tag" ? { kind, tag: "red" } : kind === "trash" ? { kind } : { kind, folder: "folder" in r.action ? r.action.folder : "" }, auto: r.auto && kind !== "copy" })}
          options={ACTIONS}
        />
        {"folder" in r.action && <Folder label="Destination" value={r.action.folder} onChange={(folder) => change({ action: { ...(r.action as { kind: "move" | "copy" }), folder } })} />}
        {r.action.kind === "tag" && <Select label="Tag" value={r.action.tag} onChange={(tag) => change({ action: { kind: "tag", tag } })} options={TAGS.map((t) => ({ value: t as string, label: capital(t) }))} />}
      </div>
      {"folder" in r.action && <p className="mt-1 text-meta text-fg-3">The folder may hold {"{ext}"}, {"{year}"} and {"{month}"}: they are filled in for each file.</p>}
      {r.action.kind !== "copy" && (
        <label className="mt-4 flex items-center gap-3">
          <Toggle label="Run by itself" checked={r.auto} onChange={(auto) => change({ auto })} />
          <span>
            Run by itself <span className="text-meta text-fg-3">Once a minute while Deck runs, without a preview. Files must be unchanged for a minute.</span>
          </span>
        </label>
      )}
      {error}
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={() => onPreview({ ...r, name: r.name || "New rule" })}>Preview</Button>
        <Button variant="primary" onClick={() => onSave(r)}>
          Save
        </Button>
      </div>
    </Modal>
  );
}
