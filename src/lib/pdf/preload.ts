// Loads the code of a tool after the page load, before the first file, so
// that the tool works when the connection goes away ("Works offline" on each
// tool page). ToolShell calls preloadTool() after the load event, when the
// browser is idle. pdfjs.ts, qpdf.ts, and the fonts load only then, and each only
// when the tool needs it, so this file adds almost nothing to the page.

/** What one tool kind loads by URL for a file. */
export interface ToolPreload {
  /** The pdf.js module, worker, image decoders, and two fonts (thumbnails and pages). */
  pdfjs?: boolean;
  /** The qpdf glue and wasm, loaded into its worker. */
  qpdf?: boolean;
  /** HarfBuzz and the fonts for typed text. */
  fonts?: boolean;
  /** The worker of the scan tool. */
  scanner?: boolean;
}

/** Never rejects: if a load fails, the tool loads the code again when a file is added. */
export async function preloadTool({ pdfjs, qpdf, fonts, scanner }: ToolPreload, locale: string): Promise<void> {
  const jobs: Promise<void>[] = [];
  if (pdfjs) jobs.push(import("./pdfjs").then((m) => m.preloadPdfjs()));
  if (qpdf) jobs.push(import("./qpdf").then((m) => m.preloadQpdf()));
  if (fonts) jobs.push(import("@/lib/text/browser-engine").then((m) => m.preloadFonts(locale)));
  if (scanner) jobs.push(import("@/lib/scan/scanner").then((m) => m.preloadScanner()));
  await Promise.allSettled(jobs);
}
