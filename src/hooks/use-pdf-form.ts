"use client";

import { useEffect, useState } from "react";
import { toPdfError, type PdfError } from "@/lib/pdf/errors";
import type { PdfForm } from "@/lib/pdf/form/model";
import { openForm } from "@/lib/pdf/form/open";
import type { PDFDocumentProxy } from "@/lib/pdf/pdfjs";
import { unlockPdf } from "@/lib/pdf/qpdf";
import { readPageSizes, type PageSize } from "@/lib/pdf/render-page";
import { useMessages } from "@/locales/context";
import { errorMessage } from "@/locales/format";

export interface OpenedPdf {
  doc: PDFDocumentProxy;
  sizes: PageSize[];
  form: PdfForm;
}

type State = { opened: OpenedPdf | null; failure: PdfError | null };

const EMPTY: State = { opened: null, failure: null };

/** The page sizes and the form of an open document. `opened` is null until both are read. */
export function usePdfForm(file: { bytes(): Promise<Uint8Array> } | null, doc: PDFDocumentProxy | null): { opened: OpenedPdf | null; error: string | null } {
  const messages = useMessages();
  const [state, setState] = useState<State & { of: PDFDocumentProxy | null }>({ ...EMPTY, of: null });

  useEffect(() => {
    if (!doc || !file) return;
    const ac = new AbortController();
    (async () => {
      const [sizes, bytes] = await Promise.all([readPageSizes(doc, ac.signal), file.bytes()]);
      const form = await openForm(doc, bytes, { decrypt: (data) => unlockPdf(data, "") }, ac.signal);
      if (!ac.signal.aborted) setState({ of: doc, opened: { doc, sizes, form }, failure: null });
    })().catch((err: unknown) => {
      if (!ac.signal.aborted) setState({ of: doc, opened: null, failure: toPdfError(err) });
    });
    return () => ac.abort();
  }, [file, doc]);

  const { opened, failure } = doc && state.of === doc ? state : EMPTY;
  return { opened, error: failure && errorMessage(messages, failure) };
}
