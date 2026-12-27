// The pages of the scan tool: what the user must look at, what is not saved, and the order of the previews.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FULL_PHOTO, mapQuad } from "@/lib/scan/geometry";

const openPhoto = vi.fn();
const previewPage = vi.fn();
vi.mock("@/lib/scan/scanner", () => ({ openPhoto: (...a: unknown[]) => openPhoto(...a), previewPage: (...a: unknown[]) => previewPage(...a) }));

type Session = typeof import("@/components/tool/scan/session");
let session: Session;
let PdfError: typeof import("@/lib/pdf/errors").PdfError;
const listen = vi.fn();
const state = () => session.getScan();
const PAPER = mapQuad(FULL_PHOTO, ({ x, y }) => ({ x: 0.1 + x * 0.8, y: 0.1 + y * 0.8 }));
const photo = (paper: { sure: boolean } | null) => ({ photo: new Blob(["small"]), width: 1000, height: 1414, paper: paper && { corners: PAPER, ...paper } });
const files = (...names: string[]) => names.map((name) => new File([name], name, { type: "image/jpeg" }));
const settled = () => vi.waitFor(() => expect(state().pages.every((p) => p.preview || p.error)).toBe(true));

beforeEach(async () => {
  vi.resetModules();
  listen.mockReset();
  vi.stubGlobal("window", { addEventListener: listen, removeEventListener: vi.fn() });
  vi.stubGlobal("document", { documentElement: { style: {} } });
  openPhoto.mockReset().mockResolvedValue(photo({ sure: true }));
  previewPage.mockReset().mockResolvedValue({ image: new Blob(["page"]), best: "gray", card: false });
  session = await import("@/components/tool/scan/session");
  ({ PdfError } = await import("@/lib/pdf/errors"));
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

  it("opens a photo and makes its page with the same id, so that the worker can use the pixels again", async () => {
    session.addPhotos(files("a.jpg", "b.jpg"));
    await settled();
    const ids = state().pages.map((p) => p.id);
    expect(openPhoto.mock.calls.map(([id]) => id)).toEqual(ids);
    expect(previewPage.mock.calls.map(([job]) => job.id)).toEqual(ids);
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

  it("still asks for a look when the next photo came before the page was open", async () => {
    openPhoto.mockResolvedValueOnce(photo({ sure: false }));
    session.addPhotos(files("guess.jpg"));
    session.markSeen(state().pages[0].id);
    session.addPhotos(files("next.jpg"));
    expect(state().open).toBe(state().pages[1].id);
    await settled();
    expect(state().pages.map(session.needsLook)).toEqual([true, false]);
  });

  it("shows why a photo did not open, goes on with the others, and can try it again", async () => {
    openPhoto.mockRejectedValueOnce(new PdfError("unsupported-image")).mockRejectedValueOnce(new PdfError("too-large"));
    session.addPhotos(files("bad.heic", "camera.jpg", "good.jpg"));
    await settled();
    expect(state().pages.map((p) => p.error)).toEqual(["unsupported-image", "too-large", null]);
    expect(session.readyPages(state().pages)).toHaveLength(1);
    // The photo can be only here, so it does not go away without a question.
    session.markSaved(-1);
    session.removePage(state().pages[2].id);
    session.leavePages();
    expect(state().pages).toHaveLength(2);
    session.tryAgain(state().pages[1].id);
    expect(state().pages[1].error).toBeNull();
    await settled();
    expect(await session.readyPages(state().pages)[0].file.text()).toBe("camera.jpg");
  });

  it("tells when the browser cannot read the file any more", async () => {
    const gone = Object.assign(new File([], "gone.jpg"), { arrayBuffer: () => Promise.reject(new DOMException("", "NotReadableError")) });
    session.addPhotos([gone, ...files("b.jpg")]);
    await settled();
    expect(state().pages.map((p) => p.error)).toEqual(["not-read", null]);
  });

  it("makes the finished page again after an error, with no second photo", async () => {
    previewPage.mockRejectedValueOnce(new PdfError("too-large"));
    session.addPhotos(files("a.jpg"));
    await settled();
    expect(state().pages[0]).toMatchObject({ error: "too-large", preview: null });
    session.tryAgain(state().pages[0].id);
    await settled();
    expect(state().pages[0].error).toBeNull();
    expect(openPhoto).toHaveBeenCalledTimes(1);
  });
});

describe("a page", () => {
  it("gets the best look for its corners, until the user selects one", async () => {
    session.addPhotos(files("a.jpg"));
    await settled();
    const { id } = state().pages[0];
    previewPage.mockResolvedValue({ image: new Blob(["page"]), best: "color", card: true });
    session.setCorners(id, FULL_PHOTO, "full");
    await vi.waitFor(() => expect(session.lookOf(state().pages[0])).toBe("color"));
    session.setLook("bw");
    previewPage.mockResolvedValue({ image: new Blob(["page"]), best: "gray", card: false });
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

  it("opens after Undo when it was deleted before it was open", async () => {
    let open!: (value: unknown) => void;
    openPhoto.mockReturnValueOnce(new Promise((resolve) => (open = resolve)));
    session.addPhotos(files("a.jpg", "b.jpg"));
    session.removePage(state().pages[1].id);
    open(photo({ sure: true }));
    await vi.waitFor(() => expect(state().pages[0].preview).toBeTruthy());
    session.undoRemove();
    await settled();
    expect(state().pages.map((p) => [p.name, p.error])).toEqual([["a.jpg", null], ["b.jpg", null]]);
  });

  it("gets the look for all pages also while it opens", async () => {
    let open!: (value: unknown) => void;
    openPhoto.mockResolvedValueOnce(photo({ sure: true })).mockReturnValueOnce(new Promise((resolve) => (open = resolve)));
    session.addPhotos(files("a.jpg", "b.jpg"));
    await vi.waitFor(() => expect(state().pages[0].preview).toBeTruthy());
    session.setLook("bw");
    open(photo({ sure: true }));
    await settled();
    expect(state().pages.map(session.lookOf)).toEqual(["bw", "bw"]);
    expect(previewPage.mock.lastCall![0]).toMatchObject({ look: "bw" });
  });

  it("frees the old picture when a new one is there", async () => {
    const freed = vi.spyOn(URL, "revokeObjectURL");
    session.addPhotos(files("a.jpg"));
    await settled();
    const old = state().pages[0].preview;
    session.turnPage(state().pages[0].id);
    await vi.waitFor(() => expect(state().pages[0].preview).not.toBe(old));
    expect(freed).toHaveBeenCalledWith(old);
  });
});

describe("the memory", () => {
  it("has no picture after the last page is gone, also of photos that were deleted while the work on them went on", async () => {
    const inUse = new Set<string>();
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const url = `blob:${inUse.size}-${Math.random()}`;
      inUse.add(url);
      return url;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void inUse.delete(url));
    let open!: (value: unknown) => void;
    let make!: (value: unknown) => void;
    session.addPhotos(files("a.jpg", "b.jpg", "c.jpg"));
    await settled();
    session.removePage(state().pages[2].id);
    openPhoto.mockReturnValueOnce(new Promise((resolve) => (open = resolve)));
    session.addPhotos(files("opens.jpg"));
    await vi.waitFor(() => expect(openPhoto).toHaveBeenCalledTimes(4));
    session.removePage(state().pages[2].id);
    previewPage.mockReturnValueOnce(new Promise((resolve) => (make = resolve)));
    session.turnPage(state().pages[1].id);
    session.removePage(state().pages[1].id);
    session.clearPages();
    open(photo({ sure: true }));
    make({ image: new Blob(["page"]), best: "gray", card: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(inUse.size).toBe(0);
    vi.restoreAllMocks();
  });
});

describe("the pages for the PDF", () => {
  it("have the file, the corners, the turn, and the look that the user sees", async () => {
    session.addPhotos(files("a.jpg", "b.jpg"));
    await settled();
    const [a, b] = state().pages;
    const mine = mapQuad(PAPER, ({ x, y }) => ({ x: x + 0.01, y }));
    session.setCorners(a.id, mine, "user");
    session.turnPage(a.id);
    session.setLook("bw", a.id);
    const [first, second] = session.readyPages(state().pages);
    // Only at the corners of the tool there is a line of the table to leave out.
    expect(first).toMatchObject({ corners: mine, turns: 1, look: "bw", trim: false, full: false });
    expect(second).toMatchObject({ corners: PAPER, turns: 0, look: "gray", trim: true });
    expect(await first.file.text()).toBe("a.jpg");
    session.setCorners(b.id, FULL_PHOTO, "full");
    expect(session.readyPages(state().pages)[1]).toMatchObject({ corners: FULL_PHOTO, full: true, trim: false });
  });

  it("leave out nothing at the edge of a guess", async () => {
    openPhoto.mockResolvedValueOnce(photo({ sure: false }));
    session.addPhotos(files("a.jpg"));
    await settled();
    expect(session.readyPages(state().pages)[0].trim).toBe(false);
  });
});

describe("work that is not saved", () => {
  it("starts with the photo, before it is open: the browser asks, and another language keeps it", () => {
    openPhoto.mockReturnValue(new Promise(() => {}));
    session.addPhotos(files("camera.jpg"));
    expect(session.isUnsaved()).toBe(true);
    expect(listen.mock.calls.map(([name]) => name)).toContain("beforeunload");
    session.leavePages();
    expect(state().pages).toHaveLength(1);
  });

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
