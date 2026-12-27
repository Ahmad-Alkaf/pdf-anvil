// A page on a pile of paper: the sheet below looks out by some millimeters, and the first outline has both
// sheets. So this file looks inside of each side for one more straight edge, from one end of the page to
// the other. A printed line can be there too: ruled paper, a frame, a part to tear off. The proof for a second
// sheet is a step in the outline where the line meets it, because that sheet starts at another place.
import { crossing } from "./edges";
import { lineThrough } from "./exact-side";
import { distance, isConvex, mapQuad, type Point, type Quad, rectToQuad } from "./geometry";
import type { Pixels } from "./pixels";

/** How far inside of the outline to look, and how far outside, as a part of the paper. */
const REACH = 0.2;
const OUTSIDE = 0.03;
/** Each side is read at so many places. Each place has some parts beside each other. */
const PLACES = 72;
const PARTS = 3;
/** The largest turn of the page against the outline: the change of depth for each length. */
const TURN = 0.14;
/** A line has an edge at this part of its places, */
const COMPLETE = 0.85;
/** and no gap longer than this number of places. */
const GAP = 3;
/** A change of brightness (0 to 255) that is smaller is grain. */
const LEAST = 2.5;
/** On both sides of the line there is paper: the brightness differs by less than this part. A colored head is darker. */
const SAME_PAPER = 0.25;
/** The end of a line can be so far from the corner, as a part of the side. */
const END = 0.03;
/** A line can go on so far after the corner, when another sheet has its edge almost there. */
const AFTER = 0.09;
/** A strip of the other sheet that is smaller than this (pixels) is the edge itself. */
const NARROW = 9;
/** A step in the outline, in pixels. */
const STEP = 3;
/** Paper and table have at least this difference in each color. */
const CONTRAST = 14;
/** A corner that is less far away, as a part of the photo, looks right. */
const SEEN = 0.01;
/** The best lines of each side. */
const LINES = 8;

/** One line inside a side of the outline. */
interface Inner {
  /** Depth at the start and at the end of the side, in pixels. */
  from: number;
  to: number;
  /** The part of the side with the edge, 0 to 1. */
  start: number;
  end: number;
}

type Color = readonly number[];

const unlike = (a: Color, b: Color) => a.reduce((sum, v, c) => sum + (v - b[c]) ** 2, 0);
const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
const isNear = (a: Inner, b: Inner, limit: number) => Math.abs(a.from - b.from) + Math.abs(a.to - b.to) < limit;

/** The side from quad[0] to quad[1], with the page below it. */
class Side {
  readonly long: number;
  readonly deep: number;
  /** Depth of the first row. The rows are one pixel apart. */
  private readonly first: number;
  private readonly rows: number;
  private readonly m;
  /** The brightness at each part of a place, row after row to the inside, and the mean of each place. */
  private readonly parts: Float32Array;
  private readonly places: Float32Array;

