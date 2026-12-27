// Finds the paper in a photo: the straight lines of a small copy without the text, then the four
// lines that make the best page, then the exact place of each edge in the larger photo.
import { crossing, type Edges, edgeNear, findEdges, findLines, type Line, lineSupport, type Support, withoutText } from "./edges";
import { exactSide, lineThrough } from "./exact-side";
import { distance, inReadingOrder, isConvex, isInside, mapQuad, type Point, type Quad, quadArea } from "./geometry";
import { outerEdge } from "./outer-edge";
import { extraLength } from "./page-layout";
import { type Pixels, type Plane, shrink } from "./pixels";
import { topSheet } from "./top-sheet";
import { findWords } from "./words";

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
/** The same for the other parts of the paper: a colored head can be low. */
const SOON_AFTER = 0.2;
/** An edge after the corner is the paper when its change of color is at least this part of the change on the side. The grain of a table has less. */
const MORE = 0.15;
/** Two corners in the small copy that are nearer than this are the same corner. */
const SAME_CORNER = 7;
/** With so many words outside, a shape is a part of a page. On a table there are fewer: a box, another paper, the grain of the wood. */
const PAGE = 25;
/** The same for a shape that is darker than what is around it. That is seldom a paper, so a few words are enough for a question. */
const SOME = 3;
/** On a faint side, the change of color is less than this part of the change on the other sides. */
const FAINT = 0.12;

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

interface Guess {
  outline: Outline;
  /** The paper is lighter or darker than what is around it. */
  change: "lighter" | "darker";
  /** The smallest part of a side that lies on an edge. */
  weakest: number;
  score: number;
}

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

