// src/lib/pdf/pdfjs.ts loads pdf.js from a URL of the site. The tests use the same build from node_modules:
//   vi.mock("@/lib/pdf/pdfjs", () => import("./helpers/pdfjs"));
import { fileURLToPath } from "node:url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const standardFontDataUrl = fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url));

export async function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  return pdfjs.getDocument({ data: data.slice(), standardFontDataUrl, verbosity: 0 }).promise;
}

export async function closePdf(doc: PDFDocumentProxy): Promise<void> {
  await doc.loadingTask.destroy();
}
