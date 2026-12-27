// Web Worker of the scan tool: opens photos, finds the paper, and makes the pages, so that the page
// stays quick. Started by scanner.ts. A request without a job only loads the script (the preload).
import { zlibSync } from "fflate";
import { jpegOrientation, withoutOrientation } from "@/lib/pdf/exif";
import type { Look } from "./clean";
import { type FoundPaper, findPaper } from "./find-paper";
import { mapQuad, type Quad } from "./geometry";
import { isKnownImage } from "./known-image";
import { extraLength } from "./page-layout";
import type { Pixels } from "./pixels";
import { packInk, type PageFacts, type PageImage, type PageJob, previewPage, renderPage, usefulScale } from "./render";
import { UPRIGHT } from "./upright";

/** Corners are a part of the photo, 0 to 1, as the page is turned. `id`: of the page, the same in all its jobs. */
export type ScanJob =
  | { kind: "open"; id: string; file: Blob }
  | { kind: "preview"; id: string; photo: Blob; corners: Quad; look: Look | null; full: boolean; trim: boolean }
  | ({ kind: "page"; file: Blob } & PageJob);

export interface OpenedPhoto {
  /** An upright copy for the screen and for the preview. */
  photo: Blob;
  /** Size of the upright photo in the file. */
  width: number;
  height: number;
  paper: FoundPaper | null;
}

export interface PagePreview extends PageFacts {
  image: Blob;
}

/** `bits`: one bit for each pixel, compressed with zlib. */
export type RenderedPage = { width: number; height: number } & ({ jpeg: Uint8Array; bits?: undefined } | { bits: Uint8Array; jpeg?: undefined });

export interface ScanRequest {
  id: number;
  job?: ScanJob;
}

export type ScanResponse =
  | { id: number; ok: true; result: OpenedPhoto | PagePreview | RenderedPage | null }
  | { id: number; ok: false; reason: "image" | "damaged" | "memory" };

/** Long side of the copy for the screen. */
const SCREEN = 1400;
/** Pixels of the photo for the PDF: 12 megapixels. An iPhone canvas has at most 16.7. */
const LARGEST = 4096 * 3072;

class UnreadableImage extends Error {
  constructor(readonly reason: "image" | "damaged") {
    super(reason);
  }
}

const screenSide = (width: number, height: number) => SCREEN * extraLength(width, height);

/** The upright photo. `longSide` gets the size of the photo, and gives the longest side to draw. Browsers do not agree on the EXIF orientation here, so this file obeys it itself. */
async function draw(file: Blob, longSide: (width: number, height: number) => number) {
  let bytes: Uint8Array | null = new Uint8Array(await file.arrayBuffer());
  const orientation = jpegOrientation(bytes);
  const stored = orientation === 1 ? file : new Blob([withoutOrientation(bytes) as BlobPart], { type: file.type });
  const problem = isKnownImage(bytes) || bytes.length === 0 ? "damaged" : "image";
  bytes = null;
  const bitmap = await createImageBitmap(stored).catch(() => {
    throw new UnreadableImage(problem);
  });
  const { width: w, height: h } = bitmap;
  const [width, height] = orientation >= 5 ? [h, w] : [w, h];
  const scale = Math.min(1, longSide(width, height) / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = "#fff"; // behind a transparent PNG
  context.fillRect(0, 0, canvas.width, canvas.height);
  // First half the size, then the rest: as clear as the best quality of the browser in one step, in half the time.
  let source: ImageBitmap | OffscreenCanvas = bitmap;
  for (let part = 2; scale * part <= 1; part *= 2) {
    const half = new OffscreenCanvas(Math.ceil(w / part), Math.ceil(h / part));
    half.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0, half.width, half.height);
    source = half;
  }
  context.imageSmoothingQuality = source === bitmap ? "high" : "low";
  context.scale(canvas.width / width, canvas.height / height);
  context.transform(...UPRIGHT[orientation](w, h));
  context.drawImage(source, 0, 0, w, h);
  bitmap.close();
  return { canvas, context, width, height };
}

