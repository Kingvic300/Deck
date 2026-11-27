import { useState } from "react";
import { Pause, Play, RotateCw, ScrollText, Square, Trash2, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Skeleton } from "../../components/ui";
import { Tabs } from "../../components/Tabs";
import { ConfirmDialog } from "../../components/dialog";

type Tab = "containers" | "images" | "volumes" | "networks" | "compose" | "disk";
type Row = Record<string, string>;

export default function Docker() {
  const { data, error, refresh } = usePoll(api.docker, { interval: 5000 });
  const [tab, setTab] = useState<Tab>("containers");
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [logs, setLogs] = useState<{ name: string; text: string } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: string; action: string; id: string; title: string; body: string } | null>(null);

  const act = (kind: string, action: string, id: string, label: string) => {
    setBusy(`${kind}${id}`);
    api
      .dockerAction(kind, action, id)
      .then(() => setMsg({ tone: "info", text: `${label}: done.` }))
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => {
        setBusy(null);
        refresh();
      });
  };

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  if (!data.available)
    return (
      <div className="max-w-3xl">
        <PageHeader title="Docker" />
        <Notice tone="warn">{data.error}</Notice>
      </div>
    );

  const stats = (name: string) => data.stats.find((s) => s.Name === name);
  const running = data.containers.filter((c) => c.State === "running").length;

  const IconBtn = ({ label, onClick, children, danger }: { label: string; onClick: () => void; children: React.ReactNode; danger?: boolean }) => (
    <button type="button" title={label} aria-label={label} disabled={busy !== null} onClick={onClick} className={cx("inline-grid size-7 place-items-center rounded text-fg-3 hover:bg-hover disabled:opacity-30 [&>svg]:size-4", danger ? "hover:text-bad" : "hover:text-fg")}>
      {children}
    </button>
  );

  const table = (rows: Row[], cols: [string, string][], actions: (r: Row) => React.ReactNode) =>
    rows.length === 0 ? (
      <Empty>None.</Empty>
    ) : (
      <table className="num w-full">
        <thead className="text-meta text-fg-3">
          <tr>
            {cols.map(([, l]) => (
              <th key={l} className="pb-1 text-left font-normal">
                {l}
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line-soft">
              {cols.map(([k], j) => (
                <td key={k} className={cx("max-w-72 truncate py-1.5 pr-3", j === 0 ? "font-medium" : "font-mono text-meta text-fg-2")} title={r[k]}>
                  {r[k]}
                </td>
              ))}
              <td className="text-right whitespace-nowrap">{actions(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <div className="max-w-6xl">
      <PageHeader title="Docker" subtitle={`${data.containers.length} containers (${running} running), ${data.images.length} images, ${data.volumes.length} volumes`} />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "containers", label: "Containers" },
          { id: "images", label: "Images" },
          { id: "volumes", label: "Volumes" },
          { id: "networks", label: "Networks" },
          { id: "compose", label: "Compose" },
          { id: "disk", label: "Disk usage" },
        ]}
      />
      {msg && (
        <div className="mb-3">
          <Notice tone={msg.tone}>{msg.text}</Notice>
        </div>
      )}

      {tab === "containers" && (
        <table className="num w-full">
          <tbody>
            {data.containers.map((c) => {
              const st = stats(c.Names);
              const on = c.State === "running";
              const paused = c.State === "paused";
              return (
                <tr key={c.ID} className="border-t border-line-soft first:border-0">
                  <td className="w-4 py-2">
                    <span className={cx("block size-2 rounded-full", on ? "bg-ok" : paused ? "bg-warn" : "bg-line-strong")} title={c.State} />
                  </td>
                  <td>
                    <div className="font-medium">{c.Names}</div>
                    <div className="font-mono text-meta text-fg-3">{c.Image}</div>
                  </td>
                  <td className="text-meta text-fg-2">{c.Status}</td>
                  <td className="max-w-56 truncate font-mono text-meta text-fg-3" title={c.Ports}>
                    {c.Ports}
                  </td>
                  <td className="w-36 font-mono text-meta">{st ? `${st.CPUPerc} · ${st.MemUsage.split(" / ")[0]}` : ""}</td>
                  <td className="w-44 text-right whitespace-nowrap">
                    {on ? (
                      <>
                        <IconBtn label="Stop" onClick={() => act("container", "stop", c.ID, `Stop ${c.Names}`)}>
                          <Square />
                        </IconBtn>
                        <IconBtn label="Restart" onClick={() => act("container", "restart", c.ID, `Restart ${c.Names}`)}>
                          <RotateCw />
                        </IconBtn>
                        <IconBtn label="Pause" onClick={() => act("container", "pause", c.ID, `Pause ${c.Names}`)}>
                          <Pause />
                        </IconBtn>
                      </>
                    ) : (
                      <IconBtn label={paused ? "Resume" : "Start"} onClick={() => act("container", paused ? "unpause" : "start", c.ID, `Start ${c.Names}`)}>
                        <Play />
                      </IconBtn>
                    )}
                    <IconBtn label="Logs" onClick={() => api.dockerLogs(c.ID).then((t) => setLogs({ name: c.Names, text: t })).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))}>
                      <ScrollText />
                    </IconBtn>
                    {!on && (
                      <IconBtn label="Remove" danger onClick={() => setConfirm({ kind: "container", action: "remove", id: c.ID, title: `Remove container ${c.Names}?`, body: "The container and its writable layer are deleted. Named volumes are kept." })}>
                        <Trash2 />
                      </IconBtn>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {tab === "images" &&
        table(data.images, [["Repository", "Repository"], ["Tag", "Tag"], ["ID", "ID"], ["Size", "Size"], ["CreatedSince", "Created"]], (r) => (
          <IconBtn label="Remove image" danger onClick={() => setConfirm({ kind: "image", action: "remove", id: r.ID, title: `Remove image ${r.Repository}:${r.Tag}?`, body: "Docker refuses if a container still uses it." })}>
            <Trash2 />
          </IconBtn>
        ))}
      {tab === "volumes" &&
        table(data.volumes, [["Name", "Name"], ["Driver", "Driver"], ["Mountpoint", "Mount point"]], (r) => (
          <IconBtn label="Remove volume" danger onClick={() => setConfirm({ kind: "volume", action: "remove", id: r.Name, title: `Remove volume ${r.Name}?`, body: "The data stored in this volume is deleted permanently." })}>
            <Trash2 />
          </IconBtn>
        ))}
      {tab === "networks" &&
        table(data.networks, [["Name", "Name"], ["Driver", "Driver"], ["Scope", "Scope"], ["ID", "ID"]], (r) =>
          ["bridge", "host", "none"].includes(r.Name) ? null : (
            <IconBtn label="Remove network" danger onClick={() => setConfirm({ kind: "network", action: "remove", id: r.Name, title: `Remove network ${r.Name}?`, body: "Docker refuses if a container is connected." })}>
              <Trash2 />
            </IconBtn>
          ),
        )}
      {tab === "compose" &&
        table(data.compose, [["Name", "Project"], ["Status", "Status"], ["ConfigFiles", "Compose file"]], (r) => (
          <>
            <IconBtn label="Start" onClick={() => act("compose", "up", r.Name, `Start ${r.Name}`)}>
              <Play />
            </IconBtn>
            <IconBtn label="Stop" onClick={() => act("compose", "down", r.Name, `Stop ${r.Name}`)}>
              <Square />
            </IconBtn>
          </>
        ))}
      {tab === "disk" && (
        <div className="max-w-3xl space-y-3">
          {table(data.disk, [["Type", "Type"], ["TotalCount", "Total"], ["Active", "In use"], ["Size", "Size"], ["Reclaimable", "Reclaimable"]], () => null)}
          <Button onClick={() => setConfirm({ kind: "system", action: "prune", id: "all", title: "Prune unused Docker data?", body: "Removes stopped containers, unused networks, dangling images and build cache. Volumes are kept." })}>Prune unused data…</Button>
        </div>
      )}

      {logs && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50" onMouseDown={() => setLogs(null)}>
          <div className="flex max-h-[80vh] w-[min(1000px,92vw)] flex-col rounded-lg border border-line-strong bg-surface" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex items-center border-b border-line px-4 py-2.5">
              <span className="font-semibold">Logs: {logs.name}</span>
              <span className="ml-2 text-meta text-fg-3">last 300 lines</span>
              <button type="button" aria-label="Close" onClick={() => setLogs(null)} className="ml-auto text-fg-3 hover:text-fg">
                <X className="size-4" />
              </button>
            </div>
            <pre className="selectable overflow-auto p-4 font-mono text-meta whitespace-pre-wrap text-fg-2">{logs.text || "No output."}</pre>
          </div>
        </div>
      )}
      {confirm && <ConfirmDialog title={confirm.title} body={confirm.body} confirm="Remove" danger onClose={() => setConfirm(null)} onConfirm={() => act(confirm.kind, confirm.action, confirm.id, confirm.title.replace("?", ""))} />}
    </div>
  );
}
