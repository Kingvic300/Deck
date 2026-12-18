import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { readableAccent } from "../utils/color";
import { api, isTauri, type Settings } from "../services/api";

export const DEFAULT_SETTINGS: Settings = {
  theme: "dark",
  accent: "#3cc8dc",
  monitorIntervalMs: 2000,
  backgroundMonitoring: false,
  autoUpdate: true,
  sidebarCollapsed: [],
  sidebarRail: false,
  desktopNotifications: true,
  clipboardHistory: false,
  disabledModules: [],
  terminalFontSize: 13,
  terminalTheme: "deck",
  terminalShell: "",
  dashboardWidgets: [],
  filesShowHidden: false,
  filesView: "list",
  downloadAction: "open",
  runInBackground: false,
  audioAutoSwitch: true,
  deviceAlerts: true,
  nightLight: "off",
  nightLightTemp: 4000,
  nightLightFrom: "20:00",
  nightLightTo: "07:00",
  setupChecklistDismissed: false,
};

type Ctx = {
  settings: Settings;
  loaded: boolean;
  set: <K extends keyof Settings>(key: K, value: Settings[K]) => Promise<void>;
};

const SettingsContext = createContext<Ctx | null>(null);

function applyTheme(theme: Settings["theme"], accent: string) {
  const dark = theme === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches : theme === "dark";
  const root = document.documentElement;
  root.dataset.theme = dark ? "dark" : "light";
  root.style.colorScheme = dark ? "dark" : "light";
  const readable = readableAccent(accent, dark ? "#1c1c1e" : "#f3f3f4", dark);
  root.style.setProperty("--accent", readable.accent);
  root.style.setProperty("--on-accent", readable.ink);
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(!isTauri);

  useEffect(() => {
    if (!isTauri) return;
    api
      .settings()
      .then((s) => setSettings((d) => ({ ...d, ...s })))
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    applyTheme(settings.theme, settings.accent);
    if (settings.theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const on = () => applyTheme("system", settings.accent);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [settings.theme, settings.accent]);

  const set = useCallback(async <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((s) => ({ ...s, [key]: value }));
    if (isTauri) await api.setSetting(key, value);
  }, []);

  return <SettingsContext.Provider value={{ settings, loaded, set }}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings outside SettingsProvider");
  return ctx;
}
