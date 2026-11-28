// Sound: pick the output and input device, set volumes (each device and each app), move an
// app to another device, and switch to a headset automatically when it connects.
import { useEffect, useRef, useState } from "react";
import { Bluetooth, Headphones, Mic, MicOff, Monitor, Music2, Speaker, Usb, Volume1, Volume2, VolumeX } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useSettings } from "../../stores/settings";
import { cx, Empty, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import type { SoundApp, SoundDevice } from "../../types/system";

/** Volume slider that answers at once and sends at most one change every 80 ms while dragging. */
function VolumeSlider({ value, muted, onChange, label }: { value: number; muted: boolean; onChange: (v: number) => void; label: string }) {
  const [local, setLocal] = useState(value);
  const dragging = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<number | null>(null);
  useEffect(() => {
    if (!dragging.current) setLocal(value);
  }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const send = (v: number) => {
    pending.current = v;
    if (timer.current) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (pending.current != null) onChange(pending.current);
      pending.current = null;
    }, 80);
  };
  const v = muted ? 0 : local;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <input
        type="range"
        min={0}
        max={150}
        step={1}
        value={v}
        aria-label={label}
        onPointerDown={() => (dragging.current = true)}
        onPointerUp={() => (dragging.current = false)}
        onChange={(e) => {
          const n = Number(e.target.value);
          setLocal(n);
          send(n);
        }}
        className="sound-range min-w-24 flex-1"
        style={{ "--fill": `${(v / 150) * 100}%` } as React.CSSProperties}
      />
      <span className={cx("num w-11 text-right font-mono text-meta", v > 100 ? "text-warn" : "text-fg-2")} title={v > 100 ? "Above 100% the sound is amplified and may distort" : undefined}>
        {v}%
      </span>
    </span>
  );
}

function DeviceIcon({ d, input }: { d: SoundDevice; input?: boolean }) {
  const cls = cx("size-4 shrink-0", d.isDefault ? "text-accent" : "text-fg-3");
  if (input) return d.mute ? <MicOff className={cls} /> : <Mic className={cls} />;
  if (d.bus === "bluetooth") return <Bluetooth className={cls} />;
  if (d.bus === "usb") return <Usb className={cls} />;
  if (d.bus === "hdmi") return <Monitor className={cls} />;
  if (d.icon?.includes("headset") || d.icon?.includes("headphone") || d.activePort?.includes("headphones")) return <Headphones className={cls} />;
  return <Speaker className={cls} />;
}

function MuteButton({ muted, volume, onClick, input }: { muted: boolean; volume: number; onClick: () => void; input?: boolean }) {
  const Icon = input ? (muted ? MicOff : Mic) : muted || volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  return (
    <button type="button" onClick={onClick} aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute" : "Mute"} aria-pressed={muted} className={cx("grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover", muted ? "text-bad" : "text-fg-2")}>
      <Icon className="size-4" />
    </button>
  );
}

