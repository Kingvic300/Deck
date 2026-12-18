import { useMemo, useState } from "react";
import { Copy, FolderOpen, KeyRound, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, KV, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { FilterBar, FilterChip, NoMatches, ResultCount, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { Tabs } from "../../components/Tabs";
import { fmtDate, timeAgo } from "../../utils/format";
import type { Repo } from "../../types/system";
import { showInFiles } from "../file-manager/tabs";

type Tab = "repos" | "ssh" | "config";

export default function GitSsh() {
  const [tab, setTab] = useState<Tab>("repos");
  return (
    <div>
      <PageHeader title="Git and SSH" subtitle="Repositories in your home folder, your SSH keys and hosts, and Git configuration." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "repos", label: "Repositories" }, { id: "ssh", label: "SSH" }, { id: "config", label: "Configuration" }]} />
      {tab === "repos" && <Repos />}
      {tab === "ssh" && <Ssh />}
      {tab === "config" && <Config />}
    </div>
  );
}

function Repos() {
  const { data, error, loading } = usePoll(() => api.repos(false), { interval: null });
  const [q, setQ] = useState("");
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<Repo | null>(null);
  const match = useMemo(() => matcher(q), [q]);
  const list = useMemo(() => (data ?? []).filter((r) => match(r.name, r.path, r.branch) && (!dirty || r.changes || r.ahead || r.behind)), [data, match, dirty]);
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <div className="flex gap-4">
      <div className="min-w-0 flex-1">
        <FilterBar>
          <SearchField value={q} onChange={setQ} placeholder="Filter by name, folder or branch" />
          <FilterChip pressed={dirty} onChange={setDirty}>
            Needs attention
          </FilterChip>
          {loading ? <span className="ml-auto text-meta text-fg-3">Scanning your home folder…</span> : <ResultCount shown={list.length} total={data?.length ?? 0} noun="repositories" className="ml-auto" />}
        </FilterBar>
        {data && data.length > 0 && !list.length && <NoMatches query={q} noun="repositories" onClear={() => { setQ(""); setDirty(false); }} />}
        {loading && !data && <Skeleton count={10} label="Looking for Git repositories in your home folder" />}
        <table className="w-full">
          <tbody>
            {list.map((r) => (
              <tr key={r.path} onClick={() => setSel(r)} className={cx("cursor-default border-t border-line-soft", sel?.path === r.path ? "bg-accent/14" : "hover:bg-hover")}>
                <td className="py-2 pl-2">
                  <div className="font-medium">{r.name}</div>
                  <div className="truncate font-mono text-meta text-fg-3">{r.path}</div>
                </td>
                <td className="font-mono text-meta text-fg-2">{r.branch}</td>
                <td className="w-48 text-meta">
                  {r.changes > 0 && <span className="text-warn">{r.changes} changed </span>}
                  {r.ahead > 0 && <span className="text-accent">↑{r.ahead} </span>}
                  {r.behind > 0 && <span className="text-chart-2">↓{r.behind}</span>}
                  {!r.changes && !r.ahead && !r.behind && <span className="text-fg-3">clean</span>}
                </td>
                <td className="w-28 pr-2 text-right text-meta text-fg-3">{r.lastCommitAt ? timeAgo(r.lastCommitAt) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sel && <RepoPanel r={sel} onClose={() => setSel(null)} />}
    </div>
  );
}

function RepoPanel({ r, onClose }: { r: Repo; onClose: () => void }) {
  const { data, error } = usePoll(() => api.repoDetails(r.path), { interval: null, deps: [r.path] });
  return (
    <aside className="sticky top-0 panel-tall w-120 shrink-0 self-start overflow-y-auto rounded-lg border border-line bg-surface p-4">
      <div className="mb-3 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold">{r.name}</h2>
          <p className="truncate font-mono text-meta text-fg-3">{r.remote ?? "no remote"}</p>
        </div>
        <button type="button" title="Open folder" aria-label="Open folder" onClick={() => showInFiles(r.path)} className="text-fg-3 hover:text-fg">
          <FolderOpen className="size-4" />
        </button>
        <button type="button" aria-label="Close" onClick={onClose} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      </div>
      {error && <Notice tone="warn">{error}</Notice>}
      {data && (
        <div className="space-y-4 text-meta">
          <pre className="selectable max-h-48 overflow-auto rounded border border-line bg-raised p-2 font-mono whitespace-pre-wrap">{data.status.trim()}</pre>
          <div>
            <div className="mb-1 text-fg-3">Branches ({data.branches.length})</div>
            <div className="font-mono">{data.branches.join(", ")}</div>
          </div>
          <div>
            <div className="mb-1 text-fg-3">Recent commits</div>
            <ul className="space-y-1">
              {data.log.map(([h, author, subject, at]) => (
                <li key={h} className="flex gap-2">
                  <span className="font-mono text-fg-3">{h}</span>
                  <span className="min-w-0 flex-1 truncate" title={subject}>
                    {subject}
                  </span>
                  <span className="shrink-0 text-fg-3" title={`${author}, ${fmtDate(at)}`}>
                    {timeAgo(at)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {data.remotes && <pre className="selectable font-mono whitespace-pre-wrap text-fg-2">{data.remotes.trim()}</pre>}
        </div>
      )}
    </aside>
  );
}

function Ssh() {
  const { data, error, refresh } = usePoll(api.ssh, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [gen, setGen] = useState(false);
  const [name, setName] = useState("id_ed25519");
  const [comment, setComment] = useState("");
  const [pass, setPass] = useState("");
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={2} />;
  const [keys, hosts] = data;
  return (
    <div className="space-y-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel
        title="Your keys"
        meta="~/.ssh"
        actions={
          <Button className="h-7" onClick={() => setGen((g) => !g)}>
            <KeyRound /> New key
          </Button>
        }
      >
        {gen && (
          <form
            className="mb-4 flex flex-wrap items-end gap-3 rounded-md border border-line bg-raised p-3"
            onSubmit={(e) => {
              e.preventDefault();
              api
                .sshGenerate(name, comment, pass)
                .then((p) => {
                  setMsg({ tone: "info", text: `Created ${p}.` });
                  setGen(false);
                  setPass("");
                  refresh();
                })
                .catch((x) => setMsg({ tone: "warn", text: errorMessage(x) }));
            }}
          >
            <label className="text-meta text-fg-3">
              File name
              <input value={name} onChange={(e) => setName(e.target.value)} className="mt-1 block h-8 w-44 rounded-md border border-line-strong bg-surface px-2 font-mono text-body text-fg" />
            </label>
            <label className="text-meta text-fg-3">
              Comment (usually your email)
              <input value={comment} onChange={(e) => setComment(e.target.value)} className="mt-1 block h-8 w-60 rounded-md border border-line-strong bg-surface px-2 text-body text-fg" />
            </label>
            <label className="text-meta text-fg-3">
              Passphrase (recommended)
              <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} className="mt-1 block h-8 w-48 rounded-md border border-line-strong bg-surface px-2 text-body text-fg" />
            </label>
            <Button type="submit" variant="primary">Create Ed25519 key</Button>
          </form>
        )}
        {keys.length === 0 ? (
          <Empty>No SSH keys yet.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {keys.map((k) => (
              <li key={k.path} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {k.path.split("/").pop()} <span className="text-meta font-normal text-fg-3">{k.kind}{k.bits ? ` ${k.bits}` : ""}</span>
                  </div>
                  <div className="selectable font-mono text-meta text-fg-3">{k.fingerprint} {k.comment}</div>
                  {!k.hasPrivate && <div className="text-meta text-warn">Private key file is missing</div>}
                </div>
                <Button variant="ghost" onClick={() => navigator.clipboard.writeText(k.publicKey).then(() => setMsg({ tone: "info", text: "Public key copied. Paste it into GitHub, GitLab or a server’s authorized_keys." }))}>
                  <Copy /> Copy public key
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Hosts" meta="~/.ssh/config">
        {hosts.length === 0 ? (
          <Empty>No hosts configured.</Empty>
        ) : (
          <table className="w-full">
            <tbody>
              {hosts.map((h) => (
                <tr key={h.alias} className="border-t border-line-soft first:border-0">
                  <td className="py-1.5 font-medium">{h.alias}</td>
                  <td className="font-mono text-meta text-fg-2">
                    {h.user ? `${h.user}@` : ""}
                    {h.hostName ?? h.alias}
                    {h.port ? `:${h.port}` : ""}
                  </td>
                  <td className="font-mono text-meta text-fg-3">{h.identity}</td>
                  <td className="text-right">
                    <Button variant="ghost" onClick={() => navigator.clipboard.writeText(`ssh ${h.alias}`).then(() => setMsg({ tone: "info", text: `Copied: ssh ${h.alias}` }))}>
                      <Copy /> Copy command
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

function Config() {
  const { data, error } = usePoll(api.gitConfig, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={2} />;
  return (
    <div className="space-y-4">
      <Panel title="Global Git configuration" meta="~/.gitconfig">
        {data[0].length ? <KV rows={data[0]} /> : <Empty>No global settings. Set your name with: git config --global user.name "Your Name"</Empty>}
      </Panel>
      <Panel title="GitHub CLI">
        <pre className="selectable font-mono text-meta whitespace-pre-wrap text-fg-2">{data[1] ?? "gh is not installed (sudo apt install gh)."}</pre>
      </Panel>
    </div>
  );
}
