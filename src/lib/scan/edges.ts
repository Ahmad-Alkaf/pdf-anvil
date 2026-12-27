// Straight edges in a small copy of a photo: where the color changes, and the lines on which
// most of these places lie (a Hough transform).
import type { Point } from "./geometry";
import { boxBlur, extreme, type Plane } from "./pixels";

const ANGLES = 120;
const ANGLE_STEP = Math.PI / ANGLES;

export interface Line {
  /** Direction of the normal, 0 to pi. */
  angle: number;
  /** x cos(angle) + y sin(angle). */
  offset: number;
}

export interface Edges {
  gx: Float32Array;
  gy: Float32Array;
  size: Float32Array;
  width: number;
  height: number;
  /** From this value, a change of color counts as an edge. */
  limit: number;
}

/** The channels without the dark parts that are small in one direction, such as text and thin lines. */
export function withoutText(channels: Plane[], radius: number): Plane[] {
  return channels.map((c) => boxBlur(boxBlur(extreme(extreme(c, radius, 1), radius, -1), 1), 1));
}

/** The change of color at each pixel, from the channel that changes most. */
export function findEdges(channels: Plane[]): Edges {
  const { width, height } = channels[0];
  const gx = new Float32Array(width * height);
  const gy = new Float32Array(width * height);
  const size = new Float32Array(width * height);
  for (const { data } of channels) {
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const dx = data[i + 1] - data[i - 1];
        const dy = data[i + width] - data[i - width];
        const s = dx * dx + dy * dy;
        if (s > size[i]) {
          size[i] = s;
          gx[i] = dx;
          gy[i] = dy;
        }
      }
    }
  }
  // The limit is the value that 88 % of the pixels do not reach, in steps of 1/4.
  const counts = new Uint32Array(1500);
  for (let i = 0; i < size.length; i++) {
    size[i] = Math.sqrt(size[i]);
    counts[Math.floor(size[i] * 4)]++;
  }
  let limit = 0;
  for (let sum = counts[0]; sum < size.length * 0.88; sum += counts[limit]) limit++;
  return { gx, gy, size, width, height, limit: Math.max(4, limit / 4) };
}

/**
 * The strongest straight lines. An edge pixel votes only for lines in its own direction, and when
 * a line is found, its pixels take their votes back: so one strong edge gives one line, and a weak
 * edge beside it is still found.
 */
export function findLines({ gx, gy, size, width, height, limit }: Edges, count: number): Line[] {
  const reach = Math.ceil(Math.hypot(width, height));
  const columns = reach + 2; // offsets from -reach to reach, 2 pixels wide
  const votes = new Float32Array(ANGLES * columns);
  const cos = Float32Array.from({ length: ANGLES }, (_, a) => Math.cos(a * ANGLE_STEP));
  const sin = Float32Array.from({ length: ANGLES }, (_, a) => Math.sin(a * ANGLE_STEP));
  let pixels: { x: number; y: number; angle: number; weight: number }[] = [];
  const vote = ({ x, y, angle, weight }: (typeof pixels)[number], sign: 1 | -1) => {
    for (let d = -5; d <= 5; d++) {
      const a = (angle + d + ANGLES) % ANGLES;
      votes[a * columns + Math.floor((x * cos[a] + y * sin[a] + reach) / 2)] += weight * sign;
    }
  };
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (size[i] < limit) continue;
      const angle = (Math.round(Math.atan2(gy[i], gx[i]) / ANGLE_STEP) + ANGLES) % ANGLES;
      const pixel = { x, y, angle, weight: Math.sqrt(Math.min(size[i], limit * 6)) };
      pixels.push(pixel);
      vote(pixel, 1);
    }
  }
  const lines: Line[] = [];
  while (lines.length < count) {
    let best = 0;
    for (let i = 1; i < votes.length; i++) if (votes[i] > votes[best]) best = i;
    if (votes[best] < limit * 8) break;
    const a = Math.floor(best / columns);
    const offset = (best % columns) * 2 + 1 - reach;
    lines.push({ angle: a * ANGLE_STEP, offset });
    pixels = pixels.filter((pixel) => {
      const turn = Math.abs(pixel.angle - a);
      if (Math.min(turn, ANGLES - turn) > 7 || Math.abs(pixel.x * cos[a] + pixel.y * sin[a] - offset) > 3) return true;
      vote(pixel, -1);
      return false;
    });
  }
  return lines;
}

