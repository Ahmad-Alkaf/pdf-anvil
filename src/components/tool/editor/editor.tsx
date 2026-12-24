"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import type { OpenedPdf } from "@/hooks/use-pdf-form";
import type { RunProgress } from "@/hooks/use-tool-runner";
import { Button } from "@/components/ui/button";
import { PointerText } from "@/components/ui/pointer-text";
import type { Point } from "@/lib/pdf/edit";
import { changedFields, fieldTitle, isFillable, shownValue, typedTexts, type FieldValue, type FormWidget, type SignatureWidget } from "@/lib/pdf/form/model";
import type { SaveJob } from "@/lib/pdf/form/save";
import { fitsField } from "@/lib/pdf/form/text-field";
import { isStandard, isWinAnsi } from "@/lib/pdf/text-box";
import { cleanText } from "@/lib/text/layout";
import type { ButtonLooks } from "@/lib/pdf/render-page";
import { useLocale } from "@/locales/context";
import { format, plural } from "@/locales/format";
import type { ToolPage } from "@/locales/types";
import { cn } from "@/lib/utils";
import { ActionBar } from "../action-bar";
import { ErrorBanner } from "../error-banner";
import { coveredFields, coverOf, hides, isCover, isCut } from "./covers";
import { FieldLayer, fieldStops, type FieldActions } from "./field-layer";
import { DRAG_MODES, fitPath, markPath, moveObject, newId, pathBounds, toEditOps, type Box, type EditObj, type ImageObj, type MarkShape, type Mode, type PathObj, type TextObj, type Work } from "./model";
import { formNotices, Notice, Places, type Problem } from "./notices";
import { ObjectView } from "./object-view";
import { PageCanvas } from "./page-canvas";
import { PageStrip } from "./page-strip";
import { remember, type Session } from "./session";
import { SIGNATURE_LINE, SignatureDialog, type Signature } from "./signature-dialog";
import { needsSignature, startMode, statusLine } from "./start";
import { placeText } from "./text-place";
import { SignatureIcon, Toolbar, type PenStyle, type TextStyle } from "./toolbar";
import { missingIn, useFonts } from "./use-fonts";
import { usePagePointer } from "./use-page-pointer";
import { useViewport } from "./use-viewport";
import { useWork, withNewObject, withObject } from "./use-work";

const SIGNATURE_WIDTH = 170;
const MARK_SIZE = 12;
const NO_LOOKS: ReadonlyMap<string, ButtonLooks> = new Map();
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** A save that did not end well. */
export interface Failure {
  message: string;
  /** The fields that the user must look at. */
  widgets: readonly FormWidget[];
}

interface Props {
  tool: ToolPage;
  session: Session;
  opened: OpenedPdf;
  busy: boolean;
  progress: RunProgress;
  /** The last save, with the work of then: after a change it says nothing any more. */
  failure: (Failure & { of: Work; lock: boolean }) | null;
  onDismiss: () => void;
  onSave: (work: Omit<SaveJob, "bytes">) => void;
  /** After a failure: the file is ready, but a value in it is not correct. */
  onSaveAnyway?: () => void;
  onReset: () => void;
}

/** Today in the date format of the language, for the region of the browser when it has the same language. */
function today(locale: string): string {
  const region = navigator.languages.find((l) => l.split("-")[0] === locale);
  return new Intl.DateTimeFormat(region ?? locale, { dateStyle: "medium" }).format(new Date());
}

const placeOfField = (widget: FormWidget): Problem => ({ obj: null, widget, page: widget.page, name: fieldTitle(widget) });
const valueText = (value: FieldValue) => ([] as string[]).concat(value).join("\n");

