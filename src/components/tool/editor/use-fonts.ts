"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { isWinAnsi } from "@/lib/pdf/text-box";
import { textEngine } from "@/lib/text/browser-engine";
import { cleanText } from "@/lib/text/layout";

const getFonts = () => textEngine.fonts;

/** Loads the fonts for these texts. A text that uses a standard font of PDF is not one of them. */
export function useFonts(texts: readonly string[]) {
  const fonts = useSyncExternalStore(textEngine.subscribe, getFonts, getFonts);
  const needed = texts.join("\n");
  const ready = needed === "" || textEngine.isReady(needed);
  /** The text whose fonts did not load. Another text tries again by itself. */
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (ready || failed === needed) return;
    let cancelled = false;
    textEngine.prepare(needed).catch(() => {
      if (!cancelled) setFailed(needed);
    });
    return () => {
      cancelled = true;
    };
  }, [needed, ready, failed]);

  const retry = useCallback(() => setFailed(null), []);
  return { fonts, retry, status: ready ? ("ready" as const) : failed === needed ? ("failed" as const) : ("loading" as const) };
}

/** The characters of a text that no font of the tool can write. Empty while the fonts load. */
export function missingIn(text: string): string[] {
  return isWinAnsi(cleanText(text)) || !textEngine.isReady(text) ? [] : textEngine.missing(text);
}
