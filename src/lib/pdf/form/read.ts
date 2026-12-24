import type { PDFDocumentProxy, PDFPageProxy } from "../pdfjs";
import { isEmpty, NOT_SHOWN, sameValue, type ButtonWidget, type ChoiceWidget, type FieldValue, type FormWidget, type PdfForm, type Permissions, type TextWidget } from "./model";
import { standardFont } from "./text-field";

// Permission bits of the encryption dictionary (PDF 32000-1, table 22), as in PermissionFlag of pdf.js.
const MODIFY_CONTENTS = 0x08;
const MODIFY_ANNOTATIONS = 0x20;
const FILL_FORMS = 0x100;

/** The parts of a pdf.js widget annotation that the editor uses. pdf.js has no types for them. */
interface Annotation {
  id: string;
  subtype: string;
  fieldType: "Tx" | "Btn" | "Ch" | "Sig" | null;
  fieldName: string;
  fieldValue: string | string[] | null;
  defaultFieldValue: string | string[] | null;
  alternativeText: string;
  rect: [number, number, number, number];
  rotation: number;
  hidden: boolean;
  hasAppearance: boolean;
  annotationFlags: number;
  fieldFlags: number;
  readOnly: boolean;
  required: boolean;
  password: boolean;
  multiLine?: boolean;
  comb?: boolean;
  maxLen?: number;
  textAlignment?: number;
  datetimeFormat?: string;
  defaultAppearanceData?: { fontName: string; fontSize: number; fontColor: ArrayLike<number> };
  textContent?: string[];
  checkBox?: boolean;
  radioButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  combo?: boolean;
  multiSelect?: boolean;
}

/** Field flag of a drop-down list with a text box. */
const EDIT = 1 << 18;

