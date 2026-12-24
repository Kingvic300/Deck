// Deck's video and audio player. The browser engine decodes; the controls are Deck's own:
// a seek bar with hover time and buffered range, volume, speed, loop, frame stepping when
// paused, fullscreen, and keyboard shortcuts (Space or K, J and L, arrows, M, F, comma, period).
// The arrows skip 10 seconds. They and Space work page-wide, not only while the player has focus. Long videos (2 min or more) and
// long audio (10 min or more) resume where you stopped. The volume is the computer's own, so it
// follows the volume keys and they follow it. It goes to 125%, on VLC's scale: past 100% Deck raises
// its own stream in the sound server, as VLC does, so the sound is never buffered in the page. In a file tab, Previous and Next
// (or P and N) move through the other videos, or audio files, in the same folder.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronsLeft, ChevronsRight, Maximize, Minimize, Music2, Pause, Play, Repeat, RotateCcw, RotateCw, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from "lucide-react";
import { api, errorMessage, isTauri, MEDIA } from "../../services/api";
import type { SoundLevel } from "../../types/system";
import { cx } from "../../components/ui";

/** Seconds skipped by the arrow keys, J and L, and the two skip buttons. */
const SKIP = 10;
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export function clock(t: number) {
  if (!Number.isFinite(t)) return "0:00";
  const s = Math.floor(t % 60);
  const m = Math.floor((t / 60) % 60);
  const h = Math.floor(t / 3600);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * 1 is the file's own level; above it the sound is amplified. The scale is VLC's, which is also the
 * sound server's: the sound's level is the cube of the volume. 125%, VLC's own top, is about twice
 * the file's level (+6 dB). 200% would be 8 times it, which clips most sound and muffles it.
 */
const MAX_VOLUME = 1.25;
/** What the media element, whose volume is a plain multiplier, gets for a volume on that scale. */
const elementVolume = (v: number) => Math.min(1, v) ** 3;
const clampVolume = (v: number) => Math.min(MAX_VOLUME, Math.max(0, Math.round(v * 100) / 100));

// Without a sound server to link to, volume carries over between files and, through localStorage,
// between sessions. In the app the computer's volume replaces it, so no old boost is brought back.
const VOLUME_KEY = "deck:volume";
const storedVolume = Number(localStorage.getItem(VOLUME_KEY) ?? 1);
let lastVolume = Number.isFinite(storedVolume) ? Math.min(isTauri ? 1 : MAX_VOLUME, clampVolume(storedVolume)) : 1;
let lastMuted = false;

/**
 * Volume past 100% is set on Deck's stream in the sound server, the way VLC does it (see
 * player_volume.rs). Requests run one at a time and only the newest waiting one is sent, so a fast
 * wheel never leaves an older level last.
 */
let boosted = false;
let sending = false;
let waiting: { pct: number; done: (ok: boolean) => void } | null = null;
function setStreamLevel(pct: number): Promise<boolean> {
  if (!isTauri) return Promise.resolve(false);
  return new Promise((done) => {
    waiting?.done(true);
    waiting = { pct, done };
    if (!sending) void pump();
  });
}
async function pump() {
  sending = true;
  while (waiting) {
    const { pct, done } = waiting;
    waiting = null;
    done(await api.playerVolume(pct).catch(() => false));
  }
  sending = false;
}
// The computer's volume, sent the same way: one request at a time, waiting changes merged.
type SystemChange = { volume?: number; mute?: boolean };
let systemWaiting: SystemChange | null = null;
let systemSending = false;
async function setSystem(change: SystemChange) {
  systemWaiting = { ...systemWaiting, ...change };
  if (systemSending) return;
  systemSending = true;
  while (systemWaiting) {
    const next: SystemChange = systemWaiting;
    systemWaiting = null;
    await api.soundSet("output", "@DEFAULT_SINK@", next).catch(() => {});
  }
  systemSending = false;
}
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
  const [jump, setJump] = useState<{ dir: 1 | -1; total: number } | null>(null);
  const jumpTimer = useRef<number | undefined>(undefined);
  const [boostFailed, setBoostFailed] = useState(false);
  // Whether the player's volume is the computer's; false in a browser or without a sound server.
  const [linked, setLinked] = useState(false);
  // The computer itself is past 100%, so the player adds no boost of its own.
  const systemOver = useRef(false);
  const [showVolume, setShowVolume] = useState(false);
  const volumeTimer = useRef<number | undefined>(undefined);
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

  const max = boostFailed || (linked && compact) ? 1 : MAX_VOLUME;
  // The latest level for handlers that run between renders, such as a fast wheel.
  const level = useRef({ volume, muted, max, linked });
  level.current = { volume, muted, max, linked };
  // When the player last changed the computer's volume. Reports of its own changes trail behind a
  // drag, so they are left out until it settles.
  const changedAt = useRef(0);
  const settleTimer = useRef<number | undefined>(undefined);

  /** Shows the level over the picture for a second; the controls hide while a video plays. */
  const flashVolume = useCallback(() => {
    setShowVolume(true);
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => setShowVolume(false), 1000);
  }, []);

  // Follow the computer's volume, whatever changes it.
  useEffect(() => {
    let alive = true;
    const follow = (l: SoundLevel | null) => {
      if (!alive || !l) return;
      const wait = changedAt.current + 400 - Date.now();
      if (wait > 0) {
        window.clearTimeout(settleTimer.current);
        settleTimer.current = window.setTimeout(read, wait);
        return;
      }
      const now = level.current;
      const system = l.volume / 100;
      // At exactly 100% the player's own boost, if any, stays on top.
      const boosting = system === 1 && now.volume > 1 && !systemOver.current;
      systemOver.current = system > 1;
      const next = boosting ? now.volume : Math.min(now.max, system);
      if (now.linked && (next !== now.volume || l.mute !== now.muted)) flashVolume();
      level.current = { ...now, volume: next, muted: l.mute, linked: true };
      setLinked(true);
      setVolume(next);
      setMuted(l.mute);
    };
    const read = () => void api.soundLevel().then(follow, () => {});
    const off = api.onSoundLevel(follow);
    if (isTauri) read();
    return () => {
      alive = false;
      window.clearTimeout(settleTimer.current);
      void off.then((f) => f());
    };
  }, [flashVolume]);

  /** Changes the level from the player: the computer's volume when linked, else the player's own. */
  const change = useCallback((to: number, mute = false) => {
    const now = level.current;
    const next = Math.min(now.max, clampVolume(to));
    if (now.linked) {
      changedAt.current = Date.now();
      const c: SystemChange = {};
      if (next !== now.volume) {
        c.volume = Math.round(Math.min(1, next) * 100);
        systemOver.current = false;
      }
      if (mute !== now.muted) c.mute = mute;
      if (c.volume !== undefined || c.mute !== undefined) void setSystem(c);
    }
    level.current = { ...now, volume: next, muted: mute };
    setVolume(next);
    setMuted(mute);
  }, []);
  const toggleMute = useCallback(() => change(level.current.volume, !level.current.muted), [change]);

  useEffect(() => {
    const v = media.current;
    if (!v) return;
    // Linked, the element plays at full level and the computer's volume and mute do the rest.
    v.volume = linked ? 1 : elementVolume(volume);
    v.muted = !linked && muted;
    // Past 100% the element stays at full volume and the sound server's stream carries the rest.
    // WebKitGTK plays through that same stream and sets it to the cube root of the element's volume.
    if (!compact && volume > 1 && !systemOver.current) {
      boosted = true;
      setStreamLevel(Math.round(volume * 100)).then((ok) => !ok && setBoostFailed(true));
    } else if (!compact && boosted) {
      boosted = false;
      void setStreamLevel(linked ? 100 : Math.round(volume * 100));
    }
    lastVolume = volume;
    lastMuted = muted;
    if (!linked) localStorage.setItem(VOLUME_KEY, String(volume));
  }, [volume, muted, src, compact, linked]);
  // A closed player ends its boost.
  useEffect(
    () => () => {
      if (compact || !boosted) return;
      boosted = false;
      void setStreamLevel(100);
    },
    [compact],
  );
  /** Changes the volume from the keys or the wheel, and shows the new level over the picture. */
  const nudge = useCallback(
    (by: number) => {
      change(level.current.volume + by);
      flashVolume();
    },
    [change, flashVolume],
  );
  useEffect(() => () => window.clearTimeout(volumeTimer.current), []);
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
  // Jump by SKIP seconds. Reads the element's own clock, not the last timeupdate, so quick
  // repeated presses add up; the badge shows the running total while they do.
  const skip = useCallback(
    (dir: 1 | -1) => {
      const v = media.current;
      if (!v || !Number.isFinite(v.duration)) return;
      seek(v.currentTime + dir * SKIP);
      setTime(v.currentTime);
      setJump((j) => ({ dir, total: (j?.dir === dir ? j.total : 0) + SKIP }));
      window.clearTimeout(jumpTimer.current);
      jumpTimer.current = window.setTimeout(() => setJump(null), 800);
    },
    [seek],
  );
  useEffect(() => () => window.clearTimeout(jumpTimer.current), []);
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
    else if (k === "arrowleft" || k === "j") skip(-1);
    else if (k === "arrowright" || k === "l") skip(1);
    else if (k === "arrowup") nudge(0.05);
    else if (k === "arrowdown") nudge(-0.05);
    else if (k === "m") toggleMute();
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

  // Space plays and pauses, and the left and right arrows skip, even when focus is elsewhere on
  // the page (a toolbar button, or nothing). Text fields keep these keys; keys inside the player
  // go through onKey instead.
  useEffect(() => {
    if (compact) return;
    const onPageKey = (e: KeyboardEvent) => {
      const arrow = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : null;
      if ((!arrow && e.key !== " ") || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || (e.repeat && !arrow)) return;
      const t = e.target as HTMLElement | null;
      if (shell.current?.contains(t)) return;
      if (t?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable='true']")) return;
      e.preventDefault();
      if (arrow) skip(arrow);
      else toggle();
    };
    window.addEventListener("keydown", onPageKey);
    return () => window.removeEventListener("keydown", onPageKey);
  }, [compact, toggle, skip]);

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
        // "auto" for video so the first frame shows before play; audio only needs its length.
        preload={audio ? "metadata" : "auto"}
        playsInline
        onWheel={compact ? undefined : (e) => e.deltaY && nudge(e.deltaY < 0 ? 0.05 : -0.05)}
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
          v.volume = linked ? 1 : elementVolume(volume);
          v.muted = !linked && muted;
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
      {showVolume && !error && (
        <div role="status" className={cx("num pointer-events-none absolute top-4 right-4 z-10 rounded-md px-3 py-1.5 text-title font-medium", audio ? "border border-line bg-raised text-fg" : "bg-black/70 text-white")}>
          {muted ? "Muted" : `Volume ${Math.round(volume * 100)}%`}
        </div>
      )}
      {jump && !error && (
        <div
          role="status"
          className={cx("num pointer-events-none absolute top-1/2 z-10 flex -translate-y-1/2 items-center gap-2 rounded-full px-4 py-2 text-body font-medium", jump.dir < 0 ? "left-[12%]" : "right-[12%]", audio ? "border border-line bg-raised text-fg" : "bg-black/70 text-white")}
        >
          {jump.dir < 0 && <ChevronsLeft className="size-4" />}
          {jump.total} seconds
          {jump.dir > 0 && <ChevronsRight className="size-4" />}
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
              <SkipBack />
            </Btn>
          )}
          {onOpen && siblings.length > 1 && (
            <Btn label={nextFile ? `Next: ${nextFile.split("/").pop()} (N)` : "No next file"} onClick={() => go(nextFile)} dark={!audio} disabled={!nextFile}>
              <SkipForward />
            </Btn>
          )}
          <Btn label="Back 10 seconds (←)" onClick={() => skip(-1)} dark={!audio}>
            <SkipIcon dir={-1} />
          </Btn>
          <Btn label="Forward 10 seconds (→)" onClick={() => skip(1)} dark={!audio}>
            <SkipIcon dir={1} />
          </Btn>
          <Btn label={muted ? "Unmute (M)" : "Mute (M)"} onClick={toggleMute} dark={!audio}>
            <VolumeIcon />
          </Btn>
          <VolumeSlider
            value={volume}
            muted={muted}
            max={max}
            dark={!audio}
            onChange={change}
            onWheel={nudge}
          />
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

