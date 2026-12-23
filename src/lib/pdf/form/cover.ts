// A reader draws the fields of a form after the page, so a field can hide what
// the user put on top of it: a signature on a field with a color, or a white
// box on an old value. Such a field must become a part of its page, under the
// new content, as the editor shows it.

import { PDFArray, PDFBool, PDFDict, PDFName, type PDFDocument } from "pdf-lib";
import type { TextEngine } from "@/lib/text/engine";
import { frameOf, toPageSpace, type EditOp, type Point, type VisualFrame } from "../edit";
import { layoutTextBox } from "../text-box";
import { currentLook, isVisible, rectOf, textToShow, type WidgetDict } from "./look";
import { readLook } from "./look-content";

const N = PDFName.of;

interface Area {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The box around two points of the visual frame, in the space of the page. */
function areaOf(frame: VisualFrame, a: Point, b: Point, margin = 0): Area {
  const p = toPageSpace(frame, a.x, a.y);
  const q = toPageSpace(frame, b.x, b.y);
  return { x1: Math.min(p.x, q.x) - margin, y1: Math.min(p.y, q.y) - margin, x2: Math.max(p.x, q.x) + margin, y2: Math.max(p.y, q.y) + margin };
}

/** The areas that an object covers: one for each line of a text and for each piece of a stroke. */
function areas(op: EditOp, frame: VisualFrame, engine: TextEngine): Area[] {
  switch (op.type) {
    case "text": {
      const box = layoutTextBox(op, engine.fonts);
      return box.lines.filter((line) => line.width > 0).map((line) => areaOf(frame, { x: op.x + line.x, y: op.y - line.baseline }, { x: op.x + line.x + line.width, y: op.y - line.baseline + op.size * 0.7 }));
    }
    case "path":
      return op.points.flatMap((stroke) => stroke.map((point, i) => areaOf(frame, stroke[Math.max(0, i - 1)], point, op.width / 2)));
    default:
      return [areaOf(frame, op, { x: op.x + op.width, y: op.y + op.height })];
  }
}

const meet = (a: Area, b: Area) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
const isOpaque = (op: EditOp) => op.type === "image" || (op.type === "rect" && !op.multiply);

/** What the field draws over the page. */
function paint(dict: PDFDict, stale: boolean): { area: boolean; any: boolean } {
  const look = stale ? null : currentLook(dict);
  if (look) {
    const { area, text, missingFont } = readLook(look.stream);
    return { area, any: area || text || missingFont };
  }
  // The reader makes the look from the color of the field and its value.
  const color = dict.lookupMaybe(N("MK"), PDFDict)?.lookup(N("BG"));
  const area = color instanceof PDFArray && color.size() > 0;
  return { area, any: area || (textToShow(dict) ?? "x").trim() !== "" };
}

/** The fields that would hide a part of the new content. Thin letters of a field on top of a line hide nothing. */
export function coveredWidgets(doc: PDFDocument, widgets: readonly WidgetDict[], edits: readonly EditOp[], engine: TextEngine): Set<PDFDict> {
  const form = doc.catalog.lookup(N("AcroForm"));
  const stale = form instanceof PDFDict && form.lookup(N("NeedAppearances")) === PDFBool.True;
  const covered = new Set<PDFDict>();
  for (const [index, page] of doc.getPages().entries()) {
    const fields = widgets.filter((w) => w.pageIndex === index && isVisible(w.dict));
    const ops = edits.filter((op) => op.page === index);
    if (fields.length === 0 || ops.length === 0) continue;
    const frame = frameOf(page);
    const objects = ops.map((op) => ({ opaque: isOpaque(op), areas: areas(op, frame, engine) }));
    for (const { dict } of fields) {
      const rect = rectOf(dict);
      const above = objects.filter((o) => o.areas.some((area) => meet(area, rect)));
      if (above.length === 0) continue;
      const { area, any } = paint(dict, stale);
      if (area || (any && above.some((o) => o.opaque))) covered.add(dict);
    }
  }
  return covered;
}
