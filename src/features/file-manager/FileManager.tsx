// File manager shell: places column, tabs, and one or two panes per tab. The trash view lives
// at #/trash and shares the places column.
import { useCallback, useEffect, useState } from "react";
import { Columns2, Plus, X } from "lucide-react";
import { api, errorMessage, isTauri } from "../../services/api";
import { navigate } from "../../hooks/useRoute";
import { cx, Notice } from "../../components/ui";
import type { Place } from "../../types/system";
import { Places, useTrashCount } from "./Places";
import { Pane, Tool, type NavRequest } from "./Pane";
import { TrashView } from "./Trash";

type Tab = { id: number; left: string; right: string };

// Tabs survive switching to another module and back.
let saved: { tabs: Tab[]; active: number; dual: boolean } | null = null;
let nextId = 1;

/** Opens `dir` in a new file manager tab and switches to it. */
export function showInFiles(dir: string) {
  const tab = { id: nextId++, left: dir, right: dir };
  saved = { tabs: [...(saved?.tabs ?? []), tab], active: tab.id, dual: saved?.dual ?? false };
  navigate("files");
}

const baseName = (p: string) => (p === "/" ? "/" : (p.split("/").pop() ?? p));

export default function FileManager({ initial }: { initial?: "trash" }) {
  const inTrash = initial === "trash";
  const [places, setPlaces] = useState<Place[]>([]);
  const [tabs, setTabs] = useState<Tab[]>(saved?.tabs ?? []);
  const [active, setActive] = useState(saved?.active ?? 0);
  const [dual, setDual] = useState(saved?.dual ?? false);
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
          const first = { id: nextId++, left: home, right: home };
          setActive(first.id);
          return [first];
        });
      })
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    saved = { tabs, active, dual };
  }, [tabs, active, dual]);

  const tab = tabs.find((t) => t.id === active) ?? tabs[0];
  const tabId = tab?.id;

  const setTabPath = useCallback((id: number, side: "left" | "right", p: string) => {
    setTabs((ts) => ts.map((t) => (t.id === id && t[side] !== p ? { ...t, [side]: p } : t)));
  }, []);
  const onLeftPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "left", p), [tabId, setTabPath]);
  const onRightPath = useCallback((p: string) => tabId != null && setTabPath(tabId, "right", p), [tabId, setTabPath]);
  const changed = useCallback(() => setChanges((c) => c + 1), []);

  const goPlace = (p: string) => {
    if (inTrash) {
      // Open the folder in the file manager, in the current tab.
      if (tab) saved = { tabs: tabs.map((t) => (t.id === tab.id ? { ...t, left: p } : t)), active: tab.id, dual: false };
      navigate("files");
      return;
    }
    const side = dual ? focus : "left";
    setRequest((r) => ({ ...r, [side]: { path: p, seq: (r[side]?.seq ?? 0) + 1 } }));
  };

  const newTab = () => {
    const path = tab?.[dual ? focus : "left"] ?? places[0]?.path ?? "/";
    const t = { id: nextId++, left: path, right: path };
    setTabs((ts) => [...ts, t]);
    setActive(t.id);
    setRequest({ left: null, right: null });
  };
  const closeTab = (id: number) => {
    if (tabs.length === 1) return;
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
      } else if (e.key === "F3") setDual((d) => !d);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!isTauri) return <Notice tone="warn">The file manager needs the desktop app (`npm run tauri dev`).</Notice>;

  const current = inTrash ? null : (tab?.[dual ? focus : "left"] ?? null);

  return (
    <div className="flex h-full min-h-0">
      <Places places={places} current={current} inTrash={inTrash} trashCount={trashCount} onGo={goPlace} onTrash={() => navigate("trash")} />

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
              {/* Tabs */}
              <div className="flex h-9 shrink-0 items-end gap-0.5 border-b border-line bg-chrome px-2" role="tablist">
                {tabs.map((t) => {
                  const on = t.id === tab.id;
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
                      title={dual ? `${t.left}\n${t.right}` : t.left}
                      className={cx(
                        "group flex h-8 max-w-52 min-w-28 cursor-default items-center gap-2 rounded-t-md border border-b-0 px-3",
                        on ? "border-line bg-bg text-fg" : "border-transparent text-fg-2 hover:bg-hover",
                      )}
                    >
                      <span className="flex-1 truncate">{dual ? `${baseName(t.left)} · ${baseName(t.right)}` : baseName(t.left)}</span>
                      {tabs.length > 1 && (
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
                <button type="button" title="New tab (Ctrl T)" aria-label="New tab" onClick={newTab} className="mb-0.5 grid size-7 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
                  <Plus className="size-4" />
                </button>
                <div className="mb-0.5 ml-auto">
                  <Tool label={dual ? "Single pane (F3)" : "Dual pane (F3)"} pressed={dual} onClick={() => setDual((d) => !d)}>
                    <Columns2 />
                  </Tool>
                </div>
              </div>

              <div className="flex min-h-0 flex-1">
                <Pane
                  key={`${tab.id}-l`}
                  initialPath={tab.left}
                  request={request.left}
                  focused={!dual || focus === "left"}
                  onFocus={() => setFocus("left")}
                  onPath={onLeftPath}
                  onChanged={changed}
                  refreshKey={changes}
                  otherPanePath={dual ? tab.right : null}
                />
                {dual && (
                  <>
                    <div className="w-px shrink-0 bg-line" />
                    <Pane
                      key={`${tab.id}-r`}
                      initialPath={tab.right}
                      request={request.right}
                      focused={focus === "right"}
                      onFocus={() => setFocus("right")}
                      onPath={onRightPath}
                      onChanged={changed}
                      refreshKey={changes}
                      otherPanePath={tab.left}
                    />
                  </>
                )}
              </div>
            </>
          )
        )}
      </div>
    </div>
  );
}
