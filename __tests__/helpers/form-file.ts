// Changes the form of the tests as another program would write it, saves it as the editor does, and reads it again.
import { PDFDict, PDFDocument, PDFHexString, PDFName, type PDFString } from "pdf-lib";
import type { FieldValue, PdfForm } from "@/lib/pdf/form/model";
import { openForm } from "@/lib/pdf/form/open";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { QPDF_IN, QPDF_OUT } from "@/lib/pdf/qpdf-args";
import { restoreEncryptionWith, unlockWith, type RunQpdf } from "@/lib/pdf/qpdf-core";
import { makeEngine } from "./engine";
import { makeForm, type FormOptions } from "./form";
import { closePdf, openPdf as openPdfjs } from "./pdfjs";
import { loadQpdf } from "./qpdf";

const N = PDFName.of;
const engine = makeEngine();
let loading: Promise<RunQpdf> | undefined;
/** qpdf loads one time, with the first encrypted file. */
const qpdf = () => (loading ??= loadQpdf());

export const acroForm = (doc: PDFDocument) => doc.catalog.lookup(N("AcroForm"), PDFDict);
export const text = (value: string) => PDFHexString.fromText(value);

/** The dictionary with the name and the value of the field. pdf-lib makes it the parent of the widget. */
export const fieldOf = (widget: PDFDict) => (widget.has(N("T")) ? widget : widget.lookup(N("Parent"), PDFDict));

/** The widgets of a file by the name of the field. */
export function dictsOf(doc: PDFDocument): Record<string, PDFDict[]> {
  const out: Record<string, PDFDict[]> = {};
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref, PDFDict);
      (out[(fieldOf(dict).lookup(N("T")) as PDFString).decodeText()] ??= []).push(dict);
    }
  }
  return out;
}

/** The form of the tests with a change, as another program would write it. */
export async function formWith(change: (fields: Record<string, PDFDict[]>, doc: PDFDocument) => void, options?: FormOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeForm(options));
  change(dictsOf(doc), doc);
  return doc.save({ updateFieldAppearances: false });
}

export const decrypt = async (bytes: Uint8Array) => unlockWith(await qpdf(), bytes, "");

export async function read(bytes: Uint8Array): Promise<PdfForm> {
  const doc = await openPdfjs(bytes);
  const form = await openForm(doc, bytes, { decrypt });
  await closePdf(doc);
  return form;
}

export async function save(bytes: Uint8Array, values: Record<string, FieldValue>, more: Partial<SaveJob> = {}): Promise<Uint8Array> {
  return saveEditor({ bytes, form: await read(bytes), values: new Map(Object.entries(values)), edits: [], lock: false, ...more }, engine, {
    decrypt,
    restore: async (data, original) => restoreEncryptionWith(await qpdf(), data, original),
  });
}

export const encrypt = async (bytes: Uint8Array) => (await (await qpdf())(bytes, ["--encrypt", "", "owner", "256", "--", QPDF_IN, QPDF_OUT])).output!;
export const place = (form: PdfForm, field: string, i = 0) => form.widgets.filter((w) => w.field === field)[i];
export const nameAt = (dict: PDFDict, key: string) => (dict.lookup(N(key)) as PDFName | undefined)?.decodeText();
export const setValue = (widget: PDFDict, value: string) => fieldOf(widget).set(N("V"), text(value));

/** The text of all pages and of the looks of the fields. */
export async function textOf(bytes: Uint8Array): Promise<string> {
  const doc = await openPdfjs(bytes);
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    for (const a of (await page.getAnnotations()) as { textContent?: string[] }[]) parts.push(...(a.textContent ?? []));
    for (const item of (await page.getTextContent()).items) if ("str" in item) parts.push(item.str);
  }
  await closePdf(doc);
  return parts.join(" ");
}
