// Finds the printed cells of a page: a pale green "paid" or a gray total. A cell and a shadow are both darker than the
// paper, and under two lights of different color, such as a warm lamp and a window, a shadow has a color too. The
// border tells them apart: the change there is ink, or it is only light.
import { areas, boxOf, extreme, grow, type Plane, plane } from "./pixels";

/** Dark things that are narrower than two times this are text and lines. */
const PRINT = 3;
/** The smallest change of brightness (as a logarithm) from one pixel to the next one at a border. */
const STEP = 0.02;
/** Below this brightness, the grain of a photo is stronger, and the step at a border too. */
const DIM = 170;
/** A border that is wider than two times this is soft. */
const SOFT = 3;
/** The color or the brightness of a cell differs from the paper by at least this. */
const COLOR = 0.04;
const GRAY = 0.025;
/** The color of light goes from red to blue. With a larger part of green or purple in its color, a change is ink. */
const GREEN = 0.25;
/** A shadow takes light from each channel: from the least one at least this part of the difference of the color. */
const LEAST = 1 / 8;
/** Between a warm lamp and the blue sky, the color of the light changes by less than this. */
const STRONGEST = 0.7;
/** A shadow is not darker than this. */
const DARKEST = 1;
/** One pixel has at most this part of the change at the border of a shadow. At a cell it has more. Beside a straight side, less is enough for a cell. */
const SHARPEST = 0.65;
const SHARP = 0.4;
/** The sides of a cell are straight, and parallel to the sides of the page: they are off by less than this, in pixels. */
const STRAIGHT = 2;
/** The border between two areas has at most this width. */
const WIDE = 6;
/** The change at a border with fewer places than this is not exact. */
const SHORT = 5;
/** A border with more places than this tells what a shadow changes. A shorter border of it changes the same, but for this difference. */
const LONG = 25;
const SAME = 0.03;
/** A line of text in a cell has more pixels than this. */
const THIN = 3;
/** A brighter area with this part of the page, at its edge, is the true paper. The largest area is a block then. */
const WHITE = 0.02;
/** From one pixel to the next one, a shadow changes less than this. */
const EVEN = 0.045;
/** In a cell of one color, the part of green in the color changes less than this. */
const ONE_COLOR = 0.025;

const mean = ([r, g, b]: number[]) => (r + g + b) / 3;

const isNear = (a: number[], b: number[], limit: number) => a.every((v, c) => Math.abs(v - b[c]) < limit);

/** Can this change (of each channel, as a logarithm) be only the light? Ink of a color takes almost nothing from one channel, or most from the green. */
function canBeLight(r: number, g: number, b: number): boolean {
  const sum = r + g + b;
  if (sum < 0) return canBeLight(-r, -g, -b);
  const least = Math.min(r, g, b);
  const color = Math.max(r, g, b) - least;
  if (sum > 3 * DARKEST) return false;
  return color < COLOR || (least > LEAST * color && color < STRONGEST && Math.abs(g - (r + b) / 2) < GREEN * color);
}

/** A way over the border of two areas, along a row or a column: from the last place before it to the first place after it. */
interface Way {
  a: number;
  b: number;
  step: number;
}

/** The border of two areas. */
interface Border {
  places: number;
  /** At how many places it can be the border of a shadow, and at how many it is also too soft for the side of a cell. */
  shadow: number;
  soft: number;
  /** The change of each channel, the sum of all places. */
  change: [number, number, number];
}

const changeOf = ({ change, places }: Border) => change.map((sum) => sum / places);

export interface Cells {
  /** 1 for a place in a cell or at its border. */
  mask: Plane;
  /** In a cell of one color and in a shadow, the brightness that empty paper has there, for each channel. Else 0. */
  light: Float32Array[];
  /** 1 for empty paper and the text on it, in the light or in a shadow. */
  paper: Uint8Array;
  /** 1 at the sharp border of a shadow. */
  sharp: Float32Array;
  /** The part of the page with a color, 0 to 1. */
  colored: number;
  /** The part of the page that is in a box brighter than the paper. So the paper is not white. */
  brighter: number;
}

