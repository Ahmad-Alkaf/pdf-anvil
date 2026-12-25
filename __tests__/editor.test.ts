// The parts of the editor with no user interface: places, sizes, and the
// operations for the saved file. The text engine reads its files from the disk.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fitPath, HIGHLIGHT, markPath, moveObject, pathBounds, resizeObject, toEditOps, type Box, type ImageObj, type PathObj, type RectObj, type TextObj } from "@/components/tool/editor/model";
import { placeText, type TextSetting } from "@/components/tool/editor/text-place";
import { CSS_ENGINE_FONTS, textEngine } from "@/lib/text/browser-engine";
import { readAsset } from "./helpers/engine";

vi.mock("@/lib/fetch-asset", () => ({ fetchAsset: (url: string) => readAsset(url.split("/").at(-1)!) }));

const page = { width: 400, height: 500 };
const text = (value: string, more: Partial<TextObj> = {}): TextObj => ({ id: "t", type: "text", page: 0, x: 0, y: 40, w: 0, h: 0, text: value, size: 10, color: "#000000", font: "Helvetica", direction: "ltr", anchor: 100, ...more });
const rect: RectObj = { id: "r", type: "rect", kind: "whiteout", page: 0, x: 10, y: 20, w: 100, h: 50 };
const image: ImageObj = { id: "i", type: "image", page: 0, x: 10, y: 20, w: 100, h: 50, data: new Uint8Array(1), mime: "image/png" };
const stroke: PathObj = { id: "p", type: "path", page: 0, x: 10, y: 20, w: 100, h: 50, points: [[{ x: 10, y: 20 }, { x: 110, y: 70 }]], color: "#0000ff", width: 2 };

const setting = (): TextSetting => ({ pageWidth: page.width, fonts: textEngine.fonts });

describe("placeText before the fonts are there", () => {
  for (const value of ["050 123 4567", "+966 50 123", "50 %", "(2)", "12", "Sara", "ไทย", ""]) {
    it(`has a place for "${value}" on a right-to-left page`, () => {
      const { x, w, h, layout } = placeText(text(value, { anchor: 300, direction: "rtl" }), setting());
      expect(textEngine.fonts).toHaveLength(0);
      expect([x + w <= 400, h > 0]).toEqual([true, true]);
      // A line of digits has its groups in the order of the page: only the text engine can do that.
      expect(layout?.standard ?? null).toBe(["12", "Sara", ""].includes(value) ? "Helvetica" : null);
    });
  }
});

describe("placeText", () => {
  const faces: string[] = [];
  beforeAll(async () => {
    vi.stubGlobal("document", { fonts: { add: (face: { family: string }) => faces.push(face.family) } });
    vi.stubGlobal("FontFace", class { constructor(readonly family: string) {} });
    await textEngine.prepare("\u0142\u0633"); // a Polish and an Arabic letter
  });
  afterAll(() => vi.unstubAllGlobals());

  it("shows the text in the page with the fonts of the saved file", () => {
    expect(faces).toHaveLength(2);
    for (const face of faces) expect(CSS_ENGINE_FONTS).toContain(`"${face}"`);
  });

  it("grows to the right for Latin text and to the left for Arabic text", () => {
    const latin = placeText(text("A longer line of text"), setting());
    expect(latin.x).toBe(100);
    expect(latin.w).toBeGreaterThan(placeText(text("A"), setting()).w);
    const arabic = placeText(text("نص أطول في السطر", { anchor: 300 }), setting());
    expect(arabic.x + arabic.w).toBe(300);
  });

  it("takes the side of the page language while the box is empty", () => {
    expect(placeText(text("", { anchor: 300 }), setting()).x).toBe(300);
    const empty = placeText(text("", { anchor: 300, direction: "rtl" }), setting());
    expect(empty.x + empty.w).toBe(300);
  });

  it("keeps the direction that a text got when the user made it", () => {
    for (const value of ["050 123 4567", "1500", "2026-12-24"]) {
      const [left, right] = (["ltr", "rtl"] as const).map((direction) => placeText(text(value, { anchor: 300, direction }), setting()));
      expect([left.x, right.x + right.w]).toEqual([300, 300]);
    }
    const order = (direction: "ltr" | "rtl") => {
      const [line] = placeText(text("050 123 4567", { anchor: 300, direction }), setting()).layout!.lines;
      return "text" in line ? line.text : line.glyphs.glyphs.map((g) => g.text).join("");
    };
    expect([order("ltr"), order("rtl")]).toEqual(["050 123 4567", "4567 123 050"]);
    // On one page of the file: one text from the Arabic page, and one from the English page.
    const ops = toEditOps([text("1500", { direction: "rtl" }), text("1500")], [page], () => rect);
    expect(ops.map((op) => op.type === "text" && op.direction)).toEqual(["rtl", "ltr"]);
  });

  it("breaks long text at the side of the page", () => {
    const long = placeText(text("one two three four five six seven eight nine ten ".repeat(4)), setting());
    expect(long.x).toBe(100);
    expect(long.x + long.w).toBe(page.width - 24); // a printer leaves out the edge of the sheet
    expect(long.layout!.lines.length).toBeGreaterThan(2);
    expect(long.h).toBe(long.layout!.height);
    const arabic = placeText(text("كلمة ".repeat(40), { anchor: 300, direction: "rtl" }), setting());
    expect([arabic.x, arabic.x + arabic.w]).toEqual([24, 300]);
  });

  it("moves away from the side when there is almost no room", () => {
    const { x, w } = placeText(text("Some words that need room", { anchor: 390 }), setting());
    expect(x).toBeLessThan(390);
    expect(x + w).toBeLessThanOrEqual(400);
    expect(w).toBeGreaterThan(100);
  });

  it("keeps the width that the user set", () => {
    expect(placeText(text("many words in a small box", { anchor: undefined, x: 50, w: 60 }), setting())).toMatchObject({ x: 50, w: 60 });
  });

  it("has no lines before the font is there, but it has a size", () => {
    const waiting = placeText(text("ไทย"), setting());
    expect(waiting.layout).toBeNull();
    expect(waiting.h).toBeGreaterThan(0);
  });
});

