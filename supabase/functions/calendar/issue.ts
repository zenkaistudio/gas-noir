// The monthly email, moved along by /tick. The database holds the rules about which move is allowed and when (cal_issue_move), and gives
// the month to one run at a time (cal_issue_claim). This file asks Brevo, and never sends a month twice:
//   - one campaign per month. We only make it while no number is saved, and once one is, the database refuses any other
//   - it has a fixed name, and we look for that name first, in case a run made it and died before saving its number
//   - each save checks that this run still holds the month, the last one right before pressing send
//   - before anything else we ask Brevo what became of it, so a lost answer can't become a second email
import { type Row, stopLeavers } from '../_shared/guide.ts';
import { createCampaign, emailsLeft, findCampaign, getCampaign, newestTest, peopleOn, Refused, sendNow, updateCampaign } from './campaign.ts';
import { DAY, monthDates, there } from './dates.ts';
import { type Letter, monthAlert, previewLetter } from './letters.ts';
import { isCode, issueLinkEnds, reviewLink } from './links.ts';
import { monthlyEmail } from './monthly.ts';
import type { Answer, Call } from './outbox.ts';

const NEEDS = ['BREVO_API_KEY', 'BREVO_SENDER', 'BREVO_EVENTS_LIST_ID', 'CAL_LINK_SECRET'];
const BUSY = ['queued', 'in_process', 'in_review', 'cancelling'];
const SPARE = 60;                                                        // emails kept for the guide, confirm and alert emails that day
const MAX_TRIES = 5;

const realList = (c: Call) => Number(c.env.get('BREVO_EVENTS_LIST_ID'));
const written = (c: Call, month: string, events: Row[]) =>
  monthlyEmail(month, events, c.env.get('SUPABASE_URL')!.replace(/\/+$/, '') + '/storage/v1/object/public/cal-flyers/');
const isFirst = async (c: Call) => !(await c.db('/rest/v1/cal_issues?select=month&status=eq.sent&limit=1')).length;
const emailOn = async (c: Call): Promise<boolean> => (await c.db('/rest/v1/cal_state?select=email_on'))[0].email_on;

/* Both check the claim. A move that isn't allowed gives the month back as it was. */
const move = async (c: Call, r: Row, to: string, set: Row = {}): Promise<Row> =>
  await c.rpc('cal_issue_move', { p_month: r.month, p_to: to, p_claim: r.claim_key, p_set: set }) ?? r;
const note = (c: Call, r: Row, set: Row): Promise<boolean> => c.rpc('cal_issue_note', { p_month: r.month, p_claim: r.claim_key, p_set: set });

/* The step in /tick. Every rule means "at or after", so a missed run is caught up by the next one. */
export async function moveMonth(c: Call) {
  if (NEEDS.some((name) => !c.env.get(name))) return;                    // not set up: don't use up a try
  const [plan] = await c.rpc('cal_issue_plan');
  const [held] = plan ? await c.rpc('cal_issue_claim', { p_month: plan.month }) : [];
  if (!held) return;
  const r = await advance(c, held);
  if (r.status !== 'held' && r.status !== 'failed') return;
  const month = r.month.slice(0, 7), link = c.now() < issueLinkEnds(month) ? await reviewLink(c.env, 'issue', month) : null;
  // Said on every run, but the same ref counts once. A new yes from Jerome makes a new one.
  await c.rpc('cal_alert', { p_ref: `issue:${r.month}:${r.hold_reason}:${r.decided_at ?? ''}`, p_message: monthAlert(r, link) });
}

