// The tray's quick settings panel: a small window with Wi-Fi, Bluetooth, volume, output device,
// brightness, night light and power profile. It hides when it loses focus.
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BatteryCharging, BatteryMedium, Bluetooth, ExternalLink, Gauge, Volume2, VolumeX, Wifi, WifiOff, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { cx, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { BrightnessSlider, NightLightControls, useThrottle } from "../personalization/ScreenPanel";

function Section({ title, link, children }: { title: string; link?: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-line px-4 py-3 last:border-0">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-meta font-medium text-fg-3">{title}</h2>
        {link && (
          <button type="button" onClick={() => api.quickOpenDeck(link)} className="flex items-center gap-1 text-meta text-fg-3 hover:text-fg" title="Open in Deck">
            More <ExternalLink className="size-3" />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

export default function QuickPanel() {
  const { data: net, refresh: refreshNet } = usePoll(api.netOverview, { interval: 5000 });
  const { data: bt, refresh: refreshBt } = usePoll(api.bluetooth, { interval: 8000 });
  const { data: sound, refresh: refreshSound } = usePoll(api.sound, { interval: 3000 });
  const { data: power, refresh: refreshPower } = usePoll(api.power, { interval: 15000 });
  const m = useMetrics();
  const [error, setError] = useState<string | null>(null);
  const [vol, setVol] = useState<number | null>(null);
  const sink = sound?.outputs.find((o) => o.isDefault);
  const sendVol = useThrottle((v: number) => sink && api.soundSet("output", sink.name, { volume: v }).catch(() => {}));

  // Hide when the panel loses focus, like a desktop menu.
  useEffect(() => {
    const w = getCurrentWindow();
    const un = w.onFocusChanged(({ payload: focused }) => {
      if (!focused) w.hide().catch(() => {});
    });
    return () => {
      un.then((f) => f());
    };
  }, []);

  const run = (p: Promise<unknown>, after: () => void) =>
    p
      .then(() => {
        setError(null);
        after();
      })
      .catch((e) => setError(errorMessage(e)));

  const activeWifi = net?.wifi.find((w) => w.active);
  const connected = bt?.devices.filter((d) => d.connected) ?? [];
  const battery = m?.batteries[0];
  const v = vol ?? sink?.volume ?? 0;

  return (
    <div className="flex h-screen flex-col overflow-hidden border border-line-strong bg-bg text-body text-fg select-none">
      <header data-tauri-drag-region className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-4">
        <span data-tauri-drag-region className="flex-1 font-semibold">
          Quick settings
        </span>
        {battery?.percent != null && (
          <span className="num flex items-center gap-1 text-meta text-fg-2" title={`Laptop battery, ${battery.status.toLowerCase()}`}>
            {battery.status === "Charging" ? <BatteryCharging className="size-4" /> : <BatteryMedium className="size-4" />} {Math.round(battery.percent)}%
          </span>
        )}
        <button type="button" aria-label="Close" onClick={() => getCurrentWindow().hide()} className="grid size-7 place-items-center rounded-md text-fg-3 hover:bg-hover hover:text-fg">
          <X className="size-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <p className="border-b border-bad/30 bg-bad/8 px-4 py-2 text-meta">{error}</p>}

        <Section title="Wi-Fi" link="network">
          <div className="flex items-center gap-3">
            {net?.wifiEnabled ? <Wifi className="size-4 text-accent" /> : <WifiOff className="size-4 text-fg-3" />}
            <span className="min-w-0 flex-1 truncate">{!net ? "…" : !net.networkManager ? "NetworkManager not installed" : net.wifiEnabled ? (activeWifi ? `${activeWifi.ssid} · ${activeWifi.signal}% signal` : "Not connected") : "Off"}</span>
            {net?.networkManager && <Toggle label="Wi-Fi" checked={!!net.wifiEnabled} onChange={(on) => run(api.netWifi(on, false), refreshNet)} />}
          </div>
        </Section>

        <Section title="Bluetooth" link="network?tab=bluetooth">
          {!bt ? (
            <p className="text-fg-3">…</p>
          ) : !bt.available ? (
            <p className="text-meta text-fg-3">No Bluetooth adapter.</p>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <Bluetooth className={cx("size-4", bt.powered ? "text-accent" : "text-fg-3")} />
                <span className="min-w-0 flex-1 truncate">{bt.powered ? (connected.length ? connected.map((d) => d.name).join(", ") : "No device connected") : "Off"}</span>
                <Toggle label="Bluetooth" checked={bt.powered} onChange={(on) => run(api.btAction(on ? "power-on" : "power-off"), refreshBt)} />
              </div>
              {bt.powered &&
                bt.devices
                  .filter((d) => d.paired && !d.connected)
                  .slice(0, 3)
                  .map((d) => (
                    <button key={d.mac} type="button" onClick={() => run(api.btAction("connect", d.mac), refreshBt)} className="mt-1.5 flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-meta text-fg-2 hover:bg-hover">
                      Connect {d.name}
                    </button>
                  ))}
            </>
          )}
        </Section>

        <Section title="Sound" link="sound">
          {!sound?.available || !sink ? (
            <p className="text-meta text-fg-3">No sound output.</p>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center gap-3">
                <button type="button" aria-label={sink.mute ? "Unmute" : "Mute"} onClick={() => run(api.soundSet("output", sink.name, { mute: !sink.mute }), refreshSound)} className={cx("grid size-7 place-items-center rounded-md hover:bg-hover", sink.mute ? "text-bad" : "text-fg-2")}>
                  {sink.mute ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={150}
                  value={sink.mute ? 0 : v}
                  aria-label="Volume"
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setVol(n);
                    sendVol(n);
                  }}
                  onPointerUp={() => window.setTimeout(() => refreshSound().then(() => setVol(null)), 300)}
                  className="sound-range flex-1"
                  style={{ "--fill": `${((sink.mute ? 0 : v) / 150) * 100}%` } as React.CSSProperties}
                />
                <span className={cx("num w-10 text-right font-mono text-meta", v > 100 ? "text-warn" : "text-fg-2")}>{sink.mute ? 0 : v}%</span>
              </div>
              {sound.outputs.length > 1 && <Select size="sm" label="Output" value={sink.name} onChange={(n) => run(api.soundUse("output", n), refreshSound)} options={sound.outputs.map((o) => ({ value: o.name, label: o.description }))} className="w-full" />}
            </div>
          )}
        </Section>

        <Section title="Screen" link="display">
          <div className="space-y-3">
            <BrightnessSlider compact />
            <NightLightControls compact onError={setError} />
          </div>
        </Section>

        {power?.profiles && power.profiles.length > 0 && (
          <Section title="Power" link="power">
            <div className="flex items-center gap-3">
              <Gauge className="size-4 text-fg-3" />
              <Select
                size="sm"
                label="Power profile"
                value={power.activeProfile}
                onChange={(p) => run(api.setProfile(p), refreshPower)}
                options={power.profiles.map((p) => ({ value: p, label: p === "power-saver" ? "Power saver" : p === "performance" ? "Performance" : "Balanced" }))}
                className="flex-1"
              />
            </div>
          </Section>
        )}
      </div>
      <footer className="shrink-0 border-t border-line px-4 py-2">
        <button type="button" onClick={() => api.quickOpenDeck()} className="flex items-center gap-1.5 text-meta text-fg-2 hover:text-fg">
          <ExternalLink className="size-3.5" /> Open Deck
        </button>
      </footer>
    </div>
  );
}
