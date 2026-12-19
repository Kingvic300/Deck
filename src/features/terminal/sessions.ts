// Terminal sessions live outside React so their scrollback survives switching modules.
// Each session owns an xterm.js instance attached to a detached <div> that the page mounts.
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { listen } from "@tauri-apps/api/event";
import { api, isTauri } from "../../services/api";

export const THEMES: Record<string, ITheme> = {
  deck: { background: "#0b0d10", foreground: "#e6edf3", cursor: "#3cc8dc", selectionBackground: "#3cc8dc44", black: "#1d2631", brightBlack: "#6a7684", blue: "#7c9dff", cyan: "#3cc8dc", green: "#4fbf8b", magenta: "#b08cf2", red: "#ef6f6c", white: "#c9d1d9", yellow: "#e2b25b" },
  light: { background: "#ffffff", foreground: "#121820", cursor: "#0b7f90", selectionBackground: "#3cc8dc44", black: "#121820", brightBlack: "#7a8593", blue: "#3b5bdb", cyan: "#0b7f90", green: "#24935f", magenta: "#8a4bd1", red: "#c9403d", white: "#cbd2db", yellow: "#b07d16" },
  solarized: { background: "#002b36", foreground: "#93a1a1", cursor: "#93a1a1", selectionBackground: "#073642", black: "#073642", blue: "#268bd2", cyan: "#2aa198", green: "#859900", magenta: "#d33682", red: "#dc322f", white: "#eee8d5", yellow: "#b58900", brightBlack: "#586e75" },
  contrast: { background: "#000000", foreground: "#ffffff", cursor: "#ffff00", selectionBackground: "#ffffff55", black: "#000000", blue: "#5c9dff", cyan: "#00ffff", green: "#00ff7f", magenta: "#ff77ff", red: "#ff5555", white: "#ffffff", yellow: "#ffff55" },
};

export type Session = {
  id: number;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
  shell: string;
  cwd: string | null;
  exited: boolean;
  /** Set for a throwaway sandbox session: empty home in memory, nothing personal reachable. */
  sandbox: SandboxOpts | null;
};

/** A sandbox tab: network on or off, and files or folders brought in read-only. */
export type SandboxOpts = { network: boolean; files?: string[] };

export type Tab = { key: number; panes: number[]; focus: number; sandbox: SandboxOpts | null };

const sessions = new Map<number, Session>();
let tabs: Tab[] = [];
let activeTab = 0;
let tabSeq = 1;
let started = false;
const listeners = new Set<() => void>();
let snapshot = { tabs, activeTab };

