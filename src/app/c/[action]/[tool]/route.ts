// The small static files of the tool use count (src/lib/count.ts): /c/run/<tool> for each tool
// page of each locale, and /c/print/<tool> for each viewer page. The host counts the requests.

import { type CountAction, countSegment } from "@/lib/count";
import { LOCALES } from "@/locales";

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams(): { action: CountAction; tool: string }[] {
  const params = new Map<string, { action: CountAction; tool: string }>();
  for (const { pages } of LOCALES) {
    for (const page of pages) {
      const tool = countSegment(page.id);
      params.set(`run/${tool}`, { action: "run", tool });
      if (page.kind === "view") params.set(`print/${tool}`, { action: "print", tool });
    }
  }
  return [...params.values()];
}

export function GET() {
  return new Response("1\n", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
