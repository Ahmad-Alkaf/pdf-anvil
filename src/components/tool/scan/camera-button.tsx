"use client";

import { useRef } from "react";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { addPhotos } from "./session";

/** The main buttons in the bar of a phone: the same width when each word has space, and a long text goes to a second line. */
export const BAR_BUTTON =
  "pointer-coarse:h-auto pointer-coarse:min-h-12 pointer-coarse:min-w-min pointer-coarse:flex-1 pointer-coarse:px-2 pointer-coarse:py-1.5 pointer-coarse:leading-tight pointer-coarse:whitespace-normal";

/** Opens the camera of a phone. Without a touch screen, the box for files does the same. */
export function CameraButton({ label, disabled, onTaken }: { label: string; disabled?: boolean; onTaken?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant="outline" size="lg" className={cn(BAR_BUTTON, "hidden pointer-coarse:inline-flex")} disabled={disabled} onClick={() => input.current?.click()}>
        <Camera className="size-5 shrink-0" aria-hidden="true" />
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="capture-input"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length === 0) return;
          onTaken?.();
          addPhotos(files);
        }}
      />
    </>
  );
}
