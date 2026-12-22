import { PageSizes, type PDFImage } from "pdf-lib";
import { createPdf, saveStamped } from "./load";
import { PdfError } from "./errors";
import { drawUpright, jpegOrientation, type Orientation } from "./jpeg-orientation";
import type { Progress } from "./progress";

export type PageSizeOption = "fit" | "a4" | "letter";
export type OrientationOption = "auto" | "portrait" | "landscape";

export interface ImagesToPdfOptions {
  pageSize: PageSizeOption;
  orientation: OrientationOption;
  /** Margin in points (72 pt = 1 inch). Ignored for "fit". */
  margin: number;
}

async function decodeToPng(file: File): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new PdfError("unsupported-image", "canvas not available");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

function kind(file: File): "jpg" | "png" | "other" {
  const name = file.name.toLowerCase();
  if (file.type === "image/jpeg" || name.endsWith(".jpg") || name.endsWith(".jpeg")) return "jpg";
  if (file.type === "image/png" || name.endsWith(".png")) return "png";
  return "other";
}

/**
 * Convert images to one PDF. JPG and PNG embed directly. WebP (and anything
 * else the browser can decode) is re-encoded to PNG first.
 * A JPG keeps its bytes; its EXIF orientation becomes a transformation on the page.
 */
export async function imagesToPdf(
  files: File[],
  options: ImagesToPdfOptions,
  onProgress?: Progress,
): Promise<Uint8Array> {
  const doc = await createPdf();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress?.(i, files.length, { key: "adding", name: file.name });
    let image: PDFImage;
    let orientation: Orientation = 1;
    try {
      const k = kind(file);
      if (k === "jpg") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        image = await doc.embedJpg(bytes);
        orientation = jpegOrientation(bytes);
      } else if (k === "png") image = await doc.embedPng(new Uint8Array(await file.arrayBuffer()));
      else image = await doc.embedPng(await decodeToPng(file));
    } catch (err) {
      // Some files lie about their type. Fall back to browser decoding once.
      try {
        image = await doc.embedPng(await decodeToPng(file));
      } catch {
        throw new PdfError("unsupported-image", file.name + (err instanceof Error ? "" : ""));
      }
    }

    const swap = orientation >= 5;
    const iw = swap ? image.height : image.width;
    const ih = swap ? image.width : image.height;

    if (options.pageSize === "fit") {
      const page = doc.addPage([iw, ih]);
      drawUpright(page, image, orientation, { x: 0, y: 0, width: iw, height: ih });
      continue;
    }

    const base = options.pageSize === "a4" ? PageSizes.A4 : PageSizes.Letter;
    const landscape =
      options.orientation === "landscape" || (options.orientation === "auto" && iw > ih);
    const [pw, ph] = landscape ? [base[1], base[0]] : base;
    const m = Math.max(0, options.margin);
    const boxW = pw - 2 * m;
    const boxH = ph - 2 * m;
    const scale = Math.min(boxW / iw, boxH / ih);
    const w = iw * scale;
    const h = ih * scale;
    const page = doc.addPage([pw, ph]);
    drawUpright(page, image, orientation, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }

  onProgress?.(files.length, files.length, { key: "saving" });
  return saveStamped(doc);
}
