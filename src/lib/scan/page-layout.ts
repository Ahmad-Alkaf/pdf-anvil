// Puts the scanned pages on sheets of paper. All sizes are in millimeters.

/**
 * "auto": A4 or Letter when the paper has these proportions, two cards on one sheet, else as in the photo.
 * "cards": both sides of an ID card, a license, or a passport page on one sheet, at the real size.
 */
export type SheetSize = "auto" | "a4" | "letter" | "photo" | "cards";

export interface Shape {
  /** Width divided by height, as the page is turned now. */
  ratio: number;
  /** The full photo, not a paper in it: it never changes its proportions. */
  full: boolean;
  /** Not a plain sheet: a small notepad can have the proportions of a card too. */
  colorful: boolean;
}

export interface Placed {
  /** Index of the scanned page. */
  page: number;
  /** From the top left corner of the sheet. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** A plastic card: the table shows at its round corners. */
  round: boolean;
}

export interface Sheet {
  width: number;
  height: number;
  /** Null: the sheet has the shape of the photo. */
  format: "a4" | "letter" | null;
  pages: Placed[];
}

type Size = readonly [number, number];
const FORMATS: Record<"a4" | "letter", Size> = { a4: [210, 297], letter: [215.9, 279.4] };
/** ID-1 of ISO 7810: bank cards, licenses, most ID cards. */
const CARD: Size = [85.6, 53.98];
/** ID-3: a passport page. The largest size for something that is not a card. */
const PASSPORT: Size = [125, 88];
/** Free space between two cards. */
const GAP = 20;
/** The proportions that the photo gives can be wrong by this part. It is also the half way between A4 and Letter. */
const NEAR = 0.045;
/** A format that the user chose: up to this difference, the page fills the sheet. */
const FILL = 0.1;

const difference = (a: number, b: number) => Math.abs(Math.log(a / b));
/** The size with the same orientation as the page. */
const along = ([short, long]: Size, ratio: number): Size => (ratio > 1 ? [long, short] : [short, long]);
/** The largest box with this ratio in a size. */
const fit = ([width, height]: Size, ratio: number): Size => (width / height > ratio ? [height * ratio, height] : [width, width / ratio]);

/** True for the proportions of a plastic card. */
export const hasCardShape = ({ ratio, full }: Pick<Shape, "ratio" | "full">) => !full && Math.abs(Math.log(ratio > 1 ? ratio : 1 / ratio) - Math.log(CARD[0] / CARD[1])) < NEAR;

/** The format that most of the pages have. One document gets one format. */
function formatOf(shapes: Shape[]): "a4" | "letter" {
  let letters = 0;
  for (const { ratio, full } of shapes) {
    const upright = Math.min(ratio, 1 / ratio);
    const [a4, letter] = [FORMATS.a4, FORMATS.letter].map(([w, h]) => difference(upright, w / h));
    if (!full && Math.min(a4, letter) < NEAR) letters += letter < a4 ? 1 : -1;
  }
  return letters > 0 ? "letter" : "a4";
}

export function layoutSheets(shapes: Shape[], size: SheetSize): Sheet[] {
  const format = size === "a4" || size === "letter" ? size : formatOf(shapes);
  const sheets: Sheet[] = [];
  let cards: Sheet | null = null;

  shapes.forEach((shape, page) => {
    const { ratio, full } = shape;
    const plastic = hasCardShape(shape);
    if (size === "cards" || (size === "auto" && plastic && shape.colorful)) {
      const [long, short] = CARD;
      const [width, height] = plastic ? (ratio > 1 ? [long, short] : [short, long]) : fit(along([PASSPORT[1], PASSPORT[0]], ratio), ratio);
      if (cards) {
        cards.pages.push({ page, x: 0, y: 0, width, height, round: plastic });
        center(cards);
        cards = null;
      } else {
        const [w, h] = FORMATS[format];
        cards = { width: w, height: h, format, pages: [{ page, x: 0, y: 0, width, height, round: plastic }] };
        center(cards);
        sheets.push(cards);
      }
      return;
    }
    cards = null;
    const sheet = along(FORMATS[format], ratio);
    const off = difference(ratio, sheet[0] / sheet[1]);
    const fills = !full && size !== "photo" && off < (size === "auto" ? NEAR : FILL);
    if (fills || size === "a4" || size === "letter") {
      const [width, height] = fills ? sheet : fit(sheet, ratio);
      const placed = { page, x: (sheet[0] - width) / 2, y: (sheet[1] - height) / 2, width, height, round: false };
      sheets.push({ width: sheet[0], height: sheet[1], format, pages: [placed] });
      return;
    }
    const [width, height] = fit(sheet, ratio);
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
