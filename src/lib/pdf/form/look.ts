// The look (appearance stream) of form fields, written with pdf-lib. pdf.js
// writes the values of a form and the look of a field that needs only the
// letters of the font of the form. This file writes each other look: text in
// other scripts, text that is too long for its field, and check marks of a
// form that has none. Without a look, some readers show an empty field.

import {
  beginText,
  concatTransformationMatrix,
  drawObject,
  endText,
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFRef,
  PDFStream,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  type PDFDocument,
  type PDFOperatorNames,
  type PDFPage,
} from "pdf-lib";
import { cleanText, layoutText } from "@/lib/text/layout";
import type { TextEngine } from "@/lib/text/engine";
import type { TextPainter } from "../draw-text";
import { FIELD_LINE_HEIGHT, layoutFieldText, PAD_X, PAD_Y } from "./text-field";

const N = PDFName.of;
const FLAG_HIDDEN = 0x02;
const FLAG_PRINT = 0x04;
const FLAG_NO_VIEW = 0x20;
// Field flags (/Ff).
const MULTILINE = 1 << 12;
const COMB = 1 << 24;
const PUSH_BUTTON = 1 << 16;
const COMBO = 1 << 17;

/** One field widget on a page, with its dictionary. */
export interface WidgetDict {
  page: PDFPage;
  ref: PDFRef | null;
  dict: PDFDict;
}

export function widgetsOf(doc: PDFDocument): WidgetDict[] {
  return doc.getPages().flatMap((page) => {
    const annots = page.node.Annots();
    if (!annots) return [];
    return annots.asArray().flatMap((entry): WidgetDict[] => {
      const dict = doc.context.lookup(entry);
      if (!(dict instanceof PDFDict) || dict.lookup(N("Subtype")) !== N("Widget")) return [];
      return [{ page, ref: entry instanceof PDFRef ? entry : null, dict }];
    });
  });
}

/** An entry that a field can take from its parents. */
export function inherited(dict: PDFDict, key: string) {
  let at: PDFDict | undefined = dict;
  for (let depth = 0; at && depth < 32; depth++) {
    const value = at.lookup(N(key));
    if (value !== undefined) return value;
    at = at.lookupMaybe(N("Parent"), PDFDict);
  }
  return undefined;
}

const numberOf = (value: unknown, fallback = 0) => (value instanceof PDFNumber ? value.asNumber() : fallback);
const textOf = (value: unknown) => (value instanceof PDFString || value instanceof PDFHexString ? value.decodeText() : null);
export const flagsOf = (dict: PDFDict) => numberOf(inherited(dict, "Ff"));
export const fieldType = (dict: PDFDict) => (inherited(dict, "FT") as PDFName | undefined)?.decodeText?.() ?? "";

/** The stream that a reader draws for the widget now, or null. */
export function currentLook(dict: PDFDict): { ref: PDFRef; stream: PDFStream } | null {
  const context = dict.context;
  const find = (from: PDFDict, key: PDFName) => {
    const raw = from.get(key);
    const value = context.lookup(raw);
    if (value instanceof PDFStream) return { ref: raw instanceof PDFRef ? raw : context.register(value), stream: value };
    return value instanceof PDFDict ? value : null;
  };
  const ap = dict.lookup(N("AP"));
  if (!(ap instanceof PDFDict)) return null;
  const normal = find(ap, N("N"));
  if (!(normal instanceof PDFDict)) return normal;
  const state = dict.lookup(N("AS"));
  const look = state instanceof PDFName ? find(normal, state) : null;
  return look instanceof PDFDict ? null : look;
}

/** Text that a widget without a look must show, or null. */
export function textToDraw(dict: PDFDict): string | null {
  const type = fieldType(dict);
  if (type !== "Tx" && type !== "Ch") return null;
  const value = inherited(dict, "V");
  const values = value instanceof PDFArray ? value.asArray().map((v) => textOf(dict.context.lookup(v)) ?? "") : [textOf(value) ?? ""];
  if (type === "Ch" && !(flagsOf(dict) & COMBO)) return optionsOf(dict).map((o) => o.label).join("\n"); // an open list shows all options
  const text = type === "Ch" ? values.map((v) => optionsOf(dict).find((o) => o.value === v)?.label ?? v).join(", ") : values.join("\n");
  return cleanText(text) || null;
}

