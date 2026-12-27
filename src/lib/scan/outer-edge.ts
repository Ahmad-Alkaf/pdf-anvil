// A letterhead or a colored border can have almost the color of the table. Then the strongest edge is
// the inner side of it, and the page would lose its head. So this file looks a little outside of each side
// for one more sharp edge that ends where the paper ends. A plank of the table goes on beside the
// paper, and a shadow is soft: they do not count.
import { type Point, type Quad, rectToQuad } from "./geometry";
import type { Pixels } from "./pixels";

/** How far outside to look, as a part of the paper. */
const REACH = 0.12;
/** Distance between two rows, in pixels of the photo. The first rows are the blur of the edge itself. */
const ROW = 1.2;
const FIRST = 4;
/** A step compares the means of so many rows on each side. */
const ROWS = 4;
/** The two halves of an edge can be so many rows apart, because the perspective turns it a little. */
const TURN = 12;
/** A smaller change of a color (0 to 255) is not an edge. */
const LEAST = 6;

/** Parts of the side, where 0 and 1 are the corners, and the places beside the paper. */
const HALVES = [[0.04, 0.48], [0.52, 0.96]] as const;
const BESIDE = [[-0.07, -0.015], [1.015, 1.07]] as const;
const PLACES = 16;

/** Two points of the outer edge above the top side of `quad` (in pixels of the photo), or null. */
export function outerEdge({ data, width, height }: Pixels, quad: Quad): [Point, Point] | null {
  const [a, b, c, d, e, f, g, h] = rectToQuad(1, 1, quad);
  const at = (u: number, v: number): Point => {
    const w = g * u + h * v + 1;
    return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w };
  };
  const row = ROW / Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
  const count = Math.floor(REACH / row);

  /** For each row, how much the color changes there. Null: not in the photo. */
  const changes = ([from, to]: readonly [number, number]) => {
    const rows = Array.from({ length: count }, (_, n) => {
      const sum = [0, 0, 0];
      let seen = 0;
      for (let i = 0; i < PLACES; i++) {
        const p = at(from + ((to - from) * i) / (PLACES - 1), -(n + FIRST) * row);
        const [x, y] = [Math.round(p.x), Math.round(p.y)];
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        for (let k = 0; k < 3; k++) sum[k] += data[(y * width + x) * 4 + k];
        seen++;
      }
      return seen < PLACES / 2 ? null : sum.map((v) => v / seen);
    });
    return rows.map((_, n) => {
      const [near, far] = [rows.slice(Math.max(0, n - ROWS), n), rows.slice(n, n + ROWS)];
      if (near.length < ROWS || far.length < ROWS || near.includes(null) || far.includes(null)) return null;
      return Math.max(...[0, 1, 2].map((k) => Math.abs(near.reduce((s, r) => s + r![k], 0) - far.reduce((s, r) => s + r![k], 0)) / ROWS));
    });
  };

  const halves = HALVES.map(changes);
  const beside = BESIDE.map(changes);
  const sharp = halves.map((half) => {
    const known = half.filter((v) => v !== null).sort((x, y) => x - y);
    const limit = Math.max(LEAST, 4 * (known[known.length >> 1] ?? 0));
    // Sharp: no change some rows before and after it. The blur of the paper edge has no such row before it.
    return half.map((v, n) => v !== null && v > limit && (half[n - ROWS] ?? v) < v / 2 && (half[n + ROWS] ?? 0) < v / 2 && v >= Math.max(half[n - 1] ?? 0, half[n + 1] ?? 0));
  });
  // From the outside to the inside, so that nothing is cut.
  for (let n = count - 1; n >= 0; n--) {
    if (!sharp[0][n]) continue;
    for (let m = Math.min(count - 1, n + TURN); m >= Math.max(0, n - TURN); m--) {
      if (!sharp[1][m]) continue;
      const weakest = Math.min(halves[0][n]!, halves[1][m]!);
      const ends = beside.every((side) => {
        for (let i = Math.min(n, m) - TURN; i <= Math.max(n, m) + TURN; i++) if ((side[i] ?? 0) > weakest / 2) return false;
        return true;
      });
      if (ends) return [at(0.26, -(n + FIRST) * row), at(0.74, -(m + FIRST) * row)];
    }
  }
  return null;
}
