// Saves the work of the editor: the values of the form and the objects on the
// pages.
//
// 1. qpdf removes the encryption in memory, because pdf-lib cannot read an
//    encrypted file.
// 2. pdf-lib writes the form (write.ts), but only when the user changed it.
// 3. pdf-lib draws the objects.
// 4. qpdf puts the encryption of the original file back, with the same
//    passwords and permissions.
// 5. pdf.js reads the result again (check.ts).

import { PDFDict, PDFName, type PDFDocument, type PDFFont, type StandardFonts } from "pdf-lib";
import type { TextEngine } from "@/lib/text/engine";
import { cleanText } from "@/lib/text/layout";
import { TextPainter } from "../draw-text";
import { drawEdits, prepareText, type EditOp } from "../edit";
import { PdfError } from "../errors";
import { loadPdf, saveStamped } from "../load";
import type { Progress } from "../progress";
import { isStandard, isWinAnsi } from "../text-box";
import { lostWidgets } from "./check";
import { coveredWidgets } from "./cover";
import { FieldError } from "./field-error";
import { FieldLooks, widgetsOf } from "./look";
import { changedFields, typedTexts, type FieldValues, type PdfForm } from "./model";
import { deleteUnused, usedObjects } from "./unused";
import { writeForm, type Fixed, type WrittenForm } from "./write";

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
const NOT_WRITTEN: WrittenForm = { drawn: new Map(), redraw: false, locked: new Set() };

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

/** Gives each standard font of a document one time. */
function standardFonts(doc: PDFDocument): (name: StandardFonts) => PDFFont {
  const fonts = new Map<StandardFonts, PDFFont>();
  return (name) => {
    let font = fonts.get(name);
    if (!font) fonts.set(name, (font = doc.embedStandardFont(name)));
    return font;
  };
}

export async function saveEditor(job: SaveJob, engine: TextEngine, encryption: Encryption, onProgress?: Progress): Promise<Uint8Array> {
  const { bytes, form, values, edits, lock } = job;
  const changed = changedFields(form, values).length > 0;
  const { encrypted, fill, modify } = form.permissions;
  if ((changed && !fill) || ((edits.length > 0 || lock) && !modify)) throw new PdfError("not-permitted");
  await prepareText(engine, [
    ...edits.flatMap((op) => (op.type === "text" && !isStandard(op.text, op.direction) ? [op.text] : [])),
    ...[...typedTexts(form, values).values()].filter((text) => !isWinAnsi(cleanText(text))),
  ]);

  const doc = await loadPdf(encrypted ? await encryption.decrypt(bytes) : bytes);
  const painter = new TextPainter(doc, (id) => engine.outlines(id));
  const fontFor = standardFonts(doc);
  const widgets = form.widgets.length > 0 || lock ? widgetsOf(doc) : [];
  const { covered, hidden } = coveredWidgets(doc, widgets, edits, engine);
  const fixed: Fixed = { dicts: lock ? new Set(widgets.map((w) => w.dict)) : covered, hidden, tooLong: lock ? "field-too-long" : "field-covered" };
  let written = NOT_WRITTEN;
  // Without a change of the form, nothing here writes into the form: it stays as it was.
  if (changed || fixed.dicts.size > 0) {
    const before = usedObjects(doc);
    written = await writeForm(doc, widgets, form, values, fixed, engine, new FieldLooks(doc, engine, painter, fontFor));
    deleteUnused(doc, before);
  }
  await drawEdits(doc, edits, engine, painter, fontFor, onProgress);
  painter.finish();
  removeUsageRights(doc);
  const out = await saveStamped(doc);
  const file = encrypted ? await encryption.restore(out, bytes) : out;

  if (form.widgets.length > 0) {
    onProgress?.(1, 1, { key: "checking" });
    const lost = await lostWidgets(file, bytes, form, values, written);
    if (lost.length > 0) throw new FieldError("field-lost", lost, file);
  }
  return file;
}
