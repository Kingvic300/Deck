import { useEffect } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { MODULES } from "../features/registry";
import { useSettings } from "../stores/settings";
import { useMetrics } from "../stores/metrics";
import { bytes, ratio } from "../utils/format";
import { cx, Meter } from "./ui";

/** Live CPU and memory at the foot of the sidebar, visible from every module. */
function Vitals({ rail }: { rail: boolean }) {
  const m = useMetrics();
  if (!m) return null;
  const mem = ratio(m.memory.used, m.memory.total);
  if (rail)
    return (
      <div className="num space-y-2 border-t border-line py-3 text-center text-meta" title={`CPU ${m.cpu.usage.toFixed(0)}% · Memory ${mem.toFixed(0)}%`}>
        <div>
          <div className="text-fg-3">CPU</div>
          <div className="font-mono text-fg-2">{m.cpu.usage.toFixed(0)}%</div>
        </div>
        <div>
          <div className="text-fg-3">RAM</div>
          <div className="font-mono text-fg-2">{mem.toFixed(0)}%</div>
        </div>
      </div>
    );
  return (
    <div className="space-y-2.5 border-t border-line px-4 py-3 text-meta">
      <div>
        <div className="num mb-1 flex justify-between text-fg-3">
          <span>CPU</span>
          <span className="font-mono text-fg-2">{m.cpu.usage.toFixed(0)}%</span>
        </div>
        <Meter value={m.cpu.usage} warn={95} crit={101} />
      </div>
      <div>
        <div className="num mb-1 flex justify-between text-fg-3">
          <span>Memory</span>
          <span className="font-mono text-fg-2">
            {bytes(m.memory.used)} / {bytes(m.memory.total)}
          </span>
        </div>
        <Meter value={mem} />
      </div>
    </div>
  );
}

export function Sidebar({ route, section }: { route: string; section: string }) {
  const { settings, set } = useSettings();
  const rail = settings.sidebarRail;
  const items = MODULES.filter((m) => m.section === section && !settings.disabledModules.includes(m.id));

  // Ctrl+B collapses the sidebar to icons, as in most editors.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        set("sidebarRail", !rail).catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rail, set]);

  return (
    <nav className={cx("flex h-full shrink-0 flex-col border-r border-line bg-chrome", rail ? "w-14" : "w-56")} aria-label={`${section} modules`}>
      <div className={cx("flex h-11 shrink-0 items-center", rail ? "justify-center" : "pr-2 pl-4")}>
        {!rail && <span className="font-semibold">{section}</span>}
        <button
          type="button"
          onClick={() => set("sidebarRail", !rail).catch(() => {})}
          title={rail ? "Expand sidebar (Ctrl B)" : "Collapse sidebar (Ctrl B)"}
          aria-label={rail ? "Expand sidebar" : "Collapse sidebar"}
          className={cx("grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg", !rail && "ml-auto")}
        >
          {rail ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
        </button>
      </div>
      <ul className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {items.map((m) => {
          const active = m.id === route;
          const planned = m.status === "planned";
          return (
            <li key={m.id}>
              <a
                href={`#/${m.id}`}
                aria-current={active ? "page" : undefined}
                aria-label={rail ? m.label : undefined}
                title={rail ? `${m.label}${planned ? " (not started)" : ""}` : undefined}
                className={cx(
                  "flex rounded-md",
                  rail ? "h-9 items-center justify-center" : "gap-2.5 px-2.5 py-2",
                  active ? "bg-hover text-fg" : planned ? "text-fg-3 hover:bg-hover hover:text-fg-2" : "text-fg-2 hover:bg-hover hover:text-fg",
                )}
              >
                <m.icon className={cx("size-4 shrink-0", !rail && "mt-px", active ? "text-accent" : "text-fg-3")} />
                {!rail && (
                  <span className="min-w-0">
                    <span className={cx("block truncate", active && "font-medium")}>{m.label}</span>
                    {planned && <span className="block text-meta text-fg-3">Not started</span>}
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </ul>
      <Vitals rail={rail} />
    </nav>
  );
}
