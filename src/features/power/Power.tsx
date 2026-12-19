import { useEffect, useMemo, useState } from "react";
import { Moon, Snowflake } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useMetrics } from "../../stores/metrics";
import { Button, cx, Empty, KV, Notice, PageHeader, Panel, Readout } from "../../components/ui";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { PROFILE_EVENT } from "../../components/PowerMode";
import { percent } from "../../utils/format";
import type { ScreenTimeouts } from "../../types/system";

const PROFILE_TEXT: Record<string, string> = {
  performance: "Highest speed, more heat and battery use.",
  balanced: "Speed when needed, saves power when idle.",
  "power-saver": "Lower speed and brightness, longest battery life.",
};
const MINUTES = [0, 1, 2, 5, 10, 15, 20, 30, 45, 60, 120];

export default function Power() {
  const { data, error, refresh } = usePoll(api.power, { interval: null });
  // The chosen profile shows as active at once; it goes back if the daemon refuses.
  const [picked, setPicked] = useState<string | null>(null);
  const activeProfile = picked ?? data?.activeProfile;
  // The top bar switcher changes the profile too.
  useEffect(() => {
    window.addEventListener(PROFILE_EVENT, refresh);
    return () => window.removeEventListener(PROFILE_EVENT, refresh);
  }, [refresh]);
  const m = useMetrics();
  const [hours, setHours] = useState(24);
  const hist = usePoll(() => api.batteryHistory(hours), { interval: 300000, deps: [hours] });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [sleep, setSleep] = useState<"suspend" | "hibernate" | null>(null);
  const b = m?.batteries[0];
  const hot = m?.temperatures.filter((t) => (t.high ?? t.critical) != null && t.celsius >= (t.high ?? t.critical)!) ?? [];

  const chart = useMemo(() => (hist.data ?? []).map(([at, p]) => ({ at, p })), [hist.data]);

  const setScreen = (patch: Partial<ScreenTimeouts>) =>
    data?.screen &&
    api
      .setScreen({ ...data.screen, ...patch })
      .then(() => refresh())
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  return (
    <div className="space-y-4">
      <PageHeader
        title="Power Manager"
        actions={
          <>
            <Button disabled={!data?.canSuspend} onClick={() => setSleep("suspend")}>
              <Moon /> Suspend
            </Button>
            <Button disabled={!data?.canHibernate} onClick={() => setSleep("hibernate")}>
              <Snowflake /> Hibernate
            </Button>
          </>
        }
      />
      {error && <Notice tone="warn">{error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {hot.length > 0 && <Notice tone="warn">Thermal warning: {hot.map((t) => `${t.chip} ${t.label} at ${t.celsius.toFixed(0)} °C`).join(", ")} is above its high limit.</Notice>}

      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Battery">
          {!b ? (
            <Empty>No battery. This machine runs on mains power.</Empty>
          ) : (
            <div className="space-y-3">
              <div className="flex items-end gap-8">
                <Readout value={b.percent?.toFixed(0) ?? "—"} unit="%" label={b.status} tone={b.percent != null && b.percent <= 15 && b.status === "Discharging" ? "bad" : undefined} />
                <Readout value={b.powerWatts != null ? Math.abs(b.powerWatts).toFixed(1) : "—"} unit="W" label={b.status === "Charging" ? "charging rate" : "power draw"} />
                {b.powerWatts != null && b.energyNowWh != null && b.status === "Discharging" && b.powerWatts < 0 && (
                  <Readout value={(b.energyNowWh / Math.abs(b.powerWatts)).toFixed(1)} unit="h" label="left at this draw (estimate)" />
                )}
              </div>
              <KV
                rows={[
                  ["Health", b.healthPercent != null ? `${percent(b.healthPercent)} of design capacity` : "Not reported"],
                  ["Wear", b.healthPercent != null ? percent(Math.max(0, 100 - b.healthPercent)) : "Not reported"],
                  ["Capacity", b.energyFullWh != null ? `${b.energyFullWh.toFixed(1)} Wh now, ${b.energyFullDesignWh?.toFixed(1)} Wh new` : "Not reported"],
                  ["Charge cycles", b.cycleCount != null ? String(b.cycleCount) : "Not reported by this battery"],
                  ["Model", [b.manufacturer, b.model, b.technology].filter(Boolean).join(" ") || b.name],
                  ["Mains", b.acOnline == null ? "Unknown" : b.acOnline ? "Connected" : "Unplugged"],
                ]}
              />
            </div>
          )}
        </Panel>

        <Panel title="Power profile" meta={data?.profileDriver ? `driver ${data.profileDriver}` : undefined}>
          {data?.profiles ? (
            <div className="space-y-1.5" role="radiogroup" aria-label="Power profile">
              {data.profiles.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={activeProfile === p}
                  onClick={() => {
                    setPicked(p);
                    api
                      .setProfile(p)
                      .then(() => refresh())
                      .then(() => window.dispatchEvent(new Event(PROFILE_EVENT)))
                      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
                      .finally(() => setPicked(null));
                  }}
                  className={cx("block w-full rounded-md border px-3 py-2 text-left", activeProfile === p ? "border-accent bg-accent/10" : "border-line hover:bg-hover")}
                >
                  <div className="font-medium capitalize">{p.replace("-", " ")}</div>
                  <div className="text-meta text-fg-3">{PROFILE_TEXT[p]}</div>
                </button>
              ))}
            </div>
          ) : data?.tlp ? (
            <p className="text-fg-2">TLP manages power on this machine. Change its settings in /etc/tlp.conf; Deck does not override it.</p>
          ) : (
            <p className="text-fg-2">power-profiles-daemon is not installed, so profiles cannot be switched. Install it with `sudo apt install power-profiles-daemon`.</p>
          )}
        </Panel>
      </div>

      <Panel title="Screen" meta={data?.desktop ? `${data.desktop} settings` : undefined}>
        {data?.screen ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {(
              [
                ["Blank screen on mains", "blankOnAc"],
                ["Blank screen on battery", "blankOnBattery"],
                ["Turn display off on mains", "offOnAc"],
                ["Turn display off on battery", "offOnBattery"],
              ] as const
            )
              .filter(([, k]) => data.screen![k] != null)
              .map(([label, k]) => (
                <label key={k} className="flex items-center justify-between gap-3">
                  <span className="text-fg-2">{label}</span>
                  <Select label={label} value={data.screen![k] as number} onChange={(v) => setScreen({ [k]: v })} options={MINUTES.map((x) => ({ value: x, label: x === 0 ? "Never" : `${x} min` }))} className="w-28" />
                </label>
              ))}
          </div>
        ) : (
          <p className="text-fg-2">Deck can change screen timeouts on XFCE and GNOME. Use your desktop’s power settings here.</p>
        )}
      </Panel>

      <Panel
        title="Battery history"
        meta="recorded every 5 minutes while Deck runs"
        actions={<Select size="sm" label="Period" value={hours} onChange={setHours} options={[{ value: 6, label: "6 hours" }, { value: 24, label: "24 hours" }, { value: 168, label: "7 days" }, { value: 720, label: "30 days" }]} />}
      >
        {chart.length < 2 ? (
          <Empty>Not enough samples yet. Deck records the battery level every 5 minutes.</Empty>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--line)" vertical={false} />
                <XAxis dataKey="at" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={(v) => new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} minTickGap={50} />
                <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} stroke="var(--fg-3)" fontSize={11} tickLine={false} axisLine={false} width={40} />
                <Tooltip contentStyle={{ background: "var(--raised)", border: "1px solid var(--line-strong)", borderRadius: 6, fontSize: 12 }} labelFormatter={(v) => new Date(Number(v)).toLocaleString()} formatter={(v) => [`${Number(v).toFixed(0)}%`, "Charge"]} />
                <Area type="linear" dataKey="p" stroke="var(--accent)" strokeWidth={1.5} fill="var(--accent)" fillOpacity={0.1} isAnimationActive={false} dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Panel>

      {sleep && (
        <ConfirmDialog
          title={sleep === "suspend" ? "Suspend now?" : "Hibernate now?"}
          body={sleep === "suspend" ? "The computer sleeps and keeps your session in memory." : "Your session is saved to disk and the computer powers off. Hibernation needs a swap area at least as large as your RAM."}
          confirm={sleep === "suspend" ? "Suspend" : "Hibernate"}
          onClose={() => setSleep(null)}
          onConfirm={() => api.sleep(sleep).catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))}
        />
      )}
    </div>
  );
}
