// Custom dropdown that replaces the native <select>, which GTK's WebKit draws in the system
// theme. Keyboard: Enter/Space/↓ opens, ↑↓ move, Home/End, type-ahead, Enter picks, Esc closes.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { cx } from "./ui";

export type Option<T extends string | number> = { value: T; label: ReactNode; hint?: ReactNode; text?: string };

export function Select<T extends string | number>({
  value,
  options,
  onChange,
  label,
  prefix,
  placeholder = "Choose…",
  className,
  size = "md",
  disabled,
}: {
  value: T | null;
  options: Option<T>[];
  onChange: (v: T) => void;
  /** Accessible name. */
  label: string;
  /** Small text inside the button before the value, e.g. "in". */
  prefix?: ReactNode;
  placeholder?: string;
  className?: string;
  size?: "sm" | "md";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const id = useId();
  const current = options.find((o) => o.value === value);

  const show = () => {
    if (disabled) return;
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (i: number) => {
    const o = options[i];
    if (o) onChange(o.value);
    setOpen(false);
    btn.current?.focus();
  };

  // Place the list under the button, or above it when there is no room below.
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const h = Math.min(320, options.length * 34 + 8);
    const up = r.bottom + h + 8 > window.innerHeight && r.top > h + 8;
    setPos({ left: r.left, top: up ? r.top - h - 4 : r.bottom + 4, width: Math.max(r.width, 180), up });
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = (e: Event) => !list.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", () => setOpen(false), { once: true });
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (!open) {
      if (k === "Enter" || k === " " || k === "ArrowDown" || k === "ArrowUp") {
        e.preventDefault();
        show();
      }
      return;
    }
    if (k === "ArrowDown") setActive((i) => Math.min(options.length - 1, i + 1));
    else if (k === "ArrowUp") setActive((i) => Math.max(0, i - 1));
    else if (k === "Home") setActive(0);
    else if (k === "End") setActive(options.length - 1);
    else if (k === "Enter" || k === " ") pick(active);
    else if (k === "Escape" || k === "Tab") {
      setOpen(false);
      if (k === "Tab") return;
    } else if (k.length === 1) {
      // Type-ahead: jump to the first option starting with the typed letters.
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + k.toLowerCase(), at: now };
      const i = options.findIndex((o) => (o.text ?? String(o.label)).toLowerCase().startsWith(typed.current.text));
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
        className={cx(
          "inline-flex min-w-0 items-center gap-1.5 rounded-md border border-line-strong bg-raised text-left hover:bg-hover disabled:opacity-50",
          size === "sm" ? "h-7 px-2" : "h-8 px-2.5",
          open && "border-accent",
          className,
        )}
      >
        {prefix && <span className="shrink-0 text-fg-3">{prefix}</span>}
        <span className={cx("min-w-0 flex-1 truncate", !current && "text-fg-3")}>{current?.label ?? placeholder}</span>
        <ChevronDown className={cx("size-3.5 shrink-0 text-fg-3 transition-transform", open && "rotate-180")} />
      </button>
      {open &&
        pos &&
        createPortal(
          <ul
            ref={list}
            id={id}
            role="listbox"
            aria-label={label}
            tabIndex={-1}
            onKeyDown={onKey}
            style={{ left: pos.left, top: pos.top, minWidth: pos.width }}
            className="fixed z-[60] max-h-80 max-w-[28rem] overflow-y-auto rounded-md border border-line-strong bg-surface p-1 shadow-xl shadow-black/40"
          >
            {options.map((o, i) => {
              const selected = o.value === value;
              return (
                <li
                  key={String(o.value)}
                  data-i={i}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(i)}
                  className={cx("flex min-h-8 cursor-default items-center gap-2 rounded px-2.5 py-1", i === active && "bg-hover")}
                >
                  <span className="min-w-0 flex-1">
                    <span className={cx("block truncate", selected && "font-medium")}>{o.label}</span>
                    {o.hint && <span className="block truncate text-meta text-fg-3">{o.hint}</span>}
                  </span>
                  {selected && <Check className="size-3.5 shrink-0 text-accent" />}
                </li>
              );
            })}
          </ul>,
          document.body,
        )}
    </>
  );
}
