"use client";

import { memo, useEffect, useMemo, useRef, type ClipboardEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { PenLine } from "lucide-react";
import { StandardFonts } from "pdf-lib";
import { fieldTitle, innerSize, isFillable, shownValue, type ButtonWidget, type ChoiceWidget, type FieldValue, type FieldValues, type FormWidget, type PdfForm, type SignatureWidget, type TextWidget } from "@/lib/pdf/form/model";
import { FIELD_LINE_HEIGHT, PAD_X, PAD_Y, shownText } from "@/lib/pdf/form/text-field";
import type { ButtonLooks } from "@/lib/pdf/render-page";
import { isWinAnsi } from "@/lib/pdf/text-box";
import { directionOf } from "@/lib/text/bidi";
import { CSS_ENGINE_FONTS } from "@/lib/text/browser-engine";
import { cleanText, type LoadedFont } from "@/lib/text/layout";
import { useMessages } from "@/locales/context";
import { cn } from "@/lib/utils";
import type { Box, EditObj } from "./model";
import { cssFont } from "./text-lines";

/** Smallest side of the touch area of a check box, in CSS pixels. */
const TOUCH_SIZE = 28;

/** The functions must stay the same between renders: a form can have hundreds of fields. */
export interface FieldActions {
  onChange: (widget: FormWidget, value: FieldValue) => void;
  /** `size` is the size of the letters in the field, or null for a field with no letters. */
  onFocus: (element: HTMLElement, size: number | null) => void;
  onSign: (widget: SignatureWidget) => void;
  onPaste: (widget: TextWidget, field: HTMLInputElement | HTMLTextAreaElement, text: string) => void;
  /** Tab or Enter after the last field of the page (1), or Shift+Tab before the first one (-1). Returns false when no page follows. */
  onLeave: (page: number, step: 1 | -1) => boolean;
}

interface Props {
  form: PdfForm;
  page: number;
  values: FieldValues;
  scale: number;
  /** False while the file is saved, and in the modes that draw on the page: then the fields do not react. */
  active: boolean;
  /** The user draws on the page: the fields have no color, as on paper. */
  plain: boolean;
  /** Fields under a white box or a photo. */
  covered: ReadonlySet<string>;
  fonts: readonly LoadedFont[];
  looks: ReadonlyMap<string, ButtonLooks>;
  /** Fields with a character that no font can write. */
  invalid: ReadonlySet<string>;
  /** The objects of the page: a signature field with a signature on it has no label. */
  objects: readonly EditObj[];
  actions: FieldActions;
}

/** Is the middle of the object in the field? */
function holds(widget: FormWidget, { x, y, w, h }: Box): boolean {
  const [dx, dy] = [x + w / 2 - widget.x, y + h / 2 - widget.y];
  return dx >= 0 && dy >= 0 && dx <= widget.w && dy <= widget.h;
}

/** A locked field is a part of the picture of the page. pdf.js leaves out only the lists. */
function isShown(form: PdfForm, widget: FormWidget): boolean {
  return isFillable(form, widget) || (form.permissions.fill && widget.type === "choice");
}

/** The fields of a form on the current page, as inputs over the picture of the page. */
export function FieldLayer({ form, page, values, scale, active, plain, covered, fonts, looks, invalid, objects, actions }: Props) {
  const m = useMessages().edit;
  const widgets = useMemo(() => form.widgets.filter((w) => w.page === page && isShown(form, w)), [form, page]);
  const room = useMemo(() => touchRoom(widgets), [widgets]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // In Japanese and other input methods, Enter and Tab belong to the choice of the characters.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const target = e.target as HTMLElement;
    const enter = e.key === "Enter" && target instanceof HTMLInputElement;
    if (!enter && e.key !== "Tab") return;
    const step = e.key === "Tab" && e.shiftKey ? -1 : 1;
    const next = neighbor(e.currentTarget, target, step);
    if (next ? !enter : !actions.onLeave(page, step)) return; // the browser moves the focus
    e.preventDefault();
    next?.focus();
    if (next instanceof HTMLInputElement && next.type === "text") next.select();
  };

  return (
    <div role="group" aria-label={m.fields} data-fields className="pointer-events-none absolute inset-0" onKeyDown={onKeyDown}>
      {widgets.map((widget) => (
        <WidgetView
          key={widget.id}
          widget={widget}
          value={shownValue(form, values, widget.field)}
          enabled={!widget.readOnly && !covered.has(widget.id)}
          active={active && !covered.has(widget.id)}
          plain={plain || covered.has(widget.id)}
          scale={scale}
          fonts={fonts}
          looks={looks.get(widget.id)}
          room={room.get(widget.id) ?? 0}
          invalid={invalid.has(widget.field)}
          signed={widget.type === "signature" && objects.some((o) => (o.type === "path" || o.type === "image") && holds(widget, o))}
          actions={actions}
        />
      ))}
    </div>
  );
}

/** The fields of the page that the Tab key can reach. A group of radio buttons is one stop. */
export function fieldStops(layer: ParentNode): HTMLElement[] {
  const seen = new Set<string>();
  return [...layer.querySelectorAll<HTMLElement>("[data-field]:not(:disabled)")].filter((el) => {
    if (!(el instanceof HTMLInputElement) || el.type !== "radio") return true;
    if (seen.has(el.name)) return false;
    const group = layer.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(el.name)}"]`);
    if ([...group].some((r) => r.checked) && !el.checked) return false;
    seen.add(el.name);
    return true;
  });
}

