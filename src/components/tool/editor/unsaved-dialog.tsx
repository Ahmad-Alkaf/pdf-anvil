"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/locales/context";

interface Props {
  title: string;
  text: string;
  /** Label of the button that deletes the work. */
  discard: string;
  onKeep: () => void;
  onDiscard: () => void;
}

/** Asks before the file and the work on it are deleted. The Escape key keeps the work. */
export function UnsavedDialog({ title, text, discard, onKeep, onDiscard }: Props) {
  const { keep } = useMessages().edit.unsaved;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const textId = useId();

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      onClose={onKeep}
      className="m-auto w-[calc(100vw-2rem)] max-w-md overscroll-contain rounded-2xl border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/50 sm:p-6"
    >
      <h1 id={titleId} className="text-lg font-bold">
        {title}
      </h1>
      <p id={textId} className="mt-2 text-sm wrap-anywhere text-muted-foreground">
        {text}
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        {/* The browser gives the focus back to the button that opened the dialog, but only when the dialog closes. */}
        <Button autoFocus onClick={() => dialog.current?.close()}>
          {keep}
        </Button>
        <Button variant="outline" onClick={onDiscard}>
          {discard}
        </Button>
      </div>
    </dialog>
  );
}
