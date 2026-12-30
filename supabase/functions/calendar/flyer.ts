// Flyers. The browser already makes a clean JPEG (js/photo.js), but anybody can call us directly, so the real bytes get checked here.
import type { Row } from '../_shared/guide.ts';
import type { Call } from './outbox.ts';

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

// ---- where they're kept: cal-pending is private, cal-flyers is what the page shows

/* A new flyer always gets a new name, so nobody sees an old one from a cache. */
export async function saveFlyer(c: Call, event: string, picture: Uint8Array<ArrayBuffer>): Promise<string> {
  const path = `${event}/${crypto.randomUUID().slice(0, 8)}.jpg`;
  await c.db('/storage/v1/object/cal-pending/' + path, 'POST', new Blob([picture], { type: 'image/jpeg' }));
  return path;
}

/* Fine if they're already gone. */
export async function dropFlyers(c: Call, bucket: 'cal-pending' | 'cal-flyers', paths: (string | null)[]) {
  const prefixes = paths.filter(Boolean);
  if (prefixes.length) await c.db('/storage/v1/object/' + bucket, 'DELETE', { prefixes });
}

/* A private flyer's address that works until `ends`. Null when there's none, or Storage can't be reached. */
export async function flyerLink(c: Call, path: string | null, ends: number): Promise<string | null> {
  if (!path) return null;
  try {
    const { signedURL } = await c.db('/storage/v1/object/sign/cal-pending/' + path, 'POST', { expiresIn: Math.ceil((ends - c.now()) / 1000) }) as Row;
    return c.env.get('SUPABASE_URL')!.replace(/\/+$/, '') + '/storage/v1' + signedURL;
  } catch { return null; }
}

/* One change to an event, with a new flyer if there is one. The picture goes up first. If the change doesn't happen, it comes down again. */
export async function change(c: Call, id: string, rev: number, action: string, p: Row, picture?: Uint8Array<ArrayBuffer>): Promise<{ result: string; event: Row }> {
  const flyer_path = picture && await saveFlyer(c, id, picture);
  const out = await c.rpc('cal_decide', { p_id: id, p_rev: rev, p_action: action, p: flyer_path ? { ...p, flyer_path } : p });
  if (flyer_path && out.result !== 'ok') await dropFlyers(c, 'cal-pending', [flyer_path]);
  return out;
}

/* Makes the public folder match: the flyer of an approved or cancelled event, and nothing else. Then writes down what's really there,
   so whatever didn't work is found again by cal_flyers_due. The wanted name is cleared first too: a copy that worked but wasn't
   written down would block the next one. */
export async function matchFlyer(c: Call, f: Row) {
  let there = f.flyer_public;
  if (f.wanted !== there) {
    await dropFlyers(c, 'cal-flyers', [there, f.wanted]);
    there = f.wanted && await c.db('/storage/v1/object/copy', 'POST', { bucketId: 'cal-pending', sourceKey: f.wanted, destinationBucket: 'cal-flyers', destinationKey: f.wanted })
      .then(() => f.wanted, () => null);
  }
  const gone = await dropFlyers(c, 'cal-pending', f.flyer_trash).then(() => f.flyer_trash, () => []);
  await c.rpc('cal_flyer_done', { p_id: f.id, p_public: there, p_gone: gone });
  if (there !== f.wanted || gone !== f.flyer_trash) throw new Error('flyer not finished');
}
