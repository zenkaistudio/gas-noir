// A small stand-in for the database, Brevo, Storage and Turnstile. Tests only, never deployed.
type Row = Record<string, any>;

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
        w.blocked.push({ who: decodeURIComponent(url.pathname.split('/').pop()!), ...body });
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
    if (url.pathname.endsWith('/rpc/guide_claim')) {           // the real rules are tested in tests/db
      const r = w.rows.find((x) => x.id === body.p_id && x.guide_attempts < 5
        && (x.guide_status === 'pending' || (x.guide_status === 'sending' && Date.parse(x.guide_claimed_at) < Date.now() - 600_000)));
      if (!r) return Response.json([]);
      Object.assign(r, { guide_status: 'sending', guide_attempts: r.guide_attempts + 1, guide_claimed_at: new Date().toISOString() });
      return Response.json([r]);
    }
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
    BREVO_API_KEY: 'test-brevo-key', BREVO_SENDER: 'guide@example.test', BREVO_LIST_ID: '7', GUIDE_SECRET: 'test-secret', ...over,
  };
  return { get: (k: string) => m[k] };
};
