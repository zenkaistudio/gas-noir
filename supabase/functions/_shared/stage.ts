// The test stage: the real database files in PGlite, with stand-ins for Storage, Turnstile and Brevo behind one fetch.
// Tests only, never deployed. The older tests keep using fake.ts.
//   await using s = await stage();                    a fresh copy of everything, 10 AM on Tuesday, January 12, 2027
//   await s.call(handle, 'guide/open', { token });    one request, and all the work it leaves running
//   s.wait(15);                                       15 minutes later
import { PGlite, type Transaction } from 'npm:@electric-sql/pglite@0.5.15';
import { pgcrypto } from 'npm:@electric-sql/pglite@0.5.15/contrib/pgcrypto';
import { env } from './fake.ts';
import { database, type Env } from './guide.ts';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
type Handle = (req: Request, env: Env, doFetch: typeof fetch, later: (p: Promise<unknown>) => void, now: () => number) => Promise<Response>;

// The SQL files load once. Every test then starts from its own copy, which takes a sixth of a second.
let loaded: Promise<Blob> | undefined;
async function load(): Promise<Blob> {
  const site = import.meta.dirname + '/../../..', net = Deno.env.get('NET_DB_DIR') ?? site + '/../../network-blast/db';
  const list = (() => { try { return [...Deno.readDirSync(net)].map((f) => f.name).filter((f) => /^net_00[1-6]_.*\.sql$/.test(f)).sort(); } catch { return []; } })();
  if (list.length < 6) throw new Error(`Contact list files net_001 to net_006 not found in ${net}. Set NET_DB_DIR.`);
  const db = new PGlite({ extensions: { pgcrypto } });
  for (const file of [
    site + '/tests/db/stub.sql', site + '/supabase/migrations/20261218120000_cap_signups.sql',
    ...list.map((f) => net + '/' + f), site + '/supabase/migrations/20270102090000_calendar.sql',
  ]) await db.exec(await Deno.readTextFile(file));
  const files = await db.dumpDataDir('none');
  await db.close();
  return files;
}

export async function stage(over: Record<string, string | undefined> = {}) {
  const db = new PGlite({ loadDataDir: await (loaded ??= load()), extensions: { pgcrypto } });
  let clock = Date.parse('2027-01-12T15:00:00Z');
  const work: Promise<unknown>[] = [], strays: string[] = [];
  const brevo = fakeBrevo(() => clock);
  const settings = env({ BREVO_TEST_LIST_ID: '9', CAL_LINK_SECRET: 'test-link-secret', ...over });

  const s = {
    brevo, env: settings,
    files: new Map<string, Uint8Array>([['guides/wheres-the-money.pdf', new Uint8Array(1)]]),   // Storage, by 'bucket/path'
    turnstile: { success: true, hostname: 'gasnoir.digital' },
    broken: null as RegExp | null,                         // any address that matches answers 503
    now: () => clock,
    at(iso: string) { clock = Date.parse(iso); },
    wait(minutes: number) { clock += minutes * 60_000; },
    later: (p: Promise<unknown>) => { work.push(p); },
    async settle() { while (work.length) await Promise.all(work.splice(0)); },
    sql: async (query: string, params: unknown[] = []) => (await db.query<Row>(query, params)).rows,   // as the owner, for looking and setting up
    // deno-lint-ignore no-explicit-any
    rpc: (name: string, args: Row = {}): Promise<any> => database(settings, s.fetch)('/rest/v1/rpc/' + name, 'POST', args),
    async call(handle: Handle, path: string, body: unknown, headers: Record<string, string> = { Origin: 'https://gasnoir.digital' }) {
      const res = await handle(new Request('https://fn.example/' + path, { method: 'POST', headers, body: JSON.stringify(body) }), settings, s.fetch, s.later, s.now);
      await s.settle();
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input)), method = init.method ?? 'GET';
      if (s.broken?.test(url.href)) return Response.json({}, { status: 503 });
      if (url.hostname === 'challenges.cloudflare.com') return Response.json(s.turnstile);
      if (url.hostname === 'api.brevo.com') return await brevo.answer(url, method, init);
      if (url.pathname.startsWith('/storage/v1/object/')) return await storage(s.files, decodeURIComponent(url.pathname.slice(19)), method, init);
      if (url.pathname.startsWith('/rest/v1/')) return await rest(db, url, method, init, new Date(clock).toISOString());
      strays.push(url.href);
      throw new Error('stage: unexpected call to ' + url.href);
    }) as typeof fetch,
    async [Symbol.asyncDispose]() {
      await db.close();
      if (strays.length) throw new Error('stage: nothing should have called ' + strays.join(', '));
    },
  };
  return s;
}