function neighbor(layer: ParentNode, from: HTMLElement, step: 1 | -1): HTMLElement | undefined {
  const stops = fieldStops(layer);
  const same = (el: HTMLElement) => el === from || (el instanceof HTMLInputElement && from instanceof HTMLInputElement && el.type === "radio" && from.type === "radio" && el.name === from.name);
  return stops[stops.findIndex(same) + step];
}

/** How far the touch area of each button can grow, in points: half of the way to the nearest field. */
function touchRoom(widgets: readonly FormWidget[]): Map<string, number> {
  const room = new Map<string, number>();
  for (const a of widgets) {
    if (a.type !== "check" && a.type !== "radio") continue;
    let free = Infinity;
    for (const b of widgets) {
      if (a === b) continue;
      const dx = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
      const dy = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
      free = Math.min(free, Math.max(dx, dy, 0));
    }
    room.set(a.id, free / 2);
  }
  return room;
}

interface ViewProps<W extends FormWidget> {
  widget: W;
  value: FieldValue;
  enabled: boolean;
  active: boolean;
  plain: boolean;
  scale: number;
  fonts: readonly LoadedFont[];
  looks: ButtonLooks | undefined;
  room: number;
  invalid: boolean;
  /** There is a signature on the field. */
  signed: boolean;
  actions: FieldActions;
}

const WidgetView = memo(function WidgetView(props: ViewProps<FormWidget>) {
  const { widget, scale, active } = props;
  const { width, height } = innerSize(widget);
  // The content of a field can be turned against the page: turn a box of its own size around the center of the field.
  const style: CSSProperties = {
    left: (widget.x + (widget.w - width) / 2) * scale,
    top: (widget.y + (widget.h - height) / 2) * scale,
    width: width * scale,
    height: height * scale,
    transform: widget.turn ? `rotate(${widget.turn}deg)` : undefined,
    pointerEvents: active ? "auto" : "none",
  };
  let field: ReactNode;
  switch (widget.type) {
    case "text":
      field = <TextField {...props} widget={widget} />;
      break;
    case "check":
    case "radio":
      field = <ButtonField {...props} widget={widget} />;
      break;
    case "choice":
      field = <ChoiceField {...props} widget={widget} />;
      break;
    case "signature":
      field = <SignatureField {...props} widget={widget} />;
      break;
  }
  return (
    <div className="absolute" style={style}>
      {field}
    </div>
  );
});

