// The photos and the work on them. They are in the memory of the page and not in a component, so
// another language or a link inside the site loses nothing. A photo that a phone takes for a web page
// is not in its gallery: here is the only copy. Nothing goes to the disk.

import { useSyncExternalStore } from "react";
import { askBeforeLeaving } from "@/lib/leave-guard";
import { toPdfError } from "@/lib/pdf/errors";
import type { Look } from "@/lib/scan/clean";
import { FULL_PHOTO, mapQuad, paperRatio, type Quad, turned } from "@/lib/scan/geometry";
import type { Shape, SheetSize } from "@/lib/scan/page-layout";
import type { ScanPage } from "@/lib/scan/scan-pdf";
import { openPhoto, previewPage } from "@/lib/scan/scanner";
import type { PhotoProblem } from "./problem";

export interface Page {
  readonly id: string;
  /** File name of the photo. */
  readonly name: string;
  /** The complete file, for the PDF. It stays when the photo does not open, for a second try. */
  readonly file: Blob;
  /** Null until the photo is open. */
  readonly photo: Photo | null;
  /** Why the photo did not open, or why there is no finished page. */
  readonly error: PhotoProblem | null;
  /** As a part of the photo, 0 to 1, in the order of the paper before a turn. */
  readonly corners: Quad;
  /** Where the corners come from. */
  readonly source: "paper" | "full" | "user";
  /** Quarter turns to the right. */
  readonly turns: number;
  /** The choice of the user. Null: the best look. */
  readonly look: Look | null;
  /** The best look for the page inside the corners. Null: not known yet. */
  readonly best: Look | null;
  /** See Shape.card. */
  readonly card: boolean;
  /** The user saw the corners. */
  readonly seen: boolean;
  /** URL of the finished page. It stays until the new one is there. */
  readonly preview: string | null;
}

export interface Photo {
  /** A smaller upright copy, for the screen. */
  small: Blob;
  url: string;
  width: number;
  height: number;
  /** Corners that the tool found, or null. */
  paper: { corners: Quad; sure: boolean } | null;
}

export interface ScanState {
  readonly pages: readonly Page[];
  readonly size: SheetSize;
  /** Id of the page that is open in the editor. */
  readonly open: string | null;
  /** The last page that the user deleted, and its index, for Undo. */
  readonly removed: { page: Page; index: number } | null;
}

const EMPTY: ScanState = { pages: [], size: "auto", open: null, removed: null };

let state = EMPTY;
let nextId = 1;
/** Counts each change of the PDF, to know if the last file has all of them. */
let version = 0;
let savedVersion = 0;
const listeners = new Set<() => void>();

function set(change: Partial<ScanState>, changesPdf = true) {
  state = { ...state, ...change };
  if (changesPdf) version++;
  askBeforeLeaving("scan", isUnsaved());
  for (const listener of listeners) listener();
}

function update(id: string, change: Partial<Page>, changesPdf = true) {
  set({ pages: state.pages.map((page) => (page.id === id ? { ...page, ...change } : page)) }, changesPdf);
}

const find = (id: string) => state.pages.find((page) => page.id === id);

export const getScan = () => state;

export function useScan(): ScanState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getScan,
    () => EMPTY,
  );
}

/** Also with a photo that is not open yet, or that did not open: its only copy can be here. */
export const isUnsaved = () => version !== savedVersion && state.pages.length > 0;
/** The version of the work now, for markSaved(). */
export const currentVersion = () => version;

/** The PDF of this version is on its way to the user. */
export function markSaved(of: number) {
  savedVersion = of;
  set({}, false);
}

// ---- photos ---------------------------------------------------------------

/** Add photos to the end. One photo opens in the editor, more photos show their pages. */
export function addPhotos(files: File[]) {
  const added = files.map(
    (file): Page => ({
      id: `s${nextId++}`,
      name: file.name,
      file,
      photo: null,
      error: null,
      corners: FULL_PHOTO,
      source: "full",
      turns: 0,
      look: null,
      best: null,
      card: false,
      seen: false,
      preview: null,
    }),
  );
  set({ pages: [...state.pages, ...added], open: files.length === 1 ? added[0].id : null });
  for (const { id } of added) openSoon(id);
}

let opening: Promise<void> = Promise.resolve();

/** One after the other, so that a change on an open page waits for one photo at most. */
function openSoon(id: string) {
  opening = opening.then(() => openPage(id));
}

async function openPage(id: string) {
  const page = find(id);
  if (!page || page.photo) return; // removed while it waited, or already open
  const fail = (error: PhotoProblem) => {
    if (find(id)) update(id, { error });
    if (state.open === id) set({ open: null }, false);
  };
  // A copy: a phone can refuse to read a file again after some minutes.
  const bytes = await page.file.arrayBuffer().catch(() => null);
  if (!bytes) return fail("not-read");
  try {
    const file = new Blob([bytes], { type: page.file.type });
    const { photo: small, width, height, paper } = await openPhoto(id, file);
    if (!find(id)) return;
    update(id, {
      file,
      photo: { small, url: URL.createObjectURL(small), width, height, paper },
      corners: paper?.corners ?? FULL_PHOTO,
      source: paper ? "paper" : "full",
    });
  } catch (err) {
    return fail(toPdfError(err).code);
  }
  await refresh(id);
}

