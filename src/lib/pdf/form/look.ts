// The look (appearance stream) of form fields, written with pdf-lib. Each look
// has its own fonts and needs nothing else from the form, so each reader shows
// the same. The fonts that a form names are not always in the file.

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
  type PDFObject,
  PDFOperator,
  PDFRef,
  PDFStream,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextMatrix,
  showText,
  type PDFDocument,
  type PDFFont,
  type PDFOperatorNames,
  type PDFPage,
  type StandardFonts,
} from "pdf-lib";
import { cleanText } from "@/lib/text/layout";
import type { TextEngine } from "@/lib/text/engine";
import type { TextPainter } from "../draw-text";
import { NOT_SHOWN, type Rect } from "./model";
import { layoutFieldText, listRows, PAD_X, PAD_Y, standardFont, type FieldBox, type FieldLine } from "./text-field";

const N = PDFName.of;
const PRINT = 0x04;
// Field flags (/Ff).
const MULTILINE = 1 << 12;
const PASSWORD = 1 << 13;
const RADIO = 1 << 15;
const COMB = 1 << 24;
const PUSH_BUTTON = 1 << 16;
const COMBO = 1 << 17;

/** One field widget on a page, with its dictionary. */
export interface WidgetDict {
  page: PDFPage;
  /** 0-based. */
  pageIndex: number;
  /** The entry of the page: a reference, or the dictionary itself. */
  entry: PDFObject;
  dict: PDFDict;
}

export function widgetsOf(doc: PDFDocument): WidgetDict[] {
  return doc.getPages().flatMap((page, pageIndex) => {
    const annots = page.node.Annots();
    if (!annots) return [];
    return annots.asArray().flatMap((entry): WidgetDict[] => {
      const dict = doc.context.lookup(entry);
      return dict instanceof PDFDict && dict.lookup(N("Subtype")) === N("Widget") && (dict.lookup(N("Rect")) as PDFArray | undefined)?.size?.() === 4 ? [{ page, pageIndex, entry, dict }] : [];
    });
  });
}

export function rectOf(dict: PDFDict): Rect {
  const [x1, y1, x2, y2] = dict.lookup(N("Rect"), PDFArray).asArray().map((n) => numberOf(dict.context.lookup(n)));
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** The dictionaries from the widget up to the top of the field tree. */
function ancestry(dict: PDFDict): PDFDict[] {
  const chain: PDFDict[] = [];
  for (let at: PDFDict | undefined = dict; at && chain.length < 32; at = at.lookupMaybe(N("Parent"), PDFDict)) chain.push(at);
  return chain;
}

/** An entry that a field can take from its parents. */
export function inherited(dict: PDFDict, key: string) {
  for (const at of ancestry(dict)) {
    const value = at.lookup(N(key));
    if (value !== undefined) return value;
  }
  return undefined;
}

/** True when the field has a value or selected rows. A default value (/DV) is none: it is for a "reset" button. */
export const hasValue = (dict: PDFDict) => ["V", "I"].some((key) => inherited(dict, key) !== undefined);

/** True for a button with the state "on". */
export const isOn = (dict: PDFDict) => {
  const state = dict.lookup(N("AS"));
  return state instanceof PDFName && state !== N("Off");
};

/** The dictionary that holds the value of the field: the widget, or its parent when several widgets are one field. */
export const holderOf = (dict: PDFDict): PDFDict => ancestry(dict).find((at) => at.has(N("T"))) ?? dict;

const numberOf = (value: unknown, fallback = 0) => (value instanceof PDFNumber ? value.asNumber() : fallback);

/** The text of a string or a name, or null for another kind of object. */
function textOf(value: unknown): string | null {
  if (value instanceof PDFName) return value.decodeText();
  if (!(value instanceof PDFString || value instanceof PDFHexString)) return null;
  const bytes = value.asBytes();
  // The mark of UTF-8, new in PDF 2.0: pdf-lib does not know it.
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes);
  return value.decodeText();
}

/** The fields that scripts calculate (/CO). */
export function calculatedFields({ catalog, context }: PDFDocument): Set<unknown> {
  const order = (catalog.lookup(N("AcroForm")) as PDFDict | undefined)?.lookup?.(N("CO"));
  return new Set(order instanceof PDFArray ? order.asArray().map((field) => context.lookup(field)) : []);
}

