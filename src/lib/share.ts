import { downloadBlob } from "./download";

export const canShare = (file: File) => typeof navigator !== "undefined" && navigator.canShare?.({ files: [file] }) === true;

/** Opens the share window of the device. When it does not open, the file goes to the downloads. */
export async function shareFile(file: File): Promise<void> {
  try {
    await navigator.share({ files: [file] });
  } catch (err) {
    const { name } = err as Error;
    // The user closed the window, or it is still open.
    if (name !== "AbortError" && name !== "InvalidStateError") downloadBlob(file, file.name);
  }
}
