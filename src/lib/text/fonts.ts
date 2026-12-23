// The fonts of the text engine: which files exist and which letters each one
// is for. scripts/build-fonts.py makes the files in public/fonts/<version>/
// from the original fonts (SIL Open Font License, public/fonts/<version>/OFL.txt).

/** Folder of the font files. A new build of a font needs a new version: browsers keep the files for one year. */
export const FONTS_VERSION = "1";

export type FontId = "sans" | "arabic" | "thai" | "symbols" | "devanagari" | "japanese" | "kanji" | "rare-kanji";

export interface FontDef {
  id: FontId;
  file: string;
  /** Name of the typeface, for the user and for the font inside the saved PDF. */
  name: string;
  /** The letters that need this font. The first font in the list that has a letter draws it. */
  letters: RegExp;
}

const JAPANESE = /[\u2e80-\u30ff\u31f0-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u{20000}-\u{2fa1f}]/u;

export const FONTS: readonly FontDef[] = [
  // Latin with all accents, Vietnamese, Greek, Cyrillic. The first font of each text.
  { id: "sans", file: "NotoSans.ttf", name: "Noto Sans", letters: /[^]/u },
  // Arabic, Persian, Urdu, and other languages with the Arabic script.
  { id: "arabic", file: "Vazirmatn.ttf", name: "Vazirmatn", letters: /[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufefc]/u },
  { id: "thai", file: "NotoSansThai.ttf", name: "Noto Sans Thai", letters: /[\u0e00-\u0e7f]/u },
  // Check marks, arrows, mathematical signs, shapes.
  { id: "symbols", file: "NotoSansSymbols.ttf", name: "Noto Sans Symbols", letters: /[\u2190-\u23ff\u2500-\u27bf\u2900-\u297f\u2b00-\u2bff]/u },
  { id: "devanagari", file: "NotoSansDevanagari.ttf", name: "Noto Sans", letters: /[\u0900-\u097f\u1cd0-\u1cff\ua8e0-\ua8ff]/u },
  // The Japanese font is large, so it has three files: kana and the 2,965 most
  // used kanji, then 3,800 more, then the rest. Most texts need only the first.
  { id: "japanese", file: "NotoSansJP-1.ttf", name: "Noto Sans JP", letters: JAPANESE },
  { id: "kanji", file: "NotoSansJP-2.ttf", name: "Noto Sans JP", letters: JAPANESE },
  { id: "rare-kanji", file: "NotoSansJP-3.ttf", name: "Noto Sans JP", letters: JAPANESE },
];

/**
 * The fonts that a tool page loads after the page load, so that these scripts
 * work offline: the small ones, and on the Japanese pages the common Japanese
 * letters too. The others load when the user types such a letter.
 */
export function preloadedFonts(locale: string): FontId[] {
  const small: FontId[] = ["sans", "arabic", "thai", "symbols"];
  return locale === "ja" ? [...small, "japanese"] : small;
}

export function fontDef(id: FontId): FontDef {
  return FONTS.find((f) => f.id === id)!;
}
