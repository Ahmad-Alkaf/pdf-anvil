"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent, type MouseEvent } from "react";
import { isConvex, mapQuad, type Point, type Quad } from "@/lib/scan/geometry";
import { cn } from "@/lib/utils";
import { format } from "@/locales/format";
import type { ScanText } from "@/locales/types";
import type { Photo } from "./session";

interface Props {
  photo: Photo;
  /** As a part of the photo, 0 to 1. */
  corners: Quad;
  onChange: (corners: Quad) => void;
  t: ScanText;
}

/** A corner can be this far outside of the photo, for a paper that the photo cuts. */
const OUTSIDE = 0.08;
/** One press of an arrow key, as a part of the long side of the photo. With Shift, it is ten times as much. */
const STEP = 0.002;
const ZOOM = 3;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const inside = (v: number) => Math.min(1 + OUTSIDE, Math.max(-OUTSIDE, v));
const path = (corners: Quad) => `M${corners.map(({ x, y }) => `${x * 100} ${y * 100}`).join("L")}Z`;

/** The photo with the four corners of the paper. A corner moves with a finger, the mouse, or the arrow keys. */
export function CornerEditor({ photo, corners, onChange, t }: Props) {
  const box = useRef<HTMLDivElement>(null);
  /** The corners during a drag. */
  const [draft, setDraft] = useState<Quad | null>(null);
  /** The corner with the magnifier. */
  const [zoomed, setZoomed] = useState<number | null>(null);
  /** A tap on a corner selects it, and a tap on the photo then puts it there. */
  const [selected, setSelected] = useState<number | null>(null);
  const [moved, setMoved] = useState("");
  /** From the pointer to the corner, so that the corner does not jump under the finger. */
  const grab = useRef<Point>({ x: 0, y: 0 });

  const shown = draft ?? corners;
  const valid = isConvex(shown);
  const names = [t.topLeft, t.topRight, t.bottomRight, t.bottomLeft];

  const at = (e: { clientX: number; clientY: number }): Point => {
    const { left, top, width, height } = box.current!.getBoundingClientRect();
    return { x: (e.clientX - left) / width, y: (e.clientY - top) / height };
  };
  const withCorner = (quad: Quad, index: number, { x, y }: Point) => mapQuad(quad, (p, i) => (i === index ? { x: inside(x), y: inside(y) } : p));

  const commit = (next: Quad, index: number) => {
    onChange(next);
    setMoved(format(t.cornerMoved, { corner: names[index] }));
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>, index: number) => {
    if (e.button !== 0) return;
    const pointer = at(e);
    grab.current = { x: corners[index].x - pointer.x, y: corners[index].y - pointer.y };
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelected(index);
    setZoomed(index);
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>, index: number) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const pointer = at(e);
    setDraft(withCorner(corners, index, { x: pointer.x + grab.current.x, y: pointer.y + grab.current.y }));
  };
  const onRelease = (index: number) => {
    setZoomed(null);
    if (!draft) return;
    setDraft(null);
    setSelected(null); // a drag is complete; only a tap keeps the corner selected
    commit(draft, index);
  };

  const onKeyDown = (e: KeyboardEvent, index: number) => {
    const arrow = ARROWS[e.key];
    if (!arrow) return;
    e.preventDefault();
    const step = (e.shiftKey ? 10 : 1) * STEP * Math.max(photo.width, photo.height);
    setZoomed(index);
    commit(withCorner(corners, index, { x: corners[index].x + (arrow[0] * step) / photo.width, y: corners[index].y + (arrow[1] * step) / photo.height }), index);
  };

  const onPhotoClick = (e: MouseEvent) => {
    if (selected === null) return;
    commit(withCorner(corners, selected, at(e)), selected);
    setSelected(null);
  };

  const line = valid ? "stroke-success" : "stroke-destructive";
  return (
    // Left and right are those of the photo, also in a language that goes from right to left.
    <div dir="ltr" className="flex h-full items-center justify-center rounded-xl border bg-muted/60 p-7">
      <div
        ref={box}
        className="@container-size relative select-none [-webkit-touch-callout:none]"
        style={{ width: `min(100%, calc(var(--photo) * ${photo.width / photo.height}))`, aspectRatio: `${photo.width} / ${photo.height}` }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt="" draggable={false} onClick={onPhotoClick} className={cn("size-full", selected !== null && "cursor-crosshair")} />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
          <path d={`M-20 -20H120V120H-20Z${path(shown)}`} fillRule="evenodd" className="fill-black/45" />
        </svg>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible fill-none">
          <path d={path(shown)} vectorEffect="non-scaling-stroke" strokeWidth="4" className="stroke-white/80" />
          <path d={path(shown)} vectorEffect="non-scaling-stroke" strokeWidth="2" className={line} />
        </svg>
        {shown.map((corner, index) => (
          <button
            key={index}
            type="button"
            aria-label={format(t.corner, { corner: names[index] })}
            onPointerDown={(e) => onPointerDown(e, index)}
            onPointerMove={(e) => onPointerMove(e, index)}
            onLostPointerCapture={() => onRelease(index)}
            onKeyDown={(e) => onKeyDown(e, index)}
            onBlur={() => setZoomed(null)}
            className="group absolute z-10 flex size-11 -translate-1/2 cursor-grab touch-none items-center justify-center rounded-full focus-visible:outline-none active:cursor-grabbing"
            style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
          >
            <span
              className={cn(
                "size-6 rounded-full border-[3px] border-white bg-white/25 shadow-[0_0_0_2px_var(--ring-color),0_1px_6px_rgb(0_0_0/0.5)]",
                "group-focus-visible:outline-3 group-focus-visible:outline-offset-4 group-focus-visible:outline-white",
                selected === index && "outline-3 outline-offset-4 outline-white",
              )}
              style={{ "--ring-color": valid ? "var(--success)" : "var(--destructive)" } as React.CSSProperties}
            />
          </button>
        ))}
        {zoomed !== null && <Magnifier photo={photo} corners={shown} center={shown[zoomed]} line={line} />}
      </div>
      <p className="sr-only" aria-live="polite">
        {moved}
      </p>
    </div>
  );
}

/** The place under the finger, three times as large, on the side where the finger does not hide it. */
function Magnifier({ photo, corners, center: { x, y }, line }: { photo: Photo; corners: Quad; center: Point; line: string }) {
  // cqw and cqh are a hundredth of the photo on the screen.
  const large = ZOOM * 100;
  return (
    <div
      aria-hidden="true"
      data-testid="magnifier"
      className="pointer-events-none absolute z-20 size-32 overflow-hidden rounded-full border-4 border-white bg-muted shadow-xl"
      style={{
        left: x < 0.5 ? `calc(${x * 100}cqw + 3.25rem)` : `calc(${x * 100}cqw - 11.25rem)`,
        top: `clamp(-1rem, calc(${y * 100}cqh - 7rem), calc(100cqh - 7rem))`,
      }}
    >
      <div
        className="absolute"
        style={{
          width: `${large}cqw`,
          height: `${large}cqh`,
          left: `calc(3.75rem - ${x * large}cqw)`,
          top: `calc(3.75rem - ${y * large}cqh)`,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt="" className="size-full max-w-none" />
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible fill-none">
          <path d={path(corners)} vectorEffect="non-scaling-stroke" strokeWidth="2" className={line} />
        </svg>
      </div>
    </div>
  );
}
