// Brevo's side of the monthly email. Each call gives what Brevo said. `Refused` means it said no, any other error means no answer came.
import { brevo, REPLY_TO, type Row } from '../_shared/guide.ts';
import type { Call } from './outbox.ts';

export class Refused extends Error {
  constructor(readonly status: number, question: string) { super(`Brevo said ${status} to ${question}`); }
}
async function ask(c: Call, path: string, method = 'GET', body?: Row): Promise<Row> {
  const res = await brevo(c.env, c.fetch, path, body, method);
  if (!res.ok) throw new Refused(res.status, `${method} ${path}`);
  return res.status === 204 ? {} : await res.json();
}

export interface Campaign { id: number; status: string }
export interface Mail { subject: string; html: string }

/* `gone`: it was deleted inside Brevo. Every other status is Brevo's own word. */
export async function getCampaign(c: Call, id: number): Promise<Campaign> {
  try {
    return { id, status: (await ask(c, '/emailCampaigns/' + id)).status };
  } catch (e) {
    if (e instanceof Refused && e.status === 404) return { id, status: 'gone' };
    throw e;
  }
}

/* Newest first, page by page, and only on this list, so a test send is never mistaken for the real one. */
async function newest(c: Call, list: number, fits: (name: string) => boolean): Promise<Row | undefined> {
  for (let offset = 0; ; offset += 50) {
    const { campaigns = [] } = await ask(c, `/emailCampaigns?limit=50&offset=${offset}`);
    const hit = campaigns.find((x: Row) => fits(x.name) && x.recipients?.lists?.includes(list));
    if (hit || campaigns.length < 50) return hit;
  }
}
/* Only this exact name. */
export async function findCampaign(c: Call, name: string, list: number): Promise<Campaign | undefined> {
  const hit = await newest(c, list, (x) => x === name);
  return hit && { id: hit.id, status: hit.status };
}
/* `people` is how many got it, null when Brevo doesn't say. */
export async function newestTest(c: Call, list: number): Promise<{ name: string; status: string; people: number | null } | undefined> {
  const hit = await newest(c, list, (x) => x.startsWith('TEST'));
  if (!hit) return;
  const { status, statistics } = await ask(c, `/emailCampaigns/${hit.id}?statistics=globalStats`);         // it only counts when it's asked to
  return { name: hit.name, status, people: statistics?.globalStats?.sent ?? null };
}

const content = (c: Call, mail: Mail) =>
  ({ subject: mail.subject, htmlContent: mail.html, sender: { name: 'Gas Noir Digital', email: c.env.get('BREVO_SENDER') }, replyTo: REPLY_TO });
/* A draft. Nothing goes out until sendNow. */
export const createCampaign = async (c: Call, name: string, list: number, mail: Mail): Promise<number> =>
  (await ask(c, '/emailCampaigns', 'POST', { name, recipients: { listIds: [list] }, ...content(c, mail) })).id;
export const updateCampaign = (c: Call, id: number, mail: Mail) => ask(c, '/emailCampaigns/' + id, 'PUT', content(c, mail));
export const sendNow = (c: Call, id: number) => ask(c, `/emailCampaigns/${id}/sendNow`, 'POST');

export const peopleOn = async (c: Call, list: number): Promise<number> => (await ask(c, '/contacts/lists/' + list)).uniqueSubscribers;
/* Text message credits are a separate line in the same answer. */
export const emailsLeft = async (c: Call): Promise<number> => (await ask(c, '/account')).plan.find((p: Row) => p.type !== 'sms').credits;
