import { baseName } from "@/lib/files";
import { combinedName } from "@/lib/names";

/** The words that cameras, phones, and chat apps put in the name of a photo. */
const CAMERA_WORDS =
  /^(image|images|img|picture|pic|photo|foto|bild|imagen|imagem|dsc|dscn|dscf|dcim|pxl|mvimg|mp|hdr|burst|night|portrait|cover|original|edited|whatsapp|signal|received|fb|at|am|pm|p|e|jpg|jpeg)$/;
/** The name that a phone gives without a word: a long code. */
const CODE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** True when the name comes from a camera, for example "IMG_2034.jpg", and tells nothing about the paper. */
function isCameraName(fileName: string): boolean {
  const base = baseName(fileName);
  return CODE.test(base) || (base.toLowerCase().match(/\p{L}+/gu) ?? []).every((word) => CAMERA_WORDS.test(word));
}

/** The names of the photos when a person gave them, else `scan-2026-12-27.pdf`. */
export function scanName(fileNames: string[], today = new Date()): string {
  if (!fileNames.every(isCameraName)) return combinedName(fileNames);
  const two = (n: number) => String(n).padStart(2, "0");
  return `scan-${today.getFullYear()}-${two(today.getMonth() + 1)}-${two(today.getDate())}.pdf`;
}
