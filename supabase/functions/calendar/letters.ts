// The words of every single email the calendar sends. outbox.ts sends them, and a reply always reaches Jerome.
import { INBOX, MAILING_ADDRESS, type Row, SITE } from '../_shared/guide.ts';
import { dayName, whenText } from './dates.ts';

export interface Letter { to: string; subject: string; html: string }

/* Organizers type these words. Brevo runs { } as its own code, so those go, and the rest can't become HTML. */
export const plain = (v: unknown) => String(v ?? '').replace(/[{}]/g, '');
export const esc = (v: unknown) => plain(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const money = (n: number) => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
export const priceText = (e: Row) => e.free ? 'Free' : (e.price_exact ? '' : 'From ') + money(e.price);
export const whereText = (e: Row) => [e.venue, e.area].filter(Boolean).join(', ');
export const viewsText = (e: Row) => [e.creative && 'Creatives + business owners', e.culture && 'Black + Caribbean Toronto'].filter(Boolean).join(' and ');

const button = (href: string, words: string) => `<p><a href="${esc(href)}" style="display:inline-block;background:#28282B;color:#FAF9F6;padding:14px 24px;text-decoration:none;font-weight:700">${words}</a></p>
<p style="font-size:13px;color:#555;word-break:break-all">Button not working? Use this link: ${esc(href)}</p>`;
const page = (...parts: string[]) => `<div style="font:17px/1.6 Montserrat,Arial,sans-serif;color:#28282B;max-width:560px">
${parts.join('\n')}
<p style="font-size:13px;color:#555">Gas Noir Digital, ${MAILING_ADDRESS}</p>
</div>`;

/* To Jerome: a new event, or one that has waited 48 hours. The ticket address is written out in full, so he sees where it really goes. */
export function toJerome(e: Row, kind: 'alert' | 'reminder', link: string, flyer: string | null): Letter {
  const facts: [string, unknown][] = [
    ['When', whenText(e)], ['Where', whereText(e)], ['Price', priceText(e)], ['Age', e.age === 'all' ? 'All ages' : e.age], ['Views', viewsText(e)],
    ['About', e.blurb], ['Ticket link', e.ticket_url], ['Instagram', e.handle && '@' + e.handle],
    ['Organizer', [e.organizer_name, e.organizer_email].filter(Boolean).join(', ')], ['Wants help with', e.help_wanted.join(', ')],
  ];
  const [subject, first] = kind === 'alert' ? ['New event: ', "Somebody sent in an event. It isn't on the calendar until you approve it."]
    : ['Still waiting for you: ', `This one came in on ${dayName(e.created_at)}. The organizer hasn't heard back yet.`];
  return { to: INBOX, subject: subject + plain(e.title), html: page(
    `<p>${first}</p>`,
    `<p style="font-size:22px;font-weight:700">${esc(e.title)}</p>`,
    ...facts.filter(([, v]) => v).map(([name, v]) => `<p style="margin:0 0 8px;word-break:break-word"><b>${name}:</b> ${esc(v)}</p>`),
    flyer ? `<p><img src="${esc(flyer)}" alt="The flyer" width="320" style="max-width:100%;height:auto"></p>` : `<p>${e.flyer_path ? 'The flyer is on the review page.' : 'No flyer.'}</p>`,
    button(link, 'Open the review page'),
  ) };
}

/* To the organizer, after Jerome decides. */
export const yesLetter = (e: Row): Letter => ({ to: e.organizer_email, subject: 'Your event is approved: ' + plain(e.title), html: page(
  `<p>Hi ${esc(e.organizer_name)}, <b>${esc(e.title)}</b> is approved. This link works right now, so go ahead and share it.</p>`,
  button(`${SITE}/events/?e=${e.slug}`, 'See your event'),
  `<p>${esc(whenText(e))}<br>${esc(whereText(e))}</p>`,
  '<p>Something to change, or a flyer to add? Reply to this email.</p>',
) });

export const noLetter = (e: Row): Letter => ({ to: e.organizer_email, subject: 'About your event: ' + plain(e.title), html: page(
  `<p>Hi ${esc(e.organizer_name)}, thanks for sending us <b>${esc(e.title)}</b>. We're not putting it on the calendar.</p>`,
  `<p><b>Why:</b> ${esc(e.decline_reason)}</p>`,
  '<p>Something changed, or did we get it wrong? Reply to this email.</p>',
) });