function optionsOf(dict: PDFDict): { value: string; label: string }[] {
  const options = inherited(dict, "Opt");
  if (!(options instanceof PDFArray)) return [];
  return options.asArray().map((entry) => {
    const option = dict.context.lookup(entry);
    if (option instanceof PDFArray) return { value: textOf(option.lookup(0)) ?? "", label: cleanText(textOf(option.lookup(1)) ?? "") };
    return { value: textOf(option) ?? "", label: cleanText(textOf(option) ?? "") };
  });
}

const raw = (text: string) => PDFOperator.of(text as PDFOperatorNames);
const COLOR_OPERATOR = { 1: ["g", "G"], 3: ["rg", "RG"], 4: ["k", "K"] } as Record<number, [string, string]>;

/** Operator that sets a color of the widget (/MK), or null. */
function colorOf(mk: PDFDict | undefined, key: "BG" | "BC"): PDFOperator | null {
  const color = mk?.lookup(N(key));
  if (!(color instanceof PDFArray)) return null;
  const names = COLOR_OPERATOR[color.size()];
  if (!names) return null;
  return raw(`${color.asArray().map((n) => numberOf(n)).join(" ")} ${names[key === "BG" ? 0 : 1]}`);
}

/** Font size and color operator of the default appearance of a field ("/Helv 9 Tf 0 g"). */
function defaultAppearance(doc: PDFDocument, dict: PDFDict): { size: number; color: string } {
  const form = doc.catalog.lookup(N("AcroForm"));
  const text = textOf(inherited(dict, "DA")) ?? (form instanceof PDFDict ? textOf(form.lookup(N("DA"))) : null) ?? "";
  const size = Number(/([-\d.]+)\s+Tf/.exec(text)?.[1] ?? 0);
  const color = /(?:[-\d.]+\s+){3}rg|(?:[-\d.]+\s+){4}k|[-\d.]+\s+g(?![a-z])/.exec(text)?.[0] ?? "0 g";
  return { size: Number.isFinite(size) ? Math.abs(size) : 0, color };
}

export class FieldLooks {
  constructor(
    private readonly doc: PDFDocument,
    private readonly engine: TextEngine,
    private readonly painter: TextPainter,
  ) {}

  /** Size of the content of a widget and the matrix that turns it (/MK /R). */
  private frame(dict: PDFDict) {
    const { width: w, height: h } = dict.lookup(N("Rect"), PDFArray).asRectangle();
    const mk = dict.lookupMaybe(N("MK"), PDFDict);
    const turn = ((numberOf(mk?.lookup(N("R"))) % 360) + 360) % 360;
    const width = Math.abs(turn % 180 === 0 ? w : h);
    const height = Math.abs(turn % 180 === 0 ? h : w);
    const matrix = { 0: [1, 0, 0, 1, 0, 0], 90: [0, 1, -1, 0, height, 0], 180: [-1, 0, 0, -1, width, height], 270: [0, -1, 1, 0, 0, width] }[turn] ?? [1, 0, 0, 1, 0, 0];
    return { width, height, matrix, mk };
  }

  /** Background and border of the widget. */
  private box(dict: PDFDict, width: number, height: number, mk: PDFDict | undefined): PDFOperator[] {
    const fill = colorOf(mk, "BG");
    const line = colorOf(mk, "BC");
    const style = dict.lookupMaybe(N("BS"), PDFDict);
    const border = numberOf(style?.lookup(N("W")), 1);
    const out: PDFOperator[] = [];
    if (fill) out.push(fill, raw(`0 0 ${width} ${height} re f`));
    if (line && border > 0) out.push(line, raw(`${border} w ${border / 2} ${border / 2} ${width - border} ${height - border} re S`));
    return out;
  }

