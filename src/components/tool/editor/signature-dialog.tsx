"use client";

import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "@/components/ui/button";
import type { Point } from "@/lib/pdf/edit";
import { useMessages } from "@/locales/context";

export interface Signature {
  points: Point[][];
  color: string;
}

interface Props {
  /** The last signature, to use it again on another page. */
  initial: Signature | null;
  color: string;
  onInsert: (signature: Signature) => void;
  onClose: () => void;
}

/** Size of the drawing area in its own units. The signature is scaled to its place on the page. */
const WIDTH = 600;
const HEIGHT = 280;
/** The line to sign on. */
const LINE = 215;
export const SIGNATURE_LINE = 4;

/** A large area to draw a signature, also for a finger on a phone. */
export function SignatureDialog({ initial, color: startColor, onInsert, onClose }: Props) {
  const m = useMessages().edit;
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [strokes, setStrokes] = useState<Point[][]>(initial?.points ?? []);
  const [color, setColor] = useState(initial?.color ?? startColor);
  const drawing = useRef(false);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  const at = (e: ReactPointerEvent<SVGSVGElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * WIDTH, y: ((e.clientY - rect.top) / rect.height) * HEIGHT };
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onKeyDown={(e) => e.stopPropagation()} // the keys of the editor (Delete, Escape) do not apply here
      className="m-auto w-[calc(100vw-2rem)] max-w-2xl overscroll-contain rounded-2xl border bg-card p-4 text-foreground shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-black/50 sm:p-6"
    >
      <h1 id={titleId} className="text-lg font-bold">
        {m.signature}
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">{m.signatureHint}</p>
      <svg
        role="img"
        aria-label={m.signatureArea}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="mt-3 block w-full cursor-crosshair touch-none rounded-xl border bg-white select-none"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const point = at(e);
          setStrokes((all) => [...all, [point]]);
        }}
        onPointerMove={(e) => {
          if (!drawing.current) return;
          const point = at(e);
          setStrokes((all) => [...all.slice(0, -1), [...all[all.length - 1], point]]);
        }}
        onPointerUp={() => (drawing.current = false)}
        onPointerCancel={() => (drawing.current = false)}
      >
        <line x1="30" x2={WIDTH - 30} y1={LINE} y2={LINE} stroke="#cbd5e1" strokeWidth="1.5" />
        {strokes.map((stroke, i) => (
          <polyline key={i} points={stroke.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke={color} strokeWidth={SIGNATURE_LINE} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button disabled={strokes.length === 0} onClick={() => onInsert({ points: strokes, color })}>
          {m.signatureInsert}
        </Button>
        <Button variant="outline" disabled={strokes.length === 0} onClick={() => setStrokes([])}>
          {m.clear}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {m.cancel}
        </Button>
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label={m.penColor} title={m.penColor} className="ms-auto size-9 cursor-pointer rounded-md border bg-background p-0.5" />
      </div>
    </dialog>
  );
}
