// The browser asks before it deletes a page with work that is not in a file.

/** Each tool with work that is not saved. */
const unsaved = new Set<string>();

const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = true; // for browsers of 2023 and before
};

/** A mail link opens another program and the page stays, but Chrome asks there too. */
const onClick = (e: MouseEvent) => {
  if (!(e.target instanceof Element && e.target.closest('a[href^="mailto:"]'))) return;
  window.removeEventListener("beforeunload", ask);
  setTimeout(update, 1000);
};

function update() {
  const active = unsaved.size > 0;
  const change = active ? window.addEventListener : window.removeEventListener;
  change("beforeunload", ask);
  change("click", onClick);
  // The iPhone does not ask. There, a pull at the top of the page must at least not reload it.
  document.documentElement.style.overscrollBehaviorY = active ? "none" : "";
}

/** The browser asks before a reload only while there is something to lose. */
export function askBeforeLeaving(tool: string, hasUnsavedWork: boolean) {
  if (hasUnsavedWork) unsaved.add(tool);
  else unsaved.delete(tool);
  update();
}
