import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import "@xterm/xterm/css/xterm.css";
import { ChevronDown, ChevronUp, Columns2, Minus, Plus, Search, X } from "lucide-react";
import { api, errorMessage, isTauri } from "../../services/api";
import { useSettings } from "../../stores/settings";
import { cx, Notice } from "../../components/ui";
import { Select } from "../../components/Select";
import { applyOptions, closePane, closeTab, ensureTab, getSession, getSnapshot, newTab, setActive, setFocus, splitTab, subscribe, THEMES } from "./sessions";

const home = (p: string | null) => (p ? p.replace(/^\/home\/[^/]+/, "~") : "");

function Pane({ id, tabKey, focused, visible }: { id: number; tabKey: number; focused: boolean; visible: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const s = getSession(id);
    const el = host.current;
    if (!s || !el) return;
    el.appendChild(s.el);
    const fit = () => {
      if (el.offsetWidth > 0) {
        try {
          s.fit.fit();
        } catch {
          /* not ready */
        }
      }
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => {
      ro.disconnect();
      if (s.el.parentElement === el) el.removeChild(s.el);
    };
  }, [id]);
  useEffect(() => {
    const s = getSession(id);
    if (visible && focused && s) {
      try {
        s.fit.fit();
      } catch {
        /* */
      }
      s.term.focus();
    }
  }, [visible, focused, id]);
  return <div ref={host} onMouseDown={() => setFocus(tabKey, id)} className={cx("min-h-0 min-w-0 flex-1 p-1.5", focused ? "" : "opacity-80")} />;
}

