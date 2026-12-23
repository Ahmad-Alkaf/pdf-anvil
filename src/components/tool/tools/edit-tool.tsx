"use client";

import { useEffect, useRef, useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePdfDocument } from "@/hooks/use-pdf-document";
import { usePdfForm } from "@/hooks/use-pdf-form";
import { useToolRunner } from "@/hooks/use-tool-runner";
import { bytesToBlob } from "@/lib/download";
import { outputName } from "@/lib/names";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { restoreEncryption, unlockPdf } from "@/lib/pdf/qpdf";
import { textEngine } from "@/lib/text/browser-engine";
import { useMessages } from "@/locales/context";
import type { ToolPage } from "@/locales/types";
import { Dropzone } from "../dropzone";
import { Editor } from "../editor/editor";
import { blockedReason, Notice } from "../editor/notices";
import { ErrorBanner } from "../error-banner";
import { FileHeader } from "../file-header";
import { ResultPanel } from "../result-panel";
import { SizeWarning } from "../size-warning";

/** The editor of /edit-pdf, /sign-pdf, and /fill-pdf-form. The page of the tool only selects how it starts. */
export function EditTool({ tool }: { tool: ToolPage }) {
  const messages = useMessages();
  const m = messages.edit;
  const [file, setFile] = useState<File | null>(null);
  const pdf = usePdfDocument(file);
  const { opened, error: formError } = usePdfForm(file, pdf.doc);
  const openError = pdf.error ?? formError;
  const runner = useToolRunner();
  const [note, setNote] = useState("");
  const result = useRef<HTMLDivElement>(null);
  const done = runner.status === "done";

  // The result is above the page that the user worked on.
  useEffect(() => {
    if (done) result.current?.scrollIntoView({ block: "center" });
  }, [done]);

  if (!file) return <Dropzone accept={tool.accept} multiple={false} onFiles={(f) => setFile(f[0])} />;

  const reset = () => {
    setFile(null);
    runner.reset();
  };

  const save = async (work: Omit<SaveJob, "bytes">) => {
    setNote(work.edits.length > 0 ? m.note : work.lock ? m.noteLocked : m.noteFields);
    await runner.run(
      async (onProgress) => {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const out = await saveEditor({ ...work, bytes }, textEngine, { decrypt: (data) => unlockPdf(data, ""), restore: restoreEncryption }, onProgress);
        return [{ name: outputName(file.name), blob: bytesToBlob(out, "application/pdf") }];
      },
      { tool: tool.id, files: 1, pages: pdf.pageCount, output: "pdf" },
    );
  };

  const blocked = opened && blockedReason(m, opened.form);

  return (
    <>
      {done && (
        <div ref={result} className="space-y-3">
          <ResultPanel results={runner.results} zipName="edited.zip" onStartOver={reset} note={note} />
          <Button variant="ghost" onClick={runner.reset}>
            <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
            {m.backToEdit}
          </Button>
        </div>
      )}
      {/* The work stays here after the save: the user can go back, correct a value, and save again. */}
      <div className="space-y-4" hidden={done}>
        <FileHeader file={file} pageCount={pdf.pageCount} loading={pdf.loading} onRemove={reset} />
        <SizeWarning bytes={file.size} />
        {openError && <ErrorBanner message={openError} />}
        {!openError && !opened && <p className="rounded-xl border bg-muted/60 p-6 text-center text-sm text-muted-foreground">{messages.common.opening}</p>}
        {opened &&
          (blocked ? (
            <Notice tone="warning">{blocked}</Notice>
          ) : (
            <>
              <Editor tool={tool} opened={opened} busy={runner.busy} progress={runner.progress} onSave={save} onReset={reset} />
              {runner.error && <ErrorBanner message={runner.error} onDismiss={runner.reset} />}
            </>
          ))}
      </div>
    </>
  );
}
