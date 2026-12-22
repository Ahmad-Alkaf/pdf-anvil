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
  PDFString,
} from "pdf-lib";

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

/**
 * Walk the form fields of `src`. Adds to `leftOut` each field and widget that is not
 * on a copied page, and returns the top-level fields that have a widget there.
 */
function sortFields(src: PDFDocument, keptAnnots: Set<PDFRef>, leftOut: Set<PDFRef>): PDFRef[] {
  const form = dictOf(src.catalog, "AcroForm");
  const seen = new Set<PDFRef>();
  const isKept = (ref: PDFRef): boolean => {
    if (seen.has(ref)) return !leftOut.has(ref);
    seen.add(ref);
    const field = src.context.lookup(ref);
    const kids = field instanceof PDFDict ? arrayOf(field, "Kids") : undefined;
    // Look at all kids (filter, not some): each one that is not kept goes to `leftOut`.
    // A field without kids is its own widget.
    const kept = kids ? refsOf(kids).filter(isKept).length > 0 : keptAnnots.has(ref);
    if (!kept) leftOut.add(ref);
    return kept;
  };
  // Also the fields that a widget names as its parent but that are not in the form.
  for (const ref of keptAnnots) {
    let top = ref;
    const above = new Set<PDFRef>();
    for (;;) {
      above.add(top);
      const field = src.context.lookup(top);
      const parent = field instanceof PDFDict ? field.get(name("Parent")) : undefined;
      if (!(parent instanceof PDFRef) || above.has(parent)) break;
      top = parent;
    }
    if (top !== ref) isKept(top);
  }
  return refsOf(form && arrayOf(form, "Fields")).filter(isKept);
}

/** Register the copied top-level fields in the form of `out`, so that they stay fields. */
function addFields(out: PDFDocument, src: PDFDocument, copier: PDFObjectCopier, fields: PDFRef[]) {
  const from = dictOf(src.catalog, "AcroForm");
  if (!from || fields.length === 0) return;
  const form = out.catalog.getOrCreateAcroForm();
  const titleOf = (ref: PDFRef) => {
    const field = out.context.lookup(ref);
    return field instanceof PDFDict ? textOf(field.lookup(name("T"))) : undefined;
  };
  const taken = new Set(refsOf(arrayOf(form.dict, "Fields")).map(titleOf));

  for (const srcRef of fields) {
    const ref = copier.copy(srcRef);
    const field = out.context.lookup(ref);
    if (!(field instanceof PDFDict)) continue;
    // Two fields with one name are one field for a viewer: they would show the same value.
    const title = titleOf(ref);
    if (title !== undefined) {
      let unique = title;
      for (let n = 2; taken.has(unique); n++) unique = `${title}_${n}`;
      taken.add(unique);
      if (unique !== title) field.set(name("T"), PDFHexString.fromText(unique));
    }
    // Defaults of the source form that the field inherits.
    for (const key of ["DA", "Q"]) {
      const value = from.lookup(name(key));
      if (value && !field.has(name(key))) field.set(name(key), copier.copy(value));
    }
    form.addField(ref);
  }

  if (from.lookup(name("NeedAppearances")) === PDFBool.True) form.dict.set(name("NeedAppearances"), PDFBool.True);

  // Fonts and other resources that the fields name in /DA. The first file wins when two use one name.
  const resources = dictOf(from, "DR");
  for (const [kind] of resources?.entries() ?? []) {
    const entries = resources?.lookup(kind);
    if (!(entries instanceof PDFDict)) continue;
    const target = dictOf(form.dict, "DR") ?? out.context.obj({});
    form.dict.set(name("DR"), target);
    const targetEntries = target.lookup(kind) ?? out.context.obj({});
    if (!(targetEntries instanceof PDFDict)) continue;
    target.set(kind, targetEntries);
    for (const [key, value] of entries.entries()) {
      if (!targetEntries.has(key)) targetEntries.set(key, copier.copy(value));
    }
  }
}

/**
 * Copy the pages at `indices` (0-based) of `src` to the end of `out`, in that order.
 * Links between copied pages and form fields keep working. Nothing of a page that
 * is not in `indices` gets into `out`: a link to such a page does nothing.
 */
