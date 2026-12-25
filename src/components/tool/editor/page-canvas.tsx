"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "@/lib/pdf/pdfjs";
import { renderPageToCanvas, type ButtonLooks } from "@/lib/pdf/render-page";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import { cn } from "@/lib/utils";

interface Props {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  width: number;
  height: number;
  /** Fields that the editor draws itself, or null to show the page as it is. */
  ownFields: ReadonlySet<string> | null;
  onButtons: (looks: ReadonlyMap<string, ButtonLooks>) => void;
}

/** The current page. After a zoom, the old picture stays, stretched, until the new one is ready. */
export function PageCanvas({ doc, pageNumber, scale, width, height, ownFields, onButtons }: Props) {
  const messages = useMessages();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<number | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    const next = document.createElement("canvas");
    let looks: ReadonlyMap<string, ButtonLooks> = new Map();
    const fields = ownFields ? { ids: ownFields, onButtons: (all: ReadonlyMap<string, ButtonLooks>) => (looks = all) } : undefined;
    void renderPageToCanvas(doc, pageNumber, scale, next, ac.signal, fields).then((ok) => {
      const canvas = canvasRef.current;
      if (!ok || ac.signal.aborted || !canvas) return;
      canvas.width = next.width;
      canvas.height = next.height;
      canvas.getContext("2d", { alpha: false })?.drawImage(next, 0, 0);
      next.width = 0; // frees the memory now
      onButtons(looks);
      setShown(pageNumber);
    });
    return () => ac.abort();
  }, [doc, pageNumber, scale, ownFields, onButtons]);

  return (
    <>
      <canvas ref={canvasRef} role="img" aria-label={format(messages.common.pageAlt, { page: pageNumber })} className={cn("block", shown !== pageNumber && "invisible")} style={{ width, height }} />
      {shown !== pageNumber && (
        <div className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <span className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{pageNumber}</span>
        </div>
      )}
    </>
  );
}
