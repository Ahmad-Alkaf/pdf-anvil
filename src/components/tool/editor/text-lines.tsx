"use client";

import { memo } from "react";
import type { StandardFonts } from "pdf-lib";
import type { EditFont, TextBoxLayout } from "@/lib/pdf/text-box";
import { textEngine } from "@/lib/text/browser-engine";
import type { PlacedGlyph } from "@/lib/text/layout";

/** Fonts with the same widths as the standard fonts of PDF. */
export const CSS_FONTS: Record<EditFont, string> = {
  Helvetica: "Helvetica, Arial, sans-serif",
  Times: "'Times New Roman', Times, serif",
  Courier: "'Courier New', Courier, monospace",
};

/** CSS for a standard font of PDF. */
export function cssFont(font: StandardFonts): { fontFamily: string; fontWeight?: number } {
  const family = (Object.keys(CSS_FONTS) as EditFont[]).find((name) => font.startsWith(name)) ?? "Helvetica";
  return { fontFamily: CSS_FONTS[family], fontWeight: font.includes("Bold") ? 700 : undefined };
}

const outlines = new Map<string, string>();

function outlineOf({ font, gid }: PlacedGlyph): string {
  const key = `${font} ${gid}`;
  let path = outlines.get(key);
  if (path === undefined) {
    path = textEngine.outlines(font).path(gid);
    outlines.set(key, path);
  }
  return path;
}

interface Props {
  layout: TextBoxLayout;
  width: number;
  size: number;
  color: string;
}

/** The lines of a text box, drawn from the same layout that the saved file gets. */
export const TextLines = memo(function TextLines({ layout, width, size, color }: Props) {
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${width} ${layout.height}`} fill={color} aria-hidden="true">
      {layout.lines.map((line, i) =>
        "text" in line ? (
          line.text && (
            // textLength keeps the width of the PDF font when the system has another font with the name.
            <text
              key={i}
              x={line.x}
              y={line.baseline}
              direction="ltr"
              fontFamily={CSS_FONTS[layout.standard!]}
              fontSize={size}
              textLength={line.width || undefined}
              lengthAdjust="spacingAndGlyphs"
              style={{ whiteSpace: "pre" }}
            >
              {line.text}
            </text>
          )
        ) : (
          <g key={i} transform={`translate(${line.x} ${line.baseline}) scale(${size})`}>
            {line.glyphs.glyphs.map((glyph, j) => {
              const path = outlineOf(glyph);
              return path && <path key={j} d={path} transform={`translate(${glyph.x} ${-glyph.y})`} />;
            })}
          </g>
        ),
      )}
    </svg>
  );
});
