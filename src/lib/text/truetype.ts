// Reads the glyph outlines of a TrueType font, for two jobs: the preview draws
// a glyph as an SVG path, and the saved PDF embeds a small font with only the
// glyphs of the text. The fonts are our own files (scripts/build-fonts.py):
// static, with a glyf table, and with no hinting instructions.

/** Metrics of the whole font, in units of the em. */
export interface FontMetrics {
  upem: number;
  ascent: number;
  descent: number;
  /** xMin, yMin, xMax, yMax. */
  bbox: [number, number, number, number];
}

/** A glyph and its place in a larger glyph, in em from the origin. */
export interface GlyphPart {
  gid: number;
  x: number;
  y: number;
}

/** A glyph of a subset. No part: a glyph with no outline. More than one part: one glyph made of several. */
export interface SubsetGlyph {
  parts: readonly GlyphPart[];
  advance: number;
}

interface Table {
  offset: number;
  length: number;
}

interface Component {
  /** Position of the glyph index inside the glyph record. */
  at: number;
  gid: number;
  /** a, b, c, d, e, f: x' = a*x + c*y + e, y' = b*x + d*y + f. */
  matrix: [number, number, number, number, number, number];
}

// Flags of a composite glyph record.
const ARGS_ARE_WORDS = 0x0001;
const ARGS_ARE_XY = 0x0002;
const HAS_SCALE = 0x0008;
const MORE_COMPONENTS = 0x0020;
const HAS_XY_SCALE = 0x0040;
const HAS_MATRIX = 0x0080;

// Flags of a point of a simple glyph.
const ON_CURVE = 0x01;
const X_SHORT = 0x02;
const Y_SHORT = 0x04;
const REPEAT = 0x08;
const X_SAME_OR_POSITIVE = 0x10;
const Y_SAME_OR_POSITIVE = 0x20;

const pad4 = (n: number) => (n + 3) & ~3;

