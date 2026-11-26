import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "../../components/ui";

export type MenuItem =
  | { separator: true }
  | { separator?: false; label: string; icon?: LucideIcon; run: () => void; danger?: boolean; hidden?: boolean; shortcut?: string };

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const visible = items.filter((i) => i.separator || !i.hidden);
  // Drop separators at the edges or next to each other.
  const clean = visible.filter((it, i, a) => !it.separator || (i > 0 && i < a.length - 1 && !a[i - 1].separator));

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: Math.min(x, window.innerWidth - r.width - 4), y: Math.min(y, window.innerHeight - r.height - 4) });
  }, [x, y]);

  useEffect(() => {
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-50 min-w-52 rounded-md border border-line-strong bg-surface p-1 shadow-xl shadow-black/40"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") btns[(i + 1) % btns.length]?.focus();
        else if (e.key === "ArrowUp") btns[(i - 1 + btns.length) % btns.length]?.focus();
        else return;
        e.preventDefault();
      }}
    >
      {clean.map((it, i) =>
        it.separator ? (
          <div key={i} className="my-1 border-t border-line" role="separator" />
        ) : (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              it.run();
            }}
            className={cx("flex h-8 w-full items-center gap-2.5 rounded px-2.5 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none", it.danger && "text-bad")}
          >
            {it.icon && <it.icon className={cx("size-4", it.danger ? "text-bad" : "text-fg-3")} />}
            <span className="flex-1">{it.label}</span>
            {it.shortcut && <span className="text-meta text-fg-3">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
