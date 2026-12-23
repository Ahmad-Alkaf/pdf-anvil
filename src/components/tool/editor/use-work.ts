"use client";

import { useCallback, useRef, useState } from "react";
import type { EditObj, Work } from "./model";

const EMPTY: Work = { objects: [], values: new Map() };
const MAX_STEPS = 50;

interface History {
  past: readonly Work[];
  now: Work;
  future: readonly Work[];
}

/** The objects and field values of the editor, with Undo and Redo. */
export function useWork() {
  const [history, setHistory] = useState<History>({ past: [], now: EMPTY, future: [] });
  /** The latest state, readable inside pointer handlers before React renders again. */
  const latest = useRef(history);
  /** True when the current gesture (a drag, typing in one box) has its Undo step already. */
  const recorded = useRef(false);

  const set = useCallback((next: History) => {
    latest.current = next;
    setHistory(next);
  }, []);

  /** Change the work with an Undo step of its own. */
  const commit = useCallback(
    (change: (work: Work) => Work) => {
      const { past, now } = latest.current;
      set({ past: [...past.slice(1 - MAX_STEPS), now], now: change(now), future: [] });
    },
    [set],
  );

  /** A new gesture starts: its first change makes an Undo step, the others join it. */
  const begin = useCallback((alreadyRecorded = false) => {
    recorded.current = alreadyRecorded;
  }, []);

  /** Change the work as a part of the current gesture. */
  const change = useCallback(
    (update: (work: Work) => Work) => {
      if (recorded.current) {
        set({ ...latest.current, now: update(latest.current.now) });
        return;
      }
      recorded.current = true;
      commit(update);
    },
    [commit, set],
  );

  const undo = useCallback(() => {
    const { past, now, future } = latest.current;
    const last = past[past.length - 1];
    if (last) set({ past: past.slice(0, -1), now: last, future: [...future, now] });
    recorded.current = false;
  }, [set]);

  const redo = useCallback(() => {
    const { past, now, future } = latest.current;
    const next = future[future.length - 1];
    if (next) set({ past: [...past, now], now: next, future: future.slice(0, -1) });
    recorded.current = false;
  }, [set]);

  const reset = useCallback(() => set({ past: [], now: EMPTY, future: [] }), [set]);
  const current = useCallback(() => latest.current.now, []);

  return { work: history.now, current, commit, begin, change, undo, redo, reset, canUndo: history.past.length > 0, canRedo: history.future.length > 0 };
}

export type WorkHistory = ReturnType<typeof useWork>;

/** Change one object. */
export const withObject =
  (id: string, change: (obj: EditObj) => EditObj) =>
  (work: Work): Work => ({ ...work, objects: work.objects.map((o) => (o.id === id ? change(o) : o)) });

export const withNewObject =
  (obj: EditObj) =>
  (work: Work): Work => ({ ...work, objects: [...work.objects, obj] });
