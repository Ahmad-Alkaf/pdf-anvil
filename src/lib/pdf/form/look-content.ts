// Finds out what the look (appearance stream) of a field shows, without
// drawing it. save.ts uses this to know if a reader can show the value, and
// if the look would cover something that the user drew on the page.

import { decodePDFRawStream, PDFDict, PDFName, PDFRawStream, type PDFContentStream, type PDFStream } from "pdf-lib";

export interface LookContent {
  /** Shows the value: letters with a font that the look has, or a picture, for example a bar code. */
  text: boolean;
  /** Names a font that the look does not have. Some readers show nothing then. */
  missingFont: boolean;
  /** The letters are not all that shows the value: there is a picture, or a drawing with many areas (a bar code). */
  picture: boolean;
  /** Fills an area, or draws an image or another stream: what is under it can be hidden. */
  area: boolean;
}

const N = PDFName.of;
const FILLS = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "sh", "Do", "BI"]);
const SHOWS = new Set(["Tj", "TJ", "'", '"']);
/** A background and a border are a few areas. More are a drawing. */
const MANY_AREAS = 8;
/** What a look can show that this file cannot read: then the look counts as good. */
const UNKNOWN: LookContent = { text: true, missingFont: false, picture: true, area: true };

/** The start of a string, a name, an operator or a number. Dictionaries, arrays, and comments need no more than this here. */
const TOKEN = /%[^\r\n]*|\(|<<|>>|<[\dA-Fa-f\s]*>|\/[^\s()<>[\]{}/%]*|[^\s()<>[\]{}/%]+/g;

/** The end of a string "(…)" that can hold other pairs of brackets. */
function stringEnd(content: string, start: number): number {
  let depth = 0;
  for (let i = start; i < content.length; i++) {
    const char = content[i];
    if (char === "\\") i++;
    else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i + 1;
  }
  return content.length;
}

function contentOf(stream: PDFStream): string {
  const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : (stream as PDFContentStream).getUnencodedContents();
  return new TextDecoder("latin1").decode(bytes);
}

export function readLook(stream: PDFStream): LookContent {
  let content: string;
  try {
    content = contentOf(stream);
  } catch {
    return UNKNOWN; // a filter that pdf-lib does not know
  }
  const resources = stream.dict.lookup(N("Resources"));
  const fonts = resources instanceof PDFDict ? resources.lookup(N("Font")) : undefined;
  const hasFont = (name: string) => fonts instanceof PDFDict && fonts.lookup(N(name.slice(1))) instanceof PDFDict;

  const look: LookContent = { text: false, missingFont: false, picture: false, area: false };
  let font = "";
  let name = "";
  let letters = false;
  let areas = 0;
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(content); match; match = TOKEN.exec(content)) {
    const token = match[0];
    if (token[0] === "(") {
      const end = stringEnd(content, match.index);
      letters ||= content.slice(match.index + 1, end - 1).trim() !== "";
      TOKEN.lastIndex = end;
    } else if (token[0] === "<" && token !== "<<") {
      letters ||= /[^\s0]/.test(token.slice(1, -1).replace(/20/g, ""));
    } else if (token[0] === "/") {
      name = token;
    } else if (token === "Tf") {
      font = name;
    } else if (SHOWS.has(token)) {
      if (letters && hasFont(font)) look.text = true;
      if (letters && !hasFont(font)) look.missingFont = true;
      letters = false;
    } else if (FILLS.has(token)) {
      look.area = true;
      if (++areas > MANY_AREAS || token === "Do" || token === "BI" || token === "sh") return { ...look, text: true, picture: true };
    }
  }
  return look;
}
