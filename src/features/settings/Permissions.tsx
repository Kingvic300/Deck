import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button, Empty, KV, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { api, errorMessage } from "../../services/api";
import { useEnvironment } from "../../stores/environment";
import type { Operation } from "../../types/system";

export default function Permissions() {
  const { env } = useEnvironment();
  const [ops, setOps] = useState<Operation[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api
      .operations(200)
      .then(setOps)
      .catch((e) => setError(errorMessage(e)));
  };
  useEffect(load, []);

  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Permissions" subtitle="How Deck handles privileged actions, and a record of what it changed." />
      <Panel title="Authorization">
        <div className="space-y-3">
          <p className="text-fg-2">
            Deck runs as your user. Reading system information needs no extra rights. Actions that change the system (installing packages, managing services, firewall rules, formatting disks)
            ask for your password through Polkit each time, and Deck never stores it. The interface has no generic shell or file access; every system call is a narrow, validated command.
          </p>
          {env && (
            <KV
              rows={[
                ["Polkit (pkexec)", env.capabilities.polkit ? "Available" : "Not found"],
                ["systemd", env.capabilities.systemd ? "Running" : "Not detected"],
              ]}
            />
          )}
          {env && !env.capabilities.polkit && <Notice tone="warn">pkexec is not installed, so Deck cannot ask for authorization. Install it with `sudo apt install pkexec`.</Notice>}
        </div>
      </Panel>
      <Panel
        title="Operation history"
        actions={
          <Button variant="ghost" className="h-7" onClick={load}>
            <RefreshCw /> Refresh
          </Button>
        }
      >
        {error && <Notice tone="warn">{error}</Notice>}
        {!ops && !error && <Skeleton count={6} />}
        {ops && !ops.length && <Empty>No operations recorded yet.</Empty>}
        {ops && ops.length > 0 && (
          <table className="w-full text-meta">
            <thead className="text-fg-3">
              <tr>
                <th className="py-1 text-left font-normal">When</th>
                <th className="text-left font-normal">Module</th>
                <th className="text-left font-normal">Action</th>
                <th className="text-left font-normal">Target</th>
                <th className="text-left font-normal">Result</th>
              </tr>
            </thead>
            <tbody>
              {ops.map((o) => (
                <tr key={o.id} className="border-t border-line-soft">
                  <td className="num py-1.5 text-fg-2">{new Date(o.at).toLocaleString()}</td>
                  <td>{o.module}</td>
                  <td>{o.action}</td>
                  <td className="selectable max-w-64 truncate font-mono text-meta" title={o.detail ?? undefined}>
                    {o.target}
                    {o.detail && <span className="text-fg-3"> = {o.detail}</span>}
                  </td>
                  <td className={o.outcome === "ok" ? "text-ok" : "text-bad"}>{o.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}
