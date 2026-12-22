// The resources (images, fonts, patterns, ...) that a page really uses. Many
// programs give all pages of a file one shared resource dictionary. A copy of
// one page would then bring the images of all other pages with it: no page
// shows them, but they are in the file.
//
// A resource too many is a smaller problem than a lost image: when it is not
// sure that a resource is not used, it stays.

import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, type PDFObject, PDFRawStream, PDFStream } from "pdf-lib";

const constants = new Map<string, PDFName>();
/** The PDF name of a constant. PDFName.of() decodes the text each time, which takes long in a loop. */
function name(constant: string): PDFName {
  let result = constants.get(constant);
  if (!result) constants.set(constant, (result = PDFName.of(constant)));
  return result;
}

/** The content operators, each with the kind of the resource that it names. */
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
const OTHERS =
  "b B b* B* BI BMC BT BX c cm d d0 d1 EI EMC ET EX f F f* G g h i j J K k l m M MP n q Q re RG rg ri s S sc SC T* Tc Td TD Tj TJ TL Tm Tr Ts Tw Tz v w W W* y ' \"";
/** An operator as one number: files have millions of them. */
const codeOf = (operator: string) => [...operator].reduce((code, c) => code * 256 + c.charCodeAt(0), 0);
const OPERATORS = new Map([
  ...OTHERS.split(" ").map((operator) => [codeOf(operator), ""] as const),
  ...Object.entries(KIND_OF).map(([operator, kind]) => [codeOf(operator), kind] as const),
]);
const INLINE_IMAGE = codeOf("ID");

/** Color spaces that take effect without a name in the content. */
const DEFAULTS = ["DefaultGray", "DefaultRGB", "DefaultCMYK"];

/** 1 for each byte that is a character of `s`. */
const bytesOf = (s: string) => Uint8Array.from({ length: 256 }, (_, i) => Number(s.includes(String.fromCharCode(i))));
const SPACE = bytesOf("\0\t\n\f\r ");
const NUMBER = bytesOf("0123456789+-.");
const DELIMITER = bytesOf("()<>[]{}/%");
const TOKEN_END = SPACE.map((space, i) => space | DELIMITER[i]);
const SKIPPED = TOKEN_END.map((end, i) => end | NUMBER[i]);
const [OPEN, CLOSE, LESS, GREATER, SLASH, PERCENT, BACKSLASH, E, I] = [..."()<>/%\\EI"].map((c) => c.charCodeAt(0));

/** The largest content stream to read, after it is decoded. */
const MAX_CONTENT = 100_000_000;
/** Work limit for one file: the bytes of all contents, plus `NAME_WORK` for each search of a name in a dictionary. */
const MAX_WORK = 200_000_000;
const NAME_WORK = 100;

/** Kind -> resource names in the form of `plain()`. */
type Names = Map<string, Set<string>>;
type AddName = (kind: string, resource: string) => void;

const latin1 = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

/** The text of a name. pdf-lib decodes `#2E`, but not `#2e`. */
const plain = (resource: PDFName) => resource.asString().slice(1).replace(/#([0-9a-f]{2})/gi, decodeHex).replace(/#([0-9a-f]{2})/gi, decodeHex);
const decodeHex = (_: string, hex: string) => String.fromCharCode(parseInt(hex, 16));

/** End of the regular characters that start at `at`. */
function endOfToken(bytes: Uint8Array, at: number): number {
  while (at < bytes.length && !TOKEN_END[bytes[at]]) at++;
  return at;
}

/** Reads the names of one content. Most names are there many times: each one becomes a text only one time. */
function nameReader(bytes: Uint8Array) {
  const known = new Map<number, { start: number; end: number; text: string }[]>();
  return (start: number, end: number): string => {
    let hash = end - start;
    for (let i = start; i < end; i++) hash = (hash * 31 + bytes[i]) | 0;
    const same = known.get(hash) ?? [];
    for (const item of same) {
      let i = item.end - item.start === end - start ? 0 : -1;
      while (i >= 0 && start + i < end) i = bytes[start + i] === bytes[item.start + i] ? i + 1 : -1;
      if (i >= 0) return item.text;
    }
    const text = plain(PDFName.of(latin1(bytes.subarray(start, end))));
    known.set(hash, [...same, { start, end, text }]);
    return text;
  };
}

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

/** Calls `add` for each resource name that an operator uses. False if it is possible that it did not find all. */
function readOperators(bytes: Uint8Array, add: AddName): boolean {
  const nameAt = nameReader(bytes);
  let hasInlineImage = false;
  /** Start and end of each name before the operator. */
  let operands: number[] = [];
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
      operands.push(at + 1, end);
      at = end;
    } else if (SKIPPED[byte]) {
      at++;
    } else {
      const start = at;
      let code = 0;
      for (; at < bytes.length && !TOKEN_END[bytes[at]]; at++) code = code * 256 + bytes[at];
      const kind = at - start <= 3 ? OPERATORS.get(code) : undefined;
      if (kind === undefined) {
        if (at - start <= 5 && /^(true|false|null)$/.test(latin1(bytes.subarray(start, at)))) continue;
        return false;
      }
      if (kind) for (let i = 0; i < operands.length; i += 2) add(kind, nameAt(operands[i], operands[i + 1]));
      if (operands.length) operands = [];
      if (code === INLINE_IMAGE) {
        hasInlineImage = true;
        at = endOfInlineImage(bytes, at);
        if (at < 0) return false;
      }
    }
  }
  // The end of the image data is a guess.
  return !hasInlineImage;
}

