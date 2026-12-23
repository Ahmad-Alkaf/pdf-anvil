// The fields of a PDF form as the editor needs them. read.ts makes this model
// with pdf.js, and save.ts writes the values back.

/**
 * Value of a field. Text: the text. Check box and radio button: the export
 * value of the button that is on, or "" (none). List: the export values of
 * the selected options.
 */
export type FieldValue = string | string[];
/** Values by field name. Widgets with the same name show the same value. */
export type FieldValues = Readonly<Record<string, FieldValue>>;

interface WidgetBase {
  /** Id of the annotation in pdf.js. */
  id: string;
  /** Name of the field. */
  field: string;
  /** 0-based page index. */
  page: number;
  /** Place on the page as the viewer shows it: points, origin at the top left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Clockwise turn of the content against the page as shown: 0, 90, 180, or 270. */
  turn: number;
  /** The tooltip of the field: what to write there. "" when the form has none. */
  label: string;
  readOnly: boolean;
  required: boolean;
}

export interface TextWidget extends WidgetBase {
  type: "text";
  multiline: boolean;
  /** Cells of equal width, one for each character. 0: not a comb field. */
  comb: number;
  /** Longest text, or 0 for no limit. */
  maxLength: number;
  align: "start" | "center" | "end";
  /** 0: the size follows from the height of the field and the text. */
  fontSize: number;
  color: string;
  /** Date format of the field, for example "mm/dd/yyyy", or "". */
  hint: string;
}

export interface ButtonWidget extends WidgetBase {
  type: "check" | "radio";
  /** Value of the field when this button is on. */
  on: string;
}

export interface ChoiceWidget extends WidgetBase {
  type: "choice";
  options: { value: string; label: string }[];
  /** False: a drop-down list. True: a list that stays open. */
  open: boolean;
  /** The user can also type a value that is not in the list. */
  editable: boolean;
  multiple: boolean;
  fontSize: number;
  color: string;
}

/** Place for a signature. The editor puts a drawn signature there; it does not make a digital signature. */
export interface SignatureWidget extends WidgetBase {
  type: "signature";
  signed: boolean;
}

export type FormWidget = TextWidget | ButtonWidget | ChoiceWidget | SignatureWidget;

/** What to call the field in a message: its tooltip, or the last part of its name ("form1[0].page1[0].First_Name[0]"). */
export function fieldTitle({ label, field }: FormWidget): string {
  return label || (field.split(".").pop() ?? field).replace(/\[\d+\]$/, "").replace(/_/g, " ");
}

/** Size of the content of a widget, before its turn. */
export function innerSize({ w, h, turn }: FormWidget): { width: number; height: number } {
  return turn % 180 === 0 ? { width: w, height: h } : { width: h, height: w };
}

/** What the encryption of the file permits a reader who opens it with no password. */
export interface Permissions {
  encrypted: boolean;
  /** Change the values of form fields. */
  fill: boolean;
  /** Change the pages: put text, images, and drawings on them, or lock the fields. */
  modify: boolean;
}

export interface PdfForm {
  /** In the order of the pages and, on a page, of the file: the order of the Tab key. */
  widgets: FormWidget[];
  /** The values in the file. */
  initial: FieldValues;
  permissions: Permissions;
  /** The form exists only as XFA data (Adobe LiveCycle). No page shows it, and this tool cannot fill it. */
  dynamicXfa: boolean;
  /** Scripts of the file calculate some fields. This tool runs no scripts. */
  calculates: boolean;
  /** The file has a digital signature: a change makes it invalid. */
  signed: boolean;
}

export function sameValue(a: FieldValue | undefined, b: FieldValue | undefined): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  return a === b;
}

/** The fields with another value than in the file. */
export function changedFields(form: PdfForm, values: FieldValues): string[] {
  return Object.keys(values).filter((name) => !sameValue(values[name], form.initial[name]));
}

/** Can the user change this widget? */
export function isFillable(form: PdfForm, widget: FormWidget): boolean {
  return form.permissions.fill && !widget.readOnly && !(widget.type === "signature" && (widget.signed || !form.permissions.modify));
}

/** The texts that the user typed into fields, by field name. */
export function typedTexts(form: PdfForm, values: FieldValues): Map<string, string> {
  const changed = new Set(changedFields(form, values));
  const texts = new Map<string, string>();
  for (const w of form.widgets) {
    if (changed.has(w.field) && (w.type === "text" || (w.type === "choice" && w.editable))) texts.set(w.field, String(values[w.field]));
  }
  return texts;
}
