// The part of HarfBuzz (https://harfbuzz.github.io, MIT) that the text engine
// needs, called directly on the exports of harfbuzz.wasm from the harfbuzzjs
// package. HarfBuzz turns characters into positioned glyphs: it joins Arabic
// letters, puts Thai and Vietnamese marks in place, and applies kerning.
// No paths and no loading here: src/lib/text/browser-engine.ts fetches the wasm.

interface HarfBuzzExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  malloc(size: number): number;
  free(ptr: number): void;
  hb_blob_create(data: number, length: number, mode: number, userData: number, destroy: number): number;
  hb_blob_destroy(blob: number): void;
  hb_face_create(blob: number, index: number): number;
  hb_face_get_upem(face: number): number;
  hb_font_create(face: number): number;
  hb_font_get_nominal_glyph(font: number, unicode: number, glyphPtr: number): number;
  hb_buffer_create(): number;
  hb_buffer_destroy(buffer: number): void;
  hb_buffer_set_cluster_level(buffer: number, level: number): void;
  hb_buffer_set_direction(buffer: number, direction: number): void;
  hb_buffer_guess_segment_properties(buffer: number): void;
  hb_buffer_add_utf16(buffer: number, text: number, length: number, itemOffset: number, itemLength: number): void;
  hb_buffer_get_length(buffer: number): number;
  hb_buffer_get_glyph_infos(buffer: number, lengthPtr: number): number;
  hb_buffer_get_glyph_positions(buffer: number, lengthPtr: number): number;
  hb_shape(font: number, buffer: number, features: number, featureCount: number): void;
}

const MEMORY_MODE_WRITABLE = 2;
const DIRECTION_LTR = 4;
const DIRECTION_RTL = 5;
/** Each character keeps its own cluster (also a mark), so a glyph can name the exact character it shows. */
const CLUSTER_MONOTONE_CHARACTERS = 1;
/** Bytes of hb_glyph_info_t and of hb_glyph_position_t. */
const RECORD = 20;
const WASM_PAGE = 65536;

/** One glyph of a shaped run. Lengths are in units of the em (1 = the font size). */
export interface ShapedGlyph {
  gid: number;
  /** Index in the text of the first UTF-16 unit that this glyph shows. */
  cluster: number;
  advance: number;
  dx: number;
  dy: number;
}

export interface ShapingFont {
  /** Glyph of one code point, or 0 when the font does not have it. */
  glyphOf(codePoint: number): number;
  /** Glyphs of `text` in visual order (left to right), also for a right-to-left run. */
  shape(text: string, rtl: boolean): ShapedGlyph[];
}

export interface HarfBuzz {
  createFont(bytes: Uint8Array): ShapingFont;
}

export async function createHarfBuzz(wasm: BufferSource): Promise<HarfBuzz> {
  let memory: WebAssembly.Memory | null = null;
  // harfbuzz.wasm asks for these five functions of its Emscripten runtime. Only the memory growth does something.
  const { instance } = await WebAssembly.instantiate(wasm, {
    wasi_snapshot_preview1: { proc_exit: () => {} },
    env: {
      _emscripten_runtime_keepalive_clear: () => {},
      _setitimer_js: () => 0,
      _abort_js: () => {
        throw new Error("HarfBuzz stopped");
      },
      emscripten_resize_heap: (size: number) => {
        try {
          memory!.grow(Math.ceil((size - memory!.buffer.byteLength) / WASM_PAGE));
          return 1;
        } catch {
          return 0;
        }
      },
    },
  });
  const hb = instance.exports as unknown as HarfBuzzExports;
  memory = hb.memory;
  hb.__wasm_call_ctors();

  const createFont = (bytes: Uint8Array): ShapingFont => {
    const data = hb.malloc(bytes.length);
    new Uint8Array(hb.memory.buffer).set(bytes, data);
    const blob = hb.hb_blob_create(data, bytes.length, MEMORY_MODE_WRITABLE, 0, 0);
    const face = hb.hb_face_create(blob, 0);
    const upem = hb.hb_face_get_upem(face) || 1000;
    const font = hb.hb_font_create(face);
    const nominal = new Map<number, number>();

    return {
      glyphOf(codePoint) {
        let gid = nominal.get(codePoint);
        if (gid === undefined) {
          const out = hb.malloc(4);
          const found = hb.hb_font_get_nominal_glyph(font, codePoint, out);
          gid = found ? new DataView(hb.memory.buffer).getUint32(out, true) : 0;
          hb.free(out);
          nominal.set(codePoint, gid);
        }
        return gid;
      },
      shape(text, rtl) {
        const chars = hb.malloc(Math.max(2, text.length * 2));
        const units = new DataView(hb.memory.buffer);
        for (let i = 0; i < text.length; i++) units.setUint16(chars + i * 2, text.charCodeAt(i), true);

        const buffer = hb.hb_buffer_create();
        hb.hb_buffer_set_cluster_level(buffer, CLUSTER_MONOTONE_CHARACTERS);
        hb.hb_buffer_add_utf16(buffer, chars, text.length, 0, text.length);
        hb.hb_buffer_set_direction(buffer, rtl ? DIRECTION_RTL : DIRECTION_LTR);
        hb.hb_buffer_guess_segment_properties(buffer); // the script; the direction is set already
        hb.hb_shape(font, buffer, 0, 0);

        const count = hb.hb_buffer_get_length(buffer);
        const infos = hb.hb_buffer_get_glyph_infos(buffer, 0);
        const positions = hb.hb_buffer_get_glyph_positions(buffer, 0);
        const view = new DataView(hb.memory.buffer);
        const glyphs: ShapedGlyph[] = [];
        for (let i = 0; i < count; i++) {
          const info = infos + i * RECORD;
          const position = positions + i * RECORD;
          glyphs.push({
            gid: view.getUint32(info, true),
            cluster: view.getUint32(info + 8, true),
            advance: view.getInt32(position, true) / upem,
            dx: view.getInt32(position + 8, true) / upem,
            dy: view.getInt32(position + 12, true) / upem,
          });
        }
        hb.hb_buffer_destroy(buffer);
        hb.free(chars);
        return glyphs;
      },
    };
  };

  return { createFont };
}
