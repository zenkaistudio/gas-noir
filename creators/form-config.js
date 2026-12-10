/* ============================================
   GAS NOIR CREATIVE NETWORK: what the form asks
   Pure data + pure functions. No page access, no storage, no network.
   Change a question, a chip or an event name here; form.js only draws it.
   Every type chip must exist in ../data/type_to_skill.json. What a role answer means is in role-skills.js.
   Tests: form.test.cjs
============================================ */
(function (root) {
  'use strict';

  var CONTACT_EMAIL = 'jerome.gasnoirdigital@gmail.com';
  var MODES = ['apply', 'met', 'refer'];

  var TYPES = [
    { label: 'Crew', chips: [['videographer', 'Videographer'], ['photographer', 'Photographer'], ['music_video_director', 'Music video director'],
      ['video_editor', 'Video editor'], ['colourist', 'Colourist'], ['motion_vfx', 'Motion / VFX'], ['audio_engineer', 'Audio engineer'],
      ['graphic_designer', 'Graphic designer'], ['social_manager', 'Social media manager'], ['writer', 'Writer']] },
    { label: 'Music', chips: [['musician', 'Musician'], ['rapper', 'Rapper'], ['singer', 'Singer'], ['producer_dj', 'Producer / DJ'], ['music_marketing', 'Music marketing']] },
    { label: 'On camera', chips: [['actor', 'Actor'], ['model', 'Model'], ['host', 'Host'], ['dancer', 'Dancer'], ['comedian', 'Comedian'],
      ['podcaster', 'Podcaster'], ['ugc', 'UGC creator']] },
    { label: 'Style', chips: [['fashion', 'Fashion'], ['streetwear', 'Streetwear'], ['stylist', 'Stylist'], ['beauty', 'Beauty / MUA']] },
    { label: 'Food + events', chips: [['food', 'Food'], ['chef', 'Chef'], ['events_nightlife', 'Events / nightlife'], ['event_venue', 'Event venue']] },
    { label: 'Other', chips: [['lifestyle', 'Lifestyle'], ['fitness', 'Fitness'], ['athlete', 'Athlete'], ['artist_visual', 'Visual artist']] }
  ];

  var GENRES = same(['rap', 'drill', 'r&b', 'soul', 'dancehall', 'reggae', 'afrobeats', 'soca', 'pop', 'house', 'gospel', 'other']);
  /* Optional questions that fill a fact on the person's card in the crew directory (sandbox/build_vault.py CARD_ROWS).
     Never required. A field in two blocks (genres, software) is asked once. signups.py reads them: EXTRA_FIELDS, GEAR_FIELDS. */
  var SOFTWARE = { id: 'software', kind: 'chips', label: 'What do you edit on?', options: same(['DaVinci Resolve', 'Premiere Pro', 'Final Cut', 'CapCut', 'After Effects', 'other']) };
  var PLATFORMS = { id: 'platforms', kind: 'chips', label: 'Which platforms do you run?', options: same(['Instagram', 'TikTok', 'YouTube', 'X', 'Threads', 'Spotify', 'Facebook', 'other']) };

  var ROLE_BLOCKS = [
    { id: 'shooters', title: 'Shooting', types: ['videographer', 'photographer', 'music_video_director'], fields: [
      { id: 'shoot_what', kind: 'chips', label: 'What do you shoot?', options: same(['music videos', 'podcasts', 'events', 'commercial', 'short film', 'weddings', 'other']) },
      { id: 'camera', kind: 'text', label: 'Camera', placeholder: 'e.g. Sony FX3' },
      { id: 'lenses', kind: 'text', label: 'Lenses' },
      { id: 'light_audio_drone', kind: 'text', label: 'Lights, audio, drone' },
      SOFTWARE] },
    { id: 'editors', title: 'Editing', types: ['video_editor', 'colourist', 'motion_vfx'], fields: [
      { id: 'edit_what', kind: 'chips', label: 'What do you edit?', options: same(['music videos', 'reels', 'long form', 'podcast', 'commercial', 'other']) },
      SOFTWARE,
      { id: 'turnaround_60s', kind: 'select', label: 'How fast is a 60-second edit?', options: same(['Same day', '1-2 days', '3-5 days', 'A week+']) },
      { id: 'sample_link', kind: 'url', label: 'Link to one edit' },
      { id: 'edit_kit', kind: 'text', label: 'Computer or kit', placeholder: 'e.g. MacBook Pro M2' }] },
    { id: 'sound', title: 'Sound', types: ['audio_engineer', 'producer_dj'], fields: [
      { id: 'sound_what', kind: 'chips', label: 'What do you do with sound?', options: same(['recording', 'mixing + mastering', 'beats', 'DJ sets', 'live sound', 'location sound', 'other']) },
      { id: 'sound_gear', kind: 'text', label: 'Gear or studio' },
      { id: 'daw', kind: 'chips', label: 'Which DAW do you work in?', options: same(['Pro Tools', 'Logic Pro', 'Ableton Live', 'FL Studio', 'Studio One', 'Reaper', 'Cubase', 'other']) },
      { id: 'genres', kind: 'chips', label: 'Genres you work in', options: GENRES }] },
    { id: 'artists', title: 'Your music', types: ['musician', 'rapper', 'singer', 'producer_dj'], fields: [
      { id: 'genres', kind: 'chips', label: 'Genres', options: GENRES },
      { id: 'music_link', kind: 'url', label: 'Link to your music' },
      { id: 'artist_needs', kind: 'chips', label: 'What do you need right now?', options: same(['video', 'marketing', 'photos', 'studio', 'venue', 'styling']) },
      { id: 'performs_live', kind: 'select', label: 'Do you perform live?', options: same(['Yes, often', 'Sometimes', 'Not yet']) }] },
    { id: 'marketers', title: 'Marketing + design', types: ['music_marketing', 'social_manager', 'graphic_designer'], fields: [
      { id: 'market_what', kind: 'chips', label: 'What do you do?', options: same(['release rollout', 'playlist pitching', 'paid ads', 'influencer seeding', 'social media', 'cover art', 'thumbnails', 'branding', 'copywriting', 'press + PR', 'other']) },
      { id: 'genres', kind: 'chips', label: 'Genres you work in', options: GENRES },
      { id: 'result', kind: 'text', label: "One result you're proud of" },
      { id: 'result_link', kind: 'url', label: 'Link to it' },
      PLATFORMS] },
    { id: 'venue', title: 'Your venue', types: ['event_venue'], fields: [
      { id: 'venue_name', kind: 'text', label: 'Venue name' },
      { id: 'venue_uses', kind: 'chips', label: 'What can happen there?', options: same(['shoot', 'party', 'performance', 'podcast', 'other']) },
      { id: 'venue_capacity', kind: 'text', label: 'How many people fit?', inputmode: 'numeric', placeholder: 'e.g. 120' }] },
    { id: 'style', title: 'Style + beauty', types: ['fashion', 'streetwear', 'stylist', 'beauty', 'model'], fields: [
      { id: 'style_specialty', kind: 'chips', label: "What's your specialty?", options: same(['editorial', 'streetwear', 'music video styling', 'film / TV wardrobe', 'bridal', 'hair', 'makeup', 'nails', 'modelling', 'other']) }] }
  ];

  var EVENTS = { 'rdh-2026-11-27': 'Rock Da House', 'rdh-2026-11-28': 'Rock Da House', 'ascential-02': 'Ascential 02' };

  var OPEN_TO = [['film_tv', 'Film / TV roles'], ['short_film', 'Short films'], ['music_video', 'Music videos'], ['paid_campaign', 'Paid campaigns'],
    ['brand_collab', 'Brand collabs'], ['events', 'Events / hosting'], ['ugc', 'UGC'], ['gifted', 'Gifted / seeding'], ['crew', 'Crew work']];
  var WORKLOAD = [['open', 'Open'], ['some', 'Some room'], ['full', 'Full']];
  var DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
  var TEAM = [['jerome', 'Jerome'], ['romone', 'Romone'], ['courtney', 'Chef Courtney'], ['jared', 'Jared'], ['malcolm', 'Malcolm'], ['yousif', 'Yousif'],
    ['enzo', 'Enzo'], ['monty', 'Monty'], ['rahul', 'Rahul'], ['colin', 'Colin'], ['eli', 'Eli'], ['gebreel', 'Gebreel']];

  /* Most characters a typed answer may hold. Kept so that every box full, even
     with quotes that double in size when stored, stays under 18000 characters. */
  var LIMITS = {
    name: 120, stage_name: 120, email: 160, phone: 40, handle: 60, followers: 20, links: 800, city: 80, province: 60, country: 60, types_other: 80,
    best_at: 140, want_learn: 200, can_teach: 200, hours_week: 20, work: 1500, reel: 300, worked_with: 500, rates: 120,
    how_know: 200, where_met: 160,
    camera: 120, lenses: 160, light_audio_drone: 160, sample_link: 250, sound_gear: 200, music_link: 250,
    result: 240, result_link: 250, venue_name: 120, venue_capacity: 20, edit_kit: 160
  };

  var OPTIONS = {
    types: TYPES.reduce(function (a, g) { return a.concat(g.chips); }, []),
    open_to: OPEN_TO, workload: WORKLOAD, days: DAYS, referrer: TEAM,
    platform: same(['Instagram', 'TikTok', 'YouTube', 'Threads', 'X', 'Other'])
  };
  /* Room to paste a profile link, which is then turned into the handle. What is kept still obeys LIMITS. */
  var BOX_LIMITS = { handle: 300 };
  var MULTI = ['types', 'open_to', 'days'];
  ROLE_BLOCKS.forEach(function (b) {
    b.fields.forEach(function (f) {
      if (f.options) OPTIONS[f.id] = f.options;
      if (f.kind === 'chips' && MULTI.indexOf(f.id) < 0) MULTI.push(f.id);
    });
  });
  var CHECKS = ['adult', 'consent', 'ok_to_share'];
  var CHOICES = Object.keys(OPTIONS).concat(CHECKS);

  /* ROLES marks where the role questions go. */
  var ROLES = '*roles*';
  var FIELDS = {
    apply: ['name', 'stage_name', 'email', 'phone', 'handle', 'platform', 'followers', 'links', 'city', 'province', 'country', 'types', 'types_other', ROLES,
      'workload', 'hours_week', 'days', 'best_at', 'want_learn', 'can_teach', 'work', 'reel', 'worked_with', 'open_to', 'rates', 'where_met', 'consent', 'adult'],
    met: ['name', 'email', 'handle', 'platform', 'types', 'workload', 'best_at', 'where_met', 'stage_name', 'phone', 'links', 'city', 'province', 'country',
      'types_other', ROLES, 'consent', 'adult'],
    refer: ['referrer', 'name', 'stage_name', 'ok_to_share', 'email', 'phone', 'handle', 'platform', 'followers', 'city', 'province', 'country', 'types', 'types_other',
      'best_at', 'work', 'how_know', 'adult']
  };
  var REQUIRED = {
    apply: ['name', 'email', 'handle', 'city', 'types', 'workload', 'best_at', 'consent', 'adult'],
    met: ['name', 'handle', 'types', 'workload', 'consent', 'adult'],
    refer: ['referrer', 'name', 'handle', 'types', 'how_know', 'adult']
  };
  /* Met only: these sit inside the closed "Add your gear or links" part. */
  var COLLAPSED = ['stage_name', 'phone', 'links', 'city', 'province', 'country', 'types_other'];

  /* What each answer is called, in the list of things to fix and in "What you sent". */
  var NAMES = {
    referrer: 'Your name', name: 'Name', stage_name: 'Stage name', email: 'Email', phone: 'Phone', handle: 'Handle', platform: 'Platform', followers: 'Followers',
    links: 'Other links', city: 'City', province: 'Province or state', country: 'Country', types: 'What you do', types_other: 'Something else you do',
    workload: 'Workload', hours_week: 'Hours a week', days: 'Days', best_at: 'What you are best at', want_learn: 'Want to get better at', can_teach: 'Could teach',
    work: 'Past work', reel: 'Reel link', worked_with: 'People you worked with', open_to: 'Open to', rates: 'Typical rate', where_met: 'Where we met',
    how_know: 'How you know them', adult: '18 or older', consent: 'The OK to store this', ok_to_share: 'OK to share their contact'
  };
  ROLE_BLOCKS.forEach(function (b) { b.fields.forEach(function (f) { NAMES[f.id] = f.label.replace(/\?$/, ''); }); });
  NAMES.sample_link = 'Link to one edit'; NAMES.music_link = 'Music link'; NAMES.result_link = 'Result link'; NAMES.genres = 'Genres';
  NAMES.daw = 'DAW'; NAMES.platforms = 'Platforms you run'; NAMES.style_specialty = 'Specialty';

  function same(list) { return list.map(function (v) { return [v, v === 'r&b' ? 'R&B' : v.charAt(0).toUpperCase() + v.slice(1)]; }); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function uniq(list) { return list.filter(function (v, i) { return list.indexOf(v) === i; }); }

  function typeValues() { return OPTIONS.types.map(function (c) { return c[0]; }); }

  function blocksFor(mode, types) {
    if (mode !== 'apply' && mode !== 'met') return [];
    types = arr(types);
    return ROLE_BLOCKS.filter(function (b) { return b.types.some(function (t) { return types.indexOf(t) >= 0; }); }).map(function (b) { return b.id; });
  }

  function roleFields(mode, types) {
    var on = blocksFor(mode, types);
    return uniq(ROLE_BLOCKS.filter(function (b) { return on.indexOf(b.id) >= 0; })
      .reduce(function (a, b) { return a.concat(b.fields.map(function (f) { return f.id; })); }, []));
  }

  /* Every question this person sees, in order. */
  function fieldsFor(mode, types) {
    if (!has(FIELDS, mode)) return [];
    return FIELDS[mode].reduce(function (a, id) { return a.concat(id === ROLES ? roleFields(mode, types) : [id]); }, []);
  }

  function requiredFor(mode) { return has(REQUIRED, mode) ? REQUIRED[mode].slice() : []; }

  function collapsedFor(mode, types, event) {
    if (mode !== 'met') return [];
    return COLLAPSED.concat(labelFor(event) ? ['where_met'] : [], roleFields(mode, types));
  }

  /* 'rdh-2026-11-27' -> 'Rock Da House'. Unknown codes become a tidy name. */
  function labelFor(event) {
    var code = String(event === null || event === undefined ? '' : event).trim().toLowerCase().slice(0, 80);
    if (has(EVENTS, code)) return EVENTS[code];
    var words = code.replace(/[^a-z0-9À-ɏ]+/g, ' ').trim();
    words = words.replace(/ \d{4} \d{2} \d{2}$/, '');
    return words.replace(/(^| )([a-zÀ-ɏ])/g, function (m, sp, ch) { return sp + ch.toUpperCase(); });
  }

  function teamList(list) {
    var codes = null;
    if (Array.isArray(list)) codes = list.map(function (t) { return String(t && typeof t === 'object' ? (t.id || t.code || t.value || '') : t).toLowerCase(); });
    else if (list && typeof list === 'object') codes = Object.keys(list);
    var out = codes ? TEAM.filter(function (t) { return codes.indexOf(t[0]) >= 0; }) : TEAM;
    return (out.length ? out : TEAM).slice();
  }
  function teamName(code) { var hit = TEAM.filter(function (t) { return t[0] === code; })[0]; return hit ? hit[1] : ''; }

  function cleanRef(v) { var s = String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32); return s.length >= 2 ? s : ''; }

  function optsFromQuery(search) {
    var q = new URLSearchParams(search || '');
    var src = (q.get('src') || '').slice(0, 40);
    var mode = q.get('mode') === 'refer' ? 'refer' : (src === 'met' || q.get('mode') === 'met') ? 'met' : 'apply';
    return { mode: mode, ref: cleanRef(q.get('ref')), event: (q.get('event') || '').slice(0, 80), src: src };
  }

  /* Only what the visitor can see and change. Never a guess about someone else. */
  function defaultsFor(mode, event) {
    if (mode === 'met' && labelFor(event)) return { where_met: labelFor(event) };
    return {};
  }

  /* Characters nobody can see go. Joiners stay only between letters that need them (emoji, some scripts). Same list as intake.js. */
  var UNSEEN = /[­͏؜ᅟᅠ᠎​‎‏‪-‮⁠-⁯⠀ㅤ﻿ﾠ]/g;
  function visible(v) {
    return v.replace(UNSEEN, '').replace(/(^|[\u0000-\u007f])[‌‍]+/g, '$1').replace(/[‌‍]+(?=$|[\u0000-\u007f])/g, '');
  }

  /* One typed answer, cleaned and cut to its limit. */
  function tidy(id, v) {
    var s = String(v === null || v === undefined ? '' : v).replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ');
    s = visible(s).trim();
    if (id === 'handle') s = readHandle(s).handle;
    s = s.slice(0, LIMITS[id] || 200);
    s = s.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, function (m) { return m.length === 2 ? m : ''; });
    return s.trim();
  }

  /* A pasted profile link becomes { handle, platform }. Anything else comes back as typed, without the @. */
  var SITES = {
    'instagram.com': ['Instagram', 0], 'instagr.am': ['Instagram', 0], 'tiktok.com': ['TikTok', '@'], 'youtube.com': ['YouTube', '@'],
    'threads.net': ['Threads', '@'], 'threads.com': ['Threads', '@'], 'x.com': ['X', 0], 'twitter.com': ['X', 0],
    'facebook.com': ['Other', 0], 'soundcloud.com': ['Other', 0], 'twitch.tv': ['Other', 0], 'snapchat.com': ['Other', 'add']
  };
  var NOT_PEOPLE = ['p', 'reel', 'reels', 'tv', 'explore', 'share', 'direct', 'accounts', 'i', 'home', 'search', 'intent', 'hashtag', 'watch', 'groups', 'events',
    'people', 'pages', 'profile.php', 'story.php', 'photo', 'photo.php', 'discover', 'tag', 'videos', 'feed', 'shorts', 'playlist', 'channel', 't', 'embed'];
  function readHandle(v) {
    var s = visible(String(v === null || v === undefined ? '' : v)).trim(), plain = { handle: s.replace(/^[@\s]+/, ''), platform: '', fromLink: false };
    var m = /(?:^|[\s(/])((?:[a-z0-9-]+\.)+[a-z]{2,})\/([^\s]*)/i.exec(s);
    if (!m) return saidHandle(s) || plain;
    var site = m[1].toLowerCase().replace(/^(www|m|mobile)\./, '');
    if (!has(SITES, site)) return plain;
    var rule = SITES[site], bits = m[2].split(/[?#]/)[0].split('/').filter(Boolean).map(function (b) { try { return decodeURIComponent(b); } catch (e) { return b; } });
    var name = bits[0] || '';
    if (rule[1] === '@') name = name.charAt(0) === '@' ? name : site === 'youtube.com' && (name === 'c' || name === 'user') ? bits[1] || '' : '';
    else if (rule[1] === 'add') name = name === 'add' ? bits[1] || '' : '';
    else if (name === 'stories') name = bits[1] || '';
    name = name.replace(/^@+/, '');
    if (NOT_PEOPLE.indexOf(name.toLowerCase()) >= 0 || !/^[\p{L}\p{N}._-]{1,60}$/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) return plain;
    return { handle: name, platform: rule[0], fromLink: true };
  }

  /* "my ig is @foo" names one account. Two, or something that is really an address, is left as typed. */
  function saidHandle(s) {
    var ats = s.match(/(?:^|[\s(:])@[\p{L}\p{N}._-]+/gu) || [];
    if (ats.length !== 1 || !/\s/.test(s) || s.split('@').length !== 2) return null;
    var name = ats[0].replace(/^[^@]*@/, '').replace(/[._-]+$/, '');
    if (!/[\p{L}\p{N}]/u.test(name) || name.length > 60 || /\.(?:com|ca|net|org|co|io|me)$/i.test(name) || / \d{3}/.test(s)) return null;
    return { handle: name, platform: '', fromLink: false, said: true };
  }

  /* A likely fix for a mistyped email, or ''. Only ever offered, never applied on its own. */
  var MAIL_HOSTS = ['gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'yahoo.ca', 'icloud.com', 'protonmail.com', 'rogers.com', 'sympatico.ca'];
  var REAL_HOSTS = MAIL_HOSTS.concat(['mail.com', 'email.com', 'ymail.com', 'gmx.com', 'live.com', 'live.ca', 'me.com', 'mac.com', 'msn.com', 'aol.com', 'bell.net', 'proton.me', 'hotmail.ca', 'outlook.ca']);
  function oneOff(a, b) {                     // one letter wrong, missing, extra, or two swapped
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    var i = 0;
    while (i < a.length && a.charAt(i) === b.charAt(i)) i++;
    a = a.slice(i); b = b.slice(i);
    return a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1) || (a.charAt(0) === b.charAt(1) && a.charAt(1) === b.charAt(0) && a.slice(2) === b.slice(2));
  }
  function suggestEmail(v) {
    var typed = visible(String(v === null || v === undefined ? '' : v)).trim();
    var s = typed.replace(/^mailto:/i, '').replace(/\s+\(?at\)?\s+/i, '@').replace(/\s+\(?dot\)?\s+/gi, '.').replace(/\s+/g, '').replace(/,/g, '.').replace(/@{2,}/g, '@').replace(/\.{2,}/g, '.');
    var parts = s.split('@');
    if (parts.length !== 2) return '';
    var name = parts[0].replace(/^\.+|\.+$/g, ''), host = parts[1].toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!name || !host) return '';
    if (REAL_HOSTS.indexOf(host) < 0) {
      if (host.indexOf('.') < 0) host = ['gmail', 'hotmail', 'outlook', 'yahoo', 'icloud'].indexOf(host) >= 0 ? host + '.com' : host;
      host = host.replace(/\.(con|cpm|cmo|ocm|vom|xom|cim|comm|coom|c0m|com\.com)$/, '.com');
      if (REAL_HOSTS.indexOf(host) < 0) host = MAIL_HOSTS.filter(function (h) { return oneOff(host, h); })[0] || host;
    }
    var out = name + '@' + host;
    return host.indexOf('.') > 0 && out.toLowerCase() !== typed.toLowerCase() ? out : '';
  }

  function maskEmail(v) { var s = String(v || ''), i = s.lastIndexOf('@'); return i < 1 ? '•••' : (i > 1 ? s.charAt(0) : '') + '•••' + s.slice(i); }
  function maskPhone(v) { var d = String(v || '').replace(/\D/g, ''); return d.length > 4 ? 'ends in ' + d.slice(-2) : '•••'; }

  /* Every question that was on screen for a saved row, so "left blank" can be told from "not asked". */
  function askedIn(row) {
    var p = (row && row.payload) || {}, mode = row && row.mode;
    return fieldsFor(mode, p.types).filter(function (id) { return !(mode === 'refer' && (id === 'email' || id === 'phone') && p.ok_to_share !== true); });
  }

  /* What the person is shown after sending: [name, answer]. The email and phone are masked; hide() masks any typed elsewhere. */
  function sentLines(row, hide) {
    var p = (row && row.payload) || {}, mode = row && row.mode;
    return fieldsFor(mode, p.types).filter(function (id) { return has(p, id) && CHECKS.indexOf(id) < 0 && id !== 'platform'; }).map(function (id) {
      var v = p[id], label = function (x) { var o = (OPTIONS[id] || []).filter(function (y) { return y[0] === x; })[0]; return o ? o[1] : x; };
      if (id === 'email') v = maskEmail(v);
      else if (id === 'phone') v = maskPhone(v);
      else if (id === 'handle') v = '@' + v + (p.platform ? ' on ' + p.platform : '');
      else v = Array.isArray(v) ? v.map(label).join(', ') : label(String(v));
      return [id === 'referrer' ? 'We go through' : fieldName(id, mode), hide && id !== 'email' && id !== 'handle' ? hide(v) : v];
    });
  }

  function metaFor(m) {
    m = m || {};
    return { page: String(m.page || '').slice(0, 120) || null, lang: String(m.lang || '').slice(0, 40) || null, ref: cleanRef(m.ref),
      src: String(m.src || '').slice(0, 40), event: String(m.event || '').slice(0, 80), elapsedMs: m.elapsedMs };
  }

  function fieldName(id, mode) {
    if (mode === 'apply' && id === 'where_met') return 'Where you found us';
    if (mode === 'refer') {
      var theirs = { name: 'Their name', types: 'What they do', handle: 'Their handle', best_at: 'What they are best at', types_other: 'Something else they do' };
      if (has(theirs, id)) return theirs[id];
    }
    return has(NAMES, id) ? NAMES[id] : id;
  }

  /* "2 things to fix: handle, what you do." problems = [[id, code], ...] from GNCreatorIntake.check. */
  function summaryFor(problems, mode) {
    if (!problems.length) return '';
    var names = problems.map(function (p) {
      var n = mode === 'met' && p[0] === 'handle' && p[1] === 'empty' ? 'Handle or email' : fieldName(p[0], mode);
      return n.charAt(0).toLowerCase() + n.slice(1);
    });
    return (names.length === 1 ? '1 thing' : names.length + ' things') + ' to fix: ' + names.join(', ') + '.';
  }

  /* The line beside the box: what is wrong and what to do. */
  var EMPTY = {
    referrer: 'Pick your name.', name: 'Type your name.', email: 'Type your email.', handle: 'Type your main handle.', city: 'Type your city.', types: 'Pick at least one.',
    workload: 'Pick one: open, some room or full.', best_at: 'One short line is enough.', consent: 'Tick this so we can store your answers.',
    adult: "Tick this if you're 18 or older.", how_know: 'Say how you know them.', ok_to_share: 'Tick this, or take out their email and phone.'
  };
  var EMPTY_REFER = { name: 'Type their name.', handle: 'Type their main handle.', adult: "Tick this only if they're 18 or older." };
  function reasonFor(id, code, mode) {
    if (code === 'bad_email') return "That isn't a full email. Check it for a space, a missing @ or a missing ending like .com.";
    if (code === 'is_email') return mode === 'refer' ? 'That looks like an email, not a handle.' : 'That looks like an email. It goes in the Email box.';
    if (code === 'is_phone') return 'That looks like a phone number, not a handle.';
    if (code === 'bad_link') return "We can't find a handle in that link. Type the handle instead.";
    if (code === 'no_handle') return "That isn't a handle." + (mode === 'met' ? ' Leave it empty if you gave an email.' : ' Type it the way it shows on the app.');
    if (code === 'handle_words') return 'A handle has no spaces. Type it the way it shows on the app, or give an email.';
    if (code === 'script') return "That link can't be used. Paste a normal web link.";
    if (code === 'named_contact') return 'Names and projects only. Take out the email or phone number.';
    if (code === 'shared_contact') return "Take out the email or phone number. The box that says they're OK with it isn't ticked.";
    if (mode === 'met' && id === 'handle') return 'Type a handle or an email. One is enough.';
    if (mode === 'refer' && has(EMPTY_REFER, id)) return EMPTY_REFER[id];
    return has(EMPTY, id) ? EMPTY[id] : 'Check this one.';
  }

  var BASE = {
    eyebrow: 'Toronto · and beyond',
    headline: 'Join the Creative Network',
    lede: "Gas Noir casts creators and brings in crew for films, short films, TV, music videos and brand campaigns. Tell us what you do and what you've made. When a project fits, we reach out.",
    lg_who: 'About you', lb_name: 'Full name',
    lg_contact: 'How to reach you', email_opt: '', handle_opt: '',
    lg_based: "Where you're based",
    lg_types: 'What you do', types_help: 'Pick all that fit. A few questions for your craft show up below.',
    lg_strengths: 'Your strengths', lb_best: 'What are you best at?', best_opt: '',
    lb_work: "Projects, shows, films, songs, brands or companies you've worked with",
    lg_where: 'How did you hear about us?', lb_where: 'Where did you find us?',
    adult_label: "I'm 18 or older",
    submit: 'Send', again: 'Add another',
    done_title: "You're in the network",
    done_body: "We've got your details. When a project fits what you do, we'll reach out. No need to follow up."
  };
  var MET = {
    eyebrow: 'Nice to meet you', headline: 'Stay in touch',
    lede: "Under a minute. Your name, a handle or email, what you do, and how busy you are. We'll reach out when a project fits.",
    lb_name: 'Name', email_opt: 'or just your handle', handle_opt: 'or just your email',
    types_help: 'Pick at least one.',
    best_opt: 'optional',
    lg_where: 'Where we met', lb_where: 'Event or place',
    done_title: 'Good to meet you',
    done_body: "We've got your details. When a project fits what you do, we'll reach out."
  };
  var REFER = {
    eyebrow: 'Team referral', headline: 'Add someone you know',
    lede: "Add a creator from your own network. Public info is enough. Only share their email or phone if they said it's OK. We'll go through you first.",
    lg_who: 'Who are you adding?', lb_name: 'Their name',
    lg_contact: 'How to reach them', email_opt: 'optional',
    lg_based: "Where they're based",
    lg_types: 'What they do', types_help: 'Pick all that fit.',
    lg_strengths: 'Their strengths', lb_best: 'What are they best at?', best_opt: 'optional',
    lb_work: "Projects, shows, films, songs, brands or companies they've worked with",
    adult_label: "To my knowledge they're 18 or older",
    submit: 'Add to the network', again: 'Add the next one',
    done_title: 'Added',
    done_body: "Thanks. They're in the network, credited to you. Add the next one?"
  };
  function copyFor(mode, event) {
    var out = {}, over = mode === 'met' ? MET : mode === 'refer' ? REFER : {};
    Object.keys(BASE).forEach(function (k) { out[k] = has(over, k) ? over[k] : BASE[k]; });
    var label = mode === 'met' ? labelFor(event) : '';
    if (label) { out.eyebrow = 'Stay in touch'; out.headline = 'Met at ' + label; }
    return out;
  }

  /* What the person is told. info = { sink: true|false, note: '...' }. Never claims more than what happened. */
  function outcome(mode, r, info) {
    r = r || {}; info = info || {};
    var c = copyFor(mode, '');
    if (r.ok) return { done: true, title: c.done_title, body: c.done_body, note: r.dropped ? '' : (info.note || ''), status: '' };
    if (r.queued) {
      return { done: true, title: 'Not saved yet', note: '', status: '',
        body: info.sink ? "The sandbox didn't answer, so this is held on this device. It tries again next time this page opens."
          : "You're offline or our server didn't answer, so this is held on this device. Keep this page open for a minute and it sends itself, or tap Try again now." };
    }
    var status = r.reason === 'rejected' ? "We couldn't accept that, so nothing was saved. Check the answers and try again, or email " + CONTACT_EMAIL + '.'
      : r.reason === 'not_configured' ? "This form isn't connected yet, so nothing was sent. Email " + CONTACT_EMAIL + ' instead.'
      : r.reason === 'invalid' ? "That's more than we can take at once, so nothing was sent. Shorten a few answers and try again."
      : r.reason === 'not_stored' ? "That didn't save and nothing was sent. Try again in a moment."
      : 'Something went wrong. Nothing was sent. Try again.';
    return { done: false, title: '', body: '', note: '', status: status };
  }

  var api = {
    CONTACT_EMAIL: CONTACT_EMAIL, MODES: MODES, TYPES: TYPES, ROLE_BLOCKS: ROLE_BLOCKS, EVENTS: EVENTS, OPEN_TO: OPEN_TO, WORKLOAD: WORKLOAD, DAYS: DAYS,
    TEAM: TEAM, LIMITS: LIMITS, BOX_LIMITS: BOX_LIMITS, OPTIONS: OPTIONS, CHOICES: CHOICES, CHECKS: CHECKS,
    typeValues: typeValues, isMulti: function (id) { return MULTI.indexOf(id) >= 0; },
    fieldsFor: fieldsFor, blocksFor: blocksFor, requiredFor: requiredFor, collapsedFor: collapsedFor, labelFor: labelFor,
    teamList: teamList, teamName: teamName, optsFromQuery: optsFromQuery, defaultsFor: defaultsFor, cleanRef: cleanRef,
    tidy: tidy, readHandle: readHandle, suggestEmail: suggestEmail, maskEmail: maskEmail, maskPhone: maskPhone, askedIn: askedIn, sentLines: sentLines,
    metaFor: metaFor, fieldName: fieldName, summaryFor: summaryFor, reasonFor: reasonFor, copyFor: copyFor, outcome: outcome
  };
  root.GNFormConfig = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
