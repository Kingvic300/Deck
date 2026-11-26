/**
 * Background updates, same flow as Forma: check GitHub Releases quietly, download the signed
 * update in the background, then restart. Updates are verified against the public key built
 * into the app, so only releases signed with the project's private key can install.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Download, RefreshCw } from "lucide-react";
import { isTauri } from "./api";
import { useSettings } from "../stores/settings";
import { Button } from "../components/ui";

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
const RETRY_AFTER_FAILURE_MS = 10 * 60 * 1000;

export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "downloading"; version: string; progress: number | null }
  | { kind: "ready"; version: string; notes?: string }
  | { kind: "error"; message: string };

function useUpdaterState() {
  const { settings, loaded } = useSettings();
  const [state, setState] = useState<UpdateState>({ kind: "idle" });
  const busy = useRef(false);
  const pending = useRef<{ install: () => Promise<void> } | null>(null);
  const report = useRef(false);

  /** Returns false when the check couldn't complete, so the caller can retry sooner. */
  const check = useCallback(async (manual = false) => {
    if (!isTauri || pending.current) return true;
    if (busy.current) {
      if (manual) {
        report.current = true;
        setState((s) => (s.kind === "downloading" ? s : { kind: "checking" }));
      }
      return true;
    }
    busy.current = true;
    report.current = manual;
    if (manual) setState({ kind: "checking" });
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check({ timeout: 30_000 });
      if (!update) {
        if (report.current) setState({ kind: "latest" });
        return true;
      }
      let total = 0;
      let done = 0;
      setState({ kind: "downloading", version: update.version, progress: null });
      await update.download(
        (e) => {
          if (e.event === "Started") total = e.data.contentLength ?? 0;
          if (e.event === "Progress") {
            done += e.data.chunkLength;
            setState({ kind: "downloading", version: update.version, progress: total ? Math.round((100 * done) / total) : null });
          }
        },
        { timeout: 5 * 60_000 },
      );
      pending.current = update;
      setState({ kind: "ready", version: update.version, notes: update.body });
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setState(
        report.current
          ? { kind: "error", message: /timed? ?out|connect|dns|network/i.test(message) ? "Couldn’t reach GitHub. Check your internet connection and try again." : message }
          : { kind: "idle" },
      );
      return false;
    } finally {
      busy.current = false;
      report.current = false;
    }
  }, []);

  const restart = useCallback(async () => {
    if (!pending.current) return;
    await pending.current.install();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  }, []);

  useEffect(() => {
    if (!isTauri || !loaded || !settings.autoUpdate) return;
    let timer: number | undefined;
    const run = async () => {
      const ok = await check();
      timer = window.setTimeout(run, ok ? CHECK_EVERY_MS : RETRY_AFTER_FAILURE_MS);
    };
    timer = window.setTimeout(run, 15_000); // let the app settle first
    return () => clearTimeout(timer);
  }, [check, loaded, settings.autoUpdate]);

  return { state, setState, check, restart };
}

type Updater = ReturnType<typeof useUpdaterState>;
const UpdaterContext = createContext<Updater | null>(null);

export function UpdaterProvider({ children }: { children: ReactNode }) {
  const updater = useUpdaterState();
  return <UpdaterContext.Provider value={updater}>{children}</UpdaterContext.Provider>;
}

export function useUpdater(): Updater {
  const u = useContext(UpdaterContext);
  if (!u) throw new Error("useUpdater outside UpdaterProvider");
  return u;
}

/** Shown once an update has downloaded. Deck asks before restarting, since it may be mid-task. */
export function UpdateBanner() {
  const { state, setState, restart } = useUpdater();
  const [installing, setInstalling] = useState(false);
  if (state.kind !== "ready") return null;
  return (
    <div role="status" className="flex items-center gap-3 border-b border-accent/30 bg-accent/10 px-4 py-2">
      <Download className="size-4 text-accent" />
      <span>
        Deck {state.version} is ready. <span className="text-fg-2">Restart to finish updating.</span>
      </span>
      <Button
        variant="primary"
        className="ml-auto h-7"
        disabled={installing}
        onClick={async () => {
          setInstalling(true);
          try {
            await restart();
          } catch (e) {
            setInstalling(false);
            setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
          }
        }}
      >
        <RefreshCw /> {installing ? "Installing…" : "Restart now"}
      </Button>
    </div>
  );
}
