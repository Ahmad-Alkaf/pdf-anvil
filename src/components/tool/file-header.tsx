"use client";

import { FileText, Loader2, X } from "lucide-react";
import { formatBytes } from "@/lib/files";
import { useMessages } from "@/locales/context";
import { plural } from "@/locales/format";

interface Props {
  file: Pick<File, "name" | "size">;
  pageCount?: number;
  loading?: boolean;
  onRemove: () => void;
  children?: React.ReactNode; // controls at the end of the row
}

export function FileHeader({ file, pageCount, loading, onRemove, children }: Props) {
  const m = useMessages();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
      <span className="flex size-10 items-center justify-center rounded-lg bg-accent text-accent-foreground">
        <FileText className="size-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{file.name}</span>
        <span className="block text-xs text-muted-foreground">
          {formatBytes(file.size)}
          {loading ? (
            <>
              {" · "}
              <Loader2 className="inline size-3 animate-spin align-[-2px]" aria-hidden="true" /> {m.toolShell.fileHeader.reading}
            </>
          ) : pageCount ? (
            ` · ${plural(m.common.pageCount, pageCount)}`
          ) : null}
        </span>
      </span>
      {/* On a phone the controls take a row of their own, so they do not squeeze the file name. */}
      {children && <div className="max-sm:order-1 max-sm:basis-full">{children}</div>}
      <button
        type="button"
        onClick={onRemove}
        aria-label={m.toolShell.fileHeader.remove}
        className="rounded-md p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
