import { useState } from "react";
import { ExternalLink, FolderOpen, Square, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { ConfirmDialog } from "../../components/dialog";
import { bytes } from "../../utils/format";
import type { LocalServer } from "../../types/system";
import { showInFiles } from "../file-manager/tabs";

export async function openUrl(url: string) {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export default function DeveloperToolkit() {
  const servers = usePoll(api.servers, { interval: 5000 });
  const dbs = usePoll(api.databases, { interval: null });
  const [repos, setRepos] = useState<Awaited<ReturnType<typeof api.repos>> | null>(null);
  const [scanning, setScanning] = useState(false);
  const [stop, setStop] = useState<LocalServer | null>(null);
  const [trash, setTrash] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);

  const reclaim = (repos ?? []).flatMap((r) => r.artifacts.map(([n, s]) => ({ repo: r, dir: `${r.path}/${n}`, name: n, size: s }))).sort((a, b) => b.size - a.size);

  return (
    <div className="space-y-4">
      <PageHeader title="Developer Toolkit" subtitle="Servers you are running, database services and the space your projects’ build output takes." />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <Panel title="Local servers" meta="TCP ports listening on this machine, refreshed every 5 s">
        {servers.error && <Notice tone="warn">{servers.error}</Notice>}
        {servers.data && servers.data.length === 0 && <Empty>Nothing is listening.</Empty>}
        <table className="w-full">
          <tbody>
            {servers.data?.map((s) => (
              <tr key={`${s.port}${s.pid}`} className="border-t border-line-soft first:border-0">
                <td className="w-20 py-2 font-mono text-title">{s.port}</td>
                <td className="w-28 font-mono text-meta text-fg-3">{s.address}</td>
                <td className="min-w-0">
                  <div className="font-medium">{s.process ?? <span className="font-normal text-fg-3">another user’s process</span>}</div>
                  {s.command && (
                    <div className="selectable max-w-xl truncate font-mono text-meta text-fg-3" title={s.command}>
                      {s.command}
                    </div>
                  )}
                  {s.cwd && <div className="truncate font-mono text-meta text-fg-3">in {s.cwd}</div>}
                </td>
                <td className="w-56 text-right whitespace-nowrap">
                  {s.url && (
                    <Button variant="ghost" onClick={() => openUrl(s.url!).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))}>
                      <ExternalLink /> Open
                    </Button>
                  )}
                  {s.pid && (
                    <Button variant="ghost" onClick={() => setStop(s)} title="Send SIGTERM to the process that owns this port">
                      <Square /> Stop
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <Panel title="Databases">
        {dbs.data ? (
          <>
            <table className="w-full">
              <tbody>
                {dbs.data[0].map((d) => {
                  const state = d.listening ? "Listening" : d.active === "active" ? "Running" : d.unit ? (d.active ?? "Stopped") : "Not installed";
                  return (
                    <tr key={d.name} className="border-t border-line-soft first:border-0">
                      <td className="w-44 py-2 font-medium">{d.name}</td>
                      <td className={cx("w-32 text-meta", d.listening ? "text-ok" : "text-fg-3")}>{state}</td>
                      <td className="w-40 font-mono text-meta text-fg-3">
                        :{d.port} {d.process && `(${d.process})`}
                      </td>
                      <td className="text-meta text-fg-3">{d.unit ?? ""}</td>
                      <td className="selectable font-mono text-meta">{d.client ? d.connect : <span className="text-fg-3">client not installed</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {dbs.data[1].length > 0 && (
              <div className="mt-4">
                <div className="mb-1 text-meta text-fg-3">SQLite databases in your projects</div>
                <ul className="space-y-0.5 font-mono text-meta">
                  {dbs.data[1].map(([p, s]) => (
                    <li key={p} className="flex gap-3">
                      <span className="selectable flex-1 truncate">{p}</span>
                      <span className="text-fg-3">{bytes(s)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <Skeleton count={4} />
        )}
      </Panel>

      <Panel
        title="Project build output"
        meta="node_modules, target, .venv, build, dist and similar folders that tools recreate"
        actions={
          <Button
            className="h-7"
            disabled={scanning}
            onClick={() => {
              setScanning(true);
              api
                .repos(true)
                .then(setRepos)
                .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
                .finally(() => setScanning(false));
            }}
          >
            {scanning ? "Measuring…" : repos ? "Measure again" : "Measure"}
          </Button>
        }
      >
        {!repos ? (
          <Empty>Finds the Git projects in your home folder and measures their regenerable folders.</Empty>
        ) : reclaim.length === 0 ? (
          <Empty>No build output folders found.</Empty>
        ) : (
          <>
            <p className="num mb-2 text-fg-2">{bytes(reclaim.reduce((s, r) => s + r.size, 0))} in {reclaim.length} folders across {repos.length} projects.</p>
            <table className="num w-full">
              <tbody>
                {reclaim.slice(0, 60).map((r) => (
                  <tr key={r.dir} className="border-t border-line-soft">
                    <td className="py-1.5 font-medium">{r.repo.name}</td>
                    <td className="font-mono text-meta text-fg-2">{r.name}</td>
                    <td className="w-24 text-right">{bytes(r.size)}</td>
                    <td className="w-20 text-right">
                      <button type="button" aria-label="Open folder" title="Open folder" onClick={() => showInFiles(r.repo.path)} className="inline-grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg">
                        <FolderOpen className="size-4" />
                      </button>
                      <button type="button" aria-label="Move to Trash" title="Move to Trash" onClick={() => setTrash(r.dir)} className="inline-grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                        <Trash2 className="size-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Panel>

      {stop && (
        <ConfirmDialog
          title={`Stop ${stop.process} on port ${stop.port}?`}
          body={`Sends SIGTERM to PID ${stop.pid}, asking it to shut down cleanly.`}
          confirm="Stop"
          onClose={() => setStop(null)}
          onConfirm={() =>
            api
              .signal(stop.pid!, "TERM", stop.process ?? "")
              .then(() => {
                setMsg({ tone: "info", text: `Stopped ${stop.process}.` });
                servers.refresh();
              })
              .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
          }
        />
      )}
      {trash && (
        <ConfirmDialog
          title="Move this folder to the Trash?"
          body={<span className="font-mono text-meta break-all">{trash}</span>}
          confirm="Move to Trash"
          onClose={() => setTrash(null)}
          onConfirm={() =>
            api
              .trash([trash])
              .then(() => {
                setRepos((rs) => rs && rs.map((r) => ({ ...r, artifacts: r.artifacts.filter(([n]) => `${r.path}/${n}` !== trash) })));
                setMsg({ tone: "info", text: "Moved to Trash. Empty the Trash to free the space; reinstall dependencies when you next build." });
              })
              .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
          }
        />
      )}
    </div>
  );
}
