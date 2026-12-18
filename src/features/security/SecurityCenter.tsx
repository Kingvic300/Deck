import { useState } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, ChevronRight, Info, RefreshCw } from "lucide-react";
import { api, errorMessage, exportText } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { FilterBar, NoMatches, ResultCount, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { Tabs } from "../../components/Tabs";
import type { Finding } from "../../types/system";

const SEV = {
  issue: { label: "Issue", text: "Confirmed misconfiguration", icon: AlertOctagon, cls: "text-bad" },
  risk: { label: "Potential risk", text: "Depends on how you use this machine", icon: AlertTriangle, cls: "text-warn" },
  info: { label: "Info", text: "Context, no action needed", icon: Info, cls: "text-fg-3" },
  ok: { label: "OK", text: "Checked and fine", icon: CheckCircle2, cls: "text-ok" },
} as const;

const LINKS: Record<string, string> = { firewall: "firewall", exposed: "network", "security-updates": "updates", updates: "updates", "failed-logins": "logs", ssh: "services" };

type Tab = "audit" | "ssh" | "auth" | "apps";

export default function SecurityCenter() {
  const [tab, setTab] = useState<Tab>("audit");
  return (
    <div>
      <PageHeader title="Security Center" subtitle="Checks based on evidence from this machine. Issues are confirmed problems; potential risks depend on how the machine is used." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "audit", label: "Audit" }, { id: "ssh", label: "SSH access" }, { id: "auth", label: "Authentication log" }, { id: "apps", label: "App permissions" }]} />
      {tab === "audit" && <Audit />}
      {tab === "ssh" && <Ssh />}
      {tab === "auth" && <AuthLog />}
      {tab === "apps" && <AppPermissions />}
    </div>
  );
}

