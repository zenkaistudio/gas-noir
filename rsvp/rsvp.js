/* /rsvp: show the event from ?event=<code>, the list of open events, or "closed".
   Runs before js/list-page.js, which handles the form itself. Text goes in with textContent only. */
(function () {
  'use strict';
  var events = Array.isArray(window.GN_EVENTS) ? window.GN_EVENTS : [];
  var today = new Date(); today.setHours(0, 0, 0, 0);
  function isOpen(ev) {
    if (!ev || !/^[a-z0-9-]{3,28}$/.test(ev.code || '')) return false;
    if (!ev.date) return true;                                   // "coming soon": open
    var d = new Date(ev.date + 'T00:00:00');
    return !isNaN(d) && d >= today;                              // closes the day after
  }
  function show(id) { document.getElementById(id).hidden = false; }
  function text(id, v) { document.getElementById(id).textContent = v || ''; }

  var code = new URLSearchParams(location.search).get('event');
  var open = events.filter(isOpen);

  if (!code) {
    show('gn-pick');
    var ul = document.getElementById('gn-event-list');
    if (!open.length) { show('gn-none'); return; }
    open.forEach(function (ev) {
      var li = document.createElement('li'), a = document.createElement('a'), box = document.createElement('div');
      a.href = '/rsvp/?event=' + encodeURIComponent(ev.code);
      box.className = 'event';
      [['h2', ev.name], ['p', ev.when], ['p', ev.where]].forEach(function (p, i) {
        var el = document.createElement(p[0]); el.textContent = p[1] || '';
        if (i === 1) el.className = 'when';
        box.appendChild(el);
      });
      a.appendChild(box); li.appendChild(a); ul.appendChild(li);
    });
    return;
  }

  var ev = open.filter(function (e) { return e.code === code; })[0];
  if (!ev) { show('gn-closed'); document.title = 'RSVP closed | Gas Noir'; return; }

  document.title = ev.name + ' · RSVP | Gas Noir';
  text('gn-ev-name', ev.name); text('gn-ev-when', ev.when); text('gn-ev-where', ev.where); text('gn-ev-blurb', ev.blurb);
  show('gn-event');
  var form = document.getElementById('gn-list');
  form.setAttribute('data-event', ev.code);
  form.hidden = false;
  if (Array.isArray(ev.days) && ev.days.length) {
    var wrap = document.getElementById('gn-days');
    ev.days.forEach(function (d) {
      var label = document.createElement('label'), input = document.createElement('input'), span = document.createElement('span');
      label.className = 'chip'; input.type = 'checkbox'; input.name = 'days';
      input.value = String(d.value || d).toLowerCase(); span.textContent = d.label || d;
      label.appendChild(input); label.appendChild(span); wrap.appendChild(label);
    });
    show('gn-days-box');
  }
})();
