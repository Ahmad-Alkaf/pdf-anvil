// Makes a photo of a page look like a page: white paper, no shadow, dark text.
import { eachRow, paperLight } from "./light";
import { type Pixels, type Plane, quantile, shrink } from "./pixels";

/** "photo": the page as it is in the photo, only straight and with full brightness. */
export type Look = "color" | "gray" | "bw" | "photo";

/** Values of 0 to 255 for gray. */
const RED = 0.3;
const GREEN = 0.59;
const BLUE = 0.11;

type Row = Float32Array;

/**
 * Calls `each` for each row of the page (or for one of `step` rows), with the values of its pixels as a
 * part of the light: empty paper is about 1. A place outside of the photo is empty paper.
 * After the three planes of the light, there can be one more: `each` gets its values as they are.
 */
function levels(page: Pixels, light: Plane[], each: (y: number, red: Row, green: Row, blue: Row, more: Row) => void, step = 1) {
  const { data, width } = page;
  const [r, g, b] = [0, 1, 2].map(() => new Float32Array(width));
  const visit = (y: number, [red, green, blue, more]: Row[]) => {
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      const outside = data[at + 3] === 0;
      r[x] = outside ? 2 : data[at] / red[x];
      g[x] = outside ? 2 : data[at + 1] / green[x];
      b[x] = outside ? 2 : data[at + 2] / blue[x];
    }
    each(y, r, g, b, more);
  };
  eachRow(page, light, visit, step);
}

/** What each look needs to know about a page. */
export interface Measured {
  light: Plane[];
  /** The brightness around each place, as a part of the light: of the paper, or of the block behind a letter. */
  around: Plane;
  /** The part of the page that is a picture, 0 to 1. */
  pictures: number;
  /** From here up, a value is paper. */
  white: number;
  /** From here down, a value is the darkest ink. */
  black: number;
}

const LEVELS = 140;
/** Radius of "around" in the small copy: on A4, 4 mm. A line of text is not wider. */
const AROUND = 4;
/** To count values, one pixel of 4 x 4 is enough. */
const SPARSE = 4;

/** The most frequent bright value, in hundredths: the paper. */
function paperOf(counts: Uint32Array): number {
  let paper = 80;
  for (let v = 80; v < LEVELS; v++) if (counts[v] > counts[paper]) paper = v;
  return paper;
}

/** Reads the light and the range from the page itself. */
export function measure(page: Pixels): Measured {
  const { light: brightest, small, pictures } = paperLight(page);
  // Grain makes the brightest values too bright, most in the blue. Without this correction, white paper gets yellow.
  const each = brightest.map(() => new Uint32Array(LEVELS));
  const countEach = (_: number, r: Row, g: Row, b: Row) =>
    [r, g, b].forEach((row, c) => {
      for (let x = 0; x < row.length; x += SPARSE) each[c][Math.round(row[x] * 100)]++;
    });
  levels(page, brightest, countEach, SPARSE);
  const papers = each.map((counts) => paperOf(counts) / 100);
  const light = brightest.map((channel, c) => ({ ...channel, data: channel.data.map((v) => v * papers[c]) }));
  const [r, g, b] = small.map((channel, c) => channel.data.map((v, i) => v / light[c].data[i]));
  const gray = { ...light[0], data: r.map((v, i) => RED * v + GREEN * g[i] + BLUE * b[i]) };
  // Not the mean: a thin line does not change this value, and the edge of a gray block is not darker than the block.
  const around = quantile(gray, AROUND, 1 / 3);

  const counts = new Uint32Array(LEVELS);
  let total = 0;
  const countGray = (_: number, r: Row, g: Row, b: Row) => {
    for (let x = 0; x < r.length; x += SPARSE) {
      const v = Math.round((RED * r[x] + GREEN * g[x] + BLUE * b[x]) * 100);
      if (v >= LEVELS) continue;
      counts[v]++;
      total++;
    }
  };
  levels(page, light, countGray, SPARSE);
  const paper = paperOf(counts);
  let white = paper;
  while (white > 80 && counts[white] > counts[paper] * 0.1) white--;
  let black = 0;
  for (let sum = counts[0]; sum < total * 0.005 && black < 30; sum += counts[black]) black++;
  return { light, around, pictures, white: Math.min(0.95, white / 100), black: black / 100 };
}

/** A curve that keeps the paper white and makes ink darker. */
const INK = 1.3;
/** Pale ink (pencil) gets darker by this part of its difference to the paper around it, and by at most MOST. */
const PALE = 2;
const MOST = 0.15;

/** Brightness of 0 to 1 for a value of 0 to 1 (paper). */
function curve(black: number) {
  const table = Float32Array.from({ length: 1025 }, (_, i) => Math.max(0, (i / 1024 - black) / (1 - black)) ** INK);
  return (v: number) => (v >= 1 ? 1 : table[Math.round(v * 1024)]);
}

