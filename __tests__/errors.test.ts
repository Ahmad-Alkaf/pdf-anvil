import { describe, expect, it } from "vitest";
import { MESSAGES, PdfError, isCodeLoadError, toPdfError } from "@/lib/pdf/errors";

describe("PdfError", () => {
  it("carries a code and a user message", () => {
    const err = new PdfError("encrypted");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("PdfError");
    expect(err.code).toBe("encrypted");
    expect(err.message).toMatch(/password-protected/);
  });

  it("has a clear message for password problems", () => {
    expect(new PdfError("wrong-password").message).toMatch(/password is not correct/i);
    expect(new PdfError("not-encrypted").message).toMatch(/no password/i);
    expect(new PdfError("encrypted").message).toMatch(/Unlock PDF/);
  });

  it("appends the detail in parentheses", () => {
    expect(new PdfError("bad-range", "pages start at 1").message).toBe(
      "The page range is not valid. (pages start at 1)",
    );
  });
});

describe("toPdfError", () => {
  it("returns a PdfError unchanged", () => {
    const err = new PdfError("no-pages");
    expect(toPdfError(err)).toBe(err);
  });

  it("maps pdf-lib errors", () => {
    expect(toPdfError(named("EncryptedPDFError")).code).toBe("encrypted");
    expect(toPdfError(new Error("Input document to PDFDocument.load is encrypted")).code).toBe("encrypted");
    expect(toPdfError(named("NoSuchPDFError")).code).toBe("not-pdf");
    expect(toPdfError(new Error("Failed to parse PDF document (No PDF header found)")).code).toBe("not-pdf");
  });

  it("maps pdf.js errors", () => {
    expect(toPdfError(named("PasswordException")).code).toBe("encrypted");
    expect(toPdfError(named("InvalidPDFException")).code).toBe("not-pdf");
    expect(toPdfError(named("MissingPDFException")).code).toBe("not-pdf");
    expect(toPdfError(named("UnexpectedResponseException")).code).toBe("corrupt");
    expect(toPdfError(new Error("Failed to parse PDF document (line:0 col:0 offset=0)")).code).toBe("corrupt");
  });

  it("maps a chunk, module, worker, or fetch that did not load to network", () => {
    const loadFailures = [
      named("ChunkLoadError", "Loading chunk 412 failed."),
      new Error("Failed to load chunk /_next/static/chunks/2t0xn_e3u-nub.js from module 25834"),
      new Error("Loading chunk app_page failed. (error: https://pdf-anvil.com/_next/static/chunks/1.js)"),
      new TypeError("Failed to fetch dynamically imported module: https://pdf-anvil.com/qpdf/0.4.0/qpdf.js"),
      new TypeError("error loading dynamically imported module: https://pdf-anvil.com/qpdf/0.4.0/qpdf.js"),
      new TypeError("Importing a module script failed."),
      new Error('Setting up fake worker failed: "Failed to fetch dynamically imported module".'),
      new TypeError("Failed to fetch"),
      new TypeError("NetworkError when attempting to fetch resource."),
      new TypeError("Load failed"),
      new Error("Uncaught NetworkError: Failed to execute 'importScripts' on 'WorkerGlobalScope': The script at 'https://pdf-anvil.com/_next/static/chunks/0z3houspwzlyg.js' failed to load."),
      new Error("NetworkError: A network error occurred."),
      new DOMException("A network error occurred.", "NetworkError"),
      new Error("Uncaught TypeError: Failed to fetch"),
      new Error("TypeError: Load failed"),
      new Error("qpdf.wasm: HTTP 404"),
      new Error("qpdf.js: HTTP 503"),
    ];
    for (const err of loadFailures) {
      const mapped = toPdfError(err);
      expect(mapped.code, err.message).toBe("network");
      expect(mapped.message).toBe(MESSAGES.network);
    }
  });

  it("maps a load failure that the qpdf worker sent as text to network", () => {
    const fromWorker = new PdfError("unknown", "Failed to fetch dynamically imported module: https://pdf-anvil.com/qpdf/0.4.0/qpdf.js");
    expect(toPdfError(fromWorker).code).toBe("network");
    expect(toPdfError(new PdfError("unknown", "Failed to fetch")).code).toBe("network");
    expect(toPdfError(new PdfError("unknown", "qpdf.wasm: HTTP 502")).code).toBe("network");
  });

  it("keeps other errors that only mention a failed load", () => {
    const qpdf = new PdfError("unknown", "qpdf exit code 2");
    expect(toPdfError(qpdf)).toBe(qpdf);
    expect(toPdfError(new Error("Image load failed for page 2")).code).toBe("unknown");
    expect(toPdfError(new Error("Failed to fetch the font data")).code).toBe("unknown");
    expect(
      toPdfError(new TypeError("Failed to execute 'importScripts' on 'WorkerGlobalScope': Module scripts don't support importScripts().")).code,
    ).toBe("unknown");
    expect(toPdfError(new PdfError("corrupt", "Failed to fetch")).code).toBe("corrupt");
  });

  it("wraps anything else as unknown with a truncated detail", () => {
    const long = "x".repeat(300);
    const err = toPdfError(new Error(long));
    expect(err.code).toBe("unknown");
    expect(err.message).toBe(`Something went wrong while processing the file. (${"x".repeat(120)})`);
  });

  it("handles values that are not errors", () => {
    expect(toPdfError("boom").code).toBe("unknown");
    expect(toPdfError(undefined).code).toBe("unknown");
    expect(toPdfError(null).code).toBe("unknown");
    expect(toPdfError(null).message).toBe("Something went wrong while processing the file.");
  });
});

describe("isCodeLoadError", () => {
  it("is true for a tool chunk that did not load (the route error page reloads the page)", () => {
    expect(isCodeLoadError(new Error("Failed to load chunk /_next/static/chunks/3pe40454jzo71.js from module 25834"))).toBe(true);
    expect(isCodeLoadError(named("ChunkLoadError", "Loading chunk 412 failed."))).toBe(true);
    expect(isCodeLoadError(new TypeError("Failed to fetch dynamically imported module: https://pdf-anvil.com/_next/static/chunks/1.js"))).toBe(true);
    expect(isCodeLoadError(new PdfError("network"))).toBe(true);
  });

  it("is false for other errors (the route error page keeps reset)", () => {
    expect(isCodeLoadError(new Error("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isCodeLoadError(new PdfError("corrupt", "Failed to fetch"))).toBe(false);
    expect(isCodeLoadError(new Error("Image load failed for page 2"))).toBe(false);
    expect(isCodeLoadError("boom")).toBe(false);
    expect(isCodeLoadError(undefined)).toBe(false);
  });
});

function named(name: string, message = ""): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}
