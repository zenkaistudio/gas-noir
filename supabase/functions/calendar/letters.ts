// The words of every single email the calendar sends. outbox.ts sends them, and a reply always reaches Jerome.
import { INBOX, MAILING_ADDRESS, type Row, SITE } from '../_shared/guide.ts';
import { DAY, dayName, monthName, whenText } from './dates.ts';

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

// ---- to Jerome, about the monthly email. `i` is the month the way the review page shows it (issue.ts).

const FREE = 240;                                                        // the free plan's 300 a day, without the 60 that issue.ts keeps for other emails
const most = (i: Row) => Math.max(i.people, i.brevo_people ?? 0);

/* The same rules as cal_issue_move, in words. */
function ifNothing(i: Row, now: number): string {
  const n = i.events.length, day = dayName(i.send_at) + ' at 10 AM', left = Date.parse(i.send_at) - now;
  if (!i.numbers.state.email_on) return "nothing goes out. The monthly email's switch is off, so Send won't work yet either.";
  if (!n) return `nothing goes out. There isn't one approved event for ${monthName(i.month)} yet.`;
  if (left <= 0) return 'nothing goes out. This preview came too late, so the email waits for your Send. Press it and it goes within 15 minutes.';
  if (i.first) return `nothing goes out. The first one ever needs your Send. Press it and ${i.numbers.state.is_open ? `it goes out ${day}.` : `the calendar opens ${day}, and then the email goes.`}`;
  if (left < DAY) return 'nothing goes out. This preview came less than a day before the email, so it waits for your Send.';
  if (n < 8) return `nothing goes out. ${n} event${n === 1 ? ' is' : 's are'} approved, and with fewer than 8 it waits for your Send. Get to 8 by Thursday and it goes by itself.`;
  return `it goes out ${day}${most(i) > FREE ? " only if Brevo's paid plan is on" : ''}. Don't want it to? Press Stop.`;
}

export function previewLetter(i: Row, link: string, now: number): Letter {
  const name = monthName(i.month), n = i.numbers, brevo = i.brevo_people, head = (words: string) => `<p style="margin:28px 0 8px;font-size:20px;font-weight:700">${words}</p>`;
  const ours = (i.people === 1 ? '1 person' : i.people + ' people') + ' on our side', people = [brevo === null ? `${ours}. Brevo's count couldn't be read.` : `${ours}, ${brevo} in Brevo.`];
  if (brevo !== null && Math.abs(i.people - brevo) > 2) people.push("<b>Those two don't match.</b> The email goes to the people in Brevo, so have it checked before Thursday.");
  if (most(i) > FREE) people.push("<b>More than 240 people don't fit in one day on Brevo's free plan.</b> Without the paid plan this email will be held.");
  else if (most(i) >= 200) people.push('Brevo\'s free plan sends 300 emails a day, for everything we send, so the paid plan is next.');
  const numbers = [
    ['New people on the list', n.new_people], ['Events sent in', n.submitted], ['Approved', n.approved], ['Waiting for you', n.waiting], ['Asked for help', n.help],
    ['Views, Creatives + business owners', n.counts.view_creative], ['Views, Black + Caribbean Toronto', n.counts.view_culture], ['Ticket taps', n.counts.ticket], ['Shares', n.counts.share],
    ['Added to a calendar', n.counts.calendar], ['Taps on our own events', n.counts.ours],
  ];
  return { to: INBOX, subject: `Preview: ${name} in Toronto, ${i.events.length} event${i.events.length === 1 ? '' : 's'}`, html: page(
    `<p style="font-size:20px"><b>If you do nothing,</b> ${ifNothing(i, now)}</p>`,
    button(link, 'See the email, then Send or Stop'),
    head('Who gets it'), `<p>${people.join(' ')}</p>`,
    head("What's in it"), i.events.length ? '' : '<p>Nothing yet.</p>',
    ...i.events.map((e: Row) => `<p style="margin:0 0 10px"><b>${esc(e.title)}</b><br>${esc(whenText(e))}${e.ours ? '. Gas Noir event' : ''}. <a href="${esc(e.link)}" style="color:#28282B">Open</a></p>`),
    head('The last 30 days'), `<p>${numbers.map(([what, count]) => `${what}: ${count ?? 0}`).join('<br>')}</p>`,
  ) };
}

const WHY: Record<string, string> = {
  first: 'The first one ever needs your Send.',
  few_events: 'Fewer than 8 events are approved, so it waits for your Send.',
  no_preview: "The preview didn't get to you in time, so it waits for your Send.",
  late_preview: 'The preview came less than a day before, so it waits for your Send.',
  no_events: "There isn't one approved event. Approve some, then press Send.",
  no_people: 'Nobody is on the Monthly events list in Brevo. Get that fixed, then press Send.',
  few_emails: "Brevo doesn't have enough emails left today for everybody. Up to 240 people: press Send tomorrow. More than that: it needs the paid plan.",
  stopped_there: "Brevo stopped it, so some people may not have it yet. Open Brevo, find \"GND events MONTH\" under suspended campaigns, and press Resume. It then only goes to people who didn't get it. This page notices by itself. If Brevo won't resume it, press Stop.",
  gone: "It was deleted inside Brevo, so nobody can say who got it, and we don't send another one. Press Stop to end these alerts.",
  brevo: "Brevo said no, or didn't answer. Press Try again. We ask Brevo first, so nobody gets it twice.",
};
/* No link: it doesn't open any more, so the month is closed and no button would work. */
export const monthAlert = (r: Row, link: string | null) => `The monthly events email for ${monthName(r.month.slice(0, 7))} ` + (link
  ? `${r.status === 'held' ? 'is on hold' : "didn't finish"}. ${WHY[r.hold_reason].replace('MONTH', r.month.slice(0, 7))} ${link}`
  : `didn't finish in time, so this month is closed. Nothing to press.${r.campaign_id ? ' Some people may have it.' : ''}`);
