// The whole site on this computer, with nothing real behind it: the real pages, the real functions and the real database files, on the test stage.
//   deno run --cached-only --allow-read --allow-env --allow-net=127.0.0.1:8787 tests/stage/serve.ts      (it can't reach anything but this computer)
//   http://localhost:8787/events/   the site. It runs on the stage's clock, which starts on Monday, February 1, 2027 at 10 AM
//   http://localhost:8787/stage     the clock, the switches, the review links, and every email that "went out"
// Stop it and start it again for a clean one. Run its tests once first (deno test -A tests/stage), because they fetch the packages it needs.
import { handle as calendar } from '../../supabase/functions/calendar/handler.ts';
import { esc } from '../../supabase/functions/calendar/letters.ts';
import { reviewLink } from '../../supabase/functions/calendar/links.ts';
import { handle as capture } from '../../supabase/functions/capture/handler.ts';
import { handle as guide } from '../../supabase/functions/guide/handler.ts';
import { stage } from '../../supabase/functions/_shared/stage.ts';

export const HERE = 'http://localhost:8787';
const FOLDER = import.meta.dirname + '/../..', FUNCTIONS = { calendar, capture, guide };
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', xml: 'text/xml', txt: 'text/plain',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', ico: 'image/x-icon', webp: 'image/webp', pdf: 'application/pdf',
};

/* Every live address becomes this one, on the way to the browser. The visitor counter goes. */
const swap = (text: string) => text
  .replace(/<script[^>]*cloudflareinsights[^>]*><\/script>/g, '')
  .replaceAll('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', '/stage/turnstile.js')
  .replaceAll('https://zvwriojpfjbcyszovggk.supabase.co', HERE).replaceAll('https://gasnoir.digital', HERE);

const TURNSTILE = `{ const boxes = [];
  window.turnstile = { render: (slot, o) => boxes.push(o) - 1, reset() {}, execute: (i) => setTimeout(() => boxes[i].callback('a-person'), 50) }; }`;
const CLOCK = (ahead: number) => `{ const Real = Date, ahead = ${ahead};
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + ahead); } static now() { return Real.now() + ahead; } }; }`;

