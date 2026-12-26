// Makes the PDF from the scanned pages. One photo at a time is open, so 20 pages do not need more
// memory than one.
import { concatTransformationMatrix, drawObject, PDFName, PDFRawStream, popGraphicsState, pushGraphicsState } from "pdf-lib";
import { createPdf, saveStamped } from "@/lib/pdf/load";
import type { Progress } from "@/lib/pdf/progress";
import type { Look } from "./clean";
import { type Quad, turned } from "./geometry";
import { layoutSheets, type Shape, type SheetSize } from "./page-layout";
import type { PageJob } from "./render";
import type { RenderedPage } from "./scanner";

export interface ScanPage extends Shape {
  file: Blob;
  /** As a part of the photo, 0 to 1. */
  corners: Quad;
  /** Quarter turns to the right. */
  turns: number;
  look: Look;
  /** See PageJob. */
  trim: boolean;
}

/** Corners are a part of the photo here. */
export type RenderPage = (job: { file: Blob } & PageJob) => Promise<RenderedPage>;

/** PDF points for each millimeter. */
const POINTS = 72 / 25.4;

export async function scanToPdf(pages: ScanPage[], size: SheetSize, render: RenderPage, onProgress?: Progress): Promise<Uint8Array> {
  const doc = await createPdf();
  for (const sheet of layoutSheets(pages, size)) {
    const target = doc.addPage([sheet.width * POINTS, sheet.height * POINTS]);
    for (const { page: index, x, y, width, height, round } of sheet.pages) {
      onProgress?.(index, pages.length, { key: "image", index: index + 1, total: pages.length });
      const { file, corners, turns, look, trim } = pages[index];
      const image = await render({ file, corners: turned(corners, turns), look, width, height, round, trim });
      const ref = image.jpeg
        ? (await doc.embedJpg(image.jpeg)).ref
        : doc.context.register(
            PDFRawStream.of(
              doc.context.obj({
                Type: "XObject",
                Subtype: "Image",
                Width: image.width,
                Height: image.height,
                ColorSpace: "DeviceGray",
                BitsPerComponent: 1,
                Filter: "FlateDecode",
              }),
              image.bits,
            ),
          );
      const name: PDFName = target.node.newXObject("Scan", ref);
      target.pushOperators(
        pushGraphicsState(),
        concatTransformationMatrix(width * POINTS, 0, 0, height * POINTS, x * POINTS, (sheet.height - y - height) * POINTS),
        drawObject(name),
        popGraphicsState(),
      );
    }
  }
  onProgress?.(pages.length, pages.length, { key: "saving" });
  return saveStamped(doc);
}