/** `outside`: 1 for the places that are not in the photo. They are not a part of any cell, and the edge of the page is there. */
export function findCells(page: Plane[], outside: Plane): Cells {
  const { width, height } = page[0];
  const closed = page.map((channel) => extreme(extreme(channel, PRINT, 1), PRINT, -1).data);
  const step = closed[1].map((v) => STEP * Math.max(1, Math.sqrt(DIM / (v + 1))));
  const logs = closed.map((data) => {
    const log = new Float32Array(data.length);
    // Without the print, many places have the value of the place before.
    for (let i = 0; i < log.length; i++) log[i] = i > 0 && data[i] === data[i - 1] ? log[i - 1] : Math.log(data[i] + 1);
    return log;
  });

  // The page falls into areas with a sharp border. The gaps of one or two pixels in the borders are closed.
  const isWall = extreme(grow(sharpBorders(logs, step, width, height), 1), 1, -1).data;
  const parts = areas(width, height, (i) => isWall[i] === 0 && outside.data[i] === 0);
  const light = page.map(() => new Float32Array(width * height));
  const mask = plane(width, height);
  const isPaper = new Uint8Array(width * height);
  if (parts.length === 0) return { mask, light, paper: isPaper, sharp: mask.data, colored: 0, brighter: 0 };
  const partOf = new Int32Array(width * height).fill(-1);
  for (let n = 0; n < parts.length; n++) for (const i of parts[n]) partOf[i] = n;
  const shapes = shapesOf(parts, outside);
  const ways = waysBetween(partOf, outside);
  const borders = bordersOf(ways, parts.length, partOf, logs);

  // The paper is the largest area, and each area that is only a shadow on it.
  const largest = parts.reduce((best, part, n) => (part.length > parts[best].length ? n : best), 0);
  const papers = new Set([largest]);
  // What the shadows change, in both directions. It is the same where they go over a cell.
  const shadows: number[][] = [];
  for (const near of papers) {
    for (const [to, border] of [...borders[near]].sort(([, a], [, b]) => b.places - a.places)) {
      // The grain makes many places of a pale border too sharp, so for a shadow of a free shape some soft places are enough.
      const isFree = !shapes[near].isBox && !shapes[to].isBox;
      const isShadow = isFree ? border.shadow > border.places / 2 || border.soft > Math.max(SHORT, border.places / 10) : border.soft > border.places / 2;
      const change = changeOf(border);
      const isExact = border.places > LONG || shadows.length === 0 || shadows.some((shadow) => isNear(shadow, change, SAME));
      if (papers.has(to) || border.places < SHORT || !isShadow || !isExact || !isOnlyLight(logs, parts[to])) continue;
      papers.add(to);
      if (border.places > LONG) shadows.push(change, change.map((v) => -v));
    }
  }
  const ink = inkOf(papers, borders, shadows);
  let paper = [0, 0, 0];
  for (const [n, values] of ink) {
    if (shapes[n].atEdge && parts[n].length > WHITE * partOf.length && mean(values) > mean(paper) + GRAY && Math.min(...values) > -GRAY) paper = values;
  }

  // The areas of one ink: there, each change is the light.
  const known = new Map<number, number[]>();
  let colored = 0;
  let brighter = 0;
  for (const [n, values] of ink) {
    const part = parts[n];
    const { isBox } = shapes[n];
    const own = values.map((v, c) => v - paper[c]);
    const color = Math.max(...own) - Math.min(...own);
    const isCell = color > COLOR || (mean(own) < -GRAY && isBox);
    if (!isCell && mean(own) > -GRAY) {
      if (n !== largest && !isEven(logs[1], part, width)) continue;
      for (const i of part) isPaper[i] = 1;
      known.set(n, own);
      continue;
    }
    if (!isCell && mean(own) > -DARKEST) continue;
    for (const i of part) mask.data[i] = 1;
    if (color > COLOR) colored += part.length / partOf.length;
    if (isBox && mean(own) > 2 * GRAY) brighter += part.length / partOf.length;
    if (isCell && hasOneColor(logs, part)) known.set(n, own);
  }

  // paperLight() finds the light on the open paper.
  const open = isPaper[parts[largest][0]] === 1 ? largest : -1;
  const setLight = (i: number, own: number[]) => light.forEach((channel, c) => (channel[i] = Math.exp(logs[c][i] - own[c])));
  for (const [n, own] of known) if (n !== open) for (const i of parts[n]) setLight(i, own);
  // At the border of a shadow, the ink is the same on both sides, so the light is known there too. But white text in a
  // block of color has the same ink on both sides too: it is brighter than the two. The border of a cell is neither the
  // cell nor the paper.
  const beside = new Int32Array(width * height).fill(-1);
  const cellWays: Way[] = [];
  const isWhiteText = ({ a, b }: Way, i: number) => logs.some((log) => log[i] > Math.max(log[a], log[b]) + COLOR);
  for (const way of ways) {
    const [one, other] = [known.get(partOf[way.a]), known.get(partOf[way.b])];
    if (!one || !other || !isNear(one, other, GRAY)) cellWays.push(way);
    else for (let i = way.a + way.step; i < way.b; i += way.step) if (!isWhiteText(way, i)) beside[i] = partOf[way.a] === open ? way.b : way.a;
  }
  for (const { a, b, step } of cellWays) for (let i = a + step; i < b; i += step) beside[i] = -1;
  const cellBorder = plane(width, height);
  const shadowBorder = plane(width, height);
  for (let i = 0; i < partOf.length; i++) if (partOf[i] < 0) (beside[i] < 0 ? cellBorder : shadowBorder).data[i] = 1;
  const isNearCell = grow(cellBorder, 1).data;
  for (let i = 0; i < partOf.length; i++) {
    if (isNearCell[i] === 1) for (const channel of light) channel[i] = 0;
    else if (shadowBorder.data[i] === 1) {
      isPaper[i] = isPaper[beside[i]];
      if (partOf[beside[i]] !== open) setLight(i, known.get(partOf[beside[i]])!);
    }
  }

  // Print can have a soft border too: a sky that goes over into the paper. But its color is not a color of light, so the
  // brightness there is not the light.
  const [red, green, blue] = brightest(logs, parts[largest]).map((v, c) => v + paper[c]);
  for (let i = 0; i < isPaper.length; i++) {
    if (isPaper[i] === 0 || canBeLight(logs[0][i] - red, logs[1][i] - green, logs[2][i] - blue)) continue;
    isPaper[i] = 0;
    for (const channel of light) channel[i] = 0;
  }
  return { mask: extreme(mask, 2, 1), light, paper: isPaper, sharp: grow(shadowBorder, 2).data, colored, brighter };
}

