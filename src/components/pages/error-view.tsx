"use client";

import { isLoadError } from "@/lib/pdf/errors";
import { useMessages } from "@/locales/context";

/**
 * Reload the page now, or when the connection is back: a reload without a connection would
 * replace the site with the offline page of the browser.
 */
function reloadWhenOnline() {
  if (navigator.onLine) window.location.reload();
  else window.addEventListener("online", () => window.location.reload(), { once: true });
}

export function ErrorView({ error, reset }: { error: Error; reset: () => void }) {
  const messages = useMessages();
  const m = messages.errorPage;
  // A tool chunk that did not load (no connection, or a deploy removed the chunk files of the
  // open page) fails again on reset(). Say that part of the tool did not load, and reload the
  // page so that the browser fetches the chunks again.
  const loadFailed = isLoadError(error);
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center px-4 py-24 text-center">
      <h1 className="text-3xl font-bold">{m.title}</h1>
      <p className="mt-4 text-muted-foreground">{loadFailed ? messages.errors.network : m.text}</p>
      <button
        type="button"
        onClick={loadFailed ? reloadWhenOnline : reset}
        className="mt-8 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
      >
        {m.retry}
      </button>
    </div>
  );
}
