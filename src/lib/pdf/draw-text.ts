// Writes the lines of the text engine (src/lib/text/layout.ts) as PDF text
// operators, for the text on a page and for the look of a form field.

import { PDFOperator, PDFOperatorNames, setFontAndSize, setTextMatrix, setTextRise, type PDFDocument, type PDFName, type PDFRef } from "pdf-lib";
import { splitGraphemes } from "@/lib/text/breaks";
import { fontDef, type FontId } from "@/lib/text/fonts";
import type { PlacedGlyph, TextLine } from "@/lib/text/layout";
import type { TrueTypeFont } from "@/lib/text/truetype";
import { EmbeddedFont } from "./embedded-font";

const round3 = (n: number) => +n.toFixed(3);

/** One code of the text string: its place, its own width, and the code itself (4 hex digits). */
interface Shown {
  code: string;
  x: number;
  y: number;
  width: number;
}

export class TextPainter {
  private readonly embedded = new Map<FontId, EmbeddedFont>();

  constructor(
    private readonly doc: PDFDocument,
    private readonly outlines: (id: FontId) => TrueTypeFont,
  ) {}

  private font(id: FontId): EmbeddedFont {
    let font = this.embedded.get(id);
    if (!font) {
      font = new EmbeddedFont(this.doc, this.outlines(id), fontDef(id).name);
      this.embedded.set(id, font);
    }
    return font;
  }

  /**
   * The glyphs of the same letters: one of them has the text, and the others
   * follow it, or come before it in right-to-left text.
   */
  private groups(glyphs: readonly PlacedGlyph[]): PlacedGlyph[][] {
    const groups: PlacedGlyph[][] = [];
    glyphs.forEach((glyph, i) => {
      const last = groups[groups.length - 1];
      const joins = glyph.rtl ? glyphs[i - 1]?.text === "" : glyph.text === "";
      if (last && joins && last[0].rtl === glyph.rtl) last.push(glyph);
      else groups.push([glyph]);
    });
    return groups;
  }

  /**
   * A glyph for more than one letter (the Arabic lam-alef, for example) becomes
   * one code for each letter, side by side: readers put right-to-left text in
   * order letter by letter, and one code with two letters comes out reversed.
   */
  private codes(group: readonly PlacedGlyph[]): Shown[] {
    const main = group.find((g) => g.text !== "") ?? group[0];
    const font = this.font(main.font);
    // A mark can stand to the left of its letter, but it takes no room.
    const x = Math.min(...group.filter((g) => g === main || g.advance > 0).map((g) => g.x));
    const width = group.length === 1 ? this.outlines(main.font).advance(main.gid) : Math.max(...group.map((g) => g.x + g.advance)) - x;
    const parts = group.map((g) => ({ gid: g.gid, x: g.x - x, y: g.y - main.y }));
    const letters = main.rtl ? splitGraphemes(main.text) : [main.text];
    const part = width / Math.max(1, letters.length);
    if (letters.length < 2) return [{ code: font.code(parts, main.text, width), x, y: main.y, width }];
    return letters.reverse().map((letter, i) => ({
      code: font.code(i === 0 ? parts : [], letter, part),
      x: x + i * part,
      y: main.y,
      width: part,
    }));
  }

  /** Operators (inside BT … ET) for one line. `x` is the left end, `y` the baseline. `fontKey` gives the name of a font in the resources. */
  line(line: TextLine, x: number, y: number, size: number, fontKey: (ref: PDFRef) => PDFName): PDFOperator[] {
    const out: PDFOperator[] = [];
    let i = 0;
    while (i < line.glyphs.length) {
      const id = line.glyphs[i].font;
      const start = i;
      while (i < line.glyphs.length && line.glyphs[i].font === id) i++;
      const shown = this.groups(line.glyphs.slice(start, i)).flatMap((group) => this.codes(group));
      out.push(setFontAndSize(fontKey(this.font(id).ref), round3(size)), setTextMatrix(1, 0, 0, 1, round3(x + shown[0].x * size), round3(y)));

      // The place after each code is known from its width; the array holds the difference, in thousandths.
      let pen = shown[0].x;
      let rise = 0;
      let array = "";
      let codes = "";
      const flushCodes = () => {
        if (codes) array += `<${codes}>`;
        codes = "";
      };
      const flush = () => {
        flushCodes();
        if (array) out.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [`[${array}]`]));
        array = "";
      };
      for (const s of shown) {
        if (Math.abs(s.y - rise) > 0.0005) {
          flush();
          rise = s.y;
          out.push(setTextRise(round3(rise * size)));
        }
        const move = Math.round((pen - s.x) * 1000);
        if (move !== 0) {
          flushCodes();
          array += move;
          pen -= move / 1000;
        }
        codes += s.code;
        pen += Math.round(s.width * 1000) / 1000;
      }
      flush();
      if (rise !== 0) out.push(setTextRise(0));
    }
    return out;
  }

  /** Write the used fonts into the document. Call it one time, after the last line. */
  finish() {
    for (const font of this.embedded.values()) font.finish();
  }
}