/** Calls `add` for everything that looks like a name, as a name of each kind. */
function readAllNames(bytes: Uint8Array, add: AddName) {
  const nameAt = nameReader(bytes);
  for (let at = bytes.indexOf(SLASH); at >= 0; at = bytes.indexOf(SLASH, at + 1)) {
    const resource = nameAt(at + 1, endOfToken(bytes, at + 1));
    for (const kind of KINDS) add(kind, resource);
  }
}

/** The decoded data of a content stream, or null if it cannot be read. A missing stream is empty for a viewer. */
function dataOf(stream: PDFObject | undefined): Uint8Array | null {
  if (!stream || stream === PDFNull) return new Uint8Array();
  if (!(stream instanceof PDFRawStream)) return null;
  const params = stream.dict.lookup(name("DecodeParms"));
  for (const item of itemsOf(params) ?? [params]) {
    // pdf-lib does not undo a predictor.
    const predictor = item instanceof PDFDict ? item.lookup(name("Predictor")) : undefined;
    if (predictor && !(predictor instanceof PDFNumber && predictor.asNumber() === 1)) return null;
  }
  try {
    const data = decodePDFRawStream(stream);
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = new Uint8Array(data.getBytes(1 << 16));
      if (part.length === 0) return joined(parts);
      parts.push(part);
      length += part.length;
      if (length > MAX_CONTENT) return null;
    }
  } catch {
    return null;
  }
}

function itemsOf(array: PDFObject | undefined): (PDFObject | undefined)[] | undefined {
  return array instanceof PDFArray ? array.asArray().map((_, i) => array.lookup(i)) : undefined;
}

function joined(parts: Uint8Array[], between: number[] = []): Uint8Array {
  if (parts.length === 1) return parts[0];
  const all = new Uint8Array(parts.reduce((length, part) => length + part.length + between.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    all.set(between, at + part.length);
    at += part.length + between.length;
  }
  return all;
}

/** The streams of a dictionary: the glyphs of a Type 3 font, or the appearances of an annotation with their states. */
export function streamsIn(value: PDFObject | undefined, levels = 2): PDFStream[] {
  if (value instanceof PDFStream) return [value];
  return value instanceof PDFDict && levels > 0 ? value.keys().flatMap((key) => streamsIn(value.lookup(key), levels - 1)) : [];
}

const STANDARD_SPACES =
  "DeviceGray DeviceRGB DeviceCMYK CalGray CalRGB Lab ICCBased Indexed Pattern Separation DeviceN G RGB CMYK I".split(" ");

/** The names in the color space of an image, a shading, or a group, and in the color spaces that these are made of. */
function colorSpaceNames(value: PDFObject | undefined, levels = 5): string[] {
  if (value instanceof PDFName) return STANDARD_SPACES.includes(plain(value)) ? [] : [plain(value)];
  if (levels === 0) return [];
  const dict = value instanceof PDFStream ? value.dict : value;
  if (dict instanceof PDFDict) {
    return ["ColorSpace", "CS", "Shading", "Group", "Alternate"].flatMap((key) => colorSpaceNames(dict.lookup(name(key)), levels - 1));
  }
  const items = itemsOf(value) ?? [];
  // The second item is the name of an ink.
  if (items[0] === name("Separation") || items[0] === name("DeviceN")) items.splice(1, 1);
  return items.flatMap((item) => colorSpaceNames(item, levels - 1));
}

interface Content {
  names: Names | null;
  /** Where to look for the names: first in the resources of the content itself, last in those of the page. */
  scopes: PDFDict[];
}

/** Adds `value` to the set of `key`. False if it is there already. */
function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): boolean {
  const values = map.get(key) ?? new Set();
  if (values.has(value)) return false;
  map.set(key, values.add(value));
  return true;
}