/**
 * 1 at each sharp border: the change to the next pixel is not between the changes on the two sides of it. In the soft
 * border of a shadow it is. The two add up, so the border of a cell is still found in the soft border of a shadow.
 */
function sharpBorders(logs: Float32Array[], least: Float32Array, width: number, height: number): Plane {
  const out = plane(width, height);
  const change = new Float32Array(width * height);
  for (const step of [1, width]) {
    const far = SOFT * step;
    for (const log of logs) {
      for (let i = 0; i < change.length - step; i++) change[i] = log[i + step] - log[i];
      change.fill(0, change.length - step);
      if (step === 1) for (let i = width - 1; i < change.length; i += width) change[i] = 0;
      for (let i = far; i < change.length - far; i++) {
        const over = change[i] - least[i];
        const under = change[i] + least[i];
        const before = change[i - far];
        const after = change[i + far];
        if ((over > before && over > after) || (under < before && under < after)) out.data[i] = 1;
      }
    }
  }
  return out;
}

/**
 * `isBox`: the outline is a rectangle that is parallel to the page. What is inside of it does not count. An area at the
 * edge of the page is no box: that side of it is the side of the page, and a shadow comes from there.
 */
function shapesOf(parts: Int32Array[], outside: Plane): { atEdge: boolean; isBox: boolean }[] {
  const { width, height } = outside;
  const beside = outside.data.includes(1) ? extreme(outside, 2, 1).data : null;
  const first = new Int32Array(height);
  const last = new Int32Array(height);
  return parts.map((part) => {
    const { left, top, right, bottom } = boxOf(part, width);
    first.fill(right, top, bottom + 1);
    last.fill(left, top, bottom + 1);
    for (const i of part) {
      const x = i % width;
      const y = (i - x) / width;
      if (x < first[y]) first[y] = x;
      if (x > last[y]) last[y] = x;
    }
    // The places of the box that are not in the outline, without those that are not in the photo.
    let empty = 0;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x < first[y]; x++) if (beside?.[y * width + x] !== 1) empty++;
      for (let x = last[y] + 1; x <= right; x++) if (beside?.[y * width + x] !== 1) empty++;
    }
    const [w, h] = [right - left + 1, bottom - top + 1];
    const atEdge = left < 2 || top < 2 || right > width - 3 || bottom > height - 3 || (beside !== null && part.some((i) => beside[i] === 1));
    return { atEdge, isBox: !atEdge && empty < STRAIGHT * (w + h) && Math.min(w, h) > THIN };
  });
}

/** `partOf`: the area of each place, or -1 at a border. */
function waysBetween(partOf: Int32Array, outside: Plane): Way[] {
  const { width } = outside;
  const ways: Way[] = [];
  for (const step of [1, width]) {
    for (let a = 0; a + 2 * step < partOf.length; a++) {
      if (partOf[a] < 0 || partOf[a + step] >= 0 || outside.data[a + step] === 1) continue;
      let b = a + 2 * step;
      while (partOf[b] === -1 && outside.data[b] === 0 && b - a <= WIDE * step) b += step;
      if (partOf[b] >= 0 && (step > 1 || b % width > a % width)) ways.push({ a, b, step });
    }
  }
  return ways;
}

