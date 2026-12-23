// Turns text into lines of positioned glyphs. The preview in the editor and
// the saved PDF both draw this result, so they show the same thing.
//
// Lengths are in units of the em: multiply by the font size.

import { bidiLevels, directionOf, visualRuns, type Direction } from "./bidi";
import { breakPieces, splitGraphemes } from "./breaks";
import type { FontId } from "./fonts";
import type { ShapingFont } from "./harfbuzz";
import type { TrueTypeFont } from "./truetype";

export type { Direction } from "./bidi";

export interface PlacedGlyph {
  font: FontId;
  gid: number;
  /** Position of the glyph origin, from the left end of the line and up from the baseline. */
  x: number;
  y: number;
  advance: number;
  /** The characters that this glyph shows. Empty when another glyph of the group has them. */
  text: string;
  rtl: boolean;
}

export interface TextLine {
  glyphs: PlacedGlyph[];
  width: number;
  /** Right to left: the line starts at the right side of its box. */
  direction: Direction;
}

export interface LoadedFont {
  id: FontId;
  shaping: ShapingFont;
  outlines: TrueTypeFont;
}

export interface LayoutOptions {
  /** Longest line, in em. Infinity: one line for each paragraph. */
  maxWidth: number;
  /** Direction of a paragraph that has no letters. */
  direction: Direction;
}

/** Lowest and highest point of the letters of a line, in em from the baseline. */
export function lineExtent(line: TextLine, fonts: readonly LoadedFont[]): [number, number] {
  let low = 0;
  let high = 0;
  for (const glyph of line.glyphs) {
    const [bottom, top] = fonts.find((f) => f.id === glyph.font)!.outlines.extent(glyph.gid);
    low = Math.min(low, glyph.y + bottom);
    high = Math.max(high, glyph.y + top);
  }
  return [low, high];
}

/** Characters that no font has to show: joiners, direction marks, variation selectors, controls. */
const INVISIBLE = /^[\p{Cc}\p{Cf}\p{Variation_Selector}\u115f\u1160\u3164]$/u;
/** Characters that take the font of the text next to them: marks, spaces, digits, punctuation, invisible characters. */
const FOLLOWS = /^[\p{M}\p{Cf}\p{Variation_Selector}\p{Zs}\p{P}\p{Nd}]$/u;

/** One form for text from the user: composed letters, "\n" line ends, no tabs or other control characters. */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?|[\u2028\u2029\v\f]/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\ufeff]/g, "")
    .normalize("NFC");
}

/** The font of each UTF-16 unit of the text. `null`: no loaded font has the character. */
function chooseFonts(text: string, fonts: readonly LoadedFont[]): (LoadedFont | null)[] {
  const out: (LoadedFont | null)[] = [];
  let current: LoadedFont | null = null;
  let leading = 0; // characters before the first letter wait for its font
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const has = (font: LoadedFont) => font.shaping.glyphOf(code) !== 0;
    let font: LoadedFont | null;
    if (INVISIBLE.test(char)) font = current ?? fonts[0];
    else if (FOLLOWS.test(char) && current && has(current)) font = current;
    else font = fonts.find(has) ?? null;

    if (font && !FOLLOWS.test(char)) {
      if (!current) {
        // "(الاسم" and "「山" start with a mark: it takes the font of the first letter when that font has it.
        let at = 0;
        for (const early of text.slice(0, leading)) {
          if (font.shaping.glyphOf(early.codePointAt(0)!) !== 0) for (let i = 0; i < early.length; i++) out[at + i] = font;
          at += early.length;
        }
      }
      current = font;
    }
    if (!current) leading += char.length;
    for (let i = 0; i < char.length; i++) out.push(font);
  }
  return out;
}

/** False for a line end and for characters that show nothing. */
export function needsFont(char: string): boolean {
  return char !== "\n" && !INVISIBLE.test(char);
}

/** The characters that no loaded font can write, each one time. */
export function missingCharacters(text: string, fonts: readonly LoadedFont[]): string[] {
  const missing = new Set<string>();
  for (const char of cleanText(text)) {
    if (needsFont(char) && !fonts.some((f) => f.shaping.glyphOf(char.codePointAt(0)!) !== 0)) missing.add(char);
  }
  return [...missing];
}

