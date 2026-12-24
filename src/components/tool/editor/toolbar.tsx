"use client";

import type { MouseEvent, ReactNode } from "react";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Eraser, Highlighter, ImagePlus, MousePointer2, Pencil, Redo2, Signature, Type, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { EditFont } from "@/lib/pdf/text-box";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import type { MarkShape, Mode } from "./model";

const FONT_SIZES = [8, 9, 10, 11, 12, 14, 18, 24, 32, 48];
const PEN_WIDTHS = [1, 2, 3, 5];
const MARK_SIGNS: Record<MarkShape, string> = { check: "✓", cross: "✕", dot: "●" };
const SELECT = "h-8 rounded-md border bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
const COLOR = "size-8 cursor-pointer rounded-md border bg-background p-0.5";

export interface TextStyle {
  font: EditFont;
  size: number;
  color: string;
}
export interface PenStyle {
  width: number;
  color: string;
}

/** The sign of the signature tool, also outside of the toolbar. */
export const SignatureIcon = Signature;

interface Props {
  mode: Mode;
  /** False until the file is open, and while it is saved. */
  enabled: boolean;
  /** False when the file does not permit changes of its pages. */
  canWrite: boolean;
  /** `byKeyboard`: the Enter or the space key pressed the button. */
  onMode: (mode: Mode, byKeyboard: boolean) => void;
  onSignature: () => void;
  text: (TextStyle & { automaticFont: boolean; onChange: (style: Partial<TextStyle>) => void }) | null;
  pen: (PenStyle & { onChange: (style: Partial<PenStyle>) => void }) | null;
  mark: { shape: MarkShape; onChange: (shape: MarkShape) => void } | null;
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };
  zoom: { canIn: boolean; canOut: boolean; onIn: () => void; onOut: () => void };
  page: { current: number; count: number; onChange: (page: number) => void };
}

export function Toolbar({ mode, enabled, canWrite, onMode, onSignature, text, pen, mark, history, zoom, page }: Props) {
  const messages = useMessages();
  const m = messages.edit;

  const tool = (key: string, label: string, Icon: typeof Type, onClick: (e: MouseEvent) => void, pressed?: boolean) => (
    <Button key={key} variant={pressed ? "secondary" : "ghost"} size="sm" aria-pressed={pressed} onClick={onClick} disabled={!enabled || (!canWrite && key !== "select")} title={label} className="max-sm:px-2.5">
      <Icon className="size-4" aria-hidden="true" />
      <span className="sr-only lg:not-sr-only">{label}</span>
    </Button>
  );
  const modeTool = (value: Mode, label: string, Icon: typeof Type) => tool(value, label, Icon, (e) => onMode(value, e.detail === 0), mode === value);
  const icon = (label: string, title: string, Icon: typeof Type, onClick: () => void, usable: boolean, mirrored = false) => (
    <Button variant="ghost" size="icon" aria-label={label} title={title} onClick={onClick} disabled={!enabled || !usable}>
      <Icon className={mirrored ? "size-4 rtl:-scale-x-100" : "size-4"} aria-hidden="true" />
    </Button>
  );
  const labeled = (id: string, label: string, control: ReactNode) => (
    <>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      {control}
    </>
  );

  return (
    <div role="toolbar" aria-label={m.toolbar} className="flex flex-wrap items-center gap-1 rounded-xl border bg-card p-2 max-sm:gap-x-0">
      {modeTool("select", m.select, MousePointer2)}
      {modeTool("text", m.text, Type)}
      {modeTool("check", m.check, Check)}
      {modeTool("date", m.date, CalendarDays)}
      {tool("signature", m.signature, Signature, onSignature)}
      {modeTool("draw", m.draw, Pencil)}
      {modeTool("image", m.image, ImagePlus)}
      {modeTool("highlight", m.highlight, Highlighter)}
      {modeTool("whiteout", m.whiteout, Eraser)}

      {text && (
        <span className="flex items-center gap-1 border-s ps-2">
          {labeled(
            "edit-font",
            m.font,
            <select id="edit-font" value={text.automaticFont ? "" : text.font} disabled={text.automaticFont} onChange={(e) => text.onChange({ font: e.target.value as EditFont })} className={SELECT}>
              {text.automaticFont && <option value="">{m.automaticFont}</option>}
              <option value="Helvetica">Helvetica</option>
              <option value="Times">Times</option>
              <option value="Courier">Courier</option>
            </select>,
          )}
          {labeled(
            "edit-size",
            m.fontSize,
            <select id="edit-size" value={text.size} onChange={(e) => text.onChange({ size: Number(e.target.value) })} className={`${SELECT} min-w-20 tabular-nums`}>
              {FONT_SIZES.map((s) => (
                <option key={s} value={s}>
                  {format(m.pt, { n: s })}
                </option>
              ))}
            </select>,
          )}
          {labeled("edit-color", m.textColor, <input id="edit-color" type="color" value={text.color} onChange={(e) => text.onChange({ color: e.target.value })} title={m.textColor} className={COLOR} />)}
        </span>
      )}

      {mark && (
        <span className="flex items-center gap-1 border-s ps-2">
          {labeled(
            "mark-shape",
            m.check,
            <select id="mark-shape" value={mark.shape} onChange={(e) => mark.onChange(e.target.value as MarkShape)} className={SELECT}>
              {(Object.keys(MARK_SIGNS) as MarkShape[]).map((shape) => (
                <option key={shape} value={shape}>
                  {MARK_SIGNS[shape]}
                </option>
              ))}
            </select>,
          )}
        </span>
      )}

      {pen && (
        <span className="flex items-center gap-1 border-s ps-2">
          {labeled(
            "pen-width",
            m.penWidth,
            <select id="pen-width" value={pen.width} onChange={(e) => pen.onChange({ width: Number(e.target.value) })} className={`${SELECT} min-w-20 tabular-nums`}>
              {!PEN_WIDTHS.includes(pen.width) && <option value={pen.width}>{format(m.pt, { n: +pen.width.toFixed(1) })}</option>}
              {PEN_WIDTHS.map((w) => (
                <option key={w} value={w}>
                  {format(m.pt, { n: w })}
                </option>
              ))}
            </select>,
          )}
          {labeled("pen-color", m.penColor, <input id="pen-color" type="color" value={pen.color} onChange={(e) => pen.onChange({ color: e.target.value })} title={m.penColor} className={COLOR} />)}
        </span>
      )}

      <span className="ms-auto flex flex-wrap items-center gap-1">
        {icon(messages.common.undo, m.undoTitle, Undo2, history.undo, history.canUndo, true)}
        {icon(m.redo, m.redoTitle, Redo2, history.redo, history.canRedo, true)}
        <span className="mx-1 h-6 border-s" aria-hidden="true" />
        {icon(m.zoomOut, m.zoomOut, ZoomOut, zoom.onOut, zoom.canOut)}
        {icon(m.zoomIn, m.zoomIn, ZoomIn, zoom.onIn, zoom.canIn)}
        <span className="mx-1 h-6 border-s" aria-hidden="true" />
        {icon(m.prev, m.prev, ChevronLeft, () => page.onChange(page.current - 1), page.current > 0, true)}
        <span className="text-sm tabular-nums text-muted-foreground" aria-live="polite">
          {page.count > 0 ? `${page.current + 1} / ${page.count}` : "–"}
        </span>
        {icon(m.next, m.next, ChevronRight, () => page.onChange(page.current + 1), page.current < page.count - 1, true)}
      </span>
    </div>
  );
}
