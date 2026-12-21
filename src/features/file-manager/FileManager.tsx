// File manager shell: places column and tabs. A tab holds one or two folder panes, or a file
// open in Deck's viewer. The trash is a view inside the file manager (#/files?view=trash).
import { useCallback, useEffect, useState } from "react";
import { Columns2, Folder, Plus, X } from "lucide-react";
import { api, errorMessage, isTauri } from "../../services/api";
import { useRouteParams } from "../../hooks/useRoute";
import { cx, Notice } from "../../components/ui";
import type { Place } from "../../types/system";
import { Places, useTrashCount } from "./Places";
import { Pane, Tool, type NavRequest } from "./Pane";
import { TrashView } from "./Trash";
import { FileTab } from "./FileTab";
import { iconFor } from "./icons";
import { baseName, newTabId, onTabs, savedTabs, saveTabs, type Tab } from "./tabs";


export default function FileManager() {
  const [inTrash, setInTrash] = useState(false);
  useRouteParams((p) => setInTrash(p.view === "trash"));
  const [places, setPlaces] = useState<Place[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(() => savedTabs()?.tabs ?? []);
  const [active, setActive] = useState(() => savedTabs()?.active ?? 0);
  const [dual, setDual] = useState(() => savedTabs()?.dual ?? false);
  // The folder tab behind an open file. It stays mounted, so closing the file returns to the
  // same scroll position, selection and history.
  const [folderId, setFolderId] = useState<number | null>(null);
  const [focus, setFocus] = useState<"left" | "right">("left");
  const [request, setRequest] = useState<{ left: NavRequest; right: NavRequest }>({ left: null, right: null });
  const [changes, setChanges] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const trashCount = useTrashCount(changes);

  useEffect(() => {
    if (!isTauri) return;
    api
      .places()
      .then((p) => {
        setPlaces(p);
        setTabs((t) => {
          if (t.length) return t;
          const home = p[0]?.path ?? "/";
          const first = { id: newTabId(), left: home, right: home };
          setActive(first.id);
          return [first];
        });
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    saveTabs({ tabs, active, dual });
  }, [tabs, active, dual]);
  useEffect(
    () =>
      onTabs((s) => {
        setTabs(s.tabs);
        setActive(s.active);
        setRequest({ left: null, right: null });
      }),
    [],
  );

  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  const folder = tab?.file ? (tabs.find((t) => t.id === folderId && !t.file) ?? tabs.find((t) => !t.file)) : tab;
  const tabId = folder?.id;
  useEffect(() => {
    if (tabId != null) setFolderId(tabId);
  }, [tabId]);

  const setTabPath = useCallback((id: number, side: "left" | "right", p: string) => {
    setTabs((ts) => ts.map((t) => (t.id === id && t[side] !== p ? { ...t, [side]: p } : t)));
  }, []);
  const onLeftPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "left", p), [tabId, setTabPath]);
  const onRightPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "right", p), [tabId, setTabPath]);
  const changed = useCallback(() => setChanges((c) => c + 1), []);

  const goPlace = (p: string) => {
    if (inTrash) {
      // Leave the trash and show the folder in the current tab.
      setInTrash(false);
      if (tab) setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, left: p, right: p, file: undefined } : t)));
      setRequest({ left: null, right: null });
      return;
    }
    if (tab?.file) {
      // Keep the file open and show the place in a folder tab: the one behind it, or a new one.
      if (folder) setActive(folder.id);
      else {
        const t = { id: newTabId(), left: p, right: p };
        setTabs((ts) => [...ts, t]);
        setActive(t.id);
        setRequest({ left: null, right: null });
        return;
      }
    }
    const side = dual ? focus : "left";
    setRequest((r) => ({ ...r, [side]: { path: p, seq: (r[side]?.seq ?? 0) + 1 } }));
  };

  const newTab = () => {
    const path = tab?.[dual ? focus : "left"] ?? places[0]?.path ?? "/";
    const t = { id: newTabId(), left: path, right: path };
    setTabs((ts) => [...ts, t]);
    setActive(t.id);
    setRequest({ left: null, right: null });
  };
  const closeTab = (id: number) => {
    if (tabs.length === 1) {
      // The last tab stays, as a folder: closing a lone file shows the folder it is in.
      if (tabs[0].file) setTabs([{ ...tabs[0], file: undefined }]);
      return;
    }
    const i = tabs.findIndex((t) => t.id === id);
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (id === tab?.id) setActive(next[Math.max(0, i - 1)].id);
    setRequest({ left: null, right: null });
  };

  // Ctrl+T new tab, Ctrl+W close tab, Ctrl+Tab next tab, F3 dual pane.
  useEffect(() => {
    if (inTrash) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "t") newTab();
      else if (e.ctrlKey && e.key.toLowerCase() === "w") tab && closeTab(tab.id);
      else if (e.ctrlKey && e.key === "Tab") {
        const i = tabs.findIndex((t) => t.id === tab?.id);
        const n = tabs[(i + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length];
        if (n) {
          setActive(n.id);
          setRequest({ left: null, right: null });
        }
      } else if (e.key === "F3" && !tab?.file) setDual((d) => !d);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!isTauri) return <Notice tone="warn">The file manager needs the desktop app (`npm run tauri dev`).</Notice>;

  const current = inTrash || tab?.file ? null : (tab?.[dual ? focus : "left"] ?? null);
  const showStrip = !!tab && (tabs.length > 1 || !!tab.file);
  const stripTools = (
    <>
      <Tool label="New tab (Ctrl T)" onClick={newTab}>
        <Plus />
      </Tool>
      <Tool label={dual ? "Single pane (F3)" : "Dual pane (F3)"} pressed={dual} onClick={() => setDual((d) => !d)}>
        <Columns2 />
      </Tool>
    </>
  );
  const openHere = (path: string) => setTabs((ts) => ts.map((t) => (t.id === tab?.id ? { ...t, file: path } : t)));

  return (
    <div className="flex h-full min-h-0">
      <Places places={places} current={current} inTrash={inTrash} trashCount={trashCount} onGo={goPlace} onTrash={() => setInTrash(true)} />

      <div className="flex min-w-0 flex-1 flex-col">
        {error && <div className="border-b border-bad/30 bg-bad/8 px-3 py-2">{error}</div>}
        {inTrash ? (
          <>
            <div className="flex h-11 shrink-0 items-center border-b border-line px-4 font-medium">Trash</div>
            <TrashView
              onNotice={(s) => {
                setNotice(s);
                changed();
              }}
              onError={setError}
            />
            {notice && <div className="flex h-8 shrink-0 items-center border-t border-line px-4 text-meta text-fg-2">{notice}</div>}
          </>
        ) : (
          tab && (
            <>
              {/* Tabs: shown only once there is more than one (or a file is open in one). With a
                  single folder tab its buttons sit at the end of the folder toolbar instead. */}
              {showStrip && <div className="flex h-9 shrink-0 items-end border-b border-line bg-chrome px-2">
                <div className="flex min-w-0 items-end gap-0.5 overflow-x-auto" role="tablist">
                {tabs.map((t) => {
                  const on = t.id === tab.id;
                  const label = t.file ? baseName(t.file) : dual ? `${baseName(t.left)} · ${baseName(t.right)}` : baseName(t.left);
                  const Icon = t.file ? iconFor({ kind: "file", targetIsDir: false, name: label }) : Folder;
                  return (
                    <div
                      key={t.id}
                      role="tab"
                      aria-selected={on}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          closeTab(t.id);
                        } else if (!on) {
                          setActive(t.id);
                          setRequest({ left: null, right: null });
                        }
                      }}
                      title={t.file ?? (dual ? `${t.left}\n${t.right}` : t.left)}
                      className={cx(
                        "group flex h-8 max-w-52 min-w-28 shrink-0 cursor-default items-center gap-2 rounded-t-md border border-b-0 px-3",
                        on ? "border-line bg-bg text-fg" : "border-transparent text-fg-2 hover:bg-hover",
                      )}
                    >
                      <Icon className={cx("size-3.5 shrink-0", on ? "text-accent" : "text-fg-3")} />
                      <span className="flex-1 truncate">{label}</span>
                      {(tabs.length > 1 || t.file) && (
                        <button
                          type="button"
                          aria-label="Close tab"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={() => closeTab(t.id)}
                          className={cx("grid size-5 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg", !on && "opacity-0 group-hover:opacity-100")}
                        >
                          <X className="size-3" />
                        </button>
                      )}
                    </div>
                  );
                })}
                </div>
                <button type="button" title="New tab (Ctrl T)" aria-label="New tab" onClick={newTab} className="mb-0.5 grid size-7 shrink-0 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
                  <Plus className="size-4" />
                </button>
                <div className="mb-0.5 ml-auto">
                  {!tab.file && <Tool label={dual ? "Single pane (F3)" : "Dual pane (F3)"} pressed={dual} onClick={() => setDual((d) => !d)}>
                    <Columns2 />
                  </Tool>}
                </div>
              </div>}

              {tab.file && <FileTab path={tab.file} onOpen={openHere} />}
              {folder && <div className={cx("min-h-0 flex-1", tab.file ? "hidden" : "flex")}>
                <Pane
                  key={`${folder.id}-l`}
                  initialPath={folder.left}
                  request={request.left}
                  focused={!dual || focus === "left"}
                  onFocus={() => setFocus("left")}
                  onPath={onLeftPath}
                  onChanged={changed}
                  refreshKey={changes}
                  otherPanePath={dual ? folder.right : null}
                  trailing={!showStrip && !dual ? stripTools : undefined}
                />
                {dual && (
                  <>
                    <div className="w-px shrink-0 bg-line" />
                    <Pane
                      key={`${folder.id}-r`}
                      initialPath={folder.right}
                      request={request.right}
                      focused={focus === "right"}
                      onFocus={() => setFocus("right")}
                      onPath={onRightPath}
                      onChanged={changed}
                      refreshKey={changes}
                      otherPanePath={folder.left}
                      trailing={!showStrip ? stripTools : undefined}
                    />
                  </>
                )}
              </div>}
            </>
          )
        )}
      </div>
    </div>
  );
}