function Audit() {
  const { data, error, loading, refresh } = usePoll(api.audit, { interval: null });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton label="Running checks: firewall, services, permissions, SUID files, logs and updates." showLabel />;
  const count = (s: Finding["severity"]) => data.filter((f) => f.severity === s).length;
  const report = () =>
    [`Deck security report — ${new Date().toLocaleString()}`, "", ...data.map((f) => [`[${SEV[f.severity].label}] ${f.title}`, ...(f.cause ? [`  Why: ${f.cause}`] : []), ...(f.recommendation ? [`  Do: ${f.recommendation}`] : []), ...f.evidence.map((e) => `  - ${e}`)].join("\n"))].join("\n");
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-6">
        {(["issue", "risk", "ok"] as const).map((s) => {
          const I = SEV[s].icon;
          return (
            <span key={s} className="flex items-center gap-2">
              <I className={cx("size-4", SEV[s].cls)} />
              <span className="num font-mono text-title">{count(s)}</span>
              <span className="text-fg-2">{s === "ok" ? "passed" : SEV[s].label.toLowerCase() + (count(s) === 1 ? "" : "s")}</span>
            </span>
          );
        })}
        <span className="ml-auto flex gap-2">
          <Button variant="ghost" disabled={loading} onClick={refresh}>
            <RefreshCw /> {loading ? "Checking…" : "Check again"}
          </Button>
          <Button onClick={() => exportText("deck-security-report.txt", report()).then((p) => p && setMsg(`Saved ${p}`)).catch((e) => setMsg(errorMessage(e)))}>Save report</Button>
        </span>
      </div>
      {msg && <Notice>{msg}</Notice>}
      <ul className="divide-y divide-line-soft rounded-lg border border-line bg-surface">
        {data.map((f) => {
          const s = SEV[f.severity];
          const I = s.icon;
          const expanded = open.has(f.id);
          return (
            <li key={f.id}>
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => {
                  const n = new Set(open);
                  if (n.has(f.id)) n.delete(f.id);
                  else n.add(f.id);
                  setOpen(n);
                }}
                className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-hover"
              >
                <I className={cx("mt-0.5 size-4 shrink-0", s.cls)} />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{f.title}</span>
                  <span className={cx("text-meta", s.cls)}>{s.label}</span>
                  {f.recommendation && !expanded && <span className="text-meta text-fg-3"> · {f.recommendation}</span>}
                </span>
                {(f.evidence.length > 0 || f.cause) && <ChevronRight className={cx("mt-0.5 size-4 text-fg-3 transition-transform", expanded && "rotate-90")} />}
              </button>
              {expanded && (
                <div className="space-y-2 px-4 pb-3 pl-11 text-meta">
                  {f.cause && (
                    <p>
                      <span className="text-fg-3">Why it matters: </span>
                      {f.cause}
                    </p>
                  )}
                  {f.recommendation && (
                    <p>
                      <span className="text-fg-3">What to do: </span>
                      {f.recommendation}
                      {LINKS[f.id] && (
                        <button type="button" onClick={() => navigate(LINKS[f.id])} className="ml-2 text-accent hover:underline">
                          Open
                        </button>
                      )}
                    </p>
                  )}
                  {f.evidence.length > 0 && (
                    <div>
                      <div className="mb-1 text-fg-3">Evidence</div>
                      <ul className="selectable max-h-60 overflow-y-auto rounded border border-line bg-raised p-2 font-mono">
                        {f.evidence.map((e, i) => (
                          <li key={i} className="break-all">
                            {e}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Ssh() {
  const { data, error } = usePoll(api.authorizedKeys, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div className="space-y-3">
      <Panel title="Keys allowed to log in as you" meta="~/.ssh/authorized_keys">
        {!data ? (
          <Skeleton count={3} />
        ) : data.length === 0 ? (
          <Empty>No authorized keys. Nobody can log in to this account with an SSH key.</Empty>
        ) : (
          <table className="w-full text-meta">
            <tbody>
              {data.map((k, i) => (
                <tr key={i} className="border-t border-line-soft first:border-0">
                  <td className="py-1.5 font-mono">{k.kind}</td>
                  <td>{k.comment || <span className="text-fg-3">no comment</span>}</td>
                  <td className="selectable font-mono text-fg-3">{k.fingerprint}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      <p className="text-meta text-fg-3">Server settings such as root login and password authentication are checked in the Audit tab when the SSH server is running. Your own keys and saved hosts are in Developer → Git and SSH.</p>
    </div>
  );
}

function AuthLog() {
  const { data, error, loading } = usePoll(api.authLog, { interval: null });
  const [q, setQ] = useState("");
  if (error) return <Notice>{error}</Notice>;
  if (loading || data == null) return <Skeleton count={12} />;
  const lines = data.split("\n").filter((l) => l);
  const match = matcher(q);
  const shown = lines.filter((l) => match(l));
  const bad = /fail|invalid|incorrect|denied/i;
  return (
    <div>
      <FilterBar>
        <SearchField value={q} onChange={setQ} placeholder="Filter, e.g. sudo, sshd, failure" />
        <ResultCount shown={shown.length} total={lines.length} noun="lines" className="ml-auto" />
      </FilterBar>
      {lines.length > 0 && !shown.length && <NoMatches query={q} noun="lines" onClear={() => setQ("")} />}
      {shown.length > 0 && <pre className="selectable max-h-160 overflow-auto rounded-lg border border-line bg-surface p-3 font-mono text-meta">
        {[...shown].reverse().map((l, i) => (
          <div key={i} className={bad.test(l) ? "text-warn" : "text-fg-2"}>
            {l}
          </div>
        ))}
      </pre>}
    </div>
  );
}

function AppPermissions() {
  const { data, error } = usePoll(api.flatpakPermissions, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={2} />;
  if (!data.length) return <Empty>No Flatpak apps installed. APT and Snap packages run without a per-app permission list Deck can show.</Empty>;
  return (
    <div className="space-y-3">
      {data.map(([app, perms]) => {
        const broad = /filesystems=.*(host|home)|devices=all|sockets=.*x11/.test(perms);
        return (
          <Panel key={app} title={<span className="font-mono">{app}</span>} meta={broad ? "broad access: home folder, host files, all devices or X11" : undefined}>
            <pre className="selectable font-mono text-meta whitespace-pre-wrap text-fg-2">{perms.trim() || "No extra permissions"}</pre>
          </Panel>
        );
      })}
    </div>
  );
}
