// The text engine of the page. The only file that knows where its files live:
// the fonts are in public/fonts/ (scripts/build-fonts.py), and
// scripts/copy-pdf-assets.mjs copies harfbuzz.wasm from the harfbuzzjs package.

import { fetchAsset } from "@/lib/fetch-asset";
import { HARFBUZZ_FILE, TextEngine } from "./engine";
import { FONTS, FONTS_VERSION, preloadedFonts } from "./fonts";

/** Version of the `harfbuzzjs` package in package.json. __tests__/text.test.ts checks that they match. */
export const HARFBUZZ_VERSION = "1.6.4";

export function assetUrl(file: string): string {
  return file === HARFBUZZ_FILE ? `/harfbuzz/${HARFBUZZ_VERSION}/${file}` : `/fonts/${FONTS_VERSION}/${file}`;
}

/** Name of a font file for CSS. */
const cssName = (file: string) => `PDF Anvil ${file.replace(/\.ttf$/, "")}`;

/** CSS font list with the same fonts in the same order, for the text while the user types it. */
export const CSS_ENGINE_FONTS = [...FONTS.map((f) => `"${cssName(f.file)}"`), "sans-serif"].join(", ");

async function readFile(file: string): Promise<ArrayBuffer> {
  const data = await fetchAsset(assetUrl(file));
  // The text boxes use the same font as the saved file. A browser that rejects the file shows its own font there.
  if (file !== HARFBUZZ_FILE) document.fonts.add(new FontFace(cssName(file), data));
  return data;
}

/** One engine for the page: it keeps the fonts when the user opens another file. */
export const textEngine = new TextEngine(readFile);

/** Load the fonts of a page before the first file, so that these scripts work without a connection later. */
export async function preloadFonts(locale: string): Promise<void> {
  await Promise.all(preloadedFonts(locale).map((id) => textEngine.load(id)));
}