export class TrueTypeFont {
  readonly metrics: FontMetrics;
  private readonly view: DataView;
  private readonly tables = new Map<string, Table>();
  private readonly glyphCount: number;
  private readonly longLoca: boolean;
  private readonly hMetricCount: number;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = this.view.getUint16(4);
    for (let i = 0; i < count; i++) {
      const record = 12 + i * 16;
      const tag = String.fromCharCode(...bytes.subarray(record, record + 4));
      this.tables.set(tag, { offset: this.view.getUint32(record + 8), length: this.view.getUint32(record + 12) });
    }
    const head = this.table("head").offset;
    const hhea = this.table("hhea").offset;
    const upem = this.view.getUint16(head + 18);
    this.longLoca = this.view.getInt16(head + 50) === 1;
    this.hMetricCount = this.view.getUint16(hhea + 34);
    this.glyphCount = this.view.getUint16(this.table("maxp").offset + 4);
    this.metrics = {
      upem,
      ascent: this.view.getInt16(hhea + 4) / upem,
      descent: this.view.getInt16(hhea + 6) / upem,
      bbox: [36, 38, 40, 42].map((at) => this.view.getInt16(head + at) / upem) as FontMetrics["bbox"],
    };
  }

  private table(tag: string): Table {
    const table = this.tables.get(tag);
    if (!table) throw new Error(`The font has no ${tag} table`);
    return table;
  }

  /** Bytes of the glyf record of one glyph. Empty for a glyph with no outline (a space). */
  private record(gid: number): Uint8Array {
    if (gid >= this.glyphCount) return new Uint8Array();
    const loca = this.table("loca").offset;
    const at = (i: number) => (this.longLoca ? this.view.getUint32(loca + i * 4) : this.view.getUint16(loca + i * 2) * 2);
    const glyf = this.table("glyf").offset;
    return this.bytes.subarray(glyf + at(gid), glyf + at(gid + 1));
  }

  /** Advance width of a glyph with no kerning, in em. */
  advance(gid: number): number {
    const at = Math.min(gid, this.hMetricCount - 1) * 4;
    return this.view.getUint16(this.table("hmtx").offset + at) / this.metrics.upem;
  }

  /** Lowest and highest point of the outline, in em from the baseline. */
  extent(gid: number): [number, number] {
    const record = this.record(gid);
    if (record.length === 0) return [0, 0];
    const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
    return [view.getInt16(4) / this.metrics.upem, view.getInt16(8) / this.metrics.upem];
  }

  /** Left side bearing in font units: the x of the leftmost point. */
  private bearing(gid: number): number {
    const hmtx = this.table("hmtx").offset;
    const n = this.hMetricCount;
    return gid < n ? this.view.getInt16(hmtx + gid * 4 + 2) : this.view.getInt16(hmtx + n * 4 + (gid - n) * 2);
  }

  private components(record: Uint8Array): Component[] {
    const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
    const out: Component[] = [];
    let at = 10;
    let flags = MORE_COMPONENTS;
    while (flags & MORE_COMPONENTS) {
      flags = view.getUint16(at);
      const matrix: Component["matrix"] = [1, 0, 0, 1, 0, 0];
      const component: Component = { at: at + 2, gid: view.getUint16(at + 2), matrix };
      at += 4;
      const words = Boolean(flags & ARGS_ARE_WORDS);
      if (flags & ARGS_ARE_XY) {
        matrix[4] = words ? view.getInt16(at) : view.getInt8(at);
        matrix[5] = words ? view.getInt16(at + 2) : view.getInt8(at + 1);
      }
      at += words ? 4 : 2;
      const f2dot14 = () => {
        at += 2;
        return view.getInt16(at - 2) / 16384;
      };
      if (flags & HAS_SCALE) matrix[0] = matrix[3] = f2dot14();
      else if (flags & HAS_XY_SCALE) {
        matrix[0] = f2dot14();
        matrix[3] = f2dot14();
      } else if (flags & HAS_MATRIX) {
        for (let i = 0; i < 4; i++) matrix[i] = f2dot14();
      }
      out.push(component);
    }
    return out;
  }

  /** The outline of a glyph as SVG path data, 1 unit = 1 em, y down, origin on the baseline. */
  path(gid: number): string {
    const parts: string[] = [];
    this.outline(gid, [1, 0, 0, 1, 0, 0], parts, 0);
    return parts.join("");
  }

  private outline(gid: number, m: Component["matrix"], parts: string[], depth: number) {
    const record = this.record(gid);
    if (record.length < 10 || depth > 5) return;
    const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
    const contours = view.getInt16(0);
    if (contours < 0) {
      for (const { gid: part, matrix: c } of this.components(record)) {
        const [a, b, cc, d, e, f] = m;
        const joined: Component["matrix"] = [
          a * c[0] + cc * c[1],
          b * c[0] + d * c[1],
          a * c[2] + cc * c[3],
          b * c[2] + d * c[3],
          a * c[4] + cc * c[5] + e,
          b * c[4] + d * c[5] + f,
        ];
        this.outline(part, joined, parts, depth + 1);
      }
      return;
    }

    const ends = Array.from({ length: contours }, (_, i) => view.getUint16(10 + i * 2));
    const pointCount = contours > 0 ? ends[contours - 1] + 1 : 0;
    let at = 10 + contours * 2;
    at += 2 + view.getUint16(at); // the instructions
    const flags: number[] = [];
    while (flags.length < pointCount) {
      const flag = record[at++];
      flags.push(flag);
      if (flag & REPEAT) for (let n = record[at++]; n > 0; n--) flags.push(flag);
    }
    const axis = (short: number, sameOrPositive: number) => {
      let value = 0;
      return flags.map((flag) => {
        if (flag & short) value += flag & sameOrPositive ? record[at++] : -record[at++];
        else if (!(flag & sameOrPositive)) {
          value += view.getInt16(at);
          at += 2;
        }
        return value;
      });
    };
    const xs = axis(X_SHORT, X_SAME_OR_POSITIVE);
    const ys = axis(Y_SHORT, Y_SAME_OR_POSITIVE);

    const { upem } = this.metrics;
    const text = (x: number, y: number) => {
      const px = (m[0] * x + m[2] * y + m[4]) / upem;
      const py = -(m[1] * x + m[3] * y + m[5]) / upem;
      return `${+px.toFixed(4)} ${+py.toFixed(4)}`;
    };
    let start = 0;
    for (const end of ends) {
      const points = [];
      for (let i = start; i <= end; i++) points.push({ x: xs[i], y: ys[i], on: Boolean(flags[i] & ON_CURVE) });
      start = end + 1;
      if (points.length < 2) continue;
      const middle = (p: { x: number; y: number }, q: { x: number; y: number }) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, on: true });
      // Start on a curve point. Two control points in a row have a curve point halfway between them.
      const firstOn = points.findIndex((p) => p.on);
      const ring = firstOn >= 0 ? [...points.slice(firstOn), ...points.slice(0, firstOn)] : [middle(points[0], points[points.length - 1]), ...points];
      ring.push(ring[0]);
      parts.push(`M${text(ring[0].x, ring[0].y)}`);
      for (let i = 1; i < ring.length; i++) {
        const p = ring[i];
        if (p.on) {
          parts.push(`L${text(p.x, p.y)}`);
          continue;
        }
        const next = ring[i + 1];
        const to = next.on ? next : middle(p, next);
        parts.push(`Q${text(p.x, p.y)} ${text(to.x, to.y)}`);
        if (next.on) i++;
      }
      parts.push("Z");
    }
  }

  /** The record of a composite glyph that draws the parts at their places. */
  private compose(parts: readonly GlyphPart[]): Uint8Array {
    const { upem } = this.metrics;
    const drawn = parts.filter(({ gid }) => this.record(gid).length >= 10);
    if (drawn.length === 0) return new Uint8Array();
    const bytes = new Uint8Array(10 + drawn.length * 8);
    const out = new DataView(bytes.buffer);
    let [left, bottom, right, top] = [Infinity, Infinity, -Infinity, -Infinity];
    drawn.forEach(({ gid, x, y }, i) => {
      const record = this.record(gid);
      const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
      const [dx, dy] = [Math.round(x * upem), Math.round(y * upem)];
      [left, bottom] = [Math.min(left, view.getInt16(2) + dx), Math.min(bottom, view.getInt16(4) + dy)];
      [right, top] = [Math.max(right, view.getInt16(6) + dx), Math.max(top, view.getInt16(8) + dy)];
      const at = 10 + i * 8;
      out.setUint16(at, ARGS_ARE_WORDS | ARGS_ARE_XY | (i < drawn.length - 1 ? MORE_COMPONENTS : 0));
      out.setUint16(at + 2, gid);
      out.setInt16(at + 4, dx);
      out.setInt16(at + 6, dy);
    });
    [-1, left, bottom, right, top].forEach((n, i) => out.setInt16(i * 2, n));
    return bytes;
  }

  /**
   * A TrueType font with only `glyphs`: glyph 0 is .notdef and glyph i + 1 is
   * `glyphs[i]`. A glyph can occur more than once. It has the tables that a
   * PDF viewer needs and no cmap: the PDF names the glyphs by number.
   */
  subset(glyphs: readonly SubsetGlyph[]): Uint8Array {
    const { upem } = this.metrics;
    const whole = (gid: number, advance: number): SubsetGlyph => ({ parts: [{ gid, x: 0, y: 0 }], advance });
    /** The glyph of the font that an entry shows as it is, or null. */
    const original = ({ parts }: SubsetGlyph) => (parts.length === 1 && parts[0].x === 0 && parts[0].y === 0 ? parts[0].gid : null);
    const entries: SubsetGlyph[] = [whole(0, 0.5), ...glyphs];
    const placeOf = new Map<number, number>();
    entries.forEach((entry, i) => {
      const gid = original(entry);
      if (gid !== null && !placeOf.has(gid)) placeOf.set(gid, i);
    });

    const records: Uint8Array[] = [];
    // The list grows in the loop: the parts of a composite glyph go to its end.
    for (let i = 0; i < entries.length; i++) {
      const gid = original(entries[i]);
      const record = gid === null ? this.compose(entries[i].parts) : this.record(gid).slice();
      if (record.length >= 10 && new DataView(record.buffer).getInt16(0) < 0) {
        const view = new DataView(record.buffer);
        for (const part of this.components(record)) {
          let place = placeOf.get(part.gid);
          if (place === undefined) {
            place = entries.length;
            placeOf.set(part.gid, place);
            entries.push(whole(part.gid, 0));
          }
          view.setUint16(part.at, place);
        }
      }
      records.push(record);
    }

    const count = entries.length;
    const loca = new DataView(new ArrayBuffer((count + 1) * 4));
    const glyf = new Uint8Array(records.reduce((n, r) => n + pad4(r.length), 0));
    const hmtx = new DataView(new ArrayBuffer(count * 4));
    let at = 0;
    records.forEach((record, i) => {
      glyf.set(record, at);
      at += pad4(record.length);
      loca.setUint32((i + 1) * 4, at);
      hmtx.setUint16(i * 4, Math.round(entries[i].advance * upem));
      const gid = original(entries[i]);
      if (gid !== null) hmtx.setInt16(i * 4 + 2, this.bearing(gid));
      else if (record.length > 0) hmtx.setInt16(i * 4 + 2, new DataView(record.buffer).getInt16(2));
    });

    const copy = (tag: string) => {
      const { offset, length } = this.table(tag);
      return this.bytes.slice(offset, offset + length);
    };
    const head = copy("head");
    new DataView(head.buffer).setUint32(8, 0); // the checksum of the font: set below
    new DataView(head.buffer).setInt16(50, 1); // long loca offsets
    const hhea = copy("hhea");
    new DataView(hhea.buffer).setUint16(34, count);
    const maxp = copy("maxp");
    const limits = new DataView(maxp.buffer);
    limits.setUint16(4, count);
    const most = Math.max(...entries.map(({ parts }) => parts.length));
    if (most > 1) {
      // Room for the glyphs of `compose`: points and contours (at 10 and 12), number of parts (28), and depth (30).
      const grow = (at: number, value: number) => limits.setUint16(at, Math.min(0xffff, Math.max(limits.getUint16(at), value)));
      for (const at of [10, 12]) grow(at, most * Math.max(limits.getUint16(at), limits.getUint16(at - 4)));
      grow(28, most);
      grow(30, limits.getUint16(30) + 1);
    }

    return assemble([
      ["glyf", glyf],
      ["head", head],
      ["hhea", hhea],
      ["hmtx", new Uint8Array(hmtx.buffer)],
      ["loca", new Uint8Array(loca.buffer)],
      ["maxp", maxp],
    ]);
  }
}

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    sum = (sum + (((bytes[i] << 24) | ((bytes[i + 1] ?? 0) << 16) | ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0)) >>> 0)) >>> 0;
  }
  return sum;
}

/** Write the tables (sorted by tag) into one font file. */
function assemble(tables: [string, Uint8Array][]): Uint8Array {
  const headerSize = 12 + tables.length * 16;
  const out = new Uint8Array(headerSize + tables.reduce((n, [, data]) => n + pad4(data.length), 0));
  const view = new DataView(out.buffer);
  const power = Math.floor(Math.log2(tables.length));
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  view.setUint16(6, 16 * 2 ** power);
  view.setUint16(8, power);
  view.setUint16(10, tables.length * 16 - 16 * 2 ** power);
  let at = headerSize;
  let head = 0;
  tables.forEach(([tag, data], i) => {
    const record = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[record + c] = tag.charCodeAt(c);
    view.setUint32(record + 4, checksum(data));
    view.setUint32(record + 8, at);
    view.setUint32(record + 12, data.length);
    out.set(data, at);
    if (tag === "head") head = at;
    at += pad4(data.length);
  });
  view.setUint32(head + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}