async function advance(c: Call, r: Row): Promise<Row> {
  const { send, skip } = monthDates(r.month.slice(0, 7));
  if (r.status === 'failed' && r.campaign_id) {                          // he may have resumed it inside Brevo, or deleted it
    const x = await getCampaign(c, r.campaign_id).catch(() => null);
    if (x?.status === 'sent') return await move(c, r, 'sent');
    if (x && BUSY.includes(x.status)) return r;                          // Brevo is on it again, so the 8th doesn't close it
    if (x?.status === 'gone' && await note(c, r, { hold_reason: 'gone' })) r = { ...r, hold_reason: 'gone' };
  }
  if (c.now() >= Date.parse(skip) && !(r.status === 'sending' && r.campaign_id)) return await move(c, r, 'skipped');
  if (r.status === 'sending') return await trySending(c, r);
  if (c.now() < Date.parse(send) || !['planned', 'previewed', 'approved'].includes(r.status)) return r;
  const hold = async (why: string) => await move(c, r, 'held', { hold_reason: (await c.rpc('cal_issue_events', { p_month: r.month })).length ? why : 'no_events' });   // with no events his Send isn't enough
  if (r.status === 'planned') return await hold('no_preview');
  if (!await emailOn(c)) return r;
  const going = await move(c, r, 'sending');
  if (going.status === 'sending') return await trySending(c, going);
  if (r.status === 'approved') return r;
  return await hold(await isFirst(c) ? 'first' : Date.parse(r.previewed_at) > c.now() - DAY ? 'late_preview' : 'few_events');
}

/* The retry rule every email has. No answer: ask once more on the next run, that isn't a try. Otherwise a try is used up, and the database
   waits longer after each one. */
async function trySending(c: Call, r: Row): Promise<Row> {
  try {
    return await sendMonth(c, r);
  } catch (e) {
    console.error('monthly email', (e as Error).message);
    if (!(e instanceof Refused) && !r.asked_again) { await note(c, r, { asked_again: true }); return r; }
    const used = { attempts: r.attempts + 1, asked_again: false };
    if (used.attempts >= MAX_TRIES) return await move(c, r, 'failed', { ...used, hold_reason: 'brevo' });
    await note(c, r, used);
    return r;
  }
}

async function sendMonth(c: Call, r: Row): Promise<Row> {
  const list = realList(c), name = 'GND events ' + r.month.slice(0, 7), hold = (hold_reason: string) => move(c, r, 'held', { hold_reason });
  const campaign = r.campaign_id ? await getCampaign(c, r.campaign_id) : await findCampaign(c, name, list);
  if (campaign && !await note(c, r, { campaign_id: campaign.id })) return r;

  if (campaign?.status === 'sent') return await move(c, r, 'sent');
  if (campaign && BUSY.includes(campaign.status)) return r;              // Brevo has it. Not a try, ask again next time
  if (campaign && campaign.status !== 'draft') return await move(c, r, 'failed', { hold_reason: campaign.status === 'gone' ? 'gone' : 'stopped_there' });
  if (c.now() >= Date.parse(monthDates(r.month.slice(0, 7)).skip)) {     // only a draft is left, and it's too late to send it
    return await move(c, await move(c, r, 'failed', { hold_reason: 'brevo' }), 'skipped');
  }

  if (!await emailOn(c)) return r;                                       // switched off since. Brevo has a draft at most, so nothing goes

  const events: Row[] = await c.rpc('cal_issue_events', { p_month: r.month });
  if (!events.length) return await hold('no_events');
  await stopLeavers(c.db, c.env, c.fetch);                               // whoever left on the contact list's side is off Brevo's list first
  const people = await peopleOn(c, list);
  if (!people) return await hold('no_people');
  if (!(await emailsLeft(c) >= people + SPARE)) return await hold('few_emails');

  const mail = written(c, r.month.slice(0, 7), events), first = await isFirst(c);
  if (campaign) await updateCampaign(c, campaign.id, mail);
  const id = campaign?.id ?? await createCampaign(c, name, list, mail);
  if (!await note(c, r, { campaign_id: id, event_ids: events.map((e) => e.id), recipients: people })) return r;
  if (!await emailOn(c)) return r;                                       // switched off while we were busy: the draft stays a draft
  if (first && !await c.rpc('cal_open', { p_month: r.month, p_claim: r.claim_key })) return r;      // so the first email never points at a closed page
  try {
    await sendNow(c, id);
  } catch (e) {
    if (e instanceof Refused && e.status === 402) return await hold('few_emails');
    throw e;
  }
  return r;                                                              // still 'sending'. It's 'sent' once Brevo says it finished
}

// ---- what Jerome sees

