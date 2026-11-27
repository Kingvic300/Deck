// pdf.js, loaded on first use. The legacy build supports the WebKitGTK versions on older LTS
// distributions; fonts, character maps and image decoders come from Deck's own files.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { api, assetUrl } from "../../services/api";

type PdfJs = typeof import("pdfjs-dist");
let lib: Promise<PdfJs> | null = null;

export function pdfjs(): Promise<PdfJs> {
  lib ??= Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]).then(([m, worker]) => {
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m as unknown as PdfJs;
  });
  return lib;
}

/** The file's bytes: straight from disk through the asset protocol, or through Deck when the
 *  file is outside the folders that protocol may read. */
async function bytes(path: string): Promise<Uint8Array> {
  try {
    const r = await fetch(assetUrl(path));
    if (r.ok) return new Uint8Array(await r.arrayBuffer());
  } catch {
    // fall through
  }
  const url = await api.dataUrl(path);
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function openPdf(path: string): Promise<PDFDocumentProxy> {
  const [m, data] = await Promise.all([pdfjs(), bytes(path)]);
  return m.getDocument({
    data,
    enableXfa: false,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    wasmUrl: "/pdfjs/wasm/",
  }).promise;
}