// ---- the database's web side, as far as our functions use it. Our key acts as service_role, any other as anon, so a missing right shows.
const quoted = (v: string) => `'${v.replaceAll("'", "''")}'`;
function where(q: URLSearchParams): string {
  const rules = [...q].filter(([k]) => !['select', 'order', 'limit', 'on_conflict'].includes(k)).map(([k, v]) => {
    const [, not, op, x] = /^(not\.)?(\w+)\.(.*)$/s.exec(v)!;
    const sign = ({ eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as Record<string, string>)[op];
    const rule = op === 'is' ? `${k} is ${x}` : op === 'in' ? `${k} in (${x.slice(1, -1).split(',').map(quoted)})` : `${k} ${sign} ${quoted(x)}`;
    return not ? `not (${rule})` : rule;
  });
  return rules.length ? ' where ' + rules.join(' and ') : '';
}

async function rest(db: PGlite, url: URL, method: string, init: RequestInit, now: string): Promise<Response> {
  const headers = new Headers(init.headers), prefer = headers.get('Prefer') ?? '';
  const [, , , table, fn] = url.pathname.split('/'), q = url.searchParams;
  const body: Row = init.body ? JSON.parse(String(init.body)) : {};
  try {
    return await db.transaction(async (tx) => {
      const rows = async (sql: string, given?: Row) => (await tx.query<Row>(sql, given ? [JSON.stringify(given)] : [])).rows[0].v;
      if (table === 'rpc') return await rpc(tx, fn, body, now, headers.get('apikey')!);
      const ours = headers.get('apikey') === 'test-db-key';
      await tx.exec(`set local role ${ours ? 'service_role' : 'anon'}`);
      if (method === 'GET') {
        const order = q.get('order'), limit = q.get('limit');
        return Response.json(await rows(`select coalesce(json_agg(r), '[]') v from (select ${q.get('select') ?? '*'} from public.${table}${where(q)}${
          order ? ' order by ' + order.replaceAll('.', ' ') : ''}${limit ? ' limit ' + limit : ''}) r`));
      }
      if (method === 'POST' && ours) body.created_at ??= now;      // the live table says now() here
      const cols = Object.keys(body).join(', '), from = `select ${cols} from json_populate_record(null::public.${table}, $1)`;
      const change = method === 'POST'
        ? `insert into public.${table} (${cols}) ${from}${prefer.includes('ignore-duplicates') ? ' on conflict do nothing' : ''}`
        : `update public.${table} set (${cols}) = (${from})${where(q)}`;
      if (prefer.includes('minimal')) {                            // nothing is read back, so a key that may only write can use it
        await tx.query(change, [JSON.stringify(body)]);
        if (!ours) {                                               // and the live table says now() here too
          await tx.exec('reset role');
          await tx.query(`update public.${table} set created_at = $1 where client_id = $2`, [now, body.client_id]);
        }
        return new Response(null, { status: 201 });
      }
      return Response.json(await rows(`with r as (${change} returning *) select coalesce(json_agg(r), '[]') v from r`, body));
    });
  } catch (e) {
    const { code, message } = e as { code?: string; message: string };
    console.error('stage database:', url.pathname, message);
    return Response.json({ code, message }, { status: code === '42501' ? 401 : code === '23505' ? 409 : 400 });
  }
}

// Every function whose last argument is the clock gets the stage's time, unless the call names one.
async function rpc(tx: Transaction, name: string, args: Row, now: string, key: string): Promise<Response> {
  const [f] = (await tx.query<Row>(`select proretset as many, prorettype = 'void'::regtype as empty, proargnames as names,
    array(select format_type(t, null) from unnest(proargtypes) with ordinality a(t, i) order by i) as types
    from pg_proc where pronamespace = 'public'::regnamespace and proname = $1`, [name])).rows;
  if (!f) return Response.json({ message: 'no such function: ' + name }, { status: 404 });
  if (f.names?.includes('p_now')) args = { p_now: now, ...args };
  const keys = Object.keys(args);
  const from = keys.length ? `json_to_record($1) a(${keys.map((k) => `${k} ${f.types[f.names.indexOf(k)]}`)})` : '(select) a';
  const call = `public.${name}(${keys.map((k) => `${k} => a.${k}`)})`;
  await tx.exec(`set local role ${key === 'test-db-key' ? 'service_role' : 'anon'}`);
  const [{ v }] = (await tx.query<Row>(f.many ? `select coalesce(json_agg(r), '[]') v from ${from}, lateral ${call} r` : `select to_json(${call}) v from ${from}`,
    keys.length ? [JSON.stringify(args)] : [])).rows;
  return f.empty ? new Response(null, { status: 204 }) : Response.json(v);
}

// ---- Storage
/* A real JPEG, 8 by 8, the kind that loads in steps. As text, the way the form sends a flyer. */
export const SAMPLE_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/wgALCAAIAAgBAREA/8QA' +
  'FAABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAA' +
  'AAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oACAEBAAAAEH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==';

async function storage(files: Map<string, Uint8Array>, path: string, method: string, init: RequestInit): Promise<Response> {
  const missing = () => Response.json({ statusCode: '404', error: 'not_found' }, { status: 400 });
  const taken = () => Response.json({ statusCode: '409', error: 'Duplicate' }, { status: 400 });       // it never writes over a file unless asked to
  if (path.startsWith('sign/')) return files.has(path.slice(5)) ? Response.json({ signedURL: `/object/${path}?token=t` }) : missing();
  if (path === 'copy') {
    const b = JSON.parse(String(init.body)), file = files.get(b.bucketId + '/' + b.sourceKey), to = (b.destinationBucket ?? b.bucketId) + '/' + b.destinationKey;
    if (!file || files.has(to)) return file ? taken() : missing();
    files.set(to, file);
    return Response.json({});
  }
  if (method === 'DELETE') return Response.json((JSON.parse(String(init.body)).prefixes as string[]).filter((p) => files.delete(path + '/' + p)).map((name) => ({ name })));
  if (method === 'POST' && files.has(path)) return taken();
  if (method === 'POST') { files.set(path, new Uint8Array(await new Response(init.body).arrayBuffer())); return Response.json({ Key: path }); }
  const file = files.get(path.replace(/^public\//, ''));
  return file ? new Response(file as Uint8Array<ArrayBuffer>, { headers: { 'Content-Type': 'image/jpeg' } }) : missing();
}

// ---- Brevo: contacts, lists, blocks, single emails and campaigns. Where the docs leave room, it does the worst thing they allow.
interface Contact { email: string; listIds: number[]; emailBlacklisted: boolean; attributes: Row }
interface Campaign { id: number; name: string; subject: string; htmlContent: string; status: string; recipients: { listIds: number[] }; reached: string[] }

function fakeBrevo(now: () => number) {
  const b = {
    contacts: new Map<string, Contact>(), emails: [] as Row[], campaigns: [] as Campaign[],
    credits: 300,                                          // emails left today
    fail: 0,                                               // answers everything with this status
    mute: false,                                           // does the work, but its answer never arrives
    keys: new Map<string, number>(),
    on: (list: number) => [...b.contacts.values()].filter((c) => c.listIds.includes(list) && !c.emailBlacklisted).map((c) => c.email),
    // Brevo works through a campaign: all of it, or until this many people have it. One that goes on after a stop skips whoever has it already.
    finish(id: number, status = 'sent', people = Infinity) {
      const c = b.campaigns.find((x) => x.id === id)!;
      c.status = status;
      const next = c.recipients.listIds.flatMap(b.on).filter((email) => !c.reached.includes(email)).slice(0, Math.max(0, people - c.reached.length));
      c.reached.push(...next);
      b.credits -= next.length;
    },
    async answer(url: URL, method: string, init: RequestInit): Promise<Response> {
      if (new Headers(init.headers).get('api-key') !== 'test-brevo-key') return Response.json({ code: 'unauthorized' }, { status: 401 });
      const res = take(url.pathname.replace('/v3/', '').split('/').map(decodeURIComponent), method, init.body ? JSON.parse(String(init.body)) : {}, url.searchParams);
      if (b.mute) throw new Error('stage: Brevo did it, but its answer never arrived');
      return await res;
    },
  };
  const no = (status: number, code: string) => Response.json({ code }, { status });

  function take([what, id, act]: string[], method: string, body: Row, q: URLSearchParams): Response {
    if (what === 'smtp') {
      const key = body.headers?.idempotencyKey, seen = b.keys.get(key);
      if (key && seen !== undefined && now() - seen < 30 * 60_000) return no(400, 'duplicate_parameter');
      if (key) b.keys.set(key, now());                     // a refused email uses its key up too
      if (b.fail) return no(b.fail, 'x');
      if (b.credits < 1) return no(402, 'not_enough_credits');
      b.credits--;
      b.emails.push(body);
      return Response.json({ messageId: `<m${b.emails.length}>` }, { status: 201 });
    }
    if (b.fail) return no(b.fail, 'x');
    if (what === 'account') return Response.json({ plan: [{ type: 'free', credits: b.credits }, { type: 'sms', credits: 0 }] });
    if (what === 'contacts' && id === 'lists') return Response.json({ id: Number(act), uniqueSubscribers: b.on(Number(act)).length });
    if (what === 'contacts') {
      const email = (id ?? body.email).toLowerCase(), known = b.contacts.get(email);
      if (id && !known) return no(404, 'document_not_found');
      if (!id && known && !body.updateEnabled) return no(400, 'duplicate_parameter');
      const c = known ?? { email, listIds: [], emailBlacklisted: false, attributes: {} };
      if (body.unlinkListIds?.some((l: number) => !c.listIds.includes(l))) return no(400, 'invalid_parameter');   // L2 checks what the real one does
      c.listIds = [...new Set([...c.listIds, ...(body.listIds ?? [])])].filter((l) => !body.unlinkListIds?.includes(l));
      c.emailBlacklisted = body.emailBlacklisted ?? c.emailBlacklisted;
      Object.assign(c.attributes, body.attributes);
      b.contacts.set(email, c);
      return known ? new Response(null, { status: 204 }) : Response.json({ id: b.contacts.size }, { status: 201 });
    }
    // emailCampaigns. The count of who got it only comes when it's asked for, and the rest of the time that part is empty.
    const counted = q.get('statistics') === 'globalStats';
    const show = (c: Campaign) => ({ id: c.id, name: c.name, status: c.status, recipients: { lists: c.recipients.listIds }, statistics: { globalStats: counted ? { sent: c.reached.length } : {} } });
    if (!id && method === 'POST') {
      b.campaigns.push({ ...body, id: b.campaigns.length + 1, status: 'draft', reached: [] } as unknown as Campaign);
      return Response.json({ id: b.campaigns.length }, { status: 201 });
    }
    if (!id) {
      const from = Number(q.get('offset') ?? 0), newest = b.campaigns.toReversed().filter((c) => !q.get('status') || c.status === q.get('status'));
      return Response.json({ count: newest.length, campaigns: newest.slice(from, from + Number(q.get('limit') ?? 50)).map(show) });
    }
    const c = b.campaigns.find((x) => x.id === Number(id));
    if (!c) return no(404, 'document_not_found');
    if (method === 'GET') return Response.json(show(c));
    if (c.status !== 'draft') return no(400, 'invalid_parameter');
    if (act !== 'sendNow') { Object.assign(c, body); return new Response(null, { status: 204 }); }
    if (c.recipients.listIds.flatMap(b.on).length > b.credits) return no(402, 'not_enough_credits');
    c.status = 'queued';
    return new Response(null, { status: 204 });
  }
  return b;
}
