import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, generateStaticParams } from "@/app/c/[action]/[tool]/route";
import { track } from "@/lib/analytics";
import { countPath, countSegment, countUse } from "@/lib/count";
import { LOCALES } from "@/locales";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("countPath", () => {
  it("names the action and the tool in the path, with no query string", () => {
    expect(countPath("run", "merge-pdf")).toBe("/c/run/merge-pdf");
    expect(countPath("print", "pdf-viewer")).toBe("/c/print/pdf-viewer");
  });

  it("makes a locale-only page id (<kind>:<word>) a plain segment", () => {
    expect(countSegment("edit:tahrir")).toBe("edit-tahrir");
    expect(countSegment("merge:zusammenfuehren")).toBe("merge-zusammenfuehren");
    expect(countSegment("../x?y=1#z")).toBe("-x-y-1-z");
  });
});

describe("countUse", () => {
  it("sends one request with no cache, no cookie, and no referrer", () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    countUse("run", "merge-pdf", send);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("/c/run/merge-pdf", {
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
    });
  });

  it("ignores a failed request and does not try again (offline)", async () => {
    const send = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    expect(() => countUse("run", "merge-pdf", send)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never throws, also when the request cannot start", () => {
    const send = vi.fn(() => {
      throw new TypeError("blocked");
    });
    expect(() => countUse("print", "pdf-viewer", send)).not.toThrow();
  });
});

describe("track", () => {
  function stubBrowser() {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("window", {});
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("counts a tool run and a print, also when Umami is not loaded", () => {
    const fetch = stubBrowser();
    track("tool_run", { tool: "merge-pdf", files: 2, pages: 5, output: "pdf", ms: 120 });
    track("tool_print", { tool: "pdf-viewer", pages: 3 });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/c/run/merge-pdf", "/c/print/pdf-viewer"]);
  });

  it("sends only the tool name: no file count, page count, or time", () => {
    const fetch = stubBrowser();
    track("tool_run", { tool: "split-pdf", files: 1, pages: 12, output: "pdfs", ms: 99 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/c/run/split-pdf");
    expect(init).not.toHaveProperty("body");
  });

  it("counts no other event, and no event without a tool name", () => {
    const fetch = stubBrowser();
    track("page_view", { tool: "merge-pdf" });
    track("toString", { tool: "merge-pdf" });
    track("tool_run");
    track("tool_run", { tool: 3 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still counts when Umami throws, and never throws itself", () => {
    const fetch = vi.fn(() => {
      throw new TypeError("blocked");
    });
    vi.stubGlobal("window", {
      umami: {
        track: () => {
          throw new Error("umami");
        },
      },
    });
    vi.stubGlobal("fetch", fetch);
    expect(() => track("tool_run", { tool: "merge-pdf" })).not.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does nothing on the server", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    track("tool_run", { tool: "merge-pdf" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("count files (src/app/c/[action]/[tool]/route.ts)", () => {
  const params = generateStaticParams();
  const paths = new Set(params.map((p) => countPath(p.action, p.tool)));
  const pages = LOCALES.flatMap((l) => l.pages);

  it("has a run file for each tool page of each locale, and a print file for each viewer page", () => {
    for (const page of pages) {
      expect(paths).toContain(countPath("run", page.id));
      if (page.kind === "view") expect(paths).toContain(countPath("print", page.id));
    }
  });

  it("has no other file, and no two page ids share a file", () => {
    const ids = [...new Set(pages.map((p) => p.id))];
    const viewIds = [...new Set(pages.filter((p) => p.kind === "view").map((p) => p.id))];
    expect(params).toHaveLength(ids.length + viewIds.length);
    expect(paths.size).toBe(params.length);
    for (const { tool } of params) expect(tool).toMatch(/^[a-z0-9-]+$/);
  });

  it("serves a small body, so that every static host keeps the file", async () => {
    const body = await GET().text();
    expect(body.length).toBeGreaterThan(0);
    expect(body.length).toBeLessThan(8);
  });
});
