import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, Notice, Panel, SettingRow, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import type { DeskSetting } from "../../types/system";

/** Desktop settings for the given groups, rendered from the backend's descriptions. */
export function DeskSettings({ groups }: { groups: string[] }) {
  const { data, error, refresh, setData } = usePoll(api.deskSettings, { interval: null });
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!data) return <Skeleton variant="panels" count={2} />;
  if (data.desktop !== "xfce" && data.desktop !== "gnome")
    return (
      <Notice>
        Deck changes desktop settings on XFCE and GNOME. This session is {data.desktop === "kde" ? "KDE Plasma" : "another desktop"}; use its System Settings app.
        {data.desktop === "kde" && (
          <Button className="ml-3" onClick={() => api.launchSettings("appearance").catch(() => {})}>
            Open System Settings
          </Button>
        )}
      </Notice>
    );

  const apply = (s: DeskSetting, value: DeskSetting["value"]) => {
    setData({ ...data, settings: data.settings.map((x) => (x.id === s.id ? { ...x, value } : x)) });
    api
      .setDeskSetting(s.id, value)
      .then(() => setMsg(null))
      .catch((e) => {
        setMsg(errorMessage(e));
        refresh();
      });
  };

  return (
    <div className="space-y-4">
      {msg && <Notice tone="warn">{msg}</Notice>}
      {groups.map((g) => {
        const items = data.settings.filter((s) => s.group === g);
        if (!items.length) return null;
        return (
          <Panel key={g} title={g} meta={data.desktop === "xfce" ? "XFCE" : "GNOME"}>
            {items.map((s) => (
              <SettingRow key={s.id} title={s.label} description={s.help ?? undefined}>
                <Control s={s} onChange={(v) => apply(s, v)} />
              </SettingRow>
            ))}
          </Panel>
        );
      })}
    </div>
  );
}

function Control({ s, onChange }: { s: DeskSetting; onChange: (v: DeskSetting["value"]) => void }) {
  const [text, setText] = useState(String(s.value));
  useEffect(() => setText(String(s.value)), [s.value]);
  if (s.kind === "bool") return <Toggle label={s.label} checked={!!s.value} onChange={onChange} />;
  if (s.kind === "choice") return <Select label={s.label} value={String(s.value)} onChange={onChange} options={s.options.map((o) => ({ value: o, label: o }))} className="w-56" />;
  if (s.kind === "int")
    return (
      <span className="flex items-center gap-2">
        <input
          type="number"
          min={s.min ?? undefined}
          max={s.max ?? undefined}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => Number(text) !== s.value && onChange(Number(text))}
          onKeyDown={(e) => e.key === "Enter" && onChange(Number(text))}
          className="h-8 w-24 rounded-md border border-line-strong bg-raised px-2 text-right focus-visible:border-accent focus-visible:outline-none"
        />
        {s.unit && <span className="text-meta text-fg-3">{s.unit}</span>}
      </span>
    );
  return (
    <span className="flex items-center gap-2">
      <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && onChange(text)} className="h-8 w-56 rounded-md border border-line-strong bg-raised px-2 focus-visible:border-accent focus-visible:outline-none" />
      <Button disabled={text === s.value} onClick={() => onChange(text)}>
        <Check /> Apply
      </Button>
    </span>
  );
}
