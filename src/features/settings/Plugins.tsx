import { MODULES, SECTIONS, STATUS_LABEL, type Status } from "../registry";
import { navigate } from "../../hooks/useRoute";
import { Notice, PageHeader, Panel, StatusBadge } from "../../components/ui";

export default function Plugins() {
  const counts = MODULES.reduce<Record<string, number>>((acc, m) => ({ ...acc, [m.status]: (acc[m.status] ?? 0) + 1 }), {});
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Plugins"
        subtitle={`${MODULES.length} first-party modules. ${(Object.keys(STATUS_LABEL) as Status[])
          .filter((s) => counts[s])
          .map((s) => `${counts[s]} ${STATUS_LABEL[s].toLowerCase()}`)
          .join(", ")}.`}
      />
      <Notice>Deck only loads its own modules. Third-party plugins are not supported, so no outside code runs with access to your system.</Notice>
      {SECTIONS.map((section) => (
        <Panel key={section} title={section}>
          <ul className="divide-y divide-line-soft">
            {MODULES.filter((m) => m.section === section).map((m) => (
              <li key={m.id} className="flex items-center gap-3 py-2">
                <m.icon className="size-4 text-fg-3" />
                <button type="button" onClick={() => navigate(m.id)} className="font-medium hover:text-accent">
                  {m.label}
                </button>
                <span className="truncate text-fg-3">{m.summary}</span>
                <span className="ml-auto shrink-0 text-meta text-fg-3">Phase {m.phase}</span>
                <StatusBadge status={m.status} />
              </li>
            ))}
          </ul>
        </Panel>
      ))}
    </div>
  );
}
