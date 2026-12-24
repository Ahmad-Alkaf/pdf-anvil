// What the editor shows first, and the line of text above the page.

import { isFillable, type PdfForm } from "@/lib/pdf/form/model";
import { format, plural } from "@/locales/format";
import type { Messages, ToolPage } from "@/locales/types";
import { DRAG_MODES, type EditObj, type Mode } from "./model";

/** /sign-pdf: the page whose first tool is the pen. */
export const isSignPage = (tool: ToolPage) => tool.defaults?.tool === "draw";

/** First mode: the one of the page, but not when the user has fields to fill in, or can do nothing else. */
export function startMode(tool: ToolPage, form: PdfForm): Mode {
  if (!form.permissions.modify || form.widgets.some((w) => isFillable(form, w))) return "select";
  return tool.defaults?.tool ?? (tool.kind === "fill" ? "text" : "select");
}

/** A page to sign shows a button for the signature until there is one. */
export const needsSignature = (tool: ToolPage, form: PdfForm, objects: readonly EditObj[]) =>
  isSignPage(tool) && form.permissions.modify && !objects.some((o) => o.type === "image" || (o.type === "path" && !o.mark));

/** What to do now: for a mouse, and for a finger. */
export function statusLine({ edit: m, common }: Messages, tool: ToolPage, form: PdfForm, mode: Mode, objects: readonly EditObj[]): { mouse: string; touch: string } {
  const fillable = form.widgets.filter((w) => isFillable(form, w));
  if (mode === "select" && objects.length === 0 && fillable.length > 0) {
    const counts = { fields: plural(m.fieldCount, new Set(fillable.map((w) => w.field)).size), pages: plural(common.pageCount, new Set(fillable.map((w) => w.page)).size) };
    return needsSignature(tool, form, objects) ? { mouse: format(m.formSign, counts), touch: format(m.formSignTouch, counts) } : { mouse: format(m.formInfo, counts), touch: format(m.formInfoTouch, counts) };
  }
  if (mode === "text" && tool.kind === "fill" && form.widgets.length === 0) return { mouse: m.noFields, touch: m.noFieldsTouch };
  const mouse = m.hints[mode];
  const touch = (m.hintsTouch as Partial<Record<Mode, string>>)[mode] ?? mouse;
  if (!DRAG_MODES.has(mode) || fillable.length === 0) return { mouse, touch };
  return { mouse: `${mouse} ${m.toFields}`, touch: `${touch} ${m.toFieldsTouch}` };
}