// The page is white in the dark theme too, so the fields have fixed colors.
const FIELD = "absolute inset-0 m-0 size-full rounded-none border-0 bg-blue-100/70 outline-none enabled:hover:bg-blue-200/70 focus-visible:bg-white focus-visible:ring-2 focus-visible:ring-primary disabled:bg-transparent disabled:opacity-100";
const REQUIRED = "shadow-[inset_0_0_0_1px_rgb(220_38_38_/_0.55)]";
const PLAIN = "bg-transparent placeholder:text-transparent";
const INVALID = "ring-2 ring-destructive";

/** Attributes that each field has. */
function common({ widget, enabled, invalid, actions }: ViewProps<FormWidget>, size: number | null) {
  return {
    "data-field": widget.id,
    "aria-label": fieldTitle(widget),
    "aria-required": widget.required || undefined,
    "aria-invalid": invalid || undefined,
    title: widget.label || undefined,
    disabled: !enabled,
    onFocus: (e: { currentTarget: HTMLElement }) => actions.onFocus(e.currentTarget, size),
  };
}

/** The font that the saved field will have. */
const letters = ({ font }: TextWidget | ChoiceWidget, text: string): CSSProperties => (isWinAnsi(cleanText(text)) ? cssFont(font) : { fontFamily: CSS_ENGINE_FONTS });

function TextField(props: ViewProps<TextWidget>) {
  const { widget, scale, plain, fonts, invalid, actions } = props;
  const value = String(props.value);
  const { size } = shownText(widget, value, fonts);
  const cell = widget.comb ? innerSize(widget).width / widget.comb : 0;
  const shared = {
    ...common(props, size),
    value,
    dir: "auto" as const,
    placeholder: widget.hint || undefined,
    maxLength: widget.maxLength || undefined,
    autoComplete: "off",
    spellCheck: false,
    onChange: (e: { target: { value: string } }) => actions.onChange(widget, e.target.value),
    onPaste: (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => actions.onPaste(widget, e.currentTarget, e.clipboardData.getData("text")),
    className: cn(FIELD, "resize-none text-start placeholder:text-slate-500", plain ? PLAIN : widget.required && !value && REQUIRED, invalid && INVALID),
    style: {
      padding: `0 ${PAD_X * scale}px`,
      ...letters(widget, value),
      fontSize: size * scale,
      color: widget.color,
      textAlign: widget.align === "start" ? undefined : widget.align,
    } as CSSProperties,
  };
  if (widget.multiline) {
    return <textarea {...shared} style={{ ...shared.style, padding: `${PAD_Y * scale}px ${PAD_X * scale}px 0`, lineHeight: FIELD_LINE_HEIGHT, overflow: "hidden auto" }} />;
  }
  if (cell > 0) {
    // One letter in the middle of each cell: a font with equal widths (0.6 em) and space between the letters.
    const gap = cell * scale - 0.6 * size * scale;
    const rtl = directionOf(value, "ltr") === "rtl";
    // There is a space behind the last letter too. The input is wider by one space, or the browser scrolls it and cuts the first letter.
    const style = { ...shared.style, fontFamily: cssFont(StandardFonts.Courier).fontFamily, letterSpacing: gap, padding: 0, paddingInlineStart: gap / 2, width: `calc(100% + ${gap}px)`, left: rtl ? "auto" : 0, right: rtl ? 0 : "auto" };
    return (
      <span className="absolute inset-0 overflow-hidden has-focus-visible:ring-2 has-focus-visible:ring-primary">
        <input {...shared} type="text" enterKeyHint="next" style={style} className={cn(shared.className, "focus-visible:ring-0")} />
      </span>
    );
  }
  return <input {...shared} type="text" enterKeyHint="next" />;
}

function CanvasSlot({ canvas }: { canvas: HTMLCanvasElement }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.replaceChildren(canvas);
  }, [canvas]);
  return <span ref={ref} className="pointer-events-none absolute inset-0 *:block *:size-full" aria-hidden="true" />;
}

