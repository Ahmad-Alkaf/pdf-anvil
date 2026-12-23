// Reads a saved form again, as the editor reads it, and compares it with the
// page that the user saw. A lost value must not leave the tool without a word.

import { closePdf, openPdf } from "../pdfjs";
import { samePlace, sameValue, shownValue, type FieldValues, type FormWidget, type PdfForm } from "./model";
import { readForm } from "./read";
import { showsText, type WrittenForm } from "./write";

/** How often each letter and digit is in the text, in no order: right-to-left text and cells come out in other orders. */
function letters(text: string): Map<string, number> {
  const count = new Map<string, number>();
  for (const [letter] of text.normalize("NFKC").matchAll(/[\p{L}\p{N}]/gu)) count.set(letter, (count.get(letter) ?? 0) + 1);
  return count;
}

const contains = (all: Map<string, number>, part: string) => [...letters(part)].every(([letter, n]) => (all.get(letter) ?? 0) >= n);

/** The text of a widget as pdf.js reads it from the look. Lists have none. */
interface FieldText {
  id: string;
  textContent?: string[];
}

/** The widgets whose value or text is not in the saved file. Call it after the document of `written` is saved: then its fonts are complete. */
export async function lostWidgets(file: Uint8Array, form: PdfForm, values: FieldValues, { drawn, redraw, locked }: WrittenForm): Promise<FormWidget[]> {
  const doc = await openPdf(file.slice());
  try {
    const saved = await readForm(doc, file);
    const lost = new Set(form.widgets.filter((w) => w.type !== "signature" && !locked.has(w) && !sameValue(saved.initial.get(w.field), shownValue(form, values, w.field))));
    // pdf.js takes another font when a look has none, but other readers show nothing.
    for (const [w, { dict, text }] of drawn) if (text.trim() !== "" && !showsText(dict)) lost.add(w);

    for (const pageIndex of new Set([...drawn.keys()].map((w) => w.page))) {
      const page = await doc.getPage(pageIndex + 1);
      const looks = [...drawn].filter(([w]) => w.page === pageIndex);
      const inFields = new Map(((await page.getAnnotations()) as FieldText[]).map((a) => [a.id, a.textContent?.join(" ") ?? ""]));
      const here = saved.widgets.filter((w) => w.page === pageIndex);
      for (const [w, { text }] of looks) {
        if (w.type !== "text" || redraw || locked.has(w)) continue;
        const again = here.find((other) => other.field === w.field && samePlace(other.rect, w.rect));
        if (!contains(letters(inFields.get(again?.id ?? "") ?? ""), text)) lost.add(w);
      }

      const onPage = looks.filter(([w]) => locked.has(w));
      if (onPage.length === 0) continue;
      const all = letters((await page.getTextContent()).items.map((item) => ("str" in item ? item.str : "")).join(" "));
      if (!contains(all, onPage.map(([, { text }]) => text).join(" "))) for (const [w, { text }] of onPage) if (!contains(all, text) || onPage.length === 1) lost.add(w);
    }
    return [...lost];
  } finally {
    await closePdf(doc);
  }
}