/* The month, the way the preview letter and the review page show it. */
async function shown(c: Call, r: Row): Promise<{ issue: Row; events: Row[] }> {
  const month = r.month.slice(0, 7), { preview, send } = monthDates(month);
  const [events, numbers, brevo_people, first] = await Promise.all([
    c.rpc('cal_issue_events', { p_month: r.month }), c.rpc('cal_numbers'), peopleOn(c, realList(c)).catch(() => null), isFirst(c),
  ]);
  const can = ({ previewed: ['send', 'stop'], approved: ['stop'], held: ['send', 'stop'], stopped: ['send'], failed: r.hold_reason === 'brevo' ? ['retry', 'stop'] : ['stop'] } as Row)[r.status] ?? [];
  return { events, issue: {
    month, status: r.status, hold_reason: r.hold_reason, has_campaign: r.campaign_id !== null, first, preview_at: preview, send_at: send, sent_at: r.sent_at, people: numbers.people, brevo_people, numbers, can,
    events: await Promise.all(events.map(async (e: Row) => ({ title: e.title, starts_at: e.starts_at, ours: e.ours, link: await reviewLink(c.env, 'event', e.id) }))),
  } };
}

/* The Tuesday letter. */
export async function previewOf(c: Call, month: string): Promise<Letter> {
  const [r] = await c.db('/rest/v1/cal_issues?month=eq.' + month);
  return previewLetter((await shown(c, r)).issue, await reviewLink(c.env, 'issue', month.slice(0, 7)), c.now());
}

/* The month behind a review link, or what's wrong with the link. */
async function opened(c: Call, b: Row): Promise<Row | Answer> {
  if (!await isCode(c.env, 'issue', b.month, b.code)) return [403, { error: 'link' }];
  const [r] = await c.db(`/rest/v1/cal_issues?month=eq.${b.month}-01`);
  return r && c.now() < issueLinkEnds(b.month) ? r : [410, { error: 'old' }];
}

/* The review page: the month, and the email as it would go out right now. */
export async function reviewIssue(c: Call, b: Row): Promise<Answer> {
  const r = await opened(c, b);
  if (Array.isArray(r)) return r as Answer;
  const { issue, events } = await shown(c, r);
  return [200, { issue, html: events.length ? written(c, issue.month, events).html : null }];
}

/* /issue: Jerome's Send, Stop and Try again. Nothing goes out from here. /tick does that, at 10 AM on Thursday or on its next run after that. */
export async function press(c: Call, b: Row): Promise<Answer> {
  const r = await opened(c, b);
  if (Array.isArray(r)) return r as Answer;
  const to = b.action === 'stop' ? 'stopped' : ['send', 'retry'].includes(b.action) ? 'approved' : null;
  const moved = to && await c.rpc('cal_issue_move', { p_month: r.month, p_to: to });
  const [now] = moved ? [moved] : await c.db('/rest/v1/cal_issues?month=eq.' + r.month);
  return [200, { result: moved ? 'ok' : now.status === to ? 'already' : 'refused', issue: (await shown(c, now)).issue }];
}

// ---- the test list. Only for whoever holds the scheduler's secret. Nothing here touches cal_issues, so a test can't be mistaken for the real one

/* When Brevo says no, the answer names the question. */
async function onTestList(c: Call, job: (list: number) => Promise<Row>): Promise<Answer> {
  const [list, ...real] = ['BREVO_TEST_LIST_ID', 'BREVO_EVENTS_LIST_ID', 'BREVO_LIST_ID'].map((name) => Number(c.env.get(name)));
  if (!list || !real.every((id) => id && id !== list)) return [503, { error: 'not-configured' }];      // a real list's number here would send the test to everybody on it
  try {
    return [200, { result: 'ok', issue: null, ...await job(list) }];
  } catch (e) {
    if (e instanceof Refused) return [200, { result: 'refused', issue: null, why: e.message }];
    throw e;
  }
}

/* A real send of this month's email. Its name starts with TEST. The emails left come first: without that answer the real one could never go. */
export const testSend = (c: Call, month: string) => onTestList(c, async (list) => {
  const emails_left = await emailsLeft(c), events = await c.rpc('cal_issue_events', { p_month: month + '-01' });
  if (!events.length) return { result: 'refused', why: 'no approved event in ' + month, emails_left };
  await sendNow(c, await createCampaign(c, 'TEST ' + there(c.now()), list, written(c, month, events)));
  return { emails_left };
});

/* What became of the newest test, and how many people got it. */
export const testCount = (c: Call) => onTestList(c, async (list) => await newestTest(c, list) ?? { result: 'refused', why: 'no TEST campaign on the test list' });
