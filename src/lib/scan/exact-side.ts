// The exact place of one edge of the paper. The first line comes from a small copy of the photo
// and can be some pixels wrong; here the color across the edge is read in the larger photo.
import type { Line } from "./edges";
import { distance, type Point } from "./geometry";
import type { Pixels } from "./pixels";

/** How far from the first line the edge can be, as a part of the long side of the photo. */
const REACH = 0.013;
/** The edge is read at so many places. */
const PLACES = 90;

export const lineThrough = (a: Point, b: Point): Line => {
  const angle = Math.atan2(b.x - a.x, a.y - b.y);
  return { angle, offset: a.x * Math.cos(angle) + a.y * Math.sin(angle) };
};

/**
 * The line of the side a-b, or null when no straight edge is visible there. The corners go
 * clockwise, so the paper is on the right of the way from a to b.
 */
export function exactSide({ data, width, height }: Pixels, a: Point, b: Point): Line | null {
  const length = distance(a, b);
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  const reach = Math.max(6, Math.round(REACH * Math.max(width, height)));
  const window = Math.max(2, Math.round(reach / 4));
  const span = 2 * (reach + window) + 1;

  // The color across the edge at each place, from the outside to the inside: the mean of 5 pixels along the edge.
  const places: { t: number; rgb: Float32Array }[] = [];
  for (let i = 0; i < PLACES; i++) {
    const t = (0.03 + (0.94 * i) / (PLACES - 1)) * length;
    const rgb = new Float32Array(span * 3);
    let inPhoto = true;
    for (let k = 0; k < span && inPhoto; k++) {
      const d = k - reach - window;
      for (let along = -2; along <= 2; along++) {
        const x = Math.round(a.x + ux * (t + along) - uy * d);
        const y = Math.round(a.y + uy * (t + along) + ux * d);
        inPhoto &&= x >= 0 && y >= 0 && x < width && y < height;
        if (!inPhoto) break;
        for (let c = 0; c < 3; c++) rgb[k * 3 + c] += data[(y * width + x) * 4 + c] / 5;
      }
    }
    if (inPhoto) places.push({ t, rgb });
  }
  // At the border of the photo there is nothing to read.
  if (places.length < PLACES / 4) return null;

  const mean = (rgb: Float32Array, from: number, to: number, c: number) => {
    let sum = 0;
    for (let k = from; k < to; k++) sum += rgb[k * 3 + c];
    return sum / (to - from);
  };
  // The usual change of color from the outside to the inside.
  const usual = [0, 1, 2].map((c) => {
    const changes = places.map(({ rgb }) => mean(rgb, span - 2 * window, span, c) - mean(rgb, 0, 2 * window, c)).sort((x, y) => x - y);
    return changes[changes.length >> 1];
  });
  const enough = 0.35 * usual.reduce((sum, v) => sum + v * v, 0);
  // At each place, the point where the color changes most in this way.
  const points = places.flatMap(({ t, rgb }) => {
    let most = 0;
    let at = 0;
    for (let k = window; k < span - window; k++) {
      let change = 0;
      for (let c = 0; c < 3; c++) change += (mean(rgb, k + 1, k + 1 + window, c) - mean(rgb, k - window, k, c)) * usual[c];
      if (change > most) {
        most = change;
        at = k;
      }
    }
    return most > enough ? [{ t, d: at - reach - window }] : [];
  });

  // The line that most of the points are on: a letter near the edge or a finger gives points beside it.
  const near = Math.max(1.2, reach / 12);
  let on: typeof points = [];
  for (let i = 0; i < points.length; i += 2) {
    for (let j = i + 1; j < points.length; j += 2) {
      const [p, q] = [points[i], points[j]];
      if (q.t - p.t < length / 4) continue;
      const slope = (q.d - p.d) / (q.t - p.t);
      const hits = points.filter(({ t, d }) => Math.abs(d - p.d - slope * (t - p.t)) <= near);
      if (hits.length > on.length) on = hits;
    }
  }
  if (on.length < places.length / 2) return null;
  const t = on.reduce((sum, p) => sum + p.t, 0) / on.length;
  const d = on.reduce((sum, p) => sum + p.d, 0) / on.length;
  const slope = on.reduce((sum, p) => sum + (p.t - t) * (p.d - d), 0) / on.reduce((sum, p) => sum + (p.t - t) ** 2, 0);
  const move = (p: Point, along: number) => {
    const by = d + slope * (along - t);
    return { x: p.x - uy * by, y: p.y + ux * by };
  };
  return lineThrough(move(a, 0), move(b, length));
}
