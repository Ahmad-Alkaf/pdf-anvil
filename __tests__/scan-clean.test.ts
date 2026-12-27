// The look of a page: white paper without shadows, and nothing of the print lost.
import { describe, expect, it } from "vitest";
import { isPlasticCard } from "@/lib/scan/card";
import { bestLook, brighten, cleanPage, inkOf, measure } from "@/lib/scan/clean";
import { type Pixels, quantile } from "@/lib/scan/pixels";
import { packInk, previewPage, renderPage, usefulScale } from "@/lib/scan/render";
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

const brightnessOf = ([r, g, b]: Rgb) => (r + g + b) / 3;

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

  it.each([["in even light", () => 0.8], ["under the soft shadow of a hand", shadow]])("keeps the pale cells of a table %s", (_, light) => {
    const cells: [string, Rgb, number][] = [["green", [214, 236, 208], 90], ["pink", [250, 214, 214], 170], ["blue", [205, 226, 248], 250], ["gray", [212, 212, 212], 330]];
    const page = paint(420, 594, [246, 245, 242], ...cells.map(([, color, y]) => box(90, y, 240, 60, color)), ...cells.map(([, , y]) => text(100, y + 20, 80, 21)));
    const clean = cleanPage(lit(page, light), "color", measure(lit(page, light)));
    for (const [, color, y] of cells) {
      const paper = Math.max(...color);
      // A gray cell gets lighter than its print, because the white of the page does.
      meanOf(clean, 250, y + 15, 40, 30).forEach((v, c) => expect(Math.abs(v - Math.min(255, (color[c] * 255) / 246) + (paper < 220 ? -8 : 0))).toBeLessThan(22));
      // At the border of the shadow, a small part of the gray cell gets white.
      expect(Math.min(...meanOf(clean, 250, y + 15, 40, 30))).toBeLessThan(248);
    }
    expect(Math.min(...meanOf(clean, 20, 200, 40, 40))).toBeGreaterThan(250);
  });

  it("keeps the shape of a printed picture, also where it is pale", () => {
    const picture = (x: number, y: number): Rgb | null => (x >= 60 && x < 360 && y >= 120 && y < 420 ? [120 + Math.abs(x - 210) / 2, 200, 150 + Math.abs(y - 270) / 3] : null);
    const photo = lit(paint(420, 594, [246, 245, 242], picture));
    const clean = cleanPage(photo, "color", measure(photo));
    // The middle of the picture is as green as it was.
    const [r, g] = meanOf(clean, 190, 250, 40, 40);
    expect(r).toBeLessThan(170);
    expect(g - r).toBeGreaterThan(45);
  });

  /** Makes the places outside of the photo empty, as in a page whose corners are not in the photo. */
  const cut = (photo: Pixels, isOutside: (x: number, y: number) => boolean) => {
    for (let i = 0; i < photo.width * photo.height; i++) if (isOutside(i % photo.width, Math.floor(i / photo.width))) photo.data.fill(0, i * 4, i * 4 + 4);
    return photo;
  };

  it("removes the shadow of a hand that goes to the edge of the photo", () => {
    const hand = (x: number, y: number) => 0.85 * (1 - 0.6 / (1 + Math.exp((Math.hypot(x - 150, (y - 520) * 0.6) - 60) / 10)));
    const photo = cut(lit(letter(), hand), (_, y) => y > 540);
    const page = cleanPage(photo, "gray", measure(photo));
    for (let x = 6; x < 400; x += 12) expect(Math.min(...meanOf(page, x, 500, 10, 20))).toBeGreaterThan(240);
  });

  // A lamp and daylight. Where a phone takes the light of the lamp, the paper gets darker and has another color.
  const inShadow: [string, Rgb][] = [["under a warm lamp", [0.55, 0.62, 0.8]], ["in the sun", [0.42, 0.46, 0.53]], ["under a cold lamp", [0.72, 0.66, 0.58]], ["in light of one color", [0.6, 0.6, 0.6]]];
  /** The shadow of a phone, with an arm to the lower edge. `wide`: of its border, in pixels. `down`: its middle. It is held at an angle. */
  const phone = (photo: Pixels, color: Rgb, wide: number, down = 290, [cos, sin] = [0.97, 0.24]) => {
    const data = new Uint8ClampedArray(photo.data);
    for (let i = 0; i < photo.width * photo.height; i++) {
      const [x, y] = [(i % photo.width) - 235, Math.floor(i / photo.width) - down];
      const [u, v] = [x * cos + y * sin, y * cos - x * sin];
      const away = Math.min(Math.max(Math.abs(u) - 90, Math.abs(v) - 150), Math.max(Math.abs(u - 20) - 45, -v));
      const part = 1 / (1 + Math.exp((away / wide) * 4));
      for (let c = 0; c < 3; c++) data[i * 4 + c] *= 1 - part * (1 - color[c]);
    }
    return { ...photo, data };
  };

  it.each(inShadow)("has no patch where the shadow of a phone was %s", (_, color) => {
    for (const wide of [2, 4, 8, 20]) {
      const photo = phone(lit(letter()), color, wide);
      const measured = measure(photo);
      const page = cleanPage(photo, "color", measured);
      const ink = inkOf(photo, measured);
      for (const [x, y] of [[385, 200], [110, 480], [195, 480], [300, 480], [180, 530], [340, 530]]) {
        expect(Math.min(...meanOf(page, x, y, 20, 20))).toBeGreaterThan(246);
        expect(inkIn(ink, 420, x, y, 20, 20)).toBeLessThan(0.02);
      }
      // The text in the shadow and beside it is the same.
      expect(Math.abs(inkIn(ink, 420, 215, 200, 40, 140) - inkIn(ink, 420, 48, 200, 40, 140))).toBeLessThan(0.08);
    }
  });

  it.each(inShadow)("has no patch where a phone was that is parallel to the paper, so that its shadow has the shape of a cell %s", (_, color) => {
    const photo = phone(lit(letter()), color, 4, 460, [1, 0]);
    const page = cleanPage(photo, "color", measure(photo));
    for (const [x, y] of [[160, 480], [260, 480], [160, 560], [290, 560]]) expect(Math.min(...meanOf(page, x, y, 20, 20))).toBeGreaterThan(246);
  });

  it.each(inShadow)("keeps the colors of a table, and its white rows, when the shadow of a phone goes over it %s", (_, color) => {
    const rows: Rgb[] = [[214, 236, 208], [246, 245, 242], [250, 214, 214], [246, 245, 242], [255, 240, 200], [246, 245, 242], [205, 226, 248], [246, 245, 242]];
    const tableAt = (top: number) => paint(420, 594, [246, 245, 242], ...rows.map((row, i) => box(40, top + i * 34, 340, 34, row)), ...rows.map((_, i) => text(50, top + 12 + i * 34, 70, 14)));
    for (const wide of [2, 5]) {
      const photo = phone(lit(tableAt(130)), color, wide, 250);
      const page = cleanPage(photo, "color", measure(photo));
      rows.forEach((row, i) => {
        for (const x of [130, 220, 350]) {
          const [r, g, b] = meanOf(page, x, 140 + i * 34, 20, 14);
          if (i % 2 === 1) expect(Math.min(r, g, b)).toBeGreaterThan(244);
          // The channel with the most ink of this color is still the darkest one.
          else expect(Math.min(r, g, b)).toBeLessThan(246);
          if (i % 2 === 0) expect([r, g, b].indexOf(Math.min(r, g, b))).toBe(row.indexOf(Math.min(...row)));
        }
      });
      // The shadow ends on a colored row: the color can get lost there, but no patch stays.
      const other = phone(lit(tableAt(80)), color, wide);
      const clean = cleanPage(other, "color", measure(other));
      for (const [x, y] of [[190, 160], [220, 160], [250, 160]]) expect(Math.min(...meanOf(clean, x, y, 20, 10))).toBeGreaterThan(200);
    }
  });

  it("removes a shadow that has the color of the rows, so that the two have no border", () => {
    const color: Rgb = [0.8, 0.85, 0.9];
    const rows = Array.from({ length: 12 }, (_, i) => 60 + i * 34);
    const row: Rgb = [246 * color[0], 245 * color[1], 242 * color[2]];
    const table = paint(420, 594, [246, 245, 242], ...rows.map((y, i) => box(40, y, 340, 34, i % 2 ? row : [246, 245, 242])), ...rows.map((y) => box(40, y, 340, 1, [150, 150, 155])), ...rows.map((y) => text(50, y + 8, 70, 7)));
    const photo = phone(lit(table), color, 6, 300);
    const page = cleanPage(photo, "color", measure(photo));
    for (const y of rows.filter((_, i) => i % 2 === 0)) for (let x = 140; x < 360; x += 20) expect(brightnessOf(meanOf(page, x, y + 10, 15, 15))).toBeGreaterThan(235);
  });

  it("keeps a color that goes over into the paper with no border", () => {
    for (const color of [[255, 225, 110], [120, 200, 120]] satisfies Rgb[]) {
      const paper = [246, 245, 242];
      // Full color in the middle, and none 100 pixels away from it.
      const stain = (x: number, y: number) => {
        const part = 1 / (1 + Math.exp((Math.hypot(x - 210, y - 250) - 100) / 14));
        return [0, 1, 2].map((c) => paper[c] + (color[c] - paper[c]) * part) as unknown as Rgb;
      };
      const photo = lit(paint(420, 594, [246, 245, 242], stain, text(45, 420, 330, 100)));
      const page = cleanPage(photo, "color", measure(photo));
      const middle = meanOf(page, 190, 230, 40, 40);
      expect(Math.max(...middle) - Math.min(...middle)).toBeGreaterThan(40);
      expect(Math.min(...meanOf(page, 100, 550, 200, 30))).toBeGreaterThan(248);
    }
  });

  it("keeps a dark picture with a soft edge, and the sky over the hills of a landscape", () => {
    const paper = [246, 245, 242];
    /** `away`: how far a place is outside of the picture, in pixels. The edge is `wide` pixels wide. */
    const picture = (away: (x: number, y: number) => number, wide: number, color: (x: number, y: number) => number[]) =>
      lit(paint(420, 594, [246, 245, 242], (x, y) => {
        const part = Math.min(1, Math.max(0, 0.5 - away(x, y) / wide));
        return color(x, y).map((v, c) => paper[c] + (v - paper[c]) * part) as unknown as Rgb;
      }, text(45, 430, 330, 100)));
    const mixed = (from: number[], to: number[], part: number) => from.map((v, c) => v + (to[c] - v) * part);
    // A blue that gets paler to its edge.
    const far = (x: number, y: number) => Math.max(Math.abs(x - 210) / 150, Math.abs(y - 250) / 130);
    const blue = picture((x, y) => (far(x, y) - 1) * 140, 8, (x, y) => mixed([60, 110, 200], [205, 214, 228], Math.min(1, far(x, y)) ** 5));
    expect(meanOf(cleanPage(blue, "color", measure(blue)), 200, 240, 20, 20)[0]).toBeLessThan(150);
    const landscape = picture((x, y) => Math.max(30 - x, x - 390, 65 - y, y - 275), 6, (x, y) => (y > 180 - 40 * Math.sin(x / 22) ? [45, 65, 90] : mixed([70, 130, 205], [130, 155, 190], (y - 65) / 155)));
    const page = cleanPage(landscape, "color", measure(landscape));
    for (const [x, y] of [[60, 80], [200, 120], [330, 130]]) expect(meanOf(page, x, y, 20, 15)[0]).toBeLessThan(140);
  });

  it("removes a shadow on a block that is larger than the white paper", () => {
    for (const [, color] of inShadow) {
      const photo = phone(lit(paint(420, 594, [246, 245, 242], text(45, 20, 330, 40), box(20, 70, 380, 440, [190, 215, 245]), text(40, 90, 60, 390))), color, 5);
      const page = cleanPage(photo, "color", measure(photo));
      for (const [x, y] of [[110, 250], [230, 250], [350, 250]]) {
        expect(meanOf(page, x, y, 20, 20)[0]).toBeGreaterThan(195);
        expect(meanOf(page, x, y, 20, 20)[0]).toBeLessThan(225);
      }
    }
  });

  it.each(inShadow.filter(([where]) => where !== "in the sun"))("has no patch where the shadow of a phone starts in a table with only colored rows %s", (_, color) => {
    const rows: Rgb[] = Array.from({ length: 4 }, () => [[214, 236, 208], [250, 214, 214], [255, 240, 200], [205, 226, 248]] as Rgb[]).flat();
    const lines = rows.map((_, i) => box(40, 60 + i * 20, 340, 1, [170, 170, 170]));
    const photo = phone(lit(paint(420, 594, [246, 245, 242], ...rows.map((row, i) => box(40, 60 + i * 20, 340, 20, row)), ...lines, ...rows.map((_, i) => text(50, 66 + i * 20, 70, 7)))), color, 4, 330);
    const page = cleanPage(photo, "color", measure(photo));
    rows.forEach((row, i) => {
      for (let x = 150; x < 370; x += 20) expect(brightnessOf(row) - brightnessOf(meanOf(page, x, 66 + i * 20, 12, 10))).toBeLessThan(35);
    });
  });

  it("makes a page of only grain, of one pixel, and of corners that are all outside of the photo", () => {
    for (const size of [1, 2, 12, 400]) {
      const next = random(5);
      const grain = paint(size, size, INK, () => [next() * 255, next() * 255, next() * 255]);
      for (const photo of [grain, cut(grain, () => true)]) expect(cleanPage(photo, "color", measure(photo)).data.length).toBe(size * size * 4);
    }
  });

  it("keeps the page when a large part of it is outside of the photo", () => {
    const photo = cut(lit(letter(box(120, 300, 200, 100, NAVY))), (x, y) => x < 90 || y < 130 || y > 480 + x / 10);
    const page = cleanPage(photo, "color", measure(photo));
    expect(Math.min(...meanOf(page, 100, 463, 200, 15))).toBeGreaterThan(245);
    expect(Math.max(...meanOf(page, 200, 330, 40, 40))).toBeLessThan(120);
    expect(meanOf(page, 100, 140, 230, 150)[0]).toBeLessThan(220);
  });

  it("keeps a pale cell that the edge of the photo cuts", () => {
    for (const light of [() => 0.8, shadow]) {
      const photo = cut(lit(letter(box(20, 440, 380, 140, [190, 215, 245])), light), (x, y) => x + y > 760);
      const [r, , b] = meanOf(cleanPage(photo, "color", measure(photo)), 40, 470, 200, 80);
      expect(b - r).toBeGreaterThan(40);
    }
  });

  it("keeps a pale gray cell that is larger than the paper around it", () => {
    const photo = lit(paint(420, 594, [246, 245, 242], text(45, 20, 330, 40), box(20, 70, 380, 420, [222, 222, 222]), text(40, 90, 330, 360)));
    const page = cleanPage(photo, "color", measure(photo));
    expect(Math.max(...meanOf(page, 380, 200, 12, 100))).toBeLessThan(244);
    expect(Math.min(...meanOf(page, 4, 200, 10, 100))).toBeGreaterThan(250);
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

  it.each<[string, Rgb]>([["red", RED], ["blue", [40, 100, 190]], ["green", [45, 140, 90]]])("keeps small white text in a %s block at the edge of the page", (_, color) => {
    const isLetter = (x: number, y: number) => x >= 120 && x < 360 && y >= 45 && y < 57 && x % 7 < 3;
    const photo = lit(paint(840, 1188, [246, 245, 242], text(90, 160, 660, 800), box(0, 0, 840, 90, color), (x, y) => (isLetter(x, y) ? [250, 250, 250] : null)));
    const page = cleanPage(photo, "color", measure(photo));
    for (let x = 126; x < 350; x += 7) expect(Math.min(...meanOf(page, x, 46, 3, 10))).toBeGreaterThan(230);
    expect(Math.min(...meanOf(page, 400, 40, 300, 20))).toBeLessThan(110);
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

  it("keeps the difference between a gray page and its white text as a photo", () => {
    const page = brighten(paint(400, 300, [130, 130, 130], ...Array.from({ length: 9 }, (_, i) => box(40, 30 + i * 28, 40, 4, [200, 200, 200]))));
    expect(meanOf(page, 41, 31, 38, 2)[0] / meanOf(page, 200, 5, 100, 280)[0]).toBeGreaterThan(1.5);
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

  it("is the photo for a dark page and for a page of a strong color, also with a shadow", () => {
    const pale: Rgb = [235, 232, 225];
    for (const color of [[24, 24, 28], [110, 25, 35], [250, 222, 90]] as Rgb[]) {
      const dark = Math.max(...color) < 200;
      expect(best(lit(paint(420, 594, color, text(45, 60, 330, 300, dark ? pale : INK)), shadow))).toBe("photo");
    }
    // Dark mode: gray bubbles on black.
    const bubbles = [60, 150, 240, 330, 420].flatMap((y, i) => [box(30 + (i % 2) * 120, y, 240, 60, i % 2 ? [20, 80, 65] : [45, 48, 56]), text(45 + (i % 2) * 120, y + 12, 200, 35, pale)]);
    expect(best(lit(paint(420, 594, [18, 18, 20], ...bubbles), () => 1))).toBe("photo");
    // A white box on pink paper: the paper is not white.
    expect(best(lit(paint(420, 594, [240, 185, 190], text(45, 60, 330, 300), box(45, 480, 330, 50, [246, 245, 242]))))).toBe("photo");
  });

  it("is color for a page with pale cells", () => {
    expect(best(lit(letter(box(45, 480, 160, 40, [214, 236, 208]))))).toBe("color");
    expect(best(lit(letter(box(45, 480, 160, 40, [205, 226, 248])), shadow))).toBe("color");
  });

  it("does not select a look that loses the print, or that turns gray paper into white boxes", () => {
    const words = (w: number) => lit(paint(420, 594, [130, 130, 130], (x, y) => (x > 45 && x < 375 && y > 60 && y < 460 && y % 40 < 12 && x % w < 3 ? [235, 235, 235] : null)));
    for (const photo of [words(24), words(7)]) expect(best(photo)).toBe("photo");
    // Pale text on a dark page: the paper gets white, and nothing of the text stays.
    expect(measure(lit(paint(420, 594, [40, 60, 95], text(45, 60, 330, 300, [235, 232, 225])))).lost).toBeGreaterThan(0.8);
    const page = lit(letter(), shadow);
    const measured = measure(page);
    expect(measured.lost).toBeLessThan(0.3);
    expect(bestLook(page, { ...measured, lost: 0.5 })).toBe("gray"); // a blurred page
    expect(bestLook(page, { ...measured, lost: 0.7 })).toBe("photo");
  });
});

describe("a plastic card", () => {
  const at = quad(200, 300, 700, 310, 690, 640, 190, 620);
  /** A card of 500 x 315 on the table. `radius`: of its corners. */
  const shoot = (radius: number, table: Rgb = [120, 90, 60]) => {
    const [w, h] = [500, 315];
    const outside = (x: number, y: number) => Math.hypot(Math.max(0, radius - Math.min(x, w - x)), Math.max(0, radius - Math.min(y, h - y))) > radius;
    const page = paint(w, h, [200, 215, 225], text(150, 60, 280, 150), (x, y) => (outside(x + 0.5, y + 0.5) ? table : null));
    return photograph([{ page, at }], { table });
  };

  it("has round corners. A sheet with the same proportions has none", () => {
    expect(isPlasticCard(shoot(18.5), at, 1.55)).toBe(true);
    expect(isPlasticCard(shoot(0), at, 1.55)).toBe(false);
    expect(isPlasticCard(shoot(18.5), at, 1.33)).toBe(false);
    expect(previewPage(shoot(18.5), at, null, { full: false, trim: true })).toMatchObject({ best: "photo", card: true });
    expect(previewPage(shoot(0), at, null, { full: false, trim: true }).card).toBe(false);
    // The look of the user wins.
    expect(previewPage(shoot(18.5), at, "bw", { full: false, trim: true }).ink).toBeDefined();
  });

  it("is not a card when the table has the color of the card, or when it is the full photo", () => {
    expect(isPlasticCard(shoot(18.5, [201, 216, 226]), at, 1.55)).toBe(false);
    expect(previewPage(shoot(18.5), at, null, { full: true, trim: false }).card).toBe(false);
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

  it("keeps the colors of a long screenshot", () => {
    const GREEN: Rgb = [216, 253, 210];
    const shot = (height: number) => {
      const messages = Array.from({ length: (height - 40) / 60 }, (_, i) => box(40, 20 + i * 60, 200, 30, GREEN));
      const photo = paint(300, height, [240, 236, 228], ...messages);
      return previewPage(photo, quad(0, 0, 300, 0, 300, height, 0, height), null, { full: true, trim: false });
    };
    const { best, pixels, width } = shot(1200);
    expect(best).toBe("photo");
    const scale = width / 300;
    meanOf(pixels!, 60 * scale, 24 * scale, 100 * scale, 20 * scale).forEach((value, c) => expect(Math.abs(value - GREEN[c])).toBeLessThan(8));
    expect(shot(420).best).not.toBe("photo");
  });

  it("has more dots for a long picture: its text is as small as the text of a short one", () => {
    const long = { ...job, corners: quad(0, 0, 1000, 0, 1000, 9000, 0, 9000), look: "color" as const, width: 33, height: 297 };
    expect(usefulScale(long.corners, long)).toBeCloseTo((33 * (200 / 25.4) * (9 / 2.5)) / 1000, 2);
    expect(usefulScale(quad(0, 0, 1000, 0, 1000, 1414, 0, 1414), { ...long, width: 210 })).toBe(1);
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
