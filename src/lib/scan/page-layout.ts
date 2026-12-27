// Puts the scanned pages on sheets of paper. All sizes are in millimeters.

/**
 * "auto": A4, Letter, or Legal when the paper has these proportions, two cards on one sheet, else as in the photo.
 * "cards": the same, and each page with about the proportions of a card is a card.
 */
export type SheetSize = "auto" | "a4" | "letter" | "photo" | "cards";

export interface Shape {
  /** Width divided by height, as the page is turned now. */
  ratio: number;
  /** The full photo, not a paper in it: it never changes its proportions. */
  full: boolean;
  /** A plastic card: the table shows at its round corners. */
  card: boolean;
}

export interface Placed {
  /** Index of the scanned page. */
  page: number;
  /** From the top left corner of the sheet. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** See Shape.card. */
  round: boolean;
}

type Format = "a4" | "letter" | "legal";

export interface Sheet {
  width: number;
  height: number;
  /** Null: the sheet has the shape of the photo. */
  format: Format | null;
  pages: Placed[];
}

type Size = readonly [number, number];
const FORMATS: Record<Format, Size> = { a4: [210, 297], letter: [215.9, 279.4], legal: [215.9, 355.6] };
/** ID-1 of ISO 7810: bank cards, licenses, most ID cards. */
const CARD: Size = [53.98, 85.6];
/** Free space between two cards. */
const GAP = 20;
/** The proportions that the photo gives can be wrong by this part. It is also the half way between A4 and Letter. */
const NEAR = 0.045;
/** The same for a photo that the user calls a card. A4 on its side is a little farther away. */
const CARD_NEAR = 0.08;
/** A format that the user chose: up to this difference, the page fills the sheet. */
const FILL = 0.1;

const difference = (a: number, b: number) => Math.abs(Math.log(a / b));
/** How far the proportions of a page are from those of a size, on its side or upright. */
const offFrom = (ratio: number, [short, long]: Size) => difference(Math.min(ratio, 1 / ratio), short / long);
/** The size with the same orientation as the page. */
const along = ([short, long]: Size, ratio: number): Size => (ratio > 1 ? [long, short] : [short, long]);
/** The largest box with this ratio in a size. */
const fit = ([width, height]: Size, ratio: number): Size => (width / height > ratio ? [height * ratio, height] : [width, width / ratio]);

/** True for the proportions of a plastic card. A sheet of Legal paper has almost the same ones, so this is no proof. */
export const hasCardShape = (ratio: number) => offFrom(ratio, CARD) < NEAR;

/** With "cards", the user tells that there are cards. Only an upright page that is nearer to Legal stays a page. */
function isCard({ ratio, full, card }: Shape, size: SheetSize): boolean {
  if (card) return size === "auto" || size === "cards";
  if (size !== "cards" || (ratio < 1 && offFrom(ratio, FORMATS.legal) < offFrom(ratio, CARD))) return false;
  return offFrom(ratio, CARD) < (full ? NEAR : CARD_NEAR);
}

/** The format of A4 and Letter that most of the pages have. One document gets one format. */
function formatOf(shapes: Shape[]): "a4" | "letter" {
  let letters = 0;
  for (const { ratio, full } of shapes) {
    const a4 = offFrom(ratio, FORMATS.a4);
    const letter = offFrom(ratio, FORMATS.letter);
    if (!full && Math.min(a4, letter) < NEAR) letters += letter < a4 ? 1 : -1;
  }
  return letters > 0 ? "letter" : "a4";
}

export function layoutSheets(shapes: Shape[], size: SheetSize): Sheet[] {
  const chosen = size === "a4" || size === "letter" ? size : null;
  const usual = chosen ?? formatOf(shapes);
  const sheets: Sheet[] = [];
  let cards: Sheet | null = null;

  shapes.forEach((shape, page) => {
    const { ratio, full, card } = shape;
    if (isCard(shape, size)) {
      const box = along(CARD, ratio);
      const [width, height] = full ? fit(box, ratio) : box;
      const placed = { page, x: 0, y: 0, width, height, round: card };
      if (cards) {
        cards.pages.push(placed);
        center(cards);
        cards = null;
      } else {
        const [w, h] = FORMATS[usual];
        cards = { width: w, height: h, format: usual, pages: [placed] };
        center(cards);
        sheets.push(cards);
      }
      return;
    }
    cards = null;
    const format = !chosen && offFrom(ratio, FORMATS.legal) < NEAR ? "legal" : usual;
    const sheet = along(FORMATS[format], ratio);
    const fills = !full && size !== "photo" && offFrom(ratio, FORMATS[format]) < (chosen ? FILL : NEAR);
    if (fills || chosen) {
      const [width, height] = fills ? sheet : fit(sheet, ratio);
      const placed = { page, x: (sheet[0] - width) / 2, y: (sheet[1] - height) / 2, width, height, round: false };
      sheets.push({ width: sheet[0], height: sheet[1], format, pages: [placed] });
      return;
    }
    // The shape of the photo, in the usual format.
    const [width, height] = fit(along(FORMATS[usual], ratio), ratio);
    sheets.push({ width, height, format: null, pages: [{ page, x: 0, y: 0, width, height, round: false }] });
  });
  return sheets;
}

/** One card, or two cards one above the other, in the middle of the sheet. */
function center(sheet: Sheet) {
  const total = sheet.pages.reduce((sum, p) => sum + p.height, 0) + GAP * (sheet.pages.length - 1);
  let y = (sheet.height - total) / 2;
  for (const placed of sheet.pages) {
    placed.x = (sheet.width - placed.width) / 2;
    placed.y = y;
    y += placed.height + GAP;
  }
}
