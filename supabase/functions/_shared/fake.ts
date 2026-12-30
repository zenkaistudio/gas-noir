// A small stand-in for the database, Brevo, Storage and Turnstile. Tests only, never deployed.
type Row = Record<string, any>;

const WAITS = [0, 10, 60, 360, 1440];                        // minutes before the next try
const minutesSince = (iso: string) => (Date.now() - Date.parse(iso)) / 60_000;
// Same rules as mail_due_at. A row a test made without a claim time is due.
const isDue = (r: Row) => !r.unsubscribed_at && (r.guide_status === 'pending' || r.guide_status === 'sending')
  && (!r.guide_claimed_at || minutesSince(r.guide_claimed_at) >= (r.guide_status === 'sending' && !r.guide_asked_again ? 10 : WAITS[r.guide_attempts] ?? 10));

export function world(opts: { brevo?: number; pdf?: boolean; hostname?: string } = {}) {
  const w = {
    rows: [] as Row[], alerts: [] as Row[], emails: [] as Row[], contacts: [] as Row[], blocked: [] as Row[],
    brevo: opts.brevo ?? 201, loseReply: false, sendKeys: new Set<string>(), work: [] as Promise<unknown>[],
    later: (p: Promise<unknown>) => { w.work.push(p); },
    settle: () => Promise.all(w.work),
    fetch: undefined as unknown as typeof fetch,
  };
  const matches = (row: Row, q: URLSearchParams) => [...q].every(([k, v]) => {
    if (['select', 'order', 'limit', 'on_conflict'].includes(k)) return true;
    const x = row[k] ?? null;
    if (v === 'is.null') return x === null;
    if (v === 'not.is.null') return x !== null;
    if (v.startsWith('eq.')) return String(x) === v.slice(3);
    if (v.startsWith('lt.')) return x !== null && (typeof x === 'number' ? x < Number(v.slice(3)) : x < v.slice(3));
    if (v.startsWith('in.(')) return v.slice(4, -1).split(',').includes(String(x));
    throw new Error('fake database: unknown filter ' + k + '=' + v);
  });
  w.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/siteverify')) return Response.json({ success: true, hostname: opts.hostname ?? 'gasnoir.digital' });
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    if (url.hostname === 'api.brevo.com') {
      if (init.method === 'PUT') {
        if (w.brevo >= 300) return Response.json({ code: 'x' }, { status: w.brevo });
        if (body.emailBlacklisted) w.blocked.push({ who: decodeURIComponent(url.pathname.split('/').pop()!), ...body });   // not the calls that only clear a list
        return new Response(null, { status: 204 });
      }
      const sendKey = body.headers?.idempotencyKey;
      if (sendKey && w.sendKeys.has(sendKey)) return Response.json({ code: 'duplicate_parameter' }, { status: 400 });
      if (sendKey) w.sendKeys.add(sendKey);          // assume the worst: a refused send uses its key up too
      if (w.brevo >= 300) return Response.json({ code: 'x' }, { status: w.brevo });
      (url.pathname.endsWith('/contacts') ? w.contacts : w.emails).push({ ...body, key: new Headers(init.headers).get('api-key') });
      if (w.loseReply) throw new Error('fake: Brevo took it, but the reply never arrived');
      return Response.json({ messageId: '<m1>' }, { status: 201 });
    }
    if (url.pathname.includes('/object/sign/')) {
      return opts.pdf === false ? new Response('{}', { status: 404 })
        : Response.json({ signedURL: url.pathname.replace('/storage/v1', '') + '?token=t' });
    }
    if (url.pathname.endsWith('/gnd_site_requests')) {
      if (!w.alerts.some((a) => a.id === body.id)) w.alerts.push(body);
      return new Response(null, { status: 201 });
    }
    // The same answers as the real functions, without the daily limits. The real rules run in stage.ts and tests/db.
    const fail = (r: Row) => { r.guide_status = 'failed'; w.alerts.push({ id: r.id, email: r.email, message: 'The email failed after 5 tries.' }); };
    const rpc: Record<string, () => unknown> = {
      guide_due: () => w.rows.filter(isDue).slice(0, body.p_limit),
      guide_claim: () => {
        const r = w.rows.find((x) => x.id === body.p_id && isDue(x));
        if (!r) return [];
        const again = r.guide_status === 'sending' && !r.guide_asked_again;      // the one extra ask, not a try
        if (!again && r.guide_attempts >= 5) { fail(r); return []; }
        Object.assign(r, { guide_status: 'sending', guide_attempts: r.guide_attempts + (again ? 0 : 1), guide_asked_again: again, guide_claimed_at: new Date().toISOString() });
        return [r];
      },
      guide_done: () => {
        const r = w.rows.find((x) => x.id === body.p_id)!;
        if (body.p_outcome === 'sent') Object.assign(r, { guide_status: 'sent', guide_message_id: body.p_message_id });
        else if (r.guide_attempts >= 5) fail(r);
        else Object.assign(r, { guide_status: 'pending', guide_send_key: crypto.randomUUID() });
        return r.guide_status;
      },
      guide_confirm: () => {
        const row = w.rows.find((x) => x.guide_token === body.p_token);
        if (!row) return { state: 'unknown', row: null };
        if (row.unsubscribed_at || row.doi_confirmed_at) return { state: row.unsubscribed_at ? 'old' : 'already', row };
        return { state: 'confirmed', row: Object.assign(row, { doi_confirmed_at: new Date().toISOString(), sync_status: 'pending' }) };
      },
      guide_unsubscribe: () => {
        const at = body.p_at ?? new Date().toISOString(), theirs = w.rows.filter((r) => r.site === 'gasnoir.digital' && r.email === body.p_email && !r.unsubscribed_at);
        theirs.filter((r) => r.created_at < at).forEach((r) => r.unsubscribed_at = at);
        return { newer: theirs.some((r) => !r.unsubscribed_at && r.doi_confirmed_at) };
      },
    };
    const fn = url.pathname.split('/rpc/')[1];
    if (rpc[fn]) return Response.json(rpc[fn]());
    if (url.pathname.endsWith('/cal_state')) return Response.json([{ confirm_on: false }]);
    if (url.pathname.endsWith('/net_suppressions')) return Response.json([]);
    if (!url.pathname.endsWith('/cap_signups')) throw new Error('fake: unexpected call ' + url);
    if (init.method === 'POST') {
      if (w.rows.some((r) => r.client_id === body.client_id)) return Response.json([]);
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), guide_status: 'none', guide_attempts: 0, guide_send_key: crypto.randomUUID(), ...body };
      w.rows.push(row);
      return String(new Headers(init.headers).get('Prefer')).includes('minimal') ? new Response(null, { status: 201 }) : Response.json([row], { status: 201 });
    }
    const hit = w.rows.filter((r) => matches(r, url.searchParams));
    if (init.method === 'PATCH') hit.forEach((r) => Object.assign(r, body));
    return Response.json(hit);
  }) as typeof fetch;
  return w;
}

export const env = (over: Record<string, string | undefined> = {}) => {
  const m: Record<string, string | undefined> = {
    TURNSTILE_SECRET: 'ts-secret-test', SUPABASE_URL: 'https://db.example', CAPTURE_DB_KEY: 'test-db-key',
    BREVO_API_KEY: 'test-brevo-key', BREVO_SENDER: 'guide@example.test', BREVO_LIST_ID: '7', BREVO_EVENTS_LIST_ID: '8', GUIDE_SECRET: 'test-secret', ...over,
  };
  return { get: (k: string) => m[k] };
};
