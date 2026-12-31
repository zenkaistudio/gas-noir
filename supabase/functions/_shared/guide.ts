// The first email after a sign-up, and what happens when somebody confirms or leaves. Used by `capture` and `guide`.
// Free guide readers get the guide. Every other gasnoir.digital form gets "Confirm your email", once confirm_on is on.
// The rules for tries, waits and limits are in the database: guide_due, guide_claim, guide_done.
// `calendar` uses the general pieces too.

export interface Env { get(key: string): string | undefined }
type Fetch = typeof fetch;
// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;
export type Database = (path: string, method?: string, body?: unknown, prefer?: string) => Promise<Row[]>;

export const SITE = 'https://gasnoir.digital';
export const INBOX = 'jerome.gasnoirdigital@gmail.com';                  // Jerome's own alerts
export const REPLY_TO = 'hello@gasnoir.digital';                         // what everybody else sees. It forwards to the same inbox
export const MAILING_ADDRESS = '3 Summerland Terrace, Etobicoke, ON M9A 0B4';   // same address as CONSENT in capture/handler.ts
const PDF = '/storage/v1/object/sign/guides/wheres-the-money.pdf';
const DAY = 24 * 3600;

/* CAPTURE_DB_KEY if one is set. If not, the secret key Supabase gives every function, then the old one it retires in 2027. */
export function databaseKey(env: Env): string {
  let given = '';
  try { given = JSON.parse(env.get('SUPABASE_SECRET_KEYS') || '{}').default || ''; } catch { /* use the old one */ }
  return env.get('CAPTURE_DB_KEY') || given || env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
}

