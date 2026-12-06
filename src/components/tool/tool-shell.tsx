"use client";

import { useEffect } from "react";
import { whenIdleAfterLoad } from "@/lib/after-load";
import { preloadTool } from "@/lib/pdf/preload";
import { TOOL_COMPONENTS } from "./tool-registry.client";
import { TOOL_PRELOAD } from "./tool-preload";
import { ToolPageContext } from "./tool-placeholder";
import type { ToolPage } from "@/locales/types";

export function ToolShell({ tool }: { tool: ToolPage }) {
  const Tool = TOOL_COMPONENTS[tool.kind];

  // Load the code that the tool needs for a file after the page load, so the
  // tool works offline ("Works offline" on the page).
  useEffect(() => {
    const preload = TOOL_PRELOAD[tool.kind];
    if (!preload.pdfjs && !preload.qpdf) return;
    return whenIdleAfterLoad(() => void preloadTool(preload));
  }, [tool.kind]);

  return (
    <section aria-label={tool.name} className="mx-auto w-full max-w-5xl">
      <ToolPageContext value={tool}>
        <Tool tool={tool} />
      </ToolPageContext>
    </section>
  );
}
