// Takes out of a file what a change left behind: the look with the old value
// of a field, for example. No reader shows it, but a person who deletes an ID
// number expects that the number is not in the file any more.

import { PDFArray, PDFDict, PDFRef, PDFStream, type PDFDocument, type PDFObject } from "pdf-lib";

/** The objects that a reader can find: everything from the root of the file down. */
export function usedObjects({ context }: PDFDocument): Set<PDFRef> {
  const used = new Set<PDFRef>();
  const open: (PDFObject | undefined)[] = Object.values(context.trailerInfo);
  while (open.length > 0) {
    let value = open.pop();
    if (value instanceof PDFRef) {
      if (used.has(value)) continue;
      used.add(value);
      value = context.lookup(value);
    }
    if (value instanceof PDFStream) value = value.dict;
    // One at a time: a list can be too long for the arguments of a function.
    if (value instanceof PDFDict) for (const item of value.values()) open.push(item);
    else if (value instanceof PDFArray) for (const item of value.asArray()) open.push(item);
  }
  return used;
}

/** Delete the objects of `before` that nothing uses now. An object that nothing used before stays: the change did not touch it. */
export function deleteUnused(doc: PDFDocument, before: ReadonlySet<PDFRef>) {
  const used = usedObjects(doc);
  for (const ref of before) if (!used.has(ref)) doc.context.delete(ref);
}
