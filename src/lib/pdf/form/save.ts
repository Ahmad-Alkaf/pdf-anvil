// Saves the work of the editor: the values of the form and the objects on the
// pages.
//
// 1. pdf.js writes the values into the file. It keeps the encryption, and it
//    keeps the XFA copy of the form in step.
// 2. qpdf removes the encryption in memory, because pdf-lib cannot read an
//    encrypted file.
// 3. pdf-lib writes the looks that pdf.js cannot write, draws the objects, and
//    locks the fields if the user wants it.
// 4. qpdf puts the encryption of the original file back, with the same
//    passwords and permissions.
//
// A file with no encryption and no changed field starts at step 3.

import { PDFDict, PDFName, type PDFDocument } from "pdf-lib";
import type { TextEngine } from "@/lib/text/engine";
import { TextPainter } from "../draw-text";
import { drawEdits, prepareText, type EditOp } from "../edit";
import { PdfError } from "../errors";
import { loadPdf, saveStamped } from "../load";
import { closePdf, openPdf, type PDFDocumentProxy } from "../pdfjs";
import type { Progress } from "../progress";
import { currentLook, fieldType, FieldLooks, flagsOf, flattenForm, textToDraw, widgetsOf } from "./look";
import { changedFields, innerSize, type FieldValue, type FieldValues, type FormWidget, type PdfForm, typedTexts } from "./model";
import { needsOwnLook } from "./text-field";

export interface SaveJob {
  bytes: Uint8Array;
  form: PdfForm;
  values: FieldValues;
  edits: readonly EditOp[];
  /** Make the values a part of the pages: nobody can change them in a form. */
  lock: boolean;
}

/** The two qpdf steps for an encrypted file. */
export interface Encryption {
  decrypt(bytes: Uint8Array): Promise<Uint8Array>;
  /** Encrypt `bytes` in the same way as `original`. */
  restore(bytes: Uint8Array, original: Uint8Array): Promise<Uint8Array>;
}

const N = PDFName.of;
const RADIO = 1 << 15;

/** The value of one widget in the storage of pdf.js. */
function storageValue(widget: FormWidget, value: FieldValue): unknown {
  if (widget.type === "check" || widget.type === "radio") return value === widget.on;
  if (widget.type === "choice") {
    const values = ([] as string[]).concat(value);
    return widget.multiple ? values : (values[0] ?? "");
  }
  return value;
}

/** Step 1: the file with the changed values. */
async function writeValues(doc: PDFDocumentProxy, form: PdfForm, values: FieldValues, changed: ReadonlySet<string>): Promise<Uint8Array> {
  for (const widget of form.widgets) {
    if (widget.type !== "signature" && changed.has(widget.field)) doc.annotationStorage.setValue(widget.id, { value: storageValue(widget, values[widget.field]) });
  }
  return doc.saveDocument();
}

/** Step 3: looks, value of button groups, entries that are not correct any more. */
async function finishForm(doc: PDFDocument, { form, values, lock }: SaveJob, changed: ReadonlySet<string>, engine: TextEngine, painter: TextPainter) {
  const widgets = widgetsOf(doc);
  const looks = new FieldLooks(doc, engine, painter);
  // pdf.js writes a look for these fields too, but not a good one: an open list loses its border.
  const own = new Set(
    form.widgets
      .filter((w) => changed.has(w.field) && (w.type === "text" ? needsOwnLook(values[w.field] as string, { ...w, ...innerSize(w) }) : w.type === "choice" && w.open))
      .map((w) => w.field),
  );
  const isOwn = (dict: PDFDict) => own.size > 0 && own.has(fullName(dict));

  const texts: { dict: PDFDict; text: string }[] = [];
  for (const { dict } of widgets) {
    const type = fieldType(dict);
    if (type === "Btn") {
      const state = dict.lookup(N("AS"));
      if (state instanceof PDFName && state !== N("Off") && !currentLook(dict)) looks.drawButton(dict, state, Boolean(flagsOf(dict) & RADIO));
    } else if (!currentLook(dict) || isOwn(dict)) {
      const text = textToDraw(dict);
      if (text !== null) texts.push({ dict, text });
    }
  }
  if (texts.length > 0) {
    await engine.prepare(`${texts.map((t) => t.text).join("\n")}a`);
    for (const { dict, text } of texts) looks.drawText(dict, text);
  }
  fixButtonGroups(widgets.map((w) => w.dict), changed);

  const acroForm = doc.catalog.lookup(N("AcroForm"));
  if (acroForm instanceof PDFDict) {
    acroForm.delete(N("NeedAppearances")); // each field has its look now
    // pdf.js keeps the XFA copy of the form in step with its own looks only. Adobe Reader shows the XFA copy first.
    if (texts.length > 0) acroForm.delete(N("XFA"));
  }
  if (lock) flattenForm(doc, widgets);
}

