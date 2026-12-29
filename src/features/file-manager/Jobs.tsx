// The status center: what is being copied, extracted or converted, with pause and cancel; and
// the question a job asks when names are already taken.
import { useEffect, useState } from "react";
import { AlertTriangle, Check, FolderOpen, Pause, Play, Undo2, X } from "lucide-react";
import { files, type Conflict, type Job, type Resolve } from "../../services/files";
import { errorMessage } from "../../services/api";
import { Button, cx } from "../../components/ui";
import { Modal } from "../../components/dialog";
import { toast } from "../../components/Toast";
import { bytes, fmtDate, rate } from "../../utils/format";
import { active, dismissJob, runUndo, useJobs, useUndo } from "./store";
import { dirName } from "./tabs";

export { active };

const warn = (e: unknown) => toast(errorMessage(e), { tone: "warn" });

export function share(j: Job): number | null {
  if (j.totalBytes > 0) return Math.min(100, (j.bytes / j.totalBytes) * 100);
  return j.totalItems > 0 ? Math.min(100, (j.items / j.totalItems) * 100) : null;
}

/** Conversions count in thousandths, not in bytes. */
const inBytes = (j: Job) => j.kind !== "convert" && j.totalBytes > 0;

function left(j: Job): string | null {
  if (!inBytes(j) || !j.rate || j.paused) return null;
  const s = Math.ceil((j.totalBytes - j.bytes) / j.rate);
  return s < 60 ? `~${s} s left` : s < 3600 ? `~${Math.ceil(s / 60)} min left` : `~${(s / 3600).toFixed(1)} h left`;
}

export function JobBar({ value, className }: { value: number | null; className?: string }) {
  return (
    <span className={cx("block h-1 overflow-hidden rounded-full bg-line", className)}>
      <span className={cx("block h-full rounded-full bg-accent", value == null && "scan-indeterminate w-1/4")} style={value == null ? undefined : { width: `${value}%` }} />
    </span>
  );
}

