"use client";

import { useEffect, useRef, useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePdfDocument } from "@/hooks/use-pdf-document";
import { usePdfForm } from "@/hooks/use-pdf-form";
import { useToolRunner } from "@/hooks/use-tool-runner";
import { bytesToBlob } from "@/lib/download";
import { outputName } from "@/lib/names";
import type { Progress } from "@/lib/pdf/progress";
import { FieldError } from "@/lib/pdf/form/field-error";
import { fieldTitle } from "@/lib/pdf/form/model";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { restoreEncryption, unlockPdf } from "@/lib/pdf/qpdf";
import { textEngine } from "@/lib/text/browser-engine";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import type { ToolPage } from "@/locales/types";
import { Dropzone } from "../dropzone";
import { Editor } from "../editor/editor";
import type { Work } from "../editor/model";
import { blockedReason, Notice } from "../editor/notices";
import { closeSession, isUnsaved, keptSession, leaveSession, openSession, remember } from "../editor/session";
import { UnsavedDialog } from "../editor/unsaved-dialog";
import { ErrorBanner } from "../error-banner";
import { FileHeader } from "../file-header";
import { ResultPanel } from "../result-panel";
import { SizeWarning } from "../size-warning";

/** What a save started with. */
interface Attempt {
  of: Work;
  lock: boolean;
}

/** The editor of /edit-pdf, /sign-pdf, and /fill-pdf-form. The page of the tool only selects how it starts. */
export function EditTool({ tool }: { tool: ToolPage }) {
  const messages = useMessages();
  const m = messages.edit;
  // A link inside the site or another language brings the user here with their work.
  const [session, setSession] = useState(keptSession);
  const file = session?.file ?? null;
  const pdf = usePdfDocument(file);
  const { opened, error: formError } = usePdfForm(file, pdf.doc);
  const openError = pdf.error ?? formError;
  const runner = useToolRunner();
  const [note, setNote] = useState("");
  const [attempt, setAttempt] = useState<(Attempt & { error: FieldError | null }) | null>(null);
  const [asking, setAsking] = useState(false);
  const result = useRef<HTMLDivElement>(null);
  const done = runner.status === "done";

  // The result is above the page that the user worked on.
  useEffect(() => {
    if (done) result.current?.scrollIntoView({ block: "center" });
  }, [done]);

  useEffect(() => leaveSession, []);

  if (!session || !file) return <Dropzone accept={tool.accept} multiple={false} onFiles={(f) => setSession(openSession(f[0]))} />;

  const reset = () => {
    closeSession();
    setSession(null);
    setAsking(false);
    runner.reset();
  };
  const askReset = () => (isUnsaved(session) ? setAsking(true) : reset());

  /** Make the file, and give it to the user. */
  const finish = (of: Work, make: (onProgress: Progress) => Promise<Uint8Array>) =>
    runner.run(
      async (onProgress) => {
        const bytes = await make(onProgress);
        remember(session, { saved: of });
        return [{ name: outputName(file.name), blob: bytesToBlob(bytes, "application/pdf") }];
      },
      { tool: tool.id, files: 1, pages: pdf.pageCount, output: "pdf" },
    );

  const save = async (job: Omit<SaveJob, "bytes">) => {
    const now = { of: session.history.current(), lock: job.lock };
    setAttempt({ ...now, error: null });
    setNote(job.edits.length > 0 ? m.note : job.lock ? m.noteLocked : m.noteFields);
    await finish(now.of, async (onProgress) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        return await saveEditor({ ...job, bytes }, textEngine, { decrypt: (data) => unlockPdf(data, ""), restore: restoreEncryption }, onProgress);
      } catch (error) {
        if (error instanceof FieldError) setAttempt({ ...now, error });
        throw error;
      }
    });
  };

  /** The file of a save that lost a value. The user knows the field. */
  const saveAnyway = (of: Work, { file: made, widgets }: FieldError) => {
    setNote(format(m.noteLost, { name: [...new Set(widgets.map(fieldTitle))].join(", ") }));
    void finish(of, async () => made!);
  };

  const failure = (message: string) => {
    if (!attempt) return null;
    const { error, ...now } = attempt;
    if (!error) return { ...now, message, widgets: [] };
    // The buttons to the fields have the names already.
    const text = error.code === "unsupported-characters" ? message : messages.errors[error.code];
    return { ...now, message: text, widgets: error.widgets, onSaveAnyway: error.file && (() => saveAnyway(now.of, error)) };
  };

  const blocked = opened && blockedReason(m, opened.form);

  return (
    <>
      {done && (
        <div ref={result} className="space-y-3">
          <ResultPanel results={runner.results} zipName="edited.zip" onStartOver={askReset} note={note} />
          <Button variant="ghost" onClick={runner.reset}>
            <Undo2 className="size-4 rtl:-scale-x-100" aria-hidden="true" />
            {m.backToEdit}
          </Button>
        </div>
      )}
      {/* The work stays here after the save: the user can go back, correct a value, and save again. */}
      <div className="space-y-4" hidden={done}>
        <div inert={runner.busy}>
          <FileHeader file={file} pageCount={pdf.pageCount} loading={pdf.loading} onRemove={askReset} />
        </div>
        <SizeWarning bytes={file.size} />
        {openError && <ErrorBanner message={openError} />}
        {!openError && !opened && <p className="rounded-xl border bg-muted/60 p-6 text-center text-sm text-muted-foreground">{messages.common.opening}</p>}
        {opened &&
          (blocked ? (
            <Notice tone="warning">{blocked}</Notice>
          ) : (
            <Editor
              tool={tool}
              session={session}
              opened={opened}
              busy={runner.busy}
              progress={runner.progress}
              failure={runner.error ? failure(runner.error) : null}
              onDismiss={runner.reset}
              onSave={save}
              onReset={askReset}
            />
          ))}
      </div>
      {asking && <UnsavedDialog name={file.name} onKeep={() => setAsking(false)} onDiscard={reset} />}
    </>
  );
}
