// Place of the text inside a field. The editor uses the font size, and
// look.ts writes the text at these places into the file. The numbers are
// those of pdf.js and Acrobat, so a filled field looks as in other programs.
//
// As in a text box (text-box.ts), text with only WinAnsi letters uses a
// standard PDF font, and other text the fonts of the text engine.

import { StandardFonts } from "pdf-lib";
import { bidiLevels, directionOf, visualRuns } from "@/lib/text/bidi";
import { splitGraphemes } from "@/lib/text/breaks";
import { cleanText, layoutText, lineExtent, wrapParagraph, type LoadedFont, type TextLine } from "@/lib/text/layout";
import { isWinAnsi, metricsOf } from "../text-box";
import { innerSize, isEmpty, type ChoiceWidget, type FieldValue, type FormWidget, type TextWidget } from "./model";

export const PAD_X = 2;
export const PAD_Y = 1;
/** Line height as a multiple of the font size. */
export const FIELD_LINE_HEIGHT = 1.35;
/** Size when the size follows from the text, and the smallest size that a person can read. */
const MULTILINE_SIZE = 12;
const MIN_SIZE = 4;
const SIZE_STEP = 0.5;
/** From the baseline to the middle of a capital letter, in em. */
const HALF_CAPITAL = 0.36;
/** Lowest and highest point of the letters of a standard font with no accents, in em. */
const STANDARD_EXTENT = [-0.21, 0.73] as const;

/**
 * The standard font that is nearest to a font name of a form ("HelveticaLTStd-Bold",
 * "TiRo", "CoBo"). The font of the form itself can miss letters, or the
 * whole font can miss in the file: then some readers show an empty field.
 */
export function standardFont(name: string): StandardFonts {
  const bold = /bold|black|heavy|^(he|ti|co)b[oi]$/i.test(name);
  if (/cour|mono|typewriter|^co(bo|ob|bi)$/i.test(name)) return bold ? StandardFonts.CourierBold : StandardFonts.Courier;
  if (!/sans/i.test(name) && /times|roman|serif|georgia|garamond|minion|palatino|cambria|^ti(ro|bo|it|bi)$/i.test(name)) return bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman;
  return bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
}

export interface FieldBox {
  width: number;
  height: number;
  multiline: boolean;
  /** Number of cells, or 0. */
  comb: number;
  align: "start" | "center" | "end";
  /** 0: from the height and the text. */
  fontSize: number;
  font: StandardFonts;
}

/** The text of one line: in a standard font, or as the glyphs of the text engine. */
export type LineContent = { text: string } | { glyphs: TextLine };

export type FieldLine = {
  /** Left end and baseline, from the bottom left corner of the field. */
  x: number;
  y: number;
} & LineContent;

export interface FieldText {
  size: number;
  /** False: the field is too small for the text, also with the smallest letters. */
  fits: boolean;
  lines: FieldLine[];
}

/** A line with no place yet. Lengths in em. */
interface Line {
  width: number;
  rtl: boolean;
  low: number;
  high: number;
  content: LineContent;
}

/** Breaks a text into lines that are not wider than `maxWidth` em. */
type Typesetter = (text: string, maxWidth: number) => Line[];

function standardLines(font: StandardFonts): Typesetter {
  const width = (text: string) => metricsOf(font).widthOfTextAtSize(text, 1);
  const [low, high] = STANDARD_EXTENT;
  return (text, maxWidth) =>
    text.split("\n").flatMap((paragraph) =>
      wrapParagraph(paragraph, maxWidth, (start, end) => width(paragraph.slice(start, end))).map(([start, end]) => {
        const line = paragraph.slice(start, end);
        return { width: width(line), rtl: false, low, high, content: { text: line } };
      }),
    );
}

function engineLines(fonts: readonly LoadedFont[]): Typesetter {
  return (text, maxWidth) =>
    layoutText(text, fonts, { maxWidth, direction: "ltr" }).map((glyphs) => {
      const [low, high] = lineExtent(glyphs, fonts);
      return { width: glyphs.width, rtl: glyphs.direction === "rtl", low, high, content: { glyphs } };
    });
}

/** Place the text in the field. The text must be clean (cleanText), and the fonts must have its letters. */
export function layoutFieldText(text: string, box: FieldBox, fonts: readonly LoadedFont[]): FieldText {
  const lay = isWinAnsi(text) ? standardLines(box.font) : engineLines(fonts);
  if (box.comb > 0) return cells(text.replace(/\n/g, " "), box, lay);
  return box.multiline ? paragraphs(text, box, lay) : oneLine(text.replace(/\n/g, " "), box, lay);
}

const ownSize = (box: FieldBox) => box.fontSize || Math.max(MIN_SIZE, (box.height - 2 * PAD_Y) / FIELD_LINE_HEIGHT);

/** The size and the baseline for one row: capital letters in the middle, but nothing outside of the field (the dots of Arabic letters stand low). */
function row(lines: readonly Line[], size: number, box: FieldBox): { size: number; y: number } {
  const low = Math.min(0, ...lines.map((line) => line.low));
  const high = Math.max(0, ...lines.map((line) => line.high));
  const fitting = Math.min(size, Math.max(MIN_SIZE, (box.height - 2 * PAD_Y) / Math.max(high - low, 0.1)));
  const middle = box.height / 2 - HALF_CAPITAL * fitting;
  return { size: fitting, y: Math.max(PAD_Y - low * fitting, Math.min(middle, box.height - PAD_Y - high * fitting)) };
}

