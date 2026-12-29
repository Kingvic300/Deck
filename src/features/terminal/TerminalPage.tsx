import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import "@xterm/xterm/css/xterm.css";
import { ChevronDown, ChevronUp, Columns2, FileUp, Globe, Minus, Plus, Search, ShieldCheck, WifiOff, X } from "lucide-react";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { useRouteParams } from "../../hooks/useRoute";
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
  const [sbMenu, setSbMenu] = useState(false);
  const openSandbox = (network: boolean, files?: string[]) => {
    setSbMenu(false);
    setError(null);
    // Arriving from the File Manager also opens the first ordinary tab; keep the sandbox in front.
    newTab({ ...opts, sandbox: { network, files } })
      .then((sb) => {
        const t = getSnapshot().tabs.find((x) => x.panes.includes(sb.id));
        if (t) setActive(t.key);
      })
      .catch((e) => setError(errorMessage(e)));
  };
  const pickIntoSandbox = async () => {
    setSbMenu(false);
    const chosen = await pickFiles({ multiple: true, title: "Open in an offline sandbox" }).catch(() => null);
    const files = chosen == null ? [] : Array.isArray(chosen) ? chosen : [chosen];
    if (files.length) openSandbox(false, files);
  };
  const opened = useRef(false);
  // From the File Manager: #/terminal?sandbox=<path>[newline<path>…]
  // or #/terminal?cwd=<folder> for a tab that starts there.
  useRouteParams((p) => {
    if (p.cwd || p.sandbox) opened.current = true;
    if (p.cwd) newTab({ ...opts, cwd: p.cwd }).catch((e) => setError(errorMessage(e)));
    if (p.sandbox) openSandbox(p.net === "1", p.sandbox.split("\n").filter(Boolean));
  });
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
    if (!opened.current) ensureTab(opts).catch((e) => setError(errorMessage(e)));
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
      else if (k === "s") openSandbox(false);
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
                className={cx(
                  "group flex h-8 max-w-56 min-w-32 cursor-default items-center gap-2 rounded-md px-2.5",
                  t.sandbox ? (t.key === activeTab ? "bg-warn/16 text-warn" : "text-warn/80 hover:bg-warn/10") : t.key === activeTab ? "bg-hover text-fg" : "text-fg-2 hover:bg-hover",
                )}
                title={t.sandbox ? "Sandbox: empty, throwaway, erased when closed" : (s?.cwd ?? "")}
              >
                {t.sandbox ? <ShieldCheck className="size-3.5 shrink-0" /> : <span className="font-mono text-meta text-fg-3">{i + 1}</span>}
                <span className="flex-1 truncate font-mono text-meta">{t.sandbox ? `sandbox${t.sandbox.network ? " · net" : ""}` : home(s?.cwd ?? null) || (s?.shell.split("/").pop() ?? "shell")}</span>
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
          <div className="relative shrink-0">
            <button type="button" title="New sandbox tab (Ctrl Shift S)" aria-label="New sandbox tab" aria-haspopup="menu" aria-expanded={sbMenu} onClick={() => setSbMenu((o) => !o)} className={cx("flex h-8 items-center gap-1.5 rounded-md px-2 text-meta hover:bg-warn/10 hover:text-warn", sbMenu ? "bg-warn/10 text-warn" : "text-fg-3")}>
              <ShieldCheck className="size-4" /> Sandbox
            </button>
            {sbMenu && (
              <>
                <div className="fixed inset-0 z-40" onMouseDown={() => setSbMenu(false)} />
                <div role="menu" className="absolute top-full left-0 z-50 mt-1 w-80 overflow-hidden rounded-lg border border-line-strong bg-raised py-1 shadow-xl">
                  <p className="px-3 pt-2 pb-2 text-meta text-fg-3">A throwaway terminal with an empty home. Nothing in it can read your files, browsers or keys, or change your system, and everything it does is erased when you close it.</p>
                  <button type="button" role="menuitem" onClick={() => openSandbox(false)} className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-hover">
                    <WifiOff className="mt-0.5 size-4 shrink-0 text-warn" />
                    <span>
                      <span className="block font-medium">Offline sandbox</span>
                      <span className="block text-meta text-fg-3">Recommended for scripts you do not trust: they cannot download more or send anything out.</span>
                    </span>
                  </button>
                  <button type="button" role="menuitem" onClick={pickIntoSandbox} className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-hover">
                    <FileUp className="mt-0.5 size-4 shrink-0 text-warn" />
                    <span>
                      <span className="block font-medium">Open a file in a sandbox…</span>
                      <span className="block text-meta text-fg-3">The file appears read-only in the empty home, offline. Run it there; the original cannot be changed.</span>
                    </span>
                  </button>
                  <button type="button" role="menuitem" onClick={() => openSandbox(true)} className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-hover">
                    <Globe className="mt-0.5 size-4 shrink-0 text-fg-3" />
                    <span>
                      <span className="block font-medium">Sandbox with network</span>
                      <span className="block text-meta text-fg-3">For trying installers or downloads. Still no access to your files.</span>
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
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
      {tab?.sandbox && (
        <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-warn/25 bg-warn/8 px-3 text-meta">
          <ShieldCheck className="size-4 shrink-0 text-warn" />
          <span className="font-medium text-warn">Sandbox</span>
          <span className="truncate text-fg-2">
            {tab.sandbox.files?.length ? `${tab.sandbox.files.map((f) => `~/${f.split("/").filter(Boolean).pop()}`).join(", ")} read-only · ` : ""}Empty home in memory · your files, browsers and keys are not here · system is read-only · {tab.sandbox.network ? "network on" : "network off"} · erased when closed
          </span>
          <button type="button" onClick={() => closeTab(tab.key)} className="ml-auto h-6 shrink-0 rounded-md px-2 font-medium text-warn hover:bg-warn/12">
            Close and erase
          </button>
        </div>
      )}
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
        <span className="min-w-0 truncate">{focused?.sandbox ? "sandbox" : focused ? home(focused.cwd) : ""}</span>
        <span className="ml-auto shrink-0 whitespace-nowrap max-lg:hidden">Ctrl Shift C / V copy and paste · Ctrl Shift D split · Ctrl Shift T new tab · Ctrl Shift S sandbox</span>
      </div>
    </div>
  );
}
