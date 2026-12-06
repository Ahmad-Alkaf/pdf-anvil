// The only file that knows where pdf.js runtime assets live.
// scripts/copy-pdf-assets.mjs writes them to public/pdfjs/<version>/: the
// prebuilt module (pdf.min.mjs), its worker, and the files the worker loads.
// The module is not bundled: it is a static file at a known URL, so
// preloadPdfjs() can put it in the browser cache without running it.
// Client-only: pdf.js touches DOM globals at module scope, so it is loaded
// with a dynamic import and never during SSR.

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { PdfError } from "./errors";

type Pdfjs = typeof import("pdfjs-dist");

/** Version of the `pdfjs-dist` package in package.json. __tests__/preload.test.ts checks that they match. */
export const PDFJS_VERSION = "6.3.289";
const BASE = `/pdfjs/${PDFJS_VERSION}/`;

/** The module and its worker: needed for each file. */
const CORE_FILES = ["pdf.min.mjs", "pdf.worker.min.mjs"];

/**
 * Files that the worker loads by name only when a page needs them:
 * - jbig2.wasm: JBIG2 and CCITT fax images (black-and-white scans);
 * - openjpeg.wasm: JPEG 2000 images;
 * - qcms and its CMYK profile: ICC color;
 * - the Symbol and ZapfDingbats fonts, which the worker loads also when it
 *   uses system fonts (for example the check marks of a form).
 * Without them (offline), such images are not drawn, also in the thumbnails,
 * colors use a simpler conversion, and those glyphs are missing.
 * __tests__/preload.test.ts checks each name against pdfjs-dist.
 */
export const PAGE_FILES = [
  "wasm/jbig2.wasm",
  "wasm/openjpeg.wasm",
  "wasm/qcms_bg.wasm",
  "iccs/CGATS001Compat-v2-micro.icc",
  "standard_fonts/FoxitSymbol.pfb",
  "standard_fonts/FoxitDingbats.pfb",
];

let pdfjsPromise: Promise<Pdfjs> | null = null;
const tasks = new WeakMap<PDFDocumentProxy, PDFDocumentLoadingTask>();

/**
 * Load the pdf.js module. It runs only after the module and the worker are
 * in the browser cache: a failed fetch is not kept, but a failed import()
 * stays in the module map of the page (Chromium), and a worker that does not
 * start makes pdf.js use a fake worker for the rest of the page life. So a
 * load without a connection fails cleanly, and the next call tries again.
 */
export function loadPdfjs(): Promise<Pdfjs> {
  pdfjsPromise ??= Promise.all(CORE_FILES.map((file) => preloadFile(BASE + file)))
    .then(() => {
      const url = new URL(`${BASE}pdf.min.mjs`, window.location.href).href;
      return import(/* webpackIgnore: true */ /* @vite-ignore */ url) as Promise<Pdfjs>;
    })
    .then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.mjs`;
      return pdfjs;
    })
    .catch((err: unknown) => {
      pdfjsPromise = null;
      throw err;
    });
  return pdfjsPromise;
}

const preloaded = new Map<string, Promise<void>>();

/** Put one file in the browser cache. A failure is not kept: the next call fetches again. */
function preloadFile(url: string): Promise<void> {
  let promise = preloaded.get(url);
  if (!promise) {
    promise = (async () => {
      let response = await fetch(url);
      // public/_headers gives the one-year header to a 404 under /pdfjs/ too:
      // replace a stored error response one time.
      if (!response.ok) response = await fetch(url, { cache: "reload" });
      if (!response.ok) throw new PdfError("network"); // no detail: the URL is not for the user
      // Read the whole body: the browser keeps only a complete response.
      await response.arrayBuffer();
    })().catch((err: unknown) => {
      preloaded.delete(url);
      throw err;
    });
    preloaded.set(url, promise);
  }
  return promise;
}

/**
 * Put pdf.js in the browser cache before the first file, so that the tool
 * works without a connection later. Nothing runs now, so the page stays
 * responsive; loadPdfjs() and the worker read the files from the cache when a
 * file is added. This needs a long Cache-Control on /pdfjs/<version>/
 * (public/_headers: one year, immutable; docker/nginx.conf: one year).
 */
export async function preloadPdfjs(): Promise<void> {
  await Promise.all([...CORE_FILES, ...PAGE_FILES].map((file) => preloadFile(BASE + file)));
}

/**
 * Open a PDF with pdf.js. The `data` buffer is transferred to the worker and
 * becomes detached; pass a copy if the caller still needs the bytes.
 */
export async function openPdf(data: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data,
    password,
    cMapUrl: BASE + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: BASE + "standard_fonts/",
    wasmUrl: BASE + "wasm/",
    iccUrl: BASE + "iccs/",
  });
  const doc = await task.promise;
  tasks.set(doc, task);
  return doc;
}

/** Release the document and its worker-side resources. */
export async function closePdf(doc: PDFDocumentProxy): Promise<void> {
  const task = tasks.get(doc);
  tasks.delete(doc);
  try {
    if (task) await task.destroy();
    else await doc.cleanup();
  } catch {
    // already destroyed
  }
}

export type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
