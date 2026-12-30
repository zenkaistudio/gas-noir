// An organizer sends in an event. The organizer gets no email until Jerome decides, so nobody can use the form to email a stranger.
import type { Row } from '../_shared/guide.ts';
import { SITE_CONFIG, verifyTurnstile } from '../capture/handler.ts';
import { checkForm } from './fields.ts';
import { change, checkFlyer } from './flyer.ts';
import { type Answer, type Call, sendFor } from './outbox.ts';

const MIN_ELAPSED_MS = 3000;

/* Jerome's switch. */
export const isOpen = async (c: Call): Promise<boolean> => (await c.db('/rest/v1/cal_state?select=submit_on'))[0].submit_on;

export async function submit(c: Call, b: Row): Promise<Answer> {
  if (b.website) return [422, { error: 'rejected' }];                    // the field people can't see
  if (!(Number(b.elapsed_ms) >= MIN_ELAPSED_MS)) return [429, { error: 'too_fast' }];
  const { p, bad } = checkForm(b, c.now());
  if (Object.keys(bad).length) return [400, { error: 'fields', fields: bad }];
  const human = b.turnstile_token && await verifyTurnstile(String(b.turnstile_token), c.env.get('TURNSTILE_SECRET')!, c.fetch, SITE_CONFIG['gasnoir.digital'].hostnames);
  if (!human || !human.ok) return [403, { error: 'turnstile' }];

  const saved = await c.rpc('cal_submit', { p });                        // the event, Jerome's alert and a help request, together
  if (saved.error) return [saved.error === 'closed' ? 409 : 429, { error: saved.error }];
  const flyer = b.flyer ? await addFlyer(c, saved, b.flyer).catch(() => 'failed') : 'none';
  c.later(sendFor(c, saved.id));
  return [200, { ok: true, flyer }];
}

/* The event is already in, so a flyer that doesn't work never loses it. The same form sent twice may bring the flyer the first one lost,
   but never after Jerome decided: he hasn't seen it. */
async function addFlyer(c: Call, saved: Row, flyer: unknown): Promise<'saved' | 'failed'> {
  if (saved.again) {
    const e = await c.rpc('cal_event', { p_id: saved.id });
    if (e.flyer_path) return 'saved';
    if (e.status !== 'pending') return 'failed';
  }
  const picture = checkFlyer(flyer);
  if (typeof picture === 'string') return 'failed';
  return (await change(c, saved.id, saved.rev, 'edit', {}, picture)).result === 'ok' ? 'saved' : 'failed';
}
