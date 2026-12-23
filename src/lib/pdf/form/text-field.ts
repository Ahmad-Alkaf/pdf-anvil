// Place of the text inside a field. The editor uses the font size, and
// look.ts writes the text at these places into the file. The numbers are those
// of pdf.js, which writes the fields that have only the letters of the font of
// the form, so both kinds of field look the same.

import { directionOf, type Direction } from "@/lib/text/bidi";
import { splitGraphemes } from "@/lib/text/breaks";
import { cleanText, layoutText, lineExtent, wrapParagraph, type LoadedFont, type TextLine } from "@/lib/text/layout";
import { helveticaWidth, isWinAnsi } from "../text-box";

export const PAD_X = 2;
export const PAD_Y = 1;
/** Line height as a multiple of the font size. */
export const FIELD_LINE_HEIGHT = 1.35;
/** Largest and smallest size when the size follows from the text. */
const MULTILINE_SIZE = 12;
const MIN_SIZE = 4;
/** From the baseline to the middle of a capital letter, in em. */
const HALF_CAPITAL = 0.36;

export interface FieldBox {
  width: number;
  height: number;
  multiline: boolean;
  /** Number of cells, or 0. */
  comb: number;
  align: "start" | "center" | "end";
  /** 0: from the height and the text. */
  fontSize: number;
}

export interface FieldLine {
  line: TextLine;
  /** Left end and baseline, from the bottom left corner of the field. */
  x: number;
  y: number;
}

/** Size of the text in a field: its own size, or one that follows from the height, and smaller when the text does not fit. */
function fittingSize(box: FieldBox, lineWidths: (maxWidth: number) => number[]): number {
  const inner = box.width - 2 * PAD_X;
  const height = box.height - 2 * PAD_Y;
  if (box.comb > 0) return Math.min(box.fontSize || Math.max(MIN_SIZE, height / FIELD_LINE_HEIGHT), (box.width / box.comb) * 1.2);
  if (!box.multiline) {
    const size = box.fontSize || Math.max(MIN_SIZE, height / FIELD_LINE_HEIGHT);
    const [width] = lineWidths(Infinity);
    return width * size > inner ? Math.max(MIN_SIZE, inner / width) : size;
  }
  let size = box.fontSize || MULTILINE_SIZE;
  while (size > MIN_SIZE && lineWidths(inner / size).length * size * FIELD_LINE_HEIGHT > height) size = Math.max(MIN_SIZE, size - 0.5);
  return size;
}

function helveticaLines(text: string, box: FieldBox) {
  return (maxWidth: number) =>
    (box.multiline ? text : text.replace(/\n/g, " ")).split("\n").flatMap((paragraph) => {
      const measure = (start: number, end: number) => helveticaWidth(paragraph.slice(start, end));
      return wrapParagraph(paragraph, maxWidth, measure).map(([start, end]) => measure(start, end));
    });
}

/** Font size that the saved field has. For text that the loaded fonts cannot write yet, the size of an empty field. */
export function fieldFontSize(value: string, box: FieldBox, fonts: readonly LoadedFont[]): number {
  const text = cleanText(value);
  if (isWinAnsi(text)) return fittingSize(box, helveticaLines(text, box));
  return fonts.length > 0 ? layoutFieldText(text, box, fonts).size : fittingSize(box, () => [0]);
}

/**
 * True when pdf.js writes a text of the letters of the form, but not well, so
 * look.ts has to write it: pdf.js keeps the size of a field that is too small
 * for the text, and in a field with cells it does not put the letters in the
 * middle and can cut them.
 */
export function needsOwnLook(value: string, box: FieldBox): boolean {
  const text = cleanText(value);
  if (!isWinAnsi(text)) return false; // pdf.js writes no look for it
  if (box.comb > 0) return text !== "";
  return box.fontSize > 0 && fittingSize(box, helveticaLines(text, box)) < box.fontSize;
}

/** The text must be clean (cleanText). `direction` is for a line with no letters. */
export function layoutFieldText(text: string, box: FieldBox, fonts: readonly LoadedFont[], direction: Direction = "ltr"): { size: number; lines: FieldLine[] } {
  const lay = (value: string, maxWidth: number) => layoutText(value, fonts, { maxWidth, direction });
  const content = box.multiline ? text : text.replace(/\n/g, " ");
  const size = fittingSize(box, (maxWidth) => lay(content, maxWidth).map((line) => line.width));
  const height = box.height - 2 * PAD_Y;

  /** The size and the baseline for one row: capital letters in the middle, but nothing outside of the field (the dots of Arabic letters stand low). */
  const row = (lines: TextLine[]) => {
    const extents = lines.map((line) => lineExtent(line, fonts));
    const low = Math.min(...extents.map((e) => e[0]));
    const high = Math.max(...extents.map((e) => e[1]));
    const fitting = Math.min(size, Math.max(MIN_SIZE, height / Math.max(high - low, 0.1)));
    const middle = box.height / 2 - HALF_CAPITAL * fitting;
    return { size: fitting, y: Math.max(PAD_Y - low * fitting, Math.min(middle, box.height - PAD_Y - high * fitting)) };
  };

  if (box.comb > 0) {
    const cell = box.width / box.comb;
    const letters = splitGraphemes(content).slice(0, box.comb);
    const rtl = directionOf(text, "ltr") === "rtl";
    const first = box.align === "center" ? Math.floor((box.comb - letters.length) / 2) : box.align === "end" && !rtl ? box.comb - letters.length : 0;
    const shaped = letters.map((letter) => lay(letter, Infinity)[0]);
    const { size, y } = row(shaped);
    const lines = shaped.map((line, i) => {
      const place = rtl ? box.comb - 1 - first - i : first + i;
      return { line, x: (place + 0.5) * cell - (line.width * size) / 2, y };
    });
    return { size, lines };
  }

  const place = (line: TextLine, size: number) => {
    const free = box.width - line.width * size;
    if (box.align === "center") return free / 2;
    // "start" is the right side for a right-to-left line.
    return box.align === "end" || line.direction === "rtl" ? free - PAD_X : PAD_X;
  };

  if (!box.multiline) {
    const [line] = lay(content, Infinity);
    const { size, y } = row([line]);
    return { size, lines: [{ line, x: place(line, size), y }] };
  }
  const lines = lay(content, (box.width - 2 * PAD_X) / size);
  return { size, lines: lines.map((line, i) => ({ line, x: place(line, size), y: box.height - PAD_Y - size - i * size * FIELD_LINE_HEIGHT })) };
}
