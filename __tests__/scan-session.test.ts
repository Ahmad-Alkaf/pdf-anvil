// The pages of the scan tool: what the user must look at, what is not saved, and the order of the previews.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PdfError } from "@/lib/pdf/errors";
import { FULL_PHOTO, mapQuad } from "@/lib/scan/geometry";

const openPhoto = vi.fn();
const previewPage = vi.fn();
vi.mock("@/lib/scan/scanner", () => ({ openPhoto: (...a: unknown[]) => openPhoto(...a), previewPage: (...a: unknown[]) => previewPage(...a) }));

type Session = typeof import("@/components/tool/scan/session");
let session: Session;
const state = () => session.getScan();
const PAPER = mapQuad(FULL_PHOTO, ({ x, y }) => ({ x: 0.1 + x * 0.8, y: 0.1 + y * 0.8 }));
const photo = (paper: { sure: boolean } | null) => ({ photo: new Blob(["small"]), width: 1000, height: 1414, paper: paper && { corners: PAPER, ...paper } });
const files = (...names: string[]) => names.map((name) => new File(["x"], name, { type: "image/jpeg" }));
const settled = () => vi.waitFor(() => expect(state().pages.every((p) => p.preview || p.error)).toBe(true));

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { documentElement: { style: {} } });
  openPhoto.mockReset().mockResolvedValue(photo({ sure: true }));
  previewPage.mockReset().mockResolvedValue({ image: new Blob(["page"]), best: "gray", colorful: false });
  session = await import("@/components/tool/scan/session");
});

describe("photos", () => {
  it("opens the editor for one photo, and the list for more", async () => {
    session.addPhotos(files("a.jpg"));
    expect(state().open).toBe(state().pages[0].id);
    session.addPhotos(files("b.jpg", "c.jpg"));
    expect(state().open).toBeNull();
    await settled();
    expect(state().pages.map((p) => p.name)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
  });

  it("asks for a look at a guess, and not at a sure paper or the full photo", async () => {
    openPhoto.mockResolvedValueOnce(photo({ sure: true })).mockResolvedValueOnce(photo({ sure: false })).mockResolvedValueOnce(photo(null));
    session.addPhotos(files("sure.jpg", "guess.jpg", "none.jpg"));
    await settled();
    expect(state().pages.map(session.needsLook)).toEqual([false, true, false]);
    expect(state().pages.map((p) => p.source)).toEqual(["paper", "paper", "full"]);
    session.markSeen(state().pages[1].id);
    expect(state().pages.some(session.needsLook)).toBe(false);
  });

  it("shows which photo cannot be opened, and goes on with the others", async () => {
    openPhoto.mockRejectedValueOnce(new PdfError("unsupported-image"));
    session.addPhotos(files("bad.heic", "good.jpg"));
    await settled();
    expect(state().pages.map((p) => p.error)).toEqual(["unsupported-image", null]);
    expect(session.readyPages(state().pages)).toHaveLength(1);
  });
});

describe("a page", () => {
  it("gets the best look for its corners, until the user selects one", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    const { id } = state().pages[0];
    previewPage.mockResolvedValue({ image: new Blob(["page"]), best: "color", colorful: true });
    session.setCorners(id, FULL_PHOTO, "full");
    await vi.waitFor(() => expect(session.lookOf(state().pages[0])).toBe("color"));
    session.setLook("bw");
    previewPage.mockResolvedValue({ image: new Blob(["page"]), best: "gray", colorful: false });
    session.turnPage(id);
    await vi.waitFor(() => expect(state().pages[0].best).toBe("gray"));
    expect(session.lookOf(state().pages[0])).toBe("bw");
    expect(previewPage.mock.lastCall![0]).toMatchObject({ look: "bw", full: true, corners: [FULL_PHOTO[3], FULL_PHOTO[0], FULL_PHOTO[1], FULL_PHOTO[2]] });
  });

  it("makes only one more preview for many changes, with the last one", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    previewPage.mockClear();
    const { id } = state().pages[0];
    for (let i = 0; i < 5; i++) session.setCorners(id, mapQuad(PAPER, (p) => ({ x: p.x + i / 100, y: p.y })), "user");
    await vi.waitFor(() => expect(previewPage).toHaveBeenCalledTimes(2));
    expect(previewPage.mock.calls[1][0].corners[0].x).toBeCloseTo(0.14);
  });

  it("turns its proportions with it", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    const before = session.shapeOf(state().pages[0]).ratio;
    session.turnPage(state().pages[0].id);
    expect(session.shapeOf(state().pages[0]).ratio).toBeCloseTo(1 / before, 1);
  });

  it("comes back to its place with Undo", async () => {
    session.addPhotos(files("a.jpg", "b.jpg", "c.jpg"));
    await settled();
    session.removePage(state().pages[1].id);
    expect(state().pages.map((p) => p.name)).toEqual(["a.jpg", "c.jpg"]);
    session.undoRemove();
    expect(state().pages.map((p) => p.name)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(state().removed).toBeNull();
  });

  it("can come back when a photo that did not open is removed after it", async () => {
    openPhoto.mockResolvedValueOnce(photo({ sure: true })).mockRejectedValueOnce(new PdfError("unsupported-image"));
    session.addPhotos(files("good.jpg", "bad.heic"));
    await settled();
    for (const { id } of state().pages) session.removePage(id);
    session.undoRemove();
    expect(state().pages.map((p) => p.name)).toEqual(["good.jpg"]);
  });
});

describe("work that is not saved", () => {
  it("is there from the photo to the PDF, and again after a change", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    expect(session.isUnsaved()).toBe(true);
    session.leavePages();
    expect(state().pages).toHaveLength(1);
    session.markSaved(session.currentVersion());
    expect(session.isUnsaved()).toBe(false);
    session.setSize("letter");
    expect(session.isUnsaved()).toBe(true);
    session.markSaved(session.currentVersion());
    session.leavePages();
    expect(state().pages).toHaveLength(0);
  });

  it("does not count as saved when it changed while the PDF was made", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    const made = session.currentVersion();
    session.turnPage(state().pages[0].id);
    session.markSaved(made);
    expect(session.isUnsaved()).toBe(true);
  });
});
