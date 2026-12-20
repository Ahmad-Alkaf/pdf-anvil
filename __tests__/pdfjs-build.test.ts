import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

// Built-ins that the modern pdf.js build calls with no polyfill. Browsers that
// Next.js supports (Chrome 111+, Safari 16.4+, Firefox 111+) can lack them:
// Uint8Array toHex and fromBase64 (Chrome 140, Safari 18.2), the Map upsert
// methods (Chrome 145, Safari 26.2), Math.sumPrecise (Chrome 147), Promise.try
// (Chrome 128), URL.parse (Chrome 126). This file runs in its own module scope,
// so removing them here does not change the other test files.
const NEW_BUILT_INS: [object, string][] = [
  [Uint8Array.prototype, "toHex"],
  [Uint8Array.prototype, "toBase64"],
  [Uint8Array.prototype, "setFromHex"],
  [Uint8Array.prototype, "setFromBase64"],
  [Uint8Array, "fromHex"],
  [Uint8Array, "fromBase64"],
  [Map.prototype, "getOrInsert"],
  [Map.prototype, "getOrInsertComputed"],
  [WeakMap.prototype, "getOrInsert"],
  [WeakMap.prototype, "getOrInsertComputed"],
  [Math, "sumPrecise"],
  [Promise, "try"],
  [URL, "parse"],
];

const pkg = new URL("../node_modules/pdfjs-dist/", import.meta.url);

describe("pdf.js build that the site serves", () => {
  it("is the legacy build, copied to the paths that pdfjs.ts loads", () => {
    const copy = readFileSync(new URL("../scripts/copy-pdf-assets.mjs", import.meta.url), "utf8");
    const loader = readFileSync(new URL("../src/lib/pdf/pdfjs.ts", import.meta.url), "utf8");
    for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
      expect(copy).toContain(`["legacy/build/${file}", "legacy/${file}"]`);
      expect(loader).toContain(`"legacy/${file}"`);
    }
  });

  it("opens a file and reads its text without the newest built-ins", async () => {
    for (const [owner, name] of NEW_BUILT_INS) Reflect.deleteProperty(owner, name);
    expect(NEW_BUILT_INS.filter(([owner, name]) => name in owner)).toEqual([]);

    // In Node, pdf.js runs its worker code in this thread (a fake worker), so
    // the worker sees the same built-ins as the module.
    const pdfjs = (await import(new URL("legacy/build/pdf.min.mjs", pkg).href)) as typeof import("pdfjs-dist");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("legacy/build/pdf.worker.min.mjs", pkg).href;

    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([300, 200]).drawText("Hello PDF Anvil", { x: 20, y: 100, size: 18, font });
    doc.addPage([300, 200]);
    const bytes = await doc.save();

    const task = pdfjs.getDocument({
      data: bytes,
      standardFontDataUrl: new URL("standard_fonts/", pkg).pathname,
    });
    try {
      const pdf = await task.promise;
      expect(pdf.numPages).toBe(2);
      // The file ID is a hash in hex (Uint8Array.prototype.toHex in the modern build).
      expect(pdf.fingerprints[0]).toMatch(/^[0-9a-f]{32}$/);
      const page = await pdf.getPage(1);
      const text = await page.getTextContent();
      expect(text.items.map((item) => ("str" in item ? item.str : "")).join("")).toBe("Hello PDF Anvil");
      const ops = await page.getOperatorList();
      expect(ops.fnArray.length).toBeGreaterThan(0);
    } finally {
      await task.destroy();
    }
  });
});
