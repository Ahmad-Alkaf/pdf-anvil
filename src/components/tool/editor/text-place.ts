import { directionOf, type Direction } from "@/lib/text/bidi";
import { textEngine } from "@/lib/text/browser-engine";
import { cleanText, type LoadedFont } from "@/lib/text/layout";
import { isStandard, LINE_HEIGHT, layoutTextBox, TALL_LINE_HEIGHT, type TextBoxLayout } from "@/lib/pdf/text-box";
import type { Box, TextObj } from "./model";

/** What the layout of a text box depends on, besides the box. */
export interface TextSetting {
  pageWidth: number;
  /** Direction of a line with no letters: that of the page language. */
  direction: Direction;
  fonts: readonly LoadedFont[];
}

export interface PlacedText extends Box {
  /** Null until the fonts for the text are loaded. */
  layout: TextBoxLayout | null;
}

/** Smallest width of a box that grows with its text: room for "Type here". In em. */
const MIN_WIDTH = 6;
/** A text that starts close to the side of the page gets this width too: the box moves away from the side. In points. */
const MIN_ROOM = 160;
/** A long line breaks this far before the side of the page: many printers leave out the edge of the sheet. In points. */
const EDGE = 24;
/** Free room behind the last letter, so that the line in the text area does not break before the box grows. In em. */
const SLACK = 1;

const cache = new WeakMap<TextObj, TextSetting & { placed: PlacedText }>();

/** Place and lines of a text box. A box that nobody resized is as wide as its text, up to the side of the page. */
export function placeText(obj: TextObj, setting: TextSetting): PlacedText {
  const known = cache.get(obj);
  if (known && known.pageWidth === setting.pageWidth && known.direction === setting.direction && known.fonts === setting.fonts) return known.placed;
  const placed = place(obj, setting);
  cache.set(obj, { ...setting, placed });
  return placed;
}

function place(obj: TextObj, { pageWidth, direction, fonts }: TextSetting): PlacedText {
  const { text, size, font, anchor, y } = obj;
  const standard = isStandard(text, direction);
  const layout = (width: number) => (standard || textEngine.isReady(text) ? layoutTextBox({ text, size, font, width, direction }, fonts) : null);

  let { x, w } = obj;
  if (anchor !== undefined) {
    const rtl = directionOf(cleanText(text), direction) === "rtl";
    const room = Math.min(pageWidth, Math.max((rtl ? anchor : pageWidth - anchor) - EDGE, MIN_ROOM));
    const lines = layout(Infinity)?.lines;
    const longest = lines ? Math.max(0, ...lines.map((l) => l.width)) + SLACK * size : room;
    w = Math.min(room, Math.max(MIN_WIDTH * size, longest));
    x = rtl ? Math.max(0, anchor - w) : Math.min(anchor, pageWidth - w);
  }
  const lines = layout(w);
  return { x, y, w, h: lines?.height ?? text.split("\n").length * size * (standard ? LINE_HEIGHT : TALL_LINE_HEIGHT), layout: lines };
}
