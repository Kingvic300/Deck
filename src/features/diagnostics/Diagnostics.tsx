import { useState } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronRight, HelpCircle, RefreshCw, Wrench } from "lucide-react";
import { api, errorMessage, exportText } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { useEnvironment } from "../../stores/environment";
import { Button, cx, Notice, PageHeader, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import type { HealthFinding } from "../../types/system";

const SEV = {
  critical: { label: "Critical", icon: AlertOctagon, cls: "text-bad" },
  warning: { label: "Warning", icon: AlertTriangle, cls: "text-warn" },
  unknown: { label: "Unknown", icon: HelpCircle, cls: "text-fg-3" },
  ok: { label: "Healthy", icon: CheckCircle2, cls: "text-ok" },
} as const;

export default function Diagnostics() {
  const { data, error, loading, refresh } = usePoll(api.health, { interval: null });
  const { env } = useEnvironment();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [repair, setRepair] = useState<HealthFinding | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const report = async () => {
    setSaving(true);
    try {
      const [errors, checks] = await Promise.all([api.logs({ source: "all", priority: 3, boot: 0, limit: 200 }).catch(() => []), api.connectivity().catch(() => [])]);
      const text = [
        `Deck system diagnostic report — ${new Date().toLocaleString()}`,
        env ? `${env.distro.prettyName}, kernel ${env.kernel}, ${env.desktop.raw ?? "unknown desktop"}, ${env.arch}` : "",
        "",
        "HEALTH",
        ...(data ?? []).map((f) => [`[${SEV[f.severity].label}] ${f.title}`, ...(f.cause ? [`  Cause: ${f.cause}`] : []), ...(f.action ? [`  Action: ${f.action}`] : []), ...f.evidence.filter(Boolean).map((e) => `  - ${e}`)].join("\n")),
        "",
        "CONNECTIVITY",
        ...checks.map((c) => `[${c.ok ? "OK" : "FAIL"}] ${c.name}: ${c.detail}`),
        "",
        `ERRORS IN THIS BOOT (${errors.length}, newest last)`,
        ...errors.map((e) => `${new Date(e.at).toISOString()} ${e.identifier ?? ""}: ${e.message}`),
      ].join("\n");
      const p = await exportText(`deck-diagnostics-${new Date().toISOString().slice(0, 10)}.txt`, text + "\n");
      if (p) setMsg({ tone: "info", text: `Saved ${p}` });
    } catch (e) {
      setMsg({ tone: "warn", text: errorMessage(e) });
    }
    setSaving(false);
  };

  const problems = (data ?? []).filter((f) => f.severity === "critical" || f.severity === "warning").length;

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Diagnostics"
        subtitle="Health checks based on measurements and logs from this machine. Nothing is reported without evidence."
        actions={
          <>
            <Button variant="ghost" disabled={loading} onClick={refresh}>
              <RefreshCw /> {loading ? "Checking…" : "Check again"}
            </Button>
            <Button disabled={!data || saving} onClick={report}>
              {saving ? "Collecting…" : "Save diagnostic report"}
            </Button>
          </>
        }
      />
      {error && <Notice tone="warn">{error}</Notice>}
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}
      {!data ? (
        <Skeleton count={9} label="Checking CPU, memory, storage, temperatures, services, kernel errors, startup, updates and network." showLabel />
      ) : (
        <>
          <p className="mb-3 text-fg-2">{problems ? `${problems} thing${problems > 1 ? "s" : ""} need${problems > 1 ? "" : "s"} attention.` : "Everything checked looks healthy."}</p>
          <ul className="divide-y divide-line-soft rounded-md border border-line bg-surface">
            {data.map((f) => {
              const s = SEV[f.severity];
              const I = s.icon;
              const expanded = open.has(f.id);
              const details = f.evidence.some(Boolean) || f.cause || f.action;
              return (
                <li key={f.id}>
                  <div className="flex items-start gap-3 px-4 py-3">
                    <I className={cx("mt-0.5 size-4 shrink-0", s.cls)} />
                    <button
                      type="button"
                      disabled={!details}
                      aria-expanded={expanded}
                      onClick={() => {
                        const n = new Set(open);
                        if (n.has(f.id)) n.delete(f.id);
                        else n.add(f.id);
                        setOpen(n);
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span className="block font-medium">{f.title}</span>
                      {f.action && f.severity !== "ok" && <span className="text-meta text-fg-3">{f.action}</span>}
                    </button>
                    {f.repair && (
                      <Button className="h-7" onClick={() => setRepair(f)}>
                        <Wrench /> Restart service
                      </Button>
                    )}
                    {f.open && f.severity !== "ok" && (
                      <Button variant="ghost" className="h-7" onClick={() => navigate(f.open!)}>
                        Open
                      </Button>
                    )}
                    {details && <ChevronRight className={cx("mt-0.5 size-4 text-fg-3 transition-transform", expanded && "rotate-90")} />}
                  </div>
                  {expanded && (
                    <div className="space-y-2 px-4 pb-3 pl-11 text-meta">
                      {f.cause && (
                        <p>
                          <span className="text-fg-3">Possible cause: </span>
                          {f.cause}
                        </p>
                      )}
                      {f.evidence.some(Boolean) && (
                        <ul className="selectable max-h-60 overflow-y-auto rounded border border-line bg-raised p-2 font-mono">
                          {f.evidence.filter(Boolean).map((e, i) => (
                            <li key={i} className="break-all">
                              {e}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {repair?.repair && (
        <ConfirmDialog
          title={`Restart ${repair.repair.replace("restart:", "")}?`}
          body="Asks for your password, then restarts the service. If it fails again, read its log in Services."
          confirm="Restart"
          onClose={() => setRepair(null)}
          onConfirm={() =>
            api
              .healthRepair(repair.repair!)
              .then(() => {
                setMsg({ tone: "info", text: "Service restarted." });
                refresh();
              })
              .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
          }
        />
      )}
    </div>
  );
}