export function addCopiedPages(out: PDFDocument, src: PDFDocument, indices: number[]): PDFPage[] {
  const srcPages = src.getPages();
  /** Source page -> its page in `out`. */
  const targets = new Map<PDFRef, PDFRef>();
  for (const index of indices) {
    const { ref } = srcPages[index];
    if (!targets.has(ref)) targets.set(ref, out.context.nextRef());
  }

  // The annotations of the other pages, and the form fields that are only there.
  const keptAnnots = new Set<PDFRef>();
  const leftOut = new Set<PDFRef>();
  for (const page of srcPages) {
    const set = targets.has(page.ref) ? keptAnnots : leftOut;
    for (const ref of refsOf(arrayOf(page.node, "Annots"))) set.add(ref);
  }
  for (const ref of keptAnnots) leftOut.delete(ref);
  const fields = sortFields(src, keptAnnots, leftOut);

  let destinations: Map<string, PDFArray> | undefined;
  /** A changed clone of a dictionary that cannot be copied as it is. */
  const prepare = (dict: PDFDict): PDFDict => {
    let clone: PDFDict | undefined;
    const set = (key: string, value: PDFObject) => (clone ??= dict.clone()).set(name(key), value);

    // A named destination of a link: its name is in the catalog of `src`, which is not copied.
    for (const key of ["Dest", "D"]) {
      if (key === "D" && dict.lookup(name("S")) !== name("GoTo")) continue;
      // The structure tree of `src` is not copied: only the page target of a link stays.
      if (dict.has(name("SD"))) (clone ??= dict.clone()).delete(name("SD"));
      const title = textOf(dict.lookup(name(key)));
      const target = title === undefined ? undefined : (destinations ??= namedDestinations(src)).get(title);
      if (target) set(key, target);
    }
    const kids = arrayOf(dict, "Kids")?.asArray();
    if (kids?.some((kid) => kid instanceof PDFRef && leftOut.has(kid))) {
      const isCopied = (_: PDFObject, i: number) => !(kids[i] instanceof PDFRef && leftOut.has(kids[i]));
      set("Kids", src.context.obj(kids.filter(isCopied)));
      // The values of radio buttons and check boxes: one for each kid.
      const values = dict.lookup(name("FT")) === name("Btn") ? arrayOf(dict, "Opt")?.asArray() : undefined;
      if (values?.length === kids.length) set("Opt", src.context.obj(values.filter(isCopied)));
    }
    // A signature covers the bytes of the whole source file. It cannot be valid in another file.
    if (dict.lookup(name("FT")) === name("Sig") && dict.has(name("V"))) {
      clone ??= dict.clone();
      clone.delete(name("V"));
    }
    return clone ?? dict;
  };

  const copier = PDFObjectCopier.for(src.context, out.context);
  const copy = copier.copy;
  // The copier calls its own `copy` for each nested object.
  copier.copy = <T extends PDFObject>(object: T): T => {
    if (object instanceof PDFRef) {
      const target = targets.get(object);
      if (target) return target as PDFObject as T;
      // Also a page that is not in the page tree: a "deleted" page that another program left in the file.
      const value = src.context.lookup(object);
      if (leftOut.has(object) || value instanceof PDFPageLeaf || value instanceof PDFPageTree) return PDFNull as PDFObject as T;
    } else if (object instanceof PDFDict && !(object instanceof PDFPageLeaf)) {
      return copy(prepare(object) as PDFObject as T);
    }
    return copy(object);
  };

  const used = new Set<PDFRef>();
  const pages = indices.map((index) => {
    const { ref: srcRef, node } = srcPages[index];
    const leaf = copier.copy(node);
    // Links lead to the first copy when a page is there more than one time.
    const ref = used.has(srcRef) ? out.context.nextRef() : targets.get(srcRef)!;
    used.add(srcRef);
    out.context.assign(ref, leaf);
    return out.addPage(PDFPage.of(leaf, ref, out));
  });
  addFields(out, src, copier, fields);
  return pages;
}
