"use client";

import { useEffect, useRef, useState } from "react";
import { RotateCw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PointerText } from "@/components/ui/pointer-text";
import { Segmented } from "@/components/ui/segmented";
import { useToolRunner } from "@/hooks/use-tool-runner";
import { bytesToBlob } from "@/lib/download";
import { type PdfErrorCode, toPdfError } from "@/lib/pdf/errors";
import { scanName } from "@/lib/scan/file-name";
import { layoutSheets, type SheetSize } from "@/lib/scan/page-layout";
import { scanToPdf } from "@/lib/scan/scan-pdf";
import { renderPage } from "@/lib/scan/scanner";
import { steadyTap } from "@/lib/steady-tap";
import { useMessages } from "@/locales/context";
import { format, plural } from "@/locales/format";
import type { ToolPage } from "@/locales/types";
import { ActionBar } from "../action-bar";
import { Dropzone } from "../dropzone";
import { UnsavedDialog } from "../editor/unsaved-dialog";
import { ErrorBanner } from "../error-banner";
import { ResultPanel } from "../result-panel";
import { BAR_BUTTON, CameraButton } from "../scan/camera-button";
import { LookChoice } from "../scan/look-choice";
import { PageEditor } from "../scan/page-editor";
import { PageList } from "../scan/page-list";
import { problemText } from "../scan/problem";
import {
  addPhotos,
  clearPages,
  currentVersion,
  isUnsaved,
  leavePages,
  lookOf,
  markSaved,
  markSeen,
  needsLook,
  openEditor,
  readyPages,
  setLook,
  setSize,
  shapeOf,
  tryAgain,
  undoRemove,
  useScan,
} from "../scan/session";
import { ShareButton } from "../scan/share-button";

/** Photos of papers become straight, clean pages in one PDF. */
export function ScanTool({ tool }: { tool: ToolPage }) {
  const [onClickCapture] = useState(steadyTap);
  return (
    <div onClickCapture={onClickCapture}>
      <Scan tool={tool} />
    </div>
  );
}

