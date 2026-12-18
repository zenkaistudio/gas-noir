// deno test supabase/functions/capture/handler.test.ts
import { assertEquals } from 'jsr:@std/assert@1';
import { CONSENT, handle, SITE_CONFIG } from './handler.ts';

const V = 'gnd-list-2026-12-v1-draft';
const ORIGIN = 'https://gasnoir.digital';
const env = (over: Record<string, string | undefined> = {}) => {
  const m: Record<string, string | undefined> = { TURNSTILE_SECRET: 'ts-secret-test', SUPABASE_URL: 'https://db.example', CAPTURE_DB_KEY: 'test-db-key', ...over };
  return { get: (k: string) => m[k] };
};
const good = (over: Record<string, unknown> = {}) => ({
  site: 'gasnoir.digital', client_id: '11111111-1111-4111-8111-111111111111', email: 'Ada@Example.com',
  consent: true, consent_version: V, source: 'blog-newsletter', location: 'inline', page: '/blog/',
  elapsed_ms: 5000, website: '', turnstile_token: 'tok', ...over,
});
const req = (body: unknown, origin: string | null = ORIGIN, method = 'POST') =>
  new Request('https://fn.example/capture', {
    method, headers: origin ? { Origin: origin, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
function fakeFetch(siteverify: unknown, dbStatus = 201) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('siteverify')) return new Response(JSON.stringify(siteverify), { status: 200 });
    return new Response(null, { status: dbStatus });
  }) as typeof fetch;
  return { f, calls };
}
const TS_OK = { success: true, hostname: 'gasnoir.digital' };
// The shipped consent texts still have address placeholders; tests use filled copies.
CONSENT['test-filled'] = CONSENT[V].replace('{{GND_MAILING_ADDRESS}}', '1 Test St, Toronto ON');
SITE_CONFIG['gasnoir.digital'].consentVersions.push('test-filled');
CONSENT['test-gna-filled'] = CONSENT['gna-list-2026-12-v1-draft'].replace('{{GNA_MAILING_ADDRESS}}', '2 Test Ave, Toronto ON');
SITE_CONFIG['gasnoir.ca'].consentVersions.push('test-gna-filled');

Deno.test('placeholder consent text → 503 (signup stays queued in the browser)', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  const r = await handle(req(good()), env(), f);
  assertEquals(r.status, 503);
  assertEquals(calls.length, 0);
});

