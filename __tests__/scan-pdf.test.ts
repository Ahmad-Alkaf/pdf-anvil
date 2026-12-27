// From the pages to the sheets of the PDF: sizes in millimeters, two cards on one page, and the order.
import { unzlibSync, zlibSync } from "fflate";
import { decodePDFRawStream, type PDFArray, PDFDict, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { FULL_PHOTO } from "@/lib/scan/geometry";
import { layoutSheets, type Shape } from "@/lib/scan/page-layout";
import { type ScanPage, scanToPdf } from "@/lib/scan/scan-pdf";
import { makeImage, openPdf } from "./helpers/fixtures";

const shape = (ratio: number, more: Partial<Shape> = {}): Shape => ({ ratio, full: false, card: false, ...more });
const A4 = shape(0.715);
const LETTER = shape(0.77);
const RECEIPT = shape(0.35);
const LEGAL = shape(0.61);
const FRONT = shape(1.6, { card: true });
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

  it("does not stretch A4 to Letter, or Letter to A4", () => {
    for (const [paper, format, ratio] of [[A4, "letter", 210 / 297], [LETTER, "a4", 215.9 / 279.4], [LEGAL, "a4", 215.9 / 355.6], [shape(297 / 210), "letter", 297 / 210]] as const) {
      const [sheet] = layoutSheets([paper], format);
      const [page] = sheet.pages;
      expect(page.width / page.height).toBeCloseTo(ratio, 5);
      expect([page.x * 2 + page.width, page.y * 2 + page.height]).toEqual([expect.closeTo(sheet.width, 5), expect.closeTo(sheet.height, 5)]);
    }
    // The photo shows A4 with a small error: the page still fills the sheet.
    expect(size(layoutSheets([shape(0.68)], "a4")[0].pages[0])).toEqual([210, 297]);
  });

  it("gives a long screenshot the width of the paper, and one long page", () => {
    const [sheet] = layoutSheets([shape(1080 / 9000, { full: true })], "auto");
    expect(size(sheet)).toEqual([210, 1750]);
    expect(size(sheet.pages[0])).toEqual([210, 1750]);
    // A PDF page has a largest size. A phone screen and a long receipt are not that long.
    expect(layoutSheets([shape(1 / 40, { full: true })], "auto")[0].height).toBe(5000);
    expect(layoutSheets([shape(1080 / 2400, { full: true }), RECEIPT], "auto").map((s) => s.height)).toEqual([297, 297]);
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

  it("gives a page of US Legal its size, and never makes a card of it", () => {
    expect(layoutSheets([LEGAL, LEGAL], "auto").map(size)).toEqual([[215.9, 355.6], [215.9, 355.6]]);
    expect(layoutSheets([A4, LEGAL, LETTER], "auto").map((s) => s.format)).toEqual(["a4", "legal", null]);
    // A format that the user chose is for all pages.
    expect(layoutSheets([LEGAL], "letter").map(size)).toEqual([[215.9, 279.4]]);
  });

  it("makes a card of a photo without round corners only when the user says so", () => {
    const paper = shape(1.6);
    expect(layoutSheets([paper, paper], "auto")).toHaveLength(2);
    const [sheet] = layoutSheets([paper, paper], "cards");
    expect(sheet.pages.map(size)).toEqual([[85.6, 54], [85.6, 54]]);
    expect(sheet.pages.map((p) => p.round)).toEqual([false, false]);
    // A screenshot can have the proportions of a card too.
    expect(layoutSheets([shape(1.586, { full: true })], "auto")[0].pages[0].width).toBeGreaterThan(200);
  });

  it("gives each card the exact size, also when the photo shows wrong proportions", () => {
    for (const ratio of [1.48, 1.52, 1.66, 1.7, 1 / 1.49]) {
      expect(size(layoutSheets([shape(ratio)], "cards")[0].pages[0]).sort()).toEqual([54, 85.6]);
    }
    // The shapes of a full photo are not a card, and one that is keeps its proportions.
    expect(layoutSheets([1.5, 1.33, 1.78].map((ratio) => shape(ratio, { full: true })), "cards").map((s) => s.pages[0].width > 200)).toEqual([true, true, true]);
    const [cut] = layoutSheets([shape(1.62, { full: true })], "cards")[0].pages;
    expect(cut.width).toBeCloseTo(85.6);
    expect(cut.width / cut.height).toBeCloseTo(1.62);
  });

  it("changes only the cards with ID card: a letter, both sides of a card, then other pages", () => {
    const sheets = layoutSheets([A4, shape(1.6), shape(1.57), LEGAL, shape(1.414)], "cards");
    expect(sheets.map((s) => s.pages.map((p) => p.page))).toEqual([[0], [1, 2], [3], [4]]);
    expect(sheets.map((s) => size(s.pages[0]))).toEqual([[210, 297], [85.6, 54], [215.9, 355.6], [297, 210]]);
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
    // Black is 0, as packInk() writes it: no key turns it round.
    expect(images[1][0].dict.get(PDFName.of("BitsPerComponent"))?.toString()).toBe("1");
    expect(images[1][0].dict.has(PDFName.of("Decode"))).toBe(false);
    expect([...unzlibSync(images[1][0].contents)]).toEqual([0, 0, 0, 0]);

    // The first card is above the second one. The y of a PDF goes up.
    const contents = pdf.getPage(2).node.Contents() as PDFArray;
    const content = contents.asArray().map((ref) => new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref) as PDFRawStream).decode())).join("\n");
    const [front, back] = [...content.matchAll(/^([-\d.]+) 0 0 ([-\d.]+) ([-\d.]+) ([-\d.]+) cm$/gm)].map((m) => m.slice(1).map((v) => (Number(v) * 25.4) / 72));
    [85.6, 54, 62.2, 158.5].forEach((v, i) => expect(front[i]).toBeCloseTo(v, 0));
    [85.6, 54, 62.2, 84.5].forEach((v, i) => expect(back[i]).toBeCloseTo(v, 0));
  });

  it("stops with the error of a photo", async () => {
    await expect(scanToPdf([page()], "a4", () => Promise.reject(new Error("memory")))).rejects.toThrow("memory");
  });
});