export default function Sound() {
  const { data, error, refresh } = usePoll(api.sound, { interval: 2000 });
  const { settings, set } = useSettings();
  const [msg, setMsg] = useState<string | null>(null);

  const run = (p: Promise<unknown>) =>
    p
      .then(() => {
        setMsg(null);
        refresh();
      })
      .catch((e) => setMsg(errorMessage(e)));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;
  if (!data.available)
    return (
      <div>
        <PageHeader title="Sound" />
        <Notice>No sound server answered. Deck talks to PipeWire or PulseAudio through `pactl` (`sudo apt install pulseaudio-utils`).</Notice>
      </div>
    );

  const devices = (list: SoundDevice[], kind: "output" | "input") =>
    list.length === 0 ? (
      <Empty>{kind === "output" ? "No output devices." : "No microphones or other inputs."}</Empty>
    ) : (
      <ul className="divide-y divide-line-soft">
        {list.map((d) => {
          const ports = d.ports.filter((p) => p.available || p.name === d.activePort);
          return (
            <li key={d.name} className={cx("flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5", !d.isDefault && "opacity-80 hover:opacity-100")}>
              <button type="button" onClick={() => !d.isDefault && run(api.soundUse(kind, d.name))} className="flex min-w-0 flex-1 basis-56 items-center gap-2.5 text-left" title={d.isDefault ? "In use" : `Use ${d.description}`}>
                <span className={cx("grid size-4 shrink-0 place-items-center rounded-full border", d.isDefault ? "border-accent" : "border-line-strong")} aria-hidden>
                  {d.isDefault && <span className="size-2 rounded-full bg-accent" />}
                </span>
                <DeviceIcon d={d} input={kind === "input"} />
                <span className="min-w-0">
                  <span className="block truncate font-medium">{d.description}</span>
                  <span className="block text-meta text-fg-3">{d.isDefault ? "In use" : "Click to use"}{d.bus === "bluetooth" ? " · Bluetooth" : d.bus === "usb" ? " · USB" : d.bus === "hdmi" ? " · HDMI" : ""}</span>
                </span>
              </button>
              {ports.length > 1 && <Select size="sm" label="Port" value={d.activePort} onChange={(p) => run(api.soundSet(kind, d.name, { port: p }))} options={ports.map((p) => ({ value: p.name, label: p.description }))} />}
              <span className="flex min-w-64 flex-1 basis-64 items-center gap-1">
                <MuteButton muted={d.mute} volume={d.volume} input={kind === "input"} onClick={() => run(api.soundSet(kind, d.name, { mute: !d.mute }))} />
                <VolumeSlider label={`${d.description} volume`} value={d.volume} muted={d.mute} onChange={(v) => run(api.soundSet(kind, d.name, { volume: v, ...(d.mute && v > 0 ? { mute: false } : {}) }))} />
              </span>
            </li>
          );
        })}
      </ul>
    );

  const appRow = (a: SoundApp) => (
    <li key={a.index} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
      <span className="flex min-w-0 flex-1 basis-56 items-center gap-2.5">
        <Music2 className={cx("size-4 shrink-0", a.corked ? "text-fg-3" : "text-accent")} />
        <span className="min-w-0">
          <span className="block truncate font-medium">{a.app}</span>
          <span className="block truncate text-meta text-fg-3">{a.corked ? "Paused" : a.media || "Playing"}</span>
        </span>
      </span>
      {data.outputs.length > 1 && <Select size="sm" label={`Output for ${a.app}`} value={data.outputs.find((o) => o.index === a.sink)?.name ?? null} onChange={(s) => run(api.soundMoveApp(a.index, s))} options={data.outputs.map((o) => ({ value: o.name, label: o.description }))} />}
      <span className="flex min-w-64 flex-1 basis-64 items-center gap-1">
        <MuteButton muted={a.mute} volume={a.volume} onClick={() => run(api.soundSet("app", String(a.index), { mute: !a.mute }))} />
        <VolumeSlider label={`${a.app} volume`} value={a.volume} muted={a.mute} onChange={(v) => run(api.soundSet("app", String(a.index), { volume: v, ...(a.mute && v > 0 ? { mute: false } : {}) }))} />
      </span>
    </li>
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Sound"
        subtitle={data.server ?? undefined}
        actions={
          <label className="flex items-center gap-2 text-fg-2">
            <Toggle label="Switch to headsets when they connect" checked={settings.audioAutoSwitch} onChange={(v) => set("audioAutoSwitch", v)} /> Switch to headsets when they connect
          </label>
        }
      />
      {msg && <Notice tone="warn">{msg}</Notice>}
      <Panel title="Output">{devices(data.outputs, "output")}</Panel>
      <Panel title="Apps" meta={data.apps.length ? `${data.apps.length} playing` : undefined}>
        {data.apps.length ? <ul className="divide-y divide-line-soft">{data.apps.map(appRow)}</ul> : <Empty>No app is playing sound right now.</Empty>}
      </Panel>
      <Panel title="Input">{devices(data.inputs, "input")}</Panel>
    </div>
  );
}
