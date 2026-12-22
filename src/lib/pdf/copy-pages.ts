// Copy pages into another document. Merge, split, and organize use this
// instead of PDFDocument.copyPages(), which follows every reference of a page:
// a link to page 9 or a form field with a widget on page 9 also copies page 9,
// so the "deleted" page stays hidden in the output file. It also gives the
// links a second copy of their target page, so they lead nowhere, and it does
// not register the form fields, so a form cannot be filled in anymore.

import {
  PDFArray,
  PDFBool,
  PDFDict,
  type PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  type PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFPageTree,
  PDFRef,
  PDFStream,
  PDFString,
} from "pdf-lib";
import { ResourceReader, streamsIn } from "./used-resources";

const name = (s: string) => PDFName.of(s);

/** Text of a PDF string or name, or undefined for any other object. */
function textOf(object: PDFObject | undefined): string | undefined {
  if (object instanceof PDFString || object instanceof PDFHexString || object instanceof PDFName) return object.decodeText();
  return undefined;
}

function dictOf(dict: PDFDict, key: string): PDFDict | undefined {
  const value = dict.lookup(name(key));
  return value instanceof PDFDict ? value : undefined;
}

function arrayOf(dict: PDFDict, key: string): PDFArray | undefined {
  const value = dict.lookup(name(key));
  return value instanceof PDFArray ? value : undefined;
}

function refsOf(array: PDFArray | undefined): PDFRef[] {
  return (array?.asArray() ?? []).filter((item): item is PDFRef => item instanceof PDFRef);
}

/** The dictionaries in an array, also those that are there by reference. */
function dictsIn(array: PDFArray | undefined): PDFDict[] {
  return (array?.asArray() ?? []).map((_, i) => array!.lookup(i)).filter((item): item is PDFDict => item instanceof PDFDict);
}

/** The value of a field attribute, which can be in a parent field. */
function inherited(field: PDFDict, key: string): PDFObject | undefined {
  const seen = new Set<PDFDict>();
  for (let dict: PDFDict | undefined = field; dict && !seen.has(dict); dict = dictOf(dict, "Parent")) {
    const value = dict.lookup(name(key));
    if (value) return value;
    seen.add(dict);
  }
  return undefined;
}

/** Named destinations of a document: the /Dests dictionary (PDF 1.1) and the /Names /Dests name tree. */
function namedDestinations(doc: PDFDocument): Map<string, PDFArray> {
  const found = new Map<string, PDFArray>();
  const add = (key: string | undefined, value: PDFObject | undefined) => {
    const target = value instanceof PDFDict ? value.lookup(name("D")) : value;
    if (key !== undefined && target instanceof PDFArray) found.set(key, target);
  };

  const old = dictOf(doc.catalog, "Dests");
  for (const [key] of old?.entries() ?? []) add(key.decodeText(), old?.lookup(key));

  const names = dictOf(doc.catalog, "Names");
  const queue = [names && dictOf(names, "Dests")];
  const seen = new Set<PDFDict>();
  while (queue.length) {
    const node = queue.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const pairs = arrayOf(node, "Names");
    for (let i = 0; pairs && i + 1 < pairs.size(); i += 2) add(textOf(pairs.lookup(i)), pairs.lookup(i + 1));
    const kids = arrayOf(node, "Kids");
    for (let i = 0; kids && i < kids.size(); i++) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict) queue.push(kid);
    }
  }
  return found;
}

/** True for a page, a part of the page tree, or a page template: also one that is not in the page tree. */
function isPage(object: PDFObject | undefined): boolean {
  if (object instanceof PDFPageLeaf || object instanceof PDFPageTree) return true;
  return object instanceof PDFDict && (object.lookup(name("Parent")) instanceof PDFPageTree || object.lookup(name("Type")) === name("Template"));
}

/** What the copies of the pages of one document have in common. Read it one time for all parts of a split. */
export interface PageSource {
  doc: PDFDocument;
  /** Each annotation, and each form field with its parents -> the pages where a part of it is. */
  pagesOf: Map<PDFDict, Set<PDFRef>>;
  /** All form fields and their widgets. */
  fields: Set<PDFDict>;
  /** The top-level fields of the form, in their order. */
  formFields: PDFRef[];
  /** Page -> the positions in `formFields` of the fields with a part on it. */
  formFieldsOf: Map<PDFRef, number[]>;
  destinations: () => Map<string, PDFArray>;
  /** A page, form, pattern, or font with only the resources that it uses. Another object stays as it is. */
  trimmed: <T extends PDFObject>(object: T) => T;
}

