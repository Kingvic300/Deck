// Power mode switcher in the top bar: performance, balanced or power saver, one click away.
// Reads and sets power-profiles-daemon through the same commands as the Power page.
import { useEffect, useRef, useState } from "react";
import { Check, Gauge, Leaf, Scale, Zap, type LucideIcon } from "lucide-react";
import { api, errorMessage, isTauri } from "../services/api";
import type { PowerInfo } from "../types/system";
import { cx } from "./ui";
import { toast } from "./Toast";

const MODES: Record<string, { label: string; hint: string; icon: LucideIcon }> = {
  performance: { label: "Performance", hint: "Highest speed, more heat and battery use", icon: Zap },
  balanced: { label: "Balanced", hint: "Speed when needed, saves power when idle", icon: Scale },
  "power-saver": { label: "Power saver", hint: "Lower speed, longest battery life", icon: Leaf },
};
const mode = (p: string) => MODES[p] ?? { label: p, hint: "", icon: Gauge };

/** Fired after the profile changes, so the Power page can refresh too. */
export const PROFILE_EVENT = "deck:power-profile";

export function PowerMode() {
  const [info, setInfo] = useState<PowerInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const load = () => api.power().then(setInfo).catch(() => {});
  useEffect(() => {
    if (!isTauri) return;
    load();
    // The tray menu or another app can change it too.
    const t = setInterval(load, 30000);
    window.addEventListener(PROFILE_EVENT, load);
    return () => {
      clearInterval(t);
      window.removeEventListener(PROFILE_EVENT, load);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    load();
    setErr(null);
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!info?.profiles?.length) return null;
  const current = info.activeProfile ? mode(info.activeProfile) : null;
  const Icon = current?.icon ?? Gauge;

  const pick = (p: string) => {
    if (p === info.activeProfile) return setOpen(false);
    // Optimistic: show the new mode at once, go back if the daemon refuses.
    const before = info.activeProfile;
    setInfo({ ...info, activeProfile: p });
    setBusy(p);
    setErr(null);
    setOpen(false);
    api
      .setProfile(p)
      .then(() => window.dispatchEvent(new Event(PROFILE_EVENT)))
      .catch((e) => {
        setInfo((i) => (i ? { ...i, activeProfile: before } : i));
        toast(`Could not switch power mode: ${errorMessage(e)}`, { tone: "warn" });
      })
      .finally(() => setBusy(null));
  };

  return (
    <div ref={box} className="relative ml-1 shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={`Power mode: ${current?.label ?? "unknown"}`}
        className={cx(
          "flex h-8 items-center gap-1.5 rounded-md px-2 text-meta hover:bg-hover",
          open ? "bg-hover text-fg" : "text-fg-2",
          info.activeProfile === "performance" && "text-accent",
        )}
      >
        <Icon className="size-4" />
        <span className="max-lg:hidden">{current?.label ?? "Power"}</span>
      </button>
      {open && (
        <div role="menu" aria-label="Power mode" className="absolute top-full right-0 z-50 mt-1 w-72 overflow-hidden rounded-lg border border-line-strong bg-raised py-1 shadow-xl">
          <div className="px-3 pt-1.5 pb-1 text-meta text-fg-3">Power mode</div>
          {info.profiles.map((p) => {
            const m = mode(p);
            const on = p === info.activeProfile;
            return (
              <button
                key={p}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                disabled={busy !== null}
                onClick={() => pick(p)}
                className={cx("flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-hover disabled:opacity-60", on && "bg-accent/10")}
              >
                <m.icon className={cx("mt-0.5 size-4 shrink-0", on ? "text-accent" : "text-fg-3")} />
                <span className="min-w-0 flex-1">
                  <span className={cx("block", on ? "font-medium text-fg" : "text-fg-2")}>{busy === p ? "Switching…" : m.label}</span>
                  {m.hint && <span className="block text-meta text-fg-3">{m.hint}</span>}
                </span>
                {on && <Check className="mt-0.5 size-4 shrink-0 text-accent" />}
              </button>
            );
          })}
          {err && <div className="mx-3 my-1.5 text-meta text-warn">{err}</div>}
          <a href="#/power" onClick={() => setOpen(false)} className="mt-1 block border-t border-line-soft px-3 pt-2 pb-1.5 text-meta text-fg-3 hover:text-fg-2">
            More power settings
          </a>
        </div>
      )}
    </div>
  );
}
