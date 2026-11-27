import { useEffect, useRef, useState } from "react";
import { AppWindow, Circle, Crop, FolderOpen, Monitor, Square, Trash2, Video } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { usePoll } from "../../hooks/usePoll";
import { Button, cx, Empty, Notice, PageHeader, Panel, Skeleton, Toggle } from "../../components/ui";
import { Select } from "../../components/Select";
import { ConfirmDialog } from "../../components/dialog";
import { bytes, timeAgo } from "../../utils/format";

function Thumb({ path }: { path: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        io.disconnect();
        api
          .preview(path)
          .then((p) => setSrc(p.kind === "image" ? p.dataUrl : ""))
          .catch(() => setSrc(""));
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [path]);
  return <div ref={ref} className="aspect-video w-full overflow-hidden rounded bg-raised">{src ? <img src={src} alt="" className="size-full object-cover" /> : src === "" ? null : <div className="skeleton size-full" />}</div>;
}

export default function Screenshots() {
  const tools = usePoll(api.captureTools, { interval: null });
  const list = usePoll(api.captures, { interval: null });
  const rec = usePoll(api.recordStatus, { interval: 2000 });
  const [delay, setDelay] = useState(0);
  const [audio, setAudio] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "info" | "warn"; text: string } | null>(null);
  const [del, setDel] = useState<string | null>(null);

  const shoot = (kind: "full" | "window" | "region") => {
    setBusy(true);
    setMsg(kind === "region" ? { tone: "info", text: "Drag to select the area." } : null);
    api
      .screenshot(kind, delay)
      .then((p) => {
        setMsg({ tone: "info", text: `Saved ${p}` });
        list.refresh();
      })
      .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
      .finally(() => setBusy(false));
  };

  if (!tools.data) return <Skeleton variant="page" />;
  const t = tools.data;

  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title="Screenshots" subtitle={`Saved to ${t.folder}. Recordings go to ~/Videos.`} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Panel title="Take a screenshot" meta={t.screenshot ? `using ${t.screenshot}` : undefined}>
        {!t.screenshot ? (
          <Empty>No screenshot tool is installed. Install one with: sudo apt install xfce4-screenshooter (or scrot, gnome-screenshot).</Empty>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={busy} onClick={() => shoot("full")}>
              <Monitor /> Whole screen
            </Button>
            <Button disabled={busy} onClick={() => shoot("window")}>
              <AppWindow /> Active window
            </Button>
            <Button disabled={busy} onClick={() => shoot("region")}>
              <Crop /> Select area
            </Button>
            <span className="ml-2 text-fg-3">after</span>
            <Select label="Delay" value={delay} onChange={setDelay} options={[0, 3, 5, 10].map((d) => ({ value: d, label: d ? `${d} seconds` : "no delay" }))} />
            <span className="text-meta text-fg-3">Use a delay to capture menus, or Deck’s own window.</span>
          </div>
        )}
      </Panel>
      <Panel title="Record the screen" meta={t.recorder ? "ffmpeg, MP4" : undefined}>
        {!t.recorder ? (
          <Empty>{t.wayland ? "Recording from Deck needs an X11 session; use your desktop’s recorder on Wayland." : "Install ffmpeg to record: sudo apt install ffmpeg"}</Empty>
        ) : rec.data ? (
          <div className="flex items-center gap-3">
            <Circle className="size-3 animate-pulse fill-bad text-bad" />
            <span className="font-medium">Recording</span>
            <span className="truncate font-mono text-meta text-fg-3">{rec.data}</span>
            <Button
              className="ml-auto"
              onClick={() =>
                api
                  .recordStop()
                  .then((p) => {
                    setMsg({ tone: "info", text: `Saved ${p}` });
                    rec.refresh();
                    list.refresh();
                  })
                  .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
              }
            >
              <Square /> Stop
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <Button
              onClick={() =>
                api
                  .recordStart(audio)
                  .then(() => rec.refresh())
                  .catch((e) => setMsg({ tone: "warn", text: errorMessage(e) }))
              }
            >
              <Video /> Start recording
            </Button>
            <label className="flex items-center gap-2 text-fg-2">
              <Toggle label="Record sound" checked={audio} onChange={setAudio} /> Include sound (PulseAudio or PipeWire)
            </label>
          </div>
        )}
      </Panel>
      <Panel title="Recent captures">
        {!list.data ? (
          <Skeleton variant="cards" count={6} />
        ) : list.data.length === 0 ? (
          <Empty>No screenshots or recordings yet.</Empty>
        ) : (
          <ul className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(13rem, 1fr))" }}>
            {list.data.map((c) => (
              <li key={c.path} className="rounded-md border border-line bg-surface p-2">
                {c.video ? (
                  <div className="grid aspect-video place-items-center rounded bg-raised text-fg-3">
                    <Video className="size-6" />
                  </div>
                ) : (
                  <Thumb path={c.path} />
                )}
                <div className="mt-2 flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-meta" title={c.path}>
                      {c.path.split("/").pop()}
                    </div>
                    <div className="num text-meta text-fg-3">
                      {bytes(c.size)} · {timeAgo(c.at)}
                    </div>
                  </div>
                  <button type="button" title="Open" aria-label="Open" onClick={() => api.open(c.path)} className={cx("grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-fg")}>
                    <FolderOpen className="size-4" />
                  </button>
                  <button type="button" title="Move to Trash" aria-label="Move to Trash" onClick={() => setDel(c.path)} className="grid size-7 place-items-center rounded text-fg-3 hover:bg-hover hover:text-bad">
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {del && <ConfirmDialog title="Move this capture to the Trash?" body={<span className="font-mono text-meta break-all">{del}</span>} confirm="Move to Trash" onClose={() => setDel(null)} onConfirm={() => api.trash([del]).then(list.refresh)} />}
    </div>
  );
}
