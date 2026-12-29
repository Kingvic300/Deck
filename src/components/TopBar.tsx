// Top bar: where you are and the search in one pill, then vitals, power mode and notifications.
// The file manager puts its tabs where the pill is.
import { useEffect, useState } from "react";
import { Bell, ChevronRight, Home, Search } from "lucide-react";
import { useMetrics } from "../stores/metrics";
import { bytes, ratio } from "../utils/format";
import { api, isTauri } from "../services/api";
import { MODULES } from "../features/registry";
import { goToSection } from "./Sidebar";
import { navigate } from "../hooks/useRoute";
import { openPalette } from "./CommandPalette";
import { cx, Kbd } from "./ui";
import { PowerMode } from "./PowerMode";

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
    <div className="flex shrink-0 items-center max-md:hidden">
      {item("CPU", m.cpu.usage, `${m.cpu.usage.toFixed(0)}%`, `CPU ${m.cpu.usage.toFixed(0)}% · load ${m.cpu.load[0].toFixed(2)}`)}
      {item("RAM", mem, `${mem.toFixed(0)}%`, `Memory ${bytes(m.memory.used)} of ${bytes(m.memory.total)}`)}
    </div>
  );
}

/** Where the file manager's tabs go. */
export const TAB_SLOT = "deck-tab-slot";

export function TopBar({ section, route }: { section: string; route: string }) {
  const unread = useUnread();
  const mod = MODULES.find((m) => m.id === route);
  const step = "flex h-7 shrink-0 items-center rounded-full px-2.5 text-fg-2 hover:bg-hover hover:text-fg";
  const files = route === "files";
  return (
    <header className="flex h-13 shrink-0 items-center gap-1 pr-3 pl-2">
      {files ? (
        <div id={TAB_SLOT} data-files className="flex h-full min-w-0 flex-1 items-end" />
      ) : (
        <div className="flex h-9 min-w-0 flex-1 items-center rounded-full border border-line-strong bg-bg/60 px-1">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center">
            <a href="#/dashboard" aria-label="Dashboard" title="Dashboard" className={cx(step, "px-2")}>
              <Home className="size-4" />
            </a>
            <ChevronRight className="size-3.5 shrink-0 text-fg-3" />
            <button type="button" onClick={() => goToSection(section)} className={step}>
              {section}
            </button>
            <ChevronRight className="size-3.5 shrink-0 text-fg-3" />
            <span className="truncate px-2.5 font-semibold" title={mod?.summary} aria-current="page">
              {mod?.label}
            </span>
          </nav>
          <button type="button" onClick={openPalette} title="Search (Ctrl Space)" className="group ml-auto flex h-full min-w-0 flex-1 items-center justify-end gap-2 pr-2 pl-4 text-fg-3 hover:text-fg">
            <span className="truncate max-lg:hidden">Search Deck</span>
            <span className="flex gap-1 max-lg:hidden">
              <Kbd>Ctrl</Kbd>
              <Kbd>Space</Kbd>
            </span>
            <Search className="size-4 shrink-0" aria-label="Search" />
          </button>
        </div>
      )}
      <span className="w-2 shrink-0" />
      <Vitals />
      <PowerMode />
      {files && (
        <button type="button" onClick={openPalette} title="Search Deck (Ctrl Space)" aria-label="Search Deck" className="ml-1 grid size-8 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-hover hover:text-fg">
          <Search className="size-4" />
        </button>
      )}
      <button
        type="button"
        onClick={() => navigate("settings-notifications")}
        title={unread ? `${unread} unread notifications` : "Notifications"}
        aria-label={unread ? `${unread} unread notifications` : "Notifications"}
        className="relative ml-1 grid size-8 shrink-0 place-items-center rounded-full text-fg-2 hover:bg-hover hover:text-fg"
      >
        <Bell className="size-4" />
        {unread > 0 && <span className="num absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-meta leading-none font-semibold text-on-accent">{unread > 9 ? "9+" : unread}</span>}
      </button>
    </header>
  );
}
