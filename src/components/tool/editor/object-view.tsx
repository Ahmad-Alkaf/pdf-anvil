"use client";

import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { X } from "lucide-react";
import { FIRST_BASELINE, isStandard, LINE_HEIGHT, TALL_LINE_HEIGHT } from "@/lib/pdf/text-box";
import { CSS_ENGINE_FONTS } from "@/lib/text/browser-engine";
import type { Direction } from "@/lib/text/bidi";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import type { Messages } from "@/locales/types";
import { cn } from "@/lib/utils";
import { HIGHLIGHT, type EditObj, type ImageObj, type TextObj } from "./model";
import { CSS_FONTS, TextLines } from "./text-lines";
import type { PlacedText } from "./text-place";

export type DragKind = "move" | "resize";

interface Props {
  obj: EditObj;
  /** Place and lines of a text box. */
  placed: PlacedText | null;
  /** Direction of a line with no letters: that of the page language. */
  direction: Direction;
  scale: number;
  selected: boolean;
  editing: boolean;
  interactive: boolean;
  /** A click on the object puts something new on it, as on the page. */
  onPlace: ((e: ReactMouseEvent<HTMLElement>) => void) | null;
  /** The text has a character that no font can write. */
  invalid: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLElement>, obj: EditObj, kind: DragKind) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onClick: () => void;
  /** The keyboard moved to the object. */
  onSelect: () => void;
  onDelete: () => void;
  onText: (text: string) => void;
  /** The user types in this element now. */
  onTyping: (element: HTMLElement) => void;
}

function labelOf(m: Messages["edit"], obj: EditObj): string {
  switch (obj.type) {
    case "text":
      return obj.text ? format(m.textBox, { text: obj.text.slice(0, 40) }) : m.emptyText;
    case "rect":
      return obj.kind === "whiteout" ? m.whiteoutRect : m.highlightLabel;
    case "image":
      return m.imageLabel;
    case "path":
      return obj.mark ? m.check : m.drawing;
  }
}

/** Baseline of the first line of a text area, in em, below the top of the area. */
function cssBaseline(fontFamily: string, lineHeight: number): number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return FIRST_BASELINE;
  ctx.font = `100px ${fontFamily}`;
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = ctx.measureText("x");
  return lineHeight / 2 + (ascent - descent) / 200;
}

