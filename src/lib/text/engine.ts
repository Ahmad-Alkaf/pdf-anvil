// Holds HarfBuzz and the loaded fonts. The caller gives the function that
// reads a file, so the same engine runs in the browser (browser-engine.ts)
// and in the tests.

import { FONTS, fontDef, type FontId } from "./fonts";
import { createHarfBuzz, type HarfBuzz } from "./harfbuzz";
import { cleanText, missingCharacters, needsFont, type LoadedFont } from "./layout";
import { TrueTypeFont } from "./truetype";

/** Reads harfbuzz.wasm, or the font file with this name. */
export type ReadFile = (file: string) => Promise<ArrayBuffer>;
export const HARFBUZZ_FILE = "harfbuzz.wasm";

export class TextEngine {
  /** The loaded fonts, in the order of FONTS: the first font that has a character draws it. */
  fonts: readonly LoadedFont[] = [];
  private harfbuzz: Promise<HarfBuzz> | null = null;
  private readonly loading = new Map<FontId, Promise<void>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly read: ReadFile) {}

  /** The fonts to load now for this text. Empty: the text can be written, or no font of the tool has the rest. */
  private wanted(text: string): FontId[] {
    const wanted = new Set<FontId>();
    for (const char of cleanText(text)) {
      if (!needsFont(char) || this.fonts.some((f) => f.shaping.glyphOf(char.codePointAt(0)!) !== 0)) continue;
      const open = FONTS.filter((f) => !this.fonts.some((loaded) => loaded.id === f.id) && f.letters.test(char));
      // The first font is for each letter. Load it together with the special one.
      if (open.length > 0) wanted.add(open[0].id);
      if (open.length > 1 && open[0].id === FONTS[0].id) wanted.add(open[1].id);
    }
    return [...wanted];
  }

  isReady(text: string): boolean {
    return this.fonts.length > 0 && this.wanted(text).length === 0;
  }

  /** Load the fonts that the text needs. Rejects when a file cannot be loaded; the next call tries again. */
  async prepare(text: string): Promise<void> {
    await this.load(FONTS[0].id);
    for (let ids = this.wanted(text); ids.length > 0; ids = this.wanted(text)) await Promise.all(ids.map((id) => this.load(id)));
  }

  load(id: FontId): Promise<void> {
    let job = this.loading.get(id);
    if (!job) {
      job = this.loadFont(id).catch((err: unknown) => {
        this.loading.delete(id);
        throw err;
      });
      this.loading.set(id, job);
    }
    return job;
  }

  private async loadFont(id: FontId) {
    this.harfbuzz ??= this.read(HARFBUZZ_FILE)
      .then(createHarfBuzz)
      .catch((err: unknown) => {
        this.harfbuzz = null;
        throw err;
      });
    const [harfbuzz, file] = await Promise.all([this.harfbuzz, this.read(fontDef(id).file)]);
    const bytes = new Uint8Array(file);
    const font: LoadedFont = { id, shaping: harfbuzz.createFont(bytes), outlines: new TrueTypeFont(bytes) };
    const order = (f: LoadedFont) => FONTS.findIndex((def) => def.id === f.id);
    this.fonts = [...this.fonts, font].sort((a, b) => order(a) - order(b));
    for (const listener of this.listeners) listener();
  }

  /** Calls `listener` after each new font. Returns the function that stops it. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Outlines of a loaded font. */
  outlines(id: FontId): TrueTypeFont {
    const font = this.fonts.find((f) => f.id === id);
    if (!font) throw new Error(`The font ${id} is not loaded`);
    return font.outlines;
  }

  /** The characters of the text that no font of the tool has. Only correct when the text is ready. */
  missing(text: string): string[] {
    return missingCharacters(text, this.fonts);
  }
}