/**
 * A rising wedge that fills as it gets louder, full at 100%, with any boost past that shown in the
 * warning color. The real control is a range input laid over the drawing.
 */
function VolumeSlider({ value, muted, max, dark, onChange, onWheel }: { value: number; muted: boolean; max: number; dark: boolean; onChange: (v: number) => void; onWheel: (by: number) => void }) {
  const W = 96;
  const H = 18;
  // 100% fills the wedge; a boost turns its loud end to the warning color, further the more it is.
  const level = muted ? 0 : value;
  const boost = Math.max(0, level - 1) * W;
  const id = useId();
  // The pointer sets the level under it, and dragging on past the right end boosts. The range input's own mapping leaves out its hidden
  // thumb's width, so the fill would land beside the cursor.
  const fromPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(Math.min(max, Math.max(0, (e.clientX - r.left) / r.width)));
  };
  return (
    <div className="flex items-center gap-2" onWheel={(e) => e.deltaY && onWheel(e.deltaY < 0 ? 0.05 : -0.05)} title={max > 1 ? `Volume (↑ ↓, or scroll). Past the end boosts to ${Math.round(max * 100)}%` : "Volume (↑ ↓, or scroll)"}>
      <div
        className="relative cursor-pointer touch-none rounded-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
        style={{ width: W, height: H }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          e.currentTarget.querySelector("input")?.focus({ preventScroll: true });
          fromPointer(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
      >
        <svg width={W} height={H} aria-hidden>
          <clipPath id={id}>
            <path d={`M0 ${H} L${W} 0 V${H} Z`} />
          </clipPath>
          <g clipPath={`url(#${id})`}>
            <rect width={W} height={H} className={dark ? "fill-white/25" : "fill-line-strong"} />
            <rect width={Math.min(1, level) * W} height={H} className="fill-accent" />
            {boost > 0 && <rect x={W - boost} width={boost} height={H} className="fill-warn" />}
          </g>
        </svg>
        <input
          type="range"
          min={0}
          max={max}
          step={0.01}
          value={muted ? 0 : value}
          aria-label="Volume"
          aria-valuetext={muted ? "Muted" : `${Math.round(value * 100)}%`}
          onChange={(e) => onChange(Number(e.target.value))}
          className="pointer-events-none absolute inset-0 m-0 size-full opacity-0"
        />
      </div>
      <span className={cx("num w-9 font-mono text-meta", !muted && value > 1 ? "text-warn" : dark ? "text-white/85" : "text-fg-2")}>{Math.round((muted ? 0 : value) * 100)}%</span>
    </div>
  );
}

/** A circular arrow with the number of seconds inside it. */
function SkipIcon({ dir }: { dir: 1 | -1 }) {
  const Arrow = dir < 0 ? RotateCcw : RotateCw;
  return (
    <span className="relative grid place-items-center" aria-hidden>
      <Arrow className="size-6" strokeWidth={1.5} />
      <span className="num absolute text-[8px] leading-none font-bold">{SKIP}</span>
    </span>
  );
}

function Btn({ label, onClick, children, dark, active, disabled }: { label: string; onClick: () => void; children: React.ReactNode; dark?: boolean; active?: boolean; disabled?: boolean }) {
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onClick={onClick} className={cx("grid size-8 place-items-center rounded-md disabled:opacity-30 [&>svg]:size-4", dark ? "hover:bg-white/15" : "text-fg-2 hover:bg-hover hover:text-fg", active && "text-accent")}>
      {children}
    </button>
  );
}