/** The text box while the user types: a text area with the same font, size, and place as the drawn text. */
function TextInput({ obj, placed, direction, scale, invalid, onText, onTyping }: { obj: TextObj; placed: PlacedText } & Pick<Props, "direction" | "scale" | "invalid" | "onText" | "onTyping">) {
  const m = useMessages().edit;
  const ref = useRef<HTMLTextAreaElement>(null);
  const standard = placed.layout ? placed.layout.standard : isStandard(obj.text, direction) ? obj.font : null;
  const fontFamily = standard ? CSS_FONTS[standard] : CSS_ENGINE_FONTS;
  const lineHeight = standard ? LINE_HEIGHT : TALL_LINE_HEIGHT;
  const size = obj.size * scale;

  // A layout effect runs inside the click: Safari on the iPhone opens the keyboard only then.
  useLayoutEffect(() => {
    const el = ref.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  return (
    <textarea
      ref={ref}
      value={obj.text}
      dir={/\p{L}/u.test(obj.text) ? "auto" : direction}
      aria-label={m.textArea}
      aria-invalid={invalid || undefined}
      placeholder={m.typeHere}
      spellCheck={false}
      autoCapitalize="sentences"
      onFocus={(e) => onTyping(e.currentTarget)}
      onChange={(e) => onText(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute inset-x-0 block resize-none overflow-hidden border-0 bg-transparent p-0 outline-none select-text"
      style={{
        top: (FIRST_BASELINE - cssBaseline(fontFamily, lineHeight)) * size,
        // One line more than the drawn text: the browser can break a line at another place than the file.
        height: (placed.h + obj.size * lineHeight) * scale,
        fontFamily,
        fontSize: size,
        lineHeight,
        color: obj.color,
        whiteSpace: "pre-wrap",
        overflowWrap: "break-word",
      }}
    />
  );
}

/** The address of the picture lives as long as the element. */
function Photo({ obj: { data, mime } }: { obj: ImageObj }) {
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime }));
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [data, mime]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={image} alt="" draggable={false} className="size-full object-fill" />;
}

export function ObjectView({ obj, placed, direction, scale, selected, editing, interactive, onPlace, invalid, onPointerDown, onPointerMove, onPointerUp, onClick, onSelect, onDelete, onText, onTyping }: Props) {
  const m = useMessages().edit;
  const box = placed ?? obj;
  const style: CSSProperties = { left: box.x * scale, top: box.y * scale, width: box.w * scale, height: box.h * scale };

  /** The two buttons stand outside of a small object, so that they do not cover it or each other. */
  const small = Math.min(box.w, box.h) * scale < 48;

  let body: React.ReactNode;
  if (obj.type === "text") {
    if (editing) body = <TextInput obj={obj} placed={placed!} direction={direction} scale={scale} invalid={invalid} onText={onText} onTyping={onTyping} />;
    else if (placed?.layout) body = <TextLines layout={placed.layout} width={placed.w} size={obj.size} color={obj.color} />;
  } else if (obj.type === "rect") {
    body = (
      <div
        className="size-full"
        style={
          obj.kind === "whiteout"
            ? { background: "#ffffff", boxShadow: selected ? undefined : "inset 0 0 0 1px rgba(0,0,0,0.08)" }
            : { background: HIGHLIGHT, opacity: 0.4, mixBlendMode: "multiply" }
        }
      />
    );
  } else if (obj.type === "image") {
    body = <Photo obj={obj} />;
  } else {
    body = (
      <svg className="size-full overflow-visible" viewBox={`0 0 ${obj.w} ${obj.h}`} preserveAspectRatio="none" aria-hidden="true">
        {obj.points.map((stroke, i) => (
          <polyline
            key={i}
            points={stroke.map((p) => `${p.x - obj.x},${p.y - obj.y}`).join(" ")}
            fill="none"
            stroke={obj.color}
            strokeWidth={obj.width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </svg>
    );
  }

  return (
    <div
      role="group"
      aria-label={labelOf(m, obj)}
      tabIndex={interactive ? 0 : -1}
      data-object={obj.id}
      data-selected={selected || undefined}
      className={cn(
        "absolute touch-none",
        interactive || onPlace ? "pointer-events-auto" : "pointer-events-none",
        interactive && !editing && "cursor-move",
        selected ? "outline-2 outline-primary" : interactive && "hover:outline-1 hover:outline-primary/50",
        invalid && !selected && "outline-2 outline-destructive",
        selected && "z-10",
      )}
      style={style}
      onPointerDown={interactive ? (e) => onPointerDown(e, obj, "move") : undefined}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={onPlace ?? onClick}
      onFocus={(e) => {
        if (e.target === e.currentTarget) onSelect();
      }}
    >
      {body}
      {selected && interactive && (
        <>
          <button
            type="button"
            aria-label={m.deleteItem}
            title={m.delete}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className={cn(
              "absolute -right-3 z-20 flex size-6 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-sm hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:-right-5 pointer-coarse:size-8",
              small ? "-top-6 pointer-coarse:-top-9" : "-top-3 pointer-coarse:-top-4",
            )}
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
          <span
            role="presentation"
            aria-hidden="true"
            onPointerDown={(e) => onPointerDown(e, obj, "resize")}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "absolute z-20 size-3.5 cursor-nwse-resize rounded-sm border border-primary bg-card pointer-coarse:size-6",
              small ? "-right-3 -bottom-3 pointer-coarse:-right-5 pointer-coarse:-bottom-6" : "-right-1.5 -bottom-1.5 pointer-coarse:-right-3 pointer-coarse:-bottom-3",
            )}
          />
        </>
      )}
    </div>
  );
}
