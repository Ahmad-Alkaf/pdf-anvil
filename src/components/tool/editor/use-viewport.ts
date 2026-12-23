"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Point } from "@/lib/pdf/edit";
import type { PageSize } from "@/lib/pdf/render-page";
import { clamp } from "./model";

const MAX_FIT_SCALE = 2;
const MAX_SCALE = 6;
const ZOOM_STEP = 1.4;
/** Smallest letters while the user types, in CSS pixels. Safari on the iPhone moves the page itself below 16. */
const READABLE = { coarse: 16, fine: 11 };
/** Letters that are smaller than this do not make the page still larger. */
const SMALLEST_LETTERS = 6;
/** Height of the site header, which stays at the top of the window, and some space. */
const TOP = 80;
/** Height of the bar with the Save button, which stays at the bottom of a phone. The keyboard covers it. */
const BOTTOM = 140;
/** Space between the element in use and the side of the view. The buttons of an object stand outside of its box. */
const GAP = { field: 8, object: 24 };

const isCoarse = () => window.matchMedia("(pointer: coarse)").matches;

/** Scroll the box of the page, and then the window, so that the element is in the visible part. */
function reveal(element: Element, scroller: HTMLElement) {
  const view = scroller.getBoundingClientRect();
  let box = element.getBoundingClientRect();
  const gap = element.closest("[data-object]") ? GAP.object : GAP.field;
  if (box.left < view.left + gap || box.right > view.right - gap) {
    // Only as far as necessary: the label beside the field stays in view. A field that is wider than the view shows its start.
    const toLeftSide = box.width > view.width - 2 * gap ? !element.matches(":dir(rtl)") : box.left < view.left + gap;
    scroller.scrollLeft += toLeftSide ? box.left - view.left - gap : box.right - view.right + gap;
  }
  if (box.top < view.top || box.bottom > view.bottom) scroller.scrollTop += box.top + box.height / 2 - (view.top + view.height / 2);

  box = element.getBoundingClientRect();
  const { offsetTop, height } = window.visualViewport ?? { offsetTop: 0, height: window.innerHeight };
  const top = offsetTop + TOP;
  const bottom = offsetTop + height - (height < window.innerHeight - BOTTOM ? 24 : BOTTOM);
  if (box.top < top || box.bottom > bottom) window.scrollBy(0, box.top + Math.min(box.height, bottom - top) / 2 - (top + bottom) / 2);
}

/** The scale of the page: it fits the width of its box, and the user or a small text makes it larger. */
export function useViewport(page: PageSize) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  /** The element that the user types in: it stays in view when the scale changes or the keyboard of a phone opens. */
  const inUse = useRef<Element | null>(null);
  const lastScale = useRef(0);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // No width: the result of the save hides the editor for now.
      if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);

  const fit = width > 0 ? Math.min(MAX_FIT_SCALE, width / page.width) : 0;
  const scale = Math.min(MAX_SCALE, fit * zoom);

  useLayoutEffect(() => {
    const box = scroller.current!;
    const before = lastScale.current;
    lastScale.current = scale;
    if (!before || before === scale) return;
    if (inUse.current && inUse.current === document.activeElement) {
      reveal(inUse.current, box);
      return;
    }
    // Keep the middle of the view in its place.
    const factor = scale / before;
    box.scrollLeft = (box.scrollLeft + box.clientWidth / 2) * factor - box.clientWidth / 2;
    box.scrollTop = (box.scrollTop + box.clientHeight / 2) * factor - box.clientHeight / 2;
  }, [scale]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const onResize = () => {
      // With two fingers the user looks at another place: do not move the page then.
      if (viewport.scale === 1 && inUse.current && inUse.current === document.activeElement) reveal(inUse.current, scroller.current!);
    };
    viewport.addEventListener("resize", onResize);
    return () => viewport.removeEventListener("resize", onResize);
  }, []);

  /** The user types in `element` now, with letters of `size` points. */
  const typeIn = useCallback(
    (element: Element, size: number) => {
      inUse.current = element;
      const readable = (isCoarse() ? READABLE.coarse : READABLE.fine) / Math.max(size, SMALLEST_LETTERS);
      if (fit > 0 && scale < readable - 0.01) setZoom(readable / fit);
      else reveal(element, scroller.current!);
    },
    [fit, scale],
  );

  /** Middle of the part of the page that the user sees, in points. `overlay` covers the page. */
  const visibleMiddle = useCallback(
    (overlay: HTMLElement): Point => {
      const box = overlay.getBoundingClientRect();
      const view = scroller.current!.getBoundingClientRect();
      const middle = (from: number, to: number, low: number, high: number) => (Math.max(from, low) + Math.max(Math.max(from, low), Math.min(to, high))) / 2;
      return {
        x: clamp((middle(box.left, box.right, view.left, view.right) - box.left) / scale, 0, page.width),
        y: clamp((middle(box.top, box.bottom, Math.max(0, view.top), Math.min(window.innerHeight, view.bottom)) - box.top) / scale, 0, page.height),
      };
    },
    [scale, page],
  );

  return {
    scroller,
    scale,
    zoom: {
      canIn: scale > 0 && scale < MAX_SCALE,
      canOut: zoom > 1,
      onIn: () => setZoom((z) => Math.min(z * ZOOM_STEP, MAX_SCALE / fit)),
      onOut: () => setZoom((z) => Math.max(1, z / ZOOM_STEP)),
    },
    typeIn,
    visibleMiddle,
  };
}
