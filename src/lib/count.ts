// Count of tool use with no analytics service. After a successful tool run or print, the page
// requests one small static file of its own site, and the path names the tool:
// /c/run/<tool> or /c/print/<tool>. The site host counts the requests in its own log (for
// pdf-anvil.com, the Cloudflare zone analytics). The request carries no file data, no query
// string, no cookie, and no referrer. It skips the browser cache, so each use reaches the host,
// and it is never retried: a failed request (for example offline) is ignored. Must never throw.
// The files come from src/app/c/[action]/[tool]/route.ts.

export type CountAction = "run" | "print";

export const COUNT_ACTIONS: readonly CountAction[] = ["run", "print"];

/** URL segment of a page id. A page id is an English slug or `<kind>:<word>` (src/locales). */
export function countSegment(tool: string): string {
  return tool.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

export function countPath(action: CountAction, tool: string): string {
  return `/c/${action}/${countSegment(tool)}`;
}

type Send = (url: string, init: RequestInit) => Promise<unknown>;

export function countUse(action: CountAction, tool: string, send: Send = (url, init) => fetch(url, init)): void {
  try {
    send(countPath(action, tool), {
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
    }).catch(() => {});
  } catch {
    // a count must never stop a tool
  }
}
