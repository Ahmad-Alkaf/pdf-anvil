// The fast filters give the same values as the simple way: look at each pixel of the square.
import { describe, expect, it } from "vitest";
import { boxBlur, extreme, grow, type Plane } from "@/lib/scan/pixels";
import { random } from "./helpers/scan-photo";

const squares = ({ data, width, height }: Plane, radius: number, value: (square: number[]) => number) =>
  Array.from(data, (_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)];
    const square: number[] = [];
    for (let v = Math.max(0, y - radius); v <= Math.min(height - 1, y + radius); v++) {
      for (let u = Math.max(0, x - radius); u <= Math.min(width - 1, x + radius); u++) square.push(data[v * width + u]);
    }
    return value(square);
  });

describe.each([[1, 1], [2, 9], [13, 4], [23, 31]])("a picture of %i x %i", (width, height) => {
  const next = random(width * 100 + height);
  const picture: Plane = { data: Float32Array.from({ length: width * height }, () => next() - 0.5), width, height };

  it.each([1, 2, 5, 12])("has the correct values in a square with radius %i", (radius) => {
    expect(Array.from(extreme(picture, radius, 1).data)).toEqual(squares(picture, radius, (square) => Math.max(...square)));
    expect(Array.from(extreme(picture, radius, -1).data)).toEqual(squares(picture, radius, (square) => Math.min(...square)));
    const marks = { ...picture, data: picture.data.map((v) => (v > 0.4 ? 1 : 0)) };
    expect(Array.from(grow(marks, radius).data)).toEqual(squares(marks, radius, (square) => Math.max(...square)));
    const mean = squares(picture, radius, (square) => square.reduce((sum, v) => sum + v, 0) / square.length);
    boxBlur(picture, radius).data.forEach((v, i) => expect(v).toBeCloseTo(mean[i], 5));
  });
});
