// Annotation-style edits: text, rectangles (whiteout, highlight), images, and
// freehand ink drawn over existing pages. Existing page content is never
// changed, only covered.
//
// Coordinates. Every op is placed in the *visual frame* of its page: the page
// as a viewer shows it, with /Rotate applied. The origin is the bottom-left
// corner of that visual page, the unit is the PDF point, x grows to the right
// and y grows upward. `pageSize(page)` gives the size of that frame. The UI
// converts screen pixels to this frame and never needs to know about /Rotate;
// `drawEdits` maps the frame into the page's own coordinate space and rotates
// the drawn content so that it reads upright in a viewer.

import {
  BlendMode,
  degrees,
  LineCapStyle,
  LineJoinStyle,
  lineTo,
  moveTo,
  beginText,
  concatTransformationMatrix,
  endText,
  type PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFName,
  type PDFPage,
  type PDFRef,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingColor,
  stroke,
} from "pdf-lib";
import type { Direction } from "@/lib/text/bidi";
import type { TextEngine } from "@/lib/text/engine";
import { cleanText } from "@/lib/text/layout";
import type { TextPainter } from "./draw-text";
import { drawUpright, jpegOrientation } from "./jpeg-orientation";
import { PdfError } from "./errors";
import type { Progress } from "./progress";
import { FONT_NAMES, isWinAnsi, layoutTextBox, type EditFont } from "./text-box";

export interface Point {
  x: number;
  y: number;
}

/** Text box. (x, y) is the TOP-left corner; lines flow downward and wrap inside `width`. */
export interface TextOp {
  type: "text";
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  /** Font size in points. */
  size: number;
  /** "#rrggbb" */
  color: string;
  text: string;
  /** For text that a standard font can write. Other text uses the fonts of the text engine. */
  font: EditFont;
  /** Direction of a line with no letters: that of the page language. */
  direction: Direction;
}

/** Filled rectangle. (x, y) is the bottom-left corner. Whiteout: opaque white. Highlight: yellow, opacity 0.4, multiply. */
export interface RectOp {
  type: "rect";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** "#rrggbb" */
  fill: string;
  /** 0..1, default 1. */
  opacity?: number;
  /** Multiply blend so the text under a highlight stays readable. */
  multiply?: boolean;
}

/** Image (also a signature). (x, y) is the bottom-left corner. */
export interface ImageOp {
  type: "image";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array;
  mime: "image/png" | "image/jpeg";
}

/** Freehand ink: one polyline per stroke. */
export interface PathOp {
  type: "path";
  page: number;
  points: Point[][];
  /** "#rrggbb" */
  color: string;
  /** Stroke width in points. */
  width: number;
}

export type EditOp = TextOp | RectOp | ImageOp | PathOp;

const norm360 = (deg: number) => (((Math.round(deg / 90) * 90) % 360) + 360) % 360;

export interface VisualFrame {
  /** Visual width and height (after /Rotate). */
  vw: number;
  vh: number;
  /** /Rotate, normalized to 0, 90, 180, 270. */
  rotation: number;
  /** Origin of the page box in the page's own space. */
  ox: number;
  oy: number;
}

interface Rectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The same box from its bottom-left corner: a file can name any two opposite corners. */
function upright({ x, y, width, height }: Rectangle): Rectangle {
  return { x: Math.min(x, x + width), y: Math.min(y, y + height), width: Math.abs(width), height: Math.abs(height) };
}

