// The page on the top of a pile of paper, and pages with lines that only look like the edge of a second sheet.
import { describe, expect, it } from "vitest";
import { findPaper } from "@/lib/scan/find-paper";
import { mapQuad, type Quad } from "@/lib/scan/geometry";
import type { Pixels } from "@/lib/scan/pixels";
import { box, distanceOf, INK, letter, NAVY, paint, photograph, pile, quad, random, type Rgb } from "./helpers/scan-photo";

const TOP = quad(170, 180, 720, 170, 740, 960, 160, 970);
const LINE: Rgb = [120, 120, 128];
const moved = (x: number, y: number, at: Quad = TOP) => mapQuad(at, (p) => ({ x: p.x + x, y: p.y + y }));
const turnedBy = (angle: number, x: number, y: number) =>
  mapQuad(TOP, (p) => ({ x: x + 450 + (p.x - 450) * Math.cos(angle) - (p.y - 570) * Math.sin(angle), y: y + 570 + (p.x - 450) * Math.sin(angle) + (p.y - 570) * Math.cos(angle) }));
const blank = paint(420, 594, [246, 245, 242]);
const find = (photo: Pixels) => {
  const found = findPaper(photo)!;
  return { off: distanceOf(found.corners, TOP, photo), sure: found.sure };
};

describe("a pile of paper", () => {
  it.each<[string, Quad[]]>([
    ["on the right", [moved(35, 6)]],
    ["below and on the right", [moved(40, 30)]],
    ["below and on the left", [moved(-30, 35)]],
    ["above, and turned", [turnedBy(0.04, -30, -50)]],
    ["in steps, three sheets", [moved(60, 28), moved(30, 14)]],
    ["in steps, four sheets", [moved(75, 45), moved(50, 30), moved(25, 15)]],
    ["on each side, so that one sheet after the other goes away", [turnedBy(-0.02, -18, 45), turnedBy(-0.03, -39, 40), turnedBy(-0.03, 60, -58)]],
  ])("takes the top page with no question when the other sheets look out %s", (_, below) => {
    const { off, sure } = find(pile([...below.map((at) => ({ page: letter(), at })), { page: letter(), at: TOP }]));
    expect(off).toBeLessThan(0.01);
    expect(sure).toBe(true);
  });

  it("asks when it sees a second sheet, but no page that is complete", () => {
    expect(find(pile([{ page: blank, at: moved(40, 40) }, { page: blank, at: moved(-40, -40) }, { page: letter(), at: TOP }])).sure).toBe(false);
  });

  it("asks when a printed line of the page can be its edge, and no edge has a step", () => {
    const ruled = paint(420, 594, [246, 245, 242], (_, y) => (y % 92 < 1 ? LINE : null));
    const below = [turnedBy(-0.03, -9, -4), turnedBy(-0.05, -20, -58), turnedBy(0, 58, 22)];
    expect(find(pile([...below.map((at) => ({ page: letter(), at })), { page: ruled, at: TOP }])).sure).toBe(false);
  });
});

describe("one page alone", () => {
  const rows = (x: number, y: number) => (y % 27 < 1 ? LINE : null);
  const grid = (x: number, y: number) => (y % 27 < 1 || x % 27 < 1 ? LINE : null);
  it.each([
    ["a line across the page near its edge", letter(box(0, 40, 420, 2, INK))],
    ["a frame", letter(box(16, 16, 388, 2, INK), box(16, 576, 388, 2, INK), box(16, 16, 2, 562, INK), box(402, 16, 2, 562, INK))],
    ["ruled lines", paint(420, 594, [246, 245, 242], rows)],
    ["squares", paint(420, 594, [246, 245, 242], grid)],
    ["a part to tear off, with a dark border", letter(box(0, 500, 420, 3, NAVY))],
    ["a dark head", letter(box(0, 0, 420, 45, NAVY))],
  ])("keeps its edge with %s", (_, page) => {
    for (const table of [[70, 52, 40], [205, 203, 200]] as const) expect(find(photograph([{ page, at: TOP }], { table })).off).toBeLessThan(0.01);
  });

  it("keeps its edge when the grain looks like a step at the end of a printed line", () => {
    const page = paint(420, 594, [246, 245, 242], (_, y) => (y % 14 < 1 ? [117, 117, 125] : null));
    const grain = random(216);
    const { off, sure } = find(photograph([{ page, at: TOP }], { table: [228, 226, 223], light: () => 0.8 + (grain() - 0.5) * 0.078 }));
    expect(off).toBeLessThan(0.02);
    expect(sure).toBe(true);
  });
});