function place(line: Line, size: number, box: FieldBox): number {
  const free = box.width - line.width * size;
  if (box.align === "center") return free / 2;
  // "start" is the right side for a right-to-left line.
  return box.align === "end" || line.rtl ? free - PAD_X : PAD_X;
}

function oneLine(text: string, box: FieldBox, lay: Typesetter): FieldText {
  const [line] = lay(text, Infinity);
  const inner = box.width - 2 * PAD_X;
  const own = ownSize(box);
  const { size, y } = row([line], line.width * own > inner ? Math.max(Math.min(MIN_SIZE, own), inner / line.width) : own, box);
  return { size, fits: line.width * size <= inner + 0.01, lines: [{ ...line.content, x: place(line, size, box), y }] };
}

function paragraphs(text: string, box: FieldBox, lay: Typesetter): FieldText {
  const largest = box.fontSize || MULTILINE_SIZE;
  const height = box.height - 2 * PAD_Y;
  const at = (step: number) => {
    const size = Math.max(Math.min(MIN_SIZE, largest), largest - step * SIZE_STEP);
    const lines = lay(text, (box.width - 2 * PAD_X) / size);
    return { size, lines, fits: lines.length * size * FIELD_LINE_HEIGHT <= height + 0.01 };
  };
  // Find the first step that fits: smaller letters never need more room.
  let result = at(0);
  let low = 1;
  let high = Math.max(0, Math.ceil((largest - MIN_SIZE) / SIZE_STEP));
  if (!result.fits && high > 0) {
    result = at(high);
    while (result.fits && low < high) {
      const middle = Math.floor((low + high) / 2);
      const next = at(middle);
      if (next.fits) {
        result = next;
        high = middle;
      } else low = middle + 1;
    }
  }
  const { size, lines, fits } = result;
  // One line always has room in a field that is a little lower than its letters.
  return { size, fits: fits || lines.length === 1, lines: lines.map((line, i) => ({ ...line.content, x: place(line, size, box), y: box.height - PAD_Y - size - i * size * FIELD_LINE_HEIGHT })) };
}

/** The letters from left to right, as they stand on the page: a number in an Arabic text keeps its order. */
function visualLetters(text: string): string[] {
  const levels = bidiLevels(text, directionOf(text, "ltr"));
  return visualRuns(levels, 0, text.length).flatMap(({ start, end, rtl }) => {
    const letters = splitGraphemes(text.slice(start, end));
    return rtl ? letters.reverse() : letters;
  });
}

/** One letter in the middle of each cell. A right-to-left text starts in the last cell. */
function cells(text: string, box: FieldBox, lay: Typesetter): FieldText {
  const cell = box.width / box.comb;
  const letters = splitGraphemes(text);
  const shown = visualLetters(letters.slice(0, box.comb).join(""));
  const rtl = directionOf(text, "ltr") === "rtl";
  const free = box.comb - shown.length;
  const before = box.align === "center" ? Math.floor(free / 2) : box.align === "end" && !rtl ? free : 0;
  const first = rtl ? free - before : before;
  const lines = shown.map((letter) => lay(letter, Infinity)[0]);
  const { size, y } = row(lines, Math.min(ownSize(box), cell * 1.2), box);
  return {
    size,
    fits: letters.length <= box.comb,
    lines: lines.map((line, i) => ({ ...line.content, x: (first + i + 0.5) * cell - (line.width * size) / 2, y })),
  };
}

/** The rows of an open list. `selected`: numbers of the selected options, the first visible one is 0. */
export function listRows({ height, fontSize }: Pick<FieldBox, "height" | "fontSize">, selected: readonly number[]): { size: number; row: number; fits: boolean } {
  const size = fontSize || 12;
  const row = size * FIELD_LINE_HEIGHT;
  // The last visible row can stand half outside of the list.
  return { size, row, fits: selected.every((i) => i >= 0 && PAD_Y + (i + 0.75) * row <= height) };
}

const latest = new WeakMap<TextWidget | ChoiceWidget, { text: string; fonts: readonly LoadedFont[]; result: FieldText }>();

/** The layout that the saved field will have. For text that the loaded fonts cannot write yet: that of an empty field. */
export function shownText(widget: TextWidget | ChoiceWidget, value: string, fonts: readonly LoadedFont[]): FieldText {
  const text = cleanText(value);
  const last = latest.get(widget);
  if (last?.text === text && last.fonts === fonts) return last.result;
  const ready = isWinAnsi(text) || fonts.length > 0;
  const box: FieldBox = { ...(widget.type === "text" ? widget : { ...widget, multiline: false, comb: 0, align: "start" }), ...innerSize(widget) };
  const result = layoutFieldText(ready ? text : "", box, fonts);
  latest.set(widget, { text, fonts, result });
  return result;
}

/** False when a part of the value would not be visible on the page. */
export function fitsField(widget: FormWidget, value: FieldValue, fonts: readonly LoadedFont[]): boolean {
  if (isEmpty(value)) return true;
  if (widget.type === "text") return widget.picture || shownText(widget, String(value), fonts).fits;
  if (widget.type !== "choice") return true;
  const { options, open } = widget;
  const labels = ([] as string[]).concat(value).map((v) => options.findIndex((o) => o.value === v));
  if (open) return listRows({ height: innerSize(widget).height, fontSize: widget.fontSize }, labels.filter((i) => i >= 0)).fits;
  return shownText(widget, ([] as string[]).concat(value).map((v, i) => options[labels[i]]?.label ?? v).join(", "), fonts).fits;
}
