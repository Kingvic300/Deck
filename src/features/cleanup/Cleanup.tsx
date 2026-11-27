import { useState } from "react";
import { KeyRound, RefreshCw } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, Notice, PageHeader, Readout, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { CleanupCategory } from "../../types/system";

export default function Cleanup() {
  const { data, error, loading, refresh } = usePoll(api.cleanupScan, { interval: null });
  const [confirm, setConfirm] = useState<CleanupCategory | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);

  const cats = data?.filter((c) => c.available) ?? [];
  const total = cats.reduce((s, c) => s + c.size, 0);

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Cleanup"
        subtitle="Space you can reclaim. Each category shows exactly what clearing does, and nothing is removed until you confirm."
        actions={
          <Button variant="ghost" onClick={refresh} disabled={loading}>
            <RefreshCw /> {loading ? "Measuring…" : "Measure again"}
          </Button>
        }
      />
      {error && <Notice tone="warn">{error}</Notice>}
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {!data && loading && <Skeleton count={6} label="Measuring caches" />}
      {data && (
        <>
          <div className="mb-5">
            <Readout value={bytes(total).split(" ")[0]} unit={`${bytes(total).split(" ")[1]} reclaimable`} label={`across ${cats.length} categories`} />
          </div>
          <ul className="divide-y divide-line-soft rounded-md border border-line bg-surface">
            {cats.map((c) => (
              <li key={c.id} className="flex items-start gap-6 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold">{c.label}</span>
                    {c.needsPassword && (
                      <span className="flex items-center gap-1 text-meta text-fg-3" title="Asks for your password through Polkit">
                        <KeyRound className="size-3" /> needs password
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-fg-2">{c.description}</p>
                  <p className="mt-1 truncate font-mono text-meta text-fg-3" title={c.paths.join("\n")}>
                    {c.paths.length > 3 ? `${c.paths.slice(0, 3).join(", ")} and ${c.paths.length - 3} more` : c.paths.join(", ")}
                  </p>
                </div>
                <div className="num w-28 shrink-0 text-right">
                  <div className="font-mono text-title">{bytes(c.size)}</div>
                  {c.items > 0 && <div className="text-meta text-fg-3">{c.items.toLocaleString()} files</div>}
                </div>
                <Button disabled={c.size === 0 || busy !== null} onClick={() => setConfirm(c)}>
                  {busy === c.id ? "Clearing…" : "Clear…"}
                </Button>
              </li>
            ))}
          </ul>
          {data.some((c) => !c.available) && <p className="mt-3 text-meta text-fg-3">Not on this system: {data.filter((c) => !c.available).map((c) => c.label).join(", ")}.</p>}
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Clear ${confirm.label.toLowerCase()}?`}
          body={
            <>
              <p className="mb-2">{confirm.effect}</p>
              <p className="num text-fg-3">About {bytes(confirm.size)} will be freed.</p>
            </>
          }
          confirm="Clear"
          danger={confirm.id === "trash"}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            const c = confirm;
            setBusy(c.id);
            api
              .cleanupClean(c.id)
              .then((freed) => setMsg({ tone: "info", text: `${c.label}: freed ${bytes(freed)}.` }))
              .catch((e) => setMsg({ tone: "warn", text: `${c.label}: ${errorMessage(e)}` }))
              .finally(() => {
                setBusy(null);
                refresh();
              });
          }}
        />
      )}
    </div>
  );
}
