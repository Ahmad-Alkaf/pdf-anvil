// Finds the printed cells of a page: a pale green "paid" or a gray total. Their brightness alone could
// also be a shadow. But a shadow has a soft border, or it comes from the edge of the page, and it has almost
// no color.
import { areas, boxOf, extreme, type Plane, plane } from "./pixels";

/** Dark things that are narrower than two times this are text and lines. */
const PRINT = 3;
/** The smallest change of brightness (as a logarithm) from one pixel to the next one at a border. */
const STEP = 0.02;
/** A border that is wider than two times this is soft. A sharp border can cross it. */
const SOFT = 2;
/** The color or the brightness of a cell differs from the paper by at least this. */
const COLOR = 0.04;
const GRAY = 0.025;
/** The shadow of a thing with a color. A larger difference is ink. */
const SHADOW_COLOR = 0.12;
/** A shadow is not darker than this. */
const DARKEST = 1;
/** A cell fills its rectangle. A fold or a shadow does not. */
const RECTANGLE = 0.8;
/** A brighter area with this part of the page, at its edge, is the true paper. The largest area is a block then. */
const WHITE = 0.02;

/** In a cell of one color, the color changes less than this. Else it is a picture. */
const ONE_COLOR = 0.05;

export interface Cells {
  /** 1 for a place in a cell or at its border. */
  mask: Plane;
  /** In a cell of one color, the brightness that empty paper has there, for each channel. Else 0. */
  light: Float32Array[];
  /** The part of the page with a color, 0 to 1. */
  colored: number;
  /** The part of the page that is in a box brighter than the paper. So the paper is not white. */
  brighter: number;
}

/** `outside`: 1 for the places that are not in the photo. They are not a part of any cell, and the edge of the page is there. */
export function findCells(page: Plane[], outside: Plane): Cells {
  const { width, height } = page[0];
  const logs = page.map((channel) => {
    const { data } = extreme(extreme(channel, PRINT, 1), PRINT, -1);
    for (let i = 0; i < data.length; i++) data[i] = Math.log(data[i] + 1);
    return data;
  });
  const slope = plane(width, height);
  const steep = slope.data;
  for (const log of logs) {
    for (let y = 0, i = 0; y < height; y++) {
      const down = y < height - 1 ? width : 0;
      for (let x = 0; x < width; x++, i++) {
        const right = x < width - 1 ? Math.abs(log[i + 1] - log[i]) : 0;
        const below = Math.abs(log[i + down] - log[i]);
        if (right > steep[i]) steep[i] = right;
        if (below > steep[i]) steep[i] = below;
      }
    }
  }
  const soft = extreme(extreme(slope, SOFT, -1), SOFT, 1).data;
  const isWall = (i: number) => steep[i] - soft[i] > STEP;

  // The page falls into areas with a sharp border. At each border, the light is the same on both sides, so
  // the change there is the difference of the ink.
  const parts = areas(width, height, (i) => !isWall(i) && outside.data[i] === 0);
  const partOf = new Int32Array(width * height).fill(-1);
  for (let n = 0; n < parts.length; n++) for (const i of parts[n]) partOf[i] = n;
  const borders = parts.map(() => new Map<number, { places: number; change: number[] }>());
  const across = (a: number, b: number) => {
    const [from, to] = [partOf[a], partOf[b]];
    if (from < 0 || to < 0 || from === to) return;
    for (const [one, other, sign] of [[from, to, 1], [to, from, -1]]) {
      const border = borders[one].get(other) ?? { places: 0, change: [0, 0, 0] };
      border.places++;
      for (let c = 0; c < logs.length; c++) border.change[c] += sign * (logs[c][b] - logs[c][a]);
      borders[one].set(other, border);
    }
  };
  for (let i = 0; i < partOf.length; i++) {
    if (partOf[i] >= 0) continue;
    const x = i % width;
    if (x > 1 && x < width - 3) across(i - 2, i + 3);
    if (i >= 2 * width && i + 3 * width < partOf.length) across(i - 2 * width, i + 3 * width);
  }

  // The ink of each area, from the largest area to its neighbors and on, over the longest borders first.
  const largest = parts.reduce((best, part, n) => (part.length > parts[best].length ? n : best), 0);
  const ink = new Map([[largest, [0, 0, 0]]]);
  for (;;) {
    let next: { from: number; to: number; places: number; change: number[] } | null = null;
    for (const from of ink.keys()) {
      for (const [to, border] of borders[from]) if (!ink.has(to) && border.places > (next?.places ?? 2)) next = { from, to, ...border };
    }
    if (!next) break;
    const { from, to, places, change } = next;
    ink.set(to, ink.get(from)!.map((v, c) => v + change[c] / places));
  }
  const mean = (values: number[]) => (values[0] + values[1] + values[2]) / 3;
  const besideOutside = outside.data.includes(1) ? extreme(outside, 2, 1).data : outside.data;
  const shapes = parts.map((part) => {
    const { left, top, right, bottom } = boxOf(part, width);
    return {
      atEdge: left < 2 || top < 2 || right > width - 3 || bottom > height - 3 || part.some((i) => besideOutside[i] === 1),
      isRectangle: part.length > RECTANGLE * (right - left + 1) * (bottom - top + 1),
    };
  });
  let paper = [0, 0, 0];
  for (const [n, values] of ink) {
    if (shapes[n].atEdge && parts[n].length > WHITE * partOf.length && mean(values) > mean(paper) + GRAY && Math.min(...values) > -GRAY) paper = values;
  }

  const mask = plane(width, height);
  const light = page.map(() => new Float32Array(width * height));
  let colored = 0;
  let brighter = 0;
  for (const [n, values] of ink) {
    const part = parts[n];
    const { atEdge, isRectangle } = shapes[n];
    const own = values.map((v, c) => v - paper[c]);
    const color = Math.max(...own) - Math.min(...own);
    const isCell = color > COLOR ? !atEdge || isRectangle || color > SHADOW_COLOR : mean(own) < -GRAY && !atEdge && isRectangle;
    if (!isCell && mean(own) > -DARKEST) continue;
    for (const i of part) mask.data[i] = 1;
    if (color > COLOR) colored += part.length / partOf.length;
    if (isRectangle && !atEdge && mean(own) > 2 * GRAY) brighter += part.length / partOf.length;
    // What changes in a cell of one color is the light: a shadow goes on over the cell.
    if (!isCell) continue;
    const means = logs.map((log) => {
      let sum = 0;
      for (const i of part) sum += log[i];
      return sum / part.length;
    });
    let change = 0;
    for (const i of part) {
      const r = logs[0][i] - means[0];
      const g = logs[1][i] - means[1];
      const b = logs[2][i] - means[2];
      change += Math.max(r, g, b) - Math.min(r, g, b);
    }
    if (change > ONE_COLOR * part.length) continue;
    for (let c = 0; c < light.length; c++) for (const i of part) light[c][i] = Math.exp(logs[c][i] - own[c]);
  }
  if (!mask.data.includes(1)) return { mask, light, colored, brighter };
  // The border of a cell is neither the cell nor the paper.
  const walls = plane(width, height);
  for (let i = 0; i < partOf.length; i++) if (partOf[i] < 0) walls.data[i] = 1;
  const border = extreme(walls, 1, 1).data;
  for (const channel of light) for (let i = 0; i < border.length; i++) if (border[i] === 1) channel[i] = 0;
  return { mask: extreme(mask, 2, 1), light, colored, brighter };
}
