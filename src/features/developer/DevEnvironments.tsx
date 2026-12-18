import { useMemo, useState } from "react";
import { CheckCircle2, CircleDashed, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { FilterBar, NoMatches, ResultCount, SearchField } from "../../components/Filters";
import { matcher } from "../../utils/filter";
import { Tabs } from "../../components/Tabs";
import { showInFiles } from "../file-manager/tabs";

type Tab = "toolchains" | "path" | "env" | "venvs";

export default function DevEnvironments() {
  const [tab, setTab] = useState<Tab>("toolchains");
  return (
    <div>
      <PageHeader title="Development Environments" subtitle="Language toolchains on this machine, your PATH and environment variables." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "toolchains", label: "Toolchains" }, { id: "path", label: "PATH" }, { id: "env", label: "Environment variables" }, { id: "venvs", label: "Python environments" }]} />
      {tab === "toolchains" && <Toolchains />}
      {tab === "path" && <PathTab />}
      {tab === "env" && <EnvTab />}
      {tab === "venvs" && <Venvs />}
    </div>
  );
}

function Toolchains() {
  const { data, error } = usePoll(api.toolchains, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={6} label="Asking each tool for its version" />;
  const groups = [...new Set(data.map((t) => t.group))];
  return (
    <div className="gap-5 lg:columns-2">
      {groups.map((g) => (
        <Panel key={g} title={g} meta={`${data.filter((t) => t.group === g && t.version).length} of ${data.filter((t) => t.group === g).length} installed`} className="masonry-item">
          <ul className="space-y-1.5">
            {data
              .filter((t) => t.group === g)
              .map((t) => (
                <li key={t.name} className="flex items-start gap-2.5">
                  {t.version ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-fg-3" />}
                  <code className="w-20 shrink-0 font-mono">{t.name}</code>
                  <span className={cx("min-w-0 flex-1 truncate text-meta", t.version ? "text-fg-2" : "text-fg-3")} title={t.path ?? undefined}>
                    {t.version ?? `Not installed: ${t.package}`}
                  </span>
                </li>
              ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
}

function PathTab() {
  const { data, error } = usePoll(api.env, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={8} />;
  return (
    <div>
      <p className="mb-3 text-fg-2">Folders searched for programs, in order. The first match wins. This is Deck’s PATH, which comes from your login session.</p>
      <ol className="divide-y divide-line-soft rounded-lg border border-line bg-surface">
        {data.path.map((p, i) => (
          <li key={i} className="flex items-center gap-3 px-3 py-2">
            <span className="w-6 text-right font-mono text-meta text-fg-3">{i + 1}</span>
            <span className={cx("selectable flex-1 font-mono", !p.exists && "text-fg-3 line-through")}>{p.dir}</span>
            <span className="text-meta text-fg-3">{p.exists ? `${p.programs} entries` : "does not exist"}</span>
            {p.duplicate && <span className="text-meta text-warn">duplicate</span>}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-meta text-fg-3">To add a folder for every login session, add a PATH variable in the Environment variables tab, e.g. ${"{PATH}"}:/opt/tool/bin.</p>
    </div>
  );
}

function EnvTab() {
  const { data, error, refresh } = usePoll(api.env, { interval: null });
  const [q, setQ] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const vars = useMemo(() => (data?.variables ?? []).filter(([k, v]) => matcher(q)(k, v)), [data, q]);
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={8} />;
  const save = (k: string, v: string | null) =>
    api
      .setEnv(k, v)
      .then(() => {
        setMsg({ tone: "info", text: `${v == null ? "Removed" : "Saved"} ${k}. It applies after you log out and back in.` });
        setKey("");
        setValue("");
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));
  return (
    <div className="space-y-4">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="Variables set by Deck" meta={data.managedFile}>
        {data.managed.length > 0 && (
          <ul className="mb-3 divide-y divide-line-soft">
            {data.managed.map(([k, v]) => (
              <li key={k} className="flex items-center gap-3 py-1.5">
                <code className="font-mono font-medium">{k}</code>
                <code className="selectable flex-1 truncate font-mono text-meta text-fg-2">{v}</code>
                <button type="button" aria-label={`Remove ${k}`} onClick={() => save(k, null)} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(key.trim(), value);
          }}
        >
          <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="NAME" aria-label="Variable name" className="h-8 w-48 rounded-md border border-line-strong bg-raised px-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
          <input value={value} onChange={(e) => setValue(e.target.value)} placeholder="value (use ${PATH} to extend PATH)" aria-label="Variable value" className="h-8 min-w-72 flex-1 rounded-md border border-line-strong bg-raised px-2 font-mono focus-visible:border-accent focus-visible:outline-none" />
          <Button type="submit" variant="primary" disabled={!key.trim()}>
            <Plus /> Set
          </Button>
        </form>
        <p className="mt-2 text-meta text-fg-3">Stored in systemd’s environment.d, which most desktop sessions read at login. Shell rc files (~/.bashrc, ~/.zshrc) are not changed.</p>
      </Panel>
      <Panel title="Current environment" meta="values that look secret are hidden">
        <FilterBar>
          <SearchField value={q} onChange={setQ} placeholder="Filter by name or value" />
          <ResultCount shown={vars.length} total={data.variables.length} noun="variables" className="ml-auto" />
        </FilterBar>
        {!vars.length && <NoMatches query={q} noun="variables" onClear={() => setQ("")} />}
        <table className="w-full">
          <tbody>
            {vars.map(([k, v]) => (
              <tr key={k} className="border-t border-line-soft">
                <td className="w-64 py-1 align-top font-mono text-meta font-medium">{k}</td>
                <td className="selectable font-mono text-meta break-all text-fg-2">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  );
}

function Venvs() {
  const { data, error } = usePoll(api.venvs, { interval: null });
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton count={5} label="Looking for virtual environments in your projects" showLabel />;
  if (!data.length) return <Empty>No Python virtual environments (.venv, venv or env folders with pyvenv.cfg) found.</Empty>;
  return (
    <table className="w-full">
      <tbody>
        {data.map((v) => (
          <tr key={v.path} className="border-t border-line-soft">
            <td className="selectable py-1.5 font-mono">{v.path}</td>
            <td className="text-meta text-fg-2">Python {v.python ?? "?"}</td>
            <td className="w-10 text-right">
              <button type="button" title="Open folder" aria-label="Open folder" onClick={() => showInFiles(v.path.replace(/\/[^/]+$/, ""))} className="text-fg-3 hover:text-fg">
                Open
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
