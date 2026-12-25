// The only file that knows where the qpdf runtime assets live.
// scripts/copy-pdf-assets.mjs writes the glue and the wasm of the pdfstudio
// package to public/qpdf/<version>/. Nothing is loaded until the first call
// (a file, or preloadQpdf() after the page load on the qpdf tool pages), so
// other pages never download the 2.2 MB wasm.
//
// Runs qpdf in a Web Worker so the page stays responsive. Falls back to the
// main thread when workers are not available.
import { PdfError, toPdfError } from "./errors";
import {
  isEncryptedWith,
  loadEngine,
  protectWith,
  restoreEncryptionWith,
  runWithEngine,
  unlockWith,
  type QpdfRun,
  type RunQpdf,
} from "./qpdf-core";
import type { ProtectOptions } from "./qpdf-args";
import type { QpdfRequest, QpdfResponse } from "./qpdf.worker";

export type { ProtectOptions } from "./qpdf-args";

/** Version of the `pdfstudio` package in package.json. __tests__/qpdf.test.ts checks that they match. */
export const QPDF_VERSION = "0.4.0";

function assetUrls() {
  const base = `/qpdf/${QPDF_VERSION}/`;
  return {
    glueUrl: new URL(`${base}qpdf.js`, window.location.href).href,
    wasmUrl: new URL(`${base}qpdf.wasm`, window.location.href).href,
  };
}

/** A ready qpdf: `run` does one job; `load` only loads the engine (glue and compiled wasm). */
interface Qpdf {
  run: RunQpdf;
  load: () => Promise<void>;
}

let qpdfPromise: Promise<Qpdf> | null = null;

function getQpdf(): Promise<Qpdf> {
  qpdfPromise ??= Promise.resolve()
    .then(() => (typeof Worker === "undefined" ? mainThreadQpdf() : workerQpdf()))
    .catch((err: unknown) => {
      qpdfPromise = null; // the next call tries again (loadEngine fetches the glue before the import)
      throw err;
    });
  return qpdfPromise;
}

async function getRun(): Promise<RunQpdf> {
  return (await getQpdf()).run;
}

async function mainThreadQpdf(): Promise<Qpdf> {
  const { glueUrl, wasmUrl } = assetUrls();
  const engine = await loadEngine(glueUrl, wasmUrl);
  return { run: (input, args, original) => runWithEngine(engine, input, args, original), load: async () => {} };
}

function workerQpdf(): Qpdf {
  const { glueUrl, wasmUrl } = assetUrls();
  const worker = new Worker(new URL("./qpdf.worker.ts", import.meta.url), { type: "module" });
  const pending = new Map<number, { resolve: (run: QpdfRun | null) => void; reject: (err: Error) => void }>();
  let nextId = 1;
  let failure: PdfError | null = null;

  const failAll = (error: PdfError) => {
    failure = error; // a caller that still holds this worker gets the error at once
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    qpdfPromise = null; // the next call starts a new worker
    worker.terminate();
  };

  worker.addEventListener("message", (event: MessageEvent<QpdfResponse>) => {
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if (event.data.ok) {
      entry.resolve(event.data.run);
      return;
    }
    const error = new PdfError("unknown", String(event.data.message).slice(0, 120));
    entry.reject(error);
    // A failed load can stay in the module map of this worker: the next call starts a new worker.
    if (toPdfError(error).code === "network") failAll(error);
  });
  // An error event without a message means that the worker script did not load (no connection,
  // or a deploy removed the chunk). An exception inside the worker has a message.
  worker.addEventListener("error", (event) =>
    failAll(event.message ? new PdfError("unknown", String(event.message).slice(0, 120)) : new PdfError("network")),
  );

  const send = (job?: QpdfRequest["job"]) =>
    new Promise<QpdfRun | null>((resolve, reject) => {
      if (failure) {
        reject(failure);
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const request: QpdfRequest = { id, glueUrl, wasmUrl, job };
      worker.postMessage(request, job ? [job.input.buffer] : []);
    });

  return {
    run: async (input, args, original) => {
      // Transfer a copy so the caller keeps its bytes.
      const run = await send({ input: input.slice(), args, original });
      if (!run) throw new PdfError("unknown", "qpdf sent no result");
      return run;
    },
    load: async () => {
      await send();
    },
  };
}

/**
 * Start qpdf before the first file, so that the tool works without a
 * connection later: the worker starts and keeps the glue and the compiled
 * wasm in memory.
 */
export async function preloadQpdf(): Promise<void> {
  await (await getQpdf()).load();
}

/** True when the PDF has a password. Throws a PdfError for a file that is not a PDF or is damaged. */
export async function isEncryptedPdf(bytes: Uint8Array): Promise<boolean> {
  return isEncryptedWith(await getRun(), bytes);
}

/** Remove the password from a PDF. `password` is the user or the owner password. */
export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  return unlockWith(await getRun(), bytes, password);
}

/** Add an AES-256 password to a PDF, with permissions for the user-password reader. */
export async function protectPdf(bytes: Uint8Array, options: ProtectOptions): Promise<Uint8Array> {
  return protectWith(await getRun(), bytes, options);
}

/** Encrypt a changed copy in the same way as its original, which opens with no password. */
export async function restoreEncryption(bytes: Uint8Array, original: Uint8Array): Promise<Uint8Array> {
  return restoreEncryptionWith(await getRun(), bytes, original);
}