function Scan({ tool }: { tool: ToolPage }) {
  const messages = useMessages();
  const m = messages.imagesToPdf;
  const t = tool.scan!;
  const { pages, size, open, removed } = useScan();
  const runner = useToolRunner();
  const [asking, setAsking] = useState(false);
  /** Why the last PDF was not made. */
  const [problem, setProblem] = useState<PdfErrorCode>("unknown");
  /** The version of the pages in the PDF that is made now. */
  const made = useRef(0);
  const last = useRef<string | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const done = runner.status === "done";

  useEffect(() => leavePages, []);

  // The result panel is there, and its download started: only now the pages are saved.
  useEffect(() => {
    if (!done) return;
    markSaved(made.current);
    // The list was longer than the result, so the result can be above the screen.
    result.current?.focus({ preventScroll: true });
    result.current?.scrollIntoView({ block: "start" });
  }, [done]);

  // Back in the list, the keyboard goes on at the page that was open.
  useEffect(() => {
    if (open) last.current = open;
    else if (last.current) document.getElementById(`scan-${last.current}`)?.focus();
  }, [open]);

  const reset = () => {
    setAsking(false);
    runner.reset();
    last.current = null;
    clearPages();
  };
  const askReset = () => (isUnsaved() ? setAsking(true) : reset());

  const undo = removed && (
    <div role="status" className="flex items-center justify-between gap-3 rounded-lg border bg-card py-1 ps-3 pe-1 text-sm">
      {format(t.deleted, { page: removed.index + 1 })}
      <Button variant="ghost" onClick={undoRemove} disabled={runner.busy}>
        <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
        {messages.common.undo}
      </Button>
    </div>
  );

  if (pages.length === 0) {
    return (
      <div className="space-y-3">
        {undo}
        <Dropzone accept={tool.accept} multiple={tool.multiple} onFiles={addPhotos} capture={tool.capture} />
      </div>
    );
  }

  if (done) {
    return (
      <div className="space-y-3">
        <div ref={result} tabIndex={-1} role="group" aria-labelledby="result-heading" className="scroll-mt-20 rounded-2xl focus:outline-none">
          <ResultPanel results={runner.results} zipName="scan.zip" onStartOver={reset} actions={<ShareButton {...runner.results[0]} label={t.share} />} />
        </div>
        <Button variant="ghost" onClick={runner.reset}>
          <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
          {messages.edit.backToEdit}
        </Button>
      </div>
    );
  }

  const index = pages.findIndex((page) => page.id === open);
  if (index >= 0) {
    const close = () => {
      markSeen(pages[index].id);
      // After "Check 3 pages", the next one opens at once.
      const next = needsLook(pages[index]) ? pages.find((page, i) => i !== index && needsLook(page)) : undefined;
      openEditor(next?.id ?? null);
    };
    return <PageEditor key={open} page={pages[index]} number={index + 1} total={pages.length} t={t} onDone={close} />;
  }

  const ready = pages.filter((page) => page.photo);
  const failed = pages.filter((page) => page.error && !page.photo);
  const waiting = pages.some((page) => !page.error && !page.preview);
  const unsure = pages.filter(needsLook);
  const sheets = layoutSheets(ready.map(shapeOf), size);
  const sheetOf = new Map(sheets.flatMap((sheet, i) => sheet.pages.map((placed) => [ready[placed.page].id, i + 1] as const)));
  const formats = new Set(sheets.map((sheet) => sheet.format));
  const [sheetFormat] = formats;
  const formatName = formats.size !== 1 ? null : sheetFormat ? { a4: m.a4, letter: m.letter, legal: t.legal }[sheetFormat] : m.fit;
  const looks = new Set(ready.map(lookOf));

  const run = async () => {
    made.current = currentVersion();
    await runner.run(
      async (onProgress) => {
        const bytes = await scanToPdf(readyPages(pages), size, renderPage, onProgress).catch((err) => {
          setProblem(toPdfError(err).code);
          throw err;
        });
        return [{ name: scanName(ready.map((page) => page.name)), blob: bytesToBlob(bytes, "application/pdf") }];
      },
      { tool: tool.id, files: ready.length, pages: ready.length, output: "pdf" },
    );
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        <PointerText mouse={t.hint} touch={t.hintTouch} />
      </p>
      {undo}
      <PageList pages={pages} numbers={pages.map((page) => sheetOf.get(page.id))} disabled={runner.busy} t={t} />
      <Dropzone accept={tool.accept} multiple onFiles={addPhotos} compact label={m.addMore} disabled={runner.busy} />
      <div className="flex flex-wrap gap-4 rounded-xl border bg-card p-4">
        <LookChoice t={t} value={looks.size === 1 ? lookOf(ready[0]) : null} onChange={(look) => setLook(look)} disabled={runner.busy || ready.length === 0} />
        <Segmented<SheetSize>
          label={m.pageSize}
          wrap
          value={size}
          onChange={setSize}
          disabled={runner.busy}
          options={[
            { value: "auto", label: m.auto },
            { value: "a4", label: m.a4 },
            { value: "letter", label: m.letter },
            { value: "photo", label: m.fit, hint: m.fitHint },
            { value: "cards", label: t.idCard, hint: t.idCardHint },
          ]}
        />
        {size === "cards" && <p className="w-full text-sm text-muted-foreground">{t.idCardHint}</p>}
      </div>
      {failed.length > 0 && (
        // Beside the button, because the tile can be far away: the PDF will not have these photos.
        <ErrorBanner
          message={`${failed.map((page) => `\u2068${page.name}\u2069`).join(", ")}: ${problemText(failed[0].error!, t, messages)}`}
        >
          <Button variant="outline" className="mt-2" disabled={runner.busy} onClick={() => failed.forEach((page) => tryAgain(page.id))}>
            <RotateCw className="size-4" aria-hidden="true" />
            {messages.errorPage.retry}
          </Button>
        </ErrorBanner>
      )}
      {runner.error && <ErrorBanner message={problemText(problem, t, messages)} onDismiss={runner.reset} />}
      <ActionBar
        label={unsure.length > 0 ? plural(t.checkPages, unsure.length) : tool.actionLabel}
        onRun={unsure.length > 0 ? () => openEditor(unsure[0].id) : run}
        onReset={askReset}
        disabled={ready.length === 0 || waiting}
        busy={runner.busy}
        // One photo can need some seconds: "0%" would look as if nothing happens.
        progress={runner.progress.done > 0 ? runner.progress : { ...runner.progress, total: 0 }}
        before={<CameraButton label={messages.toolShell.dropzone.takePhoto} disabled={runner.busy} />}
        buttonClass={BAR_BUTTON}
        hint={[plural(t.pageCount ?? messages.common.pageCount, sheets.length), formatName].filter(Boolean).join(" · ")}
      />
      {asking && <UnsavedDialog title={t.discard.title} text={t.discard.text} discard={t.discard.confirm} onKeep={() => setAsking(false)} onDiscard={reset} />}
    </div>
  );
}
