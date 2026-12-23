// The real qpdf wasm in Node, from the same package files that scripts/copy-pdf-assets.mjs copies for the browser.
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runWithEngine, type CreateQpdfModule, type RunQpdf } from "@/lib/pdf/qpdf-core";

export const pdfstudioDir = fileURLToPath(new URL("../../node_modules/pdfstudio/", import.meta.url));

export async function loadQpdf(): Promise<RunQpdf> {
  // The package exports map hides dist/wasm/qpdf.js; a file URL bypasses it.
  const glue = (await import(pathToFileURL(`${pdfstudioDir}dist/wasm/qpdf.js`).href)) as { default: CreateQpdfModule };
  const compiled = await WebAssembly.compile(readFileSync(`${pdfstudioDir}dist/wasm/qpdf.wasm`));
  return (input, args, original) => runWithEngine({ create: glue.default, compiled }, input, args, original);
}