/** Name of the field of a widget: the names of its parents and its own, with dots. */
export function fieldName(dict: PDFDict): string {
  return ancestry(dict)
    .flatMap((at) => textOf(at.lookup(N("T"))) ?? [])
    .reverse()
    .join(".");
}

const flagsOf = (dict: PDFDict) => numberOf(inherited(dict, "Ff"));
export const isPassword = (dict: PDFDict) => fieldType(dict) === "Tx" && Boolean(flagsOf(dict) & PASSWORD);
export const fieldType = (dict: PDFDict) => textOf(inherited(dict, "FT")) ?? "";
export const isPushButton = (dict: PDFDict) => fieldType(dict) === "Btn" && Boolean(flagsOf(dict) & PUSH_BUTTON);
/** False for a widget that no viewer shows. */
export const isVisible = (dict: PDFDict) => !(numberOf(dict.lookup(N("F"))) & NOT_SHOWN);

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

/** The text that the look of a text field or a list must show, or null when the value is of another kind. */
export function textToShow(dict: PDFDict): string | null {
  const value = inherited(dict, "V");
  const parts = value === undefined ? [] : (value instanceof PDFArray ? value.asArray().map((v) => dict.context.lookup(v)) : [value]).map(textOf);
  if (!parts.every((part) => part !== null)) return null;
  if (isPassword(dict)) return "*".repeat(parts.join("").length);
  if (fieldType(dict) === "Tx") return cleanText(parts.join("\n"));
  const options = optionsOf(dict);
  if (!(flagsOf(dict) & COMBO)) return options.map((o) => o.label).join("\n"); // an open list shows all options
  return parts.map((v) => options.find((o) => o.value === v)?.label ?? cleanText(v)).join(", ");
}

