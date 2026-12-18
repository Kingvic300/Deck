import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { navigate } from "../../hooks/useRoute";
import { Button, Empty, Notice, PageHeader, Panel, Toggle, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";

export default function Startup() {
  const { data, error, refresh } = usePoll(api.startup, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [cmd, setCmd] = useState("");
  const [remove, setRemove] = useState<string | null>(null);

  const [apps, cron] = data ?? [[], []];
  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Startup Manager"
        subtitle="Programs that start when you log in, and scheduled jobs. Services that start at boot are in Services."
        actions={
          <>
            <Button onClick={() => navigate("services")}>Boot services</Button>
            <Button variant="primary" onClick={() => setAdding((a) => !a)}>
              <Plus /> Add program
            </Button>
          </>
        }
      />
      {error && <Notice tone="warn">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {adding && (
        <Panel title="Start a program when you log in">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              run(api.startupAdd(name, cmd), `Added ${name}.`).then(() => {
                setName("");
                setCmd("");
                setAdding(false);
              });
            }}
          >
            <label className="text-meta text-fg-3">
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 block h-8 w-56 rounded-md border border-line-strong bg-raised px-2 text-body text-fg focus-visible:border-accent focus-visible:outline-none" />
            </label>
            <label className="min-w-72 flex-1 text-meta text-fg-3">
              Command
              <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="e.g. syncthing -no-browser" className="mt-1 block h-8 w-full rounded-md border border-line-strong bg-raised px-2 font-mono text-body text-fg focus-visible:border-accent focus-visible:outline-none" />
            </label>
            <Button type="submit" variant="primary" disabled={!name.trim() || !cmd.trim()}>
              Add
            </Button>
          </form>
        </Panel>
      )}
      <Panel title="Login programs" meta={`${apps.filter((a) => a.enabled).length} of ${apps.length} enabled`}>
        {!data ? (
          <Skeleton count={6} />
        ) : (
          <ul className="divide-y divide-line-soft">
            {apps.map((a) => (
              <li key={a.id} className="flex items-center gap-4 py-2.5">
                <Toggle label={`Start ${a.name} at login`} checked={a.enabled} onChange={(v) => run(api.startupSet(a.id, v), `${a.name} ${v ? "will start" : "won’t start"} at login.`)} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="font-medium">{a.name}</span>
                    <span className="text-meta text-fg-3">{a.scope === "user" ? "Added by you" : "System"}</span>
                    {a.onlyIn && <span className="text-meta text-fg-3">only in {a.onlyIn.replace(/;$/, "")}</span>}
                  </div>
                  <div className="selectable truncate font-mono text-meta text-fg-3" title={a.exec}>
                    {a.exec}
                  </div>
                </div>
                {a.scope === "user" && !a.path.startsWith("/etc") && (
                  <button type="button" title="Remove" aria-label={`Remove ${a.name}`} onClick={() => setRemove(a.id)} className="grid size-8 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                    <Trash2 className="size-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Scheduled jobs (cron)" meta="Read only">
        {cron.length === 0 ? (
          <Empty>No cron jobs.</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {cron.map((c, i) => (
                <tr key={i} className="border-t border-line-soft first:border-0">
                  <td className="w-36 py-1.5 font-mono text-meta">{c.schedule}</td>
                  <td className="w-20 text-meta text-fg-3">{c.user ?? "you"}</td>
                  <td className="selectable w-full max-w-0 truncate font-mono text-meta" title={c.command}>
                    {c.command}
                  </td>
                  <td className="w-48 truncate text-meta text-fg-3">{c.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {remove && <ConfirmDialog title="Remove this login program?" body="Deletes its entry in ~/.config/autostart. The program itself is not uninstalled." confirm="Remove" onClose={() => setRemove(null)} onConfirm={() => run(api.startupRemove(remove), "Removed.")} />}
    </div>
  );
}