export function readPageSource(doc: PDFDocument): PageSource {
  const pagesOf = new Map<PDFDict, Set<PDFRef>>();
  const parentsOf = new Map<PDFDict, Set<PDFDict>>();
  const annotations = doc.getPages().map((page) => ({ page: page.ref, dicts: dictsIn(arrayOf(page.node, "Annots")) }));
  const isWidget = (dict: PDFDict) => dict.lookup(name("Subtype")) === name("Widget");

  // Go up and down in the field tree: in some files a widget does not name its parent, or the parent does not list it.
  const form = dictOf(doc.catalog, "AcroForm");
  const queue = [...dictsIn(form && arrayOf(form, "Fields")), ...annotations.flatMap(({ dicts }) => dicts.filter(isWidget))];
  const link = (kid: PDFDict, parent: PDFDict) => {
    if (!parentsOf.has(kid)) parentsOf.set(kid, new Set());
    parentsOf.get(kid)!.add(parent);
  };
  const fields = new Set<PDFDict>();
  for (let field = queue.pop(); field; field = queue.pop()) {
    if (fields.has(field) || isPage(field)) continue;
    fields.add(field);
    const parent = dictOf(field, "Parent");
    if (parent && !isPage(parent)) {
      link(field, parent);
      queue.push(parent);
    }
    for (const kid of dictsIn(arrayOf(field, "Kids"))) {
      link(kid, field);
      queue.push(kid);
    }
  }

  for (const { page, dicts } of annotations) {
    const marks = [...dicts];
    for (let dict = marks.pop(); dict; dict = marks.pop()) {
      if (!pagesOf.has(dict)) pagesOf.set(dict, new Set());
      const pages = pagesOf.get(dict)!;
      if (pages.has(page)) continue;
      pages.add(page);
      marks.push(...(parentsOf.get(dict) ?? []));
    }
  }

  const formFields = refsOf(form && arrayOf(form, "Fields"));
  const formFieldsOf = new Map<PDFRef, number[]>();
  formFields.forEach((ref, i) => {
    const field = doc.context.lookup(ref);
    for (const page of (field instanceof PDFDict && pagesOf.get(field)) || []) {
      if (!formFieldsOf.has(page)) formFieldsOf.set(page, []);
      formFieldsOf.get(page)!.push(i);
    }
  });

  let destinations: Map<string, PDFArray> | undefined;
  const reader = new ResourceReader();
  const trimmed = new Map<PDFObject, PDFObject>();
  return {
    doc,
    pagesOf,
    fields,
    formFields,
    formFieldsOf,
    destinations: () => (destinations ??= namedDestinations(doc)),
    trimmed: <T extends PDFObject>(object: T) => {
      if (!trimmed.has(object)) trimmed.set(object, object instanceof PDFPageLeaf ? trimPage(object, reader) : reader.trim(object));
      return trimmed.get(object) as T;
    },
  };
}

/** The page without its place in the articles of the document, which are not copied. */
function withoutArticles(leaf: PDFPageLeaf): PDFPageLeaf {
  const page = leaf.clone();
  page.delete(name("B"));
  return page;
}

/** The same with only the resources that the content of the page uses. */
function trimPage(leaf: PDFPageLeaf, reader: ResourceReader): PDFPageLeaf {
  const page = withoutArticles(leaf);
  const inheritedResources = page.getInheritableAttribute(name("Resources"));
  const resources = inheritedResources instanceof PDFRef ? page.context.lookup(inheritedResources) : inheritedResources;
  if (resources instanceof PDFDict) {
    const contents = page.lookup(name("Contents"));
    const streams = contents instanceof PDFArray ? contents.asArray().map((_, i) => contents.lookup(i)) : contents ? [contents] : [];
    // Some viewers draw an annotation with the resources of the page when it has none.
    const looks = dictsIn(arrayOf(page, "Annots")).flatMap((annotation) => streamsIn(annotation.lookup(name("AP"))));
    page.set(name("Resources"), reader.used(resources, streams, looks));
  }
  return page;
}

/** The names of the "on" states of a button and its kids, or null if one of them does not tell its states. */
function statesOf(button: PDFDict, isCopied: (dict: PDFDict) => boolean, seen = new Set<PDFDict>()): string[] | null {
  if (seen.has(button)) return [];
  seen.add(button);
  const kids = dictsIn(arrayOf(button, "Kids")).filter(isCopied);
  if (kids.length) {
    const states = kids.map((kid) => statesOf(kid, isCopied, seen));
    return states.every((state) => state !== null) ? states.flat() : null;
  }
  const looks = dictOf(button, "AP");
  const normal = looks && dictOf(looks, "N");
  return normal ? normal.keys().map((key) => key.decodeText()) : null;
}

