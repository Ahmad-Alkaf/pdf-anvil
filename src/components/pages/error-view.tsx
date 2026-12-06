"use client";

import { useEffect } from "react";
import { isCodeLoadError } from "@/lib/pdf/errors";
import { reloadIfReachable } from "@/lib/reload";
import { useMessages } from "@/locales/context";

const reloadPage = () => void reloadIfReachable();

export function ErrorView({ error, reset }: { error: unknown; reset: () => void }) {
  const messages = useMessages();
  const m = messages.errorPage;
  // A tool chunk that did not load (no connection, or a deploy removed the chunk files of the
  // open page) fails again on reset(). Say that part of the tool did not load, and reload the
  // page so that the browser fetches the chunks again: on a click, and when the connection comes
  // back. The listener goes away with this page (for example on a link to another tool).
  const loadFailed = isCodeLoadError(error);
  useEffect(() => {
    if (!loadFailed) return;
    window.addEventListener("online", reloadPage);
    return () => window.removeEventListener("online", reloadPage);
  }, [loadFailed]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center px-4 py-24 text-center">
      <h1 className="text-3xl font-bold">{m.title}</h1>
      <p className="mt-4 text-muted-foreground">{loadFailed ? messages.errors.network : m.text}</p>
      <button
        type="button"
        onClick={loadFailed ? reloadPage : reset}
        className="mt-8 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover"
      >
        {m.retry}
      </button>
    </div>
  );
}
