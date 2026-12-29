// One box for three lists: every command (F1), folders to jump to (Ctrl+P), open tabs
// (Ctrl+Shift+A).
import { useEffect, useMemo, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { cx } from "../../components/ui";
import { fuzzy } from "./locations";

export type Choice = { id: string; label: string; hint?: string; shortcut?: string; icon?: LucideIcon; run: () => void };

export function Palette({ title, choices, onClose }: { title: string; choices: Choice[]; onClose: () => void }) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const list = useMemo(() => {
    if (!text.trim()) return choices.slice(0, 60);
    return choices
      .map((c) => ({ c, r: fuzzy(text, c.label) ?? (c.hint ? (fuzzy(text, c.hint) ?? NaN) + 5 : NaN) }))
      .filter((x) => !Number.isNaN(x.r))
      .sort((a, b) => a.r - b.r)
      .slice(0, 60)
      .map((x) => x.c);
  }, [text, choices]);
  const run = (c: Choice | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/40 pt-[14vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()} className="h-fit w-xl max-w-[92vw] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-black/50">
        <input
          ref={input}
          value={text}
          placeholder={title}
          aria-label={title}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setAt((i) => Math.min(list.length - 1, i + 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(0, i - 1));
            else if (e.key === "Enter") run(list[at]);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
          className="h-12 w-full border-b border-line bg-transparent px-4 text-title focus:outline-none"
          spellCheck={false}
        />
        <ul className="max-h-[50vh] overflow-y-auto p-1.5" role="listbox">
          {!list.length && <li className="px-3 py-3 text-fg-3">Nothing fits “{text}”.</li>}
          {list.map((c, i) => (
            <li
              key={c.id}
              role="option"
              aria-selected={i === at}
              ref={i === at ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
              onMouseMove={() => i !== at && setAt(i)}
              onClick={() => run(c)}
              className={cx("flex h-9 items-center gap-3 rounded-md px-3", i === at && "bg-hover")}
            >
              {c.icon && <c.icon className="size-4 shrink-0 text-fg-3" />}
              <span className="shrink-0 truncate">{c.label}</span>
              <span className="min-w-0 flex-1 truncate text-meta text-fg-3">{c.hint}</span>
              {c.shortcut && <span className="shrink-0 text-meta text-fg-3">{c.shortcut}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