  private form(operators: PDFOperator[], width: number, height: number, matrix: number[], fonts: Map<PDFRef, PDFName>): PDFRef {
    const { context } = this.doc;
    const names = context.obj({});
    for (const [ref, name] of fonts) names.set(name, ref);
    return context.register(context.formXObject(operators, { BBox: context.obj([0, 0, width, height]), Matrix: context.obj(matrix), Resources: { Font: names } }));
  }

  /** Write the look of a text field or a list. The engine must have the fonts for the text. */
  drawText(dict: PDFDict, text: string) {
    const { width, height, matrix, mk } = this.frame(dict);
    const { size: fontSize, color } = defaultAppearance(this.doc, dict);
    const flags = flagsOf(dict);
    const isText = fieldType(dict) === "Tx";
    const alignment = numberOf(inherited(dict, "Q"));
    const fonts = new Map<PDFRef, PDFName>();
    const keyOf = (ref: PDFRef) => {
      let key = fonts.get(ref);
      if (!key) fonts.set(ref, (key = N(`F${fonts.size + 1}`)));
      return key;
    };
    const content: PDFOperator[] = [];
    let marked: PDFOperator[] = [];

    if (!isText && !(flags & COMBO)) {
      ({ content: marked } = this.selectedRows(dict, width, height, fontSize || 12));
      const size = fontSize || 12;
      const top = numberOf(inherited(dict, "TI"));
      optionsOf(dict).slice(top).forEach((option, i) => {
        const [line] = layoutText(option.label.replace(/\n/g, " "), this.engine.fonts, { maxWidth: Infinity, direction: "ltr" });
        const x = line.direction === "rtl" ? width - PAD_X - line.width * size : PAD_X;
        content.push(...this.painter.line(line, x, height - PAD_Y - size - i * size * FIELD_LINE_HEIGHT, size, keyOf));
      });
    } else {
      const { size, lines } = layoutFieldText(
        text,
        {
          width,
          height,
          multiline: isText && Boolean(flags & MULTILINE),
          comb: isText && flags & COMB ? numberOf(inherited(dict, "MaxLen")) : 0,
          align: alignment === 1 ? "center" : alignment === 2 ? "end" : "start",
          fontSize,
        },
        this.engine.fonts,
      );
      for (const { line, x, y } of lines) content.push(...this.painter.line(line, x, y, size, keyOf));
    }

    const operators = [
      raw("/Tx BMC"),
      pushGraphicsState(),
      ...this.box(dict, width, height, mk),
      ...marked,
      raw(`${PAD_Y} ${PAD_Y} ${Math.max(0, width - 2 * PAD_Y)} ${Math.max(0, height - 2 * PAD_Y)} re W n`),
      beginText(),
      raw(color),
      ...content,
      endText(),
      popGraphicsState(),
      raw("EMC"),
    ];
    dict.set(N("AP"), this.doc.context.obj({ N: this.form(operators, width, height, matrix, fonts) }));
  }

  /** Blue bars behind the selected options of an open list, in the color that pdf.js and Acrobat use. */
  private selectedRows(dict: PDFDict, width: number, height: number, size: number): { content: PDFOperator[] } {
    const value = inherited(dict, "V");
    const values = (value instanceof PDFArray ? value.asArray().map((v) => dict.context.lookup(v)) : [value]).map(textOf);
    const top = numberOf(inherited(dict, "TI"));
    const row = size * FIELD_LINE_HEIGHT;
    const bars = optionsOf(dict)
      .slice(top)
      .flatMap((option, i) => (values.includes(option.value) ? [raw(`${PAD_Y} ${height - PAD_Y - (i + 1) * row} ${width - 2 * PAD_Y} ${row} re f`)] : []));
    return { content: bars.length > 0 ? [raw("0.600006 0.756866 0.854904 rg"), ...bars] : [] };
  }

