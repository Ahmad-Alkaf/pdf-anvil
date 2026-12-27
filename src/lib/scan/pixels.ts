// Pixels as a canvas gives them (ImageData), and small filters on one channel.

export interface Pixels {
  /** RGBA, 4 bytes for each pixel. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** One channel, 0 to 255 (or a larger range for sums). */
export interface Plane {
  data: Float32Array;
  width: number;
  height: number;
}

export function plane(width: number, height: number): Plane {
  return { data: new Float32Array(width * height), width, height };
}

/** The three color channels at a smaller size: each new pixel is the mean of the old pixels that it covers. */
export function shrink({ data, width: w, height: h }: Pixels, longSide: number): [Plane, Plane, Plane] {
  const scale = Math.min(1, longSide / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  const out: [Plane, Plane, Plane] = [plane(width, height), plane(width, height), plane(width, height)];
  const [red, green, blue] = out.map((channel) => channel.data);
  const xs = Int32Array.from({ length: width + 1 }, (_, x) => Math.round((x * w) / width));
  for (let y = 0; y < height; y++) {
    const y0 = Math.round((y * h) / height);
    const y1 = Math.round(((y + 1) * h) / height);
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let i = (sy * w + xs[x]) * 4, end = (sy * w + xs[x + 1]) * 4; i < end; i += 4) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
        }
      }
      const n = (y1 - y0) * (xs[x + 1] - xs[x]);
      const at = y * width + x;
      red[at] = r / n;
      green[at] = g / n;
      blue[at] = b / n;
    }
  }
  return out;
}

/** The same as extreme(plane, radius, 1) for a plane of 0 and 1 with few places of 1, but faster. */
export function grow({ data, width, height }: Plane, radius: number): Plane {
  const out = plane(width, height);
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 1) continue;
    const x = i % width;
    const y = (i - x) / width;
    const [left, right] = [Math.max(0, x - radius), Math.min(width - 1, x + radius)];
    for (let row = Math.max(0, y - radius); row <= Math.min(height - 1, y + radius); row++) {
      for (let at = row * width + left; at <= row * width + right; at++) out.data[at] = 1;
    }
  }
  return out;
}

/**
 * The largest (`sign` 1) or smallest (`sign` -1) value in a square around each pixel. The places are in blocks of
 * the window size: a window is the end of one block and the start of the next one (van Herk and Gil-Werman).
 * So the time does not depend on the radius.
 */
export function extreme({ data, width, height }: Plane, radius: number, sign: 1 | -1): Plane {
  const window = 2 * radius + 1;
  const across = new Float32Array(data.length);
  // The row with `radius` empty places at each end.
  const size = width + 2 * radius;
  const line = new Float32Array(size).fill(-Infinity);
  const toEnd = new Float32Array(size);
  const fromStart = new Float32Array(size);
  for (let start = 0; start < data.length; start += width) {
    for (let x = 0; x < width; x++) line[x + radius] = data[start + x] * sign;
    for (let block = 0; block < size; block += window) {
      const end = Math.min(size, block + window) - 1;
      let most = -Infinity;
      for (let i = block; i <= end; i++) {
        if (line[i] > most) most = line[i];
        fromStart[i] = most;
      }
      most = -Infinity;
      for (let i = end; i >= block; i--) {
        if (line[i] > most) most = line[i];
        toEnd[i] = most;
      }
    }
    for (let x = 0; x < width; x++) {
      const a = toEnd[x];
      const b = fromStart[x + 2 * radius];
      across[start + x] = a > b ? a : b;
    }
  }
  // The same from top to bottom, for all columns together: the rows are one after the other in the memory.
  const out = new Float32Array(data.length);
  const ends = new Float32Array((window + 1) * width);
  const begin = new Float32Array(width);
  for (let top = 0; top < height; top += window) {
    ends.fill(-Infinity);
    for (let n = Math.min(window, height - top + radius) - 1; n >= Math.max(0, radius - top); n--) {
      const row = (top + n - radius) * width;
      const at = n * width;
      for (let x = 0; x < width; x++) {
        const value = across[row + x];
        const below = ends[at + width + x];
        ends[at + x] = value > below ? value : below;
      }
    }
    // Above the first row there is nothing.
    for (let n = radius - top - 1; n >= 0; n--) ends.copyWithin(n * width, (n + 1) * width, (n + 2) * width);
    begin.fill(-Infinity);
    for (let y = top; y < Math.min(height, top + window); y++) {
      const next = (y + radius) * width;
      if (y > top && y + radius < height) for (let x = 0; x < width; x++) if (across[next + x] > begin[x]) begin[x] = across[next + x];
      const at = (y - top) * width;
      const to = y * width;
      for (let x = 0; x < width; x++) {
        const a = ends[at + x];
        const b = begin[x];
        out[to + x] = (a > b ? a : b) * sign;
      }
    }
  }
  return { data: out, width, height };
}

