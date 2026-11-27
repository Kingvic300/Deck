// Top bar: one tab per section, search and settings. The left sidebar then lists only the
// modules of the active section, so neither bar has to carry all 40+ modules at once.
import { useEffect, useState } from "react";
import { Bell, Search } from "lucide-react";
import { useSettings } from "../stores/settings";
import { useMetrics } from "../stores/metrics";
import { bytes, ratio } from "../utils/format";
import { api, isTauri } from "../services/api";
import { MODULES, SECTIONS } from "../features/registry";
import { navigate } from "../hooks/useRoute";
import { openPalette } from "./CommandPalette";
import { cx, Kbd } from "./ui";

/** Last module opened in each section, so switching tabs returns where you were. */
const lastInSection = new Map<string, string>();

export function rememberRoute(id: string, section: string) {
  lastInSection.set(section, id);
}

export function goToSection(section: string) {
  const items = MODULES.filter((m) => m.section === section);
  const target = lastInSection.get(section) ?? (items.find((m) => m.status !== "planned") ?? items[0]).id;
  navigate(target);
}

export const TAB_SECTIONS = SECTIONS.filter((s) => s !== "Settings");

/** Unread notifications, refreshed when a new one arrives or the list is opened. */
function useUnread() {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!isTauri) return;
    const load = () => api.notifications().then((l) => setN(l.filter((x) => !x.read).length)).catch(() => {});
    load();
    let un: (() => void) | undefined;
    api.onNotification(load).then((u) => (un = u));
    const read = () => setN(0);
    window.addEventListener("deck:notifications-read", read);
    return () => {
      un?.();
      window.removeEventListener("deck:notifications-read", read);
    };
  }, []);
  return n;
}

/** CPU and memory, always in view: a label, a monospace figure and a hairline meter. */
function Vitals() {
  const m = useMetrics();
  if (!m) return null;
  const mem = ratio(m.memory.used, m.memory.total);
  const item = (label: string, value: number, text: string, hint: string) => {
    const tone = value >= 90 ? "warn" : null;
    return (
      <a href="#/system-monitor" title={hint} className="group flex w-24 flex-col gap-1 rounded-md px-2 py-1 hover:bg-hover">
        <span className="flex items-baseline justify-between text-meta">
          <span className="text-fg-3 group-hover:text-fg-2">{label}</span>
          <span className={cx("num font-mono", tone ? "text-warn" : "text-fg-2")}>{text}</span>
        </span>
        <span className="h-0.5 rounded-full bg-line">
          <span className={cx("block h-full rounded-full", tone ? "bg-warn" : "bg-fg-3")} style={{ width: `${Math.min(100, value)}%` }} />
        </span>
      </a>
    );
  };
  return (
    <div className="flex shrink-0 items-center">
      {item("CPU", m.cpu.usage, `${m.cpu.usage.toFixed(0)}%`, `CPU ${m.cpu.usage.toFixed(0)}% · load ${m.cpu.load[0].toFixed(2)}`)}
      {item("RAM", mem, `${mem.toFixed(0)}%`, `Memory ${bytes(m.memory.used)} of ${bytes(m.memory.total)}`)}
    </div>
  );
}

/** Top bar: the current section's modules as tabs, then vitals, search and notifications. */
export function TopBar({ section, route }: { section: string; route: string }) {
  const unread = useUnread();
  const { settings } = useSettings();
  const modules = MODULES.filter((m) => m.section === section && !settings.disabledModules.includes(m.id));
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-chrome pr-3 pl-5">
      <span className="mr-4 shrink-0 text-title font-semibold tracking-tight">{section}</span>
      <nav className="flex h-full min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" aria-label={`${section} modules`}>
        {modules.map((m) => {
          const active = m.id === route;
          return (
            <a
              key={m.id}
              href={`#/${m.id}`}
              aria-current={active ? "page" : undefined}
              title={m.status === "planned" ? `${m.label}: not started yet` : m.summary}
              className={cx("relative flex h-full shrink-0 items-center gap-2 px-3 whitespace-nowrap", active ? "text-fg" : "text-fg-2 hover:text-fg")}
            >
              <m.icon className={cx("size-4", active ? "text-accent" : "text-fg-3")} />
              {m.label}
              {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" />}
            </a>
          );
        })}
      </nav>
      <Vitals />
      <button
        type="button"
        onClick={openPalette}
        title="Search (Ctrl Space)"
        className="ml-2 flex h-8 w-64 shrink-0 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-fg-3 hover:border-line-strong hover:text-fg-2"
      >
        <Search className="size-3.5" />
        Search Deck
        <span className="ml-auto flex gap-1">
          <Kbd>Ctrl</Kbd>
          <Kbd>Space</Kbd>
        </span>
      </button>
      <button
        type="button"
        onClick={() => navigate("settings-notifications")}
        title={unread ? `${unread} unread notifications` : "Notifications"}
        aria-label={unread ? `${unread} unread notifications` : "Notifications"}
        className="relative ml-1 grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
      >
        <Bell className="size-4" />
        {unread > 0 && <span className="num absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-meta leading-none font-semibold text-on-accent">{unread > 9 ? "9+" : unread}</span>}
      </button>
    </header>
  );
}