const jpeg = (canvas: OffscreenCanvas, quality: number) => canvas.convertToBlob({ type: "image/jpeg", quality });

async function toJpeg(image: PageImage, quality: number): Promise<Blob> {
  const { width, height, ink } = image;
  let data = image.pixels?.data;
  if (!data) {
    data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let i = 0; i < ink!.length; i++) if (ink![i]) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 0;
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return jpeg(canvas, quality);
}

/** The screen copy of the photo that was opened last. Its page comes next, so it is not read from the JPEG again. */
let opened: { id: string; pixels: Pixels } | null = null;

async function open({ id, file }: Extract<ScanJob, { kind: "open" }>): Promise<OpenedPhoto> {
  const { canvas, context, width, height } = await draw(file, screenSide);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  opened = { id, pixels };
  const paper = findPaper(pixels);
  return { photo: await jpeg(canvas, 0.85), width, height, paper };
}

async function readCopy(photo: Blob): Promise<Pixels> {
  const { canvas, context } = await draw(photo, screenSide);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

async function preview({ id, photo, corners, look, full, trim }: Extract<ScanJob, { kind: "preview" }>): Promise<PagePreview> {
  const pixels = opened?.id === id ? opened.pixels : await readCopy(photo);
  const page = previewPage(pixels, mapQuad(corners, ({ x, y }) => ({ x: x * pixels.width, y: y * pixels.height })), look, { full, trim });
  return { image: await toJpeg(page, 0.85), best: page.best, card: page.card };
}

async function page({ file, corners, ...job }: Extract<ScanJob, { kind: "page" }>): Promise<RenderedPage> {
  const useful = (width: number, height: number) =>
    Math.max(width, height) * usefulScale(mapQuad(corners, ({ x, y }) => ({ x: x * width, y: y * height })), job);
  const { canvas, context } = await draw(file, (width, height) => Math.min(useful(width, height), Math.sqrt(LARGEST * (Math.max(width, height) / Math.min(width, height)))));
  const points = mapQuad(corners, ({ x, y }) => ({ x: x * canvas.width, y: y * canvas.height }));
  // Only the part with the paper: the pixels of a 12 megapixel photo need 48 MB.
  const left = Math.max(0, Math.floor(Math.min(...points.map((p) => p.x))) - 2);
  const top = Math.max(0, Math.floor(Math.min(...points.map((p) => p.y))) - 2);
  const right = Math.min(canvas.width, Math.ceil(Math.max(...points.map((p) => p.x))) + 2);
  const bottom = Math.min(canvas.height, Math.ceil(Math.max(...points.map((p) => p.y))) + 2);
  const photo: Pixels = context.getImageData(left, top, right - left, bottom - top);
  canvas.width = canvas.height = 1; // frees the memory now
  const image = renderPage(photo, { ...job, corners: mapQuad(points, ({ x, y }) => ({ x: x - left, y: y - top })) });
  const { width, height } = image;
  if (image.ink) return { width, height, bits: zlibSync(packInk(image.ink, width, height), { level: 9 }) };
  return { width, height, jpeg: new Uint8Array(await (await toJpeg(image, 0.8)).arrayBuffer()) };
}

// The tsconfig lib is "dom"; this file runs in a worker scope.
const scope = self as unknown as {
  postMessage(message: ScanResponse, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<ScanRequest>) => void): void;
};

async function run(job: ScanJob) {
  if (job.kind === "open") return open(job);
  return job.kind === "preview" ? preview(job) : page(job);
}

// One job at a time: two large photos at the same time can need more memory than a phone gives.
let last: Promise<void> = Promise.resolve();
scope.addEventListener("message", ({ data: { id, job } }) => {
  last = last.then(async () => {
    try {
      const result = job ? await run(job) : null;
      const bytes = result && ("jpeg" in result ? result.jpeg : "bits" in result ? result.bits : undefined);
      scope.postMessage({ id, ok: true, result }, bytes ? [bytes.buffer as ArrayBuffer] : []);
    } catch (err) {
      scope.postMessage({ id, ok: false, reason: err instanceof UnreadableImage ? err.reason : "memory" });
    }
  });
});