/** Mean of a square around each pixel; at the border, of the part inside the image. */
export function boxBlur({ data, width, height }: Plane, radius: number): Plane {
  const across = new Float32Array(data.length);
  for (let y = 0; y < height; y++) {
    const start = y * width;
    let sum = 0;
    for (let x = 0; x < Math.min(radius, width); x++) sum += data[start + x];
    for (let x = 0; x < width; x++) {
      const first = Math.max(0, x - radius);
      const last = Math.min(width - 1, x + radius);
      if (x + radius < width) sum += data[start + last];
      if (x > radius) sum -= data[start + first - 1];
      across[start + x] = sum / (last - first + 1);
    }
  }
  // The same from top to bottom, for all columns together: the rows are one after the other in the memory.
  const out = plane(width, height);
  const sums = new Float64Array(width);
  for (let y = 0; y < Math.min(radius, height); y++) for (let x = 0; x < width; x++) sums[x] += across[y * width + x];
  for (let y = 0; y < height; y++) {
    const [first, last] = [Math.max(0, y - radius), Math.min(height - 1, y + radius)];
    if (y + radius < height) for (let x = 0, i = last * width; x < width; x++) sums[x] += across[i++];
    if (y > radius) for (let x = 0, i = (first - 1) * width; x < width; x++) sums[x] -= across[i++];
    const part = 1 / (last - first + 1);
    for (let x = 0, i = y * width; x < width; x++) out.data[i++] = sums[x] * part;
  }
  return out;
}

/** Steps of quantile() for a value of 1. */
const STEPS = 200;

/** In the square around each pixel, `part` of the values are darker than the result. The values are 0 to about 1. Two rows get the same result. */
export function quantile({ data, width, height }: Plane, radius: number, part: number): Plane {
  const out = plane(width, height);
  const steps = new Uint8Array(data.length);
  for (let i = 0; i < steps.length; i++) steps[i] = Math.min(255, data[i] * STEPS);
  const counts = new Uint16Array(256);
  for (let y = 0; y < height; y += 2) {
    const top = Math.max(0, y - radius) * width;
    const bottom = Math.min(height - 1, y + radius) * width;
    counts.fill(0);
    // The square goes to the right: one column comes in, one goes out. `below`: how many values are less than `level`.
    let total = 0;
    let level = 0;
    let below = 0;
    for (let x = -radius; x < width; x++) {
      if (x + radius < width) {
        for (let i = top + x + radius; i <= bottom + x + radius; i += width) {
          counts[steps[i]]++;
          if (steps[i] < level) below++;
          total++;
        }
      }
      if (x > radius) {
        for (let i = top + x - radius - 1; i <= bottom + x - radius - 1; i += width) {
          counts[steps[i]]--;
          if (steps[i] < level) below--;
          total--;
        }
      }
      if (x < 0) continue;
      const wanted = total * part;
      while (below > wanted) below -= counts[--level];
      while (below + counts[level] <= wanted) below += counts[level++];
      out.data[y * width + x] = (level + 0.5) / STEPS;
    }
    if (y + 1 < height) out.data.copyWithin((y + 1) * width, y * width, (y + 1) * width);
  }
  return out;
}

/** The box around a group of pixels. */
export function boxOf(area: Int32Array, width: number): { left: number; top: number; right: number; bottom: number } {
  let [left, top, right, bottom] = [Infinity, Infinity, 0, 0];
  for (const i of area) {
    const x = i % width;
    const y = (i - x) / width;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
}

/** Groups of pixels that touch each other and for which `belongs` is true. */
export function areas(width: number, height: number, belongs: (i: number) => boolean): Int32Array[] {
  const seen = new Uint8Array(width * height);
  // All groups, one after the other. The last one is also the list of its places that wait for a look at their neighbors.
  const all = new Int32Array(seen.length);
  const out: Int32Array[] = [];
  let end = 0;
  const visit = (i: number) => {
    if (seen[i] || !belongs(i)) return;
    seen[i] = 1;
    all[end++] = i;
  };
  for (let first = 0; first < seen.length; first++) {
    const start = end;
    visit(first);
    for (let n = start; n < end; n++) {
      const i = all[n];
      const x = i % width;
      if (x > 0) visit(i - 1);
      if (x < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i + width < seen.length) visit(i + width);
    }
    if (end > start) out.push(all.subarray(start, end));
  }
  return out;
}
