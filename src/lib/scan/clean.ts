// Makes a photo of a page look like a page: white paper, no shadow, dark text.
import { eachRow, paperLight } from "./light";
import { boxBlur, type Pixels, type Plane, plane, shrink } from "./pixels";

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
 */
function levels(page: Pixels, light: Plane[], each: (y: number, red: Row, green: Row, blue: Row) => void, step = 1) {
  const { data, width } = page;
  const [r, g, b] = [0, 1, 2].map(() => new Float32Array(width));
  const visit = (y: number, [red, green, blue]: Row[]) => {
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      const outside = data[at + 3] === 0;
      r[x] = outside ? 2 : data[at] / red[x];
      g[x] = outside ? 2 : data[at + 1] / green[x];
      b[x] = outside ? 2 : data[at + 2] / blue[x];
    }
    each(y, r, g, b);
  };
  eachRow(page, light, visit, step);
}

/** What each look needs to know about a page. */
export interface Measured {
  light: Plane[];
  /** The part of the page that is a picture, 0 to 1. */
  pictures: number;
  /** From here up, a value is paper. */
  white: number;
  /** From here down, a value is the darkest ink. */
  black: number;
}

const LEVELS = 140;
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
  const { light: brightest, pictures } = paperLight(page);
  // Grain makes the brightest values too bright, most in the blue. Without this correction, white paper gets yellow.
  const each = brightest.map(() => new Uint32Array(LEVELS));
  const countEach = (_: number, ...rows: Row[]) =>
    rows.forEach((row, c) => {
      for (let x = 0; x < row.length; x += SPARSE) each[c][Math.round(row[x] * 100)]++;
    });
  levels(page, brightest, countEach, SPARSE);
  const papers = each.map((counts) => paperOf(counts) / 100);
  const light = brightest.map((channel, c) => ({ ...channel, data: channel.data.map((v) => v * papers[c]) }));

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
  return { light, pictures, white: Math.min(0.95, white / 100), black: black / 100 };
}

/** A curve that keeps the paper white and makes pale ink (pencil) darker. */
const INK = 1.3;

/** Brightness of 0 to 1 for a value of 0 to 1 (paper). */
function curve(black: number) {
  const table = Float32Array.from({ length: 1025 }, (_, i) => Math.max(0, (i / 1024 - black) / (1 - black)) ** INK);
  return (v: number) => (v >= 1 ? 1 : table[Math.round(v * 1024)]);
}

export function cleanPage(page: Pixels, look: "color" | "gray", { light, white, black }: Measured): Pixels {
  const { width, height } = page;
  const out = new Uint8ClampedArray(width * height * 4);
  // A dark color is not a black: with the full correction, a dark red or blue would lose its color.
  const tone = curve(look === "gray" ? black / white : black / white / 2);
  levels(page, light, (y, red, green, blue) => {
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      if (look === "gray") {
        out[at] = out[at + 1] = out[at + 2] = 255 * tone((RED * red[x] + GREEN * green[x] + BLUE * blue[x]) / white);
      } else {
        // The three channels change by the same factor, so a color stays the same color.
        const r = Math.min(1, red[x] / white);
        const g = Math.min(1, green[x] / white);
        const b = Math.min(1, blue[x] / white);
        const most = Math.max(r, g, b, 0.01);
        const factor = (255 * tone(most)) / most;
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

/** Black and white: 1 for ink, 0 for paper. */
export function inkOf(page: Pixels, { light, white, black }: Measured): Uint8Array {
  const { width, height } = page;
  const tone = curve(black / white);
  const gray = plane(width, height);
  levels(page, light, (y, r, g, b) => {
    for (let x = 0; x < width; x++) gray.data[y * width + x] = tone((RED * r[x] + GREEN * g[x] + BLUE * b[x]) / white);
  });
  const around = boxBlur(gray, Math.round(Math.max(width, height) / 100)).data;
  const smooth = boxBlur(gray, 1).data;
  const ink = new Uint8Array(width * height);
  for (let i = 0; i < ink.length; i++) {
    const v = (gray.data[i] + smooth[i]) / 2;
    const difference = v - around[i];
    // Darker than its surroundings: a letter, also a pale one. Lighter: paper, or white text on a dark block.
    if (difference < -0.1) ink[i] = 1;
    else if (difference < 0.1 && v < 0.75) ink[i] = v < 0.4 || DOTS[((i / width) & 3) * 4 + ((i % width) & 3)] > v ? 1 : 0;
  }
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