/** The states of a check box or a radio button that have a look, without "Off". */
export function onStates(dict: PDFDict): PDFName[] {
  const normal = dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N"));
  return normal instanceof PDFDict ? normal.keys().filter((key) => key !== N("Off")) : [];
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

/** Font, size, and color operator of the default appearance of a field ("/Helv 9 Tf 0 g"). */
function defaultAppearance(doc: PDFDocument, dict: PDFDict): { font: StandardFonts; size: number; color: string } {
  const form = doc.catalog.lookup(N("AcroForm"));
  const text = textOf(inherited(dict, "DA")) ?? (form instanceof PDFDict ? textOf(form.lookup(N("DA"))) : null) ?? "";
  const [, name = "", number = "0"] = /\/(\S*)\s+([-\d.]+)\s+Tf/.exec(text) ?? [];
  const size = Number(number);
  const color = /(?:[-\d.]+\s+){3}rg|(?:[-\d.]+\s+){4}k|[-\d.]+\s+g(?![a-z])/.exec(text)?.[0] ?? "0 g";
  return { font: standardFont(name), size: Number.isFinite(size) ? Math.abs(size) : 0, color };
}

/** What a new look shows. */
export interface DrawnText {
  text: string;
  /** False: a part of the text is outside of the field. */
  fits: boolean;
}

export class FieldLooks {
  constructor(
    private readonly doc: PDFDocument,
    private readonly engine: TextEngine,
    private readonly painter: TextPainter,
    private readonly fontFor: (name: StandardFonts) => PDFFont,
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

  /** Operators that show a line. `keyOf` gives the name of a font in the resources of the look. */
  private line(line: FieldLine, size: number, font: StandardFonts, keyOf: (ref: PDFRef) => PDFName): PDFOperator[] {
    if ("glyphs" in line) return this.painter.line(line.glyphs, line.x, line.y, size, keyOf);
    if (!line.text) return [];
    const standard = this.fontFor(font);
    return [setFontAndSize(keyOf(standard.ref), +size.toFixed(3)), setTextMatrix(1, 0, 0, 1, +line.x.toFixed(3), +line.y.toFixed(3)), showText(standard.encodeText(line.text))];
  }

  /** What decides the place of the text in a field. */
  private setting(dict: PDFDict, { width, height }: { width: number; height: number }): { box: FieldBox; isList: boolean; color: string } {
    const { font, size: fontSize, color } = defaultAppearance(this.doc, dict);
    const flags = flagsOf(dict);
    const isText = fieldType(dict) === "Tx";
    const alignment = isText ? numberOf(inherited(dict, "Q")) : 0;
    const box: FieldBox = {
      width,
      height,
      multiline: isText && Boolean(flags & MULTILINE),
      comb: isText && flags & COMB ? numberOf(inherited(dict, "MaxLen")) : 0,
      align: alignment === 1 ? "center" : alignment === 2 ? "end" : "start",
      fontSize,
      font,
    };
    return { box, isList: !isText && !(flags & COMBO), color };
  }

  /** The options of an open list from its first visible row, and the numbers of the selected ones. */
  private list(dict: PDFDict) {
    const value = inherited(dict, "V");
    const values = (value instanceof PDFArray ? value.asArray().map((v) => dict.context.lookup(v)) : [value]).map(textOf);
    const all = optionsOf(dict);
    const first = numberOf(inherited(dict, "TI"));
    return { options: all.slice(first), selected: all.flatMap((option, i) => (values.includes(option.value) ? [i - first] : [])) };
  }

  /** False when a part of the text would be outside of the field. The engine must have the fonts for the text. */
  fits(dict: PDFDict, text: string): boolean {
    const { box, isList } = this.setting(dict, this.frame(dict));
    return isList ? listRows(box, this.list(dict).selected).fits : layoutFieldText(text, box, this.engine.fonts).fits;
  }

  /** Write the look of a text field or a list. The engine must have the fonts for the text. */
  drawText(dict: PDFDict, text: string): DrawnText {
    const { width, height, matrix, mk } = this.frame(dict);
    const { box, isList, color } = this.setting(dict, { width, height });
    const { font } = box;
    const fonts = new Map<PDFRef, PDFName>();
    const keyOf = (ref: PDFRef) => {
      let key = fonts.get(ref);
      if (!key) fonts.set(ref, (key = N(`F${fonts.size + 1}`)));
      return key;
    };
    const content: PDFOperator[] = [];
    let marked: PDFOperator[] = [];
    let drawn: DrawnText;

    if (isList) {
      const { options, selected } = this.list(dict);
      const { size, row, fits } = listRows(box, selected);
      // Blue bars behind the selected options, in the color that pdf.js and Acrobat use.
      const bars = selected.filter((i) => i >= 0).map((i) => raw(`${PAD_Y} ${height - PAD_Y - (i + 1) * row} ${width - 2 * PAD_Y} ${row} re f`));
      if (bars.length > 0) marked = [raw("0.600006 0.756866 0.854904 rg"), ...bars];
      options.forEach((option, i) => {
        const [line] = layoutFieldText(option.label.replace(/\n/g, " "), { ...box, fontSize: size, width: Infinity }, this.engine.fonts).lines;
        const rtl = "glyphs" in line && line.glyphs.direction === "rtl";
        content.push(...this.line({ ...line, x: rtl ? width - PAD_X - line.glyphs.width * size : PAD_X, y: height - PAD_Y - size - i * row }, size, font, keyOf));
      });
      drawn = { text: options.map((o) => o.label).join("\n"), fits };
    } else {
      const { size, fits, lines } = layoutFieldText(text, box, this.engine.fonts);
      for (const line of lines) content.push(...this.line(line, size, font, keyOf));
      drawn = { text: lines.map((line) => ("glyphs" in line ? line.glyphs.glyphs.map((g) => g.text).join("") : line.text)).join("\n"), fits };
    }

    const operators = [
      raw("/Tx BMC"),
      pushGraphicsState(),
      ...this.box(dict, width, height, mk),
      ...marked,
      beginText(),
      raw(color),
      ...content,
      endText(),
      popGraphicsState(),
      raw("EMC"),
    ];
    dict.set(N("AP"), this.doc.context.obj({ N: this.form(operators, width, height, matrix, fonts) }));
    return drawn;
  }

  /** Write the looks of a check box or a radio button that has none: two lines, or a disc, for `state`. */
  drawButton(dict: PDFDict, state: PDFName) {
    const { width, height, matrix, mk } = this.frame(dict);
    const { context } = this.doc;
    const s = Math.min(width, height);
    const at = (x: number, y: number) => `${(width / 2 + x * s).toFixed(2)} ${(height / 2 + y * s).toFixed(2)}`;
    const k = 0.2 * 0.5523;
    const mark = flagsOf(dict) & RADIO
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
 * Make fields a part of their page: draw each one there, as a reader shows it
 * (PDF 32000-1, 12.5.5), and remove it from the form. Buttons that are not
 * for print, for example "Reset", go away.
 */
export function flattenFields(doc: PDFDocument, widgets: readonly WidgetDict[]) {
  for (const { page, dict } of widgets) {
    const look = !isVisible(dict) || (isPushButton(dict) && !(numberOf(dict.lookup(N("F"))) & PRINT)) ? null : currentLook(dict);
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
    const rect = rectOf(dict);
    // The reader fits the box of the look into the rectangle of the widget. The matrix of the look itself applies when it is drawn.
    const fit = multiply([1, 0, 0, 1, -left, -bottom], [(rect[2] - rect[0]) / width, 0, 0, (rect[3] - rect[1]) / height, rect[0], rect[1]]);
    look.stream.dict.set(N("Type"), N("XObject"));
    look.stream.dict.set(N("Subtype"), N("Form"));
    const name = page.node.newXObject("Field", look.ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(fit[0], fit[1], fit[2], fit[3], fit[4], fit[5]), drawObject(name), popGraphicsState());
  }

  const gone = new Set(widgets.map((w) => w.dict));
  const rest = (list: PDFArray) => list.asArray().filter((entry) => !gone.has(doc.context.lookup(entry) as PDFDict));
  for (const page of new Set(widgets.map((w) => w.page))) {
    const annots = rest(page.node.Annots()!);
    if (annots.length > 0) page.node.set(N("Annots"), doc.context.obj(annots));
    else page.node.delete(N("Annots"));
  }
  // A field with no widget left goes away too, and so on up to the form.
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  const owners: [PDFDict, string][] = [...parentsOf(widgets).map((dict): [PDFDict, string] => [dict, "Kids"]), ...(form ? [[form, "Fields"] as [PDFDict, string]] : [])];
  for (const [owner, key] of owners) {
    const list = owner.lookup(N(key));
    if (!(list instanceof PDFArray)) continue;
    const left = rest(list);
    if (left.length > 0) owner.set(N(key), doc.context.obj(left));
    else if (owner === form) doc.catalog.delete(N("AcroForm"));
    else gone.add(owner);
  }
  // The order of the calculations names fields too.
  const order = form?.lookup(N("CO"));
  if (order instanceof PDFArray) form!.set(N("CO"), doc.context.obj(rest(order)));
}

/**
 * The form of the document, with the field of each widget in its list. Some
 * programs copy pages and leave the form behind: then the fields are on the
 * page, but no reader finds them.
 */
export function completeForm(doc: PDFDocument, widgets: readonly WidgetDict[]): PDFDict {
  const { context, catalog } = doc;
  let form = catalog.lookup(N("AcroForm"));
  if (!(form instanceof PDFDict)) catalog.set(N("AcroForm"), context.register((form = context.obj({}))));
  let fields = (form as PDFDict).lookup(N("Fields"));
  if (!(fields instanceof PDFArray)) (form as PDFDict).set(N("Fields"), (fields = context.obj([])));
  const known = new Set((fields as PDFArray).asArray().map((field) => context.lookup(field)));
  for (const { entry, dict } of widgets) {
    const [root, below] = ancestry(dict).reverse();
    if (known.has(root)) continue;
    known.add(root);
    (fields as PDFArray).push(below ? below.get(N("Parent"))! : entry);
  }
  return form as PDFDict;
}

/** The parents of the widgets, each one before its own parent. */
function parentsOf(widgets: readonly WidgetDict[]): PDFDict[] {
  const depths = new Map<PDFDict, number>();
  for (const { dict } of widgets) ancestry(dict).slice(1).forEach((at, i, all) => depths.set(at, all.length - i));
  return [...depths].sort((a, b) => b[1] - a[1]).map(([dict]) => dict);
}