/** Finds the used resources in the pages of one file. */
export class ResourceReader {
  private work = 0;
  /** The names in a form, pattern, or glyph: many pages can use the same one. */
  private readonly names = new Map<PDFStream, Names | null>();
  /** Resource dictionary of one kind -> name in the form of `plain()` -> its keys. */
  private readonly keys = new Map<PDFDict, Map<string, PDFName[]>>();
  /** Form, pattern, or font with resources -> the names that these do not have, or null if it cannot be read. */
  private readonly missing = new Map<PDFObject, Names | null>();

  /**
   * A copy of `resources` with only the entries that `contents` use. `contents` is one
   * content: the streams of a page are parts of it. `others` are drawn with the same
   * resources. `owner` is the form, pattern, or font that has `resources`, if it is not
   * a page. Returns `resources` itself when a stream cannot be read, or when the file is
   * too complex.
   */
  used(resources: PDFDict, contents: (PDFObject | undefined)[], others: PDFObject[] = [], owner?: PDFObject): PDFDict {
    const found = this.find(resources, contents, others);
    if (owner) this.missing.set(owner, found && found.missing);
    if (!found) return resources;
    const result = resources.clone();
    for (const kind of KINDS) {
      const entries = resources.lookup(name(kind));
      if (!(entries instanceof PDFDict)) continue;
      const kept = resources.context.obj({});
      for (const key of found.used.get(kind) ?? []) kept.set(key, entries.get(key)!);
      result.set(name(kind), kept);
    }
    return result;
  }

  /** The keys of `resources` that are used, and the names that are not there. Null if it is not sure. */
  private find(resources: PDFDict, contents: (PDFObject | undefined)[], others: PDFObject[]) {
    const used = new Map<string, Set<PDFName>>();
    const missing: Names = new Map();
    const seenContents = new Map<PDFObject, Set<PDFDict | null>>();
    const seenResources = new Map<PDFObject, Set<PDFDict | null>>();
    const withResources = new Set<PDFObject>();
    let isComplete = true;
    const isNew = (seen: Map<PDFObject, Set<PDFDict | null>>, object: PDFObject, scopes: PDFDict[]) =>
      addTo(seen, object, scopes.length > 1 ? scopes[0] : null);

    const queue: Content[] = [{ names: this.namesIn(contents), scopes: [resources] }];
    for (const kind of DEFAULTS) for (const key of this.keysOf(resources, "ColorSpace")?.get(kind) ?? []) addTo(used, "ColorSpace", key);

    /** Look also into what `resource` draws: a form, a tiling pattern, the glyphs of a Type 3 font, or a soft mask. */
    const addContents = (resource: PDFObject | undefined, scopes: PDFDict[]) => {
      const dict = resource instanceof PDFStream ? resource.dict : resource;
      if (!resource || !(dict instanceof PDFDict)) return;
      const subtype = dict.lookup(name("Subtype"));
      if (!(resource instanceof PDFStream) && subtype !== name("Type3")) {
        // A graphics state can have a soft mask and a font.
        const mask = dict.lookup(name("SMask"));
        const group = mask instanceof PDFDict ? mask.lookup(name("G")) : undefined;
        if (group instanceof PDFStream) addContents(group, scopes);
        const font = itemsOf(dict.lookup(name("Font")))?.[0];
        if (font instanceof PDFDict && font.lookup(name("Subtype")) === name("Type3")) addContents(font, scopes);
        return;
      }
      if (subtype === name("Image") || dict.has(name("ShadingType"))) return;
      const known = this.missing.get(resource);
      if (known !== undefined) {
        queue.push({ names: known, scopes });
        return;
      }
      const own = dict.lookup(name("Resources"));
      if (own instanceof PDFDict) withResources.add(resource);
      // A viewer looks in the page for a name that is not in the resources of the content.
      const inside = own instanceof PDFDict ? [own, ...scopes.filter((scope, i) => scope !== own || i === scopes.length - 1)] : scopes;
      for (const stream of resource instanceof PDFStream ? [resource] : streamsIn(dict.lookup(name("CharProcs")))) {
        if (!isNew(seenContents, stream, inside)) continue;
        if (!this.names.has(stream)) this.names.set(stream, this.namesIn([stream]));
        queue.push({ names: this.names.get(stream)!, scopes: inside });
      }
    };
    for (const other of others) addContents(other, [resources]);

    for (let content = queue.pop(); content; content = queue.pop()) {
      const { names, scopes } = content;
      if (!names) return null;
      for (const [kind, set] of names) {
        this.work += set.size * scopes.length * NAME_WORK;
        if (this.work > MAX_WORK) return null;
        for (const resource of set) {
          const hasIt = scopes.filter((scope) => this.keysOf(scope, kind)?.has(resource));
          if (hasIt.length === 0) addTo(missing, kind, resource);
          const isOwn = hasIt[0] === scopes[0];
          if (!isOwn && scopes.length > 1) isComplete = false;
          // Not in its own resources: viewers do not agree on which one of the others counts.
          for (const scope of isOwn ? [scopes[0]] : hasIt) {
            const isPage = isOwn ? scopes.length === 1 : scope === resources;
            for (const key of this.keysOf(scope, kind)!.get(resource)!) {
              if (isPage) addTo(used, kind, key);
              const value = (scope.lookup(name(kind)) as PDFDict).lookup(key);
              if (!value || !isNew(seenResources, value, scopes)) continue;
              addContents(value, scopes);
              const spaces = colorSpaceNames(value);
              if (spaces.length) queue.push({ names: new Map([["ColorSpace", new Set(spaces)]]), scopes });
            }
          }
        }
      }
    }
    // Each one found all names in its own resources: no page has to look into them again.
    if (isComplete) for (const object of withResources) this.missing.set(object, new Map());
    return { used, missing };
  }

