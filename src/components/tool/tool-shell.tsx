"use client";

import { useEffect } from "react";
import { whenIdleAfterLoad } from "@/lib/after-load";
import { preloadTool } from "@/lib/pdf/preload";
import { TOOL_COMPONENTS, toolView } from "./tool-registry.client";
import { TOOL_PRELOAD } from "./tool-preload";
import { ToolPageContext } from "./tool-placeholder";
import { useLocale } from "@/locales/context";
import type { ToolPage } from "@/locales/types";

export function ToolShell({ tool }: { tool: ToolPage }) {
  const view = toolView(tool);
  const Tool = TOOL_COMPONENTS[view];
  const { locale } = useLocale();

  // Load the code that the tool needs for a file after the page load, so the
  // tool works offline ("Works offline" on the page).
  useEffect(() => {
    const preload = TOOL_PRELOAD[view];
    if (Object.keys(preload).length === 0) return;
    return whenIdleAfterLoad(() => void preloadTool(preload, locale));
  }, [view, locale]);

  return (
    <section aria-label={tool.name} className="mx-auto w-full max-w-5xl">
      <ToolPageContext value={tool}>
        <Tool tool={tool} />
      </ToolPageContext>
    </section>
  );
}
