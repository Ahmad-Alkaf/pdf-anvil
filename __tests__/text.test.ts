// The text engine: reading order, line breaks, fonts, and shaping. It runs the
// real HarfBuzz and the real fonts of the site.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { bidiLevels, directionOf, visualRuns, type Direction } from "@/lib/text/bidi";
import { breakPieces, splitGraphemes } from "@/lib/text/breaks";
import { HARFBUZZ_VERSION } from "@/lib/text/browser-engine";
import { TextEngine } from "@/lib/text/engine";
import { FONTS, FONTS_VERSION, preloadedFonts } from "@/lib/text/fonts";
import { cleanText, layoutText, lineExtent, type TextLine } from "@/lib/text/layout";
import { makeEngine, readAsset } from "./helpers/engine";

const engine = makeEngine();
const line = (text: string, direction: Direction = "ltr"): TextLine => layoutText(text, engine.fonts, { maxWidth: Infinity, direction })[0];
/** The characters in the order in which they stand on the page, from left to right. */
const onPage = (text: string, direction?: Direction) => line(text, direction).glyphs.map((g) => g.text).join("");

beforeAll(async () => {
  await engine.prepare("aسไ✓अ日");
});

describe("reading order", () => {
  const order = (text: string, base: Direction) => visualRuns(bidiLevels(text, base), 0, text.length).map((r) => [text.slice(r.start, r.end), r.rtl]);

  it("takes the direction of the first letter, or the direction of the page for text with no letters", () => {
    expect(directionOf("(12) محمد", "ltr")).toBe("rtl");
    expect(directionOf("Ali محمد", "rtl")).toBe("ltr");
    expect(directionOf("2026-12-23", "rtl")).toBe("rtl");
    expect(directionOf("2026-12-23", "ltr")).toBe("ltr");
  });

  it("puts Latin words and numbers in Arabic text in their own order", () => {
    expect(order("رقم 25 A", "rtl")).toEqual([
      ["A", false],
      [" ", true],
      ["25", false],
      ["رقم ", true],
    ]);
  });

  it("orders only the characters of the line", () => {
    const text = "ab جد";
    expect(visualRuns(bidiLevels(text, "ltr"), 0, 2)).toEqual([{ start: 0, end: 2, rtl: false }]);
  });
});

describe("line breaks", () => {
  it("keeps a letter together with its marks", () => {
    expect(splitGraphemes("กี่ก")).toEqual(["กี่", "ก"]);
    expect(splitGraphemes("e\u0301a")).toEqual(["e\u0301", "a"]);
  });

  it("breaks after spaces and hyphens, and never loses a character", () => {
    expect(breakPieces("one two-three")).toEqual(["one ", "two-", "three"]);
    for (const text of ["one  two", "10-12", "日本語、です。", "ภาษาไทยง่ายๆ", "مرحبا بك"]) expect(breakPieces(text).join("")).toBe(text);
    expect(breakPieces("10-12")).toEqual(["10-12"]);
  });

  it("breaks Japanese between characters, but not before a closing mark or after an opening one", () => {
    expect(breakPieces("日本（東京）です。")).toEqual(["日", "本", "（東", "京）", "で", "す。"]);
  });

  it("breaks Thai between words", () => {
    expect(breakPieces("ภาษาไทย")).toEqual(["ภาษา", "ไทย"]);
  });
});

