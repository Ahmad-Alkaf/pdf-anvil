// Reads the form for the editor. pdf.js reads it, and pdf-lib answers three
// questions that pdf.js cannot answer: does a field have a value of its own, are
// two widgets with the same name one field or two, and which fields with more
// than one widget does a script calculate?

import { loadPdf } from "../load";
import type { PDFDocumentProxy } from "../pdfjs";
import { calculatedFields, hasValue, holderOf, isOn, isPassword, widgetsOf } from "./look";
import type { FieldValue, FormWidget, PdfForm } from "./model";
import { readForm, valuesOfFields } from "./read";
import type { Encryption } from "./save";
import { pairs } from "./write";

/** The names that can be of more than one field. The buttons of one radio field have the same name, but different values. */
function repeatedNames(widgets: readonly FormWidget[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const widget of widgets) {
    const key = JSON.stringify([widget.name, widget.type === "radio" ? widget.on : null]);
    if (seen.has(key)) repeated.add(widget.name);
    seen.add(key);
  }
  return repeated;
}

/** `bytes` is the file of `doc`. */
export async function openForm(doc: PDFDocumentProxy, bytes: Uint8Array, { decrypt }: Pick<Encryption, "decrypt">, signal?: AbortSignal): Promise<PdfForm> {
  const { form, values, unsure, knowsCalculated } = await readForm(doc, bytes, signal);
  const repeated = repeatedNames(form.widgets);
  if (unsure.size === 0 && repeated.size === 0 && knowsCalculated) return form;

  const file = await loadPdf(form.permissions.encrypted ? await decrypt(bytes) : bytes);
  signal?.throwIfAborted();
  const own = new Map<FormWidget, FieldValue>(values);
  for (const widget of unsure) own.delete(widget);
  const calculated = calculatedFields(file);
  const fields = new Map<string, unknown[]>();
  for (const { dict, widget } of pairs(widgetsOf(file), form)) {
    if (repeated.has(widget.name)) {
      const holders = fields.get(widget.name) ?? [];
      fields.set(widget.name, holders);
      const holder = holderOf(dict);
      if (!holders.includes(holder)) holders.push(holder);
      const number = holders.indexOf(holder);
      if (number > 0) widget.field = `${widget.name}\0${number + 1}`;
    }
    // As in read.ts: no script runs here, so the user can type the value.
    if (calculated.has(holderOf(dict)) && !isPassword(dict)) widget.readOnly = false;
    if (!unsure.has(widget)) continue;
    if (hasValue(dict)) own.set(widget, values.get(widget)!);
    else if ((widget.type === "check" || widget.type === "radio") && isOn(dict)) own.set(widget, widget.on);
  }
  // In the order of the widgets: the first value of a field counts.
  return { ...form, initial: valuesOfFields(new Map(form.widgets.flatMap((w) => (own.has(w) ? [[w, own.get(w)!] as const] : [])))) };
}
