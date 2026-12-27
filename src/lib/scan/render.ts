// From the pixels of a photo to the pixels of a page. No browser API here, so the tests run it as it is.
import { CARD_CORNER, isPlasticCard } from "./card";
import { bestLook, brighten, cleanPage, inkOf, type Look, measure } from "./clean";
import { distance, mapQuad, paperRatio, type Quad, rectToQuad } from "./geometry";
import { extraLength } from "./page-layout";
import type { Pixels } from "./pixels";
import { straighten } from "./straighten";

/** Long side of the page that the screen shows. */
const PREVIEW = 1000;
/** Pixels for each inch of the PDF page. Black and white has no gray to smooth the letters, so it needs more. */
const DPI: Record<Look, number> = { color: 200, gray: 200, photo: 300, bw: 300 };

const pixelsPerMm = ({ look, width, height }: Pick<PageJob, "look" | "width" | "height">) => (DPI[look] / 25.4) * extraLength(width, height);

/**
 * The edge of a paper is not sharp in a photo. This part of each side goes away, on A4 less than 1 mm, and
 * the dark line with it. Only for a paper that the tool is sure of: the corners of the user stay as they are.
 */
const TRIM = 0.003;

function inside(corners: Quad): Quad {
  const [a, b, c, d, e, f, g, h] = rectToQuad(1, 1, corners);
  return mapQuad(corners, (_, i) => {
    const u = i === 1 || i === 2 ? 1 - TRIM : TRIM;
    const v = i > 1 ? 1 - TRIM : TRIM;
    const w = g * u + h * v + 1;
    return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w };
  });
}

/** The longest top or bottom edge, and the longest left or right edge, in pixels of the photo. */
const edges = (quad: Quad) => [
  Math.max(distance(quad[0], quad[1]), distance(quad[3], quad[2])),
  Math.max(distance(quad[0], quad[3]), distance(quad[1], quad[2])),
];

export interface PageJob {
  /** Corners in pixels of the photo, as the page is turned. */
  corners: Quad;
  look: Look;
  /** Size on the sheet in millimeters. */
  width: number;
  height: number;
  /** A plastic card with round corners. */
  round: boolean;
  /** The corners are the edge of a paper: the page is without the line at the edge. */
  trim: boolean;
}

/** `ink`: 1 for black, 0 for white. */
export type PageImage = { width: number; height: number } & ({ pixels: Pixels; ink?: undefined } | { ink: Uint8Array; pixels?: undefined });

function looked(page: Pixels, look: Look, measured = look === "photo" ? null : measure(page)): PageImage {
  const { width, height } = page;
  if (look === "photo" || !measured) return { width, height, pixels: brighten(page) };
  return look === "bw" ? { width, height, ink: inkOf(page, measured) } : { width, height, pixels: cleanPage(page, look, measured) };
}

/** What the tool knows about a page. */
export interface PageFacts {
  best: Look;
  /** A plastic card with round corners. */
  card: boolean;
}

/** The page for the screen. Without a look, it has the best one. */
export function previewPage(photo: Pixels, corners: Quad, look: Look | null, { full, trim }: { full: boolean; trim: boolean }): PageImage & PageFacts {
  const ratio = paperRatio(corners, photo.width, photo.height);
  const [across, down] = edges(corners);
  const long = Math.min(PREVIEW * extraLength(across, down), Math.max(across, down));
  const page = straighten(photo, trim ? inside(corners) : corners, Math.max(8, Math.round(ratio > 1 ? long : long * ratio)), Math.max(8, Math.round(ratio > 1 ? long / ratio : long)));
  const measured = measure(page);
  const card = !full && isPlasticCard(photo, corners, ratio);
  // The pattern and the portrait of a card are a part of it. A long picture is a screenshot, with no shadow to take away.
  const best = card || (full && extraLength(across, down) > 1) ? "photo" : bestLook(page, measured);
  return { ...looked(page, look ?? best, measured), best, card };
}

/**
 * How much smaller the photo can be before the PDF page loses something: the far edge of the paper, which
 * is the shortest one, still has a pixel for each pixel of the page. A larger photo only costs time and memory.
 */
export function usefulScale(corners: Quad, job: Pick<PageJob, "look" | "width" | "height">): number {
  const across = Math.min(distance(corners[0], corners[1]), distance(corners[3], corners[2]));
  const down = Math.min(distance(corners[0], corners[3]), distance(corners[1], corners[2]));
  return Math.min(1, pixelsPerMm(job) * Math.max(job.width / across, job.height / down));
}

/** The page for the PDF. */
export function renderPage(photo: Pixels, { corners, look, width, height, round, trim }: PageJob): PageImage {
  const [across, down] = edges(corners);
  // More pixels than the photo has only make the file larger. In black and white they make the letters smooth.
  const most = look === "bw" ? 2 : 1;
  const perMm = Math.min(pixelsPerMm({ look, width, height }), most * Math.max(across / width, down / height));
  const size = (mm: number) => Math.max(8, Math.round(mm * perMm));
  const page = straighten(photo, trim ? inside(corners) : corners, size(width), size(height));
  if (round) clearCorners(page);
  return looked(page, look);
}

/** Removes the table behind the round corners of a card: these places count as outside of the photo. */
function clearCorners({ data, width, height }: Pixels) {
  const r = Math.max(width, height) * CARD_CORNER;
  for (let y = 0; y < height; y++) {
    const dy = r - Math.min(y + 0.5, height - y - 0.5);
    if (dy <= 0) continue;
    for (let x = 0; x < width; x++) {
      const dx = r - Math.min(x + 0.5, width - x - 0.5);
      if (dx > 0 && Math.hypot(dx, dy) > r) data[(y * width + x) * 4 + 3] = 0;
    }
  }
}

/** One bit for each pixel, each row in full bytes, 0 for black: the format of a black and white image in a PDF. */
export function packInk(ink: Uint8Array, width: number, height: number): Uint8Array {
  const stride = Math.ceil(width / 8);
  const out = new Uint8Array(stride * height).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (ink[y * width + x]) out[y * stride + (x >> 3)] &= ~(128 >> (x & 7));
  }
  return out;
}
