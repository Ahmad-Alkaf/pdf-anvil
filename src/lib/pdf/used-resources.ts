// The resources (images, fonts, patterns, ...) that a page really uses. Many
// programs give all pages of a file one shared resource dictionary. A copy of
// one page would then bring the images of all other pages with it: no page
// shows them, but they are in the file.

import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, type PDFObject, PDFRawStream, PDFStream } from "pdf-lib";

const name = (s: string) => PDFName.of(s);

/** Content operators that take a resource name -> the resource dictionary with that name. */
const KIND_OF: Record<string, string> = {
  Do: "XObject",
  Tf: "Font",
  gs: "ExtGState",
  CS: "ColorSpace",
  cs: "ColorSpace",
  ID: "ColorSpace", // the entries of an inline image
  SCN: "Pattern",
  scn: "Pattern",
  sh: "Shading",
  BDC: "Properties",
  DP: "Properties",
};
const KINDS = [...new Set(Object.values(KIND_OF))];

const OPERATORS = new Set([
  ...Object.keys(KIND_OF),
  ..."b B b* B* BI BMC BT BX c cm d d0 d1 EI EMC ET EX f F f* G g h i j J K k l m M MP n q Q re".split(" "),
  ..."RG rg ri s S sc SC T* Tc Td TD Tj TJ TL Tm Tr Ts Tw Tz v w W W* y ' \"".split(" "),
]);

/** Color spaces that take effect without a name in the content. */
const DEFAULTS = ["DefaultGray", "DefaultRGB", "DefaultCMYK"].map(name);

/** 1 for each byte that is a character of `s`. */
const codes = (s: string) => Uint8Array.from({ length: 256 }, (_, i) => Number(s.includes(String.fromCharCode(i))));
const SPACE = codes("\0\t\n\f\r ");
const DELIMITER = codes("()<>[]{}/%");
const NUMBER = codes("0123456789+-.");
const [OPEN, CLOSE, LESS, GREATER, SLASH, PERCENT, BACKSLASH, E, I] = [..."()<>/%\\EI"].map((c) => c.charCodeAt(0));

/** A resource name and its kind, for example Im1 of XObject. */
type Name = [kind: string, resource: PDFName];
type AddName = (kind: string, resource: PDFName) => void;

/** End of the regular characters that start at `at`. */
function endOfToken(bytes: Uint8Array, at: number): number {
  while (at < bytes.length && !SPACE[bytes[at]] && !DELIMITER[bytes[at]]) at++;
  return at;
}

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

/** Position after the EI that ends the inline image data at `at`, or -1 if it is not sure where the data ends. */
function endOfInlineImage(bytes: Uint8Array, at: number): number {
  for (; at + 1 < bytes.length; at++) {
    if (bytes[at] !== E || bytes[at + 1] !== I) continue;
    const next = bytes.subarray(at + 2, at + 14);
    if (next.length && !SPACE[next[0]]) continue;
    // An EI that is a part of the image data has other data after it.
    return next.every((b) => (b >= 0x20 && b < 0x7f) || (b !== 0 && SPACE[b] === 1)) ? at + 2 : -1;
  }
  return -1;
}