/** Shape one line: a range of the paragraph. */
function shapeLine(paragraph: string, levels: Uint8Array, chosen: (LoadedFont | null)[], fonts: readonly LoadedFont[], start: number, end: number): { glyphs: PlacedGlyph[]; width: number } {
  const glyphs: PlacedGlyph[] = [];
  let x = 0;
  for (const run of visualRuns(levels, start, end)) {
    // Parts of the run with one font, in reading order; a right-to-left run stands in the opposite order.
    const parts: { start: number; end: number; font: LoadedFont }[] = [];
    for (let i = run.start; i < run.end; i++) {
      const font = chosen[i] ?? fonts[0];
      const last = parts[parts.length - 1];
      if (last && last.font === font) last.end = i + 1;
      else parts.push({ start: i, end: i + 1, font });
    }
    if (run.rtl) parts.reverse();
    for (const part of parts) {
      const text = paragraph.slice(part.start, part.end);
      const shaped = part.font.shaping.shape(text, run.rtl);
      const clusters = [...new Set(shaped.map((g) => g.cluster))].sort((a, b) => a - b);
      const named = new Set<number>();
      // The first glyph of a group in reading order names the characters: the last one of a right-to-left run.
      const order = run.rtl ? [...shaped].reverse() : shaped;
      const names = new Map<(typeof shaped)[number], string>();
      for (const g of order) {
        if (named.has(g.cluster)) continue;
        named.add(g.cluster);
        const next = clusters[clusters.indexOf(g.cluster) + 1] ?? text.length;
        names.set(g, text.slice(g.cluster, next));
      }
      for (const g of shaped) {
        glyphs.push({ font: part.font.id, gid: g.gid, x: x + g.dx, y: g.dy, advance: g.advance, text: names.get(g) ?? "", rtl: run.rtl });
        x += g.advance;
      }
    }
  }
  return { glyphs, width: x };
}

/**
 * Break a paragraph into lines that are not wider than `maxWidth`. Returns
 * the range of each line, with no spaces at its end. `measure` gives the
 * width of a range.
 */
export function wrapParagraph(paragraph: string, maxWidth: number, measure: (start: number, end: number) => number): [number, number][] {
  const lines: [number, number][] = [];
  const trimmed = (start: number, end: number) => start + paragraph.slice(start, end).trimEnd().length;
  const fits = (start: number, end: number) => measure(start, trimmed(start, end)) <= maxWidth + 1e-6;
  let start = 0;
  let end = 0;
  const cut = () => {
    if (end > start) lines.push([start, trimmed(start, end)]);
    start = end;
  };
  for (const piece of maxWidth === Infinity ? [paragraph] : breakPieces(paragraph)) {
    if (fits(start, end + piece.length)) {
      end += piece.length;
      continue;
    }
    cut();
    if (fits(start, end + piece.length)) {
      end += piece.length;
      continue;
    }
    // The piece alone is wider than the line: break it between characters.
    for (const char of splitGraphemes(piece)) {
      if (end > start && !fits(start, end + char.length)) cut();
      end += char.length;
    }
  }
  lines.push([start, trimmed(start, end)]);
  return lines;
}

/** Break the text into lines that fit into `maxWidth`, and place each glyph. The text must be clean (cleanText). */
export function layoutText(text: string, fonts: readonly LoadedFont[], { maxWidth, direction }: LayoutOptions): TextLine[] {
  return text.split("\n").flatMap((paragraph) => {
    const base = directionOf(paragraph, direction);
    const levels = bidiLevels(paragraph, base);
    const chosen = chooseFonts(paragraph, fonts);
    const shape = (start: number, end: number) => shapeLine(paragraph, levels, chosen, fonts, start, end);
    return wrapParagraph(paragraph, maxWidth, (start, end) => shape(start, end).width).map(([start, end]) => ({ ...shape(start, end), direction: base }));
  });
}
