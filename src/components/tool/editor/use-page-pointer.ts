"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { Point } from "@/lib/pdf/edit";
import type { PageSize } from "@/lib/pdf/render-page";
import { moveObject, newId, pathBounds, resizeObject, type Box, type EditObj, type Mode, type PathObj, type RectObj } from "./model";
import type { DragKind } from "./object-view";
import type { PenStyle } from "./toolbar";
import { withNewObject, withObject, type WorkHistory } from "./use-work";

type Gesture =
  | { kind: DragKind; from: EditObj; box: Box; px: number; py: number }
  | { kind: "rect"; id: string; start: Point }
  | { kind: "draw"; points: Point[] };

/** Strokes that start within this time join the previous stroke into one object (a signature). */
const STROKE_JOIN_MS = 1500;
/** A finger moves a little during a tap. In CSS pixels. */
const DRAG_START = 3;

interface Options {
  mode: Mode;
  /** False while the file is saved. */
  enabled: boolean;
  current: number;
  page: PageSize;
  scale: number;
  pen: PenStyle;
  history: WorkHistory;
  toPoints: (e: { clientX: number; clientY: number }) => Point;
  boxOf: (obj: EditObj) => Box;
  onSelect: (id: string | null) => void;
}

/** Drawing on the page with a drag, and moving and resizing objects. */
export function usePagePointer({ mode, enabled, current, page, scale, pen, history, toPoints, boxOf, onSelect }: Options) {
  const gesture = useRef<Gesture | null>(null);
  const lastStrokeEnd = useRef(-Infinity);
  /** The stroke that the user draws now. */
  const [stroke, setStroke] = useState<readonly Point[] | null>(null);

  const release = (e: ReactPointerEvent<HTMLElement>) => {
    gesture.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const addStroke = (points: Point[]) => {
    const now = performance.now();
    const last = history.current().objects.at(-1);
    const join = last?.type === "path" && !last.mark && last.page === current && last.color === pen.color && last.width === pen.width && now - lastStrokeEnd.current < STROKE_JOIN_MS;
    lastStrokeEnd.current = now;
    if (join) {
      const strokes = [...last.points, points];
      history.commit(withObject(last.id, () => ({ ...last, points: strokes, ...pathBounds(strokes, pen.width) })));
      onSelect(last.id);
      return;
    }
    const obj: PathObj = { id: newId(), type: "path", page: current, points: [points], ...pen, ...pathBounds([points], pen.width) };
    history.commit(withNewObject(obj));
    onSelect(obj.id);
  };

  const pageHandlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0 || gesture.current) return;
      if (mode !== "whiteout" && mode !== "highlight" && mode !== "draw") return;
      const at = toPoints(e);
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      if (mode === "draw") {
        onSelect(null);
        gesture.current = { kind: "draw", points: [at] };
        setStroke([at]);
        return;
      }
      const obj: RectObj = { id: newId(), type: "rect", page: current, x: at.x, y: at.y, w: 0, h: 0, kind: mode };
      history.begin();
      history.change(withNewObject(obj));
      onSelect(obj.id);
      gesture.current = { kind: "rect", id: obj.id, start: at };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g?.kind === "rect") {
        const at = toPoints(e);
        const { x, y } = g.start;
        history.change(withObject(g.id, (o) => ({ ...o, x: Math.min(x, at.x), y: Math.min(y, at.y), w: Math.abs(at.x - x), h: Math.abs(at.y - y) })));
      } else if (g?.kind === "draw") {
        g.points.push(toPoints(e));
        setStroke([...g.points]);
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g?.kind === "rect") {
        // A click without a drag gives a box of a normal size.
        history.change(
          withObject(g.id, (o) =>
            o.w < 3 && o.h < 3 ? { ...o, w: Math.min(120, page.width - o.x), h: Math.min(o.type === "rect" && o.kind === "highlight" ? 16 : 22, page.height - o.y) } : o,
          ),
        );
        release(e);
      } else if (g?.kind === "draw") {
        setStroke(null);
        addStroke(g.points);
        release(e);
      }
    },
  };

  const objectHandlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>, obj: EditObj, kind: DragKind) => {
      if (!enabled || e.button !== 0 || gesture.current) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      history.begin();
      gesture.current = { kind, from: obj, box: boxOf(obj), px: e.clientX, py: e.clientY };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const g = gesture.current;
      if (g?.kind !== "move" && g?.kind !== "resize") return;
      const px = e.clientX - g.px;
      const py = e.clientY - g.py;
      if (e.currentTarget.dataset.dragging === undefined && Math.hypot(px, py) < DRAG_START) return;
      e.currentTarget.dataset.dragging = "";
      const change = g.kind === "move" ? moveObject : resizeObject;
      history.change(withObject(g.from.id, () => change(g.from, g.box, px / scale, py / scale, page)));
    },
    /** Returns true after a drag, and false after a click. */
    onPointerUp: (e: ReactPointerEvent<HTMLElement>): boolean => {
      const g = gesture.current;
      if (g?.kind !== "move" && g?.kind !== "resize") return false;
      release(e);
      const dragged = e.currentTarget.dataset.dragging !== undefined;
      delete e.currentTarget.dataset.dragging;
      return dragged;
    },
  };

  return { stroke, pageHandlers, objectHandlers };
}
