// Text in other scripts, from the editor into the file and out again: pdf.js
// reads the saved text, and the font in the file draws the same letters.
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream, type PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { TextOp } from "@/lib/pdf/edit";
import { layoutTextBox } from "@/lib/pdf/text-box";
import { TrueTypeFont } from "@/lib/text/truetype";
import { drawPage } from "./helpers/draw";
import { applyEdits } from "./helpers/edits";
import { makeEngine } from "./helpers/engine";
import { makePdf, openPdf } from "./helpers/fixtures";
import { closePdf, openPdf as openPdfjs } from "./helpers/pdfjs";

const engine = makeEngine();
const N = PDFName.of;
const op = (text: string, more: Partial<TextOp> = {}): TextOp => ({ type: "text", page: 0, x: 20, y: 780, width: 500, size: 14, color: "#102030", text, font: "Helvetica", direction: "ltr", ...more });
const save = async (ops: TextOp[], rotation = 0) => applyEdits(await makePdf([[540, 800]], rotation), ops);

interface Item {
  str: string;
  transform: number[];
  width: number;
}

async function readText(bytes: Uint8Array): Promise<{ text: string; items: Item[] }> {
  const doc = await openPdfjs(bytes);
  const content = await (await doc.getPage(1)).getTextContent();
  await closePdf(doc);
  const items = content.items as Item[];
  return { items, text: items.map((i) => i.str).join("") };
}

/** The embedded fonts of the first page: name, and the TrueType file. */
function fontsOf(doc: PDFDocument): { name: string; file: Uint8Array }[] {
  const fonts = doc.getPage(0).node.Resources()!.lookup(N("Font"), PDFDict);
  return fonts.keys().flatMap((key) => {
    const font = fonts.lookup(key, PDFDict);
    if (font.lookup(N("Subtype")) !== N("Type0")) return [];
    const inner = font.lookup(N("DescendantFonts"), PDFArray).lookup(0, PDFDict);
    const file = inner.lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2")) as PDFRawStream;
    return [{ name: (font.lookup(N("BaseFont")) as PDFName).decodeText(), file: decodePDFRawStream(file).decode() }];
  });
}

