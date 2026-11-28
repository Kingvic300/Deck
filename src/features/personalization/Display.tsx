import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, Notice, PageHeader, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { ScreenPanel } from "./ScreenPanel";
import { Select } from "../../components/Select";
import type { DisplayOutput } from "../../types/system";

type Change = { output: string; mode?: string; rate?: string; rotation?: string; primary?: boolean; off?: boolean };

export default function Display() {
  const { data, error, refresh } = usePoll(api.displays, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [pending, setPending] = useState<{ previous: Change; seconds: number } | null>(null);

  // After a change, keep it only if the user confirms within 15 s; otherwise go back.
  useEffect(() => {
    if (!pending) return;
    if (pending.seconds <= 0) {
      api.setDisplay(pending.previous.output, pending.previous).then(refresh).catch(() => {});
      setPending(null);
      setMsg({ tone: "info", text: "Display settings were not confirmed and have been reverted." });
      return;
    }
    const t = setTimeout(() => setPending((p) => p && { ...p, seconds: p.seconds - 1 }), 1000);
    return () => clearTimeout(t);
  }, [pending, refresh]);

  const apply = (o: DisplayOutput, change: Omit<Change, "output">) => {
    const previous: Change = o.active ? { output: o.name, mode: o.size ?? undefined, rate: o.rate ?? undefined, rotation: o.rotation, primary: o.primary } : { output: o.name, off: true };
    api
      .setDisplay(o.name, { mode: o.size ?? undefined, rate: o.rate ?? undefined, rotation: o.rotation, primary: o.primary, ...change })
      .then(() => {
        refresh();
        setPending({ previous, seconds: 15 });
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));
  };

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={2} />;
  if (!data.supported)
    return (
      <div>
        <PageHeader title="Display" />
        <Notice>{data.reason}</Notice>
      </div>
    );
  const connected = data.outputs.filter((o) => o.connected);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Display"
        subtitle="Resolution, refresh rate, rotation and scaling (X11, xrandr). Layout changes last until you log out; your desktop’s display tool can save them permanently."
        actions={
          <Button onClick={() => api.launchSettings("display").catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))}>
            <Monitor /> Desktop display settings
          </Button>
        }
      />
      {pending && (
        <Notice tone="warn">
          Keep these display settings? Reverting in {pending.seconds} s.
          <Button className="ml-3" variant="primary" onClick={() => setPending(null)}>
            Keep
          </Button>
          <Button className="ml-2" onClick={() => setPending((p) => p && { ...p, seconds: 0 })}>
            Revert now
          </Button>
        </Notice>
      )}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <ScreenPanel onError={(text) => setMsg({ tone: "warn", text })} />
      {data.scale != null && (
        <Panel>
          <SettingRow title="Interface scale" description="Doubles everything for high-density screens. Apps pick it up when they restart.">
            <Select label="Scale" value={data.scale} onChange={(v) => api.setScale(v).then(refresh).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))} options={[{ value: 1, label: "100%" }, { value: 2, label: "200%" }, { value: 3, label: "300%" }]} />
          </SettingRow>
        </Panel>
      )}
      {connected.map((o) => {
        const mode = o.modes.find((m) => m.size === o.size) ?? o.modes[0];
        return (
          <Panel key={o.name} title={o.name} meta={o.active ? `${o.size} at ${o.rate} Hz${o.primary ? " · primary" : ""}` : "off"}>
            <SettingRow title="On" description={connected.length === 1 ? "The only connected display cannot be turned off." : undefined}>
              <Toggle label={`${o.name} on`} checked={o.active} onChange={(on) => (connected.length > 1 || on) && apply(o, on ? { off: false, mode: undefined } : { off: true })} />
            </SettingRow>
            {o.active && (
              <>
                <SettingRow title="Resolution">
                  <Select label="Resolution" value={o.size} onChange={(v) => apply(o, { mode: v, rate: undefined })} options={o.modes.map((m) => ({ value: m.size, label: m.size }))} className="w-40" />
                </SettingRow>
                <SettingRow title="Refresh rate">
                  <Select label="Refresh rate" value={o.rate} onChange={(v) => apply(o, { rate: v })} options={(mode?.rates ?? []).map((r) => ({ value: r, label: `${r} Hz` }))} className="w-40" />
                </SettingRow>
                <SettingRow title="Rotation">
                  <Select label="Rotation" value={o.rotation} onChange={(v) => apply(o, { rotation: v })} options={[{ value: "normal", label: "Normal" }, { value: "left", label: "Left" }, { value: "right", label: "Right" }, { value: "inverted", label: "Upside down" }]} className="w-40" />
                </SettingRow>
                {connected.length > 1 && (
                  <SettingRow title="Primary display" description="Where panels and new windows appear.">
                    <Toggle label="Primary" checked={o.primary} onChange={(v) => v && apply(o, { primary: true })} />
                  </SettingRow>
                )}
              </>
            )}
          </Panel>
        );
      })}
      {data.outputs.some((o) => !o.connected) && <p className="text-meta text-fg-3">Unused outputs: {data.outputs.filter((o) => !o.connected).map((o) => o.name).join(", ")}</p>}
    </div>
  );
}
