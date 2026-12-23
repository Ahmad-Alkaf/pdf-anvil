// Draws a page of a PDF with pdf.js, as a reader shows it.
import type { PDFDocumentProxy } from "pdfjs-dist";
import { closePdf, openPdf } from "./pdfjs";

interface Canvas {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
}

/** A place on the page as shown: points, origin at the top left corner. */
export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Pixels for each point. */
const SCALE = 2;

export class Picture {
  constructor(
    private readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}

  /** The color at a point of the page. */
  color(x: number, y: number): number[] {
    const at = (Math.round(y * SCALE) * this.width + Math.round(x * SCALE)) * 4;
    return [...this.data.subarray(at, at + 3)];
  }

  /** The place of all pixels in `area` that are not as in `before` (or not white), or null. */
  ink(area?: Place, before?: Picture): Place | null {
    const [left, top, right, bottom] = area ? [area.x, area.y, area.x + area.w, area.y + area.h].map((n) => Math.round(n * SCALE)) : [0, 0, this.width, this.height];
    let [x1, y1, x2, y2] = [Infinity, Infinity, -1, -1];
    for (let y = Math.max(0, top); y < Math.min(bottom, this.height); y++) {
      for (let x = Math.max(0, left); x < Math.min(right, this.width); x++) {
        const at = (y * this.width + x) * 4;
        if (![0, 1, 2].some((i) => Math.abs(this.data[at + i] - (before ? before.data[at + i] : 255)) > 24)) continue;
        [x1, y1, x2, y2] = [Math.min(x1, x), Math.min(y1, y), Math.max(x2, x + 1), Math.max(y2, y + 1)];
      }
    }
    return x2 < 0 ? null : { x: x1 / SCALE, y: y1 / SCALE, w: (x2 - x1) / SCALE, h: (y2 - y1) / SCALE };
  }
}

export async function drawPage(bytes: Uint8Array, pageIndex = 0): Promise<Picture> {
  const doc = await openPdf(bytes);
  try {
    const page = await doc.getPage(pageIndex + 1);
    const viewport = page.getViewport({ scale: SCALE });
    const factory = (doc as PDFDocumentProxy & { canvasFactory: { create(w: number, h: number): Canvas } }).canvasFactory;
    const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return new Picture(data, width, height);
  } finally {
    await closePdf(doc);
  }
}
