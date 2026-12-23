"use client";

import type { ReactNode } from "react";
import { Info, TriangleAlert } from "lucide-react";
import type { PdfForm } from "@/lib/pdf/form/model";
import type { Messages } from "@/locales/types";
import { cn } from "@/lib/utils";

/** Why the tool cannot change this file, or null. */
export function blockedReason(m: Messages["edit"], form: PdfForm): string | null {
  const { fill, modify } = form.permissions;
  if (form.dynamicXfa) return m.notices.xfa;
  if (!modify && !(fill && form.widgets.length > 0)) return m.notices.locked;
  return null;
}

/** What the user must know about the form before the first key. */
export function formNotices(m: Messages["edit"], form: PdfForm): string[] {
  const { fill, modify } = form.permissions;
  return [
    form.widgets.length > 0 && !fill && m.notices.noFill,
    !modify && m.notices.onlyFill,
    form.signed && m.notices.signed,
    form.calculates && m.notices.calculates,
  ].filter((text) => typeof text === "string");
}

interface Props {
  tone?: "info" | "warning";
  children: ReactNode;
}

export function Notice({ tone = "info", children }: Props) {
  const Icon = tone === "warning" ? TriangleAlert : Info;
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
        tone === "warning" ? "border-warning-foreground/20 bg-warning text-warning-foreground" : "bg-card text-foreground",
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "info" && "text-primary")} aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
