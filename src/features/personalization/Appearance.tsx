import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { cx, Notice, PageHeader, Panel, Skeleton } from "../../components/ui";
import { DeskSettings } from "./shared";

export default function DesktopAppearance() {
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title="Appearance" subtitle="Themes, icons, cursors, fonts and wallpaper for your desktop. Deck’s own look is in Settings → Appearance." />
      <DeskSettings groups={["Appearance", "Fonts"]} />
      <Wallpapers />
    </div>
  );
}

/** Loads the image only when the tile scrolls into view. */
function Thumb({ path, selected, onPick }: { path: string; selected: boolean; onPick: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        api.wallpaperPreview(path).then(setSrc).catch(() => setSrc(""));
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [path]);
  return (
    <button ref={ref} type="button" onClick={onPick} title={path} className={cx("group relative aspect-video overflow-hidden rounded-md border", selected ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong")}>
      {src ? <img src={src} alt="" className="size-full object-cover" /> : <div className="skeleton size-full" />}
      {selected && (
        <span className="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full bg-accent text-on-accent">
          <Check className="size-3" />
        </span>
      )}
    </button>
  );
}

function Wallpapers() {
  const { data, error, refresh } = usePoll(api.wallpapers, { interval: null });
  const [msg, setMsg] = useState<string | null>(null);
  if (error) return <Notice tone="warn">{error}</Notice>;
  return (
    <Panel title="Wallpaper" meta={data?.current ?? undefined}>
      {msg && (
        <div className="mb-3">
          <Notice tone="warn">{msg}</Notice>
        </div>
      )}
      {!data ? (
        <Skeleton variant="cards" count={8} />
      ) : data.available.length === 0 ? (
        <p className="text-fg-3">No images found in /usr/share/backgrounds or ~/Pictures.</p>
      ) : (
        <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(10rem, 1fr))" }}>
          {data.available.map((p) => (
            <Thumb key={p} path={p} selected={p === data.current} onPick={() => api.setWallpaper(p).then(refresh).catch((e) => setMsg(errorMessage(e)))} />
          ))}
        </div>
      )}
    </Panel>
  );
}