const pointOn = ([a, b]: Point[], t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/**
 * True when a side goes on as the same edge after its corner. The edge of a paper ends there, so this is a
 * part of a larger paper: for example the portrait on a card, with the edge of the card as one side.
 */
const goesOn = ({ quad, sides }: Outline, change: Change, channels: Plane[]) =>
  sides.some(({ support }, i) => {
    const side = [quad[i], quad[(i + 1) % 4]];
    const step = stepAlong(channels, side[0], side[1]);
    const same = (from: Point, to: Point) =>
      support !== null &&
      support(from, to, change) > GOOD_SIDE &&
      // The grain of a wooden table can lie on the line, but its change of color is much smaller.
      stepAlong(channels, from, to).reduce((sum, v, c) => sum + v * step[c], 0) > 0.4 * step.reduce((sum, v) => sum + v * v, 0);
    return same(pointOn(side, -AFTER), side[0]) || same(side[1], pointOn(side, 1 + AFTER));
  });

/**
 * True when the two sides beside one side both go on as an edge after it, with any change of color. Then the paper has
 * a part with another color there: a picture above the text. One such edge can be a joint of the table.
 */
const hasMorePaper = ({ quad, sides }: Outline, channels: Plane[], edges: Edges) =>
  quad.some((a, i) => {
    const [b, after, before] = [1, 2, 3].map((n) => quad[(i + n) % 4]);
    const beside = [
      { side: [before, a], support: sides[(i + 3) % 4].support },
      { side: [after, b], support: sides[(i + 1) % 4].support },
    ].map(({ side, support }) => {
      const { x, y } = pointOn(side, 1 + SOON_AFTER / 2);
      if (!support || x < 0 || y < 0 || x >= edges.width || y >= edges.height) return "outside";
      const edge = edgeNear(edges, side[1], pointOn(side, 1 + SOON_AFTER), GOOD_SIDE);
      const change = (from: Point, to: Point) => Math.hypot(...stepAlong(channels, from, to));
      return edge && change(...edge) > MORE * change(side[0], side[1]) ? "edge" : "end";
    });
    return beside.includes("edge") && !beside.includes("end");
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
  // A long screenshot: each line in it would only cut it.
  if (extraLength(photo.width, photo.height) > 1) return null;
  const small = shrink(photo, SMALL);
  const { width, height } = small[0];
  const channels = withoutText(small, 5);
  const edges = findEdges(channels);
  const sides: Side[] = findLines(edges, LINES).map((line) => ({ line, support: lineSupport(edges, line) }));
  for (const [angle, size] of [[0, width], [Math.PI / 2, height]]) {
    for (const offset of [-0.5, size - 0.5]) sides.push({ line: { angle, offset }, support: null });
  }

  const guesses: Guess[] = [];
  const good: Outline[] = [];
  for (const outline of outlines(sides, width, height)) {
    const visible = outline.sides.filter(({ support }) => support).length;
    if (visible < 2) continue;
    if (supports(outline, "any").every((s, i) => s > GOOD_SIDE || !outline.sides[i].support)) good.push(outline);
    const area = (quadArea(outline.quad) / (width * height)) ** 0.25;
    for (const change of ["lighter", "darker"] as const) {
      const each = supports(outline, change);
      const weakest = Math.min(...each);
      guesses.push({ outline, change, weakest, score: (each.reduce((a, b) => a + b, 0) / 8 + weakest) * area });
    }
  }
  guesses.sort((a, b) => b.score - a.score);
  /** The best shape: strong edges, large, and one color of paper inside its border. */
  const choose = (from: Guess[]) => {
    let best: (Guess & { sure: boolean }) | null = null;
    for (const guess of from) {
      if (best && guess.score <= best.score) break;
      const color = Math.min(1, sameColorInside(channels, guess.outline.quad) / SAME_PAPER);
      if (!best || guess.score * color > best.score) best = { ...guess, score: guess.score * color, sure: guess.weakest > GOOD_SIDE && color === 1 };
    }
    return best;
  };
  const words = findWords(small, channels);
  const wordsAround = ({ outline }: Guess) => words.filter((word) => !isInside(word, outline.quad, 4)).length;
  /** A block on a page: many words are outside, and the shape does not look like a paper on a table. */
  const isBlock = (guess: Guess & { sure: boolean }) => {
    const around = wordsAround(guess);
    const cut = guess.outline.sides.filter(({ support }) => !support).length;
    if (cut === 2 || around > 3 * (words.length - around)) return around >= SOME;
    return around >= PAGE && (guess.change === "darker" || !guess.sure || goesOn(guess.outline, guess.change, channels));
  };

  let best = choose(guesses);
  if (best && isBlock(best)) {
    // The page is around the block: lighter than the table, or it goes on to the border of the photo.
    const isEdge = ({ outline, change }: Guess) => supports(outline, change).every((s, i) => s > GOOD_SIDE || !outline.sides[i].support);
    best = choose(guesses.filter((guess) => guess.change === "lighter" && isEdge(guess) && wordsAround(guess) < PAGE));
  }
  // Without such a page, the photo is only paper.
  if (!best || best.weakest < BORDER_SIDE || isBlock(best)) return null;
  // Another paper beside a white one, or a dark block on a page with few words.
  if (wordsAround(best) >= (best.change === "darker" ? SOME : PAGE)) best.sure = false;
  // A side with almost no change of color: the table has the color of the paper there, or this is a line in the page.
  const changes = best.outline.quad.map((p, i, quad) => Math.hypot(...stepAlong(channels, p, quad[(i + 1) % 4])));
  if (Math.min(...changes) < FAINT * [...changes].sort((a, b) => a - b)[2]) best.sure = false;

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
  const outline = corners();
  const top = topSheet(photo, outline);
  return {
    corners: mapQuad(top.page ?? outline, ({ x, y }) => ({ x: x / photo.width, y: y / photo.height })),
    sure: top.sure && best.sure && !goesOn(best.outline, best.change, channels) && !hasMorePaper(best.outline, channels, edges) && !around && !found.includes(null) && outer.every((points) => !points),
  };
}
