// One subscription to the backend `metrics` event, shared by every component through
// useSyncExternalStore. Components re-render only when a new sample arrives.
import { useSyncExternalStore } from "react";
import { api } from "../services/api";
import type { Metrics } from "../types/system";

const MAX_HISTORY = 300;

let latest: Metrics | null = null;
let history: Metrics[] = [];
let started = false;
const listeners = new Set<() => void>();

function push(m: Metrics) {
  latest = m;
  history = history.length >= MAX_HISTORY ? [...history.slice(1), m] : [...history, m];
  listeners.forEach((l) => l());
}

function start() {
  if (started) return;
  started = true;
  // Backfill from the backend's ring buffer so charts are not empty on first open.
  api
    .metricsHistory()
    .then((h) => {
      if (!h.length) return;
      history = h.slice(-MAX_HISTORY);
      latest = history[history.length - 1];
      listeners.forEach((l) => l());
    })
    .catch(() => {});
  api.onMetrics(push);
}

function subscribe(l: () => void) {
  start();
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useMetrics(): Metrics | null {
  return useSyncExternalStore(subscribe, () => latest);
}

export function useMetricsHistory(): Metrics[] {
  return useSyncExternalStore(subscribe, () => history);
}
