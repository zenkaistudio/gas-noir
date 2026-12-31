// calendar: the events calendar's own function:
//   /submit   an organizer sends in an event                         from the submit page
//   /review   what a review link opens                               from the review page
//   /decide   approve, decline, edit, cancel, take down, send again   from the review page
//   /issue    send or stop the monthly email, or try it again         from the review page. A test send and its count, with GUIDE_SECRET
//   /tick     everything timed                                       from the database's scheduler, every 15 minutes, with GUIDE_SECRET
//   /health   is it up                                               from the uptime monitor
import { database, type Env, type Row } from '../_shared/guide.ts';
import { SITE_CONFIG } from '../capture/handler.ts';
import { press, testCount, testSend } from './issue.ts';
import type { Answer, Call } from './outbox.ts';
import { decide, review } from './review.ts';
import { isOpen, submit } from './submit.ts';
import { tick } from './tick.ts';

const PAGES: Record<string, (c: Call, b: Row) => Promise<Answer>> = { submit, review, decide, issue: press };
const NEEDS = ['SUPABASE_URL', 'TURNSTILE_SECRET', 'BREVO_API_KEY', 'BREVO_SENDER', 'CAL_LINK_SECRET'];
const MAX_BODY = 1_100_000;                                              // a 700 KB flyer as text, and the form

export async function handle(req: Request, env: Env, doFetch: typeof fetch, later: (p: Promise<unknown>) => void, now: () => number = Date.now): Promise<Response> {
  const route = new URL(req.url).pathname.split('/').pop()!;
  const db = database(env, doFetch);
  const c: Call = { env, fetch: doFetch, now, later, db, rpc: (name, args = {}) => db('/rest/v1/rpc/' + name, 'POST', args) };

  if (route === 'health') {
    return await db('/rest/v1/cal_state?select=id').then(() => Response.json({ ok: true }), () => new Response(null, { status: 503 }));
  }
  const secret = env.get('GUIDE_SECRET'), scheduler = req.method === 'POST' && !!secret && req.headers.get('x-guide-secret') === secret;
  if (route === 'tick') return scheduler ? Response.json({ steps: await tick(c) }) : new Response(null, { status: 403 });
  if (!Object.hasOwn(PAGES, route)) return new Response(null, { status: 404 });

  const origin = req.headers.get('Origin') ?? '', ours = SITE_CONFIG['gasnoir.digital'].origins.includes(origin);
  const headers: Record<string, string> = { 'Cache-Control': 'no-store', Vary: 'Origin', ...(ours ? {
    'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type',
  } : {}) };
  const answer = (status: number, body: Row) => Response.json(body, { status, headers });
  if (req.method === 'OPTIONS') return new Response(null, { status: ours ? 204 : 403, headers });
  if (req.method !== 'POST') return answer(405, { error: 'method' });
  try {
    if (NEEDS.some((name) => !env.get(name))) return answer(503, { error: 'not-configured' });
    if (route === 'issue' && scheduler) {
      const { month, action } = await req.json();
      const test = action === 'test' ? await testSend(c, month) : action === 'test-count' && await testCount(c);
      return test ? answer(...test) : answer(403, { error: 'link' });
    }
    if (!ours) return answer(403, { error: 'origin' });
    if (Number(req.headers.get('Content-Length')) > MAX_BODY) return answer(413, { error: 'too_large' });
    const raw = await req.text();
    if (raw.length > MAX_BODY) return answer(413, { error: 'too_large' });
    if (route === 'submit' && !await isOpen(c)) return answer(409, { error: 'closed' });      // after reading: an answer in the middle of a big flyer never arrives
    const b = (() => { try { return JSON.parse(raw); } catch { return null; } })();
    if (!b || typeof b !== 'object') return answer(400, { error: 'json' });
    return answer(...await PAGES[route](c, b));
  } catch (e) {
    console.error(route, (e as Error).message);                          // a status only: no names or addresses in logs
    return answer(500, { error: 'server' });
  }
}
