import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { cx } from "../../components/ui";

export type MenuItem =
  | { separator: true }
  | {
      separator?: false;
      label: string;
      icon?: LucideIcon;
      run?: () => void;
      danger?: boolean;
      hidden?: boolean;
      disabled?: boolean;
      shortcut?: string;
      checked?: boolean;
      /** Colour dot, for tags. */
      dot?: string;
      /** Opens in place of the menu, with a way back. */
      sub?: MenuItem[];
    };

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<{ label: string; items: MenuItem[] } | null>(null);
  const visible = (sub?.items ?? items).filter((i) => i.separator || !i.hidden);
  // Drop separators at the edges or next to each other.
  const clean = visible.filter((it, i, a) => !it.separator || (i > 0 && i < a.length - 1 && !a[i - 1].separator));

  // Keep the menu inside the window.
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y, sub]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const end = () => close.current();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      end();
    };
    window.addEventListener("mousedown", end);
    window.addEventListener("blur", end);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", end);
      window.removeEventListener("blur", end);
      window.removeEventListener("keydown", onKey, true);
      before?.focus?.({ preventScroll: true });
    };
  }, []);
  useEffect(() => ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus(), [sub]);

  const row = "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent";
  return createPortal(
    <div
      ref={ref}
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-50 max-h-[calc(100vh-8px)] min-w-56 overflow-y-auto rounded-lg border border-line-strong bg-surface p-1 shadow-xl shadow-black/40"
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        const i = btns.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "ArrowDown") btns[(i + 1) % btns.length]?.focus();
        else if (e.key === "ArrowUp") btns[(i - 1 + btns.length) % btns.length]?.focus();
        else if (e.key === "ArrowRight" && btns[i]?.dataset.sub) btns[i].click();
        else if (e.key === "ArrowLeft" && sub) setSub(null);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {sub && (
        <button type="button" className={cx(row, "text-fg-3")} onClick={() => setSub(null)}>
          <ChevronLeft className="size-4" /> {sub.label}
        </button>
      )}
      {clean.map((it, i) =>
        it.separator ? (
          <div key={i} className="my-1 border-t border-line" role="separator" />
        ) : (
          <button
            key={it.label}
            type="button"
            role={it.checked == null ? "menuitem" : "menuitemradio"}
            aria-checked={it.checked}
            disabled={it.disabled}
            data-sub={it.sub ? "1" : undefined}
            onClick={() => {
              if (it.sub) return setSub({ label: it.label, items: it.sub });
              onClose();
              it.run?.();
            }}
            className={cx(row, it.danger && "text-bad")}
          >
            {it.dot ? <span className="mx-0.5 size-3 rounded-full" style={{ background: it.dot }} /> : it.icon ? <it.icon className={cx("size-4", it.danger ? "text-bad" : "text-fg-3")} /> : it.checked != null && <span className="size-4" />}
            <span className="flex-1 truncate">{it.label}</span>
            {it.checked && <Check className="size-4 text-accent" />}
            {it.shortcut && <span className="text-meta text-fg-3">{it.shortcut}</span>}
            {it.sub && <ChevronRight className="size-4 text-fg-3" />}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
