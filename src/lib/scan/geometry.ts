// Points, four-corner shapes, and the perspective of a flat paper.

export interface Point {
  x: number;
  y: number;
}

/** Four corners in reading order of the page: top left, top right, bottom right, bottom left. */
export type Quad = readonly [Point, Point, Point, Point];

export const FULL_PHOTO: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export const mapQuad = (quad: Quad, fn: (point: Point, index: number) => Point): Quad =>
  [fn(quad[0], 0), fn(quad[1], 1), fn(quad[2], 2), fn(quad[3], 3)] as const;

export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

const cross = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

/** True for a shape that a flat paper can have in a photo: each corner turns the same way (clockwise on the screen). */
export function isConvex(quad: Quad): boolean {
  return quad.every((_, i) => cross(quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]) > 0);
}

/** True when the point is in the shape, or at most `margin` outside of it. */
export function isInside(point: Point, quad: Quad, margin = 0): boolean {
  return quad.every((a, i) => {
    const b = quad[(i + 1) % 4];
    return cross(a, b, point) >= -margin * Math.hypot(b.x - a.x, b.y - a.y);
  });
}

export function quadArea(quad: Quad): number {
  return quad.reduce((sum, p, i) => sum + p.x * quad[(i + 1) % 4].y - quad[(i + 1) % 4].x * p.y, 0) / 2;
}

/** The corners in reading order, for corners in any order: clockwise, from the one nearest to the top left. */
export function inReadingOrder(points: readonly Point[]): Quad {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  const round = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  const first = round.reduce((best, p, i) => (p.x + p.y < round[best].x + round[best].y ? i : best), 0);
  return [0, 1, 2, 3].map((i) => round[(first + i) % 4]) as unknown as Quad;
}

/** A 3 x 3 perspective matrix, row by row; the last value is 1. */
export type Perspective = readonly [number, number, number, number, number, number, number, number];

/** The perspective that puts the rectangle (0, 0) to (width, height) on the four corners. */
export function rectToQuad(width: number, height: number, quad: Quad): Perspective {
  const [p0, p1, p2, p3] = quad;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  return [
    (p1.x - p0.x + g * p1.x) / width,
    (p3.x - p0.x + h * p3.x) / height,
    p0.x,
    (p1.y - p0.y + g * p1.y) / width,
    (p3.y - p0.y + h * p3.y) / height,
    p0.y,
    g / width,
    h / height,
  ];
}

/**
 * Width divided by height of the real paper. `quad` is in pixels of the photo.
 *
 * A photo shows a tilted paper shorter than it is. When both pairs of opposite edges
 * run together, the vanishing points give the focal length of the camera and the true proportions
 * (Zhang and He, "Whiteboard scanning and image enhancement"). This needs the center of the
 * photo, so a photo that was cut before can be a little wrong. With almost no perspective the
 * focal length is not stable: then the usual one of a phone is used.
 */
export function paperRatio(quad: Quad, photoWidth: number, photoHeight: number): number {
  const [m1, m2, m3, m4] = [quad[0], quad[1], quad[3], quad[2]].map((p) => [p.x - photoWidth / 2, p.y - photoHeight / 2, 1]);
  const lengths = (distance(quad[0], quad[1]) + distance(quad[3], quad[2])) / (distance(quad[0], quad[3]) + distance(quad[1], quad[2]));
  const det = (a: number[], b: number[], c: number[]) =>
    a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const k2 = det(m1, m4, m3) / det(m2, m4, m3);
  const k3 = det(m1, m4, m2) / det(m3, m4, m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  const size = Math.max(photoWidth, photoHeight);
  let focal2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  // A phone camera has a focal length of 0.6 to 3 times the long side of its photo. Outside of that, use 0.8.
  if (!(focal2 > (0.6 * size) ** 2 && focal2 < (3 * size) ** 2)) focal2 = (0.8 * size) ** 2;
  const length = (n: number[]) => Math.sqrt((n[0] ** 2 + n[1] ** 2) / focal2 + n[2] ** 2);
  const ratio = length(n2) / length(n3);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : lengths;
}

/** The corners of the same paper after a number of quarter turns to the right. */
export const turned = (quad: Quad, turns: number): Quad => mapQuad(quad, (_, i) => quad[(((i - turns) % 4) + 4) % 4]);
