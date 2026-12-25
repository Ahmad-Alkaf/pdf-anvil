// The text engine with its files from the disk: the same wasm and fonts that the site serves.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { HARFBUZZ_FILE, TextEngine } from "@/lib/text/engine";
import { FONTS_VERSION } from "@/lib/text/fonts";

const root = fileURLToPath(new URL("../../", import.meta.url));

export async function readAsset(file: string): Promise<ArrayBuffer> {
  const bytes = await readFile(file === HARFBUZZ_FILE ? `${root}node_modules/harfbuzzjs/dist/${file}` : `${root}public/fonts/${FONTS_VERSION}/${file}`);
  return new Uint8Array(bytes).buffer;
}

export const makeEngine = () => new TextEngine(readAsset);
