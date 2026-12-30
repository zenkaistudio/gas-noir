// The monthly email. Written again every time it's needed, from the events as they are then. The words are a draft for Jerome to read.
// Many email programs drop style sheets, so each look sits on its own tag. It has to read well with pictures off, too.
import { MAILING_ADDRESS, type Row, SITE } from '../_shared/guide.ts';
import { dayName, monthDates, monthName, nextMonth, whenText } from './dates.ts';
import { esc, priceText, whereText } from './letters.ts';

const FLYERS = 4, AT_MOST = 20;                                          // the first four get their flyer, the rest is on the page
const FONT = 'font-family:Montserrat,Arial,sans-serif;color:#28282B';
const table = (style: string, rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${style}">${rows}</table>`;
const button = (href: string, words: string) =>
  `<a href="${href}" style="display:inline-block;${FONT};background:#28282B;color:#FAF9F6;padding:13px 20px;border-radius:8px;font-size:16px;font-weight:700;text-decoration:none">${words}</a>`;
const tag = (words: string) => `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 8px;border:1px solid #8a8b91;border-radius:4px;font-size:13px;font-weight:600;color:#5b5c62">${words}</span>`;

/* With its flyer beside it, or as a shorter row of text. */
function block(e: Row, picture: string | null): string {
  const link = `${SITE}/events/?e=${e.slug}`, pad = picture ? 22 : 16;
  const words = `<td valign="top" style="padding:${pad}px 0;${FONT};font-size:16px;line-height:1.45;word-break:break-word">
${e.ours ? '<p style="margin:0 0 6px;font-size:14px;font-weight:700;color:#2f658f">Gas Noir event</p>\n' : ''}<h2 style="margin:0 0 6px;font-size:${picture ? 22 : 19}px;line-height:1.2;font-weight:800"><a href="${link}" style="color:#28282B;text-decoration:${picture ? 'none' : 'underline'}">${esc(e.title)}</a></h2>
<p style="margin:0 0 4px;font-weight:700">${esc(whenText(e))}</p>
<p style="margin:0 0 8px">${esc(whereText(e))}<br>${esc(priceText(e))}${e.age === 'all' ? '' : ', ' + esc(e.age)}</p>
<p style="margin:0">${e.creative ? tag('Creatives + business owners') : ''}${e.culture ? tag('Black + Caribbean Toronto') : ''}</p>${picture ? `\n<p style="margin:8px 0 0">${button(link, 'See the event')}</p>` : ''}</td>`;
  const flyer = picture && `<td width="38%" valign="top" style="padding:${pad}px 18px ${pad}px 0"><a href="${link}"><img src="${esc(picture)}" alt="Flyer for ${esc(e.title)}" width="210" style="display:block;width:100%;height:auto;border:0;${FONT};font-size:14px"></a></td>`;
  return table(`border-top:${picture ? '2px solid #28282B' : '1px solid #8a8b91'}`, `<tr>${flyer ?? ''}${words}</tr>`);
}

/* `events` are the month's approved ones, ours first, then by date. `files` is where the public flyers are. */
export function monthlyEmail(month: string, events: Row[], files: string): { subject: string; html: string } {
  const name = monthName(month), next = nextMonth(month), many = `${events.length} community event${events.length === 1 ? '' : 's'}`;
  const subject = `${name} in Toronto: ${many}`;
  return { subject, html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"><title>${subject}</title>
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700;800&amp;display=swap" rel="stylesheet"><!--<![endif]--></head>
<body style="margin:0;padding:0;background:#FAF9F6">
<div style="display:none;max-height:0;overflow:hidden">${events.slice(0, 3).map((e) => esc(e.title)).join(', ')}</div>
${table('background:#FAF9F6', `<tr><td align="center" style="padding:0 20px"><!--[if mso]><table role="presentation" width="600"><tr><td><![endif]-->
${table('max-width:600px;text-align:left', `<tr><td style="border-top:6px solid #4682B4;padding:24px 0 30px;${FONT}">
<a href="${SITE}/events/"><img src="${SITE}/assets/logo.png" alt="Gas Noir Digital" width="110" style="display:block;border:0;${FONT};font-weight:700"></a>
<h1 style="margin:26px 0 8px;font-size:38px;line-height:1.05;font-weight:800">${name} in Toronto</h1>
<p style="margin:0;font-size:18px;line-height:1.45">${many}. Going with someone? Send it to them.</p></td></tr>
<tr><td>
${events.slice(0, AT_MOST).map((e, i) => block(e, i < FLYERS && e.flyer ? files + e.flyer : null)).join('\n')}
</td></tr>
<tr><td style="border-top:2px solid #28282B;padding:26px 0 34px">${button(`${SITE}/events/?m=${month}`, events.length > AT_MOST ? `See all ${many.replace('community ', '')}` : 'Open the calendar')}</td></tr>
<tr><td style="padding:0 0 30px;${FONT};font-size:17px;line-height:1.5">
<p style="margin:0 0 18px"><b>Next one: ${dayName(monthDates(next).send)}.</b> ${monthName(next)}'s events come to you that morning.</p>
<p style="margin:0">Know someone building something? Send them the submit link.<br><a href="${SITE}/events/submit/" style="color:#2f658f;font-weight:700">gasnoir.digital/events/submit/</a></p></td></tr>
<tr><td style="border-top:1px solid #cfccc3;padding:18px 0 34px;${FONT};font-size:13px;line-height:1.5;color:#5b5c62">Gas Noir Digital, ${MAILING_ADDRESS}<br>You're getting this because you signed up at gasnoir.digital. <a href="{{ unsubscribe }}" style="color:#5b5c62">Unsubscribe</a></td></tr>`)}
<!--[if mso]></td></tr></table><![endif]--></td></tr>`)}
</body></html>` };
}