// The events from the mock-up. Every one is made up. [name, starts, ends, area, side, price, age, handle or '' for ours, flyer colour or '' for none, about, status]
const SAMPLES: [string, string, string | null, string, string, number, string, string, string, string, string?][] = [
  ['Open Studio Night', '02-04 19:00', '02-04 22:00', 'Queen West', 'both', 0, 'all', '', '#4682B4', 'Bring what you\u2019re working on. Shoot a portrait, meet a collaborator, stay for the playlist.'],
  ['Basement Riddim', '02-06 22:00', '02-07 02:00', 'Eglinton West', 'culture', 20, '19+', 'sample.sound', '#0E3B2E', 'Lovers rock till midnight, dancehall after. One room, one sound system.'],
  ['Founders & Patties', '02-07 11:00', '02-07 13:00', 'Little Jamaica', 'both', 15, 'all', 'sample.founders', '#C4622D', 'Sunday breakfast for people running something. Two founders talk, then we eat.'],
  ['Pitch in Five', '02-09 18:30', null, 'King East', 'creative', 0, 'all', 'sample.collective', '#20242A', 'Five minutes each. Real questions, no slides.'],
  ['After Hours Life Drawing', '02-12 20:00', '02-12 22:30', 'Junction', 'creative', 18, 'all', 'sample.studio', '#7A3B2E', 'Paper and charcoal are there. All levels.'],
  ['Soca Stretch', '02-13 14:00', '02-13 15:30', 'Scarborough', 'culture', 12, 'all', 'sample.movement', '', 'An hour of moving to soca. Wear something you can sweat in.'],
  ['Rate Card Clinic', '02-17 18:00', null, 'Online', 'creative', 0, 'all', 'sample.freelancers', '', 'Bring your rates and get them read by people who hire.', 'cancelled'],
  ['Black Makers Market', '02-20 12:00', '02-20 18:00', 'Regent Park', 'both', 0, 'all', 'sample.makers', '#8A5A00', 'Forty tables. Skincare, prints, hot sauce, denim.'],
  ['Zine Swap', '02-20 15:00', '02-20 17:00', 'Annex', 'creative', 0, 'all', 'sample.zines', '#5B2A86', 'Bring three, leave with three.'],
  ['Bring a Record', '02-20 21:00', '02-21 01:00', 'Kensington', 'both', 10, '19+', 'sample.selectors', '#1B4B6B', 'Bring one record. We play one side of it. Reggae, soul, house, whatever raised you.'],
  ['First Cut', '02-25 19:00', '02-25 21:30', 'Parkdale', 'creative', 10, 'all', 'sample.film.club', '#111111', 'Six short films that aren\u2019t finished yet. The directors want your notes.'],
  ['Carnival Warm-Up', '02-27 21:00', '02-28 02:00', 'Weston', 'culture', 25, '19+', 'sample.mas.band', '#E5127D', 'Winter needs a road march. Rags up.'],
  ['Last Song Sunday', '02-28 23:30', null, 'Ossington', 'both', 0, '19+', 'sample.late', '#3A2A5C', 'Starts late, ends later. Still on the page after midnight, when it\u2019s already March.'],
  ['Tags <b>stay</b> words <script>alert(1)</script>', '03-06 13:00', '03-06 16:00', '<i>Leslieville</i>', 'both', 0, 'all', 'sample.photo.club', '', '<img src=x onerror=alert(1)> Everything here has to show up as plain words.'],
  ['Sunday Dinner Social', '03-14 17:00', '03-14 20:00', 'Malton', 'culture', 35, 'all', 'sample.kitchen', '#6B1E2E', 'Long table, oxtail, and somebody\u2019s auntie on the aux.'],
  ['A Long Way Off', '05-15 14:00', null, 'High Park', 'creative', 0, 'all', 'sample.outside', '#2E6B3A', 'Past the two months on the page. Only its own link shows it.'],
];
const picture = (name: string, colour: string) => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 400 500"><rect width="400" height="500" fill="${colour}"/>
<circle cx="290" cy="130" r="86" fill="#FAF9F6" opacity=".22"/><g font-family="Arial Black,Arial" font-weight="900" font-size="52" fill="#FAF9F6">${name.split(' ').map((w, i, all) => `<text x="24" y="${470 - (all.length - 1 - i) * 54}">${esc(w)}</text>`).join('')}</g></svg>`);

export async function local() {
  const s = await stage({ SUPABASE_URL: HERE });
  await s.sql('update cal_state set submit_on = true, confirm_on = true, is_open = true, email_on = true');
  for (const [title, starts, ends, area, side, price, age, handle, colour, blurb, status = 'approved'] of SAMPLES) {
    const id = crypto.randomUUID(), flyer = colour ? `${id}/${id.slice(0, 8)}.jpg` : null;
    if (flyer) for (const bucket of ['cal-pending/', 'cal-flyers/']) s.files.set(bucket + flyer, picture(title, colour));
    await s.sql(`insert into cal_events (id, client_id, slug, status, title, blurb, starts_at, ends_at, area, in_creative, in_culture, is_free, price_from, age_limit, ticket_url, handle, is_ours,
        flyer_path, flyer_public, organizer_name, organizer_email, permission_text, permission_version, decided_at, created_at)
      select $1::uuid, gen_random_uuid(), $2, $3, $4, $5, ('2027-' || $6)::timestamp at time zone 'America/Toronto', ('2027-' || $7)::timestamp at time zone 'America/Toronto', $8, $9 <> 'culture', $9 <> 'creative',
        $10::numeric = 0, nullif($10::numeric, 0), $11, case when $10::numeric > 0 then 'https://tickets.example/' || $2 end, nullif($12, ''), $12 = '', $13, $13, 'Sample Organizer', 'organizer@example.test', 'Sample', 'sample',
        '2027-01-20T15:00Z', '2027-01-19T15:00Z'`,
      [id, title.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''), status, title, blurb, starts, ends, area, side, price, age, handle, flyer]);
  }

  let ahead = 0;                                                         // how far the stage's clock is ahead of the real one
  const setClock = (iso: string) => { ahead = Date.parse(iso) - Date.now(); s.at(iso); };
  setClock('2027-02-01T15:00:00Z');

  const call = async (name: string, path: string, init: RequestInit) => {
    const res = await FUNCTIONS[name as keyof typeof FUNCTIONS](new Request(HERE + path, init), s.env, s.fetch, s.later, s.now);
    await s.settle();                                                    // so the email is on /stage as soon as the page has its answer
    return new Response(swap(await res.text()) || null, { status: res.status, headers: { 'Content-Type': 'application/json' } });
  };

  async function press(form: FormData) {
    const [what, value] = [...form][0] as [string, string];
    if (what === 'clock') setClock(value);
    if (what === 'flip') await s.sql(`update cal_state set ${value} = not ${value}`);
    if (what === 'break') s.broken = s.broken ? null : /\/rest\//;
    if (what === 'brevo') for (const c of s.brevo.campaigns) {
      if (value === 'gone') c.id = 0;
      else if (!['draft', 'sent'].includes(c.status)) s.brevo.finish(c.id, value, value === 'sent' ? Infinity : 1);
    }
    if (what === 'tick') {
      setClock(new Date(s.now() + 15 * 60_000).toISOString());
      await call('calendar', '/functions/v1/calendar/tick', { method: 'POST', headers: { 'x-guide-secret': s.env.get('GUIDE_SECRET')! } });
    }
  }

  async function board() {
    const [state] = await s.sql('select submit_on, confirm_on, is_open, email_on from cal_state');
    const events = await s.sql(`select id, slug, title, status from cal_events order by status = 'pending' desc, starts_at`);
    const months = await s.sql(`select to_char(month, 'YYYY-MM') as month, status from cal_issues order by month`);
    const counts = await s.sql('select kind, sum(n) as n from cal_counts group by kind order by kind');
    const people = await s.sql(`select full_name, coalesce(email, phone) as at, tags, net_eligible(c, 'email', array['all']) as invites from net_contacts c order by created_at`);
    const alerts = await s.sql('select name, email, service, message from gnd_site_requests order by created_at desc');
    const button = (name: string, value: string, words: string) => `<button name="${name}" value="${value}">${words}</button> `;
    const letter = (to: string, subject: string, html: string) => `<p>To ${esc(to)}: <b>${esc(subject)}</b></p><iframe srcdoc="${esc('<base target="_top">' + swap(html))}"></iframe>`;
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>The stage</title><style>body{font:16px/1.5 sans-serif;max-width:900px;margin:20px auto;padding:0 16px}button{font:inherit;padding:8px;margin:0 0 6px}iframe{width:100%;height:420px;border:1px solid #888}</style>
<h1>The stage</h1><p>${new Date(s.now()).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'full', timeStyle: 'short' })} <a href="/events/">Calendar</a>, <a href="/events/submit/">Submit</a>, <a href="/list/">The list</a>, <a href="/rsvp/">RSVP</a></p>
<form method="post">${[['2027-01-12T15:00:00Z', 'Jan 12'], ['2027-01-26T15:05:00Z', 'Jan 26, preview'], ['2027-01-28T15:05:00Z', 'Jan 28, send'], ['2027-02-01T15:00:00Z', 'Feb 1'], ['2027-03-01T05:30:00Z', 'Mar 1, half past midnight'], ['2027-11-10T15:00:00Z', 'Nov 10']].map(([t, words]) => button('clock', t, words)).join('')}${button('tick', '1', '15 minutes later')}</form>
<form method="post">${Object.entries(state).map(([k, on]) => button('flip', k, `${k}: ${on ? 'on' : 'off'}`)).join('')}${button('break', '1', s.broken ? 'Database: down' : 'Database: up')}${button('brevo', 'sent', 'Brevo finishes sending')}${button('brevo', 'suspended', 'Brevo stops halfway')}${button('brevo', 'gone', 'Deleted inside Brevo')}</form>
<h2>Review links</h2><ul>${(await Promise.all(months.map(async (m) => `<li>${m.month}, ${m.status}: <a href="${swap(await reviewLink(s.env, 'issue', m.month))}">the monthly email</a></li>`))).join('')}
${(await Promise.all(events.map(async (e) => `<li>${e.status}: <a href="${swap(await reviewLink(s.env, 'event', e.id))}">${esc(e.title)}</a>, <a href="/events/?e=${e.slug}">its share link</a></li>`))).join('')}</ul>
<h2>On the lists in Brevo</h2><ul>${[...s.brevo.contacts.values()].map((c) => `<li>${esc(c.email)}: ${c.emailBlacklisted ? 'blocked' : c.listIds.map((l) => ({ 7: 'free guide', 8: 'monthly events' })[l] ?? l).join(', ')}</li>`).join('') || '<li>Nobody yet</li>'}</ul>
<h2>The contact list</h2><p>A press on the button counts here "15 minutes later".</p><ul>${people.map((p) => `<li>${esc(p.full_name)}, ${esc(p.at)}: ${p.invites ? 'gets' : 'does not get'} emails to the whole list. ${esc(p.tags.join(', '))}</li>`).join('') || '<li>Nobody yet</li>'}</ul>
<h2>What got counted</h2><p>${counts.map((c) => `${c.kind}: ${c.n}`).join(', ') || 'Nothing yet'}</p>
<h2>His phone alerts</h2><ul>${alerts.map((a) => `<li>${esc(a.service)}, ${esc(a.name)}: ${esc(a.message)}</li>`).join('') || '<li>None</li>'}</ul>
<h2>Emails, newest first</h2>${s.brevo.campaigns.map((c) => letter(`the whole list, ${c.status}`, c.subject, c.htmlContent)).join('')}${s.brevo.emails.toReversed().map((m) => letter(m.to[0].email, m.subject, m.htmlContent)).join('') || '<p>None yet</p>'}`;
  }

  async function answer(req: Request): Promise<Response> {
    s.at(new Date(Date.now() + ahead).toISOString());
    const path = decodeURIComponent(new URL(req.url).pathname), body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.clone().text();
    const as = (type: string, what: BodyInit, status = 200) => new Response(what, { status, headers: { 'Content-Type': TYPES[type], 'Cache-Control': 'no-store' } });
    if (path === '/stage') {
      if (req.method === 'GET') return as('html', await board());
      await press(await req.formData());
      return new Response(null, { status: 303, headers: { Location: '/stage' } });
    }
    if (path === '/stage/clock.js') return as('js', CLOCK(ahead));
    if (path === '/stage/turnstile.js') return as('js', TURNSTILE);
    if (path.startsWith('/functions/v1/')) {
      return await call(path.split('/')[3], path, { method: req.method, headers: { Origin: 'https://gasnoir.digital', 'Content-Type': 'application/json' }, body });
    }
    if (path.startsWith('/rest/v1/')) return await s.fetch(req.url, { method: req.method, headers: req.headers, body });

    const stored = /^\/storage\/v1\/object\/(?:public\/(?=cal-flyers\/)|sign\/)(.+)$/.exec(path), file = stored && s.files.get(stored[1]);
    if (file) return as(file[0] === 0x3c ? 'svg' : stored[1].split('.').pop()!, file as Uint8Array<ArrayBuffer>);
    for (const name of path.includes('..') || stored ? [] : [path, path + '.html', path.replace(/\/?$/, '/index.html')]) {
      const type = name.split('.').pop()!, found = Object.hasOwn(TYPES, type) && await Deno.readFile(FOLDER + name).catch(() => null);
      if (found) return as(type, ['html', 'js'].includes(type) ? swap(new TextDecoder().decode(found)).replace('<head>', '<head><script src="/stage/clock.js"></script>') : found);
    }
    return as('html', await Deno.readTextFile(FOLDER + '/404.html').then(swap), 404);
  }
  return { answer, s, [Symbol.asyncDispose]: () => s[Symbol.asyncDispose]() };
}

if (import.meta.main) {
  const { answer } = await local();
  Deno.serve({ hostname: '127.0.0.1', port: 8787, onListen: () => console.log(`${HERE}/events/ and ${HERE}/stage`) }, answer);
}
