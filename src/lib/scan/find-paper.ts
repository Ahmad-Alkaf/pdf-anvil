// Finds the paper in a photo: the straight lines of a small copy without the text, then the four
// lines that make the best page, then the exact place of each edge in the larger photo.
import { crossing, findEdges, findLines, type Line, lineSupport, type Support, withoutText } from "./edges";
import { exactSide, lineThrough } from "./exact-side";
import { distance, inReadingOrder, isConvex, isInside, mapQuad, type Point, type Quad, quadArea } from "./geometry";
import { outerEdge } from "./outer-edge";
import { type Pixels, type Plane, shrink } from "./pixels";

export interface FoundPaper {
  /** Corners as a part of the photo: 0 to 1, or a little outside when the photo cuts the paper. */
  corners: Quad;
  /** False: this is a guess, and the user must look at it. */
  sure: boolean;
}

/** Long side of the small copy. Text is gone at this size, and a paper edge is still there. */
const SMALL = 384;
const LINES = 20;
/** A corner can be outside of the photo by this part of its long side. */
const OUTSIDE = 0.1;
const SMALLEST_AREA = 0.06;
/** A side is good when this part of it lies on an edge. A finger or a dark stripe can hide the rest. */
const GOOD_SIDE = 0.75;
/** For a paper that goes on outside of the photo, the border of the photo is a side. An edge that is visible counts more. */
const BORDER_SIDE = 0.3;
/** At least this part of the border of a paper has one color. The rest can be a stripe, a picture, or a finger. */
const SAME_PAPER = 0.8;
/** To see if a side goes on, this part of its length is examined after each corner. */
const AFTER = 0.3;
/** Two corners in the small copy that are nearer than this are the same corner. */
const SAME_CORNER = 7;

interface Side {
  line: Line;
  /** Null for the border of the photo. */
  support: Support | null;
}

interface Outline {
  quad: Quad;
  sides: Side[];
}

type Change = Parameters<Support>[2];

/** How much of each side lies on an edge. */
const supports = ({ quad, sides }: Outline, change: Change) =>
  sides.map(({ support }, i) => support?.(quad[i], quad[(i + 1) % 4], change) ?? BORDER_SIDE);

/** The change of color from the outside to the inside of the line from a to b: a mean value for each channel. */
function stepAlong(channels: Plane[], a: Point, b: Point): number[] {
  const { width, height } = channels[0];
  const length = distance(a, b);
  const step = channels.map(() => 0);
  for (let i = 0; i < 12; i++) {
    const t = (i + 0.5) / 12;
    const at = (d: number) => {
      const x = Math.round(a.x + (b.x - a.x) * t - ((b.y - a.y) / length) * d);
      const y = Math.round(a.y + (b.y - a.y) * t + ((b.x - a.x) / length) * d);
      return x < 0 || y < 0 || x >= width || y >= height ? -1 : y * width + x;
    };
    const [inside, outside] = [at(3), at(-3)];
    if (inside < 0 || outside < 0) continue;
    channels.forEach(({ data }, c) => (step[c] += (data[inside] - data[outside]) / 12));
  }
  return step;
}

/**
 * True when a side goes on as the same edge after its corner. The edge of a paper ends there, so this is a
 * part of a larger paper: for example the portrait on a card, with the edge of the card as one side.
 */