  constructor(
    private readonly photo: Pixels,
    quad: Quad,
  ) {
    this.m = rectToQuad(1, 1, quad);
    this.long = distance(quad[0], quad[1]);
    this.deep = (distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / 2;
    this.first = -Math.round(OUTSIDE * this.deep);
    this.rows = Math.round(REACH * this.deep) - this.first;
    const { rows, first, deep } = this;
    const { data, width, height } = photo;
    const [a, b, c, d, e, f, g, h] = this.m;
    const parts = new Float32Array(PLACES * PARTS * rows);
    const places = new Float32Array(PLACES * rows);
    for (let i = 0; i < PLACES * PARTS; i++) {
      const t = (i + 0.5) / (PLACES * PARTS);
      const place = Math.floor(i / PARTS) * rows;
      // The numbers of the projection, one row farther with one addition.
      const start = first / deep;
      let [x, y, w] = [a * t + b * start + c, d * t + e * start + f, g * t + h * start + 1];
      for (let n = 0; n < rows; n++) {
        const px = Math.floor(x / w + 0.5);
        const py = Math.floor(y / w + 0.5);
        const at = (py * width + px) * 4;
        const gray = px < 0 || py < 0 || px >= width || py >= height ? NaN : (data[at] + data[at + 1] + data[at + 2]) / 3;
        parts[i * rows + n] = gray;
        places[place + n] += gray / PARTS;
        x += b / deep;
        y += e / deep;
        w += h / deep;
      }
    }
    this.parts = parts;
    this.places = places;
  }

  /** The row of a line at a place, 0 to 1 along the side. */
  private row = ({ from, to }: Pick<Inner, "from" | "to">, t: number) => Math.round(from + (to - from) * t) - this.first;

  /** The best lines that go through the side. */
  lines(): Inner[] {
    const { rows, first, places } = this;
    // 1 where the brightness changes from row to row, and one row beside it.
    const change = new Float32Array(places.length);
    for (let p = 0; p < PLACES; p++) {
      for (let i = p * rows + 2; i < (p + 1) * rows - 2; i++) change[i] = Math.abs(places[i] + places[i + 1] - places[i - 1] - places[i - 2]) / 2 || 0;
    }
    const some = change.filter((_, i) => i % 7 === 0 && i % rows >= 2 && i % rows < rows - 2).sort();
    const limit = Math.max(LEAST, 3 * some[some.length >> 1]);
    const edges = new Uint8Array(places.length);
    for (let i = 1; i < edges.length - 1; i++) if (change[i] > limit) edges[i - 1] = edges[i] = edges[i + 1] = 1;

    const last = rows + first - 2;
    const turn = TURN * this.long;
    const [p0, p1] = [Math.round(PLACES * 0.2), Math.round(PLACES * 0.8)];
    const most = (1 - COMPLETE) * (p1 - p0);
    const found: (Inner & { worth: number })[] = [];
    for (let from = first + 2; from < last; from += 2) {
      for (let to = Math.max(first + 2, from - turn); to < Math.min(last, from + turn); to += 2) {
        if (Math.max(from, to) < NARROW) continue;
        const slope = (to - from) / PLACES;
        const base = from - first + slope / 2 + 0.5;
        let missed = 0;
        for (let p = p0, at = p0 * rows; p < p1 && missed <= most; p++, at += rows) missed += 1 - edges[at + ((base + slope * p) | 0)];
        if (missed > most) continue;
        // From the middle to each end, up to the first long gap.
        const endOf = (step: 1 | -1) => {
          let end = PLACES >> 1;
          for (let p = end, gap = 0; p >= 0 && p < PLACES && gap <= GAP; p += step) {
            gap = edges[p * rows + Math.floor(base + slope * p)] ? 0 : gap + 1;
            if (gap === 0) end = p;
          }
          return end;
        };
        const [low, high] = [endOf(-1), endOf(1)];
        if (low <= p0 && high >= p1 - 1) found.push({ from, to, start: low / PLACES, end: (high + 1) / PLACES, worth: high - low - missed });
      }
    }
    found.sort((x, y) => y.worth - x.worth);
    const kept: Inner[] = [];
    const other: Inner[] = [];
    for (const line of found) {
      if (kept.length === LINES || other.length === 40) break;
      if (kept.some((one) => isNear(one, line, 14)) || other.some((one) => isNear(one, line, 5))) continue;
      (this.isSheetEdge(line) ? kept : other).push(line);
    }
    return kept;
  }

  /** True when the line has no gaps, as between the letters of a text, and paper on both sides. */
  private isSheetEdge(line: Inner): boolean {
    const { rows, first, parts, places } = this;
    const count = PLACES * PARTS;
    const changes: number[] = [];
    for (let i = Math.ceil(line.start * count); i < line.end * count; i++) {
      const n = this.row(line, (i + 0.5) / count);
      let most = 0;
      for (let at = i * rows + Math.max(2, n - 2); at <= i * rows + Math.min(rows - 3, n + 2); at++) {
        const change = parts[at] + parts[at + 1] - parts[at - 1] - parts[at - 2];
        if (Math.abs(change) > Math.abs(most)) most = change;
      }
      changes.push(most);
    }
    const usual = middle([...changes]);
    if (changes.filter((change) => change * Math.sign(usual) > 0.3 * Math.abs(usual)).length < COMPLETE * changes.length) return false;
    let same = 0;
    let seen = 0;
    for (let p = Math.ceil(line.start * PLACES); p < line.end * PLACES; p++) {
      const n = this.row(line, (p + 0.5) / PLACES);
      if (n + first < 14 || n + 8 >= rows) continue;
      const at = p * rows + n;
      const inside = places[at + 4] + places[at + 6] + places[at + 8];
      seen++;
      if (Math.abs(places[at - 8] + places[at - 10] + places[at - 12] - inside) < SAME_PAPER * inside) same++;
    }
    return same >= seen / 2;
  }

  /** `t`: 0 to 1 along the side. `depth`: pixels into the page. */
  at(t: number, depth: number): Point {
    const [a, b, c, d, e, f, g, h] = this.m;
    const v = depth / this.deep;
    const w = g * t + h * v + 1;
    return { x: (a * t + b * v + c) / w, y: (d * t + e * v + f) / w };
  }

  /** The mean color of 5 pixels along the side, or null outside of the photo. */
  private color(t: number, depth: number): Color | null {
    const { data, width, height } = this.photo;
    const sum = [0, 0, 0];
    for (let i = -2; i <= 2; i++) {
      const p = this.at(t + i / this.long, depth);
      const [x, y] = [Math.round(p.x), Math.round(p.y)];
      if (x < 0 || y < 0 || x >= width || y >= height) return null;
      for (let c = 0; c < 3; c++) sum[c] += data[(y * width + x) * 4 + c] / 5;
    }
    return sum;
  }

  /** The colors outside, at some places along the side. */
  outside = () => Array.from({ length: 12 }, (_, i) => this.color((i + 0.5) / 12, this.first)).filter((color) => color !== null);

  /** The color of the empty paper in a part of the page. */
  paper(t0: number, t1: number): Color {
    const colors: Color[] = [];
    for (let i = 0; i < 36; i++) {
      const color = this.color(t0 + ((t1 - t0) * (i % 6)) / 5, 10 + 7 * Math.floor(i / 6));
      if (color) colors.push(color);
    }
    colors.sort((x, y) => x[0] + x[1] + x[2] - y[0] - y[1] - y[2]);
    return colors[Math.floor(colors.length * 0.7)] ?? [255, 255, 255];
  }

  /** The depth where paper starts at some places along the side: the middle value. Null: not visible. */
  edgeOf(paper: Color, table: Color, places: number[]): number | null {
    const found = this.edgesOf(paper, table, places);
    return found.length * 2 < places.length ? null : found[found.length >> 1];
  }

  /** The same with the value of each place, the smallest one first. */
  edgesOf(paper: Color, table: Color, places: number[]): number[] {
    const found = places.flatMap((t) => {
      let start = this.first;
      while (start < -6 && !this.color(t, start)) start++;
      const [one, two] = [this.color(t, start), this.color(t, start + 2)];
      if (!one || !two) return [];
      const beside = one.map((v, c) => (v + two[c]) / 2);
      const difference = paper.map((v, c) => v - beside[c]);
      const size = unlike(paper, beside);
      // Paper there too. It is another sheet when the table has a very different color.
      if (size < 3 * CONTRAST ** 2) return unlike(paper, table) > 3 * (3 * CONTRAST) ** 2 ? [this.first] : [];
      for (let depth = start + 3, run = 0; depth < REACH * this.deep; depth++) {
        const color = this.color(t, depth);
        const isPaper = color !== null && color.reduce((sum, v, c) => sum + (v - beside[c]) * difference[c], 0) > size / 2;
        run = isPaper ? run + 1 : 0;
        if (run === 4) return [depth - 3];
      }
      return [REACH * this.deep];
    });
    return found.sort((a, b) => a - b);
  }

  /** Two points of the line again, exactly on the page side of the shadow. */
  exact(line: Inner): [Point, Point] {
    const { rows, first, places } = this;
    const points: { t: number; depth: number }[] = [];
    for (let p = Math.ceil(line.start * PLACES) + 1; p < line.end * PLACES - 1; p++) {
      const t = (p + 0.5) / PLACES;
      const near = this.row(line, t);
      let most = 0;
      let at = -1;
      for (let n = Math.max(2, near - 5); n <= Math.min(rows - 3, near + 5); n++) {
        const i = p * rows + n;
        const rise = places[i] + places[i + 1] - places[i - 1] - places[i - 2];
        if (rise > most) [most, at] = [rise, n];
      }
      if (at >= 0) points.push({ t, depth: at + first });
    }
    let { from, to } = line;
    for (const near of [3, 2]) {
      const on = points.filter(({ t, depth }) => Math.abs(depth - from - (to - from) * t) <= near);
      if (on.length < PLACES / 4) break;
      const mt = on.reduce((sum, p) => sum + p.t, 0) / on.length;
      const md = on.reduce((sum, p) => sum + p.depth, 0) / on.length;
      const slope = on.reduce((sum, p) => sum + (p.t - mt) * (p.depth - md), 0) / on.reduce((sum, p) => sum + (p.t - mt) ** 2, 0);
      from = md - slope * mt;
      to = md + slope * (1 - mt);
    }
    return [this.at(0, from), this.at(1, to)];
  }
}

/**
 * The page on the top of a pile. `page` is null when the outline is one sheet. `sure` is false when
 * there is one more edge of a sheet, and nothing shows what it is.
 */
export function topSheet(photo: Pixels, outline: Quad): { page: Quad | null; sure: boolean } {
  let found = nextSheet(photo, outline);
  // Each step takes away one sheet or more. The last one finds nothing more.
  for (let i = 0; i < 4 && found.page; i++) {
    const next = nextSheet(photo, found.page);
    if (!next.page) break;
    found = next;
  }
  return found;
}

function nextSheet(photo: Pixels, outline: Quad): { page: Quad | null; sure: boolean } {
  const sides = outline.map((_, i) => new Side(photo, mapQuad(outline, (_, n) => outline[(i + n) % 4])));
  const size = Math.max(photo.width, photo.height);
  const lines = sides.map((side) => side.lines());
  if (lines.every((of) => of.length === 0)) return { page: null, sure: true };
  const around = sides.flatMap((side) => side.outside());
  const table = [0, 1, 2].map((c) => middle(around.map((color) => color[c])) ?? 255);

  /** What the outline does at one end of a line. "flat": it goes on as it was, so this can be a printed line. "sheet": the same, but another sheet is beyond it. */
  const endOf = (i: number, depth: number, atEnd: boolean): "step" | "flat" | "sheet" | null => {
    if (depth < NARROW) return null;
    const side = sides[(i + (atEnd ? 1 : 3)) % 4];
    const place = (d: number) => (atEnd ? d / side.long : 1 - d / side.long);
    const paper = side.paper(place(depth + 6), place(depth + 50));
    const edges = (depths: number[]) => side.edgesOf(paper, table, depths.map(place));
    const below = edges([4, 7, 10, 13, 16].map((d) => depth - Math.min(d, depth * 0.75)));
    const beside = edges([6, 10, 14, 18, 22].map((d) => depth + d));
    if (below.length < 3 || beside.length < 3) return null;
    const page = beside[beside.length >> 1];
    if (Math.abs(below[below.length >> 1] - page) >= STEP) {
      // All places agree, only one on each side can be wrong. Else it is grain, or a printed line that ends there.
      const [low, high] = below[below.length >> 1] < page ? [below, beside] : [beside, below];
      return low.at(-2)! < high[1] ? "step" : "flat";
    }
    // Another sheet beyond this side, along all of it, or farther away from the corner when it is only turned.
    const far = side.edgeOf(paper, table, [0.15, 0.22, 0.29, 0.36, 0.43].map((part) => place(part * side.long)));
    return page < -4 * STEP || (far !== null && page - far > 2 * STEP) ? "sheet" : "flat";
  };
  const ends = new Map(lines.flatMap((of, i) => of.map((line) => [line, [endOf(i, line.from, false), endOf(i, line.to, true)]] as const)));
  const isSmall = (line: Inner) => Math.max(line.from, line.to) < SEEN * size;
  const hasStep = (line: Inner) => !isSmall(line) && ends.get(line)!.includes("step");
  /** It has a step, and at an end with no step there can be another inner line. */
  const isDoubtful = (line: Inner, i: number) =>
    hasStep(line) && (ends.get(line)![0] !== "flat" || lines[(i + 3) % 4].length > 0) && (ends.get(line)![1] !== "flat" || lines[(i + 1) % 4].length > 0);
  /**
   * How well four lines (null: the side of the outline) are one sheet, or 0. The edge of a sheet ends at its corners.
   * More new sides and more steps are better, and then the smallest page: the top of the pile.
   */
  const worthOf = (chosen: (Inner | null)[]) => {
    let worth = 0;
    let proof = false;
    for (let i = 0; i < 4; i++) {
      const line = chosen[i];
      if (!line) continue;
      const [before, after] = [chosen[(i + 3) % 4], chosen[(i + 1) % 4]];
      const start = before ? before.to / sides[i].long : 0;
      const end = 1 - (after ? after.from / sides[i].long : 0);
      if (line.start > start + END || line.end < end - END || (before && line.start < start - AFTER) || (after && line.end > end + AFTER)) return 0;
      const seen = [before ? null : ends.get(line)![0], after ? null : ends.get(line)![1]];
      if (seen.includes("flat")) return 0;
      proof ||= seen.some((one) => one);
      worth += 1 + seen.filter((one) => one === "step").length / 2 + (line.from + line.to) / sides[i].deep;
    }
    return proof ? worth : 0;
  };
  let best: (Inner | null)[] | null = null;
  let most = 0;
  const [top, right, bottom, left] = lines.map((of) => [null, ...of]);
  for (const a of top) {
    for (const b of right) {
      for (const c of bottom) {
        for (const d of left) {
          const worth = worthOf([a, b, c, d]);
          if (worth > most) [best, most] = [[a, b, c, d], worth];
        }
      }
    }
  }
  /** At both ends of a side of the outline, the paper starts between these two depths. */
  const isEdge = (side: Side, from: number, to: number) =>
    [0, 1].every((end) => {
      const place = (t: number) => Math.abs(end - t);
      const depth = side.edgeOf(side.paper(place(0.1), place(0.3)), table, [0.03, 0.04, 0.05, 0.06, 0.07].map(place)) ?? 0;
      // No paper at all: a finger or a table with the color of the paper, and not a notch.
      return depth > from && (depth < to || depth >= REACH * side.deep);
    });
  if (!best) {
    // With a step near it, a small notch or a small piece of paper outside is enough for a question.
    const [outside, notch] = lines.flat().some(hasStep) ? [STEP, SEEN * size] : [4 * STEP, 2 * SEEN * size];
    return { page: null, sure: sides.every((side) => isEdge(side, -outside, notch)) && !lines.some((of, i) => of.some((line) => isDoubtful(line, i))) };
  }
  const chosen = best;
  const exact = chosen.map((line, i) => lineThrough(...(line ? sides[i].exact(line) : ([outline[i], outline[(i + 1) % 4]] as const))));
  const page = mapQuad(outline, (p, i) => crossing(exact[(i + 3) % 4], exact[i]) ?? p);
  if (!isConvex(page)) return { page: null, sure: false };
  // A step is a better proof than one more sheet beside the page.
  const hasStepAt = (line: Inner | null, i: number) => line && ((!chosen[(i + 3) % 4] && ends.get(line)![0] === "step") || (!chosen[(i + 1) % 4] && ends.get(line)![1] === "step"));
  const sure = chosen.some(hasStepAt) && chosen.every((used, i) => {
    if (used) return true;
    // Each other line on this side is only a printed one.
    return isEdge(sides[i], -STEP, Infinity) && lines[i].every((line) => isSmall(line) || (!chosen[(i + 3) % 4] && ends.get(line)![0] === "flat") || (!chosen[(i + 1) % 4] && ends.get(line)![1] === "flat"));
  });
  return { page, sure };
}
