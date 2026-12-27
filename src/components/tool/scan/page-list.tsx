"use client";

import { DndContext, type DndContextProps, KeyboardSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, Loader2, RotateCw, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMessages } from "@/locales/context";
import { format } from "@/locales/format";
import type { ScanText } from "@/locales/types";
import { IconBtn, PagePointerSensor } from "../page-grid";
import { problemText } from "./problem";
import { needsLook, openEditor, orderPages, type Page, removePage, tryAgain, turnPage } from "./session";

interface Props {
  pages: readonly Page[];
  /** Number of the PDF page for each photo: two cards have the same one. */
  numbers: readonly (number | undefined)[];
  disabled: boolean;
  t: ScanText;
}

/** The finished pages. A click opens a page, a drag moves it. */
export function PageList({ pages, numbers, disabled, t }: Props) {
  const sensors = useSensors(
    useSensor(PagePointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const index = (id: unknown) => pages.findIndex((page) => page.id === id);
    orderPages(arrayMove([...pages], index(active.id), index(over.id)));
  };
  // For a screen reader. The texts of the library are only in English.
  const place = (text: string, id?: unknown) => {
    const index = pages.findIndex((page) => page.id === id);
    return index < 0 ? undefined : format(text, { i: index + 1, total: pages.length });
  };
  const accessibility: DndContextProps["accessibility"] = {
    screenReaderInstructions: { draggable: t.moveHelp },
    announcements: {
      onDragStart: ({ active }) => place(t.movePlace, active.id),
      onDragOver: ({ over }) => place(t.movePlace, over?.id),
      onDragEnd: ({ over }) => place(t.moveDone, over?.id),
      onDragCancel: () => t.moveCanceled,
    },
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd} accessibility={accessibility}>
      <SortableContext items={pages.map((page) => page.id)} strategy={rectSortingStrategy}>
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {pages.map((page, index) => (
            <Tile key={page.id} page={page} position={index + 1} number={numbers[index]} disabled={disabled} t={t} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function Tile({ page, position, number, disabled, t }: { page: Page; position: number; number: number | undefined; disabled: boolean; t: ScanText }) {
  const m = useMessages();
  const { id, photo, preview, error, source } = page;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  // The keyboard moves the page from its handle. The mouse and a finger can take the page anywhere.
  const { onKeyDown, ...pointer } = listeners ?? {};
  const mark = error ? null : needsLook(page) ? t.markCheck : photo && source === "full" ? t.markFullPhoto : null;

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...pointer}
      className={cn(
        "relative flex cursor-grab touch-pan-y touch-pinch-zoom flex-col rounded-xl border bg-card p-1.5 select-none [-webkit-touch-callout:none] pointer-fine:touch-none",
        isDragging && "z-10 shadow-xl ring-2 ring-primary/50",
        error && "border-destructive/50",
      )}
    >
      <button
        type="button"
        id={`scan-${id}`}
        disabled={disabled || !(photo || error)}
        aria-label={error ? undefined : [format(t.openPage, { page: position }), mark].filter(Boolean).join(". ")}
        onClick={() => (error ? tryAgain(id) : openEditor(id))}
        className="relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-md bg-muted/60 p-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {error ? (
          <span className="flex max-h-full flex-col items-center gap-2 text-center text-xs">
            <span className="min-h-0 overflow-hidden text-destructive">{problemText(error, t, m)}</span>
            <span className="flex shrink-0 items-center gap-1 rounded-md border bg-card px-2 py-1.5 font-semibold">
              <RotateCw className="size-3.5" aria-hidden="true" />
              {m.errorPage.retry}
            </span>
          </span>
        ) : preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="" draggable={false} className="max-h-full max-w-full object-contain shadow-sm" />
        ) : (
          <span className="flex flex-col items-center gap-2 px-1 text-center text-xs text-muted-foreground">
            <Loader2 className="size-6 animate-spin" aria-hidden="true" />
            {t.looking}
          </span>
        )}
        {mark && (
          <span
            className={cn(
              "absolute inset-x-1.5 bottom-1.5 rounded-md px-1.5 py-1 text-xs font-semibold shadow-sm",
              needsLook(page) ? "bg-warning text-warning-foreground" : "bg-background/90 text-muted-foreground",
            )}
          >
            {mark}
          </span>
        )}
      </button>
      <span className="mt-1.5 flex items-center justify-between gap-1">
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          aria-roledescription={undefined} // "sortable", only in English
          onKeyDown={onKeyDown as React.KeyboardEventHandler | undefined}
          aria-label={format(t.movePage, { page: position })}
          disabled={disabled}
          className="cursor-grab rounded p-1.5 text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <GripVertical className="size-4" />
        </button>
        <span className="me-auto text-xs font-semibold">{number}</span>
        {!disabled && (
          <span className="flex gap-1">
            {photo && (
              <IconBtn label={format(m.toolShell.pageGrid.rotateRight, { page: position })} onClick={() => turnPage(id)}>
                <RotateCw className="size-4" />
              </IconBtn>
            )}
            <IconBtn label={format(m.toolShell.pageGrid.delete, { page: position })} onClick={() => removePage(id)} danger>
              <Trash2 className="size-4" />
            </IconBtn>
          </span>
        )}
      </span>
    </li>
  );
}