const goesOn = ({ quad, sides }: Outline, change: Change, channels: Plane[]) =>
  sides.some(({ support }, i) => {
    const [a, b] = [quad[i], quad[(i + 1) % 4]];
    const along = (t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    const step = stepAlong(channels, a, b);
    const same = (from: Point, to: Point) =>
      support !== null &&
      support(from, to, change) > GOOD_SIDE &&
      // The grain of a wooden table can lie on the line, but its change of color is much smaller.
      stepAlong(channels, from, to).reduce((sum, v, c) => sum + v * step[c], 0) > 0.4 * step.reduce((sum, v) => sum + v * v, 0);
    return same(along(-AFTER), a) || same(b, along(1 + AFTER));
  });

/**
 * Part of the border, a little inside the four sides, that has the color of one paper: 0 to 1.
 * Light changes the brightness of a paper much and its color little, so the brightness can differ.
 */
function sameColorInside(channels: Plane[], quad: Quad): number {
  const { width, height } = channels[0];
  const samples: { light: number; red: number; blue: number }[] = [];
  quad.forEach((a, side) => {
    const b = quad[(side + 1) % 4];
    const length = distance(a, b);
    for (let i = 0; i < 24; i++) {
      const t = 0.06 + (0.88 * i) / 23;
      const x = Math.round(a.x + (b.x - a.x) * t - ((b.y - a.y) / length) * 5);
      const y = Math.round(a.y + (b.y - a.y) * t + ((b.x - a.x) / length) * 5);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const [r, g, bl] = channels.map((c) => c.data[y * width + x] + 4);
      samples.push({ light: r + g + bl, red: r / (r + g + bl), blue: bl / (r + g + bl) });
    }
  });
  if (samples.length === 0) return 0;
  const middle = (values: number[], part = 0.5) => values.sort((a, b) => a - b)[Math.floor(values.length * part)];
  const light = middle(samples.map((s) => s.light), 0.75);
  const red = middle(samples.map((s) => s.red));
  const blue = middle(samples.map((s) => s.blue));
  const same = samples.filter((s) => s.light > light * 0.35 && Math.abs(s.red - red) < 0.035 && Math.abs(s.blue - blue) < 0.035);
  return same.length / samples.length;
}

/** Each shape that four of the lines make and that can be a paper. */
function* outlines(sides: Side[], width: number, height: number): Generator<Outline> {
  const out = OUTSIDE * Math.max(width, height);
  const possible = (p: Point | null): p is Point => p !== null && p.x >= -out && p.y >= -out && p.x <= width + out && p.y <= height + out;
  // Opposite sides of a paper have almost the same direction. Two divisions, so that a paper
  // that is turned by 45 degrees also gives two clear groups.
  for (const turn of [0, Math.PI / 4]) {
    const first = sides.filter(({ line }) => Math.abs(Math.sin(line.angle + turn)) > Math.SQRT1_2);
    const second = sides.filter((side) => !first.includes(side));
    const corners = first.map((a) => second.map((b) => crossing(a.line, b.line)));
    for (let i = 0; i < first.length; i++) {
      for (let j = i + 1; j < first.length; j++) {
        for (let k = 0; k < second.length; k++) {
          const p = corners[i][k];
          const q = corners[j][k];
          if (!possible(p) || !possible(q)) continue;
          for (let l = k + 1; l < second.length; l++) {
            const r = corners[j][l];
            const s = corners[i][l];
            if (!possible(r) || !possible(s)) continue;
            const points = [p, q, r, s];
            const quad = inReadingOrder(points);
            if (!isConvex(quad) || quadArea(quad) < SMALLEST_AREA * width * height) continue;
            // The side from points[n] to the next point lies on this line.
            const on = [second[k], first[j], second[l], first[i]];
            const start = points.indexOf(quad[0]);
            const clockwise = points[(start + 1) % 4] === quad[1];
            if (!clockwise && points[(start + 3) % 4] !== quad[1]) continue; // two opposite lines cross in the photo
            yield { quad, sides: quad.map((_, n) => on[clockwise ? (start + n) % 4 : (start + 3 - n) % 4]) };
          }
        }
      }
    }
  }
}

/**
 * A second good outline around the first one. Then the first one can be a printed block, or the
 * paper without its colored head. Its new corners must be real: the edge of the table behind a paper
 * makes a larger outline too, but there the sides stop at the corners of the paper.
 */
function isAround(outline: Outline, inner: Quad, channels: Plane[]): boolean {
  const { quad, sides } = outline;
  const moved = quad.map((p, i) => distance(p, inner[i]));
  if (Math.max(...moved) <= SAME_CORNER || !inner.every((p) => isInside(p, quad, 3))) return false;
  const near = (i: number, other: Point): Point => {
    const part = Math.min(1, moved[i] / 2 / distance(quad[i], other));
    return { x: quad[i].x + (other.x - quad[i].x) * part, y: quad[i].y + (other.y - quad[i].y) * part };
  };
  const real = quad.every((corner, i) => {
    if (moved[i] <= SAME_CORNER) return true;
    const after = sides[i].support?.(corner, near(i, quad[(i + 1) % 4]), "any") ?? 1;
    const before = sides[(i + 3) % 4].support?.(near(i, quad[(i + 3) % 4]), corner, "any") ?? 1;
    return Math.min(after, before) > 0.5;
  });
  if (!real) return false;
  if (sides.every(({ support }) => support)) return true;
  // With the border of the photo as a side: the same paper goes on to the border, between two sides of the first outline.
  const shared = sides.filter(
    ({ line, support }, i) =>
      support && [inner[i], inner[(i + 1) % 4]].every((p) => Math.abs(p.x * Math.cos(line.angle) + p.y * Math.sin(line.angle) - line.offset) <= SAME_CORNER),
  );
  return shared.length >= 2 && sameColorInside(channels, quad) >= SAME_PAPER;
}

export function findPaper(photo: Pixels): FoundPaper | null {
  const small = shrink(photo, SMALL);
  const { width, height } = small[0];
  const channels = withoutText(small, 5);
  const edges = findEdges(channels);
  const sides: Side[] = findLines(edges, LINES).map((line) => ({ line, support: lineSupport(edges, line) }));
  for (const [angle, size] of [[0, width], [Math.PI / 2, height]]) {
    for (const offset of [-0.5, size - 0.5]) sides.push({ line: { angle, offset }, support: null });
  }

  let best: { outline: Outline; score: number; sure: boolean; change: Change } | null = null;
  const good: Outline[] = [];
  for (const outline of outlines(sides, width, height)) {
    const visible = outline.sides.filter(({ support }) => support).length;
    if (visible < 2) continue;
    if (supports(outline, "any").every((s, i) => s > GOOD_SIDE || !outline.sides[i].support)) good.push(outline);
    const area = (quadArea(outline.quad) / (width * height)) ** 0.25;
    for (const change of ["lighter", "darker"] as const) {
      const each = supports(outline, change);
      const weakest = Math.min(...each);
      const score = (each.reduce((a, b) => a + b, 0) / 8 + weakest) * area;
      if (best && score <= best.score) continue;
      const color = Math.min(1, sameColorInside(channels, outline.quad) / SAME_PAPER);
      if (!best || score * color > best.score) best = { outline, score: score * color, sure: weakest > GOOD_SIDE && color === 1, change };
    }
  }
  if (!best) return null;

  // Take the largest one, so that nothing is cut, and let the user decide.
  const inner = best.outline.quad;
  const around = good.sort((a, b) => quadArea(b.quad) - quadArea(a.quad)).find((outline) => isAround(outline, inner, channels));
  const { quad } = around ?? best.outline;

  const first = mapQuad(quad, ({ x, y }) => ({ x: ((x + 0.5) * photo.width) / width, y: ((y + 0.5) * photo.height) / height }));
  const found = first.map((p, i) => exactSide(photo, p, first[(i + 1) % 4]));
  const exact = found.map((line, i) => line ?? lineThrough(first[i], first[(i + 1) % 4]));
  const corners = () => mapQuad(first, (p, i) => crossing(exact[(i + 3) % 4], exact[i]) ?? p);
  const edge = corners();
  const outer = edge.map((_, i) => outerEdge(photo, mapQuad(edge, (_, n) => edge[(i + n) % 4])));
  outer.forEach((points, i) => {
    if (points) exact[i] = lineThrough(...points);
  });
  return {
    corners: mapQuad(corners(), ({ x, y }) => ({ x: x / photo.width, y: y / photo.height })),
    sure: best.sure && !goesOn(best.outline, best.change, channels) && !around && !found.includes(null) && outer.every((points) => !points),
  };
}
