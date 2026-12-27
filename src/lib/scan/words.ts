// Where is text in a photo? A paper has its text inside. So when there is text beside a shape, the
// shape is only a part of the paper: a colored box, a picture, a note.
import type { Point } from "./geometry";
import { areas, boxOf, extreme, type Plane } from "./pixels";

/** Ink is darker than the paper around it by this part of the bright places of the photo. The grain of a dark table is less. */
const INK = 0.1;
/** An empty place has only smaller differences. */
const EMPTY = 0.05;
const GRAIN = 3;
/** Half the size of an empty place. */
const SPACE = 3;
/** Empty paper is not farther away from a word than this. The grain of stone or wood has no empty place beside it. */
const NEAR = 8;
/** Smaller things are dirt. */
const SMALLEST = 4;
/** A word or a line of text is not thicker than this, and not longer than this part of the photo. A joint of a table is longer. */
const THICK = 7;
const LONGEST = 0.6;

/** The centers of the words and lines of text in a small copy of the photo. `paper`: the same copy without the text. */
export function findWords(small: Plane[], paper: Plane[]): Point[] {
  const { width, height } = small[0];
  const gray = ([r, g, b]: Plane[], i: number) => (r.data[i] + g.data[i] + b.data[i]) / 3;
  const bright = Float32Array.from({ length: Math.ceil((width * height) / 16) }, (_, n) => gray(paper, n * 16)).sort();
  const ink = INK * bright[Math.floor(bright.length * 0.9)];
  const isInk = new Uint8Array(width * height);
  const rough = new Float32Array(width * height);
  for (let i = 0; i < rough.length; i++) {
    const empty = gray(paper, i);
    const difference = empty - gray(small, i);
    if (difference > ink) isInk[i] = 1;
    if (difference > Math.max(GRAIN, EMPTY * empty)) rough[i] = 1;
  }
  const isRough = extreme({ data: rough, width, height }, SPACE, 1).data;
  const isNearEmpty = (x: number, y: number) => {
    for (let v = Math.max(0, y - NEAR); v <= y + NEAR && v < height; v++) {
      for (let u = Math.max(0, x - NEAR); u <= x + NEAR && u < width; u++) if (isRough[v * width + u] === 0) return true;
    }
    return false;
  };
  return areas(width, height, (i) => isInk[i] === 1).flatMap((area) => {
    if (area.length < SMALLEST) return [];
    const { left, top, right, bottom } = boxOf(area, width);
    const long = Math.max(right - left, bottom - top) + 1;
    const center = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const isWord = long < LONGEST * width && area.length < long * THICK && isNearEmpty(Math.round(center.x), Math.round(center.y));
    return isWord ? [center] : [];
  });
}
