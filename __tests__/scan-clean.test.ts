// The look of a page: white paper without shadows, and nothing of the print lost.
import { describe, expect, it } from "vitest";
import { bestLook, brighten, cleanPage, inkOf, isColorful, measure } from "@/lib/scan/clean";
import { type Pixels, quantile } from "@/lib/scan/pixels";
import { packInk, previewPage, renderPage } from "@/lib/scan/render";
import { box, INK, letter, meanOf, NAVY, paint, PENCIL, photograph, quad, random, RED, type Rgb, text } from "./helpers/scan-photo";

/** The page fills the photo, so that these tests only see the light. */
const lit = (page: Pixels, light: (x: number, y: number) => number = () => 0.8) =>
  photograph([{ page, at: quad(0, 0, page.width, 0, page.width, page.height, 0, page.height) }], { width: page.width, height: page.height, light });
/** A soft shadow over the lower right part. */
const shadow = (x: number, y: number) => 0.85 - 0.4 / (1 + Math.exp((620 - x - y) / 25));

const inkIn = (ink: Uint8Array, width: number, x: number, y: number, w: number, h: number) => {
  let n = 0;
  for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) n += ink[py * width + px];
  return n / (w * h);
};

describe("quantile", () => {
  it("does not see a thin line, and keeps the edge of a block", () => {
    const [width, height] = [40, 30];
    const data = Float32Array.from({ length: width * height }, (_, i) => (i % width === 30 ? 0.3 : i % width < 15 ? 0.8 : 1));
    const at = quantile({ data, width, height }, 4, 1 / 3).data;
    for (const [x, value] of [[0, 0.8], [14, 0.8], [18, 1], [29, 1], [30, 1], [39, 1]]) expect(at[12 * width + x]).toBeCloseTo(value, 1);
  });
});

describe("a clean page", () => {
  it("has white paper, also in a shadow, and dark text", () => {
    const photo = lit(letter(), shadow);
    const page = cleanPage(photo, "gray", measure(photo));
    for (const [x, y] of [[5, 5], [380, 20], [385, 540], [200, 500], [10, 560]]) expect(Math.min(...meanOf(page, x, y, 25, 25))).toBeGreaterThan(248);
    // The strokes of a word in the light and of a word in the shadow.
    for (const [x, y] of [[45, 60], [345, 410]]) expect(meanOf(page, x, y, 30, 50)[0]).toBeLessThan(225);
    expect(page.data.reduce((least, v) => Math.min(least, v), 255)).toBeLessThan(30);
  });

  it("keeps a stamp red, a dark block dark, and a picture even", () => {
    const sky: Rgb = [90, 140, 200];
    const photo = lit(letter(box(280, 480, 60, 60, RED), box(0, 0, 420, 45, NAVY), box(60, 200, 300, 180, sky)), (x) => 0.5 + x / 1200);
    const page = cleanPage(photo, "color", measure(photo));
    const [r, g, b] = meanOf(page, 290, 490, 40, 40);
    expect(r).toBeGreaterThan(150);
    expect(Math.max(g, b)).toBeLessThan(r / 2);
    expect(meanOf(page, 100, 10, 200, 25)[0]).toBeLessThan(70);
    const parts = [[70, 210], [200, 280], [330, 350]].map(([x, y]) => meanOf(page, x, y, 20, 20)[2]);
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThan(40);
  });

  it("keeps pencil in each look", () => {
    const photo = lit(letter(text(60, 490, 120, 60, PENCIL)), shadow);
    const measured = measure(photo);
    for (const look of ["color", "gray"] as const) expect(meanOf(cleanPage(photo, look, measured), 60, 490, 120, 60)[0]).toBeLessThan(246);
    expect(inkIn(inkOf(photo, measured), 420, 60, 490, 120, 60)).toBeGreaterThan(0.08);
  });

  it("keeps the palest part of a pencil line in black and white, and does not make the letters fat", () => {
    const line = (x: number, y: number): Rgb | null => {
      const v = 210 + 21 * Math.sin(x / 10);
      return y >= 490 && y < 493 && x >= 60 && x < 360 ? [v, v, v] : null;
    };
    const photo = lit(letter(line));
    const ink = inkOf(photo, measure(photo));
    expect(inkIn(ink, 420, 60, 491, 300, 1)).toBeGreaterThan(0.95);
    const strokes = inkIn(letter().data.filter((_, i) => i % 4 === 0).map((v) => (v < 100 ? 1 : 0)) as unknown as Uint8Array, 420, 45, 60, 330, 400);
    expect(inkIn(ink, 420, 45, 60, 330, 400) / strokes).toBeGreaterThan(0.85);
    expect(inkIn(ink, 420, 45, 60, 330, 400) / strokes).toBeLessThan(1.15);
  });

  it("has no specks in black and white on a photo from a dark room, but each small dot", () => {
    const [width, height] = [840, 1188];
    const dots = [...Array(20).keys()].map((i) => box(60 + i * 36, 900, 4, 4, INK));
    const page = paint(width, height, [246, 245, 242], text(90, 120, 660, 600), ...dots);
    // Grain of a phone: strong, and wider than one pixel.
    const next = random(3);
    const normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
    const grain = Float32Array.from({ length: (width * height) / 4 }, () => 5 * normal());
    for (let i = 0; i < width * height; i++) {
      const more = grain[((i / width) >> 1) * (width / 2) + ((i % width) >> 1)];
      for (let c = 0; c < 3; c++) page.data[i * 4 + c] = page.data[i * 4 + c] * 0.4 + more;
    }
    const ink = inkOf(page, measure(page));
    expect(inkIn(ink, width, 20, 950, 800, 220)).toBeLessThan(0.001);
    for (let i = 0; i < 20; i++) expect(inkIn(ink, width, 60 + i * 36, 900, 4, 4)).toBeGreaterThan(0.7);
  });

  it("keeps white text on a dark block in black and white, and has no ink on empty paper", () => {
    const photo = lit(letter(box(0, 0, 420, 50, NAVY), text(40, 15, 200, 21, [250, 250, 250])), shadow);
    const ink = inkOf(photo, measure(photo));
    expect(inkIn(ink, 420, 300, 10, 100, 30)).toBeGreaterThan(0.95);
    expect(inkIn(ink, 420, 40, 15, 200, 21)).toBeLessThan(0.93);
    expect(inkIn(ink, 420, 10, 480, 400, 100)).toBeLessThan(0.001);
  });

  it("has a tone between black and white as dots", () => {
    const photo = lit(letter(box(0, 470, 420, 124, [150, 175, 120])));
    const share = inkIn(inkOf(photo, measure(photo)), 420, 100, 500, 200, 60);
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.9);
  });

  it("is only brighter as a photo", () => {
    const page = brighten(lit(letter(box(280, 480, 60, 60, RED)), () => 0.5));
    expect(meanOf(page, 5, 5, 30, 30)[0]).toBeGreaterThan(225);
  });
});

