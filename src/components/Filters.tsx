// The filter row used above every list: a search field, segmented choices, on/off chips, a
// result count, and the message shown when nothing matches.
import { useEffect, useRef, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { Button, cx } from "./ui";

/** Holds a page's filters on one line, above the list. Wraps when the window is narrow. */
export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2">{children}</div>;
}

/**
 * Search field with a clear button. Ctrl F focuses the visible one, and Esc clears it, then
 * leaves it. `hotkey={false}` opts out when a page shows two.
 */
export function SearchField({ value, onChange, placeholder, hotkey = true, size = "md", className }: { value: string; onChange: (v: string) => void; placeholder: string; hotkey?: boolean; size?: "sm" | "md"; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f" || e.defaultPrevented) return;
      // offsetParent is null while the field sits in a hidden view.
      if (!input.current?.offsetParent) return;
      e.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey]);
  return (
    <label className={cx("group flex items-center gap-2 rounded-md border border-line-strong bg-surface px-2.5 hover:bg-raised focus-within:border-accent focus-within:bg-surface", size === "sm" ? "h-7" : "h-8", className ?? "w-72")}>
      <Search className="size-3.5 shrink-0 text-fg-3" />
      <input
        ref={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          if (value) onChange("");
          else e.currentTarget.blur();
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        title={hotkey ? `${placeholder} (Ctrl F)` : placeholder}
        spellCheck={false}
        autoComplete="off"
        className="w-full min-w-0 bg-transparent placeholder:text-fg-3 focus-visible:outline-none"
      />
      {hotkey && !value && size === "md" && (
        <kbd aria-hidden className="shrink-0 rounded border border-line px-1 font-sans text-meta leading-4 text-fg-3 group-focus-within:hidden">
          Ctrl F
        </kbd>
      )}
      {value && (
        <button
          type="button"
          aria-label="Clear"
          title="Clear (Esc)"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
          className="-mr-1 grid size-6 shrink-0 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg"
        >
          <X className="size-3.5" />
        </button>
      )}
    </label>
  );
}

/** One choice out of a few, all visible, each with how many items it holds. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; count?: number; tone?: "bad" }[]; label: string }) {
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = (options.findIndex((o) => o.value === value) + step + options.length) % options.length;
    onChange(options[i].value);
    (e.currentTarget.children[i] as HTMLElement).focus();
  };
  return (
    <div className="flex h-8 items-center rounded-md border border-line-strong bg-surface p-0.5" role="radiogroup" aria-label={label} onKeyDown={move}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} onClick={() => onChange(o.value)} className={cx("flex h-full items-center gap-1.5 rounded px-2.5 whitespace-nowrap", on ? "bg-hover font-medium text-fg" : "text-fg-2 hover:text-fg")}>
            {o.label}
            {o.count != null && <span className={cx("num text-meta font-normal", o.tone === "bad" && o.count > 0 ? "text-bad" : "text-fg-3")}>{o.count.toLocaleString()}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** A filter that is on or off. Quiet when on, so it never looks like the page's main action. */
export function FilterChip({ pressed, onChange, children }: { pressed: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={() => onChange(!pressed)} className={cx("inline-flex h-8 items-center gap-1.5 rounded-md border px-3 whitespace-nowrap [&>svg]:size-4", pressed ? "border-accent bg-accent/14 text-fg [&>svg]:text-accent" : "border-line-strong bg-surface text-fg-2 hover:bg-raised hover:text-fg")}>
      {children}
    </button>
  );
}

/** "288 services", or "12 of 288 services" while something is filtered out. */
export function ResultCount({ shown, total, noun, className }: { shown: number; total: number; noun: string; className?: string }) {
  return (
    <span role="status" className={cx("num text-meta text-fg-3", className)}>
      {shown === total ? total.toLocaleString() : `${shown.toLocaleString()} of ${total.toLocaleString()}`} {noun}
    </span>
  );
}

/** Shown in place of the list when the filters hide everything. */
export function NoMatches({ query, noun, onClear }: { query?: string; noun: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 border-t border-line-soft py-6">
      <p className="text-fg-2">{query?.trim() ? `No ${noun} match “${query.trim()}”.` : `No ${noun} match these filters.`}</p>
      <Button onClick={onClear}>Clear filters</Button>
    </div>
  );
}