function ButtonField(props: ViewProps<ButtonWidget>) {
  const { widget, value, scale, plain, looks, room, actions } = props;
  const on = value === widget.on;
  const look = on ? looks?.on : looks?.off;
  const grow = (side: number) => -Math.max(0, Math.min(room * scale, (TOUCH_SIZE - side * scale) / 2));
  const { width, height } = innerSize(widget);
  return (
    <>
      <input
        {...common(props, null)}
        type={widget.type === "check" ? "checkbox" : "radio"}
        name={widget.type === "radio" ? `field ${widget.field}` : undefined}
        checked={on}
        onChange={(e) => actions.onChange(widget, e.target.checked ? widget.on : "")}
        className="peer absolute m-0 size-auto cursor-pointer appearance-none opacity-0"
        style={{ inset: `${grow(height)}px ${grow(width)}px`, width: "auto", height: "auto" }}
      />
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 bg-blue-100/70 peer-hover:bg-blue-200/70 peer-focus-visible:ring-2 peer-focus-visible:ring-primary",
          plain ? PLAIN : widget.required && !value && REQUIRED,
        )}
      />
      {look ? (
        <CanvasSlot canvas={look} />
      ) : (
        on && (
          <svg viewBox="0 0 10 10" className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
            {widget.type === "check" ? <path d="M2.2 5 4.2 7.4 8 2.2" fill="none" stroke="#000" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /> : <circle cx="5" cy="5" r="2" />}
          </svg>
        )
      )}
    </>
  );
}

function ChoiceField(props: ViewProps<ChoiceWidget>) {
  const { widget, scale, plain, fonts, actions } = props;
  const values = ([] as string[]).concat(props.value);
  const labelOf = (v: string) => widget.options.find((o) => o.value === v)?.label ?? v;
  const text = values.map(labelOf).join(", ");
  const size = widget.open ? widget.fontSize || 12 : shownText(widget, text, fonts).size;
  const shared = {
    ...common(props, size),
    className: cn(FIELD, plain ? PLAIN : widget.required && !text && REQUIRED),
    style: {
      padding: `0 ${PAD_X * scale}px`,
      ...letters(widget, text),
      fontSize: size * scale,
      color: widget.color,
    } as CSSProperties,
  };

  if (widget.open) {
    return (
      <select
        {...shared}
        multiple={widget.multiple}
        size={widget.multiple ? undefined : Math.max(2, widget.options.length)}
        value={widget.multiple ? values : (values[0] ?? "")}
        onChange={(e) => actions.onChange(widget, Array.from(e.target.selectedOptions, (o) => o.value))}
      >
        {widget.options.map((o, i) => (
          <option key={i} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (widget.editable) {
    const listId = `list ${widget.id}`;
    return (
      <>
        <input
          {...shared}
          type="text"
          dir="auto"
          list={listId}
          autoComplete="off"
          enterKeyHint="next"
          value={text}
          onChange={(e) => actions.onChange(widget, [widget.options.find((o) => o.label === e.target.value)?.value ?? e.target.value])}
        />
        <datalist id={listId}>
          {widget.options.map((o, i) => (
            <option key={i} value={o.label} />
          ))}
        </datalist>
      </>
    );
  }
  const known = widget.options.some((o) => o.value === (values[0] ?? ""));
  return (
    <select {...shared} value={values[0] ?? ""} onChange={(e) => actions.onChange(widget, e.target.value ? [e.target.value] : [])}>
      {!known && <option value={values[0] ?? ""}>{values[0] ?? ""}</option>}
      {widget.options.map((o, i) => (
        <option key={i} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function SignatureField(props: ViewProps<SignatureWidget>) {
  const m = useMessages().edit;
  const { widget, scale, plain, signed, actions } = props;
  return (
    <button
      {...common(props, null)}
      type="button"
      onClick={() => actions.onSign(widget)}
      className={cn(FIELD, "flex cursor-pointer items-center justify-center gap-1 overflow-hidden text-xs font-medium text-slate-600", plain && PLAIN)}
      aria-label={`${m.signature}: ${fieldTitle(widget)}`}
    >
      {!signed && <PenLine className="size-3.5 shrink-0" aria-hidden="true" />}
      {!signed && widget.w * scale > 90 && <span className="truncate">{m.signature}</span>}
    </button>
  );
}