describe("move and resize", () => {
  const box = ({ x, y, w, h }: Box): Box => ({ x, y, w, h });

  it("keeps an object on the page", () => {
    expect(moveObject(rect, box(rect), -50, 900, page)).toMatchObject({ x: 0, y: 450 });
    const moved = moveObject(stroke, box(stroke), 5, 5, page);
    expect(moved.points).toEqual([[{ x: 15, y: 25 }, { x: 115, y: 75 }]]);
    expect(moveObject(text("a"), { x: 100, y: 40, w: 60, h: 12 }, 30, 0, page).anchor).toBe(130);
  });

  it("keeps the shape of an image and of a signature", () => {
    expect(resizeObject(image, box(image), 100, 0, page)).toMatchObject({ w: 200, h: 100 });
    expect(resizeObject(stroke, box(stroke), -50, 0, page)).toMatchObject({ w: 50, h: 25, width: 2, points: [[{ x: 10, y: 20 }, { x: 60, y: 45 }]] });
    expect(resizeObject({ ...stroke, mark: true }, box(stroke), 100, 0, page)).toMatchObject({ width: 4 });
    expect(resizeObject(rect, box(rect), 10, 20, page)).toMatchObject({ w: 110, h: 70 });
  });

  it("gives a text box a fixed width, and its height follows from the text", () => {
    expect(resizeObject(text("a"), { x: 100, y: 40, w: 60, h: 12 }, 40, 50, page)).toMatchObject({ x: 100, w: 100, anchor: undefined });
  });
});

describe("marks and strokes", () => {
  it("puts a mark around the point of the click", () => {
    for (const shape of ["check", "cross", "dot"] as const) {
      const { points, width } = markPath(shape, { x: 50, y: 60 }, 14);
      const { x, y, w, h } = pathBounds(points, width / 2);
      expect(x, shape).toBeGreaterThanOrEqual(40);
      expect(y, shape).toBeGreaterThanOrEqual(50);
      expect(x + w, shape).toBeLessThanOrEqual(60);
      expect(y + h, shape).toBeLessThanOrEqual(70);
    }
  });

  it("fits a signature into its field, in the middle and with the same shape", () => {
    const from = { x: 0, y: 0, w: 200, h: 100 };
    const { points, factor } = fitPath([[{ x: 0, y: 0 }, { x: 200, y: 100 }]], from, { x: 100, y: 300, w: 180, h: 30 });
    expect(factor).toBe(0.3);
    expect(points).toEqual([[{ x: 160, y: 300 }, { x: 220, y: 330 }]]);
  });
});

describe("toEditOps", () => {
  const place = () => ({ x: 100, y: 40, w: 60, h: 12 });

  it("turns the objects into operations from the bottom of the page", () => {
    const ops = toEditOps([rect, { ...rect, kind: "highlight" }, image, stroke, text("سلام", { direction: "rtl" })], [page], place);
    expect(ops).toEqual([
      { type: "rect", page: 0, x: 10, y: 430, width: 100, height: 50, fill: "#ffffff" },
      { type: "rect", page: 0, x: 10, y: 430, width: 100, height: 50, fill: HIGHLIGHT, opacity: 0.4, multiply: true },
      { type: "image", page: 0, x: 10, y: 430, width: 100, height: 50, data: image.data, mime: "image/png" },
      { type: "path", page: 0, points: [[{ x: 10, y: 480 }, { x: 110, y: 430 }]], color: "#0000ff", width: 2 },
      { type: "text", page: 0, x: 100, y: 460, width: 60, size: 10, color: "#000000", text: "سلام", font: "Helvetica", direction: "rtl" },
    ]);
  });

  it("leaves out empty text and pages that are not there", () => {
    expect(toEditOps([text("  \n"), { ...rect, page: 3 }], [page], place)).toEqual([]);
  });
});
