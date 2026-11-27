// Deck's video and audio player. The browser engine decodes; the controls are Deck's own:
// a seek bar with hover time and buffered range, volume, speed, loop, frame stepping when
// paused, fullscreen, and keyboard shortcuts (Space or K, J and L, arrows, M, F, comma, period).
import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, Minimize, Music2, Pause, Play, Repeat, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { cx } from "../../components/ui";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function clock(t: number) {
  if (!Number.isFinite(t)) return "0:00";
  const s = Math.floor(t % 60);
  const m = Math.floor((t / 60) % 60);
  const h = Math.floor(t / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

// Volume and speed carry over between files in a session.
let lastVolume = 1;
let lastMuted = false;

export function VideoPlayer({ path, name, audio, compact, autoPlay }: { path: string; name: string; audio?: boolean; compact?: boolean; autoPlay?: boolean }) {
  const media = useRef<HTMLVideoElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(lastVolume);
  const [muted, setMuted] = useState(lastMuted);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(false);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const scrubbing = useRef(false);
  const [src, setSrc] = useState<string | null>(null);

  // GStreamer can't read asset:// URLs, so media streams from Deck's own local server.
  useEffect(() => {
    let alive = true;
    setSrc(null);
    api
      .mediaUrl(path)
      .then((u) => alive && setSrc(u))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [path]);

  useEffect(() => {
    setError(null);
    setTime(0);
    setDuration(0);
    setSize(null);
    setPlaying(false);
  }, [path]);

  useEffect(() => {
    const v = media.current;
    if (!v) return;
    v.volume = volume;
    v.muted = muted;
    lastVolume = volume;
    lastMuted = muted;
  }, [volume, muted]);
  useEffect(() => {
    if (media.current) media.current.playbackRate = speed;
  }, [speed]);

  const toggle = useCallback(() => {
    const v = media.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, []);
  const seek = useCallback((t: number) => {
    const v = media.current;
    if (v && Number.isFinite(v.duration)) v.currentTime = Math.min(v.duration, Math.max(0, t));
  }, []);
  const fullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else shell.current?.requestFullscreen().catch(() => {});
  }, []);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === shell.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const onKey = (e: React.KeyboardEvent) => {
    const v = media.current;
    if (!v) return;
    const k = e.key.toLowerCase();
    const handled = true;
    if (k === " " || k === "k") toggle();
    else if (k === "arrowleft") seek(v.currentTime - 5);
    else if (k === "arrowright") seek(v.currentTime + 5);
    else if (k === "j") seek(v.currentTime - 10);
    else if (k === "l") seek(v.currentTime + 10);
    else if (k === "arrowup") setVolume((x) => Math.min(1, x + 0.1));
    else if (k === "arrowdown") setVolume((x) => Math.max(0, x - 0.1));
    else if (k === "m") setMuted((m) => !m);
    else if (k === "f" && !audio) fullscreen();
    else if ((k === "," || k === ".") && v.paused) seek(v.currentTime + (k === "," ? -1 : 1) / 30);
    else if (k === "home") seek(0);
    else if (k === "end") seek(v.duration);
    else if (/^[0-9]$/.test(k)) seek((v.duration * Number(k)) / 10);
    else return;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const fromPointer = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return { x: f * r.width, t: f * duration };
  };

  const poke = () => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), 2200);
  };
  useEffect(() => () => window.clearTimeout(idleTimer.current), []);

  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  const pct = duration ? (time / duration) * 100 : 0;
  const hideControls = !audio && playing && idle && !scrubbing.current;

  return (
    <div
      ref={shell}
      data-player
      tabIndex={0}
      onKeyDown={onKey}
      onMouseMove={poke}
      className={cx("group relative flex min-h-0 flex-col overflow-hidden outline-none", audio ? "h-full items-center justify-center" : "h-full bg-black", compact && "h-auto rounded-md border border-line", hideControls && "cursor-none")}
    >
      {audio && (
        <div className="mb-8 flex flex-col items-center gap-4 text-center">
          <div className="grid size-40 place-items-center rounded-2xl border border-line bg-raised">
            <Music2 className={cx("size-14 text-fg-3", playing && "text-accent")} />
          </div>
          <div className="max-w-xl truncate text-title font-semibold">{name}</div>
        </div>
      )}
      <video
        ref={media}
        key={path}
        src={src ?? undefined}
        autoPlay={autoPlay}
        loop={loop}
        preload="metadata"
        playsInline
        onClick={audio ? undefined : toggle}
        onDoubleClick={audio ? undefined : fullscreen}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => !scrubbing.current && setTime(e.currentTarget.currentTime)}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration);
          if (v.videoWidth) setSize({ w: v.videoWidth, h: v.videoHeight });
          v.volume = volume;
          v.muted = muted;
          v.playbackRate = speed;
        }}
        onProgress={(e) => {
          const b = e.currentTarget.buffered;
          if (b.length) setBuffered(b.end(b.length - 1));
        }}
        onError={() => setError(`Deck couldn’t play this ${audio ? "audio" : "video"}. Its codec may be one the system’s media framework (GStreamer) can’t decode; the gstreamer1.0-plugins-good, -bad and -libav packages add most formats.`)}
        className={cx(audio ? "hidden" : "min-h-0 w-full flex-1 object-contain", compact && !audio && "max-h-64")}
      />
      {error && <p className="absolute inset-x-6 top-1/2 -translate-y-1/2 text-center text-fg-2">{error}</p>}
      {!playing && !error && !audio && duration > 0 && (
        <button type="button" onClick={toggle} aria-label="Play" className="absolute top-1/2 left-1/2 grid size-16 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/55 text-white backdrop-blur-sm hover:bg-black/70">
          <Play className="size-7 translate-x-0.5 fill-current" />
        </button>
      )}

      <div className={cx("w-full shrink-0 transition-opacity duration-200", !audio && "bg-gradient-to-t from-black/85 to-black/0 text-white", !audio && !compact && "absolute inset-x-0 bottom-0 pt-10", audio && "max-w-3xl px-6", hideControls && "opacity-0")}>
        {/* Seek bar */}
        <div
          ref={bar}
          className="relative mx-4 h-4 cursor-pointer"
          onPointerDown={(e) => {
            scrubbing.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            const p = fromPointer(e.clientX);
            setTime(p.t);
            seek(p.t);
          }}
          onPointerMove={(e) => {
            const p = fromPointer(e.clientX);
            setHover(p);
            if (scrubbing.current) {
              setTime(p.t);
              seek(p.t);
            }
          }}
          onPointerUp={() => (scrubbing.current = false)}
          onPointerLeave={() => setHover(null)}
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(time)}
        >
          <div className={cx("absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full transition-[height] group-hover:h-1.5", audio ? "bg-line" : "bg-white/25")}>
            <div className={cx("absolute inset-y-0 left-0 rounded-full", audio ? "bg-line-strong" : "bg-white/35")} style={{ width: `${duration ? (buffered / duration) * 100 : 0}%` }} />
            <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${pct}%` }} />
          </div>
          <div className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent opacity-0 shadow group-hover:opacity-100" style={{ left: `${pct}%` }} />
          {hover && (
            <div className="num pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-black/80 px-1.5 py-0.5 font-mono text-meta text-white" style={{ left: hover.x }}>
              {clock(hover.t)}
            </div>
          )}
        </div>

        <div className="flex h-11 items-center gap-1 px-3">
          <Btn label={playing ? "Pause (K)" : "Play (K)"} onClick={toggle} dark={!audio}>
            {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}
          </Btn>
          <Btn label="Back 10 seconds (J)" onClick={() => seek(time - 10)} dark={!audio}>
            <SkipBack />
          </Btn>
          <Btn label="Forward 10 seconds (L)" onClick={() => seek(time + 10)} dark={!audio}>
            <SkipForward />
          </Btn>
          <div className="group/vol flex items-center">
            <Btn label={muted ? "Unmute (M)" : "Mute (M)"} onClick={() => setMuted((m) => !m)} dark={!audio}>
              <VolumeIcon />
            </Btn>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              aria-label="Volume"
              onChange={(e) => {
                setVolume(Number(e.target.value));
                setMuted(false);
              }}
              className="w-0 opacity-0 transition-all duration-150 group-hover/vol:w-20 group-hover/vol:opacity-100 focus-visible:w-20 focus-visible:opacity-100"
            />
          </div>
          <span className={cx("num ml-2 font-mono text-meta", audio ? "text-fg-2" : "text-white/85")}>
            {clock(time)} <span className={audio ? "text-fg-3" : "text-white/50"}>/ {clock(duration)}</span>
          </span>
          <div className="ml-auto flex items-center gap-1">
            {size && !compact && <span className="num mr-2 font-mono text-meta text-white/60">{size.w}×{size.h}</span>}
            <button type="button" title="Playback speed" onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])} className={cx("num h-8 min-w-11 rounded-md px-1.5 font-mono text-meta", audio ? "hover:bg-hover" : "hover:bg-white/15")}>
              {speed}×
            </button>
            <Btn label={loop ? "Loop on" : "Loop off"} onClick={() => setLoop((l) => !l)} dark={!audio} active={loop}>
              <Repeat />
            </Btn>
            {!audio && (
              <Btn label={full ? "Exit fullscreen (F)" : "Fullscreen (F)"} onClick={fullscreen} dark>
                {full ? <Minimize /> : <Maximize />}
              </Btn>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Btn({ label, onClick, children, dark, active }: { label: string; onClick: () => void; children: React.ReactNode; dark?: boolean; active?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active} onClick={onClick} className={cx("grid size-8 place-items-center rounded-md [&>svg]:size-4", dark ? "hover:bg-white/15" : "text-fg-2 hover:bg-hover hover:text-fg", active && "text-accent")}>
      {children}
    </button>
  );
}
