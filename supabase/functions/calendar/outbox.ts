// Single emails, to Jerome and to organizers. The database decides what's due and what no longer fits (cal_outbox_due, cal_outbox_claim).
// Each email is written when it sends, so it always says what's true at that moment.
import { type Database, type Env, type Row, canSend, sendOne } from '../_shared/guide.ts';
import { flyerLink } from './flyer.ts';
import { previewOf } from './issue.ts';
import { type Letter, noLetter, toJerome, yesLetter } from './letters.ts';
import { eventLinkEnds, reviewLink } from './links.ts';

/* What every route gets to work with. */
export interface Call {
  env: Env;
  fetch: typeof fetch;
  now: () => number;
  later: (p: Promise<unknown>) => void;                                  // for work nobody should wait for
  db: Database;
  // deno-lint-ignore no-explicit-any
  rpc: (name: string, args?: Row) => Promise<any>;
}
/* What a page's route gives back. */
export type Answer = [status: number, body: Row];

async function write(c: Call, o: Row): Promise<Letter> {
  if (o.kind === 'preview') return await previewOf(c, o.month);
  const e = await c.rpc('cal_event', { p_id: o.event_id });
  if (o.kind === 'yes') return yesLetter(e);
  if (o.kind === 'no') return noLetter(e);
  return toJerome(e, o.kind, await reviewLink(c.env, 'event', e.id), await flyerLink(c, e.flyer_path, eventLinkEnds(e)));    // the picture lasts as long as the link
}

/* Sends one if it's due. Without the keys it needs, it doesn't take it, so no try is used up. */
export async function sendLetter(c: Call, id: string) {
  if (!canSend(c.env) || !c.env.get('CAL_LINK_SECRET')) return;
  const [o] = await c.rpc('cal_outbox_claim', { p_id: id });
  if (!o) return;
  const said = await sendOne(c.env, c.fetch, { ...await write(c, o), key: o.send_key });
  if (said) await c.rpc('cal_outbox_done', { p_id: o.id, p_send_key: o.send_key, p_outcome: said.outcome });
}

/* Right after something happened to an event. Whatever doesn't get through waits for /tick. */
export async function sendFor(c: Call, event: string) {
  const waiting = await c.db(`/rest/v1/cal_outbox?select=id&status=eq.pending&event_id=eq.${event}`);
  await Promise.allSettled(waiting.map((o) => sendLetter(c, o.id)));
}