function hex(color: ArrayLike<number> | undefined): string {
  if (!color) return "#000000";
  return `#${Array.from(color, (n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

function readWidget(a: Annotation, page: PDFPageProxy, index: number, calculated: ReadonlySet<string>, signedFile: boolean): FormWidget | null {
  if (a.subtype !== "Widget" || a.hidden || a.annotationFlags & NOT_SHOWN) return null;
  const viewport = page.getViewport({ scale: 1 });
  const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]) as number[];
  const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]) as number[];
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  if (w < 1 || h < 1) return null;
  const base = {
    id: a.id,
    field: a.fieldName || a.id,
    name: a.fieldName || a.id,
    page: index,
    rect: a.rect,
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w,
    h,
    // A field turns its content against the page (MK /R, counterclockwise); the page itself turns clockwise.
    turn: (((page.rotate - (a.rotation || 0)) % 360) + 360) % 360,
    label: a.alternativeText,
    // A calculated field is often locked, because a script writes it. No script runs here, so the user can type the value.
    readOnly: a.password || (a.readOnly && !calculated.has(a.id)),
    required: a.required,
  };
  const fontSize = a.defaultAppearanceData?.fontSize ?? 0;
  const font = standardFont(a.defaultAppearanceData?.fontName ?? "");
  const color = hex(a.defaultAppearanceData?.fontColor);

  switch (a.fieldType) {
    case "Tx": {
      const maxLength = a.maxLen ?? 0;
      const widget: TextWidget = {
        ...base,
        type: "text",
        multiline: a.multiLine === true,
        comb: a.comb ? maxLength : 0,
        maxLength,
        align: a.textAlignment === 1 ? "center" : a.textAlignment === 2 ? "end" : "start",
        fontSize,
        font,
        color,
        hint: a.datetimeFormat ?? "",
        picture: a.password,
      };
      return widget;
    }
    case "Btn": {
      if (!a.checkBox && !a.radioButton) return null; // a push button starts a script
      // pdf.js draws a button with its own turn already applied, so only the turn of the page is left.
      const widget: ButtonWidget = { ...base, turn: page.rotate, type: a.checkBox ? "check" : "radio", on: (a.checkBox ? a.exportValue : a.buttonValue) ?? "" };
      return widget.on ? widget : null;
    }
    case "Ch": {
      const widget: ChoiceWidget = {
        ...base,
        type: "choice",
        options: (a.options ?? []).map((o) => ({ value: o.exportValue, label: o.displayValue })),
        open: !a.combo,
        editable: a.combo === true && Boolean(a.fieldFlags & EDIT),
        multiple: a.multiSelect === true,
        fontSize,
        font,
        color,
      };
      return widget;
    }
    case "Sig":
      return { ...base, type: "signature", signed: signedFile && a.hasAppearance };
    default:
      return null;
  }
}

function readValue(widget: FormWidget, a: Annotation): FieldValue {
  if (widget.type === "choice") return ([] as string[]).concat(a.fieldValue ?? []);
  const value = Array.isArray(a.fieldValue) ? (a.fieldValue[0] ?? "") : (a.fieldValue ?? "");
  return (widget.type === "check" || widget.type === "radio") && value === "Off" ? "" : value;
}

/** True when the look of the widget shows the value: then it is in the file. */
function looksLike(value: FieldValue, a: Annotation): boolean {
  const plain = (text: string) => text.replace(/\s/g, "");
  return plain((a.textContent ?? []).join("")).includes(plain(String(value)));
}

async function readPermissions(doc: PDFDocumentProxy, encrypted: boolean): Promise<Permissions> {
  const flags = await doc.getPermissions(); // null: the file permits everything
  const has = (flag: number) => !flags || flags.has(flag);
  return { encrypted, modify: has(MODIFY_CONTENTS), fill: has(FILL_FORMS) || has(MODIFY_ANNOTATIONS) };
}

function count(bytes: Uint8Array, name: string): number {
  const find = new TextEncoder().encode(name);
  let found = 0;
  for (let at = bytes.indexOf(find[0]); at >= 0; at = bytes.indexOf(find[0], at + 1)) {
    if (find.every((byte, i) => bytes[at + i] === byte)) found++;
  }
  return found;
}

/**
 * True when somebody signed the file with a digital signature. pdf.js does not
 * tell it. A signature names the signed bytes in a /ByteRange, which is never
 * compressed. The usage rights that Adobe adds to a form have one too, with the
 * transform method UR3: they are not the signature of a person.
 */
export function hasDigitalSignature(bytes: Uint8Array): boolean {
  return count(bytes, "/ByteRange") > count(bytes, "/TransformMethod/UR3") + count(bytes, "/TransformMethod /UR3");
}

export interface ReadForm {
  form: PdfForm;
  /** The value that pdf.js gives for each widget. */
  values: ReadonlyMap<FormWidget, FieldValue>;
  /** The text that the look of each text field shows, when pdf.js can read it. */
  texts: ReadonlyMap<FormWidget, string>;
  /**
   * Widgets that possibly have no value of their own. pdf.js gives an empty
   * field its default value, or what it finds under a similar name in the XFA
   * copy of the form. Other programs show nothing there.
   */
  unsure: ReadonlySet<FormWidget>;
  /** False when scripts calculate fields that pdf.js knows by another number than their widgets. */
  knowsCalculated: boolean;
}

/** Read the fields of a document that is open in pdf.js. `bytes` is the same file. */
export async function readForm(doc: PDFDocumentProxy, bytes: Uint8Array, signal?: AbortSignal): Promise<ReadForm> {
  const [{ info }, calculationOrder] = await Promise.all([doc.getMetadata(), doc.getCalculationOrderIds()]);
  const facts = info as { IsXFAPresent?: boolean; IsSignaturesPresent?: boolean; EncryptFilterName?: string | null };
  const signed = Boolean(facts.IsSignaturesPresent) && hasDigitalSignature(bytes);
  const calculated = new Set(calculationOrder ?? []);
  const widgets: FormWidget[] = [];
  const values = new Map<FormWidget, FieldValue>();
  const texts = new Map<FormWidget, string>();
  const unsure = new Set<FormWidget>();
  /** Text fields with a value and a look that has no letters. */
  const mute: TextWidget[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    signal?.throwIfAborted();
    const page = await doc.getPage(n);
    for (const annotation of (await page.getAnnotations()) as Annotation[]) {
      const widget = readWidget(annotation, page, n - 1, calculated, signed);
      if (!widget) continue;
      widgets.push(widget);
      if (widget.type === "signature") continue;
      if (annotation.textContent) texts.set(widget, annotation.textContent.join(" "));
      const value = readValue(widget, annotation);
      values.set(widget, value);
      if (isEmpty(value)) continue;
      const foreign = facts.IsXFAPresent || sameValue(value, annotation.defaultFieldValue ?? "");
      if (foreign && !looksLike(value, annotation)) unsure.add(widget);
      if (widget.type === "text" && annotation.hasAppearance && !texts.get(widget)?.trim()) mute.push(widget);
    }
  }
  // pdf.js gives no text at all when the file says that its looks are not up to date.
  if (texts.size > 0) for (const widget of mute) widget.picture = true;
  const form: PdfForm = {
    widgets,
    initial: valuesOfFields(values),
    permissions: await readPermissions(doc, Boolean(facts.EncryptFilterName)),
    dynamicXfa: Boolean(facts.IsXFAPresent) && widgets.every((w) => w.type === "signature"),
    calculates: calculated.size > 0,
    signed,
  };
  const ids = new Set(widgets.map((w) => w.id));
  return { form, values, texts, unsure, knowsCalculated: [...calculated].every((id) => ids.has(id)) };
}

/** The value of each field: that of its first widget with a value. */
export function valuesOfFields(values: ReadonlyMap<FormWidget, FieldValue>): Map<string, FieldValue> {
  const out = new Map<string, FieldValue>();
  for (const [{ field }, value] of values) if (isEmpty(out.get(field))) out.set(field, value);
  return out;
}
