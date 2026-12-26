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

/** The largest (`sign` 1) or smallest (`sign` -1) value in a square around each pixel. */
export function extreme({ data, width, height }: Plane, radius: number, sign: 1 | -1): Plane {
  const window = 2 * radius + 1;
  const pass = (from: Float32Array, to: Float32Array, lines: number, length: number, lineStep: number, step: number) => {
    // The line with `radius` empty places at each end, in blocks of the window size: a window is the end
    // of one block and the start of the next one (van Herk and Gil-Werman). So the time does not depend on the radius.
    const size = length + 2 * radius;
    const line = new Float32Array(size).fill(-Infinity);
    const toEnd = new Float32Array(size);
    const fromStart = new Float32Array(size);
    for (let n = 0; n < lines; n++) {
      const start = n * lineStep;
      for (let i = 0; i < length; i++) line[i + radius] = from[start + i * step] * sign;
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
      for (let i = 0; i < length; i++) {
        const a = toEnd[i];
        const b = fromStart[i + 2 * radius];
        to[start + i * step] = (a > b ? a : b) * sign;
      }
    }
  };
  const across = new Float32Array(data.length);
  const both = new Float32Array(data.length);
  pass(data, across, height, width, width, 1);
  pass(across, both, width, height, 1, width);
  return { data: both, width, height };
}

/** Mean of a square around each pixel; at the border, of the part inside the image. */
export function boxBlur({ data, width, height }: Plane, radius: number): Plane {
  const pass = (from: Float32Array, to: Float32Array, lines: number, length: number, lineStep: number, step: number) => {
    for (let line = 0; line < lines; line++) {
      const start = line * lineStep;
      let sum = 0;
      let n = 0;
      for (let i = 0; i < Math.min(radius, length); i++, n++) sum += from[start + i * step];
      for (let i = 0; i < length; i++) {
        if (i + radius < length) {
          sum += from[start + (i + radius) * step];
          n++;
        }
        if (i - radius - 1 >= 0) {
          sum -= from[start + (i - radius - 1) * step];
          n--;
        }
        to[start + i * step] = sum / n;
      }
    }
  };
  const across = new Float32Array(data.length);
  const both = new Float32Array(data.length);
  pass(data, across, height, width, width, 1);
  pass(across, both, width, height, 1, width);
  return { data: both, width, height };
}

/** Steps of quantile() for a value of 1. */
const STEPS = 200;

/** In the square around each pixel, `part` of the values are darker than the result. The values are 0 to about 1. */
export function quantile({ data, width, height }: Plane, radius: number, part: number): Plane {
  const out = plane(width, height);
  const steps = Uint8Array.from(data, (v) => Math.min(255, v * STEPS));
  const counts = new Uint16Array(256);
  for (let y = 0; y < height; y++) {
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
  }
  return out;
}
