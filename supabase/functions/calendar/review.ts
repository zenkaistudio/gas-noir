// The review page. A link's code opens one event, or one monthly email (issue.ts). Looking changes nothing, only /decide and /issue do.
import type { Row } from '../_shared/guide.ts';
import { HOUR } from './dates.ts';
import { checkEvent, clean } from './fields.ts';
import { change, checkFlyer, flyerLink, matchFlyer } from './flyer.ts';
import { reviewIssue } from './issue.ts';
import { eventLinkEnds, isCode } from './links.ts';
import { type Answer, type Call, sendFor } from './outbox.ts';

const shown = async (c: Call, event: Row) => ({ event, flyer_url: await flyerLink(c, event.flyer_path, c.now() + HOUR) });

/* The event behind a link, or what's wrong with the link. */
async function opened(c: Call, b: Row): Promise<Row | Answer> {
  if (!await isCode(c.env, 'event', b.id, b.code)) return [403, { error: 'link' }];
  const event = await c.rpc('cal_event', { p_id: b.id });
  return event && c.now() < eventLinkEnds(event) ? event : [410, { error: 'old' }];
}

export async function review(c: Call, b: Row): Promise<Answer> {
  if (b.kind === 'issue') return await reviewIssue(c, b);
  const event = await opened(c, b);
  return Array.isArray(event) ? event as Answer : [200, await shown(c, event)];
}

/* Approve, decline, edit, cancel, take down, or send a failed email again. The answer always holds the event as it is now. */
export async function decide(c: Call, b: Row): Promise<Answer> {
  const e = await opened(c, b);
  if (Array.isArray(e)) return e as Answer;
  const answer = async (result: string, more: Row = {}): Promise<Answer> => [200, { result, ...more, ...await shown(c, await c.rpc('cal_event', { p_id: e.id })) }];

  if (b.action === 'resend') {
    const failed = await c.db(`/rest/v1/cal_outbox?select=id&status=eq.failed&event_id=eq.${e.id}`);
    for (const o of failed) await c.rpc('cal_outbox_again', { p_id: o.id });
    c.later(sendFor(c, e.id));
    return answer(failed.length ? 'ok' : 'refused');
  }

  const { p: fields, bad } = b.fields ? checkEvent(b.fields, c.now(), e.starts_at) : { p: null, bad: {} as Record<string, string> };
  if (fields && typeof b.fields.ours === 'boolean') fields.ours = b.fields.ours;
  const reason = clean(b.reason);
  if (b.action === 'decline' && !reason) bad.reason = 'missing';
  if ([...reason].length > 300) bad.reason = 'length';
  const picture = b.flyer ? checkFlyer(b.flyer) : undefined;
  if (typeof picture === 'string') bad.flyer = picture;
  if (Object.keys(bad).length) return answer('fields', { fields: bad });

  const { result, event } = await change(c, e.id, Number(b.rev) || 0, String(b.action), { reason, ...(fields ? { fields } : {}) }, picture as Uint8Array<ArrayBuffer> | undefined);
  if (result === 'ok') {
    const wanted = ['approved', 'cancelled'].includes(event.status) ? event.flyer_path : null;
    await matchFlyer(c, { id: e.id, flyer_public: event.flyer_public, wanted, flyer_trash: [] })
      .catch((err) => console.error('flyer', (err as Error).message));    // the page shows the event without it, and /tick tries again
    c.later(sendFor(c, e.id));
  }
  return answer(result);
}
