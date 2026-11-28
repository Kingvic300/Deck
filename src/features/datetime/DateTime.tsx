// Date, time and language: time zone, automatic time, manual time, system language and keyboard
// layouts. systemd asks for your password when a change needs it.
import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { useNow } from "../../hooks/useNow";
import { Button, Notice, PageHeader, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";

const SWITCH_KEYS = [
  { value: "grp:alt_shift_toggle", label: "Alt + Shift" },
  { value: "grp:win_space_toggle", label: "Super + Space" },
  { value: "grp:ctrl_shift_toggle", label: "Ctrl + Shift" },
  { value: "grp:caps_toggle", label: "Caps Lock" },
];

const pad = (n: number) => String(n).padStart(2, "0");
const localStamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

/** Locale code to a readable name, e.g. en_NG.UTF-8 -> English (Nigeria). */
function localeName(code: string) {
  const tag = code.split(".")[0].replace("_", "-");
  try {
    const lang = new Intl.DisplayNames(["en"], { type: "language" }).of(tag.split("-")[0]);
    const region = tag.includes("-") ? new Intl.DisplayNames(["en"], { type: "region" }).of(tag.split("-")[1]) : null;
    return region ? `${lang} (${region})` : (lang ?? code);
  } catch {
    return code;
  }
}

export default function DateTime() {
  const { data, error, refresh } = usePoll(api.dateTime, { interval: null });
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [manual, setManual] = useState("");
  const [layouts, setLayouts] = useState<string[]>([]);
  const [switchKey, setSwitchKey] = useState("grp:alt_shift_toggle");
  const now = useNow(1000);

  useEffect(() => {
    if (!data) return;
    setLayouts(data.layouts);
    if (data.switchKey) setSwitchKey(data.switchKey);
  }, [data]);

  const run = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => {
        setMsg({ tone: "info", text: ok });
        refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }));

  if (error && !data) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="page" />;

  const clock = new Date(now).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" });
  const layoutName = (c: string) => data.allLayouts.find((l) => l.code === c)?.name ?? c;
  const layoutsChanged = layouts.join(",") !== data.layouts.join(",") || (layouts.length > 1 && switchKey !== (data.switchKey ?? "grp:alt_shift_toggle"));

  return (
    <div className="space-y-4">
      <PageHeader title="Date, time and language" subtitle={clock} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <Panel title="Date and time">
        <SettingRow title="Time zone" description={`Now ${data.timezone.replace(/_/g, " ")}.`}>
          <Select label="Time zone" value={data.timezone} onChange={(tz) => run(api.dateTimeSet({ timezone: tz }), `Time zone set to ${tz.replace(/_/g, " ")}.`)} options={data.timezones.map((t) => ({ value: t, label: t.replace(/_/g, " "), text: t }))} className="min-w-64" />
        </SettingRow>
        <SettingRow title="Set time automatically" description={data.canNtp ? (data.ntp ? (data.synchronized ? "Synchronized with internet time servers." : "Waiting to synchronize with internet time servers.") : "Off: the clock keeps the time you set.") : "No time synchronization service is installed (systemd-timesyncd)."}>
          <Toggle label="Set time automatically" checked={data.ntp} onChange={(on) => run(api.dateTimeSet({ ntp: on }), on ? "Automatic time is on." : "Automatic time is off.")} />
        </SettingRow>
        {!data.ntp && (
          <SettingRow title="Set the time" description="Local time, as YYYY-MM-DD HH:MM:SS.">
            <span className="flex items-center gap-2">
              <input value={manual || localStamp(new Date(now))} onFocus={() => !manual && setManual(localStamp(new Date()))} onChange={(e) => setManual(e.target.value)} className="num h-8 w-48 rounded-md border border-line bg-surface px-2.5 font-mono focus-visible:border-accent focus-visible:outline-none" />
              <Button disabled={!manual} onClick={() => run(api.dateTimeSet({ time: manual }), "Time set.").then(() => setManual(""))}>
                Set
              </Button>
            </span>
          </SettingRow>
        )}
        {data.localRtc && <p className="mt-2 text-meta text-warn">The hardware clock keeps local time (common when Windows is installed too). Daylight saving changes can then be off by an hour.</p>}
      </Panel>

      <Panel title="Language">
        <SettingRow title="System language" description="Menus, dates and numbers in apps. Takes effect the next time you log in. Languages not on this computer yet are installed first, which can take a minute.">
          <Select
            label="System language"
            value={data.language}
            onChange={(l) => run(api.setLanguage(l), `Language set to ${localeName(l)}. Log out and back in to use it.`)}
            options={[...new Set([...data.locales, ...data.supported])].map((l) => ({ value: l, label: localeName(l), hint: data.locales.includes(l) ? l : `${l} · installs first`, text: `${localeName(l)} ${l}` }))}
            className="min-w-64"
          />
        </SettingRow>
      </Panel>

      <Panel title="Keyboard">
        <div className="space-y-3">
          <p className="text-fg-2">Layouts you type with. The first is the default.{!data.x11 && " Changes apply from the next login in this session type."}</p>
          <ul className="space-y-1.5">
            {layouts.map((l, i) => (
              <li key={l} className="flex items-center gap-3 rounded-md border border-line-soft bg-surface px-3 py-2">
                <span className="w-10 font-mono text-meta text-fg-3">{l}</span>
                <span className="flex-1">{layoutName(l)}</span>
                {i === 0 && <span className="text-meta text-accent">default</span>}
                {i > 0 && (
                  <button type="button" className="text-meta text-fg-3 hover:text-fg" onClick={() => setLayouts([l, ...layouts.filter((x) => x !== l)])}>
                    Make default
                  </button>
                )}
                <button type="button" aria-label={`Remove ${layoutName(l)}`} disabled={layouts.length === 1} onClick={() => setLayouts(layouts.filter((x) => x !== l))} className="text-fg-3 hover:text-fg disabled:opacity-30">
                  <X className="size-4" />
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            {layouts.length < 4 && (
              <Select
                label="Add a layout"
                value={null}
                placeholder="Add a layout…"
                prefix={<Plus className="size-3.5" />}
                onChange={(c) => setLayouts([...layouts, c])}
                options={data.allLayouts.filter((l) => !layouts.includes(l.code)).map((l) => ({ value: l.code, label: l.name, hint: l.code, text: `${l.name} ${l.code}` }))}
                className="min-w-56"
              />
            )}
            {layouts.length > 1 && <Select label="Switch layouts with" prefix="Switch with" value={switchKey} onChange={setSwitchKey} options={SWITCH_KEYS} />}
            <Button variant="primary" disabled={!layoutsChanged} onClick={() => run(api.setLayouts(layouts, layouts.length > 1 ? switchKey : null), "Keyboard layouts saved.")}>
              Save keyboard
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
