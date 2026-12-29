// File manager shell: tabs, the address row, places column, panes and the shelf. A tab holds one
// or two folder panes, or a file open in Deck's viewer. The trash is a view inside the file
// manager (#/files?view=trash).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Columns2, Command as CommandIcon, Copy, Folder, Home, ListChecks, PanelLeft, Pin, PinOff, Plus, RotateCcw, Save, Search, Share2, Tag, TextCursorInput, Trash2, X } from "lucide-react";
import { api, errorMessage, isTauri } from "../../services/api";
import { files } from "../../services/files";
import { useRouteParams } from "../../hooks/useRoute";
import { useSettings } from "../../stores/settings";
import { useMetrics } from "../../stores/metrics";
import { TAB_SLOT } from "../../components/TopBar";
import { cx, Notice } from "../../components/ui";
import { PromptDialog } from "../../components/dialog";
import { toast } from "../../components/Toast";
import type { Place } from "../../types/system";
import { keysFree, pressed, warn } from "./actions";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { FilesSettings } from "./FilesSettings";
import { FileTab } from "./FileTab";
import { iconFor } from "./icons";
import { active as running, ConflictDialog, JobBar, share, StatusCenter } from "./Jobs";
import { HOME, isReal, locationName } from "./locations";
import { NearbyDialog } from "./Nearby";
import { Palette, type Choice } from "./Palette";
import { Pane, Tool, type Compared, type NavRequest, type PaneHandle } from "./Pane";
import { isUserDrive, Places, useTrashCount } from "./Places";
import { RulesDialog } from "./Rules";
import { Shelf } from "./Shelf";
import { changed, startStore, useJobs, useVersion } from "./store";
import { baseName, dirName, fromSession, newTabId, onTabs, restore, savedTabs, saveTabs, toSession, type Tab } from "./tabs";
import { TrashView } from "./Trash";

type Side = "left" | "right";
type Over = { kind: "settings" | "commands" | "jump" | "tabs" | "save-session" } | { kind: "rules"; folder: string } | { kind: "nearby"; paths: string[] } | { kind: "name"; tab: Tab } | null;

/** Closed tabs, newest last, for Ctrl+Shift+T. */
const closed: Tab[] = [];

const tabLabel = (t: Tab, dual: boolean) => t.name ?? (t.file ? baseName(t.file) : dual && t.left !== t.right ? `${locationName(t.left)} · ${locationName(t.right)}` : locationName(t.left));

export default function FileManager() {
  const { settings, set, loaded } = useSettings();
  if (!isTauri) return <Notice tone="warn">The file manager needs the desktop app (`npm run tauri dev`).</Notice>;
  // The session of last time is in the settings.
  return loaded ? <Manager settings={settings} set={set} /> : null;
}

