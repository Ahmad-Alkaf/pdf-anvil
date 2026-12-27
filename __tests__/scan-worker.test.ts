// The worker of the scan tool, with pictures that are only a name and a size: which photo a page is made of, and how large it is.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FULL_PHOTO } from "@/lib/scan/geometry";
import type { ScanJob, ScanResponse } from "@/lib/scan/scan.worker";

const previewPage = vi.fn();
const renderPage = vi.fn();
vi.mock("@/lib/scan/find-paper", () => ({ findPaper: () => null }));
vi.mock("@/lib/scan/render", () => ({ previewPage: (...a: unknown[]) => previewPage(...a), renderPage: (...a: unknown[]) => renderPage(...a), usefulScale: () => 1, packInk: () => new Uint8Array(1) }));

const post = vi.fn();
let send: (event: { data: { id: number; job?: ScanJob } }) => void;
/** The size of the photo in the next file. */
let size = { width: 3000, height: 4000 };

class Canvas {
  name = "";
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext() {
    return {
      fillRect() {},
      scale() {},
      transform() {},
      putImageData() {},
      drawImage: (source: { name: string }) => (this.name = source.name),
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ name: this.name, width, height }),
    };
  }
  convertToBlob = async () => new Blob([this.name]);
}

beforeEach(async () => {
  vi.resetModules();
  post.mockReset();
  const page = { width: 1, height: 1, pixels: { data: new Uint8ClampedArray(4) } };
  previewPage.mockReset().mockReturnValue({ ...page, best: "gray", card: false });
  renderPage.mockReset().mockReturnValue(page);
  vi.stubGlobal("self", { postMessage: post, addEventListener: (_: string, listener: typeof send) => (send = listener) });
  vi.stubGlobal("OffscreenCanvas", Canvas);
  vi.stubGlobal("ImageData", class {});
  vi.stubGlobal("createImageBitmap", async (file: Blob) => ({ ...size, name: await file.text(), close() {} }));
  await import("@/lib/scan/scan.worker");
});

async function run(job: ScanJob): Promise<ScanResponse> {
  const id = post.mock.calls.length;
  send({ data: { id, job } });
  await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(id + 1));
  return post.mock.calls[id][0];
}
const look = { corners: FULL_PHOTO, look: null, full: true, trim: false };

describe("the worker", () => {
  it("makes each page of its own photo, also when another photo was opened after it", async () => {
    await run({ kind: "open", id: "a", file: new Blob(["contract"]) });
    await run({ kind: "preview", id: "a", photo: new Blob(["copy of the contract"]), ...look });
    await run({ kind: "open", id: "b", file: new Blob(["receipt"]) });
    await run({ kind: "preview", id: "a", photo: new Blob(["copy of the contract"]), ...look });
    await run({ kind: "preview", id: "b", photo: new Blob(["copy of the receipt"]), ...look });
    // Right after it was opened, a photo is not read again from its copy.
    expect(previewPage.mock.calls.map(([pixels]) => pixels.name)).toEqual(["contract", "copy of the contract", "receipt"]);
  });

  it("reads at most 12 megapixels of a photo for the PDF, and keeps its proportions", async () => {
    size = { width: 6000, height: 8000 };
    const { ok } = await run({ kind: "page", file: new Blob(["large"]), corners: FULL_PHOTO, turns: 0, look: "color", width: 210, height: 297, round: false, trim: false } as ScanJob);
    expect(ok).toBe(true);
    const { width, height } = renderPage.mock.calls[0][0];
    expect(width * height).toBeLessThanOrEqual(4096 * 3072 * 1.001);
    expect(width * height).toBeGreaterThan(11_000_000);
    expect(width / height).toBeCloseTo(3 / 4, 2);
  });

  it("tells a damaged photo from a file that is no photo", async () => {
    vi.stubGlobal("createImageBitmap", () => Promise.reject(new Error()));
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
    expect(await run({ kind: "open", id: "a", file: new Blob([jpeg]) })).toMatchObject({ ok: false, reason: "damaged" });
    expect(await run({ kind: "open", id: "b", file: new Blob(["text"]) })).toMatchObject({ ok: false, reason: "image" });
  });
});
