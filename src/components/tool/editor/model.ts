import type { EditOp, Point } from "@/lib/pdf/edit";
import type { FieldValues } from "@/lib/pdf/form/model";
import type { PageSize } from "@/lib/pdf/render-page";
import type { EditFont } from "@/lib/pdf/text-box";
import type { Direction } from "@/lib/text/bidi";

/*
 * Editor state lives in "visual points": PDF points on the page as the viewer
 * shows it, origin at the TOP-left corner, y growing downward (like CSS). One
 * scale factor turns them into CSS pixels. On save they are flipped into the
 * bottom-left frame that drawEdits expects; drawEdits handles /Rotate.
 */

export type Mode = "select" | "text" | "check" | "date" | "whiteout" | "highlight" | "image" | "draw";

/** In these modes a drag draws on the page, so one finger cannot scroll it, and the form fields do not react. */
export const DRAG_MODES: ReadonlySet<Mode> = new Set(["whiteout", "highlight", "draw"]);

export const HIGHLIGHT = "#ffff00";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Base extends Box {
  id: string;
  /** 0-based page index. */
  page: number;
}
export interface TextObj extends Base {
  type: "text";
  text: string;
  size: number;
  color: string;
  font: EditFont;
  /** Direction of a line with no letters: that of the page language when the user made the text. In another language the text stays as it is. */
  direction: Direction;
  /**
   * Until the user sets the width: the x where the text starts. The box is as
   * wide as its text and grows to the right of this point, or to the left of
   * it for right-to-left text. `x` and `w` are not used then (text-place.ts).
   */
  anchor?: number;
}
export interface RectObj extends Base {
  type: "rect";
  kind: "whiteout" | "highlight";
}
export interface ImageObj extends Base {
  type: "image";
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
}
export interface PathObj extends Base {
  type: "path";
  /** Absolute visual points, top-left origin. */
  points: Point[][];
  color: string;
  width: number;
  /** A check mark: its line gets thicker when the mark gets larger. */
  mark?: boolean;
}
export type EditObj = TextObj | RectObj | ImageObj | PathObj;

/** Everything that Undo goes back over. */
export interface Work {
  objects: readonly EditObj[];
  /** Values of the form fields that the user touched. */
  values: FieldValues;
}

let nextId = 1;
export const newId = () => `o${nextId++}`;

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ---- check marks -------------------------------------------------------------

export type MarkShape = "check" | "cross" | "dot";

/** Strokes of the marks in a box of 1 x 1, y down. */
const MARKS: Record<MarkShape, readonly [number, number][][]> = {
  check: [[[0.05, 0.55], [0.36, 0.9], [0.95, 0.1]]],
  cross: [[[0.1, 0.1], [0.9, 0.9]], [[0.9, 0.1], [0.1, 0.9]]],
  // A line of no length with round ends is a disc.
  dot: [[[0.5, 0.5], [0.5, 0.5]]],
};
const MARK_LINE: Record<MarkShape, number> = { check: 0.14, cross: 0.14, dot: 0.7 };

/** Strokes and line width of a mark with its center at `at`. */
export function markPath(shape: MarkShape, at: Point, size: number): { points: Point[][]; width: number } {
  return {
    points: MARKS[shape].map((stroke) => stroke.map(([x, y]) => ({ x: at.x + (x - 0.5) * size, y: at.y + (y - 0.5) * size }))),
    width: MARK_LINE[shape] * size,
  };
}

// ---- strokes -----------------------------------------------------------------

/** The box around all strokes, with room for the line. */
export function pathBounds(points: readonly Point[][], width: number): Box {
  const all = points.flat();
  if (all.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const x = Math.min(...xs) - width;
  const y = Math.min(...ys) - width;
  return { x, y, w: Math.max(...xs) + width - x, h: Math.max(...ys) + width - y };
}

/** Scale and move strokes that fill the box `from` so that they fit into `into`, in the middle, with the same shape. */
export function fitPath(points: readonly Point[][], from: Box, into: Box): { points: Point[][]; factor: number } {
  const factor = Math.min(into.w / from.w, into.h / from.h);
  const left = into.x + (into.w - from.w * factor) / 2;
  const top = into.y + (into.h - from.h * factor) / 2;
  return { factor, points: points.map((stroke) => stroke.map((p) => ({ x: left + (p.x - from.x) * factor, y: top + (p.y - from.y) * factor }))) };
}

// ---- move and resize ---------------------------------------------------------

/** The object moved by (dx, dy), but not out of the page. `box` is its place now. */
export function moveObject<T extends EditObj>(obj: T, box: Box, dx: number, dy: number, page: PageSize): T {
  const mx = clamp(box.x + dx, 0, Math.max(0, page.width - box.w)) - box.x;
  const my = clamp(box.y + dy, 0, Math.max(0, page.height - box.h)) - box.y;
  const next = { ...obj, x: box.x + mx, y: box.y + my };
  if (next.type === "path") next.points = next.points.map((stroke) => stroke.map((p) => ({ x: p.x + mx, y: p.y + my })));
  if (next.type === "text" && next.anchor !== undefined) next.anchor += mx;
  return next;
}

/** The object with its bottom right corner moved by (dx, dy). */
export function resizeObject(obj: EditObj, box: Box, dx: number, dy: number, page: PageSize): EditObj {
  const min = obj.type === "text" ? obj.size * 2 : 4;
  let w = clamp(box.w + dx, min, page.width - box.x);
  let h = clamp(box.h + dy, min, page.height - box.y);
  if (obj.type === "text") return { ...obj, x: box.x, w, anchor: undefined }; // the height follows from the text
  if (obj.type === "rect") return { ...obj, w, h };
  // Keep the shape of signatures and photos.
  const ratio = box.h / box.w;
  h = w * ratio;
  if (box.y + h > page.height) {
    h = page.height - box.y;
    w = h / ratio;
  }
  if (obj.type === "image") return { ...obj, w, h };
  const factor = w / box.w;
  const points = obj.points.map((stroke) => stroke.map((p) => ({ x: box.x + (p.x - box.x) * factor, y: box.y + (p.y - box.y) * factor })));
  return { ...obj, w, h, points, width: obj.mark ? obj.width * factor : obj.width };
}

// ---- save --------------------------------------------------------------------

/** The objects as operations for drawEdits. `boxOf` gives the place of a text box. */
export function toEditOps(objects: readonly EditObj[], sizes: readonly PageSize[], boxOf: (obj: TextObj) => Box): EditOp[] {
  return objects.flatMap((o): EditOp[] => {
    const height = sizes[o.page]?.height;
    if (height === undefined) return [];
    const rect = { page: o.page, x: o.x, y: height - (o.y + o.h), width: o.w, height: o.h };
    switch (o.type) {
      case "text": {
        if (!o.text.trim()) return [];
        const { x, y, w } = boxOf(o);
        return [{ type: "text", page: o.page, x, y: height - y, width: w, size: o.size, color: o.color, text: o.text, font: o.font, direction: o.direction }];
      }
      case "rect":
        return [o.kind === "whiteout" ? { ...rect, type: "rect", fill: "#ffffff" } : { ...rect, type: "rect", fill: HIGHLIGHT, opacity: 0.4, multiply: true }];
      case "image":
        return [{ ...rect, type: "image", data: o.data, mime: o.mime }];
      case "path":
        return [{ type: "path", page: o.page, points: o.points.map((stroke) => stroke.map((p) => ({ x: p.x, y: height - p.y }))), color: o.color, width: o.width }];
    }
  });
}
