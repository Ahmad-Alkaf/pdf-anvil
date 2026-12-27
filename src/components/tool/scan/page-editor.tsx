"use client";

import { useEffect, useRef, useState } from "react";
import { FileImage, Loader2, RotateCw, ScanSearch, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { FULL_PHOTO, isConvex } from "@/lib/scan/geometry";
import { cn } from "@/lib/utils";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import type { ScanText } from "@/locales/types";
import { BAR_BUTTON, CameraButton } from "./camera-button";
import { CornerEditor } from "./corner-editor";
import { LookChoice } from "./look-choice";
import { lookOf, markSeen, type Page, removePage, setCorners, setLook, turnPage } from "./session";

interface Props {
  page: Page;
  /** 1-based. */
  number: number;
  total: number;
  t: ScanText;
  onDone: () => void;
}

/** What the tool knows about the corners. */
function status({ photo, source, seen }: Page, valid: boolean, t: ScanText): { text: string; ask: boolean } {
  if (!valid) return { text: t.crossed, ask: true };
  if (source === "user") return { text: t.moved, ask: false };
  if (source === "full") return photo?.paper || seen ? { text: t.fullPhoto, ask: false } : { text: t.notFound, ask: true };
  return photo?.paper?.sure ? { text: t.found, ask: false } : { text: t.unsure, ask: true };
}

/** One photo: the corners of the paper beside the finished page. A phone shows one of the two. */
export function PageEditor({ page, number, total, t, onDone }: Props) {
  const m = useMessages();
  const [view, setView] = useState<"photo" | "result">("photo");
  const heading = useRef<HTMLHeadingElement>(null);
  const { id, photo, corners, source, preview } = page;
  const valid = isConvex(corners);
  const { text, ask } = status(page, valid, t);

  // The photo with the corners does not turn, only the finished page.
  const turn = () => {
    turnPage(id);
    setView("result");
  };

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, [id]);

  return (
    // --photo: the largest height of the photo, so that the buttons stay on the screen.
    <section aria-labelledby="scan-page" className="space-y-3 [--photo:max(18rem,calc(100dvh-26rem))]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="scan-page" ref={heading} tabIndex={-1} className="scroll-mt-20 text-lg font-bold focus:outline-none">
          {format(t.page, { i: number, total })}
        </h2>
        <Segmented<"photo" | "result">
          label={t.view}
          hideLabel
          className="lg:hidden"
          value={view}
          onChange={setView}
          disabled={!photo}
          options={[
            { value: "photo", label: t.photo },
            { value: "result", label: t.result },
          ]}
        />
      </div>

      <p
        role="status"
        className={cn("flex min-h-15 items-center rounded-lg border px-3 py-2 text-sm sm:min-h-0", photo && ask ? "border-warning-foreground/30 bg-warning text-warning-foreground" : "bg-card")}
      >
        {photo ? text : t.looking}
      </p>

      {photo ? (
        // On a phone, the two views are in the same place, so the buttons below stay where they are.
        <div className="grid gap-4 *:row-start-1 lg:grid-cols-2">
          <div className={cn("col-start-1 min-w-0", view !== "photo" && "invisible lg:visible")}>
            <CornerEditor photo={photo} corners={corners} onChange={(next) => setCorners(id, next, "user")} t={t} />
          </div>
          <div
            className={cn(
              "col-start-1 flex h-[calc(var(--photo)+3.5rem)] min-w-0 items-center justify-center rounded-xl border bg-muted/60 p-4 lg:col-start-2 lg:h-auto",
              view !== "result" && "invisible lg:visible",
            )}
          >
            {preview && valid ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt={format(m.common.pageAlt, { page: number })} className="max-h-(--photo) max-w-full object-contain shadow-md" />
            ) : (
              <Loader2 className={cn("size-8 animate-spin text-muted-foreground", !valid && "invisible")} aria-hidden="true" />
            )}
          </div>
        </div>
      ) : (
        <div className="flex h-(--photo) items-center justify-center rounded-xl border bg-muted/60">
          <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <LookChoice t={t} value={lookOf(page)} onChange={(next) => setLook(next, id)} disabled={!photo} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!photo} onClick={turn}>
            <RotateCw className="size-4" aria-hidden="true" />
            {t.turn}
          </Button>
          {source === "full" && photo?.paper ? (
            <Button variant="outline" onClick={() => setCorners(id, photo.paper!.corners, "paper")}>
              <ScanSearch className="size-4" aria-hidden="true" />
              {t.findPaper}
            </Button>
          ) : (
            <Button variant="outline" disabled={!photo || source === "full"} onClick={() => setCorners(id, FULL_PHOTO, "full")}>
              <FileImage className="size-4" aria-hidden="true" />
              {t.useFullPhoto}
            </Button>
          )}
        </div>
      </div>

      <div className="sticky bottom-0 z-30 -mx-4 flex items-center gap-3 border-t bg-background/90 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:rounded-xl sm:border sm:bg-card">
        {/* The page that was taken now: the next one needs one tap. */}
        {number === total && <CameraButton label={t.nextPhoto} disabled={!valid} onTaken={() => markSeen(id)} />}
        <Button size="lg" className={cn("min-w-44", BAR_BUTTON)} disabled={!photo || !valid} onClick={onDone}>
          {t.doneLabel}
        </Button>
        <Button variant="ghost" size="icon" className="ms-auto size-11" aria-label={format(m.toolShell.pageGrid.delete, { page: number })} title={format(m.toolShell.pageGrid.delete, { page: number })} onClick={() => removePage(id)}>
          <Trash2 className="size-5" aria-hidden="true" />
        </Button>
      </div>
    </section>
  );
}