function emit() {
  snapshot = { tabs: [...tabs], activeTab };
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
export const getSnapshot = () => snapshot;
export const getSession = (id: number) => sessions.get(id);

function start() {
  if (started || !isTauri) return;
  started = true;
  listen<{ id: number; data: string }>("pty-output", (e) => sessions.get(e.payload.id)?.term.write(e.payload.data));
  listen<{ id: number }>("pty-exit", (e) => {
    const s = sessions.get(e.payload.id);
    if (!s) return;
    s.exited = true;
    s.term.write(s.sandbox ? "\r\n\x1b[33m[sandbox ended: everything it wrote is gone. Press any key to close this pane]\x1b[0m\r\n" : "\r\n\x1b[2m[process exited, press any key to close this pane]\x1b[0m\r\n");
    emit();
  });
  // Keep tab titles in sync with each shell's working directory.
  setInterval(() => {
    if (document.hidden) return;
    let changed = false;
    for (const s of sessions.values()) {
      // A sandbox's folder lives in its own namespace; the outside view of it would mislead.
      if (s.exited || s.sandbox) continue;
      api
        .ptyCwd(s.id)
        .then((cwd) => {
          if (cwd !== s.cwd) {
            s.cwd = cwd;
            changed = true;
            emit();
          }
        })
        .catch(() => {});
    }
    if (changed) emit();
  }, 2000);
}

export async function createSession(opts: { shell: string | null; cwd: string | null; fontSize: number; theme: string; sandbox?: SandboxOpts | null }): Promise<Session> {
  start();
  const term = new Terminal({ fontFamily: '"JetBrains Mono", "Fira Code", "DejaVu Sans Mono", monospace', fontSize: opts.fontSize, theme: THEMES[opts.theme] ?? THEMES.deck, cursorBlink: true, scrollback: 10000, allowProposedApi: true });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new WebLinksAddon((_e, uri) => import("@tauri-apps/plugin-opener").then((o) => o.openUrl(uri))));
  const el = document.createElement("div");
  el.style.width = "100%";
  el.style.height = "100%";
  term.open(el);
  const sandbox = opts.sandbox ?? null;
  let id: number;
  try {
    id = await api.ptyOpen(opts.shell, sandbox ? null : opts.cwd, 100, 30, sandbox);
  } catch (e) {
    term.dispose();
    throw e;
  }
  const s: Session = { id, term, fit, search, el, shell: opts.shell ?? "", cwd: sandbox ? null : opts.cwd, exited: false, sandbox };
  // Say where brought-in files are, before the shell's first prompt.
  if (sandbox?.files?.length) {
    const names = sandbox.files.map((f) => `~/${f.split("/").filter(Boolean).pop()}`);
    term.write(`\x1b[33mBrought in read-only: ${names.join(", ")}\x1b[0m\r\n\x1b[2mRun a script with: sh ${names[0]}   (it cannot change the original)\x1b[0m\r\n`);
  }
  sessions.set(id, s);
  term.onData((d) => {
    if (s.exited) {
      closePane(id);
      return;
    }
    api.ptyWrite(id, d).catch(() => {});
  });
  term.onResize(({ cols, rows }) => api.ptyResize(id, cols, rows).catch(() => {}));
  // Ctrl+Shift+C / V copy and paste, like other Linux terminals.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey || !e.shiftKey) return true;
    const k = e.key.toLowerCase();
    if (k === "c") {
      const sel = term.getSelection();
      if (sel) navigator.clipboard.writeText(sel);
      return false;
    }
    if (k === "v") {
      navigator.clipboard.readText().then((t) => api.ptyWrite(id, t));
      return false;
    }
    return !["f", "t", "w", "d", "s"].includes(k);
  });
  return s;
}

/** Open the first tab once, even if the page mounts twice (React StrictMode in development). */
let opening: Promise<unknown> | null = null;
export function ensureTab(opts: Parameters<typeof createSession>[0]) {
  if (tabs.length || opening) return opening ?? Promise.resolve();
  opening = newTab(opts).finally(() => (opening = null));
  return opening;
}

export async function newTab(opts: Parameters<typeof createSession>[0]) {
  const s = await createSession(opts);
  const t = { key: tabSeq++, panes: [s.id], focus: s.id, sandbox: s.sandbox };
  tabs.push(t);
  activeTab = t.key;
  emit();
  return s;
}

export async function splitTab(tabKey: number, opts: Parameters<typeof createSession>[0]) {
  const t = tabs.find((x) => x.key === tabKey);
  if (!t || t.panes.length >= 4) return;
  const cwd = sessions.get(t.focus)?.cwd ?? opts.cwd;
  // A split of a sandbox tab is another sandbox (its own empty home), never a real shell.
  const s = await createSession({ ...opts, cwd, sandbox: t.sandbox });
  t.panes.push(s.id);
  t.focus = s.id;
  emit();
}

export function closePane(id: number) {
  const s = sessions.get(id);
  if (s) {
    api.ptyClose(id).catch(() => {});
    s.term.dispose();
    sessions.delete(id);
  }
  for (const t of tabs) t.panes = t.panes.filter((p) => p !== id);
  const before = tabs.length;
  tabs = tabs.filter((t) => t.panes.length);
  for (const t of tabs) if (!t.panes.includes(t.focus)) t.focus = t.panes[0];
  if (tabs.length !== before && !tabs.some((t) => t.key === activeTab)) activeTab = tabs[tabs.length - 1]?.key ?? 0;
  emit();
}

export function closeTab(key: number) {
  const t = tabs.find((x) => x.key === key);
  t?.panes.slice().forEach(closePane);
}

export function setActive(key: number) {
  activeTab = key;
  emit();
}

export function setFocus(tabKey: number, id: number) {
  const t = tabs.find((x) => x.key === tabKey);
  if (t && t.focus !== id) {
    t.focus = id;
    emit();
  }
}

export function applyOptions(fontSize: number, theme: string) {
  for (const s of sessions.values()) {
    s.term.options.fontSize = fontSize;
    s.term.options.theme = THEMES[theme] ?? THEMES.deck;
    try {
      s.fit.fit();
    } catch {
      /* hidden pane */
    }
  }
}
