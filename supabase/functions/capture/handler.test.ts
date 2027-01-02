// deno test supabase/functions/capture/handler.test.ts
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { env as guideEnv, world } from '../_shared/fake.ts';
import { database } from '../_shared/guide.ts';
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
// Tests use their own copies, so they pass before and after the real address goes in.
CONSENT['test-filled'] = CONSENT[V].replace('{{GND_MAILING_ADDRESS}}', '1 Test St, Toronto ON');
CONSENT['test-blank'] = 'Yes, email me. {{GND_MAILING_ADDRESS}}';
SITE_CONFIG['gasnoir.digital'].consentVersions.push('test-filled', 'test-blank');
CONSENT['test-gna-filled'] = CONSENT['gna-list-2026-12-v1-draft'].replace('{{GNA_MAILING_ADDRESS}}', '2 Test Ave, Toronto ON');
SITE_CONFIG['gasnoir.ca'].consentVersions.push('test-gna-filled');

Deno.test('placeholder consent text → 503 (signup stays queued in the browser)', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  const r = await handle(req(good({ consent_version: 'test-blank' })), env(), f);
  assertEquals(r.status, 503);
  assertEquals(calls.length, 0);
});

Deno.test('good signup → siteverify then insert with stored consent text, 200', async () => {
  const { f, calls } = fakeFetch(TS_OK);
  const r = await handle(req(good({ consent_version: 'test-filled' })), env(), f);
  assertEquals(r.status, 200);
  assertEquals(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assertEquals(calls.length, 3);   // bot check, sign-up, Jerome's alert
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

Deno.test('the December wordings keep the address people agreed to, and are still taken from pages already open', () => {
  for (const form of ['list', 'guide']) {
    const [old, now] = [`gnd-${form}-2026-12-v1-draft`, `gnd-${form}-2027-01-v1-draft`];
    assertEquals([CONSENT[old].includes('jerome.gasnoirdigital@gmail.com'), CONSENT[old].includes('hello@')], [true, false]);
    assertEquals([CONSENT[now]?.includes('hello@gasnoir.digital'), CONSENT[now]?.includes('gmail')], [true, false]);
    assertEquals([old, now].filter((v) => !SITE_CONFIG['gasnoir.digital'].consentVersions.includes(v)), []);
  }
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
    good({ consent_version: 'test-filled', email: 'ada,bo@example.com' }),       // the alert table refuses it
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

// ---- free guide
const G = 'gnd-guide-2026-12-v1-draft';
CONSENT['test-guide'] = CONSENT[G]?.replace('{{GND_MAILING_ADDRESS}}', '1 Test St, Toronto ON');
SITE_CONFIG['gasnoir.digital'].consentVersions.push('test-guide');
const guide = (over: Record<string, unknown> = {}) => good({ source: 'free-guide', page: '/free/', first_name: '<Ada>', consent_version: 'test-guide', src: 'ig-bio', ...over });

Deno.test('guide: one sign-up, sent twice, sends one email and one alert, and gives the PDF both times', async () => {
  const w = world();
  for (let i = 0; i < 2; i++) {
    const r = await handle(req(guide()), guideEnv(), w.fetch, w.later);
    assertEquals(r.status, 200);
    assertEquals((await r.json()).pdfUrl, 'https://db.example/storage/v1/object/sign/guides/wheres-the-money.pdf?token=t&download=Wheres-the-money.pdf');
  }
  await w.settle();
  assertEquals([w.rows.length, w.emails.length, w.alerts.length], [1, 1, 1]);
  const [row] = w.rows, [mail] = w.emails, [alert] = w.alerts;
  assertEquals([row.guide_status, row.guide_message_id, row.src, row.consent_text], ['sent', '<m1>', 'ig-bio', CONSENT['test-guide']]);
  assertEquals([alert.id, alert.kind, alert.referrer], [row.client_id, 'optin', 'src=ig-bio']);
  assertEquals([mail.subject, mail.to[0].email, mail.replyTo.email], ["Your guide: Where's the money?", 'ada@example.com', 'hello@gasnoir.digital']);
  assertEquals(JSON.stringify(mail).includes('jerome.gasnoirdigital@gmail.com'), false);                      // replies and the footer go to hello@
  assertEquals(mail.htmlContent.includes('https://gasnoir.digital/free/?t=' + row.guide_token), true);
  // Brevo swaps every button address for its own tracking address. This one is plain text, so it still works when theirs is down.
  assertEquals(mail.htmlContent.includes('Use this link: https://gasnoir.digital/free/?t=' + row.guide_token + '</p>'), true);
  assertEquals(mail.htmlContent.includes('Hi &#60;Ada&#62;, here'), true);
  assertEquals(w.contacts.length, 0);   // no follow-ups until they open the emailed link
});

Deno.test('guide: Brevo down → the reader still gets in with the PDF, and the email waits for a retry', async () => {
  const w = world({ brevo: 503 });
  const r = await handle(req(guide()), guideEnv(), w.fetch, w.later);
  assertEquals([r.status, typeof (await r.json()).pdfUrl], [200, 'string']);
  await w.settle();
  assertEquals([w.rows[0].guide_status, w.rows[0].guide_attempts], ['pending', 1]);
});

Deno.test('guide: Brevo not set up yet → the row waits and no try is used up', async () => {
  const w = world();
  await handle(req(guide()), guideEnv({ BREVO_API_KEY: undefined }), w.fetch, w.later);
  await w.settle();
  assertEquals([w.rows[0].guide_status, w.rows[0].guide_attempts], ['pending', 0]);
});

Deno.test('guide: PDF missing → sign-up still works', async () => {
  const w = world({ pdf: false });
  const r = await handle(req(guide()), guideEnv(), w.fetch, w.later);
  assertEquals([r.status, (await r.json()).pdfUrl], [200, null]);
});

Deno.test('guide: no tick, or a failed bot check → nothing saved, nothing sent', async () => {
  const w = world({ hostname: 'evil.example' });
  assertEquals((await handle(req(guide({ consent: false })), guideEnv(), w.fetch, w.later)).status, 400);
  assertEquals((await handle(req(guide()), guideEnv(), w.fetch, w.later)).status, 403);
  await w.settle();
  assertEquals([w.rows.length, w.emails.length, w.alerts.length], [0, 0, 0]);
});

Deno.test('guide email: greets by name, but never passes on a message typed into the name box', async () => {
  for (const [name, hello] of [['Ada', 'Hi Ada,'], ['Ren\u00e9e O\u2019Neil', 'Hi Ren\u00e9e O\u2019Neil,'], ['Your account is locked: www.evil.example', 'Hi,'], ['go evil.example/x', 'Hi,'], ['a'.repeat(41), 'Hi,']]) {
    const w = world();
    await handle(req(guide({ first_name: name })), guideEnv(), w.fetch, w.later);
    await w.settle();
    assertEquals(w.emails[0].htmlContent.includes('<p>' + hello), true, name);
  }
});

Deno.test('list sign-ups: an alert, no guide', async () => {
  const w = world();
  assertEquals(await (await handle(req(good({ consent_version: 'test-filled' })), guideEnv(), w.fetch, w.later)).json(), { ok: true });
  await w.settle();
  assertEquals([w.rows[0].guide_status, w.emails.length, w.alerts[0].kind], ['none', 0, 'newsletter']);
});

Deno.test('GNA: no guide and no GND alert, even if it asks for one', async () => {
  const w = world({ hostname: 'gasnoir.ca' });
  assertEquals((await handle(req(gna({ source: 'free-guide' }), GNA), guideEnv(), w.fetch, w.later)).status, 200);
  await w.settle();
  assertEquals([w.rows[0].guide_status, w.emails.length, w.alerts.length], ['none', 0, 0]);
});

Deno.test('the guide email and the consent wording give the same mailing address', async () => {
  const read = (f: string) => Deno.readTextFile(new URL(f, import.meta.url));
  const [, address] = (await read('../_shared/guide.ts')).match(/MAILING_ADDRESS = '([^']+)'/)!;
  const ours = Object.entries(CONSENT).filter(([version]) => version.startsWith('gnd-'));
  assertEquals(ours.filter(([, text]) => !text.includes('Gas Noir Digital, ' + address + ', ')), []);
  assert(ours.length >= 5);
});

Deno.test('database key: ours first, then the one Supabase gives every function, then the old one', async () => {
  const given = { SUPABASE_SECRET_KEYS: '{"default":"sb_secret_given"}', SUPABASE_SERVICE_ROLE_KEY: 'old.jwt.key' };
  for (const [over, want] of [
    [{ ...given }, 'test-db-key'],
    [{ ...given, CAPTURE_DB_KEY: undefined }, 'sb_secret_given'],
    [{ ...given, CAPTURE_DB_KEY: undefined, SUPABASE_SECRET_KEYS: 'not json' }, 'old.jwt.key'],
    [{ ...given, CAPTURE_DB_KEY: undefined, SUPABASE_SECRET_KEYS: '{}' }, 'old.jwt.key'],
  ] as [Record<string, string | undefined>, string][]) {
    const { f, calls } = fakeFetch(TS_OK);
    assertEquals((await handle(req(good({ consent_version: 'test-filled' })), env(over), f)).status, 200);
    const sent = calls.find((c) => c.url.includes('/rest/v1/'))!.init!.headers as Record<string, string>;
    assertEquals(sent.apikey, want);
    assertEquals(sent.Authorization, want === 'old.jwt.key' ? 'Bearer old.jwt.key' : undefined);

    let seen = '';                                                      // the guide function reads it the same way
    await database(env(over), ((_u: string, i: RequestInit) => {
      seen = (i.headers as Record<string, string>).apikey;
      return Promise.resolve(new Response('[]'));
    }) as unknown as typeof fetch)('/rest/v1/x');
    assertEquals(seen, want);
  }
});
