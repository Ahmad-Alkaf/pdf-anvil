// Finds the paper in a photo, and gets the page out of it.
import { describe, expect, it } from "vitest";
import type { Orientation } from "@/lib/pdf/exif";
import { findPaper } from "@/lib/scan/find-paper";
import { FULL_PHOTO, inReadingOrder, isConvex, mapQuad, paperRatio, type Quad, turned } from "@/lib/scan/geometry";
import { straighten } from "@/lib/scan/straighten";
import { UPRIGHT } from "@/lib/scan/upright";
import { box, distanceOf, INK, letter, meanOf, NAVY, paint, photograph, quad, RED, type Rgb, text } from "./helpers/scan-photo";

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
    // With a small tilt, a corner that is some pixels wrong does not change much.
    const flat = quad(200, 200, 700, 202, 702, 906, 198, 904);
    for (const [x, y] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) {
      expect(Math.abs(paperRatio(mapQuad(flat, (p, i) => (i === 1 ? { x: p.x + x, y: p.y + y } : p)), 900, 1200) / paperRatio(flat, 900, 1200) - 1)).toBeLessThan(0.02);
    }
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

  it.each([
    ["blue", NAVY],
    ["red", [180, 50, 50]],
    ["green", [40, 90, 60]],
  ] as [string, Rgb][])("asks when the paper has a %s head, and does not cut it with no question", (_, color) => {
    for (const table of [[110, 80, 60], [90, 120, 90], [150, 148, 145]] as Rgb[]) {
      for (const height of [60, 130, 200]) {
        expect(findPaper(shoot(letter(box(0, 0, 420, height, color)), TILTED, { table }))!.sure, `${height} px on ${table}`).toBe(false);
      }
    }
  }, 30_000);

  it("takes the paper with its head as the first guess when both have good edges", () => {
    const photo = shoot(letter(box(0, 0, 420, 150, NAVY)));
    expect(distanceOf(findPaper(photo)!.corners, TILTED, photo)).toBeLessThan(0.02);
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

  describe("with a block in the page", () => {
    /** Text above, in, and below a block of this color. */
    const poster = (color: Rgb) => paint(420, 594, [246, 245, 242], text(45, 40, 330, 100), box(45, 170, 330, 260, color), text(70, 200, 280, 100), text(45, 460, 330, 100));
    const close = quad(-40, -60, 940, -50, 950, 1270, -50, 1260);

    it.each([["yellow", [245, 225, 120]], ["dark", [45, 60, 90]]] as [string, Rgb][])("takes the full photo when the photo is only paper: %s", (_, color) => {
      expect(findPaper(shoot(poster(color), close))).toBeNull();
    });

    it("asks about a white block with much text beside it: it can be a paper beside other papers", () => {
      const page = poster([255, 255, 255]);
      for (let i = 0; i < page.data.length; i++) if (page.data[i] > 240 && page.data[i] < 250) page.data[i] = 205;
      expect(findPaper(shoot(page, close))?.sure ?? false).toBe(false);
    });

    it("takes the full photo when almost all of the text is outside of a white block", () => {
      const page = paint(420, 594, [215, 213, 210], text(45, 40, 330, 130), box(45, 200, 330, 180, [255, 255, 255]), text(45, 420, 330, 140));
      expect(findPaper(shoot(page, close))).toBeNull();
    });

    it("takes the full photo when a white block goes to two borders of the photo and there is text beside it", () => {
      const page = paint(420, 594, [60, 110, 160], text(110, 90, 45, 14), box(0, 200, 300, 394, [252, 252, 250]), text(40, 230, 220, 314));
      expect(findPaper(shoot(page, close))).toBeNull();
    });

    it("finds a page that goes out of the photo, and not its block", () => {
      const at = quad(-60, 150, 800, 120, 860, 1100, -40, 1140);
      const page = shoot(poster(NAVY), at);
      const { corners } = findPaper(page)!;
      expect(corners[1].x * 900).toBeCloseTo(800, -1.3);
      expect(corners[2].y * 1200).toBeCloseTo(1100, -1.3);
    });

    it("finds the paper around it", () => {
      for (const color of [[245, 225, 120], [45, 60, 90]] as Rgb[]) {
        const found = findPaper(shoot(poster(color)))!;
        expect(distanceOf(found.corners, TILTED, shoot(poster(color)))).toBeLessThan(0.02);
      }
    });

    it("is never sure of the block when the edge of the paper is not visible", () => {
      const found = findPaper(shoot(poster([45, 60, 90]), TILTED, { table: [246, 245, 242] }));
      expect(found?.sure ?? false).toBe(false);
    });
  });

  it("asks when a side is not straight", () => {
    const bend = (x: number, y: number): Rgb | null => (x > 420 - 10 * Math.sin((Math.PI * y) / 594) ? [70, 52, 40] : null);
    const photo = shoot(letter(bend));
    const found = findPaper(photo)!;
    expect(distanceOf(found.corners, TILTED, photo)).toBeLessThan(0.02);
    expect(found.sure).toBe(false);
  });

  it("asks when a part of a side is not visible: a white sheet is under the paper", () => {
    const under = { page: paint(100, 100, [246, 245, 242]), at: quad(600, 60, 899, 60, 899, 560, 600, 560) };
    expect(findPaper(photograph([under, { page: letter(), at: TILTED }], {}))!.sure).toBe(false);
  });

  it("asks when the border of the paper has more than one color", () => {
    expect(findPaper(shoot(letter(box(0, 0, 210, 280, [180, 50, 50]))))!.sure).toBe(false);
  });

  it("asks when there is text beside the paper: a second paper", () => {
    const second = { page: paint(420, 594, [245, 225, 120], text(40, 40, 340, 500)), at: quad(520, 820, 890, 800, 899, 1190, 500, 1199) };
    const at = quad(120, 120, 560, 110, 600, 760, 90, 780);
    const photo = photograph([{ page: letter(), at }, second], {});
    const found = findPaper(photo)!;
    expect(distanceOf(found.corners, at, photo)).toBeLessThan(0.02);
    expect(found.sure).toBe(false);
  });

  it("asks when one side is much fainter than the others: it can be the border of a pale strip on the paper", () => {
    // The photo cuts the paper in the strip.
    const at = quad(150, 160, 760, 150, 810, 1260, 90, 1290);
    expect(findPaper(shoot(letter(box(0, 549, 420, 45, [228, 227, 224])), at))!.sure).toBe(false);
  });

  it("asks when one side has no change of color: it can be a line in the paper", () => {
    // The top part of the paper has the color of the table. A line is below it.
    const table: Rgb = [246, 245, 242];
    const [a, b] = TILTED;
    const on = (x: number, y: number) => y > a.y + ((b.y - a.y) / (b.x - a.x)) * (x - a.x);
    const photo = shoot(letter(), TILTED, { table: [90, 60, 40] });
    for (let y = 0; y < photo.height; y++) for (let x = 0; x < photo.width; x++) if (!on(x, y)) photo.data.set(table.map((v) => v * 0.85), (y * photo.width + x) * 4);
    for (let x = Math.ceil(a.x); x < b.x; x++) {
      const y = Math.round(a.y + ((b.y - a.y) / (b.x - a.x)) * (x - a.x));
      for (let n = -1; n < 2; n++) photo.data.set([120, 120, 120], ((y + n) * photo.width + x) * 4);
    }
    expect(findPaper(photo)?.sure ?? false).toBe(false);
  });

  it("takes a long screenshot as it is", () => {
    const bubble = (y: number) => box(20, y, 260, 90, [220, 240, 255]);
    expect(findPaper(paint(300, 900, [245, 245, 245], bubble(100), bubble(300), bubble(600)))).toBeNull();
    // The same proportions with a paper in it: the user moves the corners.
    expect(findPaper(photograph([{ page: letter(), at: quad(40, 200, 260, 200, 260, 510, 40, 510) }], { width: 300, height: 900 }))).toBeNull();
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

describe("the EXIF orientation", () => {
  // From the EXIF standard: the side of the upright photo with the first row of the file, and the side with its first column.
  const sides = { 1: "top left", 2: "top right", 3: "bottom right", 4: "bottom left", 5: "left top", 6: "right top", 7: "right bottom", 8: "left bottom" };

  it.each(Object.entries(sides))("%s has the first row and column at the %s", (key, names) => {
    const orientation = Number(key) as Orientation;
    const [w, h] = [400, 300];
    const [width, height] = orientation >= 5 ? [h, w] : [w, h];
    const [a, b, c, d, e, f] = UPRIGHT[orientation](w, h);
    const sideOf = (points: number[][]) => {
      const at = points.map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
      if (at.every(([x]) => x === 0)) return "left";
      if (at.every(([x]) => x === width)) return "right";
      return at.every(([, y]) => y === 0) ? "top" : at.every(([, y]) => y === height) ? "bottom" : "none";
    };
    expect(`${sideOf([[0, 0], [w, 0]])} ${sideOf([[0, 0], [0, h]])}`).toBe(names);
  });
});