export function StatusCenter({ onShow }: { onShow: (path: string) => void }) {
  const jobs = useJobs();
  const undo = useUndo();
  return (
    <div className="flex max-h-[60vh] w-96 flex-col">
      <header className="flex items-center gap-1 border-b border-line px-3 py-2">
        <h2 className="flex-1 font-semibold">Status center</h2>
        <Button variant="ghost" disabled={!undo.undo} title={undo.undo ? `Undo: ${undo.undo} (Ctrl Z)` : "Nothing to undo"} onClick={() => runUndo(false)}>
          <Undo2 /> Undo
        </Button>
        <Button variant="ghost" disabled={!jobs.some((j) => !active(j))} onClick={() => jobs.filter((j) => !active(j)).forEach((j) => dismissJob(j.id))}>
          Clear
        </Button>
      </header>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {!jobs.length && <li className="px-3 py-6 text-center text-fg-3">Copies, archives and conversions show up here.</li>}
        {[...jobs].reverse().map((j) => (
          <li key={j.id} className="border-b border-line-soft px-3 py-2.5 last:border-0">
            <div className="flex items-center gap-2">
              {j.phase === "done" && <Check className="size-4 shrink-0 text-ok" />}
              {j.phase === "failed" && <AlertTriangle className="size-4 shrink-0 text-warn" />}
              <span className="min-w-0 flex-1 truncate font-medium" title={j.title}>
                {j.title}
              </span>
              {active(j) ? (
                <>
                  {j.phase === "running" && (
                    <Icon label={j.paused ? "Resume" : "Pause"} onClick={() => files.control(j.id, j.paused ? "resume" : "pause").catch(warn)}>
                      {j.paused ? <Play /> : <Pause />}
                    </Icon>
                  )}
                  <Icon label="Cancel" onClick={() => files.control(j.id, "cancel").catch(warn)}>
                    <X />
                  </Icon>
                </>
              ) : (
                <>
                  {j.result[0] && (
                    <Icon label="Show the result" onClick={() => onShow(dirName(j.result[0]))}>
                      <FolderOpen />
                    </Icon>
                  )}
                  <Icon label="Remove from the list" onClick={() => dismissJob(j.id)}>
                    <X />
                  </Icon>
                </>
              )}
            </div>
            {active(j) && <JobBar value={share(j)} className="my-2" />}
            <div className="num truncate text-meta text-fg-3" title={j.error ?? j.current}>
              {j.phase === "asking"
                ? "Waiting for your answer"
                : j.phase === "running"
                  ? [j.paused ? "Paused" : null, inBytes(j) ? `${bytes(j.bytes)} of ${bytes(j.totalBytes)}` : null, !j.paused && inBytes(j) && j.rate ? rate(j.rate) : null, left(j), j.current].filter(Boolean).join(" · ") || "Starting…"
                  : j.phase === "failed"
                    ? j.error
                    : j.phase === "cancelled"
                      ? "Cancelled"
                      : j.items > 1
                        ? `Done · ${j.items.toLocaleString()} items`
                        : "Done"}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Icon({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} className="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg [&>svg]:size-4">
      {children}
    </button>
  );
}

/** One line for the status bar. */
export function JobStrip() {
  const jobs = useJobs().filter(active);
  const j = jobs[0];
  if (!j) return null;
  const p = share(j);
  return (
    <span className="flex min-w-0 items-center gap-2.5 text-fg-2" role="status">
      <span className="truncate">{jobs.length > 1 ? `${jobs.length} jobs` : j.title}</span>
      <JobBar value={p} className="w-28 shrink-0" />
      <span className="shrink-0">{[p != null ? `${p.toFixed(0)}%` : null, j.paused ? "paused" : j.rate && inBytes(j) ? rate(j.rate) : null, left(j)].filter(Boolean).join(" · ")}</span>
    </span>
  );
}

/** Asks about the first job that waits for an answer. */
export function ConflictDialog() {
  const j = useJobs().find((x) => x.phase === "asking" && x.question);
  return j ? <Conflicts key={j.id} job={j} list={j.question!} /> : null;
}

const CHOICES: { id: Resolve; label: string }[] = [
  { id: "replace", label: "Replace" },
  { id: "skip", label: "Skip" },
  { id: "keepBoth", label: "Keep both" },
];

function Conflicts({ job, list }: { job: Job; list: Conflict[] }) {
  const [answers, setAnswers] = useState<Resolve[]>(() => list.map(() => "keepBoth"));
  useEffect(() => setAnswers(list.map(() => "keepBoth")), [list]);
  const all = answers.every((a) => a === answers[0]) ? answers[0] : null;
  const pick = (value: Resolve | null, onPick: (r: Resolve) => void, label: string) => (
    <span className="flex shrink-0 rounded-md border border-line-strong p-0.5" role="radiogroup" aria-label={label}>
      {CHOICES.map((c) => (
        <button key={c.id} type="button" role="radio" aria-checked={value === c.id} onClick={() => onPick(c.id)} className={cx("h-6 rounded px-2 text-meta", value === c.id ? "bg-accent text-on-accent" : "text-fg-2 hover:text-fg")}>
          {c.label}
        </button>
      ))}
    </span>
  );
  const fact = (size: number, time: number, dir: boolean, newer: boolean) => (
    <span className="num">
      {dir ? "Folder" : bytes(size)} · {fmtDate(time)}
      {newer && <span className="text-accent"> · newer</span>}
    </span>
  );
  const answer = (a: Resolve[] | null) => files.answer(job.id, a).catch(warn);
  return (
    <Modal wide title={list.length === 1 ? "This name is already taken" : `${list.length} names are already taken`} onClose={() => answer(null)}>
      <p className="mb-3 text-fg-2">{job.title}. A replaced item goes to the Trash.</p>
      {list.length > 1 && (
        <div className="mb-2 flex items-center justify-between border-b border-line pb-2">
          <span className="font-medium">For all of them</span>
          {pick(all, (r) => setAnswers(list.map(() => r)), "For all of them")}
        </div>
      )}
      <ul className="max-h-[50vh] overflow-y-auto">
        {list.slice(0, 500).map((c, i) => (
          <li key={c.dst} className="flex items-center gap-4 border-b border-line-soft py-2 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium" title={c.dst}>
                {c.dst.split("/").pop()}
              </div>
              <div className="truncate text-meta text-fg-3">Arriving: {fact(c.srcSize, c.srcTime, c.srcDir, c.srcTime > c.dstTime)}</div>
              <div className="truncate text-meta text-fg-3">There now: {fact(c.dstSize, c.dstTime, c.dstDir, c.dstTime > c.srcTime)}</div>
            </div>
            {pick(answers[i] ?? null, (r) => setAnswers((a) => a.map((x, n) => (n === i ? r : x))), c.dst)}
          </li>
        ))}
        {list.length > 500 && <li className="py-2 text-meta text-fg-3">And {list.length - 500} more. They get the choice for all of them, or keep both.</li>}
      </ul>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={() => answer(null)}>Cancel</Button>
        <Button variant="primary" onClick={() => answer(answers)}>
          Continue
        </Button>
      </div>
    </Modal>
  );
}
