// Top bar: one tab per section, search and settings. The left sidebar then lists only the
// modules of the active section, so neither bar has to carry all 40+ modules at once.
import { useEffect, useState } from "react";
import { Bell, Search, Settings } from "lucide-react";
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

export function TopBar({ section }: { section: string }) {
  const unread = useUnread();
  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-chrome pr-2 pl-4">
      <a href="#/dashboard" className="mr-4 flex shrink-0 items-center gap-2" aria-label="Deck home">
        <img src="/favicon.svg" alt="" className="size-5" />
        <span className="text-title font-semibold">Deck</span>
      </a>
      <nav className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" aria-label="Sections">
        {TAB_SECTIONS.map((s) => {
          const active = s === section;
          return (
            <button
              key={s}
              type="button"
              onClick={() => goToSection(s)}
              aria-current={active ? "true" : undefined}
              className={cx(
                "relative h-11 shrink-0 px-3 whitespace-nowrap",
                active ? "font-medium text-fg" : "text-fg-2 hover:text-fg",
              )}
            >
              {s}
              {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" />}
            </button>
          );
        })}
      </nav>
      <button
        type="button"
        onClick={openPalette}
        title="Search (Ctrl Space)"
        className="ml-2 flex h-8 w-56 shrink-0 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-fg-3 hover:border-line-strong hover:text-fg-2"
      >
        <Search className="size-3.5" />
        Search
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
        className="relative grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg"
      >
        <Bell className="size-4" />
        {unread > 0 && <span className="num absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-meta leading-none font-semibold text-on-accent">{unread > 9 ? "9+" : unread}</span>}
      </button>
      <button
        type="button"
        onClick={() => goToSection("Settings")}
        title="Settings"
        aria-label="Settings"
        aria-current={section === "Settings" ? "true" : undefined}
        className={cx("grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover hover:text-fg", section === "Settings" ? "bg-hover text-accent" : "text-fg-3")}
      >
        <Settings className="size-4" />
      </button>
    </header>
  );
}
