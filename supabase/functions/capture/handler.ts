// capture — email list signups → public.cap_signups, for gasnoir.digital (GND) and gasnoir.ca (GNA)
// Browser (GND js/signup.js, GNA js/list-signup.js) → this function → table. Nothing else writes the table.
// Checks, in order: CORS origin, method, body size, honeypot + "too fast", field
// validation, consent version, Turnstile siteverify (server-side), then insert.
// Source 'free-guide' also emails the guide (../_shared/guide.ts) and returns the PDF link.
// Every other gasnoir.digital form gets "Confirm your email" while confirm_on is on in cal_state. Nobody joins a list before they confirm.
// No IP address is stored or sent anywhere.

import { canSend, claimEmail, type Database, database, databaseKey, type Env, isEmail, pdfLink, type Row, sendEmail, sendWaiting, tellJerome } from '../_shared/guide.ts';

type Fetch = typeof fetch;

// One entry per site. A request must come from one of its site's origins, carry one of its
// site's consent versions, and its Turnstile token must have been issued on one of its hostnames.
// secretEnv: that site's Turnstile secret; falls back to TURNSTILE_SECRET (one widget may list both domains).
interface SiteCfg { origins: string[]; hostnames: string[]; consentVersions: string[]; secretEnv: string }
export const SITE_CONFIG: Record<string, SiteCfg> = {
  'gasnoir.digital': {
    origins: ['https://gasnoir.digital', 'https://www.gasnoir.digital'],
    hostnames: ['gasnoir.digital', 'www.gasnoir.digital'],
    consentVersions: ['gnd-list-2026-12-v1-draft', 'gnd-guide-2026-12-v1-draft', 'gnd-list-2027-01-v1-draft', 'gnd-guide-2027-01-v1-draft', 'gnd-events-2027-01-v1-draft', 'gnd-join-2027-01-v1-draft', 'gnd-rsvp-2027-01-v1-draft'],
    secretEnv: 'TURNSTILE_SECRET',
  },
  'gasnoir.ca': {
    origins: ['https://gasnoir.ca'],            // add https://www.gasnoir.ca here if www ever serves the store
    hostnames: ['gasnoir.ca'],
    consentVersions: ['gna-list-2026-12-v1-draft'],
    secretEnv: 'TURNSTILE_SECRET_GNA',
  },
};
export const SITES = Object.keys(SITE_CONFIG);
export const ALLOWED_ORIGINS = SITES.flatMap((s) => SITE_CONFIG[s].origins);
export const ALLOWED_HOSTNAMES = SITES.flatMap((s) => SITE_CONFIG[s].hostnames);
const LOCATIONS = ['hero', 'inline', 'footer', 'popup', 'exit', 'nav', 'sticky'];
const MIN_ELAPSED_MS = 2000;
const MAX_BODY = 4096;

// DRAFT consent wording — not lawyer-reviewed (SOP Phase 6, "Default consent line").
// Must equal consentText() in js/signup.js (tests/signup.test.cjs checks). Stored verbatim with every row. Change the wording → add a NEW version key; never edit an old one.
// Any {{…}} left in a wording makes the function refuse that version's signups (503) until it is filled.
export const CONSENT: Record<string, string> = {
  'gnd-list-2026-12-v1-draft':
    'Yes, email me news, offers and event updates from Gas Noir Digital. I can unsubscribe anytime. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, jerome.gasnoirdigital@gmail.com. Privacy policy: https://gasnoir.digital/privacy-policy',
  'gnd-guide-2026-12-v1-draft':
    'Yes, email me the guide, two follow-ups and news from Gas Noir Digital. I can unsubscribe anytime. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, jerome.gasnoirdigital@gmail.com. Privacy policy: https://gasnoir.digital/privacy-policy',
  // The same two, with hello@ in place of Jerome's own inbox. The December ones stay for pages already open.
  'gnd-list-2027-01-v1-draft':
    'Yes, email me news, offers and event updates from Gas Noir Digital. I can unsubscribe anytime. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, hello@gasnoir.digital. Privacy policy: https://gasnoir.digital/privacy-policy',
  'gnd-guide-2027-01-v1-draft':
    'Yes, email me the guide, two follow-ups and news from Gas Noir Digital. I can unsubscribe anytime. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, hello@gasnoir.digital. Privacy policy: https://gasnoir.digital/privacy-policy',
  'gnd-events-2027-01-v1-draft':
    'Send me the monthly events email and invites to Gas Noir events. I can unsubscribe anytime. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, hello@gasnoir.digital. Privacy policy: https://gasnoir.digital/privacy-policy',
  // The two boxes on /list/ and /rsvp/, word for word (tests/list-page.test.cjs checks). Those pages save the sign-up themselves, in net_signups.
  'gnd-join-2027-01-v1-draft':
    'Email me about Gas Noir events and news. Every email has an unsubscribe link. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, hello@gasnoir.digital. Privacy policy: https://gasnoir.digital/privacy-policy',
  'gnd-rsvp-2027-01-v1-draft':
    'Email me about future Gas Noir events and news. Every email has an unsubscribe link. ' +
    'Gas Noir Digital, 3 Summerland Terrace, Etobicoke, ON M9A 0B4, hello@gasnoir.digital. Privacy policy: https://gasnoir.digital/privacy-policy',
  // GNA: word for word the visible consent line in "businesses/gas-noir-apparel/gas-noir-apparel website assets /"
  // index.html + about.html (#signup-consent-text). Fill {{GNA_MAILING_ADDRESS}} in both places together.
  'gna-list-2026-12-v1-draft':
    'Yes, email me drops, restocks and event news from Gas Noir. I can unsubscribe anytime. Gas Noir, {{GNA_MAILING_ADDRESS}}, gasnoir.ca. Privacy policy.',
};

