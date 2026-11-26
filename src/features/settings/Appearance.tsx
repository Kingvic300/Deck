import { Check, Monitor, Moon, Sun } from "lucide-react";
import { cx, PageHeader, Panel, SettingRow } from "../../components/ui";
import { useSettings } from "../../stores/settings";
import type { Settings } from "../../services/api";

const ACCENTS = ["#3cc8dc", "#4fbf8b", "#7c9dff", "#b08cf2", "#e2b25b", "#f07a80", "#8d97ab"];
const THEMES: { id: Settings["theme"]; label: string; icon: typeof Sun }[] = [
  { id: "dark", label: "Dark", icon: Moon },
  { id: "light", label: "Light", icon: Sun },
  { id: "system", label: "System", icon: Monitor },
];

export default function Appearance() {
  const { settings, set } = useSettings();
  return (
    <div className="max-w-3xl">
      <PageHeader title="Appearance" subtitle="How Deck itself looks. Desktop themes are under Personalization." />
      <Panel>
        <SettingRow title="Theme" description="System follows your desktop's light or dark preference.">
          <div className="flex rounded-md border border-line-strong p-0.5" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={settings.theme === t.id}
                onClick={() => set("theme", t.id)}
                className={cx("flex h-7 items-center gap-1.5 rounded px-2.5", settings.theme === t.id ? "bg-hover text-fg" : "text-fg-2 hover:text-fg")}
              >
                <t.icon className="size-3.5" /> {t.label}
              </button>
            ))}
          </div>
        </SettingRow>
        <SettingRow title="Accent color" description="Used for highlights, charts and the active item.">
          <div className="flex items-center gap-1.5" role="radiogroup" aria-label="Accent color">
            {ACCENTS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={settings.accent === c}
                aria-label={c}
                onClick={() => set("accent", c)}
                className="grid size-6 place-items-center rounded-full"
                style={{ background: c }}
              >
                {settings.accent === c && <Check className="size-3.5 text-black/70" />}
              </button>
            ))}
            <label className="relative ml-1 grid size-6 cursor-pointer place-items-center rounded-full border border-dashed border-line-strong text-meta text-fg-3" title="Custom color">
              +
              <input type="color" value={settings.accent} onChange={(e) => set("accent", e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" />
            </label>
          </div>
        </SettingRow>
      </Panel>
    </div>
  );
}
