export type PdfErrorCode =
  | "encrypted"
  | "wrong-password"
  | "not-encrypted"
  | "not-pdf"
  | "corrupt"
  | "too-large"
  | "no-pages"
  | "bad-range"
  | "unsupported-image"
  | "unsupported-characters"
  | "not-permitted"
  | "field-too-long"
  | "field-covered"
  | "field-lost"
  | "network"
  | "unknown";

/**
 * Structured detail of an error. The UI turns a detail into text in the
 * current language; `PdfError.message` holds the English text as a fallback
 * for logs and tests.
 */
export type PdfErrorDetail =
  | { key: "range-empty" }
  | { key: "range-bad-part"; part: string }
  | { key: "range-start" }
  | { key: "range-too-high"; pages: number }
  | { key: "range-reversed"; part: string }
  /** Free text from a library, already in no particular language. */
  | { key: "text"; text: string };

/** English reference messages. The locale bundles hold the translations (`messages.errors`). */
export const MESSAGES: Record<PdfErrorCode, string> = {
  encrypted: "This PDF is password-protected. Remove the password with the Unlock PDF tool first, then try again.",
  "wrong-password": "The password is not correct. Check it and try again.",
  "not-encrypted": "This PDF has no password. There is nothing to remove.",
  "not-pdf": "This file is not a valid PDF.",
  corrupt: "This PDF is damaged and cannot be read.",
  "too-large": "This page is too large to render at the selected quality. Try a lower DPI.",
  "no-pages": "This PDF has no pages.",
  "bad-range": "The page range is not valid.",
  "unsupported-image": "This image format is not supported. Use JPG, PNG, or WebP.",
  "unsupported-characters": "The fonts of this tool do not have these characters. Remove them and save again.",
  "not-permitted": "This PDF is protected, and its permissions do not allow this change.",
  "field-too-long": "This value does not fit in its field, so a part of it would be lost in a locked form. Make it shorter, or do not lock the fields.",
  "field-covered": "There is an item on this field, so the field becomes a part of the page. Its value does not fit, and a part of it would be lost. Make the value shorter, or move the item.",
  "field-lost": "The tool could not write a value correctly, so it is missing or wrong in the new file. Go to the field and change the value, or save the file and check this field before you send it.",
  network:
    "Part of the tool could not be loaded. Reload the page when you are online. If the problem stays, update your browser to the latest version.",
  unknown: "Something went wrong while processing the file.",
};

/** English reference text of the structured details (`messages.errorDetails` in the locales). */
export const DETAIL_MESSAGES: Record<Exclude<PdfErrorDetail["key"], "text">, string> = {
  "range-empty": "enter at least one page or range",
  "range-bad-part": '"{part}" is not a page or range',
  "range-start": "pages start at 1",
  "range-too-high": "this PDF has {pages} pages",
  "range-reversed": '"{part}" ends before it starts',
};

/** Fill `{name}` placeholders of a detail template. */
export function detailText(templates: Record<Exclude<PdfErrorDetail["key"], "text">, string>, detail: PdfErrorDetail): string {
  if (detail.key === "text") return detail.text;
  const template = templates[detail.key];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = (detail as unknown as Record<string, unknown>)[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

export class PdfError extends Error {
  readonly code: PdfErrorCode;
  readonly detail?: PdfErrorDetail;
  constructor(code: PdfErrorCode, detail?: string | PdfErrorDetail) {
    const structured = typeof detail === "string" ? { key: "text" as const, text: detail } : detail;
    super(structured ? `${MESSAGES[code]} (${detailText(DETAIL_MESSAGES, structured)})` : MESSAGES[code]);
    this.name = "PdfError";
    this.code = code;
    this.detail = structured;
  }
}

/**
 * Messages of a code chunk, module, worker, or asset that did not load: no connection, or a
 * deploy removed the chunk files of the open page. Turbopack, webpack, Chrome, Firefox, Safari,
 * the pdf.js worker setup, a worker script (Turbopack workers load their chunks with
 * importScripts), and the qpdf.js and qpdf.wasm requests. Firefox, Safari, and pdf.js give the same text when
 * the file loaded but an old browser cannot run it, so the user message also names a browser update.
 */
const LOAD_FAILURE =
  /Failed to load chunk|Loading chunk \S+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Setting up fake worker failed|importScripts'.*failed to load|^NetworkError\b|^qpdf\.(wasm|js): HTTP \d+$/i;
/** fetch() rejects with a TypeError when the request does not reach the server. */
const FETCH_FAILURE = /^(Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed)$/i;

function isLoadFailure(name: string, message: string): boolean {
  if (name === "ChunkLoadError" || name === "NetworkError") return true;
  // An uncaught error in a worker arrives as "Uncaught TypeError: <message>" (Chrome) or
  // "TypeError: <message>" (Firefox, Safari).
  const text = message.replace(/^Uncaught /, "");
  return LOAD_FAILURE.test(text) || FETCH_FAILURE.test(text.replace(/^TypeError: /, ""));
}

/**
 * True when a code chunk, module, worker, or asset did not load (the "network" code of
 * toPdfError). The route error boundary uses it: a tool chunk (next/dynamic) that did not load
 * fails again on reset(), because the failed import stays cached, so only a page reload helps.
 */
export function isCodeLoadError(err: unknown): boolean {
  return toPdfError(err).code === "network";
}

/** Map any thrown value from pdf-lib, pdf.js, or a failed code load to a PdfError with a user message. */
export function toPdfError(err: unknown): PdfError {
  if (err instanceof PdfError) {
    // The qpdf worker sends its errors as text, so a load failure there arrives as "unknown".
    if (err.code === "unknown" && err.detail?.key === "text" && isLoadFailure("", err.detail.text)) {
      return new PdfError("network");
    }
    return err;
  }
  const name = (err as { name?: string })?.name ?? "";
  const message = (err as { message?: string })?.message ?? "";

  if (isLoadFailure(name, message)) return new PdfError("network");

  // pdf-lib
  if (name === "EncryptedPDFError" || /encrypted/i.test(message)) return new PdfError("encrypted");
  if (name === "NoSuchPDFError" || /No PDF header/i.test(message)) return new PdfError("not-pdf");
  // pdf.js
  if (name === "PasswordException") return new PdfError("encrypted");
  if (name === "InvalidPDFException") return new PdfError("not-pdf");
  if (name === "MissingPDFException") return new PdfError("not-pdf");
  if (name === "UnexpectedResponseException") return new PdfError("corrupt");
  if (/Failed to parse PDF document/i.test(message)) return new PdfError("corrupt");

  return new PdfError("unknown", message ? message.slice(0, 120) : undefined);
}
