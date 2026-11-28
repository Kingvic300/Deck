// Brightness and night light controls, shared by the Display page and the quick settings panel.
import { useEffect, useRef, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useSettings } from "../../stores/settings";
import { cx, Panel, SettingRow } from "../../components/ui";
import { Select } from "../../components/Select";

/** Sends at most one value every `ms` while a slider moves, and always the last one. */
export function useThrottle<T>(send: (v: T) => void, ms = 80) {
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<{ v: T } | null>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (v: T) => {
    pending.current = { v };
    if (timer.current) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (pending.current) send(pending.current.v);
      pending.current = null;
    }, ms);
  };
}

export function BrightnessSlider({ compact }: { compact?: boolean }) {
  const { data, refresh } = usePoll(api.brightness, { interval: 15000 });
  const [local, setLocal] = useState<number | null>(null);
  const send = useThrottle((v: number) => api.setBrightness(v).catch(() => {}));
  if (!data) return null;
  const v = local ?? data.percent;
  return (
    <span className={cx("flex items-center gap-3", compact ? "w-full" : "min-w-72")}>
      <Sun className="size-4 shrink-0 text-fg-3" />
      <input
        type="range"
        min={1}
        max={100}
        value={v}
        aria-label="Screen brightness"
        onChange={(e) => {
          const n = Number(e.target.value);
          setLocal(n);
          send(n);
        }}
        onPointerUp={() => window.setTimeout(() => refresh().then(() => setLocal(null)), 300)}
        className="sound-range flex-1"
        style={{ "--fill": `${v}%` } as React.CSSProperties}
      />
      <span className="num w-10 text-right font-mono text-meta text-fg-2">{v}%</span>
    </span>
  );
}

const kelvinLabel = (k: number) => (k <= 3000 ? "very warm" : k <= 4000 ? "warm" : k <= 5000 ? "slightly warm" : "barely warm");

export function NightLightControls({ compact, onError }: { compact?: boolean; onError?: (m: string) => void }) {
  const { settings, set } = useSettings();
  const { data, refresh } = usePoll(api.nightStatus, { interval: 30000 });
  const [temp, setTemp] = useState<number | null>(null);
  const preview = useThrottle((k: number) => api.nightPreview(k).catch(() => {}), 120);
  const apply = () => api.nightSync().then(refresh).catch((e) => onError?.(errorMessage(e)));
  const save = <K extends "nightLight" | "nightLightTemp" | "nightLightFrom" | "nightLightTo">(k: K, v: (typeof settings)[K]) => set(k, v).then(apply);

  if (data && !data.method) return <p className="text-meta text-fg-3">Night light needs GNOME or an X11 session.</p>;
  const t = temp ?? settings.nightLightTemp;
  const timeField = "num h-8 rounded-md border border-line bg-surface px-2 font-mono focus-visible:border-accent focus-visible:outline-none";
  return (
    <div className={cx("space-y-3", compact && "w-full")}>
      <div className="flex flex-wrap items-center gap-3">
        <Moon className={cx("size-4", data?.active ? "text-accent" : "text-fg-3")} />
        <Select size="sm" label="Night light" value={settings.nightLight} onChange={(v) => save("nightLight", v)} options={[{ value: "off", label: "Off" }, { value: "on", label: "On now" }, { value: "schedule", label: "On a schedule" }]} />
        {settings.nightLight === "schedule" && (
          <span className="flex items-center gap-1.5 text-meta text-fg-3">
            from <input type="time" value={settings.nightLightFrom} onChange={(e) => e.target.value && save("nightLightFrom", e.target.value)} className={timeField} />
            to <input type="time" value={settings.nightLightTo} onChange={(e) => e.target.value && save("nightLightTo", e.target.value)} className={timeField} />
          </span>
        )}
      </div>
      {settings.nightLight !== "off" && (
        <span className="flex items-center gap-3">
          <span className="w-14 text-meta text-fg-3">Warmth</span>
          <input
            type="range"
            min={2500}
            max={6000}
            step={100}
            value={8500 - t}
            aria-label="Night light warmth"
            onChange={(e) => {
              const k = 8500 - Number(e.target.value);
              setTemp(k);
              preview(k);
            }}
            onPointerUp={() => {
              if (temp != null) save("nightLightTemp", temp).finally(() => setTemp(null));
            }}
            className="sound-range flex-1"
            style={{ "--fill": `${((8500 - t - 2500) / 3500) * 100}%` } as React.CSSProperties}
          />
          <span className="num w-28 text-right text-meta text-fg-2">
            {t} K, {kelvinLabel(t)}
          </span>
        </span>
      )}
    </div>
  );
}

export function ScreenPanel({ onError }: { onError: (m: string) => void }) {
  return (
    <Panel title="Brightness and night light">
      <SettingRow title="Brightness" description="The built-in screen's backlight.">
        <BrightnessSlider />
      </SettingRow>
      <SettingRow title="Night light" description="Warmer colours in the evening, easier on the eyes. On a schedule, Deck turns it on and off by itself while it runs.">
        <span className="min-w-72">
          <NightLightControls onError={onError} />
        </span>
      </SettingRow>
    </Panel>
  );
}
