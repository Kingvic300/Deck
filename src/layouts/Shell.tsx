import { cx, Skeleton } from "../components/ui";
import { Component, Suspense, useEffect, type ErrorInfo, type ReactNode } from "react";
import { rememberRoute, Sidebar } from "../components/Sidebar";
import { TopBar } from "../components/TopBar";
import { Toaster } from "../components/Toast";
import { useDriveWatcher } from "../features/file-manager/drives";
import { PageEnter } from "../components/Motion";
import { CommandPalette, useCommandPalette } from "../components/CommandPalette";
import { moduleById } from "../features/registry";
import Planned from "../features/planned/Planned";
import { useRoute } from "../hooks/useRoute";
import { UpdateBanner } from "../services/updater";
import { useSettings } from "../stores/settings";
import { api, isTauri } from "../services/api";
import { openInViewer } from "../features/file-manager/tabs";
import { NearbyQuestions } from "../features/file-manager/Nearby";

/** A crash in one module must not take down the whole app. */
class ModuleBoundary extends Component<{ children: ReactNode; id: string }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[deck] module ${this.props.id} crashed`, error, info.componentStack);
  }
  // In development a fixed file arrives by hot update: try the module again instead of
  // leaving the old error on screen until the page changes.
  private offHot = () => {};
  componentDidMount() {
    const hot = import.meta.hot;
    if (!hot) return;
    const retry = () => this.state.error && this.setState({ error: null });
    hot.on("vite:afterUpdate", retry);
    this.offHot = () => hot.off?.("vite:afterUpdate", retry);
  }
  componentWillUnmount() {
    this.offHot();
  }
  componentDidUpdate(prev: { id: string }) {
    if (prev.id !== this.props.id && this.state.error) this.setState({ error: null });
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="rounded-lg border border-bad/30 bg-bad/8 p-4">
        <div className="font-semibold text-bad">This module hit an error</div>
        <pre className="selectable mt-2 text-meta whitespace-pre-wrap text-fg-2">{this.state.error.message}</pre>
      </div>
    );
  }
}

function ModuleOff({ label, onEnable }: { label: string; onEnable: () => void }) {
  return (
    <div className="p-6">
      <p className="mb-3 text-fg-2">{label} is turned off in Settings → Plugins.</p>
      <button type="button" onClick={onEnable} className="h-8 rounded-md bg-accent px-3 font-medium text-on-accent">
        Turn it on
      </button>
    </div>
  );
}

export function Shell() {
  const route = useRoute();
  const palette = useCommandPalette();
  useDriveWatcher();
  const mod = moduleById(route)!;
  const { settings, set } = useSettings();
  const off = settings.disabledModules.includes(mod.id);
  const Page = off ? undefined : mod.page;
  useEffect(() => rememberRoute(mod.id, mod.section), [mod]);
  useEffect(() => {
    if (!isTauri) return;
    api.pendingOpen().then((p) => p && openInViewer(p)).catch(() => {});
    let un: (() => void) | undefined;
    api.onOpenFile(openInViewer).then((u) => (un = u));
    return () => un?.();
  }, []);

  return (
    <div className="window flex h-full">
      <Sidebar section={mod.section} route={route} />
      <div className="flex min-w-0 flex-1 flex-col">
        <UpdateBanner />
        <TopBar section={mod.section} route={route} />
        <div className="flex min-w-0 min-h-0 flex-1 flex-col">
          {/* Every page sits in one rounded card; the file manager brings its own. */}
          <main className={cx("min-h-0 flex-1", mod.id !== "files" && "mr-2 mb-2 ml-1 rounded-xl border border-line bg-bg", mod.id !== "files" && (mod.layout === "full" ? "overflow-hidden" : "overflow-y-auto"))}>
            {mod.layout === "full" ? (
              <ModuleBoundary id={route}>
                <Suspense key={route} fallback={<div className="p-6"><Skeleton variant="page" /></div>}>
                  <PageEnter full>{off ? <ModuleOff label={mod.label} onEnable={() => set("disabledModules", settings.disabledModules.filter((x) => x !== mod.id))} /> : Page ? <Page /> : <Planned module={mod} />}</PageEnter>
                </Suspense>
              </ModuleBoundary>
            ) : (
              <div key={route} className="px-6 pt-5 pb-8">
                <ModuleBoundary id={route}>
                  <Suspense fallback={<Skeleton variant="page" />}>
                    <PageEnter>{off ? <ModuleOff label={mod.label} onEnable={() => set("disabledModules", settings.disabledModules.filter((x) => x !== mod.id))} /> : Page ? <Page /> : <Planned module={mod} />}</PageEnter>
                  </Suspense>
                </ModuleBoundary>
              </div>
            )}
          </main>
        </div>
      </div>
      {palette.open && <CommandPalette onClose={palette.close} />}
      {isTauri && <NearbyQuestions />}
      <Toaster />
    </div>
  );
}
