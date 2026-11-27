import { useState } from "react";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, Empty, Notice, PageHeader, Panel, Toggle, Skeleton } from "../../components/ui";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { Sockets } from "../network/Network";

/** Rules from `ufw status numbered`: "[ 1] 22/tcp   ALLOW IN   Anywhere". */
function parseRules(text: string) {
  return text
    .split("\n")
    .map((l) => l.match(/^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+)$/))
    .filter((m): m is RegExpMatchArray => !!m)
    .map((m) => ({ n: Number(m[1]), to: m[2].trim(), action: m[3], dir: m[4] ?? "IN", from: m[5].trim() }));
}

export default function Firewall() {
  const { data, error, refresh } = usePoll(api.firewall, { interval: null });
  const [status, setStatus] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [port, setPort] = useState("");
  const [from, setFrom] = useState("");
  const [action, setAction] = useState<"allow" | "deny" | "limit">("allow");
  const [confirm, setConfirm] = useState<{ title: string; body: string; run: () => Promise<unknown> } | null>(null);

  const loadRules = () =>
    api
      .ufwStatus()
      .then(setStatus)
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));
  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
        if (status != null) loadRules();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  if (!data.ufwInstalled)
    return (
      <div className="max-w-3xl space-y-3">
        <PageHeader title="Firewall" />
        <Notice>UFW is not installed. Install it with `sudo apt install ufw`.{data.otherTools.length > 0 && ` Also present: ${data.otherTools.join(", ")}; Deck does not edit nftables or iptables rules directly.`}</Notice>
      </div>
    );

  const rules = status ? parseRules(status) : [];
  const policy = status?.match(/Default: (.+)/)?.[1];

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Firewall"
        subtitle="UFW (Uncomplicated Firewall). Every change asks for your password."
        actions={
          <label className="flex items-center gap-2">
            <Toggle
              label="Firewall enabled"
              checked={!!data.enabled}
              onChange={(on) =>
                on
                  ? run(api.ufwAction("enable"), "Firewall enabled. Incoming connections are blocked unless a rule allows them.")
                  : setConfirm({ title: "Turn off the firewall?", body: "All listening services become reachable from the network.", run: () => run(api.ufwAction("disable"), "Firewall disabled.") })
              }
            />
            {data.enabled ? "On" : "Off"}
          </label>
        }
      />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <Panel
        title="Rules"
        meta={policy}
        actions={
          status == null && (
            <Button className="h-7" onClick={loadRules}>
              <KeyRound /> Show rules
            </Button>
          )
        }
      >
        {status == null ? (
          <Empty>Reading the rule list needs administrator rights.</Empty>
        ) : rules.length === 0 ? (
          <Empty>{data.enabled ? "No rules: everything incoming is blocked by the default policy." : "No rules defined."}</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {rules.map((r) => (
                <tr key={r.n} className="border-t border-line-soft first:border-0">
                  <td className="w-10 py-1.5 font-mono text-meta text-fg-3">{r.n}</td>
                  <td className="font-mono">{r.to}</td>
                  <td className={r.action === "ALLOW" ? "text-ok" : "text-bad"}>
                    {r.action} {r.dir}
                  </td>
                  <td className="text-fg-2">from {r.from}</td>
                  <td className="w-10 text-right">
                    <button type="button" aria-label={`Delete rule ${r.n}`} onClick={() => setConfirm({ title: `Delete rule ${r.n}?`, body: `${r.action} ${r.dir} ${r.to} from ${r.from}`, run: () => run(api.ufwAction("delete", { number: r.n }), `Rule ${r.n} deleted.`) })} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form
          className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-soft pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(api.ufwAction(action, { port, from: from || undefined }), `Rule added: ${action} ${port}${from ? ` from ${from}` : ""}.`).then(() => {
              setPort("");
              setFrom("");
            });
          }}
        >
          <Select label="Rule action" value={action} onChange={setAction} options={[{ value: "allow", label: "Allow" }, { value: "deny", label: "Deny" }, { value: "limit", label: "Limit", hint: "Allow, but block repeated attempts" }]} />
          <input value={port} onChange={(e) => setPort(e.target.value)} placeholder="Port: 22, 8080/tcp, 6000:6007/udp or ssh" aria-label="Port" className="h-8 w-72 rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none" />
          <input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="From (optional): 192.168.1.0/24" aria-label="From address" className="h-8 w-60 rounded-md border border-line-strong bg-raised px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none" />
          <Button variant="primary" disabled={!port.trim()}>
            <Plus /> Add rule
          </Button>
        </form>
      </Panel>

      <Panel title="Listening services" meta="what the firewall would let in">
        <Sockets listening />
      </Panel>

      {confirm && <ConfirmDialog title={confirm.title} body={confirm.body} confirm="Continue" danger onClose={() => setConfirm(null)} onConfirm={() => confirm.run()} />}
    </div>
  );
}
