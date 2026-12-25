// The open file and the work on it. It is in the memory of the page and not in
// a component, so the three pages of the editor show the same work in each
// language, and a link inside the site loses nothing. Before the browser
// deletes the page, it asks.
//
// Nothing of this goes to the disk: a form can hold ID numbers, and other
// people can use the same computer.

import { downloadBlob, type OutputFile } from "@/lib/download";
import { sameValue, type FieldValues } from "@/lib/pdf/form/model";
import type { Work } from "./model";
import type { Signature } from "./signature-dialog";
import { EMPTY_WORK, WorkHistory } from "./use-work";

/**
 * The open file, in memory. A browser refuses to read a File again after it
 * changed on the disk, for example when the user saved the result over it.
 */
export interface OpenFile extends Pick<File, "name" | "size"> {
  /** The one copy for all saves: nobody changes it. */
  bytes(): Promise<Uint8Array>;
  /** A new copy, for pdf.js: it takes the bytes away to its worker. */
  arrayBuffer(): Promise<ArrayBuffer>;
  /** Give the memory back now, also when something still holds this object. */
  close(): void;
}

export interface Session {
  readonly file: OpenFile;
  readonly history: WorkHistory;
  /** The values in the file. */
  initial: FieldValues;
  /** The work in the last file that the user got. */
  saved: Work;
  lock: boolean;
  /** 0-based index of the page that the user sees. Null until the file is open. */
  page: number | null;
  signature: Signature | null;
}

let session: Session | null = null;

/** True when the work is not in a file: it is not as after the last save, or as at the start. */
export function isUnsaved({ history, initial, saved }: Session): boolean {
  const now = history.current();
  if (now === saved) return false;
  if (now.objects.length !== saved.objects.length || now.objects.some((o, i) => o !== saved.objects[i])) return true;
  const valueIn = (work: Work, field: string) => work.values.get(field) ?? initial.get(field);
  return [...now.values.keys(), ...saved.values.keys()].some((field) => !sameValue(valueIn(now, field), valueIn(saved, field)));
}

const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = true; // for browsers of 2023 and before
};

/** A mail link opens another program and the page stays, but Chrome asks there too. */
const onClick = (e: MouseEvent) => {
  if (!(e.target instanceof Element && e.target.closest('a[href^="mailto:"]'))) return;
  window.removeEventListener("beforeunload", ask);
  setTimeout(guard, 1000);
};

/** The browser asks before a reload only while there is something to lose. */
function guard() {
  const active = session !== null && isUnsaved(session);
  const change = active ? window.addEventListener : window.removeEventListener;
  change("beforeunload", ask);
  change("click", onClick);
  // The iPhone does not ask. There, a pull at the top of the page must at least not reload it.
  document.documentElement.style.overscrollBehaviorY = active ? "none" : "";
}

function keepInMemory(file: File): OpenFile {
  let reading = file.arrayBuffer().then((data) => new Uint8Array(data));
  reading.catch(() => {}); // the editor reads the file at once, and shows the error
  return {
    name: file.name,
    size: file.size,
    bytes: () => reading,
    arrayBuffer: async () => (await reading).slice().buffer,
    close: () => {
      reading = Promise.resolve(new Uint8Array());
    },
  };
}

/** Start to work on a file. */
export function openSession(file: File): Session {
  session = { file: keepInMemory(file), history: new WorkHistory(), initial: new Map(), saved: EMPTY_WORK, lock: false, page: null, signature: null };
  session.history.subscribe(guard);
  guard();
  return session;
}

/** The work of another page of the editor that is not saved, or null. */
export const keptSession = (): Session | null => (session && isUnsaved(session) ? session : null);

/** Keep a part of the state of the editor for the next page. */
export function remember(of: Session, state: Partial<Pick<Session, "initial" | "saved" | "lock" | "page" | "signature">>) {
  Object.assign(of, state);
  guard();
}

/**
 * A save made a file. While its page is there, the page shows the file, starts
 * the download, and then calls remember(). The user can go to another page of
 * the site during the save: they asked for the file, so it comes there too.
 */
export function deliver(of: Session, saved: Work, file: OutputFile, onPage: boolean): OutputFile[] {
  if (onPage) return [file];
  downloadBlob(file.blob, file.name);
  remember(of, { saved });
  return [];
}

/** Delete the file and the work. */
export function closeSession() {
  session?.file.close();
  session = null;
  guard();
}

/** The user leaves the page: work that is saved, or a file with no work, does not stay. */
export function leaveSession() {
  if (session && !isUnsaved(session)) closeSession();
}
