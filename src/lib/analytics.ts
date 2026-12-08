// Event helper. Sends the event to Umami when Umami is loaded, and counts each tool run and
// print with a same-site request (src/lib/count.ts). Must never throw.

import { type CountAction, countUse } from "@/lib/count";

type EventData = Record<string, string | number | boolean>;

declare global {
  interface Window {
    umami?: { track: (name: string, data?: EventData) => void };
  }
}

const COUNTED_EVENTS = new Map<string, CountAction>([
  ["tool_run", "run"],
  ["tool_print", "print"],
]);

export function track(event: string, data?: EventData) {
  if (typeof window === "undefined") return;
  try {
    window.umami?.track(event, data);
  } catch {
    // analytics must never break a tool
  }
  const action = COUNTED_EVENTS.get(event);
  if (action && typeof data?.tool === "string") countUse(action, data.tool);
}