/** Only a thin line is darker than its surroundings, so a pale printed block stays as pale as it is. Dark ink needs no help. */
function darker(v: number, around: number): number {
  if (v >= around || v < 0.5) return v;
  return v * (1 - Math.min(MOST, (around - v) * PALE) * Math.min(1, (v - 0.5) * 4));
}

export function cleanPage(page: Pixels, look: "color" | "gray", { light, around, white, black }: Measured): Pixels {
  const { width, height } = page;
  const out = new Uint8ClampedArray(width * height * 4);
  // A dark color is not a black: with the full correction, a dark red or blue would lose its color.
  const tone = curve(look === "gray" ? black / white : black / white / 2);
  levels(page, [...light, around], (y, red, green, blue, mean) => {
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      const paper = Math.min(1, mean[x] / white);
      if (look === "gray") {
        out[at] = out[at + 1] = out[at + 2] = 255 * tone(darker((RED * red[x] + GREEN * green[x] + BLUE * blue[x]) / white, paper));
      } else {
        // The three channels change by the same factor, so a color stays the same color.
        const r = Math.min(1, red[x] / white);
        const g = Math.min(1, green[x] / white);
        const b = Math.min(1, blue[x] / white);
        const most = Math.max(r, g, b, 0.01);
        const factor = (255 * tone(darker(most, paper))) / most;
        out[at] = r * factor;
        out[at + 1] = g * factor;
        out[at + 2] = b * factor;
      }
      out[at + 3] = 255;
    }
  });
  return { data: out, width, height };
}

/** A regular pattern of dots shows a flat color between black and white, as in a newspaper. */
const DOTS = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/** Grain is seldom so many standard deviations darker than the paper. */
const GRAINS = 3;
/** Both places of a pair are on the bright side of the paper, so their mean squared difference is only this part of the variance. */
const HALVES = 2 * (1 - 2 / Math.PI);
/** While inkOf() works, a place that can be ink has 1 more than its darkness, in tenths of the limit for ink. */
const TENTHS = 10;
const SURE = TENTHS + 1;
/** A mark with less weight is grain. Its weight is the darkness that grain does not have, summed over its area. The unit of the area is a square with 1/1000 of the long side. */
const LIGHTEST = 0.5;

/** Empty paper, as a byte. */
const PAPER_BYTE = 200;

/** Black and white: 1 for ink, 0 for paper. */
export function inkOf(page: Pixels, { light, around, white, black }: Measured): Uint8Array {
  const { width, height } = page;
  // Bytes, because a page of 300 dpi has 8 million pixels. Grain goes above the paper, so there is room for it.
  const gray = new Uint8ClampedArray(width * height);
  levels(page, light, (y, r, g, b) => {
    for (let x = 0, i = y * width; x < width; x++, i++) gray[i] = PAPER_BYTE * (RED * r[x] + GREEN * g[x] + BLUE * b[x]);
  });
  const tone = curve(black / white);
  const reach = Math.max(1, Math.round(Math.max(width, height) / 1500));
  const window = 2 * reach + 1;
  const ink = new Uint8Array(width * height);
  const starts: number[] = [];

  // The value of each pixel with its neighbors, and the darkest value beside it, for the last rows only.
  const values = Array.from({ length: window }, () => new Float32Array(width));
  const lows = Array.from({ length: window }, () => new Float32Array(width));
  const read = (y: number) => {
    const value = values[y % window];
    const low = lows[y % window];
    const above = (y > 0 ? y - 1 : y) * width;
    const here = y * width;
    const below = (y < height - 1 ? y + 1 : y) * width;
    for (let x = 0; x < width; x++) {
      const l = x > 0 ? x - 1 : x;
      const r = x < width - 1 ? x + 1 : x;
      const sum = gray[above + l] + gray[above + x] + gray[above + r] + gray[here + l] + gray[here + r] + gray[below + l] + gray[below + x] + gray[below + r];
      value[x] = (sum + 10 * gray[here + x]) / (18 * PAPER_BYTE);
    }
    for (let x = 0; x < width; x++) {
      let least = value[x];
      for (let n = Math.max(0, x - reach); n <= x + reach && n < width; n++) if (value[n] < least) least = value[n];
      low[x] = least;
    }
  };
  // Ink is darker than its surroundings, by more than the grain of the paper: the noise of the camera and
  // the texture. The grain is the difference between two near places of empty paper: the light is the same there.
  let pairs = 1;
  let squares = 0;
  for (let y = 0; y < height; y += 8) {
    read(y);
    const value = values[y % window];
    for (let x = 8; x < width; x++) {
      if (value[x] < 1 || value[x - 8] < 1) continue;
      squares += (value[x] - value[x - 8]) ** 2;
      pairs++;
    }
  }
  const grain = Math.sqrt(squares / pairs / HALVES) + 0.001;
  const sure = Math.max(0.06, GRAINS * grain);

  for (let y = 0; y < reach && y < height; y++) read(y);
  eachRow(page, [around], (y, [mean]) => {
    if (y + reach < height) read(y + reach);
    else lows[(y + reach) % window].fill(Infinity);
    const value = values[y % window];
    for (let x = 0, i = y * width; x < width; x++, i++) {
      const v = value[x];
      const difference = mean[x] - v;
      if (difference > sure / 2) {
        let least = v;
        for (const low of lows) if (low[x] < least) least = low[x];
        // The soft edge of a dark letter is not a pale letter.
        if (difference < (mean[x] - least) * 0.45) continue;
        ink[i] = Math.min(255, 1 + (TENTHS * difference) / sure);
        if (ink[i] >= SURE) starts.push(i);
      } else if (difference > -Math.max(sure, (white - mean[x]) * 0.35)) {
        // Neither a dark letter nor a bright letter on a dark block: paper, or a part of a wide block.
        const flat = tone(v / white);
        if (flat < 0.4 || (flat < 0.75 && DOTS[(y & 3) * 4 + (x & 3)] > flat)) ink[i] = 1;
      }
    }
  });

  // A pale pencil line has only some places that are dark enough. All that touches them is the same line.
  // Grain is small and pale. A dot of ink is small but dark, and a pencil line is pale but long.
  const weightOf = (mark: number) => Math.max(0, ((mark - 1) / TENTHS) * (sure / grain) - GRAINS);
  const lightest = LIGHTEST * (Math.max(width, height) / 1000) ** 2;
  for (const start of starts) {
    if (ink[start] < SURE) continue;
    const line = [start];
    let weight = weightOf(ink[start]);
    ink[start] = 1;
    for (let n = 0; n < line.length; n++) {
      const i = line[n];
      for (const next of [i - width - 1, i - width, i - width + 1, i - 1, i + 1, i + width - 1, i + width, i + width + 1]) {
        if (!(ink[next] > 1)) continue;
        weight += weightOf(ink[next]);
        ink[next] = 1;
        line.push(next);
      }
    }
    if (weight < lightest) for (const i of line) ink[i] = 0;
  }
  for (let i = 0; i < ink.length; i++) if (ink[i] > 1) ink[i] = 0;
  return ink;
}