Deno.test('good signup → siteverify then insert with stored consent text, 200', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  const r = await handle(req(good({ consent_version: 'test-filled' })), env(), f);
  assertEquals(r.status, 200);
  assertEquals(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assertEquals(calls.length, 2);
  assertEquals(calls[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assertEquals(calls[1].url, 'https://db.example/rest/v1/cap_signups?on_conflict=client_id');
  const row = JSON.parse(String(calls[1].init!.body));
  assertEquals(row.email, 'ada@example.com');
  assertEquals(row.consent_text, CONSENT['test-filled']);
  assertEquals(row.sync_status, 'held');
  assertEquals('ip' in row, false);
  const h = calls[1].init!.headers as Record<string, string>;
  assertEquals(h.apikey, 'test-db-key');
  assertEquals(h.Authorization, undefined);
});

Deno.test('wrong or missing origin → 403, nothing called', async () => {
  for (const o of ['https://evil.example', null]) {
    const { f, calls } = fakeFetch(TS_OK);
    const r = await handle(req(good({ consent_version: 'test-filled' }), o), env(), f);
    assertEquals(r.status, 403);
    assertEquals(r.headers.get('Access-Control-Allow-Origin'), null);
    assertEquals(calls.length, 0);
  }
});

Deno.test('preflight only for allowed origin', async () => {
  const ok = await handle(req(null, ORIGIN, 'OPTIONS'), env());
  assertEquals(ok.status, 204);
  assertEquals(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const bad = await handle(req(null, 'https://evil.example', 'OPTIONS'), env());
  assertEquals(bad.status, 403);
});

Deno.test('honeypot → 422, nothing called', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  assertEquals((await handle(req(good({ website: 'http://spam', consent_version: 'test-filled' })), env(), f)).status, 422);
  assertEquals(calls.length, 0);
});

Deno.test('too fast → 429 too_fast (browser keeps it queued), nothing called', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  const r = await handle(req(good({ elapsed_ms: 300, consent_version: 'test-filled' })), env(), f);
  assertEquals(r.status, 429);
  assertEquals((await r.json()).error, 'too_fast');
  assertEquals(calls.length, 0);
});

Deno.test('stored consent names the monitored gmail, not hello@', () => {
  assertEquals(CONSENT['gnd-list-2026-12-v1-draft'].includes('jerome.gasnoirdigital@gmail.com'), true);
  assertEquals(CONSENT['gnd-list-2026-12-v1-draft'].includes('hello@'), false);
});

Deno.test('Turnstile fail, wrong hostname or missing token → 403, no insert', async () => {
  for (const [sv, body] of [
    [{ success: false, 'error-codes': ['invalid-input-response'] }, good({ consent_version: 'test-filled' })],
    [{ success: true, hostname: 'evil.example' }, good({ consent_version: 'test-filled' })],
    [TS_OK, good({ consent_version: 'test-filled', turnstile_token: '' })],
  ] as const) {
    const { f, calls } = fakeFetch(sv);
    assertEquals((await handle(req(body), env(), f)).status, 403);
    assertEquals(calls.filter((c) => c.url.includes('cap_signups')).length, 0);
  }
});

Deno.test('bad fields → 400', async () => {
  for (const b of [
    good({ consent_version: 'test-filled', email: 'nope' }),
    good({ consent_version: 'test-filled', consent: false }),
    good({ consent_version: 'unknown' }),
    good({ consent_version: 'test-filled', site: 'other.site' }),
    good({ consent_version: 'test-filled', client_id: 'x' }),
    good({ consent_version: 'test-filled', page: 'https://x' }),
  ]) {
    const { f } = fakeFetch(TS_OK);
    assertEquals((await handle(req(b), env(), f)).status, 400);
  }
});

Deno.test('missing secrets → 503', async () => {
  const { f } = fakeFetch(TS_OK);
  assertEquals((await handle(req(good({ consent_version: 'test-filled' })), env({ TURNSTILE_SECRET: undefined }), f)).status, 503);
});

Deno.test('db error → 500 (browser keeps it queued)', async () => {
  const { f } = fakeFetch(TS_OK, 500);
  assertEquals((await handle(req(good({ consent_version: 'test-filled' })), env(), f)).status, 500);
});

const GNA = 'https://gasnoir.ca';
const gna = (over: Record<string, unknown> = {}) => good({ site: 'gasnoir.ca', consent_version: 'test-gna-filled', source: 'gna-footer', location: 'footer', page: '/', ...over });

Deno.test('GNA: gasnoir.ca origin → preflight 204, signup stored with GNA consent text, site, own secret', async () => {
  const pre = await handle(req(null, GNA, 'OPTIONS'), env());
  assertEquals(pre.status, 204);
  assertEquals(pre.headers.get('Access-Control-Allow-Origin'), GNA);
  const { f, calls } = fakeFetch({ success: true, hostname: 'gasnoir.ca' });
  const r = await handle(req(gna(), GNA), env({ TURNSTILE_SECRET_GNA: 'gna-ts-secret' }), f);
  assertEquals(r.status, 200);
  assertEquals(r.headers.get('Access-Control-Allow-Origin'), GNA);
  assertEquals((calls[0].init!.body as FormData).get('secret'), 'gna-ts-secret');
  const row = JSON.parse(String(calls[1].init!.body));
  assertEquals([row.site, row.source, row.location, row.consent_version], ['gasnoir.ca', 'gna-footer', 'footer', 'test-gna-filled']);
  assertEquals(row.consent_text, CONSENT['test-gna-filled']);
});

Deno.test('GNA: falls back to TURNSTILE_SECRET when no GNA secret is set', async () => {
  const { f, calls } = fakeFetch({ success: true, hostname: 'gasnoir.ca' });
  assertEquals((await handle(req(gna(), GNA), env(), f)).status, 200);
  assertEquals((calls[0].init!.body as FormData).get('secret'), 'ts-secret-test');
});

Deno.test('GNA: shipped wording still has its address placeholder → 503 (stays queued)', async () => {
  const { f, calls } = fakeFetch({ success: true, hostname: 'gasnoir.ca' });
  assertEquals((await handle(req(gna({ consent_version: 'gna-list-2026-12-v1-draft' }), GNA), env(), f)).status, 503);
  assertEquals(calls.length, 0);
});

Deno.test('GNA: sites cannot cross — wrong origin, wrong consent version, or a gasnoir.digital token', async () => {
  const { f } = fakeFetch({ success: true, hostname: 'gasnoir.ca' });
  assertEquals((await handle(req(gna(), ORIGIN), env(), f)).status, 400);                                    // GND origin posting a GNA site
  assertEquals((await handle(req(gna({ consent_version: 'test-filled' }), GNA), env(), f)).status, 400);   // GND wording on GNA
  const t2 = fakeFetch({ success: true, hostname: 'gasnoir.digital' });
  assertEquals((await handle(req(gna(), GNA), env(), t2.f)).status, 403);                                  // token from the other site
});
