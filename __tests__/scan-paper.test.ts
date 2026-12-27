// Finds the paper in a photo, and gets the page out of it.
import { describe, expect, it } from "vitest";
import { findPaper } from "@/lib/scan/find-paper";
import { FULL_PHOTO, inReadingOrder, isConvex, mapQuad, paperRatio, type Quad, turned } from "@/lib/scan/geometry";
import { straighten } from "@/lib/scan/straighten";
import { box, distanceOf, INK, letter, meanOf, NAVY, paint, photograph, quad, RED } from "./helpers/scan-photo";

const TILTED = quad(170, 180, 720, 140, 800, 1010, 110, 1060);

describe("corners", () => {
  it("come in reading order, and turn with the page", () => {
    const [a, b, c, d] = TILTED;
    expect(inReadingOrder([c, a, d, b])).toEqual(TILTED);
    expect(turned(TILTED, 1)).toEqual([d, a, b, c]);
    expect(turned(turned(TILTED, 3), 1)).toEqual(TILTED);
    expect(turned(TILTED, 5)).toEqual(turned(TILTED, 1));
  });

  it("make a page only when no two sides cross and no corner is inside", () => {
    const [a, b, c, d] = TILTED;
    expect(isConvex(TILTED)).toBe(true);
    expect(isConvex([a, c, b, d])).toBe(false);
    expect(isConvex([a, b, { x: 300, y: 400 }, d])).toBe(false);
  });

  it("give the proportions of the real paper", () => {
    // A camera with a focal length of 1000 looks at a tilted A4 paper from its center.
    const tilt = 0.6;
    const project = (x: number, y: number) => {
      const z = 900 - y * Math.sin(tilt);
      return { x: 450 + (1000 * x) / z, y: 600 + (1000 * y * Math.cos(tilt)) / z };
    };
    const seen: Quad = [project(-105, -148.5), project(105, -148.5), project(105, 148.5), project(-105, 148.5)];
    expect(paperRatio(seen, 900, 1200)).toBeGreaterThan(0.69);
    expect(paperRatio(seen, 900, 1200)).toBeLessThan(0.725);
    expect(paperRatio(quad(100, 100, 500, 100, 500, 900, 100, 900), 900, 1200)).toBeCloseTo(0.5, 2);
  });
});

describe("findPaper", () => {
  const shoot = (page = letter(), at = TILTED, more = {}) => photograph([{ page, at }], more);

  it.each([
    ["on a dark table", {}],
    ["on a white table", { table: [205, 203, 200] as const }],
    ["with the shadow of a hand", { light: (x: number, y: number) => (x + y < 1000 ? 0.45 : 0.85) }],
    ["with light from one side", { light: (x: number) => 0.4 + x / 1800 }],
  ])("finds a paper %s", (_, more) => {
    const photo = shoot(letter(), TILTED, more);
    const found = findPaper(photo)!;
    expect(distanceOf(found.corners, TILTED, photo)).toBeLessThan(0.02);
    expect(found.sure).toBe(true);
  });

  it("does not stop at a printed frame", () => {
    const frame = [box(25, 25, 370, 3, INK), box(25, 566, 370, 3, INK), box(25, 25, 3, 544, INK), box(392, 25, 3, 544, INK)];
    const photo = shoot(letter(...frame));
    expect(distanceOf(findPaper(photo)!.corners, TILTED, photo)).toBeLessThan(0.02);
  });

  it("is never sure when a part of the paper would be cut", () => {
    // A dark head on a dark table: the white part of the paper looks like the paper.
    const photo = shoot(letter(box(0, 0, 420, 60, NAVY)), TILTED, { table: [30, 45, 80] });
    const found = findPaper(photo);
    if (found && distanceOf(found.corners, TILTED, photo) > 0.02) expect(found.sure).toBe(false);
  });

  it("keeps a narrow head that has almost the color of the table, and asks", () => {
    const photo = shoot(letter(box(0, 0, 420, 22, NAVY)), TILTED, { table: [30, 45, 80] });
    const found = findPaper(photo)!;
    expect(distanceOf(found.corners, TILTED, photo)).toBeLessThan(0.02);
    expect(found.sure).toBe(false);
  });

  it("does not take a plank of the table for a part of the paper", () => {
    // Lines beside the paper that go on to the left and to the right of it.
    const [a, b] = TILTED;
    const dark = (x: number, y: number) => Math.abs(y - a.y + 40 - ((b.y - a.y) / (b.x - a.x)) * (x - a.x)) < 5;
    const photo = shoot(letter(), TILTED, { light: (x: number, y: number) => (dark(x, y) ? 0.4 : 0.85) });
    const found = findPaper(photo)!;
    expect(distanceOf(found.corners, TILTED, photo)).toBeLessThan(0.02);
    expect(found.sure).toBe(true);
  });

  it("is not sure of a portrait on a card, where the edge of the card goes on", () => {
    // White on white: only the left edge of the card is visible, at x = 300, and the portrait beside it.
    const portrait = { page: paint(200, 260, [120, 120, 120]), at: quad(330, 400, 550, 400, 550, 680, 330, 680) };
    const photo = photograph([portrait], { table: [220, 220, 220], light: (x: number) => (x < 300 ? 1 : 0.75) });
    expect(findPaper(photo)!.sure).toBe(false);
  });

  it("is sure of a paper that lies along a weak line of the table", () => {
    const [, b, c] = TILTED;
    const photo = shoot(letter(), TILTED, { light: (x: number, y: number) => (x < b.x + ((c.x - b.x) / (c.y - b.y)) * (y - b.y) ? 0.85 : 0.7) });
    expect(findPaper(photo)!.sure).toBe(true);
  });

  it("finds a paper that goes to the borders of the photo", () => {
    const at = quad(60, 120, 860, 110, 899, 1199, 0, 1199);
    const found = findPaper(shoot(letter(), at))!;
    expect(found.corners[0].x * 900).toBeCloseTo(60, -1.3);
    expect(found.corners[1].y * 1200).toBeCloseTo(110, -1.3);
  });

  it("says that there is no paper", () => {
    expect(findPaper(photograph([], {}))).toBeNull();
    expect(findPaper(photograph([], { light: (x, y) => 0.5 + (x + y) / 5000 }))).toBeNull();
  });
});

describe("straighten", () => {
  it("puts each corner of the paper on a corner of the page", () => {
    const corner = (x: number, y: number, color = RED) => box(x, y, 60, 60, color);
    const photo = photograph([{ page: letter(corner(0, 0), corner(360, 534, NAVY)), at: TILTED }], { light: () => 1 });
    const page = straighten(photo, TILTED, 420, 594);
    expect(meanOf(page, 10, 10, 40, 40)[0]).toBeGreaterThan(180);
    expect(meanOf(page, 10, 10, 40, 40)[2]).toBeLessThan(70);
    expect(meanOf(page, 370, 544, 40, 40)[0]).toBeLessThan(50);
    // The same page on its side.
    const side = straighten(photo, turned(TILTED, 1), 594, 420);
    expect(meanOf(side, 544, 10, 40, 40)[0]).toBeGreaterThan(180);
  });

  it("marks the places outside of the photo", () => {
    const photo = paint(100, 100, [90, 90, 90]);
    const page = straighten(photo, mapQuad(FULL_PHOTO, ({ x, y }) => ({ x: x * 120 - 20, y: y * 100 })), 120, 100);
    expect(page.data[3]).toBe(0);
    expect(page.data[(50 * 120 + 60) * 4 + 3]).toBe(255);
  });
});