/** Once more, after an error. */
export function tryAgain(id: string) {
  update(id, { error: null }, false);
  if (find(id)?.photo) void refresh(id);
  else openSoon(id);
}

// ---- the finished page on the screen ----------------------------------------

const busy = new Set<string>();
const changed = new Set<string>();

/** Make the preview again. More changes during the work need only one more preview. */
async function refresh(id: string) {
  changed.add(id);
  if (busy.has(id)) return;
  busy.add(id);
  try {
    while (changed.delete(id)) {
      const page = find(id);
      if (!page?.photo) return;
      const { corners, turns, look, source } = page;
      const made = await previewPage({ id, photo: page.photo.small, corners: turned(corners, turns), look, full: source === "full", trim: isSure(page) });
      const now = find(id);
      if (!now) return;
      if (now.preview) URL.revokeObjectURL(now.preview);
      update(id, { preview: URL.createObjectURL(made.image), best: made.best, card: made.card, error: null }, false);
    }
  } catch (err) {
    if (find(id)) update(id, { error: toPdfError(err).code }, false);
  } finally {
    busy.delete(id);
  }
}

// ---- changes of the user ----------------------------------------------------

export const openEditor = (id: string | null) => set({ open: id }, false);

/** The user goes on from the editor. A photo that still opens was not seen. */
export function markSeen(id: string) {
  if (find(id)?.photo) update(id, { seen: true }, false);
}

export function setCorners(id: string, corners: Quad, source: Page["source"]) {
  update(id, { corners, source });
  void refresh(id);
}

export function turnPage(id: string) {
  const page = find(id);
  if (!page) return;
  update(id, { turns: (page.turns + 1) % 4 });
  void refresh(id);
}

export const lookOf = (page: Page) => page.look ?? page.best;

/** Change the look of one page, or of all pages. A photo that still opens gets it too. */
export function setLook(look: Look, id?: string) {
  const ids = state.pages.filter((page) => lookOf(page) !== look && (!id || page.id === id)).map((page) => page.id);
  set({ pages: state.pages.map((page) => (ids.includes(page.id) ? { ...page, look } : page)) });
  for (const each of ids) void refresh(each);
}

export const setSize = (size: SheetSize) => set({ size });

export const orderPages = (pages: readonly Page[]) => set({ pages });

function free({ photo, preview }: Page) {
  if (photo) URL.revokeObjectURL(photo.url);
  if (preview) URL.revokeObjectURL(preview);
}

export function removePage(id: string) {
  const index = state.pages.findIndex((page) => page.id === id);
  if (index < 0) return;
  const page = state.pages[index];
  if (state.removed) free(state.removed.page);
  set({ pages: state.pages.filter((other) => other !== page), open: null, removed: { page, index } });
}

export function undoRemove() {
  if (!state.removed) return;
  const { page, index } = state.removed;
  set({ pages: [...state.pages.slice(0, index), page, ...state.pages.slice(index)], removed: null });
  // For a photo or a change that was not ready.
  if (page.photo) void refresh(page.id);
  else if (!page.error) openSoon(page.id);
}

/** Delete all photos and the work on them. */
export function clearPages() {
  state.pages.forEach(free);
  if (state.removed) free(state.removed.page);
  set(EMPTY);
}

/** The user leaves the tool: pages that are in a file do not stay. */
export function leavePages() {
  if (!isUnsaved()) clearPages();
}

// ---- for the PDF --------------------------------------------------------------

/** The tool has a guess for the corners, and the user did not see it yet. */
export const needsLook = ({ photo, source, seen }: Page) => source === "paper" && !seen && photo?.paper?.sure === false;

/** The corners are those of the tool, and it is sure that they are the edge of the paper. */
const isSure = ({ photo, source }: Page) => source === "paper" && photo?.paper?.sure === true;

export function shapeOf({ photo, corners, turns, source, card }: Page): Shape {
  const { width, height } = photo!;
  const points = mapQuad(corners, ({ x, y }) => ({ x: x * width, y: y * height }));
  return { ratio: paperRatio(turned(points, turns), width, height), full: source === "full", card };
}

/** The pages with a photo, for scanToPdf(). */
export const readyPages = (pages: readonly Page[]): ScanPage[] =>
  pages.flatMap((page) => (page.photo ? [{ ...shapeOf(page), file: page.file, corners: page.corners, turns: page.turns, look: lookOf(page) ?? "color", trim: isSure(page) }] : []));