// The middle word of a gasnoir.digital wording says which forms may use it. Anything not named here uses the list wording.
const WORDING: Record<string, string> = { 'free-guide': 'guide', 'events-calendar': 'events', 'events-organizer': 'events', 'list-page': 'join', 'rsvp-page': 'rsvp' };
// These never expect a reply, so once a confirm email is on its way Jerome doesn't need a lead row for them.
const NO_LEAD = ['events-calendar', 'events-organizer', 'blog-newsletter', 'list-page', 'rsvp-page'];

function json(status: number, body: unknown, origin: string | null): Response {
  const h: Record<string, string> = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin' };
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}

const str = (v: unknown, max: number) => (v === undefined || v === null ? '' : String(v).trim().slice(0, max));
// deno-lint-ignore no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, '');

export async function verifyTurnstile(token: string, secret: string, doFetch: Fetch, hostnames: string[] = ALLOWED_HOSTNAMES): Promise<{ ok: boolean; reason?: string }> {
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  const res = await doFetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  if (!res.ok) return { ok: false, reason: 'siteverify-http-' + res.status };
  const out = await res.json() as { success?: boolean; hostname?: string; 'error-codes'?: string[] };
  if (!out.success) return { ok: false, reason: (out['error-codes'] || []).join(',') || 'failed' };
  if (!out.hostname || !hostnames.includes(out.hostname)) return { ok: false, reason: 'hostname' };
  return { ok: true };
}

/* Jerome's switch. If it can't be read, it counts as off: the sign-up is saved as before, and he gets the lead row. */
const confirmOn = (db: Database) => db('/rest/v1/cal_state?select=confirm_on').then(([s]) => s?.confirm_on === true, () => false);

/* The confirm email to send now, if there is one, and what the page should say. A repeat of the same sign-up makes no new row,
   so it reads the saved one and never sends a second email. */
async function confirmEmail(db: Database, clientId: string, created?: Row): Promise<{ row?: Row; confirm: 'sent' | 'tomorrow' }> {
  try {
    const row = created && await claimEmail(db, created.id);
    if (row) return { row, confirm: 'sent' };
    const [saved] = await db('/rest/v1/cap_signups?select=guide_status,guide_attempts&client_id=eq.' + clientId);
    const waits = saved.guide_status === 'none' || (saved.guide_status === 'pending' && saved.guide_attempts === 0);
    return { confirm: waits ? 'tomorrow' : 'sent' };
  } catch { return { confirm: 'sent' }; }                                // it's saved and waiting, so the next retry run sends it
}

