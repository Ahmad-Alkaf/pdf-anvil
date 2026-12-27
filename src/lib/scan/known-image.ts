/** True for the first bytes of a JPEG, a PNG, or a WebP file. Each browser can read these, so a photo that does not open is damaged. */
export function isKnownImage(bytes: Uint8Array): boolean {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  return start.startsWith("\xff\xd8") || start.startsWith("\x89PNG") || /^RIFF[^]{4}WEBP/.test(start);
}