export function database(env: Env, doFetch: Fetch): Database {
  const url = (env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
  const key = databaseKey(env);
  const headers: Record<string, string> = { apikey: key };
  if (key.split('.').length === 3) headers.Authorization = 'Bearer ' + key;
  return async (path, method = 'GET', body, prefer = 'return=representation') => {
    const file = body instanceof Blob;                                   // a flyer on its way to Storage
    const res = await doFetch(url + path, {
      method, headers: { ...headers, 'Content-Type': file ? body.type : 'application/json', Prefer: prefer }, signal: AbortSignal.timeout(10_000),
      body: file ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`database ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : [];
  };
}

/* Good for a day. Null if the file can't be reached: the page then points to the emailed link. */
export async function pdfLink(db: Database, env: Env): Promise<string | null> {
  try {
    const { signedURL } = await db(PDF, 'POST', { expiresIn: DAY }) as Row;
    return env.get('SUPABASE_URL')!.replace(/\/+$/, '') + '/storage/v1' + signedURL + '&download=Wheres-the-money.pdf';
  } catch { return null; }
}

/* One row in the table Jerome's phone alert already reads. The same id twice counts once. */
export function tellJerome(db: Database, row: Row) {
  return db('/rest/v1/gnd_site_requests?on_conflict=id', 'POST', row, 'resolution=ignore-duplicates,return=minimal');
}

export function brevo(env: Env, doFetch: Fetch, path: string, body: unknown, method = 'POST') {
  return doFetch('https://api.brevo.com/v3' + path, {
    method, signal: AbortSignal.timeout(10_000), body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'api-key': env.get('BREVO_API_KEY')! },
  });
}

/* The same rule as the table Jerome's phone alert reads, so it never refuses an address we took. Brevo is as strict. */
export const isEmail = (e: string) => /^[!-~]{5,254}$/.test(e) && /^[^@<>",;]+@[^@<>",;]+\.[^@<>",;]+$/.test(e);

/* Anyone can type anything in the name box, about anyone's address. Only something that looks like a name goes in an email.
   No { }: Brevo runs what's inside as its own code. */
function realName(r: Row): string {
  const first = String(r.first_name || '').replace(/[{}]/g, '');
  return first.length <= 40 && !/[.:/@]/.test(first) ? first : '';
}

function letter(r: Row): { subject: string; html: string } {
  const name = realName(r) && ' ' + realName(r).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const guide = r.source === 'free-guide';
  const link = SITE + (guide ? '/free/?t=' : '/events/confirm/#t=') + r.guide_token;     // after a #, the code stays out of our logs
  const [subject, hello, button, after] = guide
    ? ["Your guide: Where's the money?", "here's your guide. This link opens it on any device. It takes about ten minutes, and you'll need your phone and your last nine posts.",
      'Open your guide', `Want us to look at it with you? <a href="${SITE}/book?src=guide-email" style="color:#28282B">Book a free 30-minute call</a>.`]
    : ['Confirm your email', `${r.source === 'rsvp-page' ? 'you asked to hear about future events too' : 'one more step'}. Press the button, then press "Yes, send me events" on the page that opens.`,
      'Confirm your email', "Didn't sign up? Ignore this and we won't add you to the list."];
  return { subject, html: `<div style="font:17px/1.6 Montserrat,Arial,sans-serif;color:#28282B;max-width:560px">
<p>Hi${name}, ${hello}</p>
<p><a href="${link}" style="display:inline-block;background:#28282B;color:#FAF9F6;padding:14px 24px;text-decoration:none;font-weight:700">${button}</a></p>
<p style="font-size:13px;color:#555;word-break:break-all">Button not working? Use this link: ${link}</p>
<p>${after}</p>
<p style="font-size:13px;color:#555">Gas Noir Digital, ${MAILING_ADDRESS}<br><a href="mailto:${REPLY_TO}?subject=Unsubscribe" style="color:#555">Unsubscribe</a></p>
</div>` };
}

export const canSend = (env: Env) => !!env.get('BREVO_API_KEY') && !!env.get('BREVO_SENDER');

/* Takes one waiting email if it's due and inside the limits. Nothing back means: not now. */
export async function claimEmail(db: Database, id: string): Promise<Row | undefined> {
  return (await db('/rest/v1/rpc/guide_claim', 'POST', { p_id: id }))[0];
}

/* Asks Brevo to send one email, once: it won't send twice for one key inside 30 minutes, so a lost reply can't become a second email.
   Null means no answer. It may have gone out, so leave the row 'sending', and the next run asks again with the same key. */
export async function sendOne(env: Env, doFetch: Fetch, mail: { to: string; subject: string; html: string; key: string; headers?: Record<string, string> }):
  Promise<{ outcome: 'sent' | 'refused'; messageId: string | null } | null> {
  let res: Response;
  try {
    res = await brevo(env, doFetch, '/smtp/email', {
      sender: { name: 'Gas Noir Digital', email: env.get('BREVO_SENDER') },
      replyTo: { email: REPLY_TO, name: 'Jerome, Gas Noir Digital' },
      to: [{ email: mail.to }],
      subject: mail.subject,
      htmlContent: mail.html,
      headers: { ...mail.headers, idempotencyKey: mail.key },
    });
  } catch { return null; }
  const reply = await res.json().catch(() => ({}));
  const sent = res.ok || reply.code === 'duplicate_parameter';
  if (!sent) console.error('email', res.status);                         // status only: no names or addresses in logs
  return { outcome: sent ? 'sent' : 'refused', messageId: reply.messageId ?? null };
}

/* Sends a claimed email and records what happened. Anything unsent is picked up by /guide/retry. */
export async function sendEmail(db: Database, env: Env, doFetch: Fetch, row: Row) {
  const said = await sendOne(env, doFetch, { ...letter(row), to: row.email, key: row.guide_send_key, headers: { 'List-Unsubscribe': `<mailto:${REPLY_TO}?subject=Unsubscribe>` } });
  if (said) await db('/rest/v1/rpc/guide_done', 'POST',
    { p_id: row.id, p_send_key: row.guide_send_key, p_outcome: said.outcome, p_message_id: said.messageId });
}

export async function sendWaiting(db: Database, env: Env, doFetch: Fetch, id: string) {
  if (!canSend(env)) return;                                             // not set up: don't use up a try
  const row = await claimEmail(db, id);
  if (row) await sendEmail(db, env, doFetch, row);
}

const lists = (env: Env, ...names: string[]) => names.map((n) => Number(env.get(n))).filter(Boolean);

/* They confirmed. Joining the guide list starts the day 3 and day 14 emails, and GUIDE_CODE goes in those emails' links,
   so both are for guide readers only. Everybody joins the list for the monthly events email. */
export async function startFollowUps(db: Database, env: Env, doFetch: Fetch, r: Row, now: () => number = Date.now) {
  const guide = r.source === 'free-guide';
  const listIds = guide ? lists(env, 'BREVO_LIST_ID', 'BREVO_EVENTS_LIST_ID') : lists(env, 'BREVO_EVENTS_LIST_ID');
  if (!env.get('BREVO_API_KEY') || !listIds.length) return;
  // On the never-again list since they pressed: they go the way everybody goes who leaves. An earlier press may have put them on Brevo's list,
  // with only the answer lost. If it's an old goodbye that arrived late, they stay 'pending' until cal_mirror_optouts has taken it back.
  const [never] = await db('/rest/v1/net_suppressions?' + new URLSearchParams({ select: 'at', channel: 'eq.email', addr: 'eq.' + r.email.toLowerCase(), limit: '1' }));
  if (never) return await stopFollowUps(db, env, doFetch, r.email, never.at);
  // Brevo fills its emails with this and may not escape it, so letters, spaces, hyphens and apostrophes only.
  const typed = realName(r).replace(/[<>]/g, '');
  const name = /^[\p{L}\p{M}'\u2019 -]+$/u.test(typed) ? typed : '';
  const res = await brevo(env, doFetch, '/contacts', {
    email: r.email, listIds, updateEnabled: true,
    emailBlacklisted: false,                                             // they may have left once, and just asked to come back
    attributes: { ...(guide ? { GUIDE_CODE: r.guide_token } : {}), ...(name ? { FIRSTNAME: name } : {}) },
  });
  if (!res.ok) console.error('follow-up list', res.status);
  if (!res.ok && res.status !== 400) return;                             // stays 'pending' for the retry
  await db(`/rest/v1/cap_signups?id=eq.${r.id}`, 'PATCH', res.ok
    ? { sync_status: 'synced', synced_at: new Date(now()).toISOString() }
    : { sync_status: 'failed', sync_error: 'Brevo refused this contact (400)' });
}

/* Who left and is still on Brevo's list, or may be: when Brevo's answer got lost, the row still says 'pending'. */
const LEFT = { site: 'eq.gasnoir.digital', sync_status: 'in.(synced,pending)', doi_confirmed_at: 'not.is.null', unsubscribed_at: 'not.is.null' };
export const leavers = (db: Database): Promise<Row[]> => db('/rest/v1/cap_signups?' + new URLSearchParams({ ...LEFT, order: 'created_at', limit: '25' }));

/* They left, at the time Brevo says (null: now). Marks every sign-up made before that, and our contact list.
   Brevo keeps one opt-out list for single emails and another for campaigns. Leaving either one has to mean leaving both.
   If they've confirmed a newer sign-up since, they're back, and Brevo is left alone. Not after a spam complaint or a bounce: that's for good. */
export async function stopFollowUps(db: Database, env: Env, doFetch: Fetch, email: string, at: string | null) {
  const { newer } = await db('/rest/v1/rpc/guide_unsubscribe', 'POST', { p_email: email, p_at: at }) as Row;
  if (newer || !env.get('BREVO_API_KEY')) return;
  const contact = `/contacts/${encodeURIComponent(email)}?identifierType=email_id`;
  const res = await brevo(env, doFetch, contact, { emailBlacklisted: true }, 'PUT');
  // 404: they never confirmed, so Brevo has no contact to block. Anything else: fail, so it is tried again.
  if (!res.ok && res.status !== 404) throw new Error(`follow-up block ${res.status}`);
  // Blocked is what counts. Coming off the lists is extra, one at a time, because Brevo may refuse a list they were never on.
  await Promise.allSettled(lists(env, 'BREVO_LIST_ID', 'BREVO_EVENTS_LIST_ID').map((list) => brevo(env, doFetch, contact, { unlinkListIds: [list] }, 'PUT')));
  await db('/rest/v1/cap_signups?' + new URLSearchParams({ ...LEFT, email: 'eq.' + email }),
    'PATCH', { sync_status: 'held' });
}

/* People who left on the contact list's side, not through Brevo: marks their sign-ups with the time they left, then blocks them in Brevo.
   Whoever Brevo can't take now keeps their status, so the next run gets them, and so does /guide/retry. */
export async function stopLeavers(db: Database, env: Env, doFetch: Fetch) {
  await db('/rest/v1/rpc/cal_mirror_optouts', 'POST', {});
  await all((await leavers(db)).map((r) => stopFollowUps(db, env, doFetch, r.email, r.unsubscribed_at)));
}

/* Every one gets its turn, whatever happens to the others. Then the first problem counts. */
export async function all(work: Promise<unknown>[]) {
  const bad = (await Promise.allSettled(work)).find((w) => w.status === 'rejected');
  if (bad) throw bad.reason;
}