/** Register the copied top-level fields in the form of `out`, so that they stay fields. */
function addFields(out: PDFDocument, src: PDFDocument, copy: <T extends PDFObject>(object: T) => T, fields: PDFRef[]) {
  const from = dictOf(src.catalog, "AcroForm");
  if (!from || fields.length === 0) return;
  const form = out.catalog.getOrCreateAcroForm();
  const titleOf = (ref: PDFRef) => {
    const field = out.context.lookup(ref);
    return field instanceof PDFDict ? textOf(field.lookup(name("T"))) : undefined;
  };
  const taken = new Set(refsOf(arrayOf(form.dict, "Fields")).map(titleOf));
  /** Name in `src` -> name in `out`. */
  const names = new Map<string, string>();

  for (const srcRef of fields) {
    const ref = copy(srcRef);
    const field = out.context.lookup(ref);
    if (!(field instanceof PDFDict)) continue;
    // Two fields with one name are one field for a viewer: they would show the same value.
    // That is correct in one file, but not for the fields of two files.
    const title = titleOf(ref);
    if (title !== undefined) {
      let unique = names.get(title) ?? title;
      for (let n = 2; !names.has(title) && taken.has(unique); n++) unique = `${title}_${n}`;
      names.set(title, unique);
      taken.add(unique);
      if (unique !== title) field.set(name("T"), PDFHexString.fromText(unique));
    }
    // Defaults of the source form that the field inherits.
    for (const key of ["DA", "Q"]) {
      const value = from.lookup(name(key));
      if (value && !field.has(name(key))) field.set(name(key), copy(value));
    }
    form.addField(ref);
  }

  if (from.lookup(name("NeedAppearances")) === PDFBool.True) form.dict.set(name("NeedAppearances"), PDFBool.True);

  // Fonts that the fields name in /DA. The first file wins when two use one name.
  const resources = dictOf(from, "DR");
  for (const kind of ["Font", "Encoding"].map(name)) {
    const entries = resources?.lookup(kind);
    if (!(entries instanceof PDFDict)) continue;
    const target = dictOf(form.dict, "DR") ?? out.context.obj({});
    form.dict.set(name("DR"), target);
    const targetEntries = target.lookup(kind) ?? out.context.obj({});
    if (!(targetEntries instanceof PDFDict)) continue;
    target.set(kind, targetEntries);
    for (const [key, value] of entries.entries()) {
      if (!targetEntries.has(key)) targetEntries.set(key, copy(value));
    }
  }
}

/**
 * Copy the pages at `indices` (0-based) of `source` to the end of `out`, in that order.
 * Links between copied pages and form fields keep working. The other pages do not get
 * into `out`, nor do their annotations, their form fields, and the images and other
 * resources that no copied page uses. A link to such a page does nothing. A font of
 * a copied page stays as it is, with the characters that only other pages show.
 */
