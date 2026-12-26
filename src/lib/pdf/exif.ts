// Reads and removes the EXIF orientation of a JPEG. No pdf-lib here, so a worker can use it.

/** 1 = upright. 2 to 8 = mirrored and turned, as in the EXIF standard. */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const ORIENTATION_TAG = 0x0112;
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"

/** Position of the orientation value in the file, and its byte order. */
function findOrientation(bytes: Uint8Array): { at: number; littleEndian: boolean } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  let at = 2;
  // Header segments: 0xFF, marker, length (2 bytes, with the length field), data. The image data starts at 0xDA.
  while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
    if (bytes[at + 1] === 0xff) {
      at++; // fill byte
      continue;
    }
    const start = at + 4;
    const end = at + 2 + view.getUint16(at + 2);
    const tiff = start + EXIF.length;
    if (bytes[at + 1] === 0xe1 && end <= bytes.length && tiff + 8 <= end && EXIF.every((b, i) => bytes[start + i] === b)) {
      const byteOrder = view.getUint16(tiff);
      const littleEndian = byteOrder === 0x4949;
      // Browsers obey only a correct tag.
      if ((!littleEndian && byteOrder !== 0x4d4d) || view.getUint16(tiff + 2, littleEndian) !== 42) return null;
      const ifd = tiff + view.getUint32(tiff + 4, littleEndian);
      if (ifd + 2 > end) return null;
      const count = view.getUint16(ifd, littleEndian);
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) return null;
        if (view.getUint16(entry, littleEndian) !== ORIENTATION_TAG) continue;
        const isShort = view.getUint16(entry + 2, littleEndian) === 3 && view.getUint32(entry + 4, littleEndian) === 1;
        return isShort ? { at: entry + 8, littleEndian } : null;
      }
      return null;
    }
    at = end;
  }
  return null;
}

export function jpegOrientation(bytes: Uint8Array): Orientation {
  const found = findOrientation(bytes);
  if (!found) return 1;
  const value = new DataView(bytes.buffer, bytes.byteOffset).getUint16(found.at, found.littleEndian);
  return value >= 1 && value <= 8 ? (value as Orientation) : 1;
}

/** The same JPEG with the orientation set to upright, so that a browser decodes the pixels as they are stored. */
export function withoutOrientation(bytes: Uint8Array): Uint8Array {
  const found = findOrientation(bytes);
  if (!found) return bytes;
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint16(found.at, 1, found.littleEndian);
  return copy;
}