/** Calls `add` for each resource name that an operator uses. False if this is not a correct content stream. */
function readOperators(bytes: Uint8Array, add: AddName): boolean {
  let operands: PDFName[] = [];
  let at = 0;
  while (at < bytes.length) {
    const byte = bytes[at];
    if (byte === PERCENT) {
      while (at < bytes.length && bytes[at] !== 0x0a && bytes[at] !== 0x0d) at++;
    } else if (byte === OPEN) {
      let depth = 0;
      do {
        if (bytes[at] === BACKSLASH) at++;
        else if (bytes[at] === OPEN) depth++;
        else if (bytes[at] === CLOSE) depth--;
        at++;
      } while (depth > 0 && at < bytes.length);
      if (depth > 0) return false;
    } else if (byte === LESS && bytes[at + 1] !== LESS) {
      at = bytes.indexOf(GREATER, at) + 1;
      if (at === 0) return false;
    } else if (byte === LESS) {
      at += 2;
    } else if (byte === SLASH) {
      const end = endOfToken(bytes, at + 1);
      operands.push(name(latin1(bytes.subarray(at + 1, end))));
      at = end;
    } else if (SPACE[byte] || DELIMITER[byte] || NUMBER[byte]) {
      at++;
    } else {
      const end = endOfToken(bytes, at);
      const operator = end - at > 5 ? "" : latin1(bytes.subarray(at, end));
      if (operator === "true" || operator === "false" || operator === "null") {
        at = end;
        continue;
      }
      if (!OPERATORS.has(operator)) return false;
      at = operator === "ID" ? endOfInlineImage(bytes, end) : end;
      if (at < 0) return false;
      if (Object.hasOwn(KIND_OF, operator)) for (const operand of operands) add(KIND_OF[operator], operand);
      operands = [];
    }
  }
  return true;
}

/** Calls `add` for everything that looks like a name, as a name of each kind. */
function readAllNames(bytes: Uint8Array, add: AddName) {
  for (let at = bytes.indexOf(SLASH); at >= 0; at = bytes.indexOf(SLASH, at + 1)) {
    const resource = name(latin1(bytes.subarray(at + 1, endOfToken(bytes, at + 1))));
    for (const kind of KINDS) add(kind, resource);
  }
}

/** The decoded data of a content stream, or null if it cannot be read. A missing stream is empty for a viewer. */
function dataOf(stream: PDFObject | undefined): Uint8Array | null {
  if (!stream || stream === PDFNull) return new Uint8Array();
  if (!(stream instanceof PDFRawStream)) return null;
  const params = stream.dict.lookup(name("DecodeParms"));
  for (const item of params instanceof PDFArray ? params.asArray().map((_, i) => params.lookup(i)) : [params]) {
    // pdf-lib does not undo a predictor.
    const predictor = item instanceof PDFDict ? item.lookup(name("Predictor")) : undefined;
    if (predictor && !(predictor instanceof PDFNumber && predictor.asNumber() === 1)) return null;
  }
  try {
    return decodePDFRawStream(stream).decode();
  } catch {
    return null;
  }
}

/** The streams of a dictionary: the glyphs of a Type 3 font, or the appearances of an annotation with their states. */
export function streamsIn(value: PDFObject | undefined, levels = 2): PDFStream[] {
  if (value instanceof PDFStream) return [value];
  return value instanceof PDFDict && levels > 0 ? value.keys().flatMap((key) => streamsIn(value.lookup(key), levels - 1)) : [];
}

/** The names that a content uses. Null if a stream of it cannot be read. */
function namesIn(streams: (PDFObject | undefined)[]): Name[] | null {
  const data = streams.map(dataOf);
  if (!data.every((bytes) => bytes !== null)) return null;
  const content = joined(data);
  const names: Name[] = [];
  const add: AddName = (kind, resource) => names.push([kind, resource]);
  // Not correct: a viewer may still draw a part of it.
  if (!readOperators(content, add)) readAllNames(content, add);
  return names;
}

/** The names in a form, pattern, or glyph: many pages can use the same one. */
const known = new WeakMap<PDFStream, Name[] | null>();
function namesInStream(stream: PDFStream): Name[] | null {
  let names = known.get(stream);
  if (names === undefined) known.set(stream, (names = namesIn([stream])));
  return names;
}

interface Content {
  names: Name[] | null;
  /** Where to look for the names: first in the resources of the content itself, last in those of the page. */
  scopes: PDFDict[];
}

