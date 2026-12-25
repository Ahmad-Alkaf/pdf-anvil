// The preload after the page load: the scheduler, the pdf.js files, and the
// qpdf engine (main thread and worker). The real pdf.js and qpdf are not
// loaded here; qpdf.test.ts runs the real qpdf.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadEngine = vi.fn();
const runWithEngine = vi.fn();
vi.mock("@/lib/pdf/qpdf-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pdf/qpdf-core")>()),
  loadEngine: (...args: unknown[]) => loadEngine(...args),
  runWithEngine: (...args: unknown[]) => runWithEngine(...args),
}));

beforeEach(() => {
  vi.resetModules();
  loadEngine.mockReset();
  runWithEngine.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("whenIdleAfterLoad", () => {
  function stubPage(readyState: string, idle: boolean) {
    const win = Object.assign(new EventTarget(), {
      requestIdleCallback: idle ? vi.fn((cb: () => void) => setTimeout(cb, 0) as unknown as number) : undefined,
      cancelIdleCallback: vi.fn((id: number) => clearTimeout(id)),
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", { readyState });
    return win;
  }

  it("waits for the load event, then for an idle period", async () => {
    vi.useFakeTimers();
    const win = stubPage("loading", true);
    const { whenIdleAfterLoad } = await import("@/lib/after-load");
    const task = vi.fn();
    whenIdleAfterLoad(task);
    await vi.runAllTimersAsync();
    expect(task).not.toHaveBeenCalled();

    win.dispatchEvent(new Event("load"));
    expect(win.requestIdleCallback).toHaveBeenCalledWith(task, { timeout: 2000 });
    await vi.runAllTimersAsync();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("starts at once when the page has loaded, with a timeout when there is no requestIdleCallback", async () => {
    vi.useFakeTimers();
    stubPage("complete", false);
    const { whenIdleAfterLoad } = await import("@/lib/after-load");
    const task = vi.fn();
    whenIdleAfterLoad(task);
    await vi.advanceTimersByTimeAsync(199);
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("does nothing after cancel", async () => {
    vi.useFakeTimers();
    const win = stubPage("loading", true);
    const { whenIdleAfterLoad } = await import("@/lib/after-load");
    const task = vi.fn();
    whenIdleAfterLoad(task)();
    win.dispatchEvent(new Event("load"));
    await vi.runAllTimersAsync();
    expect(task).not.toHaveBeenCalled();

    const later = vi.fn();
    const cancel = whenIdleAfterLoad(later);
    win.dispatchEvent(new Event("load"));
    cancel();
    await vi.runAllTimersAsync();
    expect(later).not.toHaveBeenCalled();
  });
});

describe("preloadPdfjs and loadPdfjs", () => {
  const BASE = "/pdfjs/6.3.289/";
  const ALL = [
    "legacy/pdf.min.mjs",
    "legacy/pdf.worker.min.mjs",
    "wasm/jbig2.wasm",
    "wasm/openjpeg.wasm",
    "wasm/qcms_bg.wasm",
    "iccs/CGATS001Compat-v2-micro.icc",
    "standard_fonts/FoxitSymbol.pfb",
    "standard_fonts/FoxitDingbats.pfb",
  ].map((file) => BASE + file);

  /** fetch() that answers `status` (or rejects for 0) for the URLs in `fail`, and 200 for the others. */
  function stubFetch(fail = new Map<string, number>()) {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
      const status = fail.get(url);
      if (status === 0) throw new TypeError("Failed to fetch");
      return status ? new Response("", { status }) : new Response(new Uint8Array(4));
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("uses the version of the installed pdfjs-dist, and each preloaded file is in it and named by the worker", async () => {
    const { PDFJS_VERSION, PAGE_FILES } = await import("@/lib/pdf/pdfjs");
    const pkg = new URL("../node_modules/pdfjs-dist/", import.meta.url);
    expect(PDFJS_VERSION).toBe(JSON.parse(readFileSync(new URL("package.json", pkg), "utf8")).version);
    const worker = readFileSync(new URL("legacy/build/pdf.worker.min.mjs", pkg), "utf8");
    const copy = readFileSync(new URL("../scripts/copy-pdf-assets.mjs", import.meta.url), "utf8");
    // The legacy build (src/lib/pdf/pdfjs.ts, CORE_FILES), under the paths that pdfjs.ts loads.
    for (const file of ["pdf.min.mjs", "pdf.worker.min.mjs"]) {
      expect(copy).toContain(`["legacy/build/${file}", "legacy/${file}"]`);
    }
    expect(copy).not.toMatch(/\["build\//);
    for (const file of PAGE_FILES) {
      const [folder, name] = file.split("/");
      expect(copy).toContain(`["${folder}", "${folder}"]`);
      expect(readFileSync(new URL(file, pkg)).length).toBeGreaterThan(0);
      expect(worker).toContain(name.replace(/\.icc$/, ""));
    }
  });

  it("puts every file in the cache one time", async () => {
    const fetch = stubFetch();
    const { preloadPdfjs } = await import("@/lib/pdf/pdfjs");
    await preloadPdfjs();
    await preloadPdfjs();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(ALL);
  });

  it("fetches a failed file again on the next call", async () => {
    const fail = new Map([[BASE + "legacy/pdf.worker.min.mjs", 0]]);
    const fetch = stubFetch(fail);
    const { preloadPdfjs } = await import("@/lib/pdf/pdfjs");

    await expect(preloadPdfjs()).rejects.toThrow("Failed to fetch");
    fail.clear();
    await preloadPdfjs();
    const workerCalls = fetch.mock.calls.filter(([url]) => url === BASE + "legacy/pdf.worker.min.mjs");
    expect(workerCalls).toHaveLength(2);
  });

  it("replaces a stored error response one time, then gives a network error", async () => {
    const fetch = stubFetch(new Map([[BASE + "legacy/pdf.min.mjs", 404]]));
    const { preloadPdfjs } = await import("@/lib/pdf/pdfjs");
    await expect(preloadPdfjs()).rejects.toMatchObject({ code: "network" });
    const calls = fetch.mock.calls.filter(([url]) => url === BASE + "legacy/pdf.min.mjs");
    expect(calls.map(([, init]) => init?.cache)).toEqual([undefined, "reload"]);
  });

  it("loadPdfjs does not import the module before the module and the worker are in the cache", async () => {
    vi.stubGlobal("window", { location: { href: "https://pdf-anvil.com/merge-pdf" } });
    const fail = new Map([[BASE + "legacy/pdf.worker.min.mjs", 0]]);
    const fetch = stubFetch(fail);
    const { loadPdfjs } = await import("@/lib/pdf/pdfjs");

    // Offline: the fetch fails, and no import() is tried (a failed import would stay in the module map).
    await expect(loadPdfjs()).rejects.toThrow("Failed to fetch");
    // The next call fetches again. (Node cannot import an https URL, so the import fails here,
    // with its own error: that shows that the import comes only after the fetch.)
    fail.clear();
    await expect(loadPdfjs()).rejects.not.toThrow("Failed to fetch");
    expect(fetch.mock.calls.filter(([url]) => url === BASE + "legacy/pdf.worker.min.mjs")).toHaveLength(2);
  });
});

describe("preloadQpdf", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { href: "https://pdf-anvil.com/unlock-pdf" } });
  });

  it("loads the engine on the main thread when there are no workers, and tries again after a failure", async () => {
    vi.stubGlobal("Worker", undefined);
    loadEngine.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({});
    const { preloadQpdf } = await import("@/lib/pdf/qpdf");

    await expect(preloadQpdf()).rejects.toThrow("Failed to fetch");
    await preloadQpdf();
    await preloadQpdf();
    expect(loadEngine).toHaveBeenCalledTimes(2);
    expect(loadEngine).toHaveBeenLastCalledWith(
      "https://pdf-anvil.com/qpdf/0.4.0/qpdf.js",
      "https://pdf-anvil.com/qpdf/0.4.0/qpdf.wasm",
    );
  });

  class FakeWorker extends EventTarget {
    static all: FakeWorker[] = [];
    posted: { data: Record<string, unknown>; transfer: unknown[] }[] = [];
    terminated = false;
    constructor() {
      super();
      FakeWorker.all.push(this);
    }
    postMessage(data: Record<string, unknown>, transfer: unknown[]) {
      this.posted.push({ data, transfer });
    }
    terminate() {
      this.terminated = true;
    }
    reply(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    fail(message = "") {
      this.dispatchEvent(Object.assign(new Event("error"), { message }));
    }
  }

  beforeEach(() => {
    FakeWorker.all = [];
  });

  it("sends a request without a job to the worker, and uses the same worker for the files", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { preloadQpdf, isEncryptedPdf } = await import("@/lib/pdf/qpdf");

    const loaded = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[0]?.posted).toHaveLength(1));
    const [worker] = FakeWorker.all;
    expect(worker.posted[0].data).toEqual({
      id: 1,
      glueUrl: "https://pdf-anvil.com/qpdf/0.4.0/qpdf.js",
      wasmUrl: "https://pdf-anvil.com/qpdf/0.4.0/qpdf.wasm",
      job: undefined,
    });
    worker.reply({ id: 1, ok: true, run: null });
    await loaded;

    const bytes = new TextEncoder().encode("%PDF-1.7\n");
    const encrypted = isEncryptedPdf(bytes);
    await vi.waitFor(() => expect(worker.posted).toHaveLength(2));
    const { job } = worker.posted[1].data as { job: { input: Uint8Array; args: string[] } };
    expect(job.input).toEqual(bytes);
    expect(job.input).not.toBe(bytes); // a copy is transferred, the caller keeps its bytes
    worker.reply({ id: 2, ok: true, run: { exitCode: 0, stdout: "", stderr: "", output: null } });
    expect(await encrypted).toBe(true);
    expect(FakeWorker.all).toHaveLength(1);
  });

  it("starts a new worker after a load failure inside the worker", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { preloadQpdf } = await import("@/lib/pdf/qpdf");

    const first = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[0]?.posted).toHaveLength(1));
    FakeWorker.all[0].reply({ id: 1, ok: false, message: "Failed to fetch" });
    await expect(first).rejects.toBeDefined();
    expect(FakeWorker.all[0].terminated).toBe(true);

    const second = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[1]?.posted).toHaveLength(1));
    FakeWorker.all[1].reply({ id: 1, ok: true, run: null });
    await second;
  });

  it("rejects at once a job for a worker that stopped (unlock sends a second job after the check)", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { preloadQpdf, unlockPdf } = await import("@/lib/pdf/qpdf");
    const loaded = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[0]?.posted).toHaveLength(1));
    const [worker] = FakeWorker.all;
    worker.reply({ id: 1, ok: true, run: null });
    await loaded;

    const unlocked = unlockPdf(new TextEncoder().encode("%PDF-1.7\n"), "pw");
    await vi.waitFor(() => expect(worker.posted).toHaveLength(2));
    // The check says "encrypted", and the worker stops before unlock sends its second job.
    worker.reply({ id: 2, ok: true, run: { exitCode: 0, stdout: "", stderr: "", output: null } });
    worker.fail();
    // The text, not the code: the mocked qpdf-core of this file has its own copy of PdfError.
    await expect(unlocked).rejects.toThrow("Part of the tool could not be loaded");
    expect(worker.posted).toHaveLength(2);
  });

  it("keeps the worker after a qpdf error that is not a load failure", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { preloadQpdf } = await import("@/lib/pdf/qpdf");
    const first = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[0]?.posted).toHaveLength(1));
    FakeWorker.all[0].reply({ id: 1, ok: false, message: "qpdf exit code 2" });
    await expect(first).rejects.toBeDefined();
    expect(FakeWorker.all[0].terminated).toBe(false);
  });

  it("gives a network error when the worker script does not load, and starts a new worker on the next call", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { preloadQpdf } = await import("@/lib/pdf/qpdf");

    const first = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[0]?.posted).toHaveLength(1));
    FakeWorker.all[0].fail();
    await expect(first).rejects.toMatchObject({ code: "network" });
    expect(FakeWorker.all[0].terminated).toBe(true);

    const second = preloadQpdf();
    await vi.waitFor(() => expect(FakeWorker.all[1]?.posted).toHaveLength(1));
    FakeWorker.all[1].reply({ id: 1, ok: true, run: null });
    await second;
  });
});

