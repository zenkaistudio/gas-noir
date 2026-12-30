// guide — three small jobs for everybody who signs up, each a POST:
//   /guide/open         they pressed the button behind an emailed link: confirm the address. Guide readers also get the PDF
//   /guide/retry        the database's scheduler, every 15 minutes: send what is still waiting, finish what failed
//   /guide/unsubscribe  Brevo's webhook: they left, marked us as spam, or the address bounced. Record it here too, and stop the emails
import { database, type Env, leavers, pdfLink, type Row, sendWaiting, startFollowUps, stopFollowUps } from '../_shared/guide.ts';

const ORIGINS = ['https://gasnoir.digital', 'https://www.gasnoir.digital'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABLE = '/rest/v1/cap_signups?';
const q = (filters: Record<string, string>) => TABLE + new URLSearchParams(filters);

export async function handle(req: Request, env: Env, doFetch: typeof fetch, later: (p: Promise<unknown>) => void, now: () => number = Date.now): Promise<Response> {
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

    // The database decides: confirmed just now, already in, an old link from before they left, or blocked after a spam complaint or a bounce.
    // Those last two change nothing.
    const { state, row } = await db('/rest/v1/rpc/guide_confirm', 'POST', { p_token: token }) as Row;
    if (state === 'unknown') return Response.json({ error: 'link' }, { status: 404, headers });
    if (state === 'confirmed') later(Promise.allSettled([startFollowUps(db, env, doFetch, row, now)]));     // no answer from Brevo: still 'pending', so the retry does it
    return Response.json({ state, ...(row.source === 'free-guide' ? { pdfUrl: await pdfLink(db, env) } : {}) }, { headers });
  }

  const secret = env.get('GUIDE_SECRET');
  if (req.method !== 'POST' || !secret || req.headers.get('x-guide-secret') !== secret) return new Response(null, { status: 403 });

  if (route === 'retry') {
    // Due now by the one retry rule, longest wait first. Sign-ups under ten minutes old are left out: capture is sending those right now.
    const due = await db('/rest/v1/rpc/guide_due', 'POST', { p_limit: 25 });
    const waiting = due.filter((r) => Date.parse(r.created_at) < now() - 10 * 60_000);
    const readers = await db(q({ guide_token: 'not.is.null', sync_status: 'eq.pending', doi_confirmed_at: 'not.is.null', unsubscribed_at: 'is.null', order: 'created_at', limit: '25' }));
    // Unsubscribed while Brevo was down, or while they were being added: still on the list, so take them off now.
    const leaving = await leavers(db);
    const done = await Promise.allSettled([
      ...waiting.map((r) => sendWaiting(db, env, doFetch, r.id)),
      ...readers.map((r) => startFollowUps(db, env, doFetch, r, now)),
      ...leaving.map((r) => stopFollowUps(db, env, doFetch, r.email, r.unsubscribed_at)),
    ]);
    return Response.json({ checked: done.length, errors: done.filter((d) => d.status === 'rejected').length });
  }

  if (route === 'unsubscribe') {
    const b = await req.json().catch(() => null);
    const never = ({ spam: 'complained', complaint: 'complained', hard_bounce: 'bounced' } as Record<string, string>)[b?.event];
    if ((never || /^unsubscribed?$/.test(b?.event)) && typeof b.email === 'string') {
      const email = b.email.trim().toLowerCase();
      try {
        // Brevo's own time. Its notice can arrive days late, after they've signed up again.
        const at = /^\d{10}$/.test(String(b.ts_event)) ? new Date(b.ts_event * 1000).toISOString() : null;
        // Spam or a bounce goes on our never-again list first, so a new sign-up can't undo it. Then they're off the monthly email like
        // everybody who leaves. Brevo may only block single emails for them, and the monthly one is a campaign.
        if (never) await db('/rest/v1/rpc/net_suppress', 'POST', { p_channel: 'email', p_addr: email, p_reason: never, p_source: 'brevo ' + b.event, p_at: at });
        await stopFollowUps(db, env, doFetch, email, at);
      } catch (e) {
        console.error('unsubscribe', (e as Error).message);              // a status only: no addresses in logs
        return new Response(null, { status: 429 });                      // the only answer that makes Brevo call again
      }
    }
    return new Response(null, { status: 200 });
  }
  return new Response(null, { status: 404 });
}
