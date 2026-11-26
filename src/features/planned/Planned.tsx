// Shown for modules that are not built yet. States plainly what is coming and checks the
// tools the module will need, so nothing pretends to work.
import { CheckCircle2, CircleDashed } from "lucide-react";
import type { Module } from "../registry";
import { Notice, PageHeader, Panel, StatusBadge } from "../../components/ui";
import { useEnvironment } from "../../stores/environment";
import type { Environment, Tool } from "../../types/system";

export function installHint(tool: Tool, env: Environment | null): string | null {
  if (!tool.package) return null;
  if (env?.distro.family === "debian") return `sudo apt install ${tool.package}`;
  return `Install the package that provides \`${tool.name}\` (Debian name: ${tool.package}).`;
}

export function ToolList({ names }: { names: string[] }) {
  const { env, error } = useEnvironment();
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!env) return <p className="text-fg-3">Checking…</p>;
  const all = [...env.tools, ...env.packageManagers];
  return (
    <ul className="divide-y divide-line-soft">
      {names.map((n) => {
        const t: Tool = all.find((x) => x.name === n) ?? { name: n, purpose: "", path: null, package: null };
        const hint = installHint(t, env);
        return (
          <li key={n} className="flex items-center gap-3 py-2">
            {t.path ? <CheckCircle2 className="size-4 text-ok" /> : <CircleDashed className="size-4 text-fg-3" />}
            <code className="font-mono text-meta">{n}</code>
            <span className="text-fg-3">{t.purpose}</span>
            <span className="selectable ml-auto font-mono text-meta text-fg-3">{t.path ?? hint ?? "Not found"}</span>
          </li>
        );
      })}
    </ul>
  );
}

export default function Planned({ module: m }: { module: Module }) {
  return (
    <div className="max-w-3xl">
      <PageHeader title={m.label} subtitle={m.summary} actions={<StatusBadge status={m.status} />} />
      <Notice>
        This module is not built yet. It is scheduled for phase {m.phase} of the roadmap. Deck only shows features once they work against the real system.
      </Notice>
      {m.needs?.length ? (
        <Panel title="What it will use on this system" className="mt-4">
          <ToolList names={m.needs} />
        </Panel>
      ) : null}
    </div>
  );
}
