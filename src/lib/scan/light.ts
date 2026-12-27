// Measures the light on a page: how bright empty paper is at each place of the photo.
import { findCells } from "./cells";
import { areas, boxBlur, extreme, type Pixels, type Plane, plane, shrink } from "./pixels";

/** Long side of the small copy in which the light is measured. On A4, one pixel is about 1 mm. */
const SMALL = 320;
/** Dark things that are narrower than two times this are print: text, lines, small pictures. */
const PRINT = 9;
/** Over the long side of the page, a soft shadow changes the light at most by this factor (as a logarithm). */
const FAST = 14;
/** The same, for the light behind a picture. */
const SLOW = 2.5;
/** Below this part of the light around it, a wide area is dark: a shadow or a picture. */
const DARK = 0.92;
/** A shadow has almost the color of the light. A larger difference is ink. */
const SAME_COLOR = 0.12;

/**
 * The smallest surface over all values that falls with a limited slope: it goes over dark print from paper to paper.
 * `size`: of one pixel, in pixels of the small copy.
 */
function surface({ data, width, height }: Plane, slope: number, size = 1): Float32Array {
  const near = Math.exp((-slope * size) / SMALL);
  const far = Math.exp((-slope * size * Math.SQRT2) / SMALL);
  // With an empty place around the image, so that each pixel has eight neighbors.
  const row = width + 2;
  const v = new Float32Array(row * (height + 2));
  for (let y = 0; y < height; y++) v.set(data.subarray(y * width, (y + 1) * width), (y + 1) * row + 1);
  // One pass from the top left, one from the bottom right.
  for (const step of [1, -1]) {
    const first = step === 1 ? row + 1 : v.length - row - 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0, i = first + y * row * step; x < width; x++, i += step) {
        const above = i - step * row;
        v[i] = Math.max(v[i], v[i - step] * near, v[above] * near, v[above - step] * far, v[above + step] * far);
      }
    }
  }
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++) out.set(v.subarray((y + 1) * row + 1, (y + 1) * row + 1 + width), y * width);
  return out;
}

/** The surface that changes slowly. Half the size is enough for it: the largest value of each 2 x 2 pixels. */
function slowSurface({ data, width, height }: Plane): Float32Array {
  const half = plane(Math.ceil(width / 2), Math.ceil(height / 2));
  for (let y = 0, i = 0; y < height; y++) {
    const row = (y >> 1) * half.width;
    for (let x = 0; x < width; x++, i++) half.data[row + (x >> 1)] = Math.max(half.data[row + (x >> 1)], data[i]);
  }
  const slow = surface(half, SLOW, 2);
  const out = new Float32Array(data.length);
  for (let y = 0, i = 0; y < height; y++) {
    const row = (y >> 1) * half.width;
    for (let x = 0; x < width; x++, i++) out[i] = slow[row + (x >> 1)];
  }
  return out;
}

/** Gives the places in the holes the values around them: from a copy of half the size, which gets its holes filled the same way. */
function fillHoles({ data, width, height }: Plane, hole: Uint8Array): Plane {
  if (width * height < 2 || !hole.includes(1)) return { data, width, height };
  const half = plane(Math.ceil(width / 2), Math.ceil(height / 2));
  const count = new Uint8Array(half.data.length);
  for (let y = 0, i = 0; y < height; y++) {
    const row = (y >> 1) * half.width;
    for (let x = 0; x < width; x++, i++) {
      if (hole[i]) continue;
      half.data[row + (x >> 1)] += data[i];
      count[row + (x >> 1)]++;
    }
  }
  const halfHole = new Uint8Array(count.length);
  for (let i = 0; i < count.length; i++) {
    if (count[i] > 0) half.data[i] /= count[i];
    else halfHole[i] = 1;
  }
  const smooth = boxBlur(fillHoles(half, halfHole), 1).data;
  const out = data.slice();
  for (let y = 0, i = 0; y < height; y++) {
    const row = (y >> 1) * half.width;
    for (let x = 0; x < width; x++, i++) if (hole[i]) out[i] = smooth[row + (x >> 1)];
  }
  return { data: out, width, height };
}

/** A small copy of the page. A place outside of the photo is empty, so it gets the values beside it and not black. `outside`: 1 for these places. */
function smallCopy(page: Pixels): { small: Plane[]; outside: Plane } {
  const small = shrink(page, SMALL);
  const { width, height } = small[0];
  const outside = plane(width, height);
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor(((y + 0.5) * page.height) / height) * page.width;
    for (let x = 0; x < width; x++, i++) if (page.data[(row + Math.floor(((x + 0.5) * page.width) / width)) * 4 + 3] === 0) outside.data[i] = 1;
  }
  if (!outside.data.includes(1)) return { small, outside };
  const wide = extreme(outside, 1, 1);
  return { small: small.map((channel) => fillHoles(channel, new Uint8Array(wide.data))), outside: wide };
}

