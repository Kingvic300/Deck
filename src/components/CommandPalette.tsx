// Ctrl+Space command palette. Phase 1 covers navigation and the actions that already exist;
// file, package and process search plug in here as those modules ship.
import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownLeft, Moon, Search, Sun } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { MODULES } from "../features/registry";
import { navigate } from "../hooks/useRoute";
import { useSettings } from "../stores/settings";
import { cx, Kbd } from "./ui";

type Item = { id: string; label: string; hint: string; icon: LucideIcon; run: () => void; keywords?: string[] };

export function useCommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.code === "Space") || (e.ctrlKey && e.key.toLowerCase() === "k")) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("deck:palette", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("deck:palette", onOpen);
    };
  }, []);
  return { open, close: () => setOpen(false) };
}

export const openPalette = () => window.dispatchEvent(new Event("deck:palette"));

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { settings, set } = useSettings();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  const items: Item[] = useMemo(() => {
    const nav: Item[] = MODULES.map((m) => ({
      id: `go:${m.id}`,
      label: m.section === "Settings" ? `Settings: ${m.label}` : m.label,
      hint: m.status === "planned" ? "Not started" : m.section,
      icon: m.icon,
      keywords: [m.section, m.summary, ...(m.keywords ?? [])],
      run: () => navigate(m.id),
    }));
    const dark = document.documentElement.dataset.theme === "dark";
    const actions: Item[] = [
      { id: "theme", label: dark ? "Switch to light theme" : "Switch to dark theme", hint: "Action", icon: dark ? Sun : Moon, run: () => set("theme", dark ? "light" : "dark") },
    ];
    return [...actions, ...nav];
  }, [set, settings.theme]);

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return items;
    const score = (it: Item) => {
      const l = it.label.toLowerCase();
      if (l.startsWith(q)) return 3;
      if (l.includes(q)) return 2;
      if (it.keywords?.some((k) => k.toLowerCase().includes(q))) return 1;
      return 0;
    };
    return items
      .map((it) => [it, score(it)] as const)
      .filter(([, s]) => s > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([it]) => it);
  }, [items, q]);

  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    it.run();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[12vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="Command Center"
        className="w-[600px] max-w-[92vw] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-black/50"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-line px-4 focus-within:border-accent">
          <Search className="size-4 text-fg-3" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") run(results[index]);
              else if (e.key === "Escape") onClose();
            }}
            placeholder="Go to a module or run an action…"
            className="flex-1 bg-transparent text-title placeholder:text-fg-3 focus-visible:outline-none"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul ref={listRef} className="max-h-[50vh] overflow-y-auto p-1.5" role="listbox">
          {results.map((it, i) => (
            <li
              key={it.id}
              data-i={i}
              role="option"
              aria-selected={i === index}
              onMouseMove={() => setIndex(i)}
              onClick={() => run(it)}
              className={cx("flex h-9 cursor-default items-center gap-3 rounded-md px-3", i === index ? "bg-hover" : "")}
            >
              <it.icon className="size-4 text-fg-3" />
              <span className="truncate">{it.label}</span>
              <span className="ml-auto text-meta text-fg-3">{it.hint}</span>
              {i === index && <CornerDownLeft className="size-3.5 text-fg-3" />}
            </li>
          ))}
          {!results.length && <li className="px-3 py-3 text-fg-3">Nothing matches “{query}”.</li>}
        </ul>
      </div>
    </div>
  );
}
