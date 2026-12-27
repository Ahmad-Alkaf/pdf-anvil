// Is it a plastic card? The proportions are no proof: a sheet of Legal paper has almost the same ones.
// But a card has round corners, and the table shows there.
import { type Quad, rectToQuad } from "./geometry";
import { hasCardShape } from "./page-layout";
import type { Pixels } from "./pixels";

/** Radius of the corners of a card, as a part of its long side (ID-1 of ISO 7810). */
export const CARD_CORNER = 3.18 / 85.6;

/** Places near a corner, from the two sides of the card, in radii. */
const TIP = [[0.12, 0.12], [0.1, 0.22], [0.22, 0.1]];
const CARD = [[0.5, 1.6], [1.6, 0.5], [1, 1]];
const TABLE = [[-0.5, 0.3], [0.3, -0.5], [-0.4, -0.4]];
/** A smaller difference of color (0 to 255) can be grain. */
const LEAST = 8;

/** `corners` in pixels of the photo, `ratio` of the paper inside them. */
export function isPlasticCard({ data, width, height }: Pixels, corners: Quad, ratio: number): boolean {
  if (!hasCardShape(ratio)) return false;
  const [a, b, c, d, e, f, g, h] = rectToQuad(1, 1, corners);
  const [across, down] = [CARD_CORNER / Math.min(1, ratio), CARD_CORNER * Math.max(1, ratio)];
  const round = corners.filter((_, i) => {
    const right = i === 1 || i === 2;
    const bottom = i > 1;
    const colorAt = (places: number[][]) => {
      const sum = [0, 0, 0];
      for (const [x, y] of places) {
        const u = right ? 1 - x * across : x * across;
        const v = bottom ? 1 - y * down : y * down;
        const w = g * u + h * v + 1;
        const px = Math.round((a * u + b * v + c) / w - 0.5);
        const py = Math.round((d * u + e * v + f) / w - 0.5);
        if (px < 0 || py < 0 || px >= width || py >= height) return null;
        for (let k = 0; k < 3; k++) sum[k] += data[(py * width + px) * 4 + k] / places.length;
      }
      return sum;
    };
    const [tip, card, table] = [TIP, CARD, TABLE].map(colorAt);
    if (!tip || !card || !table) return false;
    const away = (from: number[]) => Math.hypot(...tip.map((v, k) => v - from[k]));
    return away(card) > LEAST && away(table) < away(card) / 2;
  });
  return round.length > 2;
}