/** The contents that a resource draws: a form, a tiling pattern, the glyphs of a Type 3 font, or a soft mask. */
function contentsOf(resource: PDFObject | undefined, scopes: PDFDict[]): [PDFStream, PDFDict[]][] {
  const dict = resource instanceof PDFStream ? resource.dict : resource;
  if (!(dict instanceof PDFDict)) return [];
  const own = dict.lookup(name("Resources"));
  // A viewer looks in the page for a name that is not in the resources of the content.
  const inside = own instanceof PDFDict && own !== scopes[0] ? [own, ...scopes] : scopes;
  if (resource instanceof PDFStream) {
    const isData = dict.lookup(name("Subtype")) === name("Image") || dict.has(name("ShadingType"));
    return isData ? [] : [[resource, inside]];
  }
  if (dict.lookup(name("Subtype")) === name("Type3")) return streamsIn(dict.lookup(name("CharProcs"))).map((glyph) => [glyph, inside]);
  const mask = dict.lookup(name("SMask")); // of a graphics state
  return mask instanceof PDFDict ? contentsOf(mask.lookup(name("G")), scopes) : [];
}

/**
 * A copy of `resources` with only the entries that `contents` use. `contents` is one
 * content: the streams of a page are parts of it. `others` are forms or fonts that
 * are drawn with the same resources. Returns `resources` itself when a stream cannot be read.
 */
export function usedResources(resources: PDFDict, contents: (PDFObject | undefined)[], others: PDFObject[] = []): PDFDict {
  const used = new Map(KINDS.map((kind) => [kind, new Set<PDFName>()]));
  const seen = new Map<PDFStream, Set<PDFDict>>();
  const queue: Content[] = [{ names: namesIn(contents), scopes: [resources] }];
  const addContents = (found: [PDFStream, PDFDict[]][]) => {
    for (const [stream, scopes] of found) {
      const before = seen.get(stream) ?? new Set();
      if (before.has(scopes[0])) continue;
      seen.set(stream, before.add(scopes[0]));
      queue.push({ names: namesInStream(stream), scopes });
    }
  };
  addContents(others.flatMap((other) => contentsOf(other, [resources])));
  queue.push({ names: DEFAULTS.map((resource) => ["ColorSpace", resource]), scopes: [resources] });

  for (let content = queue.pop(); content; content = queue.pop()) {
    if (!content.names) return resources;
    for (const [kind, resource] of content.names) {
      const { scopes } = content;
      const hasIt = scopes.filter((scope) => entriesOf(scope, kind)?.has(resource));
      // Not in its own resources: viewers do not agree on which one of the others counts.
      for (const scope of hasIt[0] === scopes[0] ? [scopes[0]] : hasIt) {
        if (scope === resources) used.get(kind)!.add(resource);
        addContents(contentsOf(entriesOf(scope, kind)!.lookup(resource), scopes));
      }
    }
  }

  const result = resources.clone();
  for (const [kind, names] of used) {
    const entries = entriesOf(resources, kind);
    if (!entries) continue;
    const kept = resources.context.obj({});
    for (const resource of names) kept.set(resource, entries.get(resource)!);
    result.set(name(kind), kept);
  }
  return result;
}

function entriesOf(resources: PDFDict, kind: string): PDFDict | undefined {
  const entries = resources.lookup(name(kind));
  return entries instanceof PDFDict ? entries : undefined;
}

/** The parts of a page content, with a line break between them. */
function joined(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0];
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length + 1, 0)).fill(0x0a);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length + 1;
  }
  return all;
}

/** The same form, tiling pattern, or Type 3 font with only the resources that it uses. */
export function withUsedResources<T extends PDFStream | PDFDict>(object: T): T {
  const dict = object instanceof PDFStream ? object.dict : (object as PDFDict);
  const resources = dict.lookup(name("Resources"));
  if (!(resources instanceof PDFDict)) return object;
  let used: PDFDict;
  if (object instanceof PDFRawStream) used = usedResources(resources, [object]);
  else if (dict.lookup(name("Subtype")) === name("Type3")) used = usedResources(resources, [], [object]);
  else return object;
  const clone = dict.clone();
  clone.set(name("Resources"), used);
  return (object instanceof PDFRawStream ? PDFRawStream.of(clone, object.contents) : clone) as T;
}
