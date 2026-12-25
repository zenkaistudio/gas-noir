// guide — three small jobs for the free guide, each a POST:
//   /guide/open         the reader opened the emailed link and did something: confirm the address, hand over the PDF
//   /guide/retry        the database's scheduler, every 15 minutes: send what is still waiting, finish what failed
//   /guide/unsubscribe  Brevo's webhook: record it here too, and stop the follow-ups
import { database, type Env, pdfLink, sendGuide, startFollowUps, stopFollowUps, tellJeromeItFailed } from '../_shared/guide.ts';

const ORIGINS = ['https://gasnoir.digital', 'https://www.gasnoir.digital'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABLE = '/rest/v1/cap_signups?';
const q = (filters: Record<string, string>) => TABLE + new URLSearchParams(filters);

export async function handle(req: Request, env: Env, doFetch: typeof fetch, later: (p: Promise<unknown>) => void): Promise<Response> {
  const route = new URL(req.url).pathname.split('/').pop();
  const db = database(env, doFetch);

  if (route === 'open') {
    const origin = req.headers.get('Origin') || '';
    if (!ORIGINS.includes(origin)) return new Response(null, { status: 403 });
    const headers = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type', 'Cache-Control': 'no-store', Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    // An email scanner fetching the link lands on the web page, never here, so it can't confirm anyone.
    if (req.method !== 'POST') return new Response(null, { status: 405, headers });
    const token = (await req.json().catch(() => null))?.token;
    if (typeof token !== 'string' || !UUID.test(token)) return Response.json({ error: 'link' }, { status: 404, headers });

    const [known] = await db(q({ guide_token: 'eq.' + token }));
    if (!known) return Response.json({ error: 'link' }, { status: 404, headers });
    const [confirmed] = await db(q({ guide_token: 'eq.' + token, doi_confirmed_at: 'is.null', unsubscribed_at: 'is.null' }),
      'PATCH', { doi_confirmed_at: new Date().toISOString(), sync_status: 'pending' });
    if (confirmed) later(startFollowUps(db, env, doFetch, confirmed));
    return Response.json({ pdfUrl: await pdfLink(db, env) }, { headers });
  }

  const secret = env.get('GUIDE_SECRET');
  if (req.method !== 'POST' || !secret || req.headers.get('x-guide-secret') !== secret) return new Response(null, { status: 403 });

  if (route === 'retry') {
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    // The fifth try died halfway: nothing will take it again, so close it and say so.
    const dead = await db(q({ guide_status: 'eq.sending', guide_attempts: 'eq.5', guide_claimed_at: 'lt.' + old }), 'PATCH', { guide_status: 'failed' });
    const waiting = await db(q({ guide_status: 'in.(pending,sending)', guide_attempts: 'lt.5', unsubscribed_at: 'is.null', created_at: 'lt.' + old, order: 'created_at', limit: '25' }));
    const readers = await db(q({ guide_token: 'not.is.null', sync_status: 'eq.pending', doi_confirmed_at: 'not.is.null', unsubscribed_at: 'is.null', order: 'created_at', limit: '25' }));
    // Unsubscribed while Brevo was down, or while they were being added: still on the list, so take them off now.
    const leaving = await db(q({ sync_status: 'eq.synced', unsubscribed_at: 'not.is.null', order: 'created_at', limit: '25' }));
    const done = await Promise.allSettled([
      ...dead.map((r) => tellJeromeItFailed(db, r)),
      ...waiting.map((r) => sendGuide(db, env, doFetch, r.id)),
      ...readers.map((r) => startFollowUps(db, env, doFetch, r)),
      ...leaving.map((r) => stopFollowUps(db, env, doFetch, r.email)),
    ]);
    return Response.json({ checked: done.length, errors: done.filter((d) => d.status === 'rejected').length });
  }

  if (route === 'unsubscribe') {
    const b = await req.json().catch(() => null);
    if (/^unsubscribed?$/.test(b?.event) && typeof b.email === 'string') {
      const email = b.email.trim().toLowerCase();
      try {
        await db(q({ site: 'eq.gasnoir.digital', email: 'eq.' + email, unsubscribed_at: 'is.null' }),
          'PATCH', { unsubscribed_at: new Date().toISOString() });
        await stopFollowUps(db, env, doFetch, email);
      } catch (e) {
        console.error('unsubscribe', (e as Error).message);              // a status only: no addresses in logs
        return new Response(null, { status: 429 });                      // the only answer that makes Brevo call again
      }
    }
    return new Response(null, { status: 200 });
  }
  return new Response(null, { status: 404 });
}
