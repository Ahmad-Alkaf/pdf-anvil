"use client";

import { Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { OutputFile } from "@/lib/download";
import { canShare, shareFile } from "@/lib/share";

/** Sends the PDF to another app. No button when the browser cannot share files. */
export function ShareButton({ name, blob, label }: OutputFile & { label: string }) {
  const file = new File([blob], name, { type: blob.type });
  if (!canShare(file)) return null;
  return (
    <Button variant="outline" size="lg" onClick={() => shareFile(file)}>
      <Share2 className="size-4" aria-hidden="true" />
      {label}
    </Button>
  );
}