describe("fonts", () => {
  it("has the versions of the installed package and of the font folder", () => {
    const pkg = JSON.parse(readFileSync(new URL("../node_modules/harfbuzzjs/package.json", import.meta.url), "utf8"));
    expect(HARFBUZZ_VERSION).toBe(pkg.version);
    expect(readFileSync(new URL(`../public/fonts/${FONTS_VERSION}/OFL.txt`, import.meta.url), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });

  it("writes the languages of the site and more", async () => {
    const all = makeEngine();
    const samples = {
      en: "“Quoted” – 100% & more…",
      de: "Straße, Größe, ẞ",
      es: "¿Qué? ¡Señor!",
      fr: "Œuvre, ça, 5\u202f000 €",
      it: "Perché, città",
      pt: "Não, ação",
      id: "Terima kasih",
      vi: "Nguyễn Thị Ánh Tuyết, đường Trường Chinh",
      ar: "الاسم: محمد (١٢)، ﷼",
      fa: "نام خانوادگی: گچ‌پژ ۱۲",
      ur: "نام: ٹڈڑے ہیں",
      th: "ที่อยู่ ฿",
      hi: "नाम: श्रीकृष्ण ₹",
      ja: "氏名：山田 太郎（ヤマダ）",
      ru: "Имя: Ёлкина",
      uk: "Ґалаґан, їжа, є",
      el: "Όνομα: Γιώργος",
      tr: "Işık, İğne, şu ₺",
      pl: "Zażółć gęślą jaźń",
      marks: "✓ ✗ ☐ ☑ → ≤",
    };
    for (const [language, text] of Object.entries(samples)) {
      await all.prepare(text);
      expect(all.missing(text), language).toEqual([]);
    }
  });

  it("loads only the fonts that a text needs", async () => {
    const files: string[] = [];
    const lazy = new TextEngine((file) => {
      files.push(file);
      return readAsset(file);
    });
    await lazy.prepare("Łódź");
    expect(files).toEqual(["harfbuzz.wasm", "NotoSans.ttf"]);
    expect(lazy.isReady("Łódź")).toBe(true);
    expect(lazy.isReady("مرحبا")).toBe(false);
    await lazy.prepare("مرحبا 😀");
    expect(files.slice(2)).toEqual(["Vazirmatn.ttf"]);
    expect(lazy.missing("مرحبا 😀 中😀")).toEqual(["😀", "中"]);
    await lazy.prepare("東");
    expect(files.slice(3)).toEqual(["NotoSansJP-1.ttf"]);
  });

  it("tries again after a failed download", async () => {
    let online = false;
    const engine = new TextEngine((file) => (online ? readAsset(file) : Promise.reject(new Error("offline"))));
    await expect(engine.prepare("ł")).rejects.toThrow("offline");
    expect(engine.isReady("ł")).toBe(false);
    online = true;
    await engine.prepare("ł");
    expect(engine.isReady("ł")).toBe(true);
  });

  it("loads the small fonts with the page, and the common Japanese letters on the Japanese pages", () => {
    const size = (locale: string) => preloadedFonts(locale).reduce((sum, id) => sum + readFileSync(new URL(`../public/fonts/${FONTS_VERSION}/${FONTS.find((f) => f.id === id)!.file}`, import.meta.url)).length, 0);
    expect(size("ar")).toBeLessThan(600_000);
    expect(preloadedFonts("ja")).toContain("japanese");
    expect(preloadedFonts("en")).not.toContain("japanese");
  });
});

describe("layout", () => {
  it("connects Arabic letters and writes them from right to left", () => {
    const word = line("بيت");
    expect(word.direction).toBe("rtl");
    expect(onPage("بيت")).toBe("تيب");
    const alone = ["ب", "ي", "ت"].map((c) => line(c).glyphs[0].gid);
    const joined = [...word.glyphs].reverse().map((g) => g.gid);
    for (const i of [0, 1, 2]) expect(joined[i], "ب ي ت".split(" ")[i]).not.toBe(alone[i]);
  });

  it("puts Arabic, Latin, numbers, and brackets on one line in the correct order", () => {
    // A reader sees "Ltd (12) سعد". In a right-to-left line the character ")" closes at the left, so it has the shape "(".
    const glyphs = line("سعد (12) Ltd").glyphs;
    expect(glyphs.map((g) => g.text).join("")).toBe("Ltd )12( دعس");
    const arabic = engine.fonts.find((f) => f.id === "arabic")!.shaping; // the brackets take the font of the name
    const shape = (char: string) => arabic.glyphOf(char.codePointAt(0)!);
    expect(glyphs.find((g) => g.text === ")")!.gid).toBe(shape("("));
    expect(glyphs.find((g) => g.text === "(")!.gid).toBe(shape(")"));
  });

  it("starts a line of numbers at the side of the page language", () => {
    expect(line("2026", "rtl").direction).toBe("rtl");
    expect(line("2026", "ltr").direction).toBe("ltr");
  });

  it("puts the marks above and below their letter", () => {
    const thai = line("กี่").glyphs;
    expect(thai.length).toBeGreaterThanOrEqual(2);
    expect(thai.slice(1).every((g) => g.advance === 0)).toBe(true);
    expect(line("กี่").width).toBeCloseTo(line("ก").width, 5);
  });

  it("knows how high and how low the letters of a line reach", () => {
    const [low, high] = lineExtent(line("H"), engine.fonts);
    expect(low).toBe(0);
    expect(high).toBeGreaterThan(0.65);
    expect(lineExtent(line("ي"), engine.fonts)[0]).toBeLessThan(-0.3); // two dots under the line
  });

  it("breaks long text into lines that fit, and keeps empty lines", () => {
    const text = "هذا نص طويل يحتاج إلى أكثر من سطر واحد English words\n\nshort";
    const lines = layoutText(text, engine.fonts, { maxWidth: 10, direction: "ltr" });
    expect(lines.length).toBeGreaterThan(4);
    for (const l of lines) expect(l.width).toBeLessThanOrEqual(10);
    expect(lines.at(-2)!.glyphs).toEqual([]);
    expect(lines.at(-1)!.direction).toBe("ltr");
    const letters = (s: string) => [...s.replace(/\s/g, "")].sort().join("");
    expect(letters(lines.flatMap((l) => l.glyphs.map((g) => g.text)).join(""))).toBe(letters(text));
  });

  it("breaks a word that is wider than the line", () => {
    const lines = layoutText("Supercalifragilisticexpialidocious", engine.fonts, { maxWidth: 4, direction: "ltr" });
    expect(lines.length).toBeGreaterThan(3);
    for (const l of lines) expect(l.width).toBeLessThanOrEqual(4);
  });

  it("cleans the text: composed letters, one kind of line end, no control characters", () => {
    expect(cleanText("e\u0301\r\nb\u0007\tc\u2028d")).toBe("é\nb  c\nd");
  });
});
