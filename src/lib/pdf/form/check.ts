// Reads a saved form again, as the editor reads it, and compares it with the
// page that the user saw. A lost value must not leave the tool without a word.

import { closePdf, openPdf, type PDFDocumentProxy } from "../pdfjs";
import { isEmpty, samePlace, sameValue, shownValue, type FieldValues, type FormWidget, type PdfForm } from "./model";
import { readForm, type ReadForm } from "./read";
import { showsText, type WrittenForm } from "./write";

/** How often each letter and digit is in the text, in no order: right-to-left text and cells come out in other orders. */
function letters(text: string): Map<string, number> {
  const count = new Map<string, number>();
  for (const [letter] of text.normalize("NFKC").matchAll(/[\p{L}\p{N}]/gu)) count.set(letter, (count.get(letter) ?? 0) + 1);
  return count;
}

const contains = (all: Map<string, number>, part: string) => [...letters(part)].every(([letter, n]) => (all.get(letter) ?? 0) >= n);

const textOfPage = async (doc: PDFDocumentProxy, index: number) =>
  letters((await (await doc.getPage(index + 1)).getTextContent()).items.map((item) => ("str" in item ? item.str : "")).join(" "));

/** The locked widgets whose text is not new on their page. The letters that were there before the save do not count: a short name can be in the text of the form. */
async function lostOnPages(saved: PDFDocumentProxy, original: Uint8Array, looks: ReadonlyMap<number, readonly [FormWidget, string][]>): Promise<FormWidget[]> {
  if (looks.size === 0) return [];
  const before = await openPdf(original.slice());
  try {
    const lost: FormWidget[] = [];
    for (const [page, drawn] of looks) {
      const all = await textOfPage(saved, page);
      for (const [letter, n] of await textOfPage(before, page)) all.set(letter, (all.get(letter) ?? 0) - n);
      if (contains(all, drawn.map(([, text]) => text).join(" "))) continue;
      const missing = drawn.filter(([, text]) => !contains(all, text));
      lost.push(...(missing.length > 0 ? missing : drawn).map(([w]) => w));
    }
    return lost;
  } finally {
    await closePdf(before);
  }
}

/** The same widgets in the saved file. qpdf changes the object numbers, so the place and the name must find them. */
function inSavedFile(form: PdfForm, saved: PdfForm): Map<FormWidget, FormWidget> {
  const pages = new Map<number, Set<FormWidget>>();
  for (const w of saved.widgets) pages.set(w.page, (pages.get(w.page) ?? new Set()).add(w));
  const found = new Map<FormWidget, FormWidget>();
  for (const w of form.widgets) {
    const left = pages.get(w.page) ?? new Set();
    const here = [...left].filter((other) => other.type === w.type && samePlace(other.rect, w.rect));
    const again = here.find((other) => other.name === w.name) ?? here[0];
    if (!again) continue;
    left.delete(again);
    found.set(w, again);
  }
  return found;
}

/** True when the widget in the saved file (`again`) says the same as the page of the editor. */
function agrees(widget: FormWidget, value: string | string[], again: FormWidget | undefined, { values, unsure }: ReadForm): boolean {
  const own = again && !unsure.has(again) ? values.get(again) : "";
  if (widget.type !== "check" && widget.type !== "radio") return sameValue(own, value) || (again !== undefined && sameValue(values.get(again), value));
  const wanted = !isEmpty(value) && value === widget.on;
  const isOn = (now: string | string[] | undefined) => again !== undefined && "on" in again && !isEmpty(now) && now === again.on;
  return isOn(own) === wanted || isOn(again && values.get(again)) === wanted;
}

/** The widgets whose value or text is not in the saved file. Call it after the document of `written` is saved: then its fonts are complete. */
export async function lostWidgets(file: Uint8Array, original: Uint8Array, form: PdfForm, values: FieldValues, { drawn, redraw, locked }: WrittenForm): Promise<FormWidget[]> {
  const doc = await openPdf(file.slice());
  try {
    const saved = await readForm(doc, file);
    const again = inSavedFile(form, saved.form);
    const lost = new Set(form.widgets.filter((w) => w.type !== "signature" && !locked.has(w) && !agrees(w, shownValue(form, values, w.field), again.get(w), saved)));
    for (const [w, { dict, text, fits }] of drawn) {
      // pdf.js takes another font when a look has none, but other readers show nothing.
      if (text.trim() !== "" && !showsText(dict)) lost.add(w);
      // The new look must say what the page of the editor says, and not only what pdf-lib read from the file.
      if (w.type === "text" && !w.picture && fits && !contains(letters(text), String(shownValue(form, values, w.field)))) lost.add(w);
    }

    const onPages = new Map<number, [FormWidget, string][]>();
    for (const [w, { text }] of drawn) {
      if (locked.has(w)) onPages.set(w.page, [...(onPages.get(w.page) ?? []), [w, text]]);
      // pdf.js gives no text for a list.
      else if (w.type === "text" && !redraw && !contains(letters(saved.texts.get(again.get(w)!) ?? ""), text)) lost.add(w);
    }
    return [...new Set([...lost, ...(await lostOnPages(doc, original, onPages))])];
  } finally {
    await closePdf(doc);
  }
}
