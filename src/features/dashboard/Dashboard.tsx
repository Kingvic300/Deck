// Customizable dashboard. Layout is stored as a list of "id" or "id:wide" strings in the
// `dashboardWidgets` setting: order = position, absence = hidden, ":wide" = full width.
import { useState } from "react";
import { ArrowDown, ArrowUp, Columns2, Eye, EyeOff, RectangleHorizontal, Settings2 } from "lucide-react";
import { Button, cx, Notice, PageHeader, Panel } from "../../components/ui";
import { isTauri } from "../../services/api";
import { useSettings } from "../../stores/settings";
import { useEnvironment } from "../../stores/environment";
import { navigate } from "../../hooks/useRoute";
import { missingTools } from "../settings/Setup";
import { useMetrics } from "../../stores/metrics";
import { duration } from "../../utils/format";
import { VitalsStrip, WIDGETS } from "./widgets";

type Slot = { id: string; wide: boolean };

const DEFAULT_LAYOUT = ["health", "cpu", "memory", "network", "storage", "processes", "disk-io", "sensors", "battery", "updates"];

/** Starting points for the layout; any of them can then be rearranged. */
const PRESETS: { label: string; layout: string[] }[] = [
  { label: "Default", layout: DEFAULT_LAYOUT },
  { label: "Minimal", layout: ["cpu", "memory", "storage"] },
  { label: "Monitoring", layout: ["cpu:wide", "memory", "network", "disk-io", "sensors", "gpu", "processes"] },
  { label: "Maintenance", layout: ["health:wide", "updates", "services", "storage", "recent"] },
];

function parse(layout: string[]): Slot[] {
  const src = layout.length ? layout : DEFAULT_LAYOUT;
  return src.map((s) => ({ id: s.split(":")[0], wide: s.endsWith(":wide") })).filter((s) => WIDGETS.some((w) => w.id === s.id));
}

const serialize = (slots: Slot[]) => slots.map((s) => (s.wide ? `${s.id}:wide` : s.id));

export default function Dashboard() {
  const { settings, set } = useSettings();
  const { env } = useEnvironment();
  const m = useMetrics();
  const [editing, setEditing] = useState(false);
  const slots = parse(settings.dashboardWidgets);
  const save = (next: Slot[]) => set("dashboardWidgets", serialize(next)).catch(() => {});

  const move = (i: number, d: -1 | 1) => {
    const next = [...slots];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    save(next);
  };
  const hidden = WIDGETS.filter((w) => !slots.some((s) => s.id === w.id));

  return (
    <div>
      <PageHeader
        title={env?.hostname ?? "Dashboard"}
        subtitle={[env?.distro.prettyName, env?.kernel && `Linux ${env.kernel}`, env?.desktop.raw, m && `up ${duration(m.uptime)}`, m && `${m.processCount} processes`]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <Button variant={editing ? "primary" : "default"} onClick={() => setEditing((e) => !e)}>
            <Settings2 /> {editing ? "Done" : "Customize"}
          </Button>
        }
      />
      {isTauri && !editing && <VitalsStrip />}
      {env && !settings.setupChecklistDismissed && (() => {
        const missing = missingTools(env, settings.disabledModules);
        if (!missing.length) return null;
        const modules = new Set(missing.flatMap((m) => m.modules.map((x) => x.id))).size;
        return (
          <div className="mb-4">
            <Notice>
              {missing.length} system package{missing.length === 1 ? " is" : "s are"} missing, so parts of {modules} module{modules === 1 ? "" : "s"} are unavailable.
              <Button className="ml-3 h-7" onClick={() => navigate("setup")}>
                Review
              </Button>
              <Button className="ml-2 h-7" variant="ghost" onClick={() => set("setupChecklistDismissed", true)}>
                Dismiss
              </Button>
            </Notice>
          </div>
        );
      })()}
      {!isTauri && (
        <div className="mb-4">
          <Notice tone="warn">You are viewing Deck in a browser. Live system data is only available in the desktop app (`npm run tauri dev`).</Notice>
        </div>
      )}
      {/* Masonry columns: panels of different heights pack without holes. Order runs down each column. */}
      <div className="gap-5 lg:columns-2 2xl:columns-3">
        {slots.map((s, i) => {
          const w = WIDGETS.find((x) => x.id === s.id)!;
          return (
            <Panel
              key={s.id}
              title={w.title}
              meta={w.meta?.(m)}
              className={cx("masonry-item", s.wide && "span-all", editing && "border-dashed border-line-strong")}
              actions={
                editing && (
                  <>
                    <IconBtn label="Move up" onClick={() => move(i, -1)} disabled={i === 0}>
                      <ArrowUp />
                    </IconBtn>
                    <IconBtn label="Move down" onClick={() => move(i, 1)} disabled={i === slots.length - 1}>
                      <ArrowDown />
                    </IconBtn>
                    <IconBtn label={s.wide ? "Half width" : "Full width"} onClick={() => save(slots.map((x) => (x.id === s.id ? { ...x, wide: !x.wide } : x)))}>
                      {s.wide ? <Columns2 /> : <RectangleHorizontal />}
                    </IconBtn>
                    <IconBtn label="Hide" onClick={() => save(slots.filter((x) => x.id !== s.id))}>
                      <EyeOff />
                    </IconBtn>
                  </>
                )
              }
            >
              {w.render()}
            </Panel>
          );
        })}
      </div>
      {editing && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-fg-3">{hidden.length ? "Hidden widgets:" : "All widgets are shown."}</span>
          {hidden.map((w) => (
            <Button key={w.id} onClick={() => save([...slots, { id: w.id, wide: false }])}>
              <Eye /> {w.title}
            </Button>
          ))}
          <span className="ml-auto text-fg-3">Layouts:</span>
          {PRESETS.map((p) => (
            <Button key={p.label} variant="ghost" onClick={() => set("dashboardWidgets", p.layout).catch(() => {})}>
              {p.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

function IconBtn({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} onClick={onClick} disabled={disabled} className="grid size-7 place-items-center rounded hover:bg-hover hover:text-fg disabled:opacity-30 [&>svg]:size-3.5">
      {children}
    </button>
  );
}
