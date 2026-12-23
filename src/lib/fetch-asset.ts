import { PdfError } from "@/lib/pdf/errors";

/**
 * Fetch a runtime file of the site that sits in a version folder (/pdfjs/,
 * /fonts/, /harfbuzz/). public/_headers gives the one-year cache header to a
 * 404 in these folders too, so a stored error response is replaced one time.
 */
export async function fetchAsset(url: string): Promise<ArrayBuffer> {
  let response = await fetch(url);
  if (!response.ok) response = await fetch(url, { cache: "reload" });
  if (!response.ok) throw new PdfError("network"); // no detail: the URL is not for the user
  // Read the whole body: the browser keeps only a complete response.
  return response.arrayBuffer();
}