/* `later` keeps the function alive for work the visitor shouldn't wait for (EdgeRuntime.waitUntil). */
export async function handle(req: Request, env: Env, doFetch: Fetch = fetch, later: (p: Promise<unknown>) => void = () => {}, now: () => number = Date.now): Promise<Response> {
  const origin = req.headers.get('Origin');
  const originOk = !!origin && ALLOWED_ORIGINS.includes(origin);

  if (req.method === 'OPTIONS') {
    if (!originOk) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': origin!,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
        'Access-Control-Max-Age': '86400',
        Vary: 'Origin',
      },
    });
  }
  if (!originOk) return json(403, { error: 'origin' }, null);
  if (req.method !== 'POST') return json(405, { error: 'method' }, origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(400, { error: 'too-large' }, origin);
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return json(400, { error: 'json' }, origin); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json(400, { error: 'json' }, origin);

  // Honeypot filled → bot: 422 tells the browser to drop it.
  if (str(b.website, 200) !== '') return json(422, { error: 'rejected' }, origin);
  // Under 2 s from form shown to send → 429: the browser keeps the signup queued and
  // retries later (a fast human with autofill must never lose a signup to this check).
  if (!(Number(b.elapsed_ms) >= MIN_ELAPSED_MS)) return json(429, { error: 'too_fast' }, origin);

  const site = str(b.site, 100);
  const siteCfg = SITE_CONFIG[site];
  if (!siteCfg || !siteCfg.origins.includes(origin!)) return json(400, { error: 'site' }, origin);
  const clientId = str(b.client_id, 36).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clientId)) return json(400, { error: 'client_id' }, origin);
  const email = str(b.email, 254).toLowerCase();
  if (!isEmail(email)) return json(400, { error: 'email' }, origin);
  if (b.consent !== true) return json(400, { error: 'consent' }, origin);
  const version = str(b.consent_version, 40);
  const consentText = CONSENT[version];
  if (!consentText || !siteCfg.consentVersions.includes(version)) return json(400, { error: 'consent_version' }, origin);
  const source = str(b.source, 60).toLowerCase();
  if (!/^[a-z0-9-]{1,60}$/.test(source)) return json(400, { error: 'source' }, origin);
  const wording = /^gnd-([a-z]+)-/.exec(version)?.[1];
  if (wording && wording !== (WORDING[source] ?? 'list')) return json(400, { error: 'consent_version' }, origin);
  const location = LOCATIONS.includes(str(b.location, 20)) ? str(b.location, 20) : 'inline';
  const page = clean(str(b.page, 300));
  if (!page.startsWith('/')) return json(400, { error: 'page' }, origin);
  const firstName = clean(str(b.first_name, 80)) || null;
  const src = /^[a-z0-9-]{1,40}$/.test(str(b.src, 41)) ? str(b.src, 41) : null;
  const token = str(b.turnstile_token, 2048);
  if (!token) return json(403, { error: 'turnstile' }, origin);

  // Config gates: refuse (503 → the browser keeps the signup queued) rather than store a bad record.
  const tsSecret = env.get(siteCfg.secretEnv) || env.get('TURNSTILE_SECRET');
  const dbUrl = env.get('SUPABASE_URL');
  const dbKey = databaseKey(env);
  if (!tsSecret || !dbUrl || !dbKey) return json(503, { error: 'not-configured' }, origin);
  if (consentText.includes('{{')) return json(503, { error: 'consent-text-placeholder' }, origin);

  let ts: { ok: boolean; reason?: string };
  try { ts = await verifyTurnstile(token, tsSecret, doFetch, siteCfg.hostnames); } catch { return json(502, { error: 'siteverify-unreachable' }, origin); }
  if (!ts.ok) return json(403, { error: 'turnstile' }, origin);

  const gnd = site === 'gasnoir.digital';
  const guide = gnd && source === 'free-guide';
  const db = database(env, doFetch);
  const confirm = gnd && !guide && canSend(env) && await confirmOn(db);
  const emailed = guide || confirm;
  const row = {
    client_id: clientId,
    site,
    email,
    first_name: firstName,
    consent_text: consentText,
    consent_version: version,
    consented_at: new Date(now()).toISOString(),
    source,
    location,
    page,
    src,
    sync_status: env.get('ESP_SYNC') === 'on' ? 'pending' : 'held',
    ...(emailed ? { guide_status: 'pending', guide_token: crypto.randomUUID() } : {}),
  };
  // sb_secret_ keys go in `apikey` only; a legacy JWT key also goes in Authorization.
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: dbKey,
    Prefer: 'resolution=ignore-duplicates,return=' + (emailed ? 'representation' : 'minimal'),
  };
  if (dbKey.split('.').length === 3) headers.Authorization = 'Bearer ' + dbKey;

  let ins: Response;
  try {
    ins = await doFetch(dbUrl.replace(/\/+$/, '') + '/rest/v1/cap_signups?on_conflict=client_id', {
      method: 'POST', headers, body: JSON.stringify(row),
    });
  } catch {
    return json(502, { error: 'db-unreachable' }, origin);
  }
  if (!ins.ok) {
    console.error('cap_signups insert failed', ins.status); // status only: no PII in logs
    return json(500, { error: 'db' }, origin);
  }
  if (!gnd) return json(200, { ok: true }, origin);

  // A repeat of the same sign-up returns no row, so it never sends a second email.
  const [created] = emailed ? await ins.json().catch(() => []) : [];
  const first = confirm ? await confirmEmail(db, clientId, created) : null;
  later(Promise.allSettled([
    !(confirm && NO_LEAD.includes(source)) && tellJerome(db, {
      id: clientId, kind: guide ? 'optin' : 'newsletter', email, name: firstName, page,
      referrer: src && 'src=' + src, message: guide ? 'Signed up for the free guide.'
        : source === 'home-lets-build' ? 'From the home page, which says "Drop your email and we\'ll reach out." They expect a reply.' : 'Joined the email list.',
    }),
    guide && created && sendWaiting(db, env, doFetch, created.id),
    first?.row && sendEmail(db, env, doFetch, first.row),
  ]));
  return json(200, { ok: true, ...(guide ? { pdfUrl: await pdfLink(db, env) } : first ? { confirm: first.confirm } : {}) }, origin);
}
