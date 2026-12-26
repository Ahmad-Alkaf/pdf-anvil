// Measures the light on a page: how bright empty paper is at each place of the photo.
import { boxBlur, extreme, type Pixels, type Plane, plane, shrink } from "./pixels";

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

/** The logarithm of each value, with an empty place around the image, so that each pixel has eight neighbors. */
function logarithm({ data, width, height }: Plane): Plane {
  const out = plane(width + 2, height + 2);
  out.data.fill(-Infinity);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out.data[(y + 1) * out.width + x + 1] = Math.log(data[y * width + x] + 1);
  }
  return out;
}

/** The smallest surface over all values that falls with a limited slope: it goes over dark print from paper to paper. */
function surface(logs: Plane, slope: number): Plane {
  const near = slope / SMALL;
  const far = near * Math.SQRT2;
  const v = logs.data.slice();
  const row = logs.width;
  // One pass from the top left, one from the bottom right.
  for (const step of [1, -1]) {
    for (let n = 0, i = step === 1 ? 0 : v.length - 1; n < v.length; n++, i += step) {
      let most = v[i];
      if (most === -Infinity) continue;
      const above = i - step * row;
      if (v[i - step] - near > most) most = v[i - step] - near;
      if (v[above] - near > most) most = v[above] - near;
      if (v[above - step] - far > most) most = v[above - step] - far;
      if (v[above + step] - far > most) most = v[above + step] - far;
      v[i] = most;
    }
  }
  const out = plane(row - 2, logs.height - 2);
  const { width, height } = out;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out.data[y * width + x] = Math.exp(v[(y + 1) * row + x + 1]);
  }
  return out;
}

/** Groups of pixels that touch each other and for which `belongs` is true. */
function areas(width: number, height: number, belongs: (i: number) => boolean): number[][] {
  const seen = new Uint8Array(width * height);
  const out: number[][] = [];
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || !belongs(start)) continue;
    seen[start] = 1;
    const area = [start];
    for (let n = 0; n < area.length; n++) {
      const i = area[n];
      const x = i % width;
      for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (next < 0 || next >= seen.length || seen[next] || !belongs(next)) continue;
        seen[next] = 1;
        area.push(next);
      }
    }
    out.push(area);
  }
  return out;
}

/** Gives the places in the holes the values around them: from a copy of half the size, which gets its holes filled the same way. */
function fillHoles({ data, width, height }: Plane, hole: Uint8Array): Plane {
  if (width * height < 2 || !hole.includes(1)) return { data, width, height };
  const half = plane(Math.ceil(width / 2), Math.ceil(height / 2));
  const halfHole = new Uint8Array(half.data.length);
  for (let y = 0; y < half.height; y++) {
    for (let x = 0; x < half.width; x++) {
      let sum = 0;
      let n = 0;
      for (const i of [y * 2 * width + x * 2, (y * 2 + 1) * width + x * 2]) {
        for (let at = i; at < i + 2 && at < data.length && at < (Math.floor(i / width) + 1) * width; at++) {
          if (hole[at]) continue;
          sum += data[at];
          n++;
        }
      }
      half.data[y * half.width + x] = n > 0 ? sum / n : 0;
      halfHole[y * half.width + x] = n > 0 ? 0 : 1;
    }
  }
  const smooth = boxBlur(fillHoles(half, halfHole), 1).data;
  return { data: data.map((v, i) => (hole[i] ? smooth[Math.floor(i / width / 2) * half.width + ((i % width) >> 1)] : v)), width, height };
}

/**
 * The brightness of empty paper at each place of a small copy of the page, for each color channel.
 *
 * Text and lines are narrow, so the paper beside them tells the light. A wide dark area can be a
 * shadow or a printed picture. A shadow is even and has the color of the paper: there the light is dark.
 * Else it is a picture, and the light comes from the paper around it.
 *
 * `small`: the small copy of the page. `pictures`: the part of the page that is a picture, 0 to 1.
 */
export function paperLight(page: Pixels): { light: Plane[]; small: Plane[]; pictures: number } {
  const small = shrink(page, SMALL);
  const { width, height } = small[0];
  const logs = small.map(logarithm);
  const slow = logs.map((channel) => surface(channel, SLOW).data);
  const first = small.map((channel, c) => {
    const soft = surface(logs[c], FAST).data;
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
  const pictures = plane(width, height);
  for (const area of areas(width, height, (i) => dark[i] < DARK)) {
    let color = 0;
    let change = 0;
    for (const i of area) {
      color += (most[i] - Math.min(red[i], green[i], blue[i])) / dark[i];
      if (i % width < width - 1) change += Math.abs(Math.log(dark[i + 1] / dark[i]));
      if (i + width < dark.length) change += Math.abs(Math.log(dark[i + width] / dark[i]));
    }
    const isShadow = color / area.length < SAME_COLOR && change / area.length < 0.045;
    if (!isShadow) for (const i of area) pictures.data[i] = 1;
  }
  // A bright place in a picture belongs to the picture.
  const picture = Uint8Array.from(extreme(extreme(pictures, PRINT, 1), PRINT, -1).data);
  const light = first.map((channel, c) => {
    const data = new Float32Array(channel.data);
    for (let i = 0; i < data.length; i++) data[i] = Math.max(1, data[i], slow[c][i] * most[i] * (1 - SAME_COLOR));
    return boxBlur(fillHoles({ ...channel, data }, picture), 2);
  });
  return { light, small, pictures: picture.reduce((sum, v) => sum + v, 0) / picture.length };
}

/** Calls `visit` for each row of the page (or for one of `step` rows), with the value of each small plane at each pixel of the row. */
export function eachRow({ width, height }: Pixels, planes: Plane[], visit: (y: number, rows: Float32Array[]) => void, step = 1) {
  const { width: w, height: h } = planes[0];
  const place = (i: number, size: number, small: number) => Math.min(small - 1, Math.max(0, ((i + 0.5) * small) / size - 0.5));
  const left = Int32Array.from({ length: width }, (_, x) => Math.max(0, Math.min(w - 2, Math.floor(place(x, width, w)))));
  const part = Float32Array.from({ length: width }, (_, x) => place(x, width, w) - left[x]);
  const rows = planes.map(() => new Float32Array(width));
  const line = new Float32Array(w);
  for (let y = 0; y < height; y += step) {
    const v = place(y, height, h);
    const y0 = Math.max(0, Math.min(h - 2, Math.floor(v)));
    planes.forEach(({ data }, c) => {
      for (let x = 0; x < w; x++) line[x] = data[y0 * w + x] + (data[(y0 + 1) * w + x] - data[y0 * w + x]) * (v - y0);
      const row = rows[c];
      for (let x = 0; x < width; x++) row[x] = line[left[x]] + (line[left[x] + 1] - line[left[x]]) * part[x];
    });
    visit(y, rows);
  }
}