export default function TerminalPage() {
  const { settings, set } = useSettings();
  const { tabs, activeTab } = useSyncExternalStore(subscribe, getSnapshot);
  const [shells, setShells] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const opts = { shell: settings.terminalShell || null, cwd: null, fontSize: settings.terminalFontSize, theme: settings.terminalTheme };

  useEffect(() => {
    if (!isTauri) return;
    api.ptyShells().then(([list, def]) => {
      setShells(list);
      // $SHELL may be /usr/bin/zsh while /etc/shells lists /bin/zsh: match them up.
      const norm = (x: string) => x.replace(/^\/usr/, "");
      const want = settings.terminalShell || def;
      const match = want ? list.find((x) => norm(x) === norm(want)) : undefined;
      if (match && match !== settings.terminalShell) set("terminalShell", match).catch(() => {});
    });
    ensureTab(opts).catch((e) => setError(errorMessage(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => applyOptions(settings.terminalFontSize, settings.terminalTheme), [settings.terminalFontSize, settings.terminalTheme]);

  const tab = tabs.find((t) => t.key === activeTab);
  const focused = tab ? getSession(tab.focus) : undefined;

  // Ctrl+Shift+T new tab, Ctrl+Shift+W close pane, Ctrl+Shift+D split, Ctrl+Shift+F find.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === "t") newTab(opts).catch((x) => setError(errorMessage(x)));
      else if (k === "w" && tab) closePane(tab.focus);
      else if (k === "d" && tab) splitTab(tab.key, opts);
      else if (k === "f") setFind((f) => (f == null ? "" : null));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!isTauri) return <Notice tone="warn">The terminal needs the desktop app.</Notice>;
  const bg = THEMES[settings.terminalTheme]?.background ?? "#0b0d10";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-chrome px-2">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" role="tablist">
          {tabs.map((t, i) => {
            const s = getSession(t.focus);
            return (
              <div
                key={t.key}
                role="tab"
                aria-selected={t.key === activeTab}
                onMouseDown={(e) => (e.button === 1 ? closeTab(t.key) : setActive(t.key))}
                className={cx("group flex h-8 max-w-56 min-w-32 cursor-default items-center gap-2 rounded-md px-2.5", t.key === activeTab ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover")}
                title={s?.cwd ?? ""}
              >
                <span className="font-mono text-meta text-fg-3">{i + 1}</span>
                <span className="flex-1 truncate font-mono text-meta">{home(s?.cwd ?? null) || (s?.shell.split("/").pop() ?? "shell")}</span>
                {t.panes.length > 1 && <span className="text-meta text-fg-3">{t.panes.length}</span>}
                <button type="button" aria-label="Close tab" onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTab(t.key)} className={cx("text-fg-3 hover:text-fg", t.key !== activeTab && "opacity-0 group-hover:opacity-100")}>
                  <X className="size-3.5" />
                </button>
              </div>
            );
          })}
          <button type="button" title="New tab (Ctrl Shift T)" aria-label="New tab" onClick={() => newTab(opts).catch((e) => setError(errorMessage(e)))} className="grid size-8 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
            <Plus className="size-4" />
          </button>
        </div>
        <button type="button" title="Split pane (Ctrl Shift D)" aria-label="Split pane" disabled={!tab || tab.panes.length >= 4} onClick={() => tab && splitTab(tab.key, opts)} className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg disabled:opacity-30">
          <Columns2 className="size-4" />
        </button>
        <button type="button" title="Find (Ctrl Shift F)" aria-label="Find" onClick={() => setFind((f) => (f == null ? "" : null))} className={cx("grid size-8 place-items-center rounded-md hover:bg-hover hover:text-fg", find != null ? "text-fg" : "text-fg-3")}>
          <Search className="size-4" />
        </button>
        <span className="mx-1 h-5 w-px bg-line" />
        <button type="button" title="Smaller text" aria-label="Smaller text" onClick={() => set("terminalFontSize", Math.max(9, settings.terminalFontSize - 1))} className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
          <Minus className="size-4" />
        </button>
        <span className="num w-6 text-center font-mono text-meta text-fg-2">{settings.terminalFontSize}</span>
        <button type="button" title="Larger text" aria-label="Larger text" onClick={() => set("terminalFontSize", Math.min(28, settings.terminalFontSize + 1))} className="grid size-8 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
          <Plus className="size-4" />
        </button>
        <Select size="sm" label="Theme" value={settings.terminalTheme} onChange={(v) => set("terminalTheme", v)} options={[{ value: "deck", label: "Deck" }, { value: "light", label: "Light" }, { value: "solarized", label: "Solarized" }, { value: "contrast", label: "High contrast" }]} />
        <Select size="sm" label="Shell for new tabs" value={settings.terminalShell || null} onChange={(v) => set("terminalShell", v)} options={shells.map((s) => ({ value: s, label: s.split("/").pop()!, hint: s }))} />
      </div>
      {find != null && (
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
          <Search className="size-3.5 text-fg-3" />
          <input
            autoFocus
            value={find}
            onChange={(e) => {
              setFind(e.target.value);
              focused?.search.findNext(e.target.value, { incremental: true });
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.shiftKey ? focused?.search.findPrevious(find) : focused?.search.findNext(find));
              if (e.key === "Escape") {
                setFind(null);
                focused?.term.focus();
              }
            }}
            placeholder="Find in output"
            className="w-72 bg-transparent font-mono focus-visible:outline-none"
          />
          <button type="button" aria-label="Previous" onClick={() => focused?.search.findPrevious(find)} className="text-fg-3 hover:text-fg">
            <ChevronUp className="size-4" />
          </button>
          <button type="button" aria-label="Next" onClick={() => focused?.search.findNext(find)} className="text-fg-3 hover:text-fg">
            <ChevronDown className="size-4" />
          </button>
        </div>
      )}
      {error && <div className="border-b border-bad/30 bg-bad/8 px-3 py-2">{error}</div>}
      <div className="relative min-h-0 flex-1" style={{ background: bg }}>
        {tabs.length === 0 && (
          <div className="grid h-full place-items-center">
            <div className="text-center">
              <p className="mb-3 text-fg-2">No terminal open.</p>
              <button type="button" onClick={() => newTab(opts).catch((e) => setError(errorMessage(e)))} className="h-8 rounded-md bg-accent px-4 font-medium text-on-accent hover:brightness-110">
                New terminal
              </button>
            </div>
          </div>
        )}
        {tabs.map((t) => (
          <div key={t.key} className={cx("absolute inset-0 flex", t.key === activeTab ? "" : "invisible")}>
            {t.panes.map((id, i) => (
              <div key={id} className={cx("flex min-w-0 flex-1", i > 0 && "border-l border-line-strong")}>
                <Pane id={id} tabKey={t.key} focused={t.focus === id} visible={t.key === activeTab} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-line px-3 text-meta text-fg-3">
        <span>{focused ? home(focused.cwd) : ""}</span>
        <span className="ml-auto">Ctrl Shift C / V copy and paste · Ctrl Shift D split · Ctrl Shift T new tab</span>
      </div>
    </div>
  );
}
