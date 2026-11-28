// Setup checklist: the system tools Deck's modules use that are not installed, grouped by the
// package that provides them, with one-click install (APT, asks for your password) or the
// command to run yourself.
import { useState } from "react";
import { CheckCircle2, Copy, Download } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useSettings } from "../../stores/settings";
import { navigate } from "../../hooks/useRoute";
import { Button, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { MODULES } from "../registry";
import type { Environment } from "../../types/system";

export type Missing = { pkg: string | null; tools: string[]; modules: { id: string; label: string }[] };

/** Missing tools grouped by package, for modules that are turned on. */
export function missingTools(env: Environment, disabled: string[]): Missing[] {
  const tools = new Map(env.tools.map((t) => [t.name, t]));
  const groups = new Map<string, Missing>();
  for (const m of MODULES) {
    if (disabled.includes(m.id) || !m.page) continue;
    for (const need of m.needs ?? []) {
      const t = tools.get(need);
      if (!t || t.path) continue;
      const key = t.package ?? need;
      const g = groups.get(key) ?? { pkg: t.package, tools: [], modules: [] };
      if (!g.tools.includes(need)) g.tools.push(need);
      if (!g.modules.some((x) => x.id === m.id)) g.modules.push({ id: m.id, label: m.label });
      groups.set(key, g);
    }
  }
  return [...groups.values()].sort((a, b) => b.modules.length - a.modules.length);
}

export default function Setup() {
  const { data: env, refresh } = usePoll(api.environment, { interval: null });
  const { settings } = useSettings();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);

  if (!env) return <Skeleton variant="page" />;
  const missing = missingTools(env, settings.disabledModules);
  const apt = env.packageManagers.some((p) => p.name === "apt" && p.path);
  const pkgs = missing.map((m) => m.pkg).filter(Boolean) as string[];
  const command = `sudo apt install ${pkgs.join(" ")}`;

  const install = (pkg: string) => {
    setBusy(pkg);
    setMsg({ tone: "info", text: `Installing ${pkg}…` });
    api
      .pkgInstall("apt", pkg)
      .then(() => {
        setMsg({ tone: "info", text: `${pkg} installed.` });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(null));
  };

  return (
    <div className="space-y-4">
      <PageHeader title="Setup checklist" subtitle="System tools Deck’s modules use. Modules work without them, minus the parts that need them." />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {missing.length === 0 ? (
        <Panel>
          <p className="flex items-center gap-2 text-fg-2">
            <CheckCircle2 className="size-5 text-ok" /> Everything Deck’s modules need is installed.
          </p>
        </Panel>
      ) : (
        <>
          <Panel
            title={`${missing.length} package${missing.length === 1 ? "" : "s"} missing`}
            actions={
              <Button className="h-7" variant="ghost" onClick={() => navigator.clipboard.writeText(command)}>
                <Copy /> Copy install command
              </Button>
            }
          >
            <ul className="divide-y divide-line-soft">
              {missing.map((m) => (
                <li key={m.pkg ?? m.tools[0]} className="flex flex-wrap items-center gap-3 py-2.5">
                  <span className="min-w-0 flex-1 basis-64">
                    <span className="block font-mono font-medium">{m.pkg ?? m.tools.join(", ")}</span>
                    <span className="block text-meta text-fg-3">
                      provides {m.tools.join(", ")} · used by{" "}
                      {m.modules.map((x, i) => (
                        <span key={x.id}>
                          {i > 0 && ", "}
                          <button type="button" className="text-fg-2 hover:text-accent hover:underline" onClick={() => navigate(x.id)}>
                            {x.label}
                          </button>
                        </span>
                      ))}
                    </span>
                  </span>
                  {apt && m.pkg && (
                    <Button className="h-7" disabled={busy !== null} onClick={() => install(m.pkg!)}>
                      <Download /> {busy === m.pkg ? "Installing…" : "Install"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
          <p className="font-mono text-meta text-fg-3 selectable">{command}</p>
        </>
      )}
    </div>
  );
}