describe("qpdf worker", () => {
  it("only loads the engine for a request without a job", async () => {
    let listener: ((event: { data: unknown }) => Promise<void>) | undefined;
    const postMessage = vi.fn();
    vi.stubGlobal("self", {
      postMessage,
      addEventListener: (_type: string, fn: typeof listener) => (listener = fn),
    });
    loadEngine.mockResolvedValue({ engine: true });
    runWithEngine.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "", output: null });
    await import("@/lib/pdf/qpdf.worker");

    await listener!({ data: { id: 1, glueUrl: "g", wasmUrl: "w" } });
    expect(loadEngine).toHaveBeenCalledWith("g", "w");
    expect(runWithEngine).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenLastCalledWith({ id: 1, ok: true, run: null });

    const input = new Uint8Array([1]);
    await listener!({ data: { id: 2, glueUrl: "g", wasmUrl: "w", job: { input, args: ["--check"] } } });
    expect(loadEngine).toHaveBeenCalledTimes(1);
    expect(runWithEngine).toHaveBeenCalledWith({ engine: true }, input, ["--check"], undefined);
    expect(postMessage).toHaveBeenLastCalledWith(
      { id: 2, ok: true, run: { exitCode: 0, stdout: "", stderr: "", output: null } },
      [],
    );
  });
});
