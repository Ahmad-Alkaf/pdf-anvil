// Reads the form for the editor. pdf.js reads it, and pdf-lib answers one
// question that pdf.js cannot answer: does a field have a value of its own?

import { loadPdf } from "../load";
import type { PDFDocumentProxy } from "../pdfjs";
import { hasValue, widgetsOf } from "./look";
import type { PdfForm } from "./model";
import { readForm } from "./read";
import type { Encryption } from "./save";
import { pairs } from "./write";

/** `bytes` is the file of `doc`. */
export async function openForm(doc: PDFDocumentProxy, bytes: Uint8Array, { decrypt }: Pick<Encryption, "decrypt">, signal?: AbortSignal): Promise<PdfForm> {
  const { unsure, ...form } = await readForm(doc, bytes, { signal });
  if (unsure.size === 0) return form;
  const file = await loadPdf(form.permissions.encrypted ? await decrypt(bytes) : bytes);
  signal?.throwIfAborted();
  const own = new Set(pairs(widgetsOf(file), form).flatMap(({ dict, widget }) => (hasValue(dict) ? [widget.field] : [])));
  return { ...form, initial: new Map([...form.initial].filter(([field]) => !unsure.has(field) || own.has(field))) };
}