/**
 * The brightness of empty paper at each place of a small copy of the page, for each color channel.
 *
 * Text and lines are narrow, so the paper beside them tells the light. A wide dark area can be a
 * shadow or a printed picture. A shadow is even and has the color of the paper: there the light is dark.
 * Else it is a picture, and the light comes from the paper around it. findCells() tells the light in a printed cell.
 *
 * `small`: the small copy of the page. `print`: 1 for a printed cell or picture. `colored`: the part of the page with
 * a printed color, 0 to 1. `brighter`: the part in a box that is brighter than the paper.
 */
export function paperLight(page: Pixels): { light: Plane[]; small: Plane[]; print: Plane; colored: number; brighter: number } {
  const { small, outside } = smallCopy(page);
  const { width, height } = small[0];
  const slow = small.map(slowSurface);
  const first = small.map((channel) => {
    const soft = surface(channel, FAST);
    const wide = boxBlur(extreme(extreme(channel, PRINT, 1), PRINT, -1), 1);
    for (let i = 0; i < soft.length; i++) wide.data[i] = Math.min(wide.data[i] + 1, soft[i]);
    return wide;
  });
  // Each value as a part of the light around it, their mean, and the largest of the three.
  const [red, green, blue] = first.map((channel, c) => {
    const parts = new Float32Array(channel.data);
    for (let i = 0; i < parts.length; i++) parts[i] /= slow[c][i];
    return parts;
  });
  const dark = new Float32Array(red.length);
  const most = new Float32Array(red.length);
  for (let i = 0; i < dark.length; i++) {
    dark[i] = (red[i] + green[i] + blue[i]) / 3;
    most[i] = Math.max(red[i], green[i], blue[i]);
  }
  const cells = findCells(small, outside);
  const pictures = plane(width, height);
  for (const area of areas(width, height, (i) => dark[i] < DARK && cells.mask.data[i] === 0)) {
    let color = 0;
    let change = 0;
    for (const i of area) {
      if (cells.paper[i] === 1) continue;
      color += (most[i] - Math.min(red[i], green[i], blue[i])) / dark[i];
      if (i % width < width - 1) change += Math.abs(Math.log(dark[i + 1] / dark[i]));
      if (i + width < dark.length) change += Math.abs(Math.log(dark[i + width] / dark[i]));
    }
    const isShadow = color / area.length < SAME_COLOR && change / area.length < 0.045;
    if (!isShadow) for (const i of area) pictures.data[i] = 1;
  }
  // A bright place in a picture belongs to the picture.
  const closed = pictures.data.includes(1) ? extreme(extreme(pictures, PRINT, 1), PRINT, -1) : pictures;
  const print = new Uint8Array(closed.data);
  for (let i = 0; i < print.length; i++) print[i] = cells.light[0][i] > 0 ? 0 : print[i] || cells.mask.data[i];
  // Without any paper beside the print, the page has no other light than its own.
  if (!print.includes(0)) print.fill(0);
  const light = first.map((channel, c) => {
    const data = new Float32Array(channel.data);
    for (let i = 0; i < data.length; i++) data[i] = cells.light[c][i] || Math.max(1, data[i], cells.paper[i] === 1 ? 0 : slow[c][i] * most[i] * (1 - SAME_COLOR));
    const full = fillHoles({ ...channel, data }, print);
    const smooth = boxBlur(full, 2);
    for (let i = 0; i < data.length; i++) if (cells.sharp[i] === 1) smooth.data[i] = full.data[i];
    return smooth;
  });
  return { light, small, print: cells.mask, colored: cells.colored, brighter: cells.brighter };
}

/** Calls `visit` for each row of the page, with the value of each small plane at each pixel of the row. `step`: only one of so many rows and pixels. */
export function eachRow({ width, height }: Pixels, planes: Plane[], visit: (y: number, rows: Float32Array[]) => void, step = 1) {
  const { width: w, height: h } = planes[0];
  const place = (i: number, size: number, small: number) => Math.min(small - 1, Math.max(0, ((i + 0.5) * small) / size - 0.5));
  const length = Math.ceil(width / step);
  const left = Int32Array.from({ length }, (_, n) => Math.max(0, Math.min(w - 2, Math.floor(place(n * step, width, w)))));
  const part = Float32Array.from({ length }, (_, n) => place(n * step, width, w) - left[n]);
  const rows = planes.map(() => new Float32Array(length));
  const line = new Float32Array(w);
  for (let y = 0; y < height; y += step) {
    const v = place(y, height, h);
    const y0 = Math.max(0, Math.min(h - 2, Math.floor(v)));
    planes.forEach(({ data }, c) => {
      for (let x = 0; x < w; x++) line[x] = data[y0 * w + x] + (data[(y0 + 1) * w + x] - data[y0 * w + x]) * (v - y0);
      const row = rows[c];
      for (let n = 0; n < length; n++) row[n] = line[left[n]] + (line[left[n] + 1] - line[left[n]]) * part[n];
    });
    visit(y, rows);
  }
}
