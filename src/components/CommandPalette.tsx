// Command Center (Ctrl+Space). Searches modules, actions, apps, files and folders, processes,
// ports, installed packages and automation rules from one box. Prefixes narrow the search:
// "/" files, ":" ports, "@" processes, ">" actions.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow, Camera, CornerDownLeft, Cpu, File, Folder, Moon, Network, Package, Search, SquareTerminal, Sun, BellOff, Bell, Trash2, Workflow, ListTree, History, MemoryStick, Crop,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { MODULES } from "../features/registry";
import { navigate } from "../hooks/useRoute";
import { useSettings } from "../stores/settings";
import { useMetrics } from "../stores/metrics";
import { api, isTauri } from "../services/api";
import { bytes, percent, ratio } from "../utils/format";
import { cx, Kbd } from "./ui";
import type { DesktopApp, Package as Pkg, ProcessRow, Rule, Socket } from "../types/system";
import { openPath } from "../features/file-manager/tabs";

type Item = { id: string; group: string; label: string; hint?: string; icon: LucideIcon; run: () => void; keywords?: string[]; confirm?: boolean };

export function useCommandPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.code === "Space") || (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "k")) {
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

// Data that is slow to gather is cached for the session and refreshed in the background.
const cache: { apps?: DesktopApp[]; pkgs?: Pkg[]; rules?: Rule[]; home?: string } = {};
const RECENT_KEY = "deck.palette.recent";
const recent = (): { id: string; label: string }[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const remember = (it: Item) => localStorage.setItem(RECENT_KEY, JSON.stringify([{ id: it.id, label: it.label }, ...recent().filter((r) => r.id !== it.id)].slice(0, 8)));

const GROUP_ORDER = ["Recent", "Readings", "Actions", "Modules", "Apps", "Folders", "Files", "Processes", "Ports", "Packages", "Automation"];

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const { settings, set } = useSettings();
  const m = useMetrics();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [armed, setArmed] = useState<string | null>(null);
  const [procs, setProcs] = useState<ProcessRow[]>([]);
  const [socks, setSocks] = useState<Socket[]>([]);
  const [files, setFiles] = useState<{ path: string; name: string; dir: boolean }[]>([]);
  const [searching, setSearching] = useState(false);
  const [, force] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  // Load the cached sources once per session; processes and ports fresh each time.
  useEffect(() => {
    if (!isTauri) return;
    const done = () => force((n) => n + 1);
    if (!cache.apps) api.apps().then((a) => ((cache.apps = a), done())).catch(() => {});
    if (!cache.rules) api.rules().then(([r]) => ((cache.rules = r), done())).catch(() => {});
    if (!cache.home) api.places().then((p) => ((cache.home = p[0]?.path), done())).catch(() => {});
    if (!cache.pkgs) api.installed().then((i) => ((cache.pkgs = [...(i.apt ?? []).filter((p) => p.manual), ...(i.flatpak ?? []), ...(i.snap ?? [])]), done())).catch(() => {});
    api.processes().then(setProcs).catch(() => {});
    api.sockets().then(setSocks).catch(() => {});
    return () => {
      api.cancelScans().catch(() => {});
    };
  }, []);

  const raw = query.trim();
  const prefix = /^[/:@>]/.test(raw) ? raw[0] : "";
  const q = (prefix ? raw.slice(1) : raw).trim().toLowerCase();

  // File and folder search in your home folder, debounced and cancelled on each keystroke.
  useEffect(() => {
    setFiles([]);
    if (!isTauri || !cache.home || q.length < 3 || (prefix && prefix !== "/")) return;
    const t = setTimeout(() => {
      setSearching(true);
      api.cancelScans().catch(() => {});
      api
        .search(cache.home!, q, false)
        .then((r) => setFiles(r.entries.slice(0, 40).map((e) => ({ path: e.path, name: e.name, dir: e.kind === "dir" || (e.kind === "symlink" && e.targetIsDir) }))))
        .catch(() => {})
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [q, prefix]);

  const items: Item[] = useMemo(() => {
    const out: Item[] = [];
    const dark = document.documentElement.dataset.theme === "dark";
    const actions: Item[] = [
      { id: "a:theme", group: "Actions", label: dark ? "Switch Deck to light theme" : "Switch Deck to dark theme", icon: dark ? Sun : Moon, run: () => set("theme", dark ? "light" : "dark") },
      { id: "a:dnd-on", group: "Actions", label: "Turn on do not disturb", icon: BellOff, keywords: ["focus", "notifications"], run: () => api.focusToggle(true) },
      { id: "a:dnd-off", group: "Actions", label: "Turn off do not disturb", icon: Bell, keywords: ["focus", "notifications"], run: () => api.focusToggle(false) },
      { id: "a:shot", group: "Actions", label: "Take a screenshot of the whole screen", icon: Camera, keywords: ["screen capture"], run: () => api.screenshot("full", 1) },
      { id: "a:shot-area", group: "Actions", label: "Take a screenshot of an area", icon: Crop, keywords: ["screen capture", "region"], run: () => api.screenshot("region", 0) },
      { id: "a:terminal", group: "Actions", label: "Open a terminal", icon: SquareTerminal, keywords: ["shell", "console"], run: () => navigate("terminal") },
      { id: "a:empty-trash", group: "Actions", label: "Empty the Trash", icon: Trash2, keywords: ["delete", "bin"], confirm: true, run: () => api.trashEmpty() },
      { id: "a:suspend", group: "Actions", label: "Suspend the computer", icon: Moon, keywords: ["sleep"], confirm: true, run: () => api.sleep("suspend") },
    ];
    out.push(...actions);
    for (const mod of MODULES.filter((x) => !settings.disabledModules.includes(x.id))) {
      out.push({ id: `go:${mod.id}`, group: "Modules", label: mod.section === "Settings" ? `Settings: ${mod.label}` : mod.label, hint: mod.section, icon: mod.icon, keywords: [mod.section, mod.summary, ...(mod.keywords ?? [])], run: () => navigate(mod.id) });
    }
    for (const a of cache.apps ?? []) out.push({ id: `app:${a.id}`, group: "Apps", label: a.name, hint: a.comment ?? undefined, icon: AppWindow, keywords: [a.exec ?? "", ...a.categories], run: () => api.launch(a.id) });
    for (const r of cache.rules ?? []) out.push({ id: `rule:${r.id}`, group: "Automation", label: `Run “${r.name}” now`, icon: Workflow, keywords: ["automation", "rule"], run: () => api.runRule(r.id) });
    for (const p of cache.pkgs ?? []) out.push({ id: `pkg:${p.source}:${p.id}`, group: "Packages", label: p.name, hint: `${p.source} ${p.version}`, icon: Package, keywords: [p.summary], run: () => navigate("applications", { pkg: p.name }) });
    for (const p of procs) out.push({ id: `proc:${p.pid}`, group: "Processes", label: `${p.name} (${p.pid})`, hint: `${p.user} · ${bytes(p.memory)}`, icon: ListTree, keywords: [p.command], run: () => navigate("processes", { pid: p.pid }) });
    for (const s of socks.filter((x) => x.state === "LISTEN")) out.push({ id: `port:${s.protocol}:${s.localPort}:${s.inode}`, group: "Ports", label: `Port ${s.localPort} (${s.protocol})`, hint: s.process ? `${s.process}, PID ${s.pid}` : "another user’s process", icon: Network, keywords: [String(s.localPort), s.process ?? ""], run: () => navigate("network", { tab: "ports", q: s.localPort }) });
    return out;
  }, [set, settings.theme, settings.disabledModules, procs, socks, cache.apps, cache.rules, cache.pkgs]); // eslint-disable-line react-hooks/exhaustive-deps

  const results: Item[] = useMemo(() => {
    const readings: Item[] = [];
    if (m && (!q || /^(cpu|proc|load)/.test(q))) readings.push({ id: "r:cpu", group: "Readings", label: `CPU ${percent(m.cpu.usage)} · load ${m.cpu.load[0].toFixed(2)}${m.cpu.temperature != null ? ` · ${m.cpu.temperature.toFixed(0)} °C` : ""}`, icon: Cpu, run: () => navigate("monitor") });
    if (m && (!q || /^(ram|mem)/.test(q))) readings.push({ id: "r:mem", group: "Readings", label: `Memory ${bytes(m.memory.used)} of ${bytes(m.memory.total)} (${percent(ratio(m.memory.used, m.memory.total))})`, icon: MemoryStick, run: () => navigate("monitor") });

    if (!q && !prefix) {
      const rec = recent()
        .map((r) => items.find((i) => i.id === r.id))
        .filter((x): x is Item => !!x)
        .map((x) => ({ ...x, group: "Recent", id: `recent:${x.id}` }));
      return [...rec, ...readings, ...items.filter((i) => i.group === "Actions" || i.group === "Modules")];
    }
    const allowed = (g: string) => (prefix === ">" ? g === "Actions" || g === "Automation" : prefix === ":" ? g === "Ports" : prefix === "@" ? g === "Processes" : prefix === "/" ? false : true);
    const score = (it: Item) => {
      const l = it.label.toLowerCase();
      if (l === q) return 5;
      if (l.startsWith(q)) return 4;
      if (l.split(/[\s(]/).some((w) => w.startsWith(q))) return 3;
      if (l.includes(q)) return 2;
      if (it.keywords?.some((k) => k.toLowerCase().includes(q))) return 1;
      return 0;
    };
    const scored = items.filter((i) => allowed(i.group)).map((it) => [it, score(it)] as const).filter(([, s]) => s > 0);
    // Keep each group short so one source can't drown the others.
    const perGroup = new Map<string, number>();
    const capped = scored
      .sort((a, b) => b[1] - a[1])
      .filter(([it]) => {
        const n = perGroup.get(it.group) ?? 0;
        perGroup.set(it.group, n + 1);
        return n < (prefix ? 50 : it.group === "Modules" || it.group === "Actions" ? 8 : 5);
      })
      .map(([it]) => it);
    const fileItems: Item[] = files.map((f) => ({ id: `f:${f.path}`, group: f.dir ? "Folders" : "Files", label: f.name, hint: f.path.replace(cache.home ?? "", "~"), icon: f.dir ? Folder : File, run: () => openPath(f.path, f.dir) }));
    const all = [...readings, ...capped, ...(prefix === "/" || !prefix ? fileItems : [])];
    // With something typed, readings follow the matches, so Enter opens the module that was named.
    const rank = (g: string) => (g === "Readings" ? GROUP_ORDER.indexOf("Modules") + 0.5 : GROUP_ORDER.indexOf(g));
    // A module whose name starts with the query beats actions that only mention it.
    const named = (it: Item) => it.group === "Modules" && it.label.toLowerCase().startsWith(q);
    const lead = all.some(named);
    return all.sort((a, b) => (lead ? Number(b.group === "Modules") - Number(a.group === "Modules") : 0) || rank(a.group) - rank(b.group));
  }, [items, q, prefix, files, m]);

  useEffect(() => {
    setIndex(0);
    setArmed(null);
  }, [query]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    // Actions that change something ask for a second Enter.
    if (it.confirm && armed !== it.id) {
      setArmed(it.id);
      return;
    }
    remember(it);
    onClose();
    Promise.resolve(it.run()).catch(() => {});
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-24" onMouseDown={onClose}>
      <div role="dialog" aria-label="Command Center" className="w-2xl max-w-full overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-black/50" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex h-12 items-center gap-2.5 border-b border-line px-4">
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
            placeholder="Search apps, files, modules, processes, ports, packages…"
            aria-label="Search"
            className="flex-1 bg-transparent text-title placeholder:text-fg-3 focus-visible:outline-none"
          />
          {searching && <span className="text-meta text-fg-3">searching files…</span>}
          <Kbd>Esc</Kbd>
        </div>
        <ul ref={listRef} className="max-h-120 overflow-y-auto p-1.5" role="listbox">
          {results.map((it, i) => (
            <li key={it.id} role="presentation">
              {(i === 0 || results[i - 1].group !== it.group) && <div className="px-3 pt-2 pb-1 text-meta font-medium text-fg-3">{it.group}</div>}
              <div
                data-i={i}
                role="option"
                aria-selected={i === index}
                onMouseMove={() => setIndex(i)}
                onClick={() => run(it)}
                className={cx("flex h-9 cursor-default items-center gap-3 rounded-md px-3", i === index && "bg-hover")}
              >
                <it.icon className="size-4 shrink-0 text-fg-3" />
                <span className="truncate">{it.label}</span>
                {armed === it.id ? <span className="ml-auto text-meta text-warn">Press Enter again to confirm</span> : <span className="ml-auto max-w-1/2 truncate text-meta text-fg-3">{it.hint}</span>}
                {i === index && <CornerDownLeft className="size-3.5 shrink-0 text-fg-3" />}
              </div>
            </li>
          ))}
          {!results.length && <li className="px-3 py-3 text-fg-3">{searching ? "Searching…" : `Nothing matches “${query}”.`}</li>}
        </ul>
        <div className="flex gap-4 border-t border-line px-4 py-2 text-meta text-fg-3">
          <span>
            <Kbd>/</Kbd> files
          </span>
          <span>
            <Kbd>:</Kbd> ports
          </span>
          <span>
            <Kbd>@</Kbd> processes
          </span>
          <span>
            <Kbd>&gt;</Kbd> actions
          </span>
          <span className="ml-auto flex items-center gap-1">
            <History className="size-3" /> recent items appear first
          </span>
        </div>
      </div>
    </div>
  );
}

