// Page rendering for the viewer. Draws one page into a canvas the caller owns,
// sharp on high-DPI screens, with a bounded queue so scrolling stays smooth.

import type { PageViewport } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "./pdfjs";
import { RenderQueue } from "./thumbnails";

// Safari refuses canvases above ~16.7 M pixels. Stay under it.
const MAX_PIXELS = 16_000_000;

/** At most two pages render at the same time. */
export const pageQueue = new RenderQueue(2);

/** Page size in PDF points at scale 1, with the page rotation applied. */
export interface PageSize {
  width: number;
  height: number;
}

export async function getPageSize(doc: PDFDocumentProxy, pageNumber: number): Promise<PageSize> {
  const page = await doc.getPage(pageNumber);
  const { width, height } = page.getViewport({ scale: 1 });
  return { width, height };
}

/** Sizes of every page, in order. Stops early and rejects when `signal` aborts. */
export async function readPageSizes(doc: PDFDocumentProxy, signal?: AbortSignal): Promise<PageSize[]> {
  const sizes: PageSize[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    sizes.push(await getPageSize(doc, n));
  }
  return sizes;
}

/** The two looks of a check box or a radio button. A look is missing when the file has none. */
export interface ButtonLooks {
  on?: HTMLCanvasElement;
  off?: HTMLCanvasElement;
}

/** AnnotationMode.ENABLE_FORMS of pdf.js: leave out the text of the form fields, and draw each button apart. */
const ENABLE_FORMS = 2;

/** Fields that the caller draws itself, by annotation id. The page is drawn without them. */
export interface OwnFields {
  ids: ReadonlySet<string>;
  /** Gets the looks of the check boxes and radio buttons of the page. */
  onButtons: (looks: ReadonlyMap<string, ButtonLooks>) => void;
}

type FieldCanvases = Map<string, HTMLCanvasElement | HTMLCanvasElement[]>;

/** Sort the canvases that pdf.js made: buttons of the caller go to `onButtons`, the others belong on the page. */
async function placeFieldCanvases(page: PDFPageProxy, viewport: PageViewport, ctx: CanvasRenderingContext2D, canvases: FieldCanvases, { ids, onButtons }: OwnFields) {
  const looks = new Map<string, ButtonLooks>();
  const annotations = (await page.getAnnotations()) as { id: string; rect: number[] }[];
  for (const [id, value] of canvases) {
    const list = Array.isArray(value) ? value : [value];
    const named = (name: string) => list.find((c) => c.getAttribute("data-canvas-name") === name);
    if (ids.has(id)) {
      looks.set(id, { on: named("checked"), off: named("unchecked") });
      continue;
    }
    const rect = annotations.find((a) => a.id === id)?.rect;
    if (!rect) continue;
    // The canvas shows the field upright in the space of the page. The viewport turns it with the page.
    const [cx, cy] = viewport.convertToViewportPoint((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2) as number[];
    const width = Math.abs(rect[2] - rect[0]) * viewport.scale;
    const height = Math.abs(rect[3] - rect[1]) * viewport.scale;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, cx, cy);
    ctx.rotate((viewport.rotation * Math.PI) / 180);
    ctx.drawImage(list[0], -width / 2, -height / 2, width, height);
    ctx.restore();
  }
  onButtons(looks);
}

/**
 * Draw `pageNumber` into `canvas` at `scale` CSS pixels per PDF point. The
 * canvas bitmap is sized for the device pixel ratio; the caller sets the CSS
 * size. Resolves true when the page was drawn, false when the render was
 * aborted or the document is gone.
 */
export async function renderPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale: number,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  ownFields?: OwnFields,
): Promise<boolean> {
  return pageQueue.run(async () => {
    if (signal.aborted) return false;
    try {
      const page = await doc.getPage(pageNumber);
      if (signal.aborted) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      let viewport = page.getViewport({ scale: scale * dpr });
      if (viewport.width * viewport.height > MAX_PIXELS) {
        const factor = Math.sqrt(MAX_PIXELS / (viewport.width * viewport.height));
        viewport = page.getViewport({ scale: scale * dpr * factor });
      }
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) return false;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const canvases: FieldCanvases = new Map();
      // The types of pdf.js do not know the lists of canvases that buttons get.
      const forms = ownFields && { annotationMode: ENABLE_FORMS, annotationCanvasMap: canvases as Map<string, HTMLCanvasElement> };
      const task = page.render({ canvas, canvasContext: ctx, viewport, ...forms });
      const onAbort = () => task.cancel();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        await task.promise;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
      if (ownFields && !signal.aborted) await placeFieldCanvases(page, viewport, ctx, canvases, ownFields);
      return !signal.aborted;
    } catch {
      // Cancelled render, or the document was closed meanwhile.
      return false;
    }
  });
}
