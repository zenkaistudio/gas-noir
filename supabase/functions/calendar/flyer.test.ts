import { assert, assertEquals } from 'jsr:@std/assert@1';
import { SAMPLE_JPEG } from '../_shared/stage.ts';
import { checkFlyer } from './flyer.ts';

const JPEG = Uint8Array.from(atob(SAMPLE_JPEG), (c) => c.charCodeAt(0));

const base64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const join = (...parts: (Uint8Array | number[] | string)[]) => new Uint8Array(parts.flatMap((p) => typeof p === 'string' ? [...new TextEncoder().encode(p)] : [...p]));
const u16 = (n: number) => [n >> 8, n & 255];
/* The picture with one more block of notes in it, right after the start or right before the end. */
const block = (marker: number, body: Uint8Array) => join([0xff, marker], u16(body.length + 2), body);
const noted = (marker: number, body: Uint8Array) => join(JPEG.slice(0, 2), block(marker, body), JPEG.slice(2));
const late = (marker: number, body: Uint8Array) => join(JPEG.slice(0, -2), block(marker, body), JPEG.slice(-2));
/* The picture, made exactly this big with blocks of comment. */
function padded(size: number): Uint8Array {
  const blocks = [];
  for (let left = size - JPEG.length; left; ) { const n = left > 65_000 ? 60_000 : left; blocks.push(block(0xfe, new Uint8Array(n - 4))); left -= n; }
  return join(JPEG.slice(0, 2), ...blocks, JPEG.slice(2));
}
/* An EXIF list: every tag as [number, value], written the way iPhones do (big end first) or the other way round. */
function exif(tags: [number, number][], little = false): Uint8Array {
  const n16 = (n: number) => little ? u16(n).reverse() : u16(n), n32 = (n: number) => little ? [...n16(n), 0, 0] : [0, 0, ...n16(n)];
  return join('Exif\0\0', little ? 'II' : 'MM', n16(42), n32(8), n16(tags.length), ...tags.map(([tag, v]) => [...n16(tag), ...n16(4), ...n32(1), ...n32(v)]), n32(0));
}
const APPLE: [number, number][] = [[0x010f, 5], [0x0112, 1], [0x8769, 38]], GPS: [number, number] = [0x8825, 60];     // maker, which way is up, more tags
const check = (b: Uint8Array) => { const r = checkFlyer(base64(b)); return typeof r === 'string' ? r : 'ok'; };

Deno.test('U5: a real JPEG passes, byte for byte, with or without harmless Apple tags', () => {
  assertEquals(checkFlyer(base64(JPEG)), JPEG);
  const phone = noted(0xe1, exif(APPLE));
  assertEquals(checkFlyer(base64(phone)), phone);
  assertEquals(check(noted(0xe2, join('ICC_PROFILE\0', [1, 1]))), 'ok');
});

Deno.test('U5: a JPEG that says where it was taken is refused, wherever it says it', () => {
  assertEquals(check(noted(0xe1, exif([...APPLE, GPS]))), 'location');
  assertEquals(check(noted(0xe1, exif([GPS], true))), 'location');
  assertEquals(check(late(0xe1, exif([GPS]))), 'location');                          // after the picture data
  assertEquals(check(noted(0xe1, join('http://ns.adobe.com/xap/1.0/\0', '<rdf:Description exif:GPSLatitude="43,39.2N"/>'))), 'location');
  assertEquals(check(noted(0xe1, exif(APPLE).slice(0, 20))), 'location');             // a list that breaks off could hide one
});

Deno.test('U5: anything stuck on behind the picture is left out, a second photo with its own location included', () => {
  assertEquals(checkFlyer(base64(join(JPEG, noted(0xe1, exif([GPS]))))), JPEG);
});

Deno.test('U5: a renamed PNG, an SVG, a cut-off file, an oversize one and plain nonsense are refused', () => {
  assertEquals(check(join([0x89], 'PNG\r\n', [0x1a, 0x0a], new Uint8Array(40))), 'type');
  assertEquals(check(join('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), 'type');
  for (const cut of [2, 3, 4, 5, 30, JPEG.length - 2, JPEG.length - 1]) assertEquals(check(JPEG.slice(0, cut)), 'type', 'cut at ' + cut);
  assertEquals(check(join([0xff, 0xd8, 0xff, 0xd9])), 'type');                        // no picture in it
  for (const x of ['', 'not base64!', 'data:image/jpeg;base64,' + base64(JPEG), 7, {}]) assertEquals(checkFlyer(x), 'type');
  assertEquals([check(padded(700 * 1024)), check(padded(700 * 1024 + 1))], ['ok', 'size']);
  assert(base64(padded(700 * 1024)).length + 20_000 < 1_100_000);                     // the biggest flyer fits in the biggest request
});
