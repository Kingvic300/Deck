// Poll a backend command while the page is open, at the user's monitoring interval (or a
// fixed one). Stops when the window is hidden, so closed or minimized Deck costs nothing.
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../services/api";
import { useSettings } from "../stores/settings";

export function usePoll<T>(fn: () => Promise<T>, opts: { interval?: number | "monitor" | null; deps?: unknown[] } = {}) {
  const { settings } = useSettings();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const interval = opts.interval === "monitor" ? settings.monitorIntervalMs : opts.interval;

  const refresh = useCallback(async () => {
    try {
      const d = await fnRef.current();
      setData(d);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      if (!document.hidden) await refresh();
      if (alive && interval) timer = window.setTimeout(tick, interval);
    };
    setLoading(true);
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [refresh, interval, ...(opts.deps ?? [])]); // eslint-disable-line react-hooks/exhaustive-deps

  return { data, error, loading, refresh, setData };
}