/** Name of the field of a widget: the names of its parents and its own, with dots. */
function fullName(dict: PDFDict): string {
  const names: string[] = [];
  let at: PDFDict | undefined = dict;
  for (let depth = 0; at && depth < 32; depth++) {
    const name = at.lookup(N("T")) as { decodeText?: () => string } | undefined;
    if (name?.decodeText) names.unshift(name.decodeText());
    at = at.lookupMaybe(N("Parent"), PDFDict);
  }
  return names.join(".");
}

/**
 * The value of a group of buttons is the state of the button that is on.
 * pdf.js writes the state of the first button of the group.
 */
function fixButtonGroups(widgets: readonly PDFDict[], changed: ReadonlySet<string>) {
  const groups = new Map<PDFDict, PDFName>();
  for (const dict of widgets) {
    const parent = dict.lookupMaybe(N("Parent"), PDFDict);
    if (fieldType(dict) !== "Btn" || !parent || dict.has(N("T")) || !changed.has(fullName(parent))) continue;
    const state = dict.lookup(N("AS"));
    const on = state instanceof PDFName && state !== N("Off");
    if (on || !groups.has(parent)) groups.set(parent, on ? state : N("Off"));
  }
  for (const [parent, state] of groups) parent.set(N("V"), state);
}

/**
 * Adobe programs sign a form to turn on functions of Adobe Reader (usage
 * rights, /Perms /UR3). Each change makes that signature invalid, and Adobe
 * Reader then shows a warning. The author's signature (/DocMDP) stays.
 */
function removeUsageRights(doc: PDFDocument) {
  const perms = doc.catalog.lookup(N("Perms"));
  if (!(perms instanceof PDFDict)) return;
  perms.delete(N("UR3"));
  perms.delete(N("UR"));
  if (perms.keys().length === 0) doc.catalog.delete(N("Perms"));
}

export async function saveEditor(job: SaveJob, engine: TextEngine, encryption: Encryption, onProgress?: Progress): Promise<Uint8Array> {
  const { form, values, edits, lock } = job;
  const changed = new Set(changedFields(form, values));
  const { encrypted, fill, modify } = form.permissions;
  if ((changed.size > 0 && !fill) || ((edits.length > 0 || lock) && !modify)) throw new PdfError("not-permitted");
  await prepareText(engine, [
    ...edits.flatMap((op) => (op.type === "text" ? [op.text] : [])),
    ...typedTexts(form, values).values(),
  ]);

  let bytes = job.bytes;
  if (changed.size > 0) {
    const doc = await openPdf(bytes.slice());
    try {
      bytes = await writeValues(doc, form, values, changed);
    } finally {
      await closePdf(doc);
    }
  }
  if (encrypted) bytes = await encryption.decrypt(bytes);

  const doc = await loadPdf(bytes);
  const painter = new TextPainter(doc, (id) => engine.outlines(id));
  await finishForm(doc, job, changed, engine, painter);
  await drawEdits(doc, edits, engine, painter, onProgress);
  painter.finish();
  removeUsageRights(doc);
  const out = await saveStamped(doc);
  return encrypted ? encryption.restore(out, job.bytes) : out;
}
