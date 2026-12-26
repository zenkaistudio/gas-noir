/* /go: tracked links (?c=, 12 characters) and email unsubscribe (?u=, 16 characters).
   ?c= logs the click and forwards to the blast's own link (https only).
   ?u= unsubscribes only when the button is pressed: mail scanners open links, people press buttons. */
(function () {
  'use strict';
  var URL_ = 'https://zvwriojpfjbcyszovggk.supabase.co';
  var KEY = 'sb_publishable_8BtZE8ixahhRAfr1ZYFslw_MUVFM3AC';        // publishable: can log a click / unsubscribe, nothing else
  function rpc(name, code) {
    return fetch(URL_ + '/rest/v1/rpc/' + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: KEY, Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({ p_code: code }),
      keepalive: true
    });
  }
  function show(id) { ['go-wait', 'go-bad', 'go-retry', 'go-unsub', 'go-unsub-done'].forEach(function (s) { document.getElementById(s).hidden = s !== id; }); }

  var p = new URLSearchParams(location.search);
  var c = p.get('c'), u = p.get('u');

  if (c && /^[A-Za-z0-9]{12}$/.test(c)) {
    var open = function (auto) {
      show('go-wait');
      rpc('net_log_click', c)
        .then(function (r) {
          if (r.ok) return r.json();
          throw new Error('HTTP ' + r.status);                       // server trouble: not the link's fault
        })
        .then(function (dest) {
          if (typeof dest === 'string' && /^https:\/\/[^\s"'<>]+$/.test(dest)) location.replace(dest);
          else show('go-bad');                                       // the database answered: no such link
        })
        .catch(function () {
          if (auto) setTimeout(function () { open(false); }, 1500);  // one quiet retry, then ask
          else show('go-retry');
        });
    };
    document.getElementById('go-retry-btn').addEventListener('click', function () { open(false); });
    open(true);
    return;
  }

  if (u && /^[A-Za-z0-9]{16}$/.test(u)) {
    document.title = 'Unsubscribe | Gas Noir';
    show('go-unsub');
    var btn = document.getElementById('go-unsub-btn'), status = document.getElementById('go-status');
    btn.addEventListener('click', function () {
      btn.disabled = true; btn.textContent = 'Unsubscribing…';
      rpc('net_email_unsubscribe', u)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          show('go-unsub-done'); document.getElementById('go-unsub-done').focus();
        })
        .catch(function () {
          btn.disabled = false; btn.textContent = 'Unsubscribe me from emails';
          status.className = 'status err';
          status.textContent = 'That didn\'t go through. Check your connection and press the button again.';
        });
    });
    return;
  }

  show('go-bad');
})();
