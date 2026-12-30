// Flyers. The browser already makes a clean JPEG (js/photo.js), but anybody can call us directly, so the real bytes get checked here.
const MAX = 700 * 1024;

/* Reads a JPEG piece by piece, in every place a picture can carry notes. Gives back the picture, without anything stuck on behind it,
   or what's wrong: 'type' (not a whole JPEG), 'size', 'location'. */
export function checkFlyer(given: unknown): Uint8Array<ArrayBuffer> | 'type' | 'size' | 'location' {
  let b: Uint8Array<ArrayBuffer>;
  try { b = Uint8Array.from(atob(String(given)), (c) => c.charCodeAt(0)); } catch { return 'type'; }
  if (b.length > MAX) return 'size';
  if (b[0] !== 0xff || b[1] !== 0xd8) return 'type';
  const view = new DataView(b.buffer);
  let at = 2, picture = false;
  for (;;) {
    if (b[at] !== 0xff) return 'type';                                                // not a marker, or the file is cut off
    while (b[at] === 0xff) at++;
    const marker = b[at++];
    if (marker === 0xd9) return picture ? b.slice(0, at) : 'type';                    // the end
    if (at + 2 > b.length) return 'type';
    const next = at + view.getUint16(at);
    if (marker === 0xe1 && hasLocation(b.subarray(at + 2, next))) return 'location';
    at = next;
    if (marker !== 0xda) continue;
    picture = true;                                                                   // the picture itself, up to the next marker
    while (at < b.length && !(b[at] === 0xff && b[at + 1] !== 0 && !(b[at + 1] >= 0xd0 && b[at + 1] <= 0xd7))) at++;
  }
}

/* A phone writes where a photo was taken in one of two places: the GPS tag in its EXIF list, or an XMP text. Other tags are harmless:
   an iPhone may add its own to any picture it saves. */
function hasLocation(notes: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(notes);
  if (!text.startsWith('Exif\0\0')) return /GPS\w*(Lat|Long)itude/.test(text);
  const list = new DataView(notes.buffer, notes.byteOffset + 6, notes.length - 6), little = text[6] === 'I';
  try {
    const start = list.getUint32(4, little), count = list.getUint16(start, little);
    for (let i = 0; i < count; i++) if (list.getUint16(start + 2 + i * 12, little) === 0x8825) return true;
    return false;
  } catch { return true; }                                                            // a broken list could hide one
}