/** For each area, its borders with the others. */
function bordersOf(ways: Way[], count: number, partOf: Int32Array, logs: Float32Array[]): Map<number, Border>[] {
  const borders = Array.from({ length: count }, () => new Map<number, Border>());
  const [red, green, blue] = logs;
  for (const { a, b, step } of ways) {
    const [from, to] = [partOf[a], partOf[b]];
    if (from === to) continue;
    // One pixel more on each side, where the border is not.
    const start = partOf[a - step] === from ? a - step : a;
    const end = partOf[b + step] === to ? b + step : b;
    const [r, g, b2] = [red[end] - red[start], green[end] - green[start], blue[end] - blue[start]];
    let steepest = 0;
    for (let i = start; i < end; i += step) steepest = Math.max(steepest, Math.abs(red[i + step] - red[i] + green[i + step] - green[i] + blue[i + step] - blue[i]));
    const sharp = canBeLight(r, g, b2) ? steepest / Math.abs(r + g + b2) : 1;
    for (let sign = 1; sign > -2; sign -= 2) {
      const [one, other] = sign > 0 ? [from, to] : [to, from];
      let border = borders[one].get(other);
      if (!border) borders[one].set(other, (border = { places: 0, shadow: 0, soft: 0, change: [0, 0, 0] }));
      border.places++;
      if (sharp < SHARPEST) border.shadow++;
      if (sharp < SHARP) border.soft++;
      border.change[0] += sign * r;
      border.change[1] += sign * g;
      border.change[2] += sign * b2;
    }
  }
  return borders;
}

/**
 * The ink of each area, as the difference to the paper.
 *
 * It goes from the paper to its neighbors and on, over the longest borders first. Some borders are the border of a cell
 * and of a shadow at the same place, so they come last. Three signs show them: the change can be light, but no shadow
 * of the page has this change; the ink is as dark as a shadow of the page in each channel, so it can be that shadow with
 * a pale ink; or the area is brighter than the paper. Ink makes paper only darker.
 */
function inkOf(papers: Set<number>, borders: Map<number, Border>[], shadows: number[][]): Map<number, number[]> {
  const ink = new Map<number, number[]>();
  const next: { to: number; own: number[]; weight: number }[] = [];
  const add = (n: number, own: number[]) => {
    ink.set(n, own);
    for (const [to, border] of borders[n]) {
      if (papers.has(to) || border.places < SHORT) continue;
      const change = changeOf(border);
      const canBeShadow = border.shadow > border.places / 2;
      const isShadow = canBeShadow && (border.soft > border.places / 2 || shadows.some((shadow) => isNear(shadow, change, SAME)));
      const values = isShadow ? own : own.map((v, c) => v + change[c]);
      const hidesShadow = shadows.some((shadow) => mean(shadow) < 0 && shadow.every((v, c) => values[c] < v + GRAY));
      const isUnclear = !isShadow && (canBeShadow || hidesShadow || mean(values) > GRAY);
      next.push({ to, own: values, weight: border.places * (isUnclear ? 0.001 : papers.has(n) ? 1000 : 1) });
    }
  };
  for (const n of papers) add(n, [0, 0, 0]);
  for (;;) {
    let best: (typeof next)[number] | null = null;
    for (const way of next) if (way.weight > (best?.weight ?? 0) && !ink.has(way.to)) best = way;
    if (!best) return ink;
    add(best.to, best.own);
  }
}

/** The color of an area where it has the most light. A small part of its places is enough. */
function brightest(logs: Float32Array[], part: Int32Array): number[] {
  const green = logs[1];
  const places = part.filter((_, n) => n % 16 === 0);
  const limit = Float32Array.from(places, (i) => green[i]).sort()[Math.floor(places.length * 0.9)];
  const some = places.filter((i) => green[i] >= limit);
  return logs.map((log) => some.reduce((sum, i) => sum + log[i], 0) / some.length);
}

/** A shadow is even. A part of a picture is not. */
function isEven(log: Float32Array, part: Int32Array, width: number): boolean {
  let change = 0;
  for (const i of part) change += Math.abs((log[i + 1] ?? log[i]) - log[i]) + Math.abs((log[i + width] ?? log[i]) - log[i]);
  return change < EVEN * part.length;
}

/** Is most of the change in the area only the light? In a sky that goes from blue to white it is not. */
function isOnlyLight([red, green, blue]: Float32Array[], part: Int32Array): boolean {
  const [r, g, b] = brightest([red, green, blue], part);
  let ink = 0;
  for (const i of part) if (!canBeLight(red[i] - r, green[i] - g, blue[i] - b)) ink++;
  return ink < part.length / 2;
}

/** The light changes the brightness, and the color from red to blue. More green or purple is another ink. */
function hasOneColor(logs: Float32Array[], part: Int32Array): boolean {
  const means = logs.map((log) => {
    let sum = 0;
    for (const i of part) sum += log[i];
    return sum / part.length;
  });
  let change = 0;
  for (const i of part) {
    change += Math.abs(logs[1][i] - means[1] - (logs[0][i] - means[0] + logs[2][i] - means[2]) / 2);
  }
  return change < ONE_COLOR * part.length;
}
