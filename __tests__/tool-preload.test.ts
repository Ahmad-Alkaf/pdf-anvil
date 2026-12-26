// TOOL_PRELOAD must name the code that each tool component really loads by
// URL, or "Works offline" is not true for that tool. This test follows the
// value imports (not `import type`) of each tool component inside src/.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TOOL_PRELOAD } from "@/components/tool/tool-preload";
import type { ToolView } from "@/components/tool/tool-registry.client";

const src = fileURLToPath(new URL("../src/", import.meta.url));

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(src, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null; // a package
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && candidate.match(/\.tsx?$/)) return candidate;
  }
  throw new Error(`cannot resolve ${spec} from ${from}`);
}

/** Every file in src/ that `file` loads through value imports, `file` included. */
function closure(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)) {
    const target = resolve(file, match[1]);
    if (target) closure(target, seen);
  }
  return seen;
}

describe("TOOL_PRELOAD", () => {
  for (const kind of Object.keys(TOOL_PRELOAD) as ToolView[]) {
    it(`matches what the ${kind} tool loads`, () => {
      const files = [...closure(join(src, "components/tool/tools", `${kind}-tool.tsx`))].map((f) => relative(src, f));
      const usesPdfjs = files.includes("lib/pdf/pdfjs.ts");
      const usesQpdf = files.includes("lib/pdf/qpdf.ts");
      const usesFonts = files.includes("lib/text/browser-engine.ts");
      expect(Boolean(TOOL_PRELOAD[kind].pdfjs)).toBe(usesPdfjs);
      expect(Boolean(TOOL_PRELOAD[kind].qpdf)).toBe(usesQpdf);
      expect(Boolean(TOOL_PRELOAD[kind].fonts)).toBe(usesFonts);
      expect(Boolean(TOOL_PRELOAD[kind].scanner)).toBe(files.includes("lib/scan/scanner.ts"));
    });
  }
});
