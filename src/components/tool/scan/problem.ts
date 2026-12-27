import type { PdfErrorCode } from "@/lib/pdf/errors";
import type { Messages, ScanText } from "@/locales/types";

/** "not-read": the browser does not give the bytes of the file any more. */
export type PhotoProblem = PdfErrorCode | "not-read";

/** Why a photo did not open. The general texts name a DPI choice and a reload, which would delete the photos here. */
export function problemText(code: PhotoProblem, t: ScanText, m: Messages): string {
  if (code === "unsupported-image") return m.errors[code];
  if (code === "network") return t.notLoaded;
  if (code === "not-read") return t.notRead;
  // A worker that stops gives no reason. It is almost always the memory.
  return code === "corrupt" ? t.damaged : t.notProcessed;
}
