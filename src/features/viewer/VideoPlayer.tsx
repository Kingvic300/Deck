// Deck's video and audio player. The browser engine decodes; the controls are Deck's own:
// a seek bar with hover time and buffered range, volume, speed, loop, frame stepping when
// paused, fullscreen, and keyboard shortcuts (Space or K, J and L, arrows, M, F, comma, period).
// Space works page-wide, not only while the player has focus. Long videos (2 min or more) and
// long audio (10 min or more) resume where you stopped. In the Viewer page, Previous and Next
// (or P and N) move through the other videos, or audio files, in the same folder.
import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, Minimize, Music2, Pause, Play, Repeat, SkipBack, SkipForward, StepBack, StepForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { api, errorMessage, MEDIA } from "../../services/api";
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
// Set when Previous/Next opens a file, so it starts playing like the one before it.
let playNextOnLoad = false;

// Where each long file was stopped, newest 200 kept, in localStorage.
const RESUME_KEY = "deck:resume";
type Resume = Record<string, { t: number; at: number }>;
const resumeMin = (audio?: boolean) => (audio ? 600 : 120);
function loadResume(): Resume {
  try {
    return JSON.parse(localStorage.getItem(RESUME_KEY) ?? "{}") as Resume;
  } catch {
    return {};
  }
}
function saveResume(path: string, t: number, duration: number, audio?: boolean) {
  if (!Number.isFinite(duration) || duration <= 0) return;
  const m = loadResume();
  // Nothing to resume for short files, the first seconds, or a file watched to the end.
  if (duration < resumeMin(audio) || t < 10 || t > duration - 15) delete m[path];
  else m[path] = { t, at: Date.now() };
  const newest = Object.entries(m)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, 200);
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    /* storage full: resuming is a convenience */
  }
}

