/* Open RSVPs. To add or change an event, edit this list and push.
   code: lower-case letters, digits and dashes, 3-28 characters. A NEW code must also be added to the
         database table net_open_events, or RSVPs to it wait for review instead of landing.
   days: values are slugs (a-z, 0-9, space, dash, max 20), e.g. { value: 'sat', label: 'Saturday' }.
   date: 'YYYY-MM-DD' once set (the RSVP closes the day after), or null for "coming soon".
   days: the choices shown under "Which days?" (leave [] for a one-day event). */
window.GN_EVENTS = [
  {
    code: 'networking-dinner-2',
    name: 'Networking Dinner · Edition 2',
    when: 'Date coming soon',
    date: null,
    where: 'Toronto',
    blurb: 'Twenty-five seats. Founders, creatives and operators around one table. RSVP now and we’ll send you the date and details first.',
    days: []
  },
  {
    code: 'birthday-2027',
    name: 'Jerome’s Birthday',
    when: 'February 2027 · date coming soon',
    date: null,
    where: 'Toronto',
    blurb: 'Come celebrate. RSVP now and we’ll send you the date and location as soon as it’s set.',
    days: []
  }
];
