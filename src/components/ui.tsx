// Small shared building blocks. Kept deliberately plain: thin borders, tight spacing.
import type { CSSProperties, ReactNode } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { STATUS_LABEL, type Status } from "../features/registry";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

/** A group: one rounded card, with a bar for its title and actions when it has any. */
export function Panel({ title, meta, actions, children, className }: { title?: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="rounded-lg border border-line bg-surface">
        {(title || actions) && (
          <header className="flex min-h-11 items-center gap-2.5 border-b border-line py-1.5 pr-2 pl-4">
            {title && <h2 className="shrink-0 font-semibold">{title}</h2>}
            {meta && <span className="min-w-0 truncate text-meta text-fg-3">{meta}</span>}
            <div className="ml-auto flex shrink-0 items-center gap-1 text-fg-3">{actions}</div>
          </header>
        )}
        <div className="px-4 py-3">{children}</div>
      </div>
    </section>
  );
}

/** The one number a block answers, in the terminal's monospace. */
export function Readout({ value, unit, label, tone }: { value: ReactNode; unit?: ReactNode; label?: ReactNode; tone?: "warn" | "bad" }) {
  return (
    <div className="min-w-0">
      <div className={cx("flex items-baseline gap-1 font-mono", tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-fg")}>
        <span className="num text-readout font-medium tracking-tight">{value}</span>
        {unit && <span className="text-body text-fg-2">{unit}</span>}
      </div>
      {label && <div className="num truncate text-meta text-fg-3">{label}</div>}
    </div>
  );
}

/** The bar at the top of a page's card. It reaches the card's edges, past the page's padding. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="-mx-6 -mt-5 mb-5 flex min-h-16 items-center gap-4 border-b border-line px-6 py-3">
      <div className="min-w-0">
        <h1 className="text-title font-semibold">{title}</h1>
        {subtitle && <p className="max-w-3xl text-meta text-fg-2">{subtitle}</p>}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>
    </div>
  );
}

/** Horizontal usage bar. Colors shift to warning/critical at the given thresholds. */
export function Meter({ value, warn = 80, crit = 92, className }: { value: number; warn?: number; crit?: number; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  // Neutral until it matters: color only marks a warning or a critical level.
  const color = v >= crit ? "bg-bad" : v >= warn ? "bg-warn" : "bg-fg-3";
  return (
    <div className={cx("h-1 w-full overflow-hidden rounded-full bg-line", className)} role="meter" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cx("h-full rounded-full transition-[width] duration-200", color)} style={{ width: `${v}%` }} />
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-meta text-fg-3">{label}</div>
      <div className="num truncate text-title font-semibold">{value}</div>
      {hint && <div className="num truncate text-meta text-fg-3">{hint}</div>}
    </div>
  );
}

export function KV({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1.5">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-fg-3">{k}</dt>
          <dd className="selectable num min-w-0 truncate">{v ?? <span className="text-fg-3">Unknown</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

const STATUS_STYLE: Record<Status, string> = {
  planned: "text-fg-3 bg-raised",
  "in-progress": "text-warn bg-warn/12",
  implemented: "text-accent bg-accent/12",
  tested: "text-ok bg-ok/12",
  verified: "text-ok bg-ok/12",
};

export function StatusBadge({ status }: { status: Status }) {
  return <span className={cx("rounded px-1.5 py-px text-meta font-medium whitespace-nowrap", STATUS_STYLE[status])}>{STATUS_LABEL[status]}</span>;
}

/** A note in the flow of the page: a rule on the left instead of another box. */
export function Notice({ tone = "info", children }: { tone?: "info" | "warn"; children: ReactNode }) {
  const Icon = tone === "warn" ? AlertTriangle : Info;
  return (
    <div className={cx("flex gap-2.5 border-l-2 py-1 pr-2 pl-3", tone === "warn" ? "border-warn" : "border-line-strong")}>
      <Icon className={cx("mt-0.5 size-4 shrink-0", tone === "warn" ? "text-warn" : "text-fg-3")} />
      <div className={tone === "warn" ? "text-fg" : "text-fg-2"}>{children}</div>
    </div>
  );
}

/** One placeholder bar. */
export function Bone({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden className={cx("skeleton rounded", className)} style={style} />;
}

// Widths cycle so rows look like real, uneven content rather than a striped block.
const WIDTHS = ["72%", "54%", "88%", "63%", "47%", "80%", "58%", "69%"];

/**
 * Loading placeholder shaped like what is coming: table rows, panels, a readout block, app
 * cards, or a whole page. `label` is read by screen readers and, for slow operations, shown.
 */
export function Skeleton({ variant = "rows", count, label, showLabel }: { variant?: "rows" | "panels" | "readout" | "cards" | "page"; count?: number; label?: string; showLabel?: boolean }) {
  const n = count ?? { rows: 8, panels: 4, readout: 1, cards: 12, page: 1 }[variant];
  let body: ReactNode;
  if (variant === "rows") {
    body = (
      <div className="divide-y divide-line-soft">
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="flex items-center gap-4 py-2.5">
            <Bone className="h-3.5 w-1/4" />
            <Bone className="h-3" style={{ width: WIDTHS[i % WIDTHS.length], maxWidth: "45%" }} />
            <Bone className="ml-auto h-3 w-16" />
          </div>
        ))}
      </div>
    );
  } else if (variant === "panels") {
    body = (
      <div className="grid gap-3 lg:grid-cols-2">
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="space-y-3">
            <div className="space-y-3 rounded-lg border border-line bg-surface p-4">
            {Array.from({ length: 4 }, (_, j) => (
              <div key={j} className="flex gap-4">
                <Bone className="h-3 w-24" />
                <Bone className="h-3" style={{ width: WIDTHS[(i + j) % WIDTHS.length], maxWidth: "55%" }} />
              </div>
            ))}
            </div>
          </div>
        ))}
      </div>
    );
  } else if (variant === "readout") {
    body = (
      <div className="space-y-4">
        <div className="flex items-end gap-6">
          <Bone className="h-8 w-20" />
          <Bone className="h-1 flex-1" />
        </div>
        <Bone className="h-12 w-full" />
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="flex justify-between">
            <Bone className="h-3 w-24" />
            <Bone className="h-3 w-16" />
          </div>
        ))}
      </div>
    );
  } else if (variant === "cards") {
    body = (
      <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(17rem, 1fr))" }}>
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
            <Bone className="size-9 shrink-0 rounded-md" />
            <div className="flex-1 space-y-2">
              <Bone className="h-3.5 w-1/2" />
              <Bone className="h-3" style={{ width: WIDTHS[i % WIDTHS.length] }} />
            </div>
          </div>
        ))}
      </div>
    );
  } else {
    body = (
      <div className="space-y-5">
        <div className="space-y-2">
          <Bone className="h-6 w-56" />
          <Bone className="h-3.5 w-96 max-w-full" />
        </div>
        <Skeleton variant="rows" count={6} />
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" aria-label={label ?? "Loading"}>
      {body}
      {label && showLabel && <p className="mt-3 text-meta text-fg-3">{label}</p>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-2 text-fg-3">{children}</p>;
}

/** `type="submit"` is needed for a button that submits its form; the default never does. */
export function Button({ children, onClick, variant = "default", type = "button", disabled, title, className }: { children: ReactNode; onClick?: () => void; variant?: "default" | "primary" | "ghost"; type?: "button" | "submit"; disabled?: boolean; title?: string; className?: string }) {
  return (
    <button
      type={type}
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-body font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 [&>svg]:size-4",
        variant === "primary" && "bg-accent text-on-accent hover:brightness-110",
        variant === "default" && "border border-line-strong bg-linear-to-b from-fg/9 to-fg/4 hover:from-fg/14 hover:to-fg/8",
        variant === "ghost" && "text-fg-2 hover:bg-hover hover:text-fg",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx("relative h-5 w-9 shrink-0 rounded-full transition-colors", checked ? "bg-accent" : "bg-line-strong")}
    >
      <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]", checked ? "left-4.5" : "left-0.5")} />
    </button>
  );
}

export function SettingRow({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-line-soft py-3 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{title}</div>
        {description && <div className="text-meta text-fg-3">{description}</div>}
      </div>
      {children}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-raised px-1.5 py-px font-sans text-meta text-fg-2">{children}</kbd>;
}