/**
 * The edge that starts near a and ends near b, or null. A line of `findLines` has the direction of the edge
 * with a small error, so far away from the pixels that it was made of, the edge is some pixels beside it.
 */
export function edgeNear({ gx, gy, width, height, limit }: Edges, a: Point, b: Point, part: number): [Point, Point] | null {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const [nx, ny] = [(a.y - b.y) / length, (b.x - a.x) / length];
  let best: [Point, Point] | null = null;
  let most = part;
  for (let from = -5; from <= 5; from++) {
    for (let to = -6; to <= 6; to++) {
      let sum = 0;
      for (let i = 1; i < length; i++) {
        const beside = from + ((to - from) * i) / length;
        const x = Math.round(a.x + ((b.x - a.x) * i) / length + nx * beside);
        const y = Math.round(a.y + ((b.y - a.y) * i) / length + ny * beside);
        if (x >= 0 && y >= 0 && x < width && y < height) sum += Math.min(1, Math.abs(gx[y * width + x] * nx + gy[y * width + x] * ny) / limit);
      }
      if (sum / length > most) {
        most = sum / length;
        best = [{ x: a.x + nx * from, y: a.y + ny * from }, { x: b.x + nx * to, y: b.y + ny * to }];
      }
    }
  }
  return best;
}

export function crossing(a: Line, b: Line): Point | null {
  const det = Math.sin(b.angle - a.angle);
  if (Math.abs(det) < 0.3) return null;
  return {
    x: (a.offset * Math.sin(b.angle) - b.offset * Math.sin(a.angle)) / det,
    y: (b.offset * Math.cos(a.angle) - a.offset * Math.cos(b.angle)) / det,
  };
}

/** Which way the color changes on an edge: the inside is lighter, the inside is darker, or no matter which. */
export type Change = "lighter" | "darker" | "any";

/** Tells which part of a line between two points lies on an edge with the same direction: 0 to 1. */
export type Support = (a: Point, b: Point, change: Change) => number;

/** Reads the edges along the line one time, so that each question after it is only a subtraction. */
export function lineSupport(edges: Edges, { angle, offset }: Line): Support {
  const { gx, gy, width, height, limit } = edges;
  const nx = Math.cos(angle);
  const ny = Math.sin(angle);
  const reach = Math.ceil(Math.hypot(width, height));
  const length = 2 * reach + 2;
  // Sums from the start of the line to each place: edges that get lighter along the normal, darker, both, and places in the photo.
  const [up, down, any, seen] = [0, 1, 2, 3].map(() => new Float32Array(length));
  for (let i = 0; i < length - 1; i++) {
    const x = nx * offset - ny * (i - reach);
    const y = ny * offset + nx * (i - reach);
    let most = 0;
    let least = 0;
    const inside = x >= 2 && y >= 2 && x <= width - 3 && y <= height - 3;
    if (inside) {
      for (let d = -1.5; d <= 1.5; d++) {
        const at = Math.round(y + ny * d) * width + Math.round(x + nx * d);
        const change = gx[at] * nx + gy[at] * ny;
        most = Math.max(most, change);
        least = Math.min(least, change);
      }
    }
    up[i + 1] = up[i] + Math.min(1, most / limit);
    down[i + 1] = down[i] + Math.min(1, -least / limit);
    any[i + 1] = any[i] + Math.min(1, Math.max(most, -least) / limit);
    seen[i + 1] = seen[i] + (inside ? 1 : 0);
  }
  return (a, b, change) => {
    const from = b.y * nx - b.x * ny;
    const to = a.y * nx - a.x * ny;
    const size = Math.abs(to - from);
    const clamp = (v: number) => Math.max(0, Math.min(length - 1, Math.round(v + reach)));
    const start = clamp(Math.min(from, to) + size * 0.03);
    const end = clamp(Math.max(from, to) - size * 0.03);
    const n = seen[end] - seen[start];
    if (n < 4 || n < size / 4) return 0;
    // Corners go clockwise, so the inside is on the side of the normal when b is behind a on the line.
    const along = to > from;
    const sums = change === "any" ? any : (change === "lighter") === along ? up : down;
    return (sums[end] - sums[start]) / n;
  };
}