  /** The same form, tiling pattern, or Type 3 font with only the resources that it uses. */
  trim<T extends PDFObject>(object: T): T {
    const dict = object instanceof PDFStream ? object.dict : object;
    const resources = dict instanceof PDFDict ? dict.lookup(name("Resources")) : undefined;
    if (!(dict instanceof PDFDict) || !(resources instanceof PDFDict)) return object;
    const isType3 = dict.lookup(name("Subtype")) === name("Type3");
    if (!(object instanceof PDFRawStream) && !isType3) return object;
    const used =
      object instanceof PDFRawStream ? this.used(resources, [object], [], object) : this.used(resources, [], streamsIn(dict.lookup(name("CharProcs"))), object);
    const clone = dict.clone();
    clone.set(name("Resources"), used);
    return (object instanceof PDFRawStream ? PDFRawStream.of(clone, object.contents) : clone) as PDFObject as T;
  }

  /** The names that a content uses. Null if a stream of it cannot be read. */
  private namesIn(streams: (PDFObject | undefined)[]): Names | null {
    if (this.work > MAX_WORK) return null;
    const parts = streams.map(dataOf);
    if (!parts.every((bytes) => bytes !== null)) return null;
    const names: Names = new Map();
    const add: AddName = (kind, resource) => addTo(names, kind, resource);
    const contents = [joined(parts, [0x0a])];
    // Some viewers join the streams without a space, so a name can start in one stream and end in the next one.
    const filled = parts.filter((part) => part.length > 0);
    if (filled.some((part, i) => i > 0 && !SPACE[part[0]] && !SPACE[filled[i - 1][filled[i - 1].length - 1]])) contents.push(joined(parts));
    for (const content of contents) {
      this.work += content.length;
      // Not correct: a viewer may still draw a part of it.
      if (!readOperators(content, add)) readAllNames(content, add);
    }
    return names;
  }

  private keysOf(resources: PDFDict, kind: string): Map<string, PDFName[]> | undefined {
    const entries = resources.lookup(name(kind));
    if (!(entries instanceof PDFDict)) return undefined;
    let keys = this.keys.get(entries);
    if (!keys) {
      this.keys.set(entries, (keys = new Map()));
      for (const key of entries.keys()) keys.set(plain(key), [...(keys.get(plain(key)) ?? []), key]);
    }
    return keys;
  }
}
