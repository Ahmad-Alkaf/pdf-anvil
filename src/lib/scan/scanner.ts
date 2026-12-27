// The page side of the scan worker. preloadScanner() starts it after the page load, so that the
// tool works without a connection later.
import { PdfError } from "@/lib/pdf/errors";
import type { OpenedPhoto, PagePreview, RenderedPage, ScanJob, ScanRequest, ScanResponse } from "./scan.worker";

export type { OpenedPhoto, PagePreview, RenderedPage, ScanJob } from "./scan.worker";

const CODES = { image: "unsupported-image", damaged: "corrupt", memory: "too-large" } as const;

type Send = (job?: ScanJob) => Promise<OpenedPhoto | PagePreview | RenderedPage | null>;

let started: Send | null = null;

function start(): Send {
  const worker = new Worker(new URL("./scan.worker.ts", import.meta.url), { type: "module" });
  const pending = new Map<number, { resolve: (result: Awaited<ReturnType<Send>>) => void; reject: (err: Error) => void }>();
  let nextId = 1;

  worker.addEventListener("message", ({ data }: MessageEvent<ScanResponse>) => {
    const entry = pending.get(data.id);
    pending.delete(data.id);
    if (data.ok) entry?.resolve(data.result);
    else entry?.reject(new PdfError(CODES[data.reason]));
  });
  worker.addEventListener("error", (event) => {
    // Without a message, the worker script did not load. With one, the worker stopped, usually because of memory.
    const error = new PdfError(event.message ? "unknown" : "network");
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
    worker.terminate();
    started = null; // the next job starts a new worker
  });

  return (job) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, job } satisfies ScanRequest);
    });
}

async function send(job?: ScanJob) {
  // Older browsers cannot draw in a worker. The message of this error also names a browser update.
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") throw new PdfError("network");
  started ??= start();
  return started(job);
}

export const openPhoto = (id: string, file: Blob) => send({ kind: "open", id, file }) as Promise<OpenedPhoto>;

export const previewPage = (job: Omit<Extract<ScanJob, { kind: "preview" }>, "kind">) => send({ kind: "preview", ...job }) as Promise<PagePreview>;

export const renderPage = (job: Omit<Extract<ScanJob, { kind: "page" }>, "kind">) => send({ kind: "page", ...job }) as Promise<RenderedPage>;

export async function preloadScanner(): Promise<void> {
  await send();
}