describe("text in the saved file", () => {
  const samples: Record<string, string> = {
    de: "Größe ẞ „Zitat“ →",
    vi: "Nguyễn Thị Ánh Tuyết",
    ar: "الاسم الكامل",
    fa: "نام خانوادگی",
    ur: "پاکستان ٹیلی",
    th: "ที่อยู่ปัจจุบัน",
    "th with sara am": "น้ำผึ้ง ทำงาน ค้ำประกัน",
    hi: "नमस्ते",
    "hi with joined letters": "हिन्दी विद्यार्थी क्षेत्र",
    ja: "氏名は山田です",
    ru: "Фамилия",
    el: "Όνομα",
    pl: "Zażółć gęślą",
    tr: "Işık İğne",
  };
  for (const [language, text] of Object.entries(samples)) {
    it(`gives the same text back: ${language}`, async () => {
      const { text: out } = await readText(await save([op(text)]));
      const words = (s: string) => s.normalize("NFC").split(/\s+/).filter(Boolean).sort();
      expect(words(out)).toEqual(words(text));
    });
  }

  it("draws each glyph with the same outline as the font of the site", async () => {
    const text = "سلام Łódź ✓";
    await engine.prepare(text);
    const doc = await openPdf(await save([op(text)]));
    const fonts = fontsOf(doc);
    expect(fonts).toHaveLength(3);
    const { lines } = layoutTextBox(op(text), engine.fonts);
    const wanted = lines.flatMap((l) => ("glyphs" in l ? l.glyphs.glyphs : [])).filter((g) => g.text.trim());
    const outlines = new Set(fonts.flatMap(({ file }) => {
      const font = new TrueTypeFont(file);
      const count = new DataView(file.buffer, file.byteOffset).getUint16(tableOffset(file, "maxp") + 4);
      return Array.from({ length: count }, (_, gid) => font.path(gid));
    }));
    for (const glyph of wanted) expect(outlines.has(engine.outlines(glyph.font).path(glyph.gid)), glyph.text).toBe(true);
  });

  it("draws the glyphs of one letter group as one glyph, at their places", async () => {
    const text = "น้ำ";
    await engine.prepare(text);
    const [{ file }] = fontsOf(await openPdf(await save([op(text)])));
    const font = new TrueTypeFont(file);
    const [line] = layoutTextBox(op(text), engine.fonts).lines;
    const [, ...group] = "glyphs" in line ? line.glyphs.glyphs : [];
    expect(group.map((g) => g.text)).toEqual(["้ำ", "", ""]);
    const numbers = (path: string, dx = 0, dy = 0) => (path.match(/-?[\d.]+/g) ?? []).map((n, i) => Number(n) + (i % 2 === 0 ? dx : dy));
    const wanted = group.flatMap((g) => numbers(engine.outlines(g.font).path(g.gid), g.x - group[0].x, g.y));
    expect(wanted.length).toBeGreaterThan(50);
    const drawn = numbers(font.path(2)); // glyph 1 is the first letter
    expect(drawn).toHaveLength(wanted.length);
    expect(Math.max(...drawn.map((n, i) => Math.abs(n - wanted[i])))).toBeLessThan(0.002);
    expect(font.advance(2)).toBeCloseTo(group.reduce((sum, g) => sum + g.advance, 0), 2);
  });

  it("embeds only the letters of the text", async () => {
    const bytes = await save([op("山田 太郎"), op("Łódź", { y: 700 })]);
    expect(bytes.length).toBeLessThan(20_000); // the full fonts have 1.3 MB
    for (const { name } of fontsOf(await openPdf(bytes))) expect(name).toMatch(/^[A-Z]{6}\+NotoSans/);
  });

  it("starts an Arabic line at the right side of its box, and a Latin line at the left side", async () => {
    const { items } = await readText(await save([op("مرحبا\nРусский")]));
    const at = (find: RegExp) => items.find((i) => find.test(i.str))!;
    const arabic = at(/مرحبا/);
    expect(arabic.transform[4] + arabic.width).toBeCloseTo(520, 0);
    expect(at(/Русский/).transform[4]).toBeCloseTo(20, 0);
    // The second line stands under the first one.
    expect(at(/Русский/).transform[5]).toBeLessThan(arabic.transform[5] - 14);
  });

  it("draws the text in its color", async () => {
    const picture = await drawPage(await save([op("مـمـم", { size: 60, color: "#ff0000" })]));
    const { x, y, w, h } = picture.ink()!;
    const colors = Array.from({ length: Math.floor(w) * Math.floor(h) }, (_, i) => picture.color(x + (i % Math.floor(w)), y + Math.floor(i / Math.floor(w))));
    expect(colors.some(([r, g]) => r > 230 && g < 30)).toBe(true);
    expect(colors.every(([r]) => r > 230)).toBe(true);
  });

  it("writes upright on a rotated page", async () => {
    const { items } = await readText(await save([op("Привет", { x: 0, y: 540 })], 90));
    const [a, b] = items[0].transform;
    expect([Math.round(a), Math.sign(b)]).toEqual([0, 1]);
  });

  it("refuses text with a character that no font has, before it writes something", async () => {
    await expect(save([op("مرحبا 😀 中国 🎉")])).rejects.toMatchObject({ code: "unsupported-characters", message: expect.stringMatching(/😀.*🎉/u) });
  });
});

function tableOffset(file: Uint8Array, tag: string): number {
  const view = new DataView(file.buffer, file.byteOffset);
  for (let i = 0; i < view.getUint16(4); i++) {
    const record = 12 + i * 16;
    if (String.fromCharCode(...file.subarray(record, record + 4)) === tag) return view.getUint32(record + 8);
  }
  throw new Error(`no ${tag}`);
}
