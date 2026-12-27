// Draws a paper and takes a photo of it: with perspective, light, and grain. The same input always
// gives the same pixels.
import { type Point, type Quad, rectToQuad } from "@/lib/scan/geometry";
import type { Pixels } from "@/lib/scan/pixels";

export type Rgb = readonly [number, number, number];
type Paint = (x: number, y: number) => Rgb | null;

export const INK: Rgb = [35, 35, 40];
export const RED: Rgb = [200, 40, 45];
export const NAVY: Rgb = [25, 50, 95];
export const PENCIL: Rgb = [188, 188, 190];
const PAPER: Rgb = [246, 245, 242];

export function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function paint(width: number, height: number, color: Rgb, ...layers: Paint[]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = color;
      for (const layer of layers) c = layer(x, y) ?? c;
      data.set([...c, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

/** A box with this color. */
export const box = (x: number, y: number, w: number, h: number, color: Rgb): Paint => (px, py) => (px >= x && py >= y && px < x + w && py < y + h ? color : null);

/** Lines of text: short strokes with free space between the words. */
export const text = (x: number, y: number, w: number, h: number, color: Rgb = INK): Paint => (px, py) => {
  if (px < x || py < y || px >= x + w || py >= y + h) return null;
  const line = Math.floor((py - y) / 14);
  const word = (px - x + line * 23) % 57;
  return (py - y) % 14 < 7 && word < 45 && (px - x) % 5 < 2 ? color : null;
};

/** A letter: 420 x 594, the proportions of A4. */
export const letter = (...more: Paint[]) => paint(420, 594, PAPER, text(45, 60, 330, 400), ...more);

interface Shot {
  width?: number;
  height?: number;
  /** Corners of the paper in the photo. */
  at: Quad;
  table?: Rgb;
  /** Light at a place of the photo: 1 is full light. */
  light?: (x: number, y: number) => number;
}

export const quad = (...p: number[]): Quad => [
  { x: p[0], y: p[1] },
  { x: p[2], y: p[3] },
  { x: p[4], y: p[5] },
  { x: p[6], y: p[7] },
];

export function photograph(papers: { page: Pixels; at: Quad }[], { width = 900, height = 1200, table = [70, 52, 40], light = () => 0.85 }: Omit<Shot, "at">): Pixels {
  const next = random(7);
  const out = paint(width, height, table);
  for (const { page, at } of papers) {
    const [a, b, c, d, e, f, g, h] = rectToQuad(page.width, page.height, at);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // The inverse of the perspective, by Cramer's rule.
        const m = [a - g * x, b - h * x, x - c, d - g * y, e - h * y, y - f];
        const det = m[0] * m[4] - m[1] * m[3];
        const u = Math.floor((m[2] * m[4] - m[1] * m[5]) / det);
        const v = Math.floor((m[0] * m[5] - m[2] * m[3]) / det);
        if (u < 0 || v < 0 || u >= page.width || v >= page.height) continue;
        const from = (v * page.width + u) * 4;
        out.data.set(page.data.subarray(from, from + 3), (y * width + x) * 4);
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const l = light(x, y);
      const grain = (next() - 0.5) * 10;
      for (let i = 0; i < 3; i++) out.data[at + i] = out.data[at + i] * l + grain;
    }
  }
  return out;
}

/** The largest distance between two sets of corners, as a part of the long side of the photo. */
export function distanceOf(found: Quad, wanted: Quad, { width, height }: Pixels): number {
  const off = (p: Point, q: Point) => Math.hypot(p.x * width - q.x, p.y * height - q.y);
  return Math.max(...found.map((p, i) => off(p, wanted[i]))) / Math.max(width, height);
}

/** Mean of the red, green, and blue in a box. */
export function meanOf({ data, width }: Pixels, x: number, y: number, w: number, h: number): Rgb {
  const sum = [0, 0, 0];
  for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) for (let c = 0; c < 3; c++) sum[c] += data[(py * width + px) * 4 + c];
  return [sum[0] / (w * h), sum[1] / (w * h), sum[2] / (w * h)];
}

/** The sheets of a pile, the lowest one first, each a little darker at the edge of the sheet above it. `at`: corners of each sheet. */
export function pile(sheets: { page: Pixels; at: Quad }[], options: Omit<Shot, "at"> = {}): Pixels {
  const { light = () => 0.85 } = options;
  const inside = ({ at }: { at: Quad }, x: number, y: number, more: number) =>
    at.every((p, i) => {
      const q = at[(i + 1) % 4];
      return (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x) >= -more * Math.hypot(q.x - p.x, q.y - p.y);
    });
  // The shadow of a sheet is only outside of it: on the sheets below and on the table.
  const shade = (x: number, y: number) => {
    const top = sheets.findLastIndex((sheet) => inside(sheet, x, y, 0));
    return sheets.some((sheet, i) => i > top && inside(sheet, x, y, 3)) ? 0.75 : 1;
  };
  return photograph(sheets, { ...options, light: (x, y) => light(x, y) * shade(x, y) });
}
