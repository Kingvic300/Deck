// The navigation column. Unpinned it is a slim rail of section icons that slides open over the
// page while the pointer is on it (and closes when it leaves); pinned it stays open and takes
// its own space. Only the section you are in lists its pages.
import { useEffect, useRef, useState } from "react";
import { Activity, Boxes, Code2, FolderOpen, LayoutDashboard, Network, Palette, Pin, PinOff, Settings2, ShieldCheck, SquareTerminal, Wrench, type LucideIcon } from "lucide-react";
import { MODULES, preloadModule, SECTIONS } from "../features/registry";
import { navigate } from "../hooks/useRoute";
import { useSettings } from "../stores/settings";
import { cx } from "./ui";

export const SECTION_ICON: Record<string, LucideIcon> = {
  Overview: LayoutDashboard,
  Files: FolderOpen,
  Performance: Activity,
  System: Boxes,
  Network: Network,
  Security: ShieldCheck,
  Developer: Code2,
  Maintenance: Wrench,
  Personalization: Palette,
  Utilities: SquareTerminal,
  Settings: Settings2,
};

export const TAB_SECTIONS = SECTIONS.filter((s) => s !== "Settings");

/** Last module opened in each section, so going back to a section returns where you were. */
const lastInSection = new Map<string, string>();

export function rememberRoute(id: string, section: string) {
  lastInSection.set(section, id);
}

export function goToSection(section: string) {
  const items = MODULES.filter((m) => m.section === section);
  navigate(lastInSection.get(section) ?? items[0].id);
}

type Mod = (typeof MODULES)[number];

export function Sidebar({ section, route }: { section: string; route: string }) {
  const { settings, set } = useSettings();
  // Saved in Deck's settings: true = the slim rail that opens on hover; false = pinned open.
  const pinned = !settings.sidebarRail;
  const [hover, setHover] = useState(false);
  const open = pinned || hover;
  const modulesOf = (s: string) => MODULES.filter((m) => m.section === s && !settings.disabledModules.includes(m.id));

  // Hover intent: open after a short pause so sweeping the pointer across the edge does not
  // flash it open; close a moment after it leaves.
  const timer = useRef<number>(undefined);
  const enter = () => {
    window.clearTimeout(timer.current);
    if (!pinned) timer.current = window.setTimeout(() => setHover(true), 140);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHover(false), 160);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Ctrl B pins or unpins, as in most editors.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "b" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable], .xterm")) return;
      e.preventDefault();
      set("sidebarRail", !settings.sidebarRail);
      setHover(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [set, settings.sidebarRail]);
  // Clicking a section or page keeps the column open, so the pages of a section can be picked
  // right after opening it; it folds back when the pointer leaves.

  // Keep the open page in view when it changes from elsewhere (a link, the palette).
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [route, open]);

  return (
    <div className={cx("relative h-full shrink-0 transition-[width] duration-200 ease-out", pinned ? "w-60" : "w-14")}>
      <nav
        aria-label="Navigation"
        onMouseEnter={enter}
        onMouseLeave={leave}
        onFocus={() => !pinned && setHover(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setHover(false)}
        onKeyDown={(e) => e.key === "Escape" && setHover(false)}
        className={cx(
          "absolute inset-y-0 left-0 z-40 flex flex-col overflow-hidden border-r border-line bg-chrome transition-[width,box-shadow] duration-200 ease-out",
          open ? "w-60" : "w-14",
          open && !pinned && "shadow-2xl shadow-black/40",
        )}
      >
        <div className="flex h-12 shrink-0 items-center border-b border-line px-[18px]">
          <a href="#/dashboard" className="flex items-center gap-3" aria-label="Deck home" title="Deck">
            <img src="/favicon.svg" alt="" className="size-5 shrink-0" />
            <Label open={open} className="text-title font-semibold tracking-tight">Deck</Label>
          </a>
        </div>
        <div ref={list} className="flex flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 pt-5 pb-3">
          {TAB_SECTIONS.map((s) => (
            <Group key={s} section={s} modules={modulesOf(s)} current={s === section} open={open} route={route} />
          ))}
        </div>
        <div className="flex shrink-0 flex-col gap-1 border-t border-line-soft px-2 py-3">
          <Group section="Settings" modules={modulesOf("Settings")} current={section === "Settings"} open={open} route={route} />
          <button
            type="button"
            onClick={() => {
              set("sidebarRail", pinned);
              setHover(false);
            }}
            title={pinned ? "Unpin: show icons, open on hover (Ctrl B)" : "Keep the sidebar open (Ctrl B)"}
            aria-label={pinned ? "Unpin sidebar" : "Pin sidebar open"}
            className="flex h-9 w-full items-center gap-3 rounded-md px-3 text-fg-3 hover:bg-hover hover:text-fg"
          >
            {pinned ? <PinOff className="size-4 shrink-0" /> : <Pin className="size-4 shrink-0" />}
            <Label open={open}>{pinned ? "Unpin sidebar" : "Pin sidebar"}</Label>
          </button>
        </div>
      </nav>
    </div>
  );
}

/** Text beside an icon: fades with the column so nothing wraps while it slides. */
function Label({ open, className, children }: { open: boolean; className?: string; children: React.ReactNode }) {
  return <span className={cx("truncate whitespace-nowrap transition-opacity duration-150", open ? "opacity-100" : "opacity-0", className)}>{children}</span>;
}

/**
 * One section. Only the section you are in lists its pages, so the column stays a short list of
 * sections; clicking another opens it at the page you last used there.
 */
function Group({ section, modules, current, open, route }: { section: string; modules: Mod[]; current: boolean; open: boolean; route: string }) {
  if (!modules.length) return null;
  const Icon = SECTION_ICON[section];
  const target = lastInSection.get(section) ?? modules[0].id;
  return (
    <div>
      <button
        type="button"
        onClick={() => !current && goToSection(section)}
        onMouseEnter={() => preloadModule(target)}
        aria-expanded={current && open}
        title={open ? undefined : section}
        className={cx("relative flex h-9 w-full items-center gap-3 rounded-md px-3 text-left", current ? "bg-accent/10 font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
      >
        {current && !open && <span className="absolute top-2 bottom-2 -left-2 w-0.5 rounded-full bg-accent" />}
        <Icon className={cx("size-4 shrink-0", current ? "text-accent" : "text-fg-3")} />
        <Label open={open} className="flex-1">{section}</Label>
      </button>
      {current && open && modules.length > 1 && (
        <ul className="relative mt-1 mb-2 ml-5 flex flex-col gap-0.5 border-l border-line-soft pl-2">
          {modules.map((m) => (
            <li key={m.id}>
              <ModuleLink m={m} active={m.id === route} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ModuleLink({ m, active }: { m: Mod; active: boolean }) {
  return (
    <a
      href={`#/${m.id}`}
      aria-current={active ? "page" : undefined}
      title={m.summary}
      onMouseEnter={() => preloadModule(m.id)}
      onFocus={() => preloadModule(m.id)}
      className={cx("relative flex h-8 items-center rounded-md px-2 whitespace-nowrap", active ? "bg-accent/12 text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}
    >
      {active && <span className="absolute top-2 bottom-2 -left-[9px] w-0.5 rounded-full bg-accent" />}
      <span className="truncate">{m.label}</span>
    </a>
  );
}