/** The part of the page that a viewer shows: the crop box, cut at the media box. */
function visibleBox(page: PDFPage): Rectangle {
  const media = upright(page.getMediaBox());
  const crop = upright(page.getCropBox());
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

function frameOf(page: PDFPage): VisualFrame {
  const box = visibleBox(page);
  const rotation = norm360(page.getRotation().angle);
  const swap = rotation === 90 || rotation === 270;
  return {
    vw: swap ? box.height : box.width,
    vh: swap ? box.width : box.height,
    rotation,
    ox: box.x,
    oy: box.y,
  };
}

/** Size of the visual frame of a page: what a viewer shows, with /Rotate applied. */
export function pageSize(page: PDFPage): { width: number; height: number } {
  const f = frameOf(page);
  return { width: f.vw, height: f.vh };
}

/**
 * Map a point in the visual frame (origin bottom-left of the displayed page)
 * into the page's own coordinate space. Exported for tests.
 */
export function toPageSpace(frame: VisualFrame, u: number, v: number): Point {
  const { vw, vh, rotation, ox, oy } = frame;
  switch (rotation) {
    case 90:
      return { x: ox + vh - v, y: oy + u };
    case 180:
      return { x: ox + vw - u, y: oy + vh - v };
    case 270:
      return { x: ox + v, y: oy + vw - u };
    default:
      return { x: ox + u, y: oy + v };
  }
}

export function hexToRgb(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return rgb(0, 0, 0);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function drawText(page: PDFPage, frame: VisualFrame, op: TextOp, engine: TextEngine, painter: TextPainter, fontFor: (font: EditFont) => PDFFont, keyOf: (page: PDFPage, ref: PDFRef) => PDFName) {
  const size = Math.max(1, op.size);
  const box = layoutTextBox({ ...op, size, width: Math.max(size, op.width) }, engine.fonts);
  const color = hexToRgb(op.color);
  for (const line of box.lines) {
    const p = toPageSpace(frame, op.x + line.x, op.y - line.baseline);
    if ("text" in line) {
      if (line.text) page.drawText(line.text, { x: p.x, y: p.y, size, font: fontFor(op.font), color, rotate: degrees(frame.rotation) });
      continue;
    }
    if (line.glyphs.glyphs.length === 0) continue;
    const angle = (frame.rotation * Math.PI) / 180;
    const cos = Math.round(Math.cos(angle));
    const sin = Math.round(Math.sin(angle));
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(cos, sin, -sin, cos, p.x, p.y),
      setFillingColor(color),
      beginText(),
      ...painter.line(line.glyphs, 0, 0, size, (ref) => keyOf(page, ref)),
      endText(),
      popGraphicsState(),
    );
  }
}

function drawRect(page: PDFPage, frame: VisualFrame, op: RectOp) {
  const p = toPageSpace(frame, op.x, op.y);
  page.drawRectangle({
    x: p.x,
    y: p.y,
    width: op.width,
    height: op.height,
    color: hexToRgb(op.fill),
    opacity: op.opacity ?? 1,
    blendMode: op.multiply ? BlendMode.Multiply : BlendMode.Normal,
    rotate: degrees(frame.rotation),
  });
}

function drawImage(page: PDFPage, frame: VisualFrame, op: ImageOp, image: PDFImage) {
  const p = toPageSpace(frame, op.x, op.y);
  // The editor shows the photo upright, with the EXIF orientation of the file.
  const orientation = op.mime === "image/jpeg" ? jpegOrientation(op.data) : 1;
  drawUpright(page, image, orientation, { x: p.x, y: p.y, width: op.width, height: op.height, rotate: frame.rotation });
}

function drawPath(page: PDFPage, frame: VisualFrame, op: PathOp) {
  const c = hexToRgb(op.color);
  const ops = [
    pushGraphicsState(),
    setStrokingColor(c),
    setLineWidth(Math.max(0.1, op.width)),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
  ];
  for (const strokePoints of op.points) {
    if (strokePoints.length === 0) continue;
    const first = toPageSpace(frame, strokePoints[0].x, strokePoints[0].y);
    ops.push(moveTo(first.x, first.y));
    if (strokePoints.length === 1) ops.push(lineTo(first.x, first.y));
    for (let i = 1; i < strokePoints.length; i++) {
      const p = toPageSpace(frame, strokePoints[i].x, strokePoints[i].y);
      ops.push(lineTo(p.x, p.y));
    }
    ops.push(stroke());
  }
  ops.push(popGraphicsState());
  page.pushOperators(...ops);
}

/**
 * Draw every op on its page. Ops on pages that do not exist are skipped.
 * The caller calls `painter.finish()` after the last text of the document.
 */
export async function drawEdits(doc: PDFDocument, edits: readonly EditOp[], engine: TextEngine, painter: TextPainter, onProgress?: Progress): Promise<void> {
  const pages = doc.getPages();
  const standardFonts = new Map<EditFont, PDFFont>();
  const fontKeys = new Map<PDFPage, Map<PDFRef, PDFName>>();
  const images = new Map<Uint8Array, PDFImage>();

  const fontFor = (name: EditFont) => {
    let font = standardFonts.get(name);
    if (!font) {
      font = doc.embedStandardFont(FONT_NAMES[name]);
      standardFonts.set(name, font);
    }
    return font;
  };
  const keyOf = (page: PDFPage, ref: PDFRef) => {
    let keys = fontKeys.get(page);
    if (!keys) fontKeys.set(page, (keys = new Map()));
    let key = keys.get(ref);
    if (!key) keys.set(ref, (key = page.node.newFontDictionary("PdfAnvil", ref)));
    return key;
  };
  const imageFor = async (op: ImageOp) => {
    let image = images.get(op.data);
    if (!image) {
      try {
        image = op.mime === "image/jpeg" ? await doc.embedJpg(op.data) : await doc.embedPng(op.data);
      } catch {
        throw new PdfError("unsupported-image");
      }
      images.set(op.data, image);
    }
    return image;
  };

  for (let i = 0; i < edits.length; i++) {
    const op = edits[i];
    onProgress?.(i, edits.length, { key: "placing", index: i + 1, total: edits.length });
    const page = pages[op.page];
    if (!page) continue;
    const frame = frameOf(page);
    switch (op.type) {
      case "text":
        drawText(page, frame, op, engine, painter, fontFor, keyOf);
        break;
      case "rect":
        drawRect(page, frame, op);
        break;
      case "image":
        drawImage(page, frame, op, await imageFor(op));
        break;
      case "path":
        drawPath(page, frame, op);
        break;
    }
  }
  onProgress?.(edits.length, edits.length, { key: "saving" });
}

/** Load the fonts for these texts. Throws when a character has no font: the editor says it before the save. */
export async function prepareText(engine: TextEngine, texts: readonly string[]): Promise<void> {
  const text = texts.filter((t) => !isWinAnsi(cleanText(t))).join("\n");
  if (!text) return;
  await engine.prepare(text);
  const missing = engine.missing(text);
  if (missing.length > 0) throw new PdfError("unsupported-characters", missing.join(" "));
}