export function Editor({ tool, session, opened: { doc, sizes, form }, busy, progress, failure, onDismiss, onSave, onSaveAnyway, onReset }: Props) {
  const { locale, meta, messages } = useLocale();
  const m = messages.edit;
  const fillable = useMemo(() => form.widgets.filter((w) => isFillable(form, w)), [form]);

  const { history } = session;
  const { work, canUndo, canRedo } = useWork(history);
  const { objects, values } = work;
  const [current, setCurrent] = useState(session.page ?? (tool.kind === "fill" ? (fillable[0]?.page ?? 0) : 0));
  const [mode, setMode] = useState<Mode>(() => startMode(tool, form));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  /** A new text box with no letter yet. It is not a part of the work: Undo and Save do not see it. */
  const [draft, setDraft] = useState<TextObj | null>(null);
  const [textStyle, setTextStyle] = useState<TextStyle>({ font: "Helvetica", size: 12, color: "#000000" });
  const [pen, setPen] = useState<PenStyle>({ width: 2, color: "#1d4ed8" });
  const [markShape, setMarkShape] = useState<MarkShape>("check");
  const [lock, setLock] = useState(session.lock);
  const [looks, setLooks] = useState(NO_LOOKS);
  const [signature, setSignature] = useState(session.signature);
  /** The last paste had more letters than its field takes: how many the field takes. */
  const [cut, setCut] = useState<number | null>(null);
  /** The signature window is open, for a signature field or for the page. */
  const [signing, setSigning] = useState<{ field: SignatureWidget | null } | null>(null);

  const root = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const wasSelected = useRef(false);
  const wasDragged = useRef(false);
  /** What to focus after the page changed: the id of a field or an object, or the first (1) or last (-1) field. */
  const nextFocus = useRef<string | 1 | -1 | null>(null);

  /** Only for the work that the user tried to save. */
  const failed = failure && failure.of === work && failure.lock === lock ? failure : null;
  const failureBox = useRef<HTMLDivElement>(null);
  // On a phone the bar with the button covers the place of the message.
  const hasFailed = failed !== null;
  useEffect(() => {
    if (hasFailed) failureBox.current?.scrollIntoView({ block: "center" });
  }, [hasFailed]);

  const page = sizes[current];
  const viewport = useViewport(page);
  const { scroller, scale, typeIn } = viewport;
  const ready = scale > 0 && !busy;
  const canWrite = form.permissions.modify;

  /** The element with the focus goes away: the keys of the editor still work after that. */
  const focusRoot = () => root.current?.focus({ preventScroll: true });

  // A browser takes the focus away from a button that turns off (Undo after the last step).
  useLayoutEffect(() => {
    if (document.activeElement?.matches("button:disabled") && root.current?.contains(document.activeElement)) focusRoot();
  }, [canUndo, canRedo]);

  useEffect(() => remember(session, { initial: form.initial, page: current, lock, signature }), [session, form, current, lock, signature]);

  // Show the toolbar and the page, and not the title of the tool.
  useEffect(() => {
    root.current?.scrollIntoView({ block: "start" });
  }, []);

  // ---- texts and their fonts -----------------------------------------------

  const fieldTexts = useMemo(() => typedTexts(form, values), [form, values]);
  /** The texts that no standard font draws. A locked field must fit on the page, so the old values count too then. */
  const texts = useMemo(() => {
    const inFields = lock ? form.widgets.flatMap((w) => (w.type === "text" || w.type === "choice" ? [valueText(shownValue(form, values, w.field))] : [])) : [...fieldTexts.values()];
    return [...objects.flatMap((o) => (o.type === "text" && !isStandard(o.text, o.direction) ? [o.text] : [])), ...inFields.filter((text) => !isWinAnsi(cleanText(text)))];
  }, [objects, fieldTexts, lock, form, values]);
  const { fonts, status: fontStatus, retry } = useFonts(texts);
  const placeOf = (obj: TextObj) => placeText(obj, { pageWidth: sizes[obj.page].width, fonts });
  const boxOf = (obj: EditObj): Box => (obj.type === "text" ? placeOf(obj) : obj);

  /** Texts with a character that no font can write. */
  const problems = useMemo(() => {
    // `fonts` is a dependency: missingIn reads the loaded fonts.
    if (fonts.length === 0) return [];
    const inObjects = objects.flatMap((o) => (o.type === "text" && missingIn(o.text).length > 0 ? [{ obj: o as TextObj | null, widget: null as FormWidget | null, page: o.page, name: format(m.textBox, { text: o.text.slice(0, 24) }), text: o.text }] : []));
    const inFields = [...fieldTexts].flatMap(([field, text]) => {
      const widget = missingIn(text).length > 0 && form.widgets.find((w) => w.field === field);
      return widget ? [{ ...placeOfField(widget), text }] : [];
    });
    return [...inObjects, ...inFields];
  }, [objects, fieldTexts, fonts, form, m]);
  const invalidFields = useMemo(() => new Set(problems.flatMap((p) => (p.widget ? [p.widget.field] : []))), [problems]);

  /** Fields that are too small for their value: those that the user typed, and all of them before the lock. */
  const tooLong = useMemo(() => {
    const found = new Map<string, Problem>();
    for (const w of form.widgets) {
      if (found.has(w.field) || invalidFields.has(w.field) || !(lock ? !hides(objects, w) : fieldTexts.has(w.field))) continue;
      if (!fitsField(w, shownValue(form, values, w.field), fonts)) found.set(w.field, placeOfField(w));
    }
    return [...found.values()];
  }, [fieldTexts, invalidFields, form, fonts, lock, objects, values]);

  // ---- selection and pages -------------------------------------------------

  const stopEditing = useCallback(() => {
    setDraft(null);
    setEditingId(null);
    // A box with no text left goes away. This joins the Undo step of the typing.
    history.current().objects.forEach((o) => {
      if (o.type === "text" && !o.text.trim()) history.change((work) => ({ ...work, objects: work.objects.filter((other) => other.id !== o.id) }));
    });
  }, [history]);

  const select = useCallback(
    (id: string | null) => {
      stopEditing();
      setSelectedId(id);
    },
    [stopEditing],
  );

  const goTo = useCallback(
    (to: number) => {
      select(null);
      setCurrent(to);
    },
    [select],
  );

  const focusOn = useCallback((target: string | 1 | -1) => {
    if (!overlay.current) return;
    const stops = fieldStops(overlay.current);
    const stop = typeof target === "string" ? (stops.find((el) => el.dataset.field === target) ?? overlay.current.querySelector<HTMLElement>(`[data-object="${target}"]`)) : stops.at(target > 0 ? 0 : -1);
    stop?.focus();
  }, []);

  useLayoutEffect(() => {
    if (nextFocus.current === null) return;
    focusOn(nextFocus.current);
    nextFocus.current = null;
  }, [current, focusOn]);

  const startEditing = (id: string) => {
    history.begin();
    setSelectedId(id);
    setEditingId(id);
  };

  const showProblem = (problem: Problem) => {
    goTo(problem.page);
    if (problem.obj) {
      setMode("select");
      startEditing(problem.obj.id);
      return;
    }
    if (DRAG_MODES.has(mode)) setMode("select");
    // A field under a white box or a photo is off: the user can move or delete what is on it.
    const cover = coverOf(problem.widget!, objects);
    if (cover) {
      setMode("select");
      setSelectedId(cover.id);
    }
    const { id } = cover ?? problem.widget!;
    if (problem.page === current) focusOn(id);
    else nextFocus.current = id;
  };

  const pageObjects = [...objects.filter((o) => o.page === current), ...(draft?.page === current ? [draft] : [])];
  const selected = pageObjects.find((o) => o.id === selectedId) ?? null;

  // ---- fields --------------------------------------------------------------

  const ownFields = useMemo(() => {
    const ids = fillable.filter((w) => w.page === current).map((w) => w.id);
    return ids.length > 0 ? new Set(ids) : null;
  }, [fillable, current]);

  const covered = useMemo(() => coveredFields(form.widgets, objects), [form, objects]);
  const { begin, change, commit } = history;
  /** The scale changes with each zoom, and the fields must not get new functions then. */
  const latestTypeIn = useRef(typeIn);
  useLayoutEffect(() => {
    latestTypeIn.current = typeIn;
  }, [typeIn]);

  const fieldActions = useMemo<FieldActions>(
    () => ({
      onChange: (widget, value) => {
        setCut(null);
        (widget.type === "text" ? change : commit)((work) => ({ ...work, values: new Map(work.values).set(widget.field, value) }));
      },
      // The message stays until the next change of a field. The paste itself is a change, and it comes after this event.
      onPaste: (widget, field, text) => {
        if (isCut(field, text)) setTimeout(() => setCut(widget.maxLength));
      },
      onFocus: (element, size) => {
        select(null);
        begin();
        latestTypeIn.current(element, size ?? Infinity);
      },
      onSign: (widget) => setSigning({ field: widget }),
      onLeave: (from, step) => {
        const pages = fillable.map((w) => w.page).filter((p) => (step > 0 ? p > from : p < from));
        if (pages.length === 0) return false;
        nextFocus.current = step;
        goTo(step > 0 ? Math.min(...pages) : Math.max(...pages));
        return true;
      },
    }),
    [fillable, change, commit, begin, select, goTo],
  );

  // ---- new objects ---------------------------------------------------------

  const toPoints = (e: { clientX: number; clientY: number }): Point => {
    const rect = overlay.current!.getBoundingClientRect();
    return { x: Math.min(page.width, Math.max(0, (e.clientX - rect.left) / scale)), y: Math.min(page.height, Math.max(0, (e.clientY - rect.top) / scale)) };
  };

  const add = (obj: EditObj) => {
    commit(withNewObject(obj));
    select(obj.id);
  };

  /** A text box whose first line has its middle at the click. */
  const newText = (at: Point, text: string): TextObj => {
    const { size } = textStyle;
    return { id: newId(), type: "text", page: current, x: at.x, y: Math.min(page.height - size * 1.5, Math.max(0, at.y - size * 0.51)), w: 0, h: 0, anchor: at.x, text, direction: meta.dir, ...textStyle };
  };

  /** Put a new object of the mode at a point. */
  const placeAt = (kind: Mode, at: Point) => {
    if (kind === "text") {
      stopEditing();
      const obj = newText(at, "");
      setDraft(obj);
      setSelectedId(obj.id);
      setEditingId(obj.id);
    } else if (kind === "date") {
      add(newText(at, today(locale)));
      setMode("select");
    } else if (kind === "check") {
      // Not selected: the next click puts the next mark.
      const path = markPath(markShape, at, MARK_SIZE);
      commit(withNewObject({ id: newId(), type: "path", page: current, color: textStyle.color, mark: true, ...path, ...pathBounds(path.points, path.width) }));
      select(null);
    }
  };

  const onText = (id: string, text: string) => {
    if (draft?.id === id) {
      commit(withNewObject({ ...draft, text }));
      begin(true); // the letters that follow join this Undo step
      setDraft(null);
      return;
    }
    change(withObject(id, (o) => (o.type === "text" ? { ...o, text } : o)));
  };

  const addImage = async (image: File) => {
    const mime = image.type === "image/png" || image.name.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    const data = new Uint8Array(await image.arrayBuffer());
    let ratio = 0.5;
    let natural = 200;
    try {
      const bitmap = await createImageBitmap(image);
      ratio = bitmap.height / bitmap.width;
      natural = bitmap.width;
      bitmap.close();
    } catch {
      // Keep the normal box. The save tells when the file is not an image.
    }
    const w = Math.min(natural, page.width * 0.4);
    const obj: ImageObj = { id: newId(), type: "image", page: current, x: 0, y: 0, w, h: w * ratio, data, mime };
    add(centered(obj));
    setMode("select");
  };

  /** The object in the middle of the part of the page that the user sees. */
  const centered = <T extends EditObj>(obj: T): T => {
    const middle = viewport.visibleMiddle(overlay.current!);
    return moveObject(obj, obj, middle.x - obj.w / 2 - obj.x, middle.y - obj.h / 2 - obj.y, page);
  };

  const insertSignature = (drawn: Signature) => {
    const field = signing?.field ?? null;
    setSignature(drawn);
    setSigning(null);
    const from = pathBounds(drawn.points, SIGNATURE_LINE);
    const { points, factor } = fitPath(drawn.points, from, field ?? { x: 0, y: 0, w: SIGNATURE_WIDTH, h: (SIGNATURE_WIDTH * from.h) / from.w });
    const width = Math.max(0.8, SIGNATURE_LINE * factor);
    const obj: PathObj = { id: newId(), type: "path", page: current, points, color: drawn.color, width, ...pathBounds(points, width) };
    add(field ? obj : centered(obj));
    setMode("select");
  };

  const pickMode = (next: Mode, byKeyboard: boolean) => {
    select(null);
    if (next === "image") {
      imageInput.current?.click();
      return;
    }
    setMode(next);
    // With the keyboard there is no click on the page: start in the middle. The arrow keys move the object.
    if (byKeyboard && overlay.current) placeAt(next, viewport.visibleMiddle(overlay.current));
  };

  const { stroke, pageHandlers, objectHandlers } = usePagePointer({ mode, enabled: ready && canWrite, current, page, scale, pen, history, toPoints, boxOf, onSelect: select });

  const onPageClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (!ready || e.target !== e.currentTarget || DRAG_MODES.has(mode)) return;
    if (mode === "select" || !canWrite) select(null);
    else placeAt(mode, toPoints(e));
  };

  /** In the modes that put something on the page, a click on a white box or a photo puts it there. */
  const isSurface = (o: EditObj) => ready && !DRAG_MODES.has(mode) && mode !== "select" && isCover(o);
  const isInteractive = (o: EditObj) => ready && (mode === "select" || (!DRAG_MODES.has(mode) && (o.type === "text" || (o.type === "path" && Boolean(o.mark)))));

  // ---- keyboard ------------------------------------------------------------

  const remove = (id: string) => {
    commit((work) => ({ ...work, objects: work.objects.filter((o) => o.id !== id) }));
    select(null);
    focusRoot();
  };
  const undo = () => {
    select(null);
    setCut(null);
    history.undo();
  };
  const redo = () => {
    select(null);
    setCut(null);
    history.redo();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    // Keys of an input method (Japanese and others) choose characters.
    if (e.nativeEvent.isComposing || e.keyCode === 229 || busy) return;
    const target = e.target as HTMLElement;
    if (e.key === "Escape") {
      if (editingId) stopEditing();
      else if (selectedId) select(null);
      else setMode("select");
      focusRoot();
      return;
    }
    const typing = target.matches("textarea, input:not([type=checkbox], [type=radio], [type=color])");
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !typing && (key === "z" || key === "y")) {
      if (key === "y" || e.shiftKey) redo();
      else undo();
      e.preventDefault();
      return;
    }
    if (!selected || editingId || target.matches("input, select, textarea")) return;
    if (e.key === "Delete" || e.key === "Backspace") remove(selected.id);
    else if (e.key in ARROWS) {
      const step = e.shiftKey ? 10 : 1;
      const [dx, dy] = ARROWS[e.key];
      commit(withObject(selected.id, (o) => moveObject(o, boxOf(o), dx * step, dy * step, page)));
    } else if (e.key === "Enter" && selected.type === "text" && target.dataset.object) startEditing(selected.id);
    else return;
    e.preventDefault();
  };

  // ---- render --------------------------------------------------------------

  const counts = new Map<number, number>();
  for (const o of objects) counts.set(o.page, (counts.get(o.page) ?? 0) + 1);
  const filled = changedFields(form, values).length;
  const selectedText = selected?.type === "text" ? selected : null;
  const selectedPath = selected?.type === "path" ? selected : null;
  const canLock = canWrite && form.widgets.length > 0;
  const summary = [
    filled > 0 && format(m.filled, { fields: plural(m.fieldCount, filled) }),
    objects.length > 0 && format(m.summary, { items: plural(messages.common.itemCount, objects.length), pages: plural(messages.common.pageCount, counts.size) }),
  ].filter(Boolean);

  const missing = format(m.missing, { chars: [...new Set(problems.flatMap((p) => missingIn(p.text)))].join(" ") });
  const cannotLock = lock && tooLong.length > 0;
  const cannotLockText = messages.errors[tooLong.every((p) => covered.has(p.widget!.id)) ? "field-covered" : "field-too-long"];
  const cutHint = cut !== null && format(m.cut, { n: cut });
  let saveHint = summary.length > 0 ? summary.join(" · ") : canWrite ? m.addSomething : m.fillFirst;
  // Why the button is off, or what to know before the save. On a phone the bar with the button covers the notices.
  if (problems.length > 0) saveHint = missing;
  else if (cannotLock) saveHint = cannotLockText;
  else if (fontStatus !== "ready") saveHint = fontStatus === "loading" ? m.loadingFont : m.fontFailed;
  else if (cutHint) saveHint = cutHint;
  else if (tooLong.length > 0) saveHint = m.tooLong;

  const changeText = (style: Partial<TextStyle>) => {
    setTextStyle((s) => ({ ...s, ...style }));
    if (!selectedText) return;
    if (draft?.id === selectedText.id) setDraft({ ...draft, ...style });
    else commit(withObject(selectedText.id, (o) => ({ ...o, ...style }) as EditObj));
  };
  const changePen = (style: Partial<PenStyle>) => {
    if (!selectedPath?.mark) setPen((s) => ({ ...s, ...style }));
    if (selectedPath) commit(withObject(selectedPath.id, (o) => ({ ...o, ...style }) as EditObj));
  };

  const status = statusLine(messages, tool, form, mode, objects);
  const openSignature = () => {
    select(null);
    setSigning({ field: null });
  };

  return (
    <div ref={root} tabIndex={-1} className="scroll-mt-20 space-y-4 outline-none" onKeyDown={onKeyDown}>
      {/* While the file is saved, nothing here takes a click or a key: what the user types then would not be in the file. */}
      <div inert={busy} className="space-y-4">
        {formNotices(m, form).map((text) => (
          <Notice key={text} tone="warning">
            {text}
          </Notice>
        ))}

        <Toolbar
          mode={mode}
          enabled={ready}
          canWrite={canWrite}
          onMode={pickMode}
          onSignature={openSignature}
          text={mode === "text" || selectedText ? { ...(selectedText ?? textStyle), automaticFont: Boolean(selectedText?.text && placeOf(selectedText).layout?.standard === null), onChange: changeText } : null}
          pen={mode === "draw" || selectedPath ? { ...(selectedPath ?? pen), onChange: changePen } : null}
          mark={mode === "check" ? { shape: markShape, onChange: setMarkShape } : null}
          history={{ canUndo, canRedo, undo, redo }}
          zoom={viewport.zoom}
          page={{ current, count: sizes.length, onChange: goTo }}
        />
        <input
          ref={imageInput}
          type="file"
          accept="image/png,image/jpeg,.png,.jpg,.jpeg"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const image = e.target.files?.[0];
            e.target.value = "";
            if (image) void addImage(image);
          }}
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-sm text-muted-foreground" role="status">
            {cutHint || (status.mouse === status.touch ? status.mouse : <PointerText {...status} />)}
          </p>
          {needsSignature(tool, form, objects) && (
            <Button variant="outline" size="sm" onClick={openSignature} disabled={!ready}>
              <SignatureIcon className="size-4" aria-hidden="true" />
              {m.signature}
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:flex-row">
          <PageStrip doc={doc} pageCount={sizes.length} current={current} counts={counts} onPick={goTo} />
          {/* The page has the same left and right side in each language. */}
          <div ref={scroller} dir="ltr" className="relative min-w-0 flex-1 overflow-auto rounded-xl border bg-muted/60 p-2 sm:p-4 sm:pointer-fine:max-h-[75vh] sm:pointer-fine:[scrollbar-gutter:stable]">
            {scale > 0 && (
              <div className="relative mx-auto bg-white shadow-md ring-1 ring-black/10" style={{ width: page.width * scale, height: page.height * scale }}>
                <PageCanvas doc={doc} pageNumber={current + 1} scale={scale} width={page.width * scale} height={page.height * scale} ownFields={ownFields} onButtons={setLooks} />
                <div
                  ref={overlay}
                  className={cn("absolute inset-0 select-none", DRAG_MODES.has(mode) ? "cursor-crosshair touch-none" : "touch-manipulation", mode === "text" && "cursor-text", (mode === "check" || mode === "date") && "cursor-copy")}
                  {...pageHandlers}
                  onPointerCancel={pageHandlers.onPointerUp}
                  onClick={onPageClick}
                >
                  {form.widgets.length > 0 && (
                    <FieldLayer key={current} form={form} page={current} values={values} scale={scale} active={ready && !DRAG_MODES.has(mode)} plain={DRAG_MODES.has(mode)} covered={covered} fonts={fonts} looks={looks} invalid={invalidFields} objects={pageObjects} actions={fieldActions} />
                  )}
                  {pageObjects.map((o) => (
                    <ObjectView
                      key={o.id}
                      obj={o}
                      placed={o.type === "text" ? placeOf(o) : null}
                      scale={scale}
                      selected={o.id === selectedId}
                      editing={o.id === editingId}
                      interactive={isInteractive(o)}
                      onPlace={isSurface(o) ? (e) => placeAt(mode, toPoints(e)) : null}
                      invalid={problems.some((p) => p.obj?.id === o.id)}
                      onPointerDown={(e, obj, kind) => {
                        wasSelected.current = selectedId === obj.id;
                        objectHandlers.onPointerDown(e, obj, kind);
                        if (kind === "move") e.currentTarget.focus({ preventScroll: true });
                        if (!wasSelected.current) select(obj.id);
                      }}
                      onPointerMove={objectHandlers.onPointerMove}
                      onPointerUp={(e) => {
                        wasDragged.current = objectHandlers.onPointerUp(e);
                      }}
                      onClick={() => {
                        // The first click selects a text box, the next one opens it.
                        if (o.type === "text" && editingId !== o.id && !wasDragged.current && (wasSelected.current || mode === "text")) startEditing(o.id);
                      }}
                      onSelect={() => {
                        if (selectedId !== o.id) select(o.id);
                      }}
                      onDelete={() => remove(o.id)}
                      onText={(text) => onText(o.id, text)}
                      onTyping={(element) => typeIn(element, o.type === "text" ? o.size : Infinity)}
                    />
                  ))}
                  {stroke && (
                    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${page.width} ${page.height}`} aria-hidden="true">
                      <polyline points={stroke.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={pen.color} strokeWidth={pen.width} strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {problems.length > 0 && (
          <Notice tone="warning">
            <p>
              {missing} {m.missingFix}
            </p>
            <Places problems={problems} onShow={showProblem} />
          </Notice>
        )}
        {tooLong.length > 0 && (
          <Notice tone="warning">
            <p>{cannotLock ? cannotLockText : m.tooLong}</p>
            <Places problems={tooLong} onShow={showProblem} />
          </Notice>
        )}
        {fontStatus === "failed" && (
          <Notice tone="warning">
            <p>{m.fontFailed}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={retry}>
              {m.retry}
            </Button>
          </Notice>
        )}

        {canLock && (
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-3 text-sm">
            <input type="checkbox" checked={lock} disabled={busy} onChange={(e) => setLock(e.target.checked)} className="mt-0.5 size-4 accent-primary" />
            <span>
              <span className="font-medium">{m.lock}</span>
              <span className="block text-muted-foreground">{m.lockHint}</span>
            </span>
          </label>
        )}
        {failed && (
          <div ref={failureBox}>
            <ErrorBanner message={failed.message} onDismiss={onDismiss}>
              {failed.widgets.length > 0 && <Places problems={failed.widgets.map(placeOfField)} onShow={showProblem} />}
              {onSaveAnyway && (
                <Button variant="outline" size="sm" className="mt-3" onClick={onSaveAnyway}>
                  {m.saveAnyway}
                </Button>
              )}
            </ErrorBanner>
          </div>
        )}
      </div>
      <ActionBar
        label={tool.actionLabel}
        onRun={() => {
          stopEditing();
          onSave({ form, values, lock, edits: toEditOps(history.current().objects, sizes, boxOf) });
        }}
        onReset={onReset}
        disabled={!ready || fontStatus !== "ready" || problems.length > 0 || cannotLock || (summary.length === 0 && !lock)}
        busy={busy}
        progress={progress}
        hint={saveHint}
      />
      {signing && <SignatureDialog initial={signature} color={pen.color} onInsert={insertSignature} onClose={() => setSigning(null)} />}
    </div>
  );
}
