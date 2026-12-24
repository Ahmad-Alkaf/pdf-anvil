// One font of the text engine inside a PDF document: a Type 0 font with a
// TrueType subset that holds only the glyphs of the text.
//
// Each different pair of glyph and characters gets its own code, so the text
// in the file stays searchable: the ToUnicode map gives the characters of a
// code, and one glyph can stand for different characters. Two or more glyphs
// for the same characters (the Thai "ำ") get one code, because a reader shows
// a code with no characters as a wrong letter.

import { PDFString, type PDFDocument, type PDFRef } from "pdf-lib";
import type { GlyphPart, SubsetGlyph, TrueTypeFont } from "@/lib/text/truetype";

/** Widths and metrics in a PDF font are in thousandths of the em. */
const UNITS = 1000;

interface Code extends SubsetGlyph {
  text: string;
}

const hex4 = (n: number) => n.toString(16).padStart(4, "0");
const utf16 = (text: string) => Array.from({ length: text.length }, (_, i) => hex4(text.charCodeAt(i))).join("");

export class EmbeddedFont {
  readonly ref: PDFRef;
  private readonly codes: Code[] = [];
  private readonly codeOf = new Map<string, number>();

  constructor(
    private readonly doc: PDFDocument,
    private readonly font: TrueTypeFont,
    private readonly name: string,
  ) {
    this.ref = doc.context.nextRef();
  }

  /** The code of the glyphs that show `text` together. No part: a code with no outline. */
  code(parts: readonly GlyphPart[], text: string, advance: number): string {
    const width = Math.round(advance * UNITS) / UNITS;
    const key = `${parts.map(({ gid, x, y }) => `${gid},${x.toFixed(4)},${y.toFixed(4)}`).join(";")}|${text}|${width}`;
    let code = this.codeOf.get(key);
    if (code === undefined) {
      this.codes.push({ parts, text, advance: width });
      code = this.codes.length; // code 0 is .notdef
      this.codeOf.set(key, code);
    }
    return hex4(code);
  }

  /** Write the font into the document. Call it one time, after the last `code()`. */
  finish() {
    const { context } = this.doc;
    const { metrics } = this.font;
    const file = this.font.subset(this.codes);
    // Six capital letters mark a subset; two different subsets of one font need different ones.
    const tag = String(this.ref.objectNumber).padStart(6, "0").slice(-6).replace(/\d/g, (d) => "ABCDEFGHIJ"[Number(d)]);
    const baseFont = `${tag}+${this.name.replace(/\s+/g, "")}-Regular`;
    const units = (n: number) => Math.round(n * UNITS);
    const descriptor = context.register(
      context.obj({
        Type: "FontDescriptor",
        FontName: baseFont,
        Flags: 4, // symbolic: the codes are glyph numbers
        FontBBox: metrics.bbox.map(units),
        ItalicAngle: 0,
        Ascent: units(metrics.ascent),
        Descent: units(metrics.descent),
        CapHeight: 714,
        StemV: 80,
        FontFile2: context.register(context.flateStream(file, { Length1: file.length })),
      }),
    );
    const descendant = context.register(
      context.obj({
        Type: "Font",
        Subtype: "CIDFontType2",
        BaseFont: baseFont,
        CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
        FontDescriptor: descriptor,
        DW: UNITS,
        W: [1, this.codes.map((c) => units(c.advance))],
        CIDToGIDMap: "Identity",
      }),
    );
    context.assign(
      this.ref,
      context.obj({
        Type: "Font",
        Subtype: "Type0",
        BaseFont: baseFont,
        Encoding: "Identity-H",
        DescendantFonts: [descendant],
        ToUnicode: context.register(context.flateStream(this.toUnicode())),
      }),
    );
  }

  private toUnicode(): string {
    const lines = this.codes.map(({ text }, i) => (text ? `<${hex4(i + 1)}> <${utf16(text)}>` : "")).filter(Boolean);
    const blocks: string[] = [];
    // One block has at most 100 entries.
    for (let i = 0; i < lines.length; i += 100) {
      const part = lines.slice(i, i + 100);
      blocks.push(`${part.length} beginbfchar\n${part.join("\n")}\nendbfchar`);
    }
    return [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange\n<0000> <ffff>\nendcodespacerange",
      ...blocks,
      "endcmap",
      "CMapName currentdict /CMap defineresource pop",
      "end",
      "end",
    ].join("\n");
  }
}
