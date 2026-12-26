// From the pages to the sheets of the PDF: sizes in millimeters, two cards on one page, and the order.
import { zlibSync } from "fflate";
import { PDFDict, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { FULL_PHOTO } from "@/lib/scan/geometry";
import { layoutSheets, type Shape } from "@/lib/scan/page-layout";
import { type ScanPage, scanToPdf } from "@/lib/scan/scan-pdf";
import { makeImage, openPdf } from "./helpers/fixtures";

const shape = (ratio: number, more: Partial<Shape> = {}): Shape => ({ ratio, full: false, colorful: false, ...more });
const A4 = shape(0.715);
const LETTER = shape(0.77);
const RECEIPT = shape(0.35);
const FRONT = shape(1.6, { colorful: true });
const size = ({ width, height }: { width: number; height: number }) => [Math.round(width * 10) / 10, Math.round(height * 10) / 10];

describe("layoutSheets", () => {
  it("gives A4 and Letter their exact size, and other papers their own shape", () => {
    expect(layoutSheets([A4], "auto").map(size)).toEqual([[210, 297]]);
    expect(layoutSheets([shape(1 / 0.7)], "auto").map(size)).toEqual([[297, 210]]);
    expect(layoutSheets([LETTER], "auto").map(size)).toEqual([[215.9, 279.4]]);
    const [receipt] = layoutSheets([RECEIPT], "auto");
    expect(receipt.width / receipt.height).toBeCloseTo(0.35);
    expect(receipt.format).toBeNull();
  });

  it("uses one format for one document", () => {
    expect(layoutSheets([LETTER, LETTER, A4], "auto").map((s) => s.format)).toEqual(["letter", "letter", null]);
    expect(layoutSheets([A4, A4, shape(0.73)], "auto").map((s) => s.format)).toEqual(["a4", "a4", "a4"]);
  });

  it("puts a page of another shape in the middle of the chosen format, with its proportions", () => {
    const [sheet] = layoutSheets([RECEIPT], "a4");
    const [page] = sheet.pages;
    expect(size(sheet)).toEqual([210, 297]);
    expect(page.width / page.height).toBeCloseTo(0.35);
    expect(page.x * 2 + page.width).toBeCloseTo(210);
    // A full photo is never stretched, not even a little.
    const [photo] = layoutSheets([shape(0.75, { full: true })], "a4")[0].pages;
    expect(photo.width / photo.height).toBeCloseTo(0.75);
  });

  it("puts both sides of a card on one sheet, at the real size", () => {
    for (const choice of ["auto", "cards"] as const) {
      const sheets = layoutSheets([FRONT, FRONT, FRONT], choice);
      expect(sheets.map((s) => s.pages.map((p) => p.page))).toEqual([[0, 1], [2]]);
      expect(sheets[0].pages.map(size)).toEqual([[85.6, 54], [85.6, 54]]);
      expect(sheets[0].pages[1].y).toBeGreaterThan(sheets[0].pages[0].y + sheets[0].pages[0].height);
      expect(sheets.map(size)).toEqual([[210, 297], [210, 297]]);
    }
  });

  it("does not make a card of a plain small sheet, unless the user says so", () => {
    const plain = { ...FRONT, colorful: false };
    expect(layoutSheets([plain, plain], "auto")).toHaveLength(2);
    expect(layoutSheets([plain, plain], "cards")).toHaveLength(1);
  });

  it("keeps the order when a letter is between two cards", () => {
    expect(layoutSheets([FRONT, A4, FRONT], "auto").map((s) => s.pages.map((p) => p.page))).toEqual([[0], [1], [2]]);
  });
});

describe("scanToPdf", () => {
  const page = (more: Partial<ScanPage> = {}): ScanPage => ({ ...A4, file: new Blob(["photo"]), corners: FULL_PHOTO, turns: 0, look: "gray", trim: true, ...more });

  it("makes one page for each sheet, one photo at a time, in the order of the list", async () => {
    const jpeg = await makeImage("jpeg", 30, 40);
    let open = 0;
    const render = vi.fn(async (job: { look: string; width: number }) => {
      expect(++open).toBe(1);
      await Promise.resolve();
      open--;
      return job.look === "bw" ? { width: 10, height: 2, bits: zlibSync(new Uint8Array(4)) } : { width: 30, height: 40, jpeg };
    });
    const progress = vi.fn();
    const pages = [page(), page({ look: "bw", turns: 1 }), page({ ...FRONT }), page({ ...FRONT })];
    const pdf = await openPdf(await scanToPdf(pages, "auto", render, progress));

    expect(pdf.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[595, 842], [595, 842], [595, 842]]);
    expect(render.mock.calls.map(([job]) => Math.round(job.width))).toEqual([210, 210, 86, 86]);
    expect(render.mock.calls[1][0]).toMatchObject({ corners: [FULL_PHOTO[3], FULL_PHOTO[0], FULL_PHOTO[1], FULL_PHOTO[2]] });
    expect(progress.mock.calls.map(([done, total]) => `${done}/${total}`)).toEqual(["0/4", "1/4", "2/4", "3/4", "4/4"]);

    const images = pdf.getPages().map((p) => p.node.Resources()!.lookup(PDFName.of("XObject"), PDFDict).values().map((ref) => pdf.context.lookup(ref) as PDFRawStream));
    expect(images.map((list) => list.length)).toEqual([1, 1, 2]);
    expect(images[1][0].dict.get(PDFName.of("BitsPerComponent"))?.toString()).toBe("1");
  });

  it("stops with the error of a photo", async () => {
    await expect(scanToPdf([page()], "a4", () => Promise.reject(new Error("memory")))).rejects.toThrow("memory");
  });
});
