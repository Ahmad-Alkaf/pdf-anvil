// Reading order of text with right-to-left and left-to-right parts (the
// Unicode Bidirectional Algorithm, from the bidi-js package).

import bidiFactory from "bidi-js";

export type Direction = "ltr" | "rtl";

/** A part of a line with one direction: a UTF-16 range of the paragraph. */
export interface VisualRun {
  start: number;
  end: number;
  rtl: boolean;
}

const bidi = bidiFactory();
const LETTER = /\p{L}/u;
const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Direction of the first letter, or `fallback` when the text has none (a number or a date). */
export function directionOf(text: string, fallback: Direction): Direction {
  const letter = LETTER.exec(text)?.[0];
  return letter ? (RTL_LETTER.test(letter) ? "rtl" : "ltr") : fallback;
}

/** Embedding level of each UTF-16 unit of a paragraph. An odd level is right to left. */
export function bidiLevels(paragraph: string, base: Direction): Uint8Array {
  return bidi.getEmbeddingLevels(paragraph, base).levels;
}

/** The runs of one line (a range of the paragraph) from left to right, as they stand on the page. */
export function visualRuns(levels: Uint8Array, start: number, end: number): VisualRun[] {
  const runs: (VisualRun & { level: number })[] = [];
  for (let i = start; i < end; i++) {
    const level = levels[i];
    const last = runs[runs.length - 1];
    if (last && last.level === level) last.end = i + 1;
    else runs.push({ start: i, end: i + 1, level, rtl: level % 2 === 1 });
  }
  // Rule L2: from the highest level down, reverse each sequence of runs at that level or higher.
  const highest = runs.reduce((n, r) => Math.max(n, r.level), 0);
  for (let level = highest; level >= 1; level--) {
    for (let i = 0; i < runs.length; i++) {
      if (runs[i].level < level) continue;
      let last = i;
      while (last + 1 < runs.length && runs[last + 1].level >= level) last++;
      runs.splice(i, last - i + 1, ...runs.slice(i, last + 1).reverse());
      i = last;
    }
  }
  return runs.map((r) => ({ start: r.start, end: r.end, rtl: r.rtl }));
}
