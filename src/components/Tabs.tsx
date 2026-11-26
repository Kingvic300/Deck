import { cx } from "./ui";

/** Underlined tab strip for switching views inside one page. */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 border-b border-line" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          onClick={() => onChange(t.id)}
          className={cx("relative h-9 px-3", t.id === value ? "font-medium text-fg" : "text-fg-2 hover:text-fg")}
        >
          {t.label}
          {t.id === value && <span className="absolute inset-x-3 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
    </div>
  );
}
