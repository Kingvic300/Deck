// Short messages at the foot of the window, with an optional action such as Undo. Reversible
// actions (moving to the Trash, turning a connection off) act at once and offer Undo here
// instead of asking first.
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { cx } from "./ui";
import { gsap, MOTION_OK, useGSAP } from "./Motion";

type ToastItem = { id: number; text: string; tone: "info" | "warn"; action?: { label: string; run: () => unknown }; ms: number };

let next = 1;
const listeners = new Set<(t: ToastItem[]) => void>();
let items: ToastItem[] = [];
const emit = () => listeners.forEach((l) => l(items));

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** Show a toast; returns its id. Toasts with an action stay a little longer. */
export function toast(text: string, opts: { tone?: "info" | "warn"; action?: ToastItem["action"]; ms?: number } = {}): number {
  const id = next++;
  items = [...items.slice(-2), { id, text, tone: opts.tone ?? "info", action: opts.action, ms: opts.ms ?? (opts.action ? 7000 : 4000) }];
  emit();
  return id;
}

/** Undo toast for a reversible action that already happened. */
export function undoToast(text: string, undo: () => Promise<unknown>, done = "Undone.") {
  toast(text, {
    action: {
      label: "Undo",
      run: () =>
        undo()
          .then(() => toast(done))
          .catch((e) => toast(e instanceof Error ? e.message : String(e), { tone: "warn" })),
    },
  });
}

export function Toaster() {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    return () => void listeners.delete(setList);
  }, []);
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-5 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2">
      {list.map((t) => (
        <Toast key={t.id} t={t} />
      ))}
    </div>
  );
}

function Toast({ t }: { t: ToastItem }) {
  const el = useRef<HTMLDivElement>(null);
  // Hovering pauses the countdown, so there is time to reach Undo.
  const [paused, setPaused] = useState(false);
  const { contextSafe } = useGSAP(
    () => {
      gsap.matchMedia().add(MOTION_OK, () => {
        gsap.from(el.current, { autoAlpha: 0, y: 10, scale: 0.97, duration: 0.24, ease: "power3.out" });
      });
    },
    { scope: el },
  );
  // Leaving: fade, drop and close the gap, then remove. Without motion it goes at once.
  const close = contextSafe(() => {
    if (!el.current || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return dismissToast(t.id);
    gsap.to(el.current, { autoAlpha: 0, y: 8, height: 0, marginTop: -8, paddingTop: 0, paddingBottom: 0, duration: 0.2, ease: "power2.in", overwrite: true, onComplete: () => dismissToast(t.id) });
  });
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (paused) return;
    // Through a ref: `close` is new on every render, which would start the countdown again.
    const h = window.setTimeout(() => closeRef.current(), t.ms);
    return () => window.clearTimeout(h);
  }, [paused, t]);
  return (
    <div
      ref={el}
      role="status"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="pointer-events-auto flex min-h-10 max-w-[32rem] items-center gap-3 overflow-hidden rounded-xl border border-line-strong bg-raised py-1.5 pr-1.5 pl-4 shadow-xl"
    >
      <span className={cx("min-w-0 flex-1", t.tone === "warn" ? "text-warn" : "text-fg")}>{t.text}</span>
      {t.action && (
        <button
          type="button"
          onClick={() => {
            close();
            t.action!.run();
          }}
          className="h-7 shrink-0 rounded-md px-2.5 font-medium text-accent hover:bg-accent/12"
        >
          {t.action.label}
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={close} className="grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
        <X className="size-3.5" />
      </button>
    </div>
  );
}
