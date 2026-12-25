// The free guide: its email, its PDF link and the follow-up list. Used by `capture` and `guide`.

export interface Env { get(key: string): string | undefined }
type Fetch = typeof fetch;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
export type Database = (path: string, method?: string, body?: unknown, prefer?: string) => Promise<Row[]>;

const SITE = 'https://gasnoir.digital';
const INBOX = 'jerome.gasnoirdigital@gmail.com';
const MAILING_ADDRESS = '3 Summerland Terrace, Etobicoke, ON M9A 0B4';   // same address as CONSENT in capture/handler.ts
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
  const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: key };
  if (key.split('.').length === 3) headers.Authorization = 'Bearer ' + key;
  return async (path, method = 'GET', body, prefer = 'return=representation') => {
    const res = await doFetch(url + path, {
      method, headers: { ...headers, Prefer: prefer }, signal: AbortSignal.timeout(10_000),
      body: body === undefined ? undefined : JSON.stringify(body),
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

export function tellJeromeItFailed(db: Database, r: Row) {
  return tellJerome(db, {
    id: r.id, kind: 'optin', email: r.email, name: r.first_name, page: r.page,
    message: 'The guide email failed after 5 tries. This person signed up and never got it.',
  });
}

function brevo(env: Env, doFetch: Fetch, path: string, body: unknown, method = 'POST') {
  return doFetch('https://api.brevo.com/v3' + path, {
    method, signal: AbortSignal.timeout(10_000), body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'api-key': env.get('BREVO_API_KEY')! },
  });
}

/* Anyone can type anything in the name box, about anyone's address. Only something that looks like a name goes in an email. */
function realName(r: Row): string {
  const first = String(r.first_name || '');
  return first.length <= 40 && !/[.:/@]/.test(first) ? first : '';
}

function guideEmail(r: Row): string {
  const name = realName(r) && ' ' + realName(r).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<div style="font:17px/1.6 Montserrat,Arial,sans-serif;color:#28282B;max-width:560px">
<p>Hi${name}, here's your guide. This link opens it on any device. It takes about ten minutes, and you'll need your phone and your last nine posts.</p>
<p><a href="${SITE}/free/?t=${r.guide_token}" style="display:inline-block;background:#28282B;color:#FAF9F6;padding:14px 24px;text-decoration:none;font-weight:700">Open your guide</a></p>
<p style="font-size:13px;color:#555;word-break:break-all">Button not working? Use this link: ${SITE}/free/?t=${r.guide_token}</p>
<p>Want us to look at it with you? <a href="${SITE}/book?src=guide-email" style="color:#28282B">Book a free 30-minute call</a>.</p>
<p style="font-size:13px;color:#555">Gas Noir Digital, ${MAILING_ADDRESS}<br><a href="mailto:${INBOX}?subject=Unsubscribe" style="color:#555">Unsubscribe</a></p>
</div>`;
}

/* Claims the row, sends once, records what happened. Anything unsent is picked up by /guide/retry. */
export async function sendGuide(db: Database, env: Env, doFetch: Fetch, id: string) {
  if (!env.get('BREVO_API_KEY') || !env.get('BREVO_SENDER')) return;   // not set up: don't use up a try
  const [row] = await db('/rest/v1/rpc/guide_claim', 'POST', { p_id: id });
  if (!row) return;
  let res: Response | null = null;
  try {
    res = await brevo(env, doFetch, '/smtp/email', {
      sender: { name: 'Gas Noir Digital', email: env.get('BREVO_SENDER') },
      replyTo: { email: INBOX, name: 'Jerome, Gas Noir Digital' },
      to: [{ email: row.email }],
      subject: "Your guide: Where's the money?",
      htmlContent: guideEmail(row),
      // Brevo won't send twice for one key inside 30 minutes, so a lost reply can't become a second email.
      headers: { 'List-Unsubscribe': `<mailto:${INBOX}?subject=Unsubscribe>`, idempotencyKey: row.guide_send_key },
    });
  } catch { /* handled below */ }
  // No answer: it may have gone out. Leave the row 'sending', and /guide/retry asks again with the same key.
  if (!res) return;
  const reply = await res.json().catch(() => ({}));
  const sent = res.ok || reply.code === 'duplicate_parameter';
  if (!sent) console.error('guide email', res.status);                   // status only: no names or addresses in logs
  const done = sent
    ? { guide_status: 'sent', guide_sent_at: new Date().toISOString(), guide_message_id: reply.messageId ?? null }
    : { guide_status: row.guide_attempts >= 5 ? 'failed' : 'pending', guide_send_key: crypto.randomUUID() };
  await db(`/rest/v1/cap_signups?id=eq.${id}&guide_status=eq.sending`, 'PATCH', done);
  if (done.guide_status === 'failed') await tellJeromeItFailed(db, row);
}

/* Joining this Brevo list starts the day 3 and day 14 emails. Only confirmed readers get here. */
export async function startFollowUps(db: Database, env: Env, doFetch: Fetch, r: Row) {
  if (!env.get('BREVO_API_KEY') || !env.get('BREVO_LIST_ID')) return;
  // Brevo fills its emails with this and may not escape it, so letters, spaces, hyphens and apostrophes only.
  const typed = realName(r).replace(/[<>{}]/g, '');
  const name = /^[\p{L}\p{M}'\u2019 -]+$/u.test(typed) ? typed : '';
  const res = await brevo(env, doFetch, '/contacts', {
    email: r.email, listIds: [Number(env.get('BREVO_LIST_ID'))], updateEnabled: true,
    attributes: { GUIDE_CODE: r.guide_token, ...(name ? { FIRSTNAME: name } : {}) },   // the code goes in the emails' links
  });
  if (!res.ok) console.error('follow-up list', res.status);
  if (!res.ok && res.status !== 400) return;                             // stays 'pending' for the retry
  await db(`/rest/v1/cap_signups?id=eq.${r.id}`, 'PATCH', res.ok
    ? { sync_status: 'synced', synced_at: new Date().toISOString() }
    : { sync_status: 'failed', sync_error: 'Brevo refused this contact (400)' });
}

/* Brevo keeps one opt-out list for single emails and another for campaigns. Leaving either one has to mean leaving both. */
export async function stopFollowUps(db: Database, env: Env, doFetch: Fetch, email: string) {
  if (!env.get('BREVO_API_KEY')) return;
  const list = env.get('BREVO_LIST_ID');
  const res = await brevo(env, doFetch, `/contacts/${encodeURIComponent(email)}?identifierType=email_id`,
    { emailBlacklisted: true, ...(list ? { unlinkListIds: [Number(list)] } : {}) }, 'PUT');
  // 404: they never opened the guide, so Brevo has no contact to block. Anything else: fail, so it is tried again.
  if (!res.ok && res.status !== 404) throw new Error(`follow-up block ${res.status}`);
  await db('/rest/v1/cap_signups?' + new URLSearchParams({ email: 'eq.' + email, sync_status: 'eq.synced', unsubscribed_at: 'not.is.null' }),
    'PATCH', { sync_status: 'held' });
}