export function addCopiedPages(out: PDFDocument, source: PageSource, indices: number[]): PDFPage[] {
  const src = source.doc;
  const srcPages = src.getPages();
  /** Source page -> its page in `out`. */
  const targets = new Map<PDFRef, PDFRef>();
  for (const index of indices) {
    const { ref } = srcPages[index];
    if (!targets.has(ref)) targets.set(ref, out.context.nextRef());
  }
  const isComplete = targets.size === srcPages.length;

  const isOnCopiedPage = (pages: Set<PDFRef>) => {
    const [few, many] = pages.size < targets.size ? [pages, targets] : [targets, pages];
    for (const page of few.keys()) if (many.has(page)) return true;
    return false;
  };
  /** True for what belongs to another page or to the document as a whole. */
  const isLeftOut = (dict: PDFDict): boolean => {
    const pages = source.pagesOf.get(dict);
    if (pages) return !isOnCopiedPage(pages);
    // A field or a widget that is on no page.
    if (source.fields.has(dict) || dict.lookup(name("Subtype")) === name("Widget")) return true;
    // An annotation that is not in the list of its page.
    const page = dict.get(name("P"));
    if (page instanceof PDFRef && !targets.has(page) && isPage(src.context.lookup(page))) return true;
    const type = dict.lookup(name("Type"));
    return dict === src.catalog || type === name("StructElem") || type === name("StructTreeRoot") || isPage(dict);
  };
  const isCopied = (dict: PDFDict) => !isLeftOut(dict);

  /** The target of a link as a page: not as a name or a structure element of `src`, which are not copied. */
  const pageTarget = (target: PDFObject | undefined): PDFObject | undefined => {
    const title = textOf(target);
    const array = title === undefined ? target : source.destinations().get(title);
    const first = array instanceof PDFArray && array.size() > 0 ? array.lookup(0) : undefined;
    if (!(array instanceof PDFArray) || !(first instanceof PDFDict) || isPage(first)) return array;
    const clone = array.clone();
    clone.set(0, first.get(name("Pg")) ?? PDFNull);
    return clone;
  };

  /**
   * A changed clone of a dictionary that cannot be copied as it is. Check what a dictionary is before
   * you look at its keys: in a resource dictionary, a key is a name that a program selected, for example /V.
   */
  const prepare = (dict: PDFDict): PDFDict => {
    let clone: PDFDict | undefined;
    const set = (key: string, value: PDFObject) => (clone ??= dict.clone()).set(name(key), value);
    const remove = (key: string) => (clone ??= dict.clone()).delete(name(key));

    const isGoTo = dict.lookup(name("S")) === name("GoTo");
    const isLink = source.pagesOf.has(dict) || dict.lookup(name("Subtype")) === name("Link");
    for (const key of isGoTo ? ["D"] : isLink ? ["Dest"] : []) {
      const value = dict.lookup(name(key));
      const target = pageTarget(value);
      if (target && target !== value) set(key, target);
    }
    if (isGoTo && dict.has(name("SD"))) remove("SD");

    const kids = source.fields.has(dict) ? arrayOf(dict, "Kids") : undefined;
    const isKidCopied = kids?.asArray().map((_, i) => {
      const kid = kids.lookup(i);
      return !(kid instanceof PDFDict) || isCopied(kid);
    });
    if (kids && isKidCopied?.includes(false)) {
      const copiedOf = (array: PDFArray) => src.context.obj(array.asArray().filter((_, i) => isKidCopied[i]));
      set("Kids", copiedOf(kids));
      if (inherited(dict, "FT") === name("Btn")) {
        // The values of radio buttons and check boxes: one for each kid.
        const values = arrayOf(dict, "Opt");
        if (values?.size() === kids.size()) set("Opt", copiedOf(values));
        // The selected button is on another page. Its state is often a number, which a viewer
        // would use to find a value in the shorter list: it would show a different button as selected.
        const states = statesOf(dict, isCopied);
        const isOther = (state: string) => statesOf(dict, isLeftOut)?.includes(state);
        // Some files have the value of the button there, not its state.
        const copiedValues = arrayOf(clone ?? dict, "Opt");
        const isValue = (state: string) => copiedValues?.asArray().some((_, i) => textOf(copiedValues.lookup(i)) === state);
        for (const key of ["V", "DV"]) {
          const state = textOf(dict.lookup(name(key)));
          if (state === undefined || !states || states.includes(state)) continue;
          if (isOther(state) || !isValue(state)) set(key, name("Off"));
        }
      }
    }
    // A signature covers the bytes of the whole source file. It cannot be valid in another file.
    // It is the only field value that is a dictionary.
    if (source.fields.has(dict) && dictOf(dict, "V")) remove("V");
    return clone ?? dict;
  };

  const copier = PDFObjectCopier.for(src.context, out.context);
  const copyWithParts = copier.copy;
  const copiedRefs = new Map<PDFRef, PDFRef>();
  const waiting: PDFRef[] = [];
  // The copier calls its own `copy` for each nested object. An object that is there by reference
  // waits: a long chain of objects would overflow the stack.
  copier.copy = <T extends PDFObject>(object: T): T => {
    const target = object instanceof PDFRef ? (targets.get(object) ?? copiedRefs.get(object)) : undefined;
    if (target) return target as PDFObject as T;
    const value = object instanceof PDFRef ? src.context.lookup(object) : object;
    if (value instanceof PDFDict && isLeftOut(value)) return PDFNull as PDFObject as T;
    if (object instanceof PDFRef) {
      const ref = out.context.nextRef();
      copiedRefs.set(object, ref);
      waiting.push(object);
      return ref as PDFObject as T;
    }
    // All pages: all resources belong to a copied page.
    const trimmed = !isComplete && (object instanceof PDFDict || object instanceof PDFStream) ? source.trimmed(object) : object;
    return copyWithParts(trimmed instanceof PDFDict ? (prepare(trimmed) as PDFObject as T) : trimmed);
  };
  const copy = <T extends PDFObject>(object: T): T => {
    const result = object instanceof PDFPageLeaf ? copyWithParts(object) : copier.copy(object);
    for (let ref = waiting.pop(); ref; ref = waiting.pop()) {
      const value = src.context.lookup(ref);
      if (value) out.context.assign(copiedRefs.get(ref)!, copier.copy(value));
    }
    return result as T;
  };

  const used = new Set<PDFRef>();
  const pages = indices.map((index) => {
    const { ref: srcRef, node } = srcPages[index];
    const leaf = copy(isComplete ? withoutArticles(node) : source.trimmed(node));
    // Links lead to the first copy when a page is there more than one time.
    const ref = used.has(srcRef) ? out.context.nextRef() : targets.get(srcRef)!;
    used.add(srcRef);
    out.context.assign(ref, leaf);
    return out.addPage(PDFPage.of(leaf, ref, out));
  });
  const positions = new Set([...targets.keys()].flatMap((page) => source.formFieldsOf.get(page) ?? []));
  const fields = [...positions].sort((a, b) => a - b).map((i) => source.formFields[i]);
  addFields(out, src, copy, fields);
  return pages;
}