/** The page as it is in the photo, with its brightest part as white. */
export function brighten(page: Pixels): Pixels {
  const { data, width, height } = page;
  const counts = new Uint32Array(256);
  let total = 0;
  for (let at = 0; at < data.length; at += 16) {
    if (data[at + 3] === 0) continue;
    counts[Math.max(data[at], data[at + 1], data[at + 2])]++;
    total++;
  }
  let white = 255;
  for (let sum = counts[255]; sum < total * 0.02 && white > 128; sum += counts[white]) white--;
  const out = new Uint8ClampedArray(data.length);
  for (let at = 0; at < data.length; at += 4) {
    const empty = data[at + 3] === 0;
    for (let c = 0; c < 3; c++) out[at + c] = empty ? 255 : (data[at + c] * 250) / white;
    out[at + 3] = 255;
  }
  return { data: out, width, height };
}

/** True for a page with a picture, or with more than one color of paper: an ID card, but not a sheet of a notepad. */
export function isColorful(page: Pixels, { pictures }: Measured): boolean {
  if (pictures > 0.1) return true;
  const [red, green, blue] = shrink(page, 160).map((channel) => channel.data);
  const sums = red.map((v, i) => v + green[i] + blue[i] + 1);
  const parts = [red, blue].map((channel) => channel.map((v, i) => v / sums[i]));
  const [usualRed, usualBlue] = parts.map((values) => values.slice().sort()[values.length >> 1]);
  const other = parts[0].filter((v, i) => Math.hypot(v - usualRed, parts[1][i] - usualBlue) > 0.02);
  return other.length > red.length / 4;
}

/** The look that keeps all of the page and is the smallest: gray for a page without colors, and no change for a picture. */
export function bestLook(page: Pixels, { light, white }: Measured): Exclude<Look, "bw"> {
  let total = 0;
  let paper = 0;
  let color = 0;
  const count = (_: number, red: Row, green: Row, blue: Row) => {
    for (let x = 0; x < red.length; x += 2) {
      const least = Math.min(1, Math.min(red[x], green[x], blue[x]) / white);
      const most = Math.min(1, Math.max(red[x], green[x], blue[x]) / white);
      total++;
      if (least > 0.8) paper++;
      if (most - least > 0.25) color++;
    }
  };
  levels(page, light, count, 2);
  if (paper < total / 2) return "photo";
  return color > total * 0.0003 ? "color" : "gray";
}
