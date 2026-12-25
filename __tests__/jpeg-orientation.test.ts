import { decodePDFRawStream, PDFArray, PDFName, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { imagesToPdf } from "@/lib/pdf/images-to-pdf";
import { jpegOrientation, withoutOrientation } from "@/lib/pdf/jpeg-orientation";
import { applyEdits } from "./helpers/edits";
import { asFile, makeImage, makePdf, openPdf, pageSizes } from "./helpers/fixtures";

const fit = { pageSize: "fit", orientation: "auto", margin: 0 } as const;

/** 40 x 20 pixels as stored, with an EXIF orientation. */
async function phonePhoto(orientation: number): Promise<Uint8Array> {
  const base = sharp({ create: { width: 40, height: 20, channels: 3, background: "#c81e1e" } });
  return new Uint8Array(await base.jpeg().withMetadata({ orientation }).toBuffer());
}

/** The first `cm` matrix of the first page: where the unit square of the image goes. */
async function imageMatrix(pdf: Uint8Array): Promise<number[]> {
  const page = (await openPdf(pdf)).getPage(0);
  const contents = page.node.lookup(PDFName.of("Contents"));
  const streams = contents instanceof PDFArray ? contents.asArray().map((_, i) => contents.lookup(i)) : [contents];
  const text = streams.map((s) => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString("latin1")).join("\n");
  return /((?:\S+\s+){6})cm/.exec(text)![1].trim().split(/\s+/).map(Number);
}

describe("jpegOrientation", () => {
  it("reads each EXIF value", async () => {
    for (const value of [1, 2, 3, 4, 5, 6, 7, 8]) expect(jpegOrientation(await phonePhoto(value))).toBe(value);
  });

  it("gives 1 for a JPEG without the tag, another format, and a cut file", async () => {
    expect(jpegOrientation(await makeImage("jpeg", 8, 8))).toBe(1);
    expect(jpegOrientation(await makeImage("png", 8, 8))).toBe(1);
    const photo = await phonePhoto(6);
    for (let length = 0; length < 200; length++) expect([1, 6]).toContain(jpegOrientation(photo.slice(0, length)));
  });

  it("ignores a tag that is not correct, as a browser does", async () => {
    const photo = await phonePhoto(6);
    const tiff = Buffer.from(photo).indexOf("Exif\0\0") + 6;
    const little = photo[tiff] === 0x49;
    const entry = Buffer.from(photo).indexOf(Buffer.from(little ? [0x12, 1, 3, 0] : [1, 0x12, 0, 3]), tiff);
    const low = little ? 0 : 1; // the low byte of a number of 2 bytes
    const cases = { order: [tiff, 0x58], magic: [tiff + 2 + low, 7], type: [entry + 2 + low, 4], count: [entry + 4 + (little ? 0 : 3), 2] };
    for (const [at, value] of Object.values(cases)) {
      const wrong = photo.slice();
      wrong[at] = value;
      expect(jpegOrientation(wrong)).toBe(1);
      expect(withoutOrientation(wrong)).toBe(wrong);
    }
  });

  it("reads a view into a larger buffer", async () => {
    const photo = await phonePhoto(8);
    const larger = new Uint8Array(photo.length + 7);
    larger.set(photo, 7);
    expect(jpegOrientation(larger.subarray(7))).toBe(8);
    expect(jpegOrientation(withoutOrientation(larger.subarray(7)))).toBe(1);
  });
});

describe("withoutOrientation", () => {
  it("makes the photo upright and does not change the input", async () => {
    const photo = await phonePhoto(6);
    const upright = withoutOrientation(photo);
    expect(jpegOrientation(upright)).toBe(1);
    expect(upright.length).toBe(photo.length);
    expect(jpegOrientation(photo)).toBe(6);
  });
});

describe("imagesToPdf with a phone photo", () => {
  it("turns the page size for a quarter turn", async () => {
    for (const [value, size] of [
      [1, [40, 20]],
      [3, [40, 20]],
      [6, [20, 40]],
      [8, [20, 40]],
    ] as const) {
      const file = asFile(await phonePhoto(value), "photo.jpg", "image/jpeg");
      expect(pageSizes(await openPdf(await imagesToPdf([file], fit)))).toEqual([size]);
    }
  });

  it("draws the stored pixels upright", async () => {
    // Stored top-left corner of the image (0, 1) in the unit square -> its corner on the upright page.
    const corners: Record<number, [number, number]> = {
      1: [0, 20], // top left
      2: [40, 20], // top right
      3: [40, 0], // bottom right
      4: [0, 0], // bottom left
      5: [0, 40], // top left
      6: [20, 40], // top right
      7: [20, 0], // bottom right
      8: [0, 0], // bottom left
    };
    for (const [value, corner] of Object.entries(corners)) {
      const file = asFile(await phonePhoto(Number(value)), "photo.jpg", "image/jpeg");
      const [, , c, d, e, f] = await imageMatrix(await imagesToPdf([file], fit));
      expect([c + e, d + f], `orientation ${value}`).toEqual(corner);
    }
  });
});

describe("applyEdits with a phone photo", () => {
  it("draws the stored pixels upright, also on a rotated page", async () => {
    const data = await phonePhoto(6); // stored 40 x 20, upright 20 x 40
    const edits = [{ type: "image", page: 0, x: 10, y: 30, width: 20, height: 40, data, mime: "image/jpeg" }] as const;
    const at = async (rotation: number, u: number, v: number) => {
      const [a, b, c, d, e, f] = await imageMatrix(await applyEdits(await makePdf([[200, 300]], rotation), [...edits]));
      return [a * u + c * v + e, b * u + d * v + f];
    };
    // Stored top left -> top right of the box, stored bottom left -> top left of the box.
    expect(await at(0, 0, 1)).toEqual([30, 70]);
    expect(await at(0, 0, 0)).toEqual([10, 70]);
    // The same corners on a /Rotate 90 page: visual (u, v) is (200 - v, u) in page space.
    expect(await at(90, 0, 1)).toEqual([130, 30]);
    expect(await at(90, 0, 0)).toEqual([130, 10]);
  });
});
