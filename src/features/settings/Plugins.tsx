import { useState } from "react";
import { CheckCircle2, ChevronRight, CircleDashed } from "lucide-react";
import { MODULES, PERMISSIONS, SECTIONS, STATUS_LABEL, type Status } from "../registry";
import { navigate } from "../../hooks/useRoute";
import { useSettings } from "../../stores/settings";
import { useEnvironment } from "../../stores/environment";
import { cx, Notice, PageHeader, Panel, StatusBadge, Toggle } from "../../components/ui";

// Modules that hold the app together and cannot be turned off.
const CORE = new Set(["dashboard", "command-center", "settings-general", "settings-appearance", "settings-performance", "settings-plugins", "settings-about", "settings-permissions", "settings-notifications"]);

export default function Plugins() {
  const { settings, set } = useSettings();
  const { env } = useEnvironment();
  const [open, setOpen] = useState<string | null>(null);
  const counts = MODULES.reduce<Record<string, number>>((acc, m) => ({ ...acc, [m.status]: (acc[m.status] ?? 0) + 1 }), {});
  const tools = [...(env?.tools ?? []), ...(env?.packageManagers ?? [])];
  const has = (t: string) => tools.find((x) => x.name === t)?.path != null;
  const toggle = (id: string, on: boolean) => set("disabledModules", on ? settings.disabledModules.filter((x) => x !== id) : [...settings.disabledModules, id]);

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Plugins"
        subtitle={`${MODULES.length} first-party modules: ${(Object.keys(STATUS_LABEL) as Status[])
          .filter((s) => counts[s])
          .map((s) => `${counts[s]} ${STATUS_LABEL[s].toLowerCase()}`)
          .join(", ")}. ${settings.disabledModules.length} turned off.`}
      />
      <Notice>
        Deck loads only its own modules. Each one calls a fixed set of backend commands; none can run arbitrary code with access to your system, and a crash in one module does not affect the others. Turning a module off hides it from navigation and
        search.
      </Notice>
      {SECTIONS.map((section) => (
        <Panel key={section} title={section}>
          <ul className="divide-y divide-line-soft">
            {MODULES.filter((m) => m.section === section).map((m) => {
              const enabled = !settings.disabledModules.includes(m.id);
              const missing = (m.needs ?? []).filter((t) => env && !has(t));
              const expanded = open === m.id;
              return (
                <li key={m.id}>
                  <div className="flex items-center gap-3 py-2">
                    <Toggle label={`${enabled ? "Turn off" : "Turn on"} ${m.label}`} checked={enabled} onChange={(v) => !CORE.has(m.id) && toggle(m.id, v)} />
                    <m.icon className="size-4 text-fg-3" />
                    <button type="button" onClick={() => enabled && navigate(m.id)} className={cx("font-medium", enabled ? "hover:text-accent" : "text-fg-3")}>
                      {m.label}
                    </button>
                    <span className="truncate text-fg-3">{m.summary}</span>
                    {missing.length > 0 && m.needs && missing.length === m.needs.length && <span className="shrink-0 text-meta text-warn">tools missing</span>}
                    <span className="ml-auto shrink-0 text-meta text-fg-3">Phase {m.phase}</span>
                    <StatusBadge status={m.status} />
                    <button type="button" aria-label="Details" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : m.id)} className="text-fg-3 hover:text-fg">
                      <ChevronRight className={cx("size-4 transition-transform", expanded && "rotate-90")} />
                    </button>
                  </div>
                  {expanded && (
                    <div className="grid gap-4 pb-3 pl-14 text-meta md:grid-cols-2">
                      <div>
                        <div className="mb-1 text-fg-3">Permissions</div>
                        <ul className="list-disc space-y-0.5 pl-4 text-fg-2">
                          {(PERMISSIONS[m.id] ?? ["Reads Deck’s own settings"]).map((p) => (
                            <li key={p}>{p}</li>
                          ))}
                        </ul>
                        {CORE.has(m.id) && <p className="mt-2 text-fg-3">Core module: always on.</p>}
                      </div>
                      {m.needs && m.needs.length > 0 && (
                        <div>
                          <div className="mb-1 text-fg-3">Uses these tools</div>
                          <ul className="space-y-0.5">
                            {m.needs.map((t) => (
                              <li key={t} className="flex items-center gap-2">
                                {has(t) ? <CheckCircle2 className="size-3.5 text-ok" /> : <CircleDashed className="size-3.5 text-fg-3" />}
                                <code className="font-mono">{t}</code>
                                {!has(t) && <span className="text-fg-3">not installed{tools.find((x) => x.name === t)?.package ? `: sudo apt install ${tools.find((x) => x.name === t)!.package}` : ""}</span>}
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
        </Panel>
      ))}
    </div>
  );
}
