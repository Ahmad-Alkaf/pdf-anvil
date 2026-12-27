// The small rules around the scan pages: the name of the file, a damaged photo, a double tap, and Share.
import { afterEach, describe, expect, it, vi } from "vitest";
import { problemText } from "@/components/tool/scan/problem";
import { scanName } from "@/lib/scan/file-name";
import { isKnownImage } from "@/lib/scan/known-image";
import { canShare, shareFile } from "@/lib/share";
import { steadyTap } from "@/lib/steady-tap";
import type { Messages, ScanText } from "@/locales/types";

const downloadBlob = vi.hoisted(() => vi.fn());
vi.mock("@/lib/download", () => ({ downloadBlob }));

afterEach(() => vi.unstubAllGlobals());

describe("scanName", () => {
  const day = new Date(2026, 0, 7);

  it("has the date when the names are only from a camera", () => {
    const names = ["image.jpg", "IMG_2034.HEIC", "PXL_20260107_101112345.MP.jpg", "20260107_101112.jpg", "WhatsApp Image 2026-01-07 at 10.11.12.jpeg", "DSC01234.JPG", "3F2504E0-4F89-41D3-9A0C-0305E82C3301.jpeg"];
    for (const name of names) expect(scanName([name], day)).toBe("scan-2026-01-07.pdf");
    expect(scanName(names, day)).toBe("scan-2026-01-07.pdf");
  });

  it("keeps the names that a person gave", () => {
    expect(scanName(["invoice.jpg", "receipt.jpg"], day)).toBe("invoice+receipt.pdf");
    expect(scanName(["عقد الإيجار.jpg"], day)).toBe("عقد الإيجار.pdf");
    expect(scanName(["contract page 1.jpg", "IMG_2034.jpg"], day)).toBe("contract page 1+IMG_2034.pdf");
  });
});

describe("isKnownImage", () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

  it("knows JPEG, PNG, and WebP from the first bytes, and no other file", () => {
    for (const start of ["\xff\xd8\xff\xe0", "\x89PNG\r\n\x1a\n", "RIFF\x10\x20\x00\x00WEBPVP8 "]) expect(isKnownImage(bytes(start))).toBe(true);
    for (const start of ["", "GIF89a", "\x00\x00\x00\x18ftypheic", "RIFF\x10\x20\x00\x00AVI LIST", "%PDF-1.7"]) expect(isKnownImage(bytes(start))).toBe(false);
  });
});

describe("problemText", () => {
  it("tells the true reason for a photo that does not open", () => {
    const text = { notLoaded: "loaded", notRead: "read", damaged: "damaged", notProcessed: "processed" } as ScanText;
    const messages = { errors: { "unsupported-image": "format" } } as Messages;
    expect((["unsupported-image", "network", "not-read", "corrupt", "too-large"] as const).map((code) => problemText(code, text, messages))).toEqual(["format", "loaded", "read", "damaged", "processed"]);
  });
});

describe("a double tap", () => {
  const button = (left: number, top: number) => {
    const element = { closest: () => element, getBoundingClientRect: () => ({ left, top, right: left + 160, bottom: top + 48 }) };
    return element;
  };
  const tap = (on: ReturnType<typeof steadyTap>, target: unknown, clientX: number, clientY: number, timeStamp: number, detail = 1) => {
    const stopPropagation = vi.fn();
    on({ target, clientX, clientY, timeStamp, detail, preventDefault: vi.fn(), stopPropagation });
    return stopPropagation.mock.calls.length === 0;
  };
  const done = button(20, 700);
  const create = button(20, 700);

  it("presses only the first button when the page changes under the finger", () => {
    const on = steadyTap();
    expect(tap(on, done, 80, 720, 1000)).toBe(true);
    expect(tap(on, create, 84, 722, 1250)).toBe(false);
    // Not for ever: a person who taps again and again gets the new button.
    expect(tap(on, create, 84, 722, 1500)).toBe(false);
    expect(tap(on, create, 84, 722, 1750)).toBe(true);
  });

  it("does not stop two taps on one button, a tap on another place, or the keyboard", () => {
    const on = steadyTap();
    expect(tap(on, done, 80, 720, 1000)).toBe(true);
    expect(tap(on, done, 80, 720, 1200)).toBe(true);
    expect(tap(on, button(200, 700), 210, 720, 1300)).toBe(true);
    expect(tap(on, done, 80, 720, 2000)).toBe(true);
    expect(tap(on, create, 84, 722, 2200, 0)).toBe(true);
  });
});

describe("Share", () => {
  const file = new File(["%PDF"], "scan.pdf", { type: "application/pdf" });
  const fails = (name: string) => vi.fn().mockRejectedValue(new DOMException("", name));

  it("is only there when the browser can share this file", () => {
    vi.stubGlobal("navigator", {});
    expect(canShare(file)).toBe(false);
    vi.stubGlobal("navigator", { canShare: () => false });
    expect(canShare(file)).toBe(false);
    vi.stubGlobal("navigator", { canShare: ({ files }: { files: File[] }) => files[0] === file });
    expect(canShare(file)).toBe(true);
  });

  it("shows nothing when the user closes the window, and downloads the file when the window does not open", async () => {
    for (const name of ["AbortError", "InvalidStateError"]) {
      vi.stubGlobal("navigator", { share: fails(name) });
      await shareFile(file);
    }
    expect(downloadBlob).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { share: fails("NotAllowedError") });
    await shareFile(file);
    expect(downloadBlob).toHaveBeenCalledWith(file, "scan.pdf");
  });
});