function Manager({ settings, set }: Pick<ReturnType<typeof useSettings>, "settings" | "set">) {
  const [first] = useState(() => {
    const s = restore(settings.filesRestoreTabs ? settings.filesSession : null) ?? savedTabs();
    if (s?.tabs.length) return s;
    const t = { id: newTabId(), left: HOME, right: HOME };
    return { tabs: [t], active: t.id, dual: false };
  });
  const [inTrash, setInTrash] = useState(false);
  useRouteParams((p) => setInTrash(p.view === "trash"));
  const [places, setPlaces] = useState<Place[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(first.tabs);
  const [active, setActive] = useState(first.active);
  const [dual, setDual] = useState(first.dual);
  // The folder tab behind an open file. It stays mounted, so closing the file returns to the
  // same scroll position, selection and history.
  const [folderId, setFolderId] = useState<number | null>(null);
  const [focus, setFocus] = useState<Side>("left");
  const [request, setRequest] = useState<{ left: NavRequest; right: NavRequest }>({ left: null, right: null });
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const [over, setOver] = useState<Over>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [center, setCenter] = useState(false);
  const [dragTab, setDragTab] = useState<number | null>(null);
  const [compared, setCompared] = useState<Compared>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById(TAB_SLOT)), []);
  const handle = useRef<PaneHandle | null>(null);
  const version = useVersion();
  const trashCount = useTrashCount(version);
  const jobs = useJobs().filter(running);
  const mounts = useMetrics()?.mounts;

  useEffect(startStore, []);
  useEffect(() => {
    api.places().then(setPlaces, warn);
  }, []);

  useEffect(() => {
    const state = { tabs, active, dual };
    saveTabs(state);
    const t = setTimeout(() => set("filesSession", toSession(state)).catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [tabs, active, dual, set]);
  const still = () => setRequest({ left: null, right: null });
  useEffect(
    () =>
      onTabs((s) => {
        setTabs(s.tabs);
        setActive(s.active);
        setInTrash(false);
        still();
      }),
    [],
  );

  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  const folder = tab.file ? (tabs.find((t) => t.id === folderId && !t.file) ?? tabs.find((t) => !t.file)) : tab;
  const tabId = folder?.id;
  useEffect(() => {
    if (tabId != null) setFolderId(tabId);
  }, [tabId]);
  const side: Side = dual ? focus : "left";

  const setTabPath = useCallback((id: number, s: Side, p: string) => {
    setTabs((ts) => (ts.some((t) => t.id === id && t[s] !== p) ? ts.map((t) => (t.id === id ? { ...t, [s]: p } : t)) : ts));
  }, []);
  const onLeftPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "left", p), [tabId, setTabPath]);
  const onRightPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "right", p), [tabId, setTabPath]);

  const showTab = (id: number) => {
    setInTrash(false);
    setActive(id);
    still();
  };
  const addTab = (t: Omit<Tab, "id">, stay = false) => {
    const next = { ...t, id: newTabId() };
    const at = tabs.findIndex((x) => x.id === tab.id);
    setTabs((ts) => [...ts.slice(0, at + 1), next, ...ts.slice(at + 1)]);
    if (!stay) showTab(next.id);
  };
  const openTab = (p: string) => addTab({ left: p, right: p });
  const goPlace = (p: string) => {
    if (inTrash) {
      // Leave the trash and show the folder in the current tab.
      setInTrash(false);
      setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, left: p, right: dual ? t.right : p, file: undefined } : t)));
      return still();
    }
    if (tab.file) {
      // Keep the file open and show the place in a folder tab: the one behind it, or a new one.
      if (!folder) return openTab(p);
      setActive(folder.id);
    }
    setRequest((r) => ({ ...r, [side]: { path: p, seq: (r[side]?.seq ?? 0) + 1 } }));
  };

  const closeTabs = (ids: number[]) => {
    const gone = tabs.filter((t) => ids.includes(t.id) && !t.pinned);
    if (!gone.length) return;
    closed.push(...gone);
    let next = tabs.filter((t) => !gone.includes(t));
    if (!next.length) {
      // The last tab stays, as a folder: closing a lone file shows the folder it is in.
      const last = gone[gone.length - 1];
      if (!last.file) closed.pop();
      const p = last.file ? last.left : HOME;
      next = [{ id: newTabId(), left: p, right: p }];
    }
    setTabs(next);
    if (!next.some((t) => t.id === tab.id)) {
      const i = tabs.findIndex((t) => t.id === tab.id);
      setActive(next[Math.min(next.length - 1, Math.max(0, i - 1))].id);
    }
    still();
  };
  const reopen = () => {
    const t = closed.pop();
    if (t) addTab(t);
  };
  const patch = (id: number, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const openSession = (name: string) => {
    const s = fromSession(settings.filesSessions[name]);
    if (!s) return;
    closed.push(...tabs);
    setTabs(s.tabs);
    setDual(s.dual);
    showTab(s.active);
  };
  const step = (d: number) => {
    const i = tabs.findIndex((t) => t.id === tab.id);
    showTab(tabs[(i + d + tabs.length) % tabs.length].id);
  };

  const compare = (how: { contents: boolean; deep: boolean } | null) => {
    if (!how || !folder) return setCompared(null);
    const { left, right } = folder;
    files.compare(left, right, how.contents, how.deep).then((result) => setCompared({ left, right, result }), warn);
  };
  // Any change on disk or of folder makes the comparison old.
  useEffect(() => setCompared(null), [version, folder?.left, folder?.right, dual]);

  const jump = () => {
    api.recentFiles().then((r) => setRecent([...new Set(r.map(([p]) => dirName(p)))]), () => {});
    setOver({ kind: "jump" });
  };
  const own: { id: string; label: string; icon: Choice["icon"]; keys?: string[]; run: () => void; off?: boolean }[] = [
    { id: "s-new", label: "New tab", icon: Plus, keys: ["Ctrl+T"], run: () => openTab(HOME) },
    { id: "s-close", label: "Close tab", icon: X, keys: ["Ctrl+W"], run: () => closeTabs([tab.id]) },
    { id: "s-reopen", label: "Reopen the last closed tab", icon: RotateCcw, keys: ["Ctrl+Shift+T"], run: reopen, off: !closed.length },
    { id: "s-next", label: "Next tab", icon: Folder, keys: ["Ctrl+Tab"], run: () => step(1) },
    { id: "s-prev", label: "Previous tab", icon: Folder, keys: ["Ctrl+Shift+Tab"], run: () => step(-1) },
    { id: "s-dup", label: "Duplicate tab", icon: Copy, run: () => addTab(tab) },
    { id: "s-find", label: "Find a tab…", icon: Search, keys: ["Ctrl+Shift+A"], run: () => setOver({ kind: "tabs" }) },
    { id: "s-jump", label: "Go to a folder…", icon: Folder, keys: ["Ctrl+P"], run: jump },
    { id: "s-commands", label: "All commands…", icon: CommandIcon, keys: ["F1", "Ctrl+Shift+P"], run: () => setOver({ kind: "commands" }) },
    { id: "s-dual", label: dual ? "One pane" : "Two panes", icon: Columns2, keys: ["F3"], run: () => setDual(!dual), off: !!tab.file || inTrash },
    { id: "s-side", label: settings.filesSidebar ? "Hide the places column" : "Show the places column", icon: PanelLeft, keys: ["F9"], run: () => void set("filesSidebar", !settings.filesSidebar).catch(warn) },
    { id: "s-save", label: "Save these tabs as a session…", icon: Save, run: () => setOver({ kind: "save-session" }) },
    { id: "s-share", label: "Network sharing…", icon: Share2, run: () => setOver({ kind: "nearby", paths: [] }) },
    { id: "s-trash", label: "Open the Trash", icon: Trash2, run: () => setInTrash(true) },
    { id: "s-settings", label: "File manager settings…", icon: TextCursorInput, run: () => setOver({ kind: "settings" }) },
  ];
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e) => {
    const c = own.find((x) => !x.off && x.keys?.some((k) => pressed(e, k)));
    if (!c || !keysFree(e)) return;
    e.preventDefault();
    c.run();
  };
  useEffect(() => {
    const cb = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", cb);
    return () => window.removeEventListener("keydown", cb);
  }, []);

  const current = inTrash || tab.file ? null : tab[side];
  const show = (k: string[] | undefined) => k?.[0].replace(/\+/g, " ").replace("Arrow", "");
  const choices = (): Choice[] => {
    if (over?.kind === "tabs") return tabs.map((t) => ({ id: String(t.id), label: tabLabel(t, dual), hint: t.file ?? t.left, icon: t.file ? iconFor({ kind: "file", targetIsDir: false, name: t.file }) : Folder, run: () => showTab(t.id) }));
    if (over?.kind === "jump") {
      const list = [HOME, ...places.map((p) => p.path), ...settings.filesPinned, ...(mounts ?? []).filter(isUserDrive).map((m) => m.mountPoint), ...tabs.map((t) => t.left), ...recent];
      return [...new Set(list)].map((p) => ({ id: p, label: locationName(p), hint: isReal(p) ? p : undefined, icon: p === HOME ? Home : p.startsWith("tag:") ? Tag : Folder, run: () => goPlace(p) }));
    }
    const pane = !inTrash && !tab.file ? (handle.current?.commands ?? []) : [];
    return [...pane.filter((c) => c.enabled), ...own.filter((c) => !c.off)].map((c) => ({ id: c.id, label: c.label.replace(/…$/, ""), icon: c.icon, shortcut: show(c.keys), run: c.run }));
  };

  const tabMenu = (t: Tab): MenuItem[] => [
    { label: "Duplicate", icon: Copy, run: () => addTab(t) },
    { label: t.pinned ? "Unpin" : "Pin", icon: t.pinned ? PinOff : Pin, run: () => patch(t.id, { pinned: !t.pinned }) },
    { label: "Name…", icon: TextCursorInput, run: () => setOver({ kind: "name", tab: t }) },
    { separator: true },
    { label: "Close", icon: X, run: () => closeTabs([t.id]), disabled: t.pinned, shortcut: "Ctrl W" },
    { label: "Close the others", run: () => closeTabs(tabs.filter((x) => x.id !== t.id).map((x) => x.id)), disabled: tabs.length < 2 },
    { label: "Close to the right", run: () => closeTabs(tabs.slice(tabs.indexOf(t) + 1).map((x) => x.id)), disabled: tabs.indexOf(t) === tabs.length - 1 },
    { label: "Reopen closed tab", icon: RotateCcw, run: reopen, disabled: !closed.length, shortcut: "Ctrl Shift T" },
  ];
  const sessions = Object.keys(settings.filesSessions);
  const without = (name: string) => Object.fromEntries(Object.entries(settings.filesSessions).filter(([k]) => k !== name));
  const stripMenu = (): MenuItem[] => [
    { label: "Reopen closed tab", icon: RotateCcw, run: reopen, disabled: !closed.length, shortcut: "Ctrl Shift T" },
    { label: "Find a tab…", icon: Search, run: () => setOver({ kind: "tabs" }), shortcut: "Ctrl Shift A" },
    { separator: true },
    { label: "Save these tabs as…", icon: Save, run: () => setOver({ kind: "save-session" }) },
    ...sessions.map((s): MenuItem => ({ label: s, icon: Folder, run: () => openSession(s) })),
    { label: "Remove a session", icon: Trash2, hidden: !sessions.length, sub: sessions.map((s) => ({ label: s, danger: true, run: () => void set("filesSessions", without(s)).catch(warn) })) },
  ];

  const total = jobs.length ? share(jobs[0]) : null;
  const pane = (s: Side) => (
    <Pane
      key={`${folder!.id}-${s}`}
      id={`${folder!.id}-${s}`}
      side={s}
      initialPath={folder![s]}
      request={request[s]}
      focused={side === s}
      active={!tab.file && !over}
      places={places}
      bar={bar}
      onFocus={() => setFocus(s)}
      onPath={s === "left" ? onLeftPath : onRightPath}
      onOpenTab={openTab}
      other={dual ? folder![s === "left" ? "right" : "left"] : null}
      compared={compared}
      onCompare={compare}
      onSend={(paths) => setOver({ kind: "nearby", paths })}
      onRules={(f) => setOver({ kind: "rules", folder: f })}
      handle={handle}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col" data-files>
      {/* Tabs, in Deck's top bar */}
      {slot && createPortal(<div className="flex min-w-0 flex-1 items-end gap-1 pl-1">
        <div className="mb-2.5">
          <Tool label={`${settings.filesSidebar ? "Hide" : "Show"} the places column (F9)`} pressed={settings.filesSidebar} onClick={() => set("filesSidebar", !settings.filesSidebar).catch(warn)}>
            <PanelLeft />
          </Tool>
        </div>
        <div className="flex min-w-0 items-end gap-1 overflow-x-auto [&::-webkit-scrollbar]:hidden" role="tablist">
          {tabs.map((t) => {
            const on = t.id === tab.id && !inTrash;
            const label = tabLabel(t, dual);
            const Icon = t.file ? iconFor({ kind: "file", targetIsDir: false, name: t.file }) : t.left === HOME ? Home : t.left.startsWith("tag:") ? Tag : Folder;
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("application/x-deck-tab", String(t.id));
                  setDragTab(t.id);
                }}
                onDragEnd={() => setDragTab(null)}
                onDragOver={(e) => {
                  if (dragTab == null) return void (!on && showTab(t.id)); // files held over a tab bring it forward
                  e.preventDefault();
                  if (dragTab === t.id) return;
                  const moving = tabs.find((x) => x.id === dragTab)!;
                  const rest = tabs.filter((x) => x !== moving);
                  const to = tabs.indexOf(t);
                  setTabs([...rest.slice(0, to), moving, ...rest.slice(to)]);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTabs([t.id]);
                  } else if (e.button === 0 && !on) showTab(t.id);
                }}
                onDoubleClick={() => setOver({ kind: "name", tab: t })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, items: tabMenu(t) });
                }}
                title={t.file ?? (dual ? `${t.left}\n${t.right}` : t.left)}
                className={cx("group flex h-9 shrink-0 cursor-default items-center gap-2 rounded-t-lg px-3", t.pinned ? "max-w-40" : "w-52", on ? "border border-b-0 border-line-strong bg-linear-to-b from-fg/12 to-fg/2 text-fg" : "border border-transparent text-fg-2 hover:bg-hover", dragTab === t.id && "opacity-50")}
              >
                <Icon className={cx("size-4 shrink-0", on ? "text-accent" : "text-fg-3")} />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {t.pinned ? (
                  <Pin className="size-3 shrink-0 text-fg-3" aria-label="Pinned" />
                ) : (
                  <button type="button" aria-label={`Close ${label}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTabs([t.id])} className={cx("grid size-6 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg", !on && "opacity-0 group-hover:opacity-100")}>
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button type="button" title="New tab (Ctrl T)" aria-label="New tab" onClick={() => openTab(HOME)} className="mb-2.5 ml-0.5 grid size-8 shrink-0 place-items-center rounded-full border border-line-strong text-fg-2 hover:bg-hover hover:text-fg">
          <Plus className="size-4" />
        </button>
        <div className="mb-2.5 ml-auto flex shrink-0 items-center">
          <Tool label="Tabs and sessions" onClick={() => setMenu({ x: window.innerWidth - 300, y: 100, items: stripMenu() })}>
            <ChevronDown />
          </Tool>
          <Tool label={dual ? "One pane (F3)" : "Two panes (F3)"} pressed={dual} disabled={!!tab.file || inTrash} onClick={() => setDual(!dual)}>
            <Columns2 />
          </Tool>
        </div>
      </div>, slot)}

      {/* Address row; the focused pane fills it. */}
      <div className="relative flex shrink-0 items-center gap-1 px-3">
        <div ref={setBar} className={cx("min-w-0 flex-1", inTrash || tab.file ? "hidden" : "flex")} />
        {(inTrash || tab.file) && <div className="flex h-12 min-w-0 flex-1 items-center truncate px-2 font-semibold">{inTrash ? "Trash" : locationName(dirName(tab.file!))}</div>}
        <Tool label="Network sharing" onClick={() => setOver({ kind: "nearby", paths: [] })}>
          <Share2 />
        </Tool>
        <button type="button" title="Status center" aria-label={`Status center${jobs.length ? `, ${jobs.length} running` : ""}`} aria-expanded={center} onClick={() => setCenter(!center)} className={cx("relative grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover", jobs.length ? "text-accent" : "text-fg-2 hover:text-fg")}>
          <ListChecks className="size-4" />
          {jobs.length > 0 && <JobBar value={total} className="absolute right-1 bottom-0.5 left-1" />}
        </button>
        {center && (
          <>
            <div className="fixed inset-0 z-30" onMouseDown={() => setCenter(false)} />
            <div className="absolute top-12 right-3 z-40 overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl shadow-black/50">
              <StatusCenter
                onShow={(p) => {
                  setCenter(false);
                  goPlace(p);
                }}
              />
            </div>
          </>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        {settings.filesSidebar && <Places places={places} current={current} inTrash={inTrash} trashCount={trashCount} onGo={goPlace} onTrash={() => setInTrash(true)} onSettings={() => setOver({ kind: "settings" })} />}
        <div className={cx("flex min-w-0 flex-1 flex-col pr-2 pb-2", !settings.filesSidebar && "pl-2")}>
          {inTrash ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-bg">
              <TrashView
                onNotice={(s) => {
                  if (s) toast(s);
                  changed();
                }}
                onError={(e) => e && toast(e, { tone: "warn" })}
              />
            </div>
          ) : (
            <>
              {tab.file && (
                <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-line bg-bg">
                  <FileTab path={tab.file} onOpen={(path) => patch(tab.id, { file: path })} />
                </div>
              )}
              {folder && (
                <div className={cx("min-h-0 flex-1 gap-2", tab.file ? "hidden" : "flex")}>
                  {pane("left")}
                  {dual && pane("right")}
                </div>
              )}
            </>
          )}
          <Shelf here={current} />
        </div>
      </div>

      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {(over?.kind === "commands" || over?.kind === "jump" || over?.kind === "tabs") && <Palette title={over.kind === "commands" ? "Run a command" : over.kind === "jump" ? "Go to a folder" : "Find a tab"} choices={choices()} onClose={() => setOver(null)} />}
      {over?.kind === "settings" && <FilesSettings onRules={() => setOver({ kind: "rules", folder: current && isReal(current) ? current : (places[0]?.path ?? "/") })} onNearby={() => setOver({ kind: "nearby", paths: [] })} onClose={() => setOver(null)} />}
      {over?.kind === "rules" && <RulesDialog folder={over.folder} onClose={() => setOver(null)} />}
      {over?.kind === "nearby" && <NearbyDialog send={over.paths} onClose={() => setOver(null)} />}
      {over?.kind === "name" && (
        <PromptDialog
          title="Name this tab"
          label="Name"
          initial={tabLabel(over.tab, dual)}
          confirm="Name it"
          onClose={() => setOver(null)}
          onSubmit={async (name) => patch(over.tab.id, { name: name.trim() })}
        />
      )}
      {over?.kind === "save-session" && (
        <PromptDialog
          title="Save these tabs"
          label="Name of the session"
          initial={`${tabs.length} tabs`}
          confirm="Save"
          onClose={() => setOver(null)}
          onSubmit={async (name) => {
            await set("filesSessions", { ...settings.filesSessions, [name.trim()]: toSession({ tabs, active, dual }) }).catch((e) => {
              throw new Error(errorMessage(e));
            });
          }}
        />
      )}
      <ConflictDialog />
    </div>
  );
}
