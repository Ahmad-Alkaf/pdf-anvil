/** Ask the server for the headers of a page, with no cache. Rejects when no answer comes. */
function headRequest(url: string): Promise<unknown> {
  return fetch(url, { method: "HEAD", cache: "no-store" });
}

/**
 * Reload the page, but only when the server answers. A reload without a connection replaces the
 * site with the offline page of the browser, and navigator.onLine is not reliable for that (it is
 * true on a network with no Internet access, and false by mistake on some systems).
 * Returns false when the server did not answer: the page stays as it is.
 */
export async function reloadIfReachable(
  url: string = window.location.href,
  probe: (url: string) => Promise<unknown> = headRequest,
  reload: () => void = () => window.location.reload(),
): Promise<boolean> {
  try {
    await probe(url);
  } catch {
    return false;
  }
  reload();
  return true;
}
