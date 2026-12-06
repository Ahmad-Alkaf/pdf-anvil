/**
 * Run `task` once after the load event, when the browser is idle (at most
 * 2 s later). Safari has no requestIdleCallback, so it gets a short timeout.
 * Returns a function that cancels the task if it has not started.
 */
export function whenIdleAfterLoad(task: () => void): () => void {
  let cancelled = false;
  let idleId: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const schedule = () => {
    if (cancelled) return;
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(task, { timeout: 2000 });
    } else {
      timer = setTimeout(task, 200);
    }
  };

  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });

  return () => {
    cancelled = true;
    window.removeEventListener("load", schedule);
    if (idleId !== undefined) window.cancelIdleCallback(idleId);
    if (timer !== undefined) clearTimeout(timer);
  };
}