export function VideoPlayer({ path, name, audio, compact, autoPlay, onOpen }: { path: string; name: string; audio?: boolean; compact?: boolean; autoPlay?: boolean; onOpen?: (path: string) => void }) {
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
  const [resumed, setResumed] = useState<number | null>(null);
  const [siblings, setSiblings] = useState<string[]>([]);
  // Read on the first render and cleared after mount, so StrictMode's double render sees it too.
  const startPlaying = useRef(playNextOnLoad).current;
  useEffect(() => {
    playNextOnLoad = false;
  }, []);
  // Latest position of this file, saved when the file changes or the player closes.
  const pos = useRef<{ path: string; t: number; d: number; saved: number }>({ path, t: 0, d: 0, saved: 0 });
  useEffect(() => {
    pos.current = { path, t: 0, d: 0, saved: 0 };
    return () => {
      const p = pos.current;
      if (p.path === path && p.d) saveResume(p.path, p.t, p.d, audio);
    };
  }, [path, audio]);

  // Other files of the same kind in the folder, in name order, for Previous and Next.
  useEffect(() => {
    if (!onOpen || compact) return;
    let alive = true;
    const re = audio ? MEDIA.audio : MEDIA.video;
    api
      .list(path.slice(0, path.lastIndexOf("/")) || "/", false)
      .then((l) => alive && setSiblings(l.entries.filter((e) => e.kind === "file" && re.test(e.name)).map((e) => e.path).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [path, audio, compact, onOpen]);
  const at = siblings.indexOf(path);
  const prevFile = at > 0 ? siblings[at - 1] : null;
  const nextFile = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : null;
  const go = useCallback(
    (p: string | null) => {
      if (!p || !onOpen) return;
      playNextOnLoad = !media.current?.paused;
      onOpen(p);
    },
    [onOpen],
  );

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
    setResumed(null);
  }, [path]);
  useEffect(() => {
    if (resumed == null) return;
    const t = window.setTimeout(() => setResumed(null), 7000);
    return () => window.clearTimeout(t);
  }, [resumed]);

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
    if (!v || e.ctrlKey || e.altKey || e.metaKey) return;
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
    else if (k === "n" && nextFile) go(nextFile);
    else if (k === "p" && prevFile) go(prevFile);
    else return;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // Focus the player when a file opens, so its keyboard shortcuts work without a click first.
  useEffect(() => {
    if (src && !compact) shell.current?.focus({ preventScroll: true });
  }, [src, compact]);

  // Space plays and pauses even when focus is elsewhere on the page (a toolbar button, or
  // nothing). Text fields keep their Space; keys inside the player go through onKey instead.
  useEffect(() => {
    if (compact) return;
    const onSpace = (e: KeyboardEvent) => {
      if (e.key !== " " || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (shell.current?.contains(t)) return;
      if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onSpace);
    return () => window.removeEventListener("keydown", onSpace);
  }, [compact, toggle]);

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
        autoPlay={autoPlay || startPlaying}
        loop={loop}
        preload="metadata"
        playsInline
        onClick={audio ? undefined : toggle}
        onDoubleClick={audio ? undefined : fullscreen}
        onPlay={() => setPlaying(true)}
        onPause={(e) => {
          setPlaying(false);
          saveResume(path, e.currentTarget.currentTime, e.currentTarget.duration, audio);
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (!scrubbing.current) setTime(v.currentTime);
          const p = pos.current;
          p.t = v.currentTime;
          p.d = v.duration;
          if (Date.now() - p.saved > 5000) {
            p.saved = Date.now();
            saveResume(path, v.currentTime, v.duration, audio);
          }
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration);
          if (v.videoWidth) setSize({ w: v.videoWidth, h: v.videoHeight });
          v.volume = volume;
          v.muted = muted;
          v.playbackRate = speed;
          const r = loadResume()[path];
          if (r && v.duration >= resumeMin(audio) && r.t < v.duration - 15) {
            v.currentTime = r.t;
            setTime(r.t);
            setResumed(r.t);
          }
        }}
        onProgress={(e) => {
          const b = e.currentTarget.buffered;
          if (b.length) setBuffered(b.end(b.length - 1));
        }}
        onError={() => setError(`Deck couldn’t play this ${audio ? "audio" : "video"}. Its codec may be one the system’s media framework (GStreamer) can’t decode; the gstreamer1.0-plugins-good, -bad and -libav packages add most formats.`)}
        className={cx(audio ? "hidden" : "min-h-0 w-full flex-1 object-contain", compact && !audio && "max-h-64")}
      />
      {error && <p className="absolute inset-x-6 top-1/2 -translate-y-1/2 text-center text-fg-2">{error}</p>}
      {resumed != null && !error && (
        <div className={cx("absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-3 rounded-full px-3.5 py-1.5 text-meta shadow-lg", audio ? "border border-line bg-raised text-fg-2" : "bg-black/70 text-white backdrop-blur-sm")} role="status">
          <span className="num">Resumed at {clock(resumed)}</span>
          <button
            type="button"
            onClick={() => {
              seek(0);
              setResumed(null);
            }}
            className="font-medium text-accent hover:underline"
          >
            Start over
          </button>
        </div>
      )}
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
          {onOpen && siblings.length > 1 && (
            <Btn label={prevFile ? `Previous: ${prevFile.split("/").pop()} (P)` : "No previous file"} onClick={() => go(prevFile)} dark={!audio} disabled={!prevFile}>
              <StepBack />
            </Btn>
          )}
          {onOpen && siblings.length > 1 && (
            <Btn label={nextFile ? `Next: ${nextFile.split("/").pop()} (N)` : "No next file"} onClick={() => go(nextFile)} dark={!audio} disabled={!nextFile}>
              <StepForward />
            </Btn>
          )}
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

function Btn({ label, onClick, children, dark, active, disabled }: { label: string; onClick: () => void; children: React.ReactNode; dark?: boolean; active?: boolean; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick} className={cx("grid size-8 place-items-center rounded-md disabled:opacity-30 [&>svg]:size-4", dark ? "hover:bg-white/15" : "text-fg-2 hover:bg-hover hover:text-fg", active && "text-accent")}>
      {children}
    </button>
  );
}
