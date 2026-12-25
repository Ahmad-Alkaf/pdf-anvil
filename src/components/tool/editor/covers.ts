import { isSolid } from "@/lib/pdf/form/cover";
import type { FormWidget } from "@/lib/pdf/form/model";
import type { Box, EditObj } from "./model";

/** A white box or a photo: nobody can see what is under it. */
export const isCover = (o: EditObj) => o.type === "image" || (o.type === "rect" && o.kind === "whiteout");

const on = (box: Box, x: number, y: number) => x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h;

/** The white box or the photo on the middle of a field, the top one of them. */
export const coverOf = (w: FormWidget, objects: readonly EditObj[]): EditObj | undefined =>
  objects.filter((o) => isCover(o) && o.page === w.page && on(o, w.x + w.w / 2, w.y + w.h / 2)).at(-1);

/** The fields with a cover on their middle. They are off: a click there is a click on the cover. */
export const coveredFields = (widgets: readonly FormWidget[], objects: readonly EditObj[]): Set<string> => new Set(widgets.filter((w) => coverOf(w, objects)).map((w) => w.id));

/** True when an object hides the full field: its value does not have to fit then (`Covered.hidden` of the save). */
export function hides(objects: readonly EditObj[], w: FormWidget): boolean {
  return objects.some((o) => o.page === w.page && isCover(o) && (o.type !== "image" || isSolid(o)) && on(o, w.x + 0.5, w.y + 0.5) && on(o, w.x + w.w - 0.5, w.y + w.h - 0.5));
}

/** True when a field has no room for all of a pasted text: the browser cuts its end without a word. */
export function isCut(field: { value: string; maxLength: number; selectionStart: number | null; selectionEnd: number | null }, pasted: string): boolean {
  if (field.maxLength <= 0) return false;
  const kept = field.value.length - ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
  return pasted.replace(/\r\n/g, "\n").length > field.maxLength - kept;
}
