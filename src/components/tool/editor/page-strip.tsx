"use client";

import type { PDFDocumentProxy } from "@/lib/pdf/pdfjs";
import { useMessages } from "@/locales/context";
import { format, plural } from "@/locales/format";
import { cn } from "@/lib/utils";
import { PageThumb } from "../page-thumb";

interface Props {
  doc: PDFDocumentProxy;
  pageCount: number;
  current: number;
  /** Number of new items on each page. */
  counts: ReadonlyMap<number, number>;
  onPick: (page: number) => void;
}

/** Small pictures of the pages next to the editor. */
export function PageStrip({ doc, pageCount, current, counts, onPick }: Props) {
  const messages = useMessages();
  return (
    <ol className="flex shrink-0 gap-2 overflow-auto sm:max-h-[75vh] sm:w-24 sm:flex-col" aria-label={messages.edit.pagesStrip}>
      {Array.from({ length: pageCount }, (_, i) => {
        const count = counts.get(i) ?? 0;
        const name = format(messages.common.pageAlt, { page: i + 1 });
        return (
          <li key={i} className="relative w-16 shrink-0 sm:w-full">
            <button
              type="button"
              onClick={() => onPick(i)}
              aria-label={count > 0 ? `${name}, ${plural(messages.common.itemCount, count)}` : name}
              aria-current={i === current ? "page" : undefined}
              className={cn(
                "block w-full overflow-hidden rounded-md border-2 bg-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                i === current ? "border-primary" : "border-transparent hover:border-muted-foreground/40",
              )}
            >
              <PageThumb doc={doc} pageNumber={i + 1} />
            </button>
            <span className="pointer-events-none absolute bottom-1 start-1 rounded bg-background/90 px-1 text-[10px] tabular-nums text-muted-foreground">{i + 1}</span>
            {count > 0 && (
              <span className="pointer-events-none absolute top-1 end-1 rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">{count}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
