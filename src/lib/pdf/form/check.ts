// Reads a saved form again, as the editor reads it, and compares it with the
// page that the user saw. A lost value must not leave the tool without a word.

import { closePdf, openPdf } from "../pdfjs";
import { isEmpty, samePlace, sameValue, shownValue, type FieldValues, type FormWidget, type PdfForm } from "./model";
import { readForm } from "./read";
import { showsText, type WrittenForm } from "./write";

/** How often each letter and digit is in the text, in no order: right-to-left text and cells come out in other orders. */
function letters(text: string): Map<string, number> {
  const count = new Map<string, number>();
  for (const [letter] of text.normalize("NFKC").matchAll(/[\p{L}\p{N}]/gu)) count.set(letter, (count.get(letter) ?? 0) + 1);
  return count;
}

const contains = (all: Map<string, number>, part: string) => [...letters(part)].every(([letter, n]) => (all.get(letter) ?? 0) >= n);

/** The widgets whose value or text is not in the saved file. Call it after the document of `written` is saved: then its fonts are complete. */
export async function lostWidgets(file: Uint8Array, form: PdfForm, values: FieldValues, { drawn, redraw, locked }: WrittenForm): Promise<FormWidget[]> {
  const doc = await openPdf(file.slice());
  try {
    const texts = new Map<FormWidget, string>();
    const saved = await readForm(doc, file, { texts });
    const kept = ({ field }: FormWidget) => {
      const value = shownValue(form, values, field);
      return sameValue(saved.initial.get(field), value) || (isEmpty(value) && saved.unsure.has(field));
    };
    const lost = new Set(form.widgets.filter((w) => w.type !== "signature" && !locked.has(w) && !kept(w)));
    // pdf.js takes another font when a look has none, but other readers show nothing.
    for (const [w, { dict, text }] of drawn) if (text.trim() !== "" && !showsText(dict)) lost.add(w);

    const fields = new Map<string, FormWidget[]>();
    for (const w of saved.widgets) fields.set(w.field, [...(fields.get(w.field) ?? []), w]);
    const onPages = new Map<number, [FormWidget, string][]>();
    for (const [w, { text }] of drawn) {
      if (locked.has(w)) onPages.set(w.page, [...(onPages.get(w.page) ?? []), [w, text]]);
      else if (w.type === "text" && !redraw) {
        // pdf.js gives no text for a list.
        const again = fields.get(w.field)?.find((other) => other.page === w.page && samePlace(other.rect, w.rect));
        if (!contains(letters((again && texts.get(again)) ?? ""), text)) lost.add(w);
      }
    }
    for (const [pageIndex, looks] of onPages) {
      const page = await doc.getPage(pageIndex + 1);
      const all = letters((await page.getTextContent()).items.map((item) => ("str" in item ? item.str : "")).join(" "));
      if (contains(all, looks.map(([, text]) => text).join(" "))) continue;
      const missing = looks.filter(([, text]) => !contains(all, text));
      for (const [w] of missing.length > 0 ? missing : looks) lost.add(w);
    }
    return [...lost];
  } finally {
    await closePdf(doc);
  }
}
