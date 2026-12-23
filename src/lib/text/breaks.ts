// Where a line of text can break. Most scripts break after a space or a
// hyphen. Japanese breaks between almost all characters. Thai has no spaces
// between words, so the browser's word list decides (Intl.Segmenter).

const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fc\uff01-\uff9f]/u;
/** Characters that must not start a line (closing marks, small kana, the long vowel mark, the Thai repeat mark). */
const NO_START = /^[ๆฯ、。，．・：；？！゛゜ヽヾゝゞ々ー」』）］｝〕〉》】〙〗〟’”»ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!)\]}%]/u;
/** Characters that must not end a line (opening marks). */
const NO_END = /[「『（［｛〔〈《【〘〖〝‘“«([{]/u;
const THAI = /\p{Script=Thai}/u;

type Segmenter = { segment(text: string): Iterable<{ segment: string; index: number }> };

/** Firefox before version 125 has no Intl.Segmenter. */
function segmenter(granularity: "word" | "grapheme"): Segmenter | null {
  return typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("th", { granularity }) : null;
}
const words = segmenter("word");
const graphemes = segmenter("grapheme");

/** The user-visible characters of a text: a letter together with its marks. */
export function splitGraphemes(text: string): string[] {
  if (graphemes) return [...graphemes.segment(text)].map((s) => s.segment);
  return text.match(/\P{M}[\p{M}\u200c\u200d]*|\p{M}+/gu) ?? [];
}

/** Split a paragraph into the pieces between which a line can break. Joined, they are the paragraph again. */
export function breakPieces(paragraph: string): string[] {
  const pieces: string[] = [];
  let piece = "";
  const cut = () => {
    if (piece) pieces.push(piece);
    piece = "";
  };
  const thaiCuts = new Set<number>();
  if (words && THAI.test(paragraph)) {
    for (const { segment, index } of words.segment(paragraph)) if (THAI.test(segment) && !NO_START.test(segment)) thaiCuts.add(index);
  }
  let index = 0;
  let before = "";
  for (const char of splitGraphemes(paragraph)) {
    const afterSpace = /[ \t\u3000]$/.test(before) && !/^\s/.test(char);
    const afterHyphen = /\p{L}[-\u2010\u2013]$/u.test(piece) && /^\p{L}/u.test(char);
    const ideograph = before !== "" && (IDEOGRAPH.test(char) || IDEOGRAPH.test(before)) && !/^\s/.test(char) && !NO_START.test(char) && !NO_END.test(before);
    if (afterSpace || afterHyphen || ideograph || thaiCuts.has(index)) cut();
    piece += char;
    before = char;
    index += char.length;
  }
  cut();
  return pieces;
}
