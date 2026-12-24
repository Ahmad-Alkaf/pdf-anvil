"use client";

import { useSyncExternalStore } from "react";
import type { EditObj, Work } from "./model";

export const EMPTY_WORK: Work = { objects: [], values: new Map() };
const MAX_STEPS = 50;

interface Steps {
  past: readonly Work[];
  now: Work;
  future: readonly Work[];
}

/** The objects and field values of the editor, with Undo and Redo. It is not a part of a component, so it stays when the page of the site changes (session.ts). */
export class WorkHistory {
  private steps: Steps = { past: [], now: EMPTY_WORK, future: [] };
  /** True when the current gesture (a drag, typing in one box) has its Undo step already. */
  private recorded = false;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly getSteps = () => this.steps;
  /** The latest work, readable inside pointer handlers before React renders again. */
  readonly current = () => this.steps.now;

  private set(steps: Steps) {
    this.steps = steps;
    for (const listener of this.listeners) listener();
  }

  /** Change the work with an Undo step of its own. */
  readonly commit = (change: (work: Work) => Work) => {
    const { past, now } = this.steps;
    this.set({ past: [...past.slice(1 - MAX_STEPS), now], now: change(now), future: [] });
  };

  /** A new gesture starts: its first change makes an Undo step, the others join it. */
  readonly begin = (alreadyRecorded = false) => {
    this.recorded = alreadyRecorded;
  };

  /** Change the work as a part of the current gesture. */
  readonly change = (update: (work: Work) => Work) => {
    if (this.recorded) {
      this.set({ ...this.steps, now: update(this.steps.now) });
      return;
    }
    this.recorded = true;
    this.commit(update);
  };

  readonly undo = () => {
    const { past, now, future } = this.steps;
    const last = past[past.length - 1];
    this.recorded = false;
    if (last) this.set({ past: past.slice(0, -1), now: last, future: [...future, now] });
  };

  readonly redo = () => {
    const { past, now, future } = this.steps;
    const next = future[future.length - 1];
    this.recorded = false;
    if (next) this.set({ past: [...past, now], now: next, future: future.slice(0, -1) });
  };
}

/** The work of a history now. The component renders again after each change. */
export function useWork(history: WorkHistory) {
  const { past, now, future } = useSyncExternalStore(history.subscribe, history.getSteps, history.getSteps);
  return { work: now, canUndo: past.length > 0, canRedo: future.length > 0 };
}

/** Change one object. */
export const withObject =
  (id: string, change: (obj: EditObj) => EditObj) =>
  (work: Work): Work => ({ ...work, objects: work.objects.map((o) => (o.id === id ? change(o) : o)) });

export const withNewObject =
  (obj: EditObj) =>
  (work: Work): Work => ({ ...work, objects: [...work.objects, obj] });