  /** Write the "on" look of a check box or a radio button that has none: two lines, or a disc. */
  drawButton(dict: PDFDict, state: PDFName, radio: boolean) {
    const { width, height, matrix, mk } = this.frame(dict);
    const { context } = this.doc;
    const s = Math.min(width, height);
    const at = (x: number, y: number) => `${(width / 2 + x * s).toFixed(2)} ${(height / 2 + y * s).toFixed(2)}`;
    const k = 0.2 * 0.5523;
    const mark = radio
      ? `${at(0.2, 0)} m ${at(0.2, k)} ${at(k, 0.2)} ${at(0, 0.2)} c ${at(-k, 0.2)} ${at(-0.2, k)} ${at(-0.2, 0)} c ${at(-0.2, -k)} ${at(-k, -0.2)} ${at(0, -0.2)} c ${at(k, -0.2)} ${at(0.2, -k)} ${at(0.2, 0)} c f`
      : `${(0.12 * s).toFixed(2)} w 1 J 1 j ${at(-0.28, 0)} m ${at(-0.08, -0.24)} l ${at(0.3, 0.28)} l S`;
    const look = (operators: PDFOperator[]) => this.form([pushGraphicsState(), ...this.box(dict, width, height, mk), ...operators, popGraphicsState()], width, height, matrix, new Map());
    const normal = context.obj({});
    normal.set(N("Off"), look([]));
    normal.set(state, look([raw(`0 g 0 G ${mark}`)]));
    dict.set(N("AP"), context.obj({ N: normal }));
  }
}

/** Multiply two PDF matrices: first `m`, then `n`. */
function multiply(m: number[], n: number[]): number[] {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

/**
 * Lock the form: draw each field on its page, as a reader shows it (PDF
 * 32000-1, 12.5.5), and remove the fields. Buttons that are not for print,
 * for example "Reset", go away.
 */
export function flattenForm(doc: PDFDocument, widgets: readonly WidgetDict[]) {
  for (const { page, dict } of widgets) {
    const flags = numberOf(dict.lookup(N("F")));
    const isButton = fieldType(dict) === "Btn" && Boolean(flagsOf(dict) & PUSH_BUTTON);
    const look = flags & (FLAG_HIDDEN | FLAG_NO_VIEW) || (isButton && !(flags & FLAG_PRINT)) ? null : currentLook(dict);
    if (!look) continue;
    const numbers = (key: string, fallback: number[]) => {
      const array = look.stream.dict.lookup(N(key));
      return array instanceof PDFArray ? array.asArray().map((n) => numberOf(doc.context.lookup(n))) : fallback;
    };
    const matrix = numbers("Matrix", [1, 0, 0, 1, 0, 0]);
    const [x1, y1, x2, y2] = numbers("BBox", [0, 0, 0, 0]);
    const corners = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => [x * matrix[0] + y * matrix[2] + matrix[4], x * matrix[1] + y * matrix[3] + matrix[5]]);
    const left = Math.min(...corners.map((c) => c[0]));
    const bottom = Math.min(...corners.map((c) => c[1]));
    const width = Math.max(...corners.map((c) => c[0])) - left;
    const height = Math.max(...corners.map((c) => c[1])) - bottom;
    if (width === 0 || height === 0) continue;
    const rect = dict.lookup(N("Rect"), PDFArray).asRectangle();
    // The reader fits the box of the look into the rectangle of the widget. The matrix of the look itself applies when it is drawn.
    const fit = multiply([1, 0, 0, 1, -left, -bottom], [Math.abs(rect.width) / width, 0, 0, Math.abs(rect.height) / height, Math.min(rect.x, rect.x + rect.width), Math.min(rect.y, rect.y + rect.height)]);
    look.stream.dict.set(N("Type"), N("XObject"));
    look.stream.dict.set(N("Subtype"), N("Form"));
    const name = page.node.newXObject("Field", look.ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(fit[0], fit[1], fit[2], fit[3], fit[4], fit[5]), drawObject(name), popGraphicsState());
  }
  const fields = new Set(widgets.map((w) => w.dict));
  for (const page of new Set(widgets.map((w) => w.page))) {
    const annots = page.node.Annots();
    const rest = annots?.asArray().filter((entry) => !fields.has(doc.context.lookup(entry) as PDFDict)) ?? [];
    if (rest.length > 0) page.node.set(N("Annots"), doc.context.obj(rest));
    else page.node.delete(N("Annots"));
  }
  doc.catalog.delete(N("AcroForm"));
}

