import type { ToolPreload } from "@/lib/pdf/preload";
import type { ToolKind } from "@/lib/tools";

// The code that each tool kind loads by URL when a file is added. ToolShell
// loads it after the page load, so the tool also works offline
// (src/lib/pdf/preload.ts). __tests__/tool-preload.test.ts checks it against
// the imports of each tool component.
export const TOOL_PRELOAD: Record<ToolKind, ToolPreload> = {
  merge: { pdfjs: true },
  split: { pdfjs: true },
  rotate: { pdfjs: true },
  organize: { pdfjs: true },
  "images-to-pdf": {},
  "pdf-to-images": { pdfjs: true },
  view: { pdfjs: true },
  compress: { pdfjs: true },
  unlock: { qpdf: true },
  protect: { pdfjs: true, qpdf: true },
  edit: { pdfjs: true, qpdf: true, fonts: true },
  fill: { pdfjs: true, qpdf: true, fonts: true },
};