describe("the best look", () => {
  const best = (photo: Pixels) => bestLook(photo, measure(photo));

  it("is gray without colors, color with a small stamp, and the photo for a picture", () => {
    expect(best(lit(letter(), shadow))).toBe("gray");
    expect(best(lit(letter(box(300, 500, 20, 20, RED)), shadow))).toBe("color");
    const picture = paint(400, 300, [60, 90, 40], (x, y) => ((x >> 4) + (y >> 4)) % 3 ? null : [130, 120, 60], box(0, 0, 400, 60, [120, 160, 210]));
    expect(best(lit(picture))).toBe("photo");
  });

  it("keeps the pattern of a card, but a small sheet with the same proportions gets clean", () => {
    const corners = (page: Pixels) => quad(0, 0, page.width, 0, page.width, page.height, 0, page.height);
    const card = lit(paint(428, 270, [190, 215, 205], (x) => (x > 200 ? [230, 200, 175] : null), text(200, 60, 180, 100)));
    const sheet = lit(paint(270, 428, [245, 245, 242], text(20, 40, 220, 300)));
    expect(isColorful(card, measure(card))).toBe(true);
    expect(isColorful(sheet, measure(sheet))).toBe(false);
    expect(previewPage(card, corners(card), null, { full: false, trim: true })).toMatchObject({ best: "photo", colorful: true });
    expect(previewPage(sheet, corners(sheet), null, { full: false, trim: true })).toMatchObject({ best: "gray", colorful: false });
    // The look of the user wins.
    expect(previewPage(card, corners(card), "bw", { full: false, trim: true }).ink).toBeDefined();
  });
});

describe("renderPage", () => {
  const photo = lit(letter());
  const corners = quad(0, 0, 420, 0, 420, 594, 0, 594);
  const job = { corners, width: 210, height: 297, round: false, trim: true };

  it("has at most 200 dots for each inch, and no more dots than the photo has", () => {
    expect(renderPage(photo, { ...job, look: "gray", width: 21, height: 29.7 })).toMatchObject({ width: 165, height: 234 });
    expect(renderPage(photo, { ...job, look: "gray" })).toMatchObject({ width: 420, height: 594 });
    // Black and white: two times as many, so that the letters are smooth.
    expect(renderPage(photo, { ...job, look: "bw" })).toMatchObject({ width: 840, height: 1188 });
  });

  it("leaves out the line at the edge of a paper, but nothing inside the corners of the user", () => {
    const framed = paint(420, 594, [245, 245, 242], (x, y) => (x < 1 || y < 1 || x > 418 || y > 592 ? [20, 20, 20] : null));
    const edge = (trim: boolean) => meanOf(renderPage(framed, { ...job, look: "photo", trim }).pixels!, 100, 0, 200, 1)[0];
    expect(edge(true)).toBeGreaterThan(200);
    expect(edge(false)).toBeLessThan(60);
  });

  it("has no table at the round corners of a card", () => {
    const { pixels } = renderPage(paint(400, 252, [120, 40, 30]), { ...job, corners: quad(0, 0, 400, 0, 400, 252, 0, 252), look: "photo", width: 85.6, height: 53.98, round: true });
    expect(meanOf(pixels!, 0, 0, 2, 2)[1]).toBe(255);
    expect(meanOf(pixels!, 200, 120, 2, 2)[1]).toBeLessThan(200);
  });

  it("packs black and white in one bit for each dot", () => {
    expect([...packInk(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0]), 10, 2)]).toEqual([0b01111110, 0b01111111, 0b11001111, 0b11111111]);
  });

  it("does not use one color for all: ink stays ink", () => {
    expect(meanOf(renderPage(photo, { ...job, look: "color" }).pixels!, 45, 60, 100, 100)[0]).toBeLessThan(245);
    expect(INK[0]).toBeLessThan(60);
  });
});
