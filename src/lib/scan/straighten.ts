// Takes the paper out of the photo as a straight rectangle.
import { type Quad, rectToQuad } from "./geometry";
import type { Pixels } from "./pixels";

/**
 * The rectangle of `width` x `height` pixels that has the four corners (in pixels of the photo) as its
 * corners. A place outside of the photo gets alpha 0.
 */
export function straighten(photo: Pixels, corners: Quad, width: number, height: number): Pixels {
  const { data, width: photoWidth, height: photoHeight } = photo;
  const out = new Uint8ClampedArray(width * height * 4);
  const long = (a: number, b: number) => Math.hypot(corners[a].x - corners[b].x, corners[a].y - corners[b].y);
  // When the page is smaller than the paper in the photo, one pixel is the mean of more than one place.
  const n = Math.max(1, Math.min(3, Math.round(Math.max(long(0, 1) / width, long(3, 2) / width, long(0, 3) / height, long(1, 2) / height))));
  const [a, b, c, d, e, f, g, h] = rectToQuad(width * n, height * n, corners);
  const places = n * n;
  // One function call for each row: the browser makes a function fast that it calls often, and not one long loop.
  const makeRow = (y: number) => {
    for (let x = 0; x < width; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      let inside = 0;
      for (let sy = y * n; sy < (y + 1) * n; sy++) {
        for (let sx = x * n; sx < (x + 1) * n; sx++) {
          const u = sx + 0.5;
          const v = sy + 0.5;
          const w = g * u + h * v + 1;
          const px = (a * u + b * v + c) / w - 0.5;
          const py = (d * u + e * v + f) / w - 0.5;
          if (px < -0.5 || py < -0.5 || px > photoWidth - 0.5 || py > photoHeight - 0.5) continue;
          inside++;
          const x0 = Math.min(Math.max(0, Math.floor(px)), photoWidth - 2);
          const y0 = Math.min(Math.max(0, Math.floor(py)), photoHeight - 2);
          const tx = Math.min(1, Math.max(0, px - x0));
          const ty = Math.min(1, Math.max(0, py - y0));
          const at = (y0 * photoWidth + x0) * 4;
          const below = at + photoWidth * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          red += data[at] * w00 + data[at + 4] * w10 + data[below] * w01 + data[below + 4] * w11;
          green += data[at + 1] * w00 + data[at + 5] * w10 + data[below + 1] * w01 + data[below + 5] * w11;
          blue += data[at + 2] * w00 + data[at + 6] * w10 + data[below + 2] * w01 + data[below + 6] * w11;
        }
      }
      if (inside * 2 < places) continue;
      const to = (y * width + x) * 4;
      out[to] = red / inside;
      out[to + 1] = green / inside;
      out[to + 2] = blue / inside;
      out[to + 3] = 255;
    }
  };
  for (let y = 0; y < height; y++) makeRow(y);
  return { data: out, width, height };
}
