import { cx } from "./ui";

/** Tabs for switching views inside one page; the open one is lit, as in the sidebar. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = (tabs.findIndex((t) => t.id === value) + step + tabs.length) % tabs.length;
    onChange(tabs[i].id);
    (e.currentTarget.children[i] as HTMLElement).focus();
  };
  return (
    <div className="mb-5 flex flex-wrap gap-1" role="tablist" onKeyDown={move}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={cx("h-8 rounded-full px-3.5 whitespace-nowrap", t.id === value ? "lit font-medium" : "text-fg-2 hover:bg-hover hover:text-fg")}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
