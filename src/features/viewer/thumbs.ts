// Thumbnails Deck draws itself for files the backend has none for: a frame from a video, the
// first page of a PDF. They are saved to Deck's cache so each file is drawn once.
import { api } from "../../services/api";
import { openPdf } from "./pdf";

const WIDTH = 384;
let running = 0;
const queue: (() => void)[] = [];

/** At most two at a time, so opening a folder of videos doesn't stall the app. */
function slot<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      job()
        .then(resolve, reject)
        .finally(() => {
          running--;
          queue.shift()?.();
        });
    };
    if (running < 2) start();
    else queue.push(start);
  });
}

function jpeg(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/jpeg", 0.82);
}

async function videoFrame(path: string): Promise<string> {
  const url = await api.mediaUrl(path);
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.crossOrigin = "anonymous";
    const done = (fn: () => void) => {
      clearTimeout(timer);
      fn();
      v.removeAttribute("src");
      v.load();
    };
    const timer = setTimeout(() => done(() => reject(new Error("timed out"))), 15000);
    v.onloadedmetadata = () => {
      // A moment in rather than the first frame, which is often black.
      v.currentTime = Number.isFinite(v.duration) ? Math.min(v.duration * 0.1, 3) : 0;
    };
    v.onseeked = () =>
      done(() => {
        try {
          const c = document.createElement("canvas");
          c.width = WIDTH;
          c.height = Math.max(1, Math.round((WIDTH * v.videoHeight) / (v.videoWidth || 1)));
          c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
          resolve(jpeg(c));
        } catch (e) {
          reject(e);
        }
      });
    v.onerror = () => done(() => reject(new Error("can’t decode")));
    v.src = url;
  });
}

async function pdfPage(path: string): Promise<string> {
  const doc = await openPdf(path);
  try {
    const page = await doc.getPage(1);
    const vp = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
    const c = document.createElement("canvas");
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvas: c, viewport: vp }).promise;
    return jpeg(c);
  } finally {
    doc.loadingTask.destroy();
  }
}

/** Path of a cached thumbnail for a video or PDF, drawing one if needed; null if it can't be drawn. */
export function drawThumbnail(path: string, kind: "video" | "pdf"): Promise<string | null> {
  return slot(async () => {
    try {
      const data = kind === "video" ? await videoFrame(path) : await pdfPage(path);
      return await api.saveThumbnail(path, data);
    } catch {
      return null;
    }
  });
}
