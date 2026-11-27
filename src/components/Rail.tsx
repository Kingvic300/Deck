// The section rail: one column of section icons with short labels and Settings at the foot.
// Modules of the chosen section appear as tabs in the top bar, so no column of navigation
// sits half empty.
import { Activity, Boxes, Code2, FolderOpen, LayoutDashboard, Network, Palette, Settings2, ShieldCheck, SquareTerminal, Wrench, type LucideIcon } from "lucide-react";
import { goToSection, TAB_SECTIONS } from "./TopBar";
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

// Short names keep the rail narrow; the full name is the tooltip.
const SHORT: Record<string, string> = { Personalization: "Look", Maintenance: "Upkeep", Performance: "Perf", Developer: "Dev" };

function Item({ section, active }: { section: string; active: boolean }) {
  const Icon = SECTION_ICON[section];
  return (
    <button
      type="button"
      onClick={() => goToSection(section)}
      title={section}
      aria-label={section}
      aria-current={active ? "page" : undefined}
      className={cx("relative flex w-full flex-col items-center gap-1 rounded-md py-2", active ? "text-fg" : "text-fg-3 hover:bg-hover hover:text-fg-2")}
    >
      {active && <span className="absolute top-2 bottom-2 -left-1.5 w-0.5 rounded-full bg-accent" />}
      <Icon className={cx("size-5", active && "text-accent")} strokeWidth={active ? 2 : 1.75} />
      <span className="text-meta leading-none">{SHORT[section] ?? section}</span>
    </button>
  );
}

export function Rail({ section }: { section: string }) {
  return (
    <nav className="flex h-full w-18 shrink-0 flex-col items-center border-r border-line bg-chrome py-3" aria-label="Sections">
      <a href="#/dashboard" className="mb-3 grid size-9 place-items-center rounded-md hover:bg-hover" aria-label="Deck home" title="Deck">
        <img src="/favicon.svg" alt="" className="size-6" />
      </a>
      <div className="flex w-full flex-1 flex-col gap-0.5 overflow-y-auto px-1.5">
        {TAB_SECTIONS.map((s) => (
          <Item key={s} section={s} active={s === section} />
        ))}
      </div>
      <div className="w-full border-t border-line-soft px-1.5 pt-2">
        <Item section="Settings" active={section === "Settings"} />
      </div>
    </nav>
  );
}
