// Layout of a text box in the editor: which font draws it, the lines, and
// their places. The editor shows this result, and edit.ts writes it into the
// file, so the two are the same.
//
// Text with only WinAnsi letters (English and Western European languages)
// uses a standard PDF font, which needs no font file. Other text uses the
// fonts of the text engine for the full box.

import { StandardFontEmbedder, StandardFonts } from "pdf-lib";
import { directionOf, type Direction } from "@/lib/text/bidi";
import { cleanText, layoutText, wrapParagraph, type LoadedFont, type TextLine } from "@/lib/text/layout";

export type EditFont = "Helvetica" | "Times" | "Courier";

export const FONT_NAMES: Record<EditFont, StandardFonts> = {
  Helvetica: StandardFonts.Helvetica,
  Times: StandardFonts.TimesRoman,
  Courier: StandardFonts.Courier,
};

/** Line height as a multiple of the font size. */
export const LINE_HEIGHT = 1.2;
/** The embedded fonts have taller letters: marks above and below, Arabic, Thai. */
export const TALL_LINE_HEIGHT = 1.45;
/** The first baseline below the top of the box, in em. The same for each font, so the text does not jump while the user types. */
export const FIRST_BASELINE = 0.86;

const embedders = new Map<StandardFonts, StandardFontEmbedder>();

/** Letter widths of a standard font. */
export function metricsOf(font: StandardFonts): StandardFontEmbedder {
  let embedder = embedders.get(font);
  if (!embedder) {
    // FontNames of @pdf-lib/standard-fonts has the same values as StandardFonts.
    embedder = StandardFontEmbedder.for(font as unknown as Parameters<typeof StandardFontEmbedder.for>[0]);
    embedders.set(font, embedder);
  }
  return embedder;
}

/** A number or a date reads the same in a right-to-left paragraph. "5 - 3" does not: the text engine puts it in order. */
const PLAIN_NUMBER = /^(\d+([.,:/-]\d+)*)?$/;

let winAnsi: Set<number> | null = null;

/** True when a standard PDF font has all characters of the text. The text must be clean (cleanText). */
export function isWinAnsi(text: string): boolean {
  winAnsi ??= new Set(metricsOf(StandardFonts.Helvetica).encoding.supportedCodePoints);
  for (const char of text) if (char !== "\n" && !winAnsi.has(char.codePointAt(0)!)) return false;
  return true;
}

/**
 * True when a standard PDF font draws the full text box. False: it needs the
 * fonts of the text engine, also for "050 123 4567" on a right-to-left page,
 * because the engine puts the groups of digits in order.
 */
export function isStandard(input: string, direction: Direction): boolean {
  const text = cleanText(input);
  return isWinAnsi(text) && text.split("\n").every((p) => directionOf(p, direction) === "ltr" || PLAIN_NUMBER.test(p));
}

export type BoxLine = {
  /** Left end of the line from the left side of the box, in points. */
  x: number;
  /** Baseline from the top of the box, in points. */
  baseline: number;
  width: number;
} & ({ text: string } | { glyphs: TextLine });

export interface TextBoxLayout {
  /** The standard font, or null for the fonts of the text engine. */
  standard: EditFont | null;
  lines: BoxLine[];
  height: number;
}

export interface TextBoxInput {
  text: string;
  size: number;
  width: number;
  font: EditFont;
  /** Direction of a paragraph with no letters. */
  direction: Direction;
}

export function layoutTextBox({ text: input, size, width, font, direction }: TextBoxInput, fonts: readonly LoadedFont[]): TextBoxLayout {
  const text = cleanText(input);
  const standard = isStandard(text, direction) ? font : null;
  const lineHeight = size * (standard ? LINE_HEIGHT : TALL_LINE_HEIGHT);
  const lines: BoxLine[] = [];
  const add = (lineWidth: number, rtl: boolean, content: { text: string } | { glyphs: TextLine }) =>
    lines.push({ x: rtl ? width - lineWidth : 0, baseline: size * FIRST_BASELINE + lines.length * lineHeight, width: lineWidth, ...content });

  if (standard) {
    const metrics = metricsOf(FONT_NAMES[standard]);
    const measure = (s: string) => metrics.widthOfTextAtSize(s, size);
    for (const paragraph of text.split("\n")) {
      const rtl = directionOf(paragraph, direction) === "rtl";
      for (const [start, end] of wrapParagraph(paragraph, width, (from, to) => measure(paragraph.slice(from, to)))) {
        const line = paragraph.slice(start, end);
        add(measure(line), rtl, { text: line });
      }
    }
  } else {
    for (const line of layoutText(text, fonts, { maxWidth: width / size, direction })) add(line.width * size, line.direction === "rtl", { glyphs: line });
  }
  return { standard, lines, height: Math.max(1, lines.length) * lineHeight };
}
