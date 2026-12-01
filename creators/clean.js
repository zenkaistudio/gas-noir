/* One contact-detail cleaner, shared by the form, the sandbox store and the notes.
   Takes out email addresses, phone numbers and message links. Leaves ordinary links, handles and numbers alone. */
(function (root) {
  'use strict';
  var SEP = '[\\s.\\-\\u2010-\\u2015()\\u2022\\u00b7_,\\/:|~]{0,3}';
  var NANP = new RegExp('(?:\\+?1' + SEP + ')?\\(?[2-9]\\d{2}' + SEP + '[2-9]\\d{2}' + SEP + '\\d{2}' + '(?:[\\s.\\-\\u2010-\\u2015])?' + '\\d{2}(?!\\d)', 'g');
  var ONE_BY_ONE = /(?<!\d[ .-]?)(?:1[ .-])?[2-9](?:[ .-]\d){2}[ .-][2-9](?:[ .-]\d){6}(?![ .-]?\d)/g;   // 4 1 6 5 5 5 ...
  var TRUNK = /(?<![\d.])0[1-9]\d{1,3}[ .-]\d{3,4}[ .-]\d{3,4}(?!\d)/g;                                 // 020 7946 ...
  var PAIRS = /(?<![\d.])0[1-9](?:[ .-]\d{2}){4}(?![ .-]?\d)/g;                                              // 06 12 34 56 78, but not 01 02 03 04 05
  var INTL = /\+\d(?:[\s.\-()]{0,2}\d){7,14}(?!\d)/g;
  var MAIL = /[\p{L}\p{N}](?:[\p{L}\p{N}_.+-]{0,63}[\p{L}\p{N}_+-])?(?:@|%40|\s{1,2}@\s{1,2})[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63})*\.\p{L}{2,}/giu;
  var CODED = /[\p{L}\p{N}][\p{L}\p{N}_.+-]{0,63}\s{0,2}[([{]\s?at\s?[)\]}]\s{0,2}[\p{L}\p{N}-]{1,63}(?:\s{0,2}(?:[([{]\s?(?:dot|\.)\s?[)\]}]|\.|\sdot\s)\s{0,2}[\p{L}\p{N}-]{1,63}){1,3}/giu;
  var WORDS = /[\p{L}\p{N}][\p{L}\p{N}_.+-]{0,63}\s{1,2}at\s{1,2}[\p{L}\p{N}-]{1,63}\s{1,2}dot\s{1,2}(?:com|ca|net|org|co|io|me|uk)\b/giu;
  var SPACED = /[A-Za-z0-9][\w.+-]{0,63}\s{1,2}@(?:gmail|hotmail|outlook|yahoo|icloud|live|proton|protonmail|rogers|bell)\.(?:com|ca|net|org|co)\b/gi;
  var SPOKEN = /[A-Za-z0-9][\w.+-]{0,63}\s+at\s+(?:gmail|hotmail|outlook|yahoo|icloud|live|proton|protonmail|me|rogers|bell)(?:\s+dot\s+|\.)(?:com|ca|net|org|co)\b/gi;
  var URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\/[^\s<>"']*|\b(?:mailto|tel|sms):[^\s<>"']+/gi;
  var CONTACT_LINK = /^(?:mailto:|tel:|sms:|(?:https?:\/\/)?(?:www\.)?(?:wa\.me|t\.me|api\.whatsapp\.com|chat\.whatsapp\.com|m\.me)\b)/i;
  var IS_MAIL = /^mailto:/i;

  /* Full-width letters, digits and @, and Arabic digits, read as their plain twins. Same length, so positions hold. */
  function plain(s) {
    return s.replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); })
      .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, function (c) { return String(c.charCodeAt(0) & 15); }).replace(/\ufe6b/g, '@');
  }

  function counting(m) { return m.split(/\D/).every(function (n, i, all) { return !i || +n === +all[i - 1] + 1; }); }

  function strip(value) {
    var text = value === null || value === undefined || typeof value === 'object' ? '' : String(value);
    var out = { text: text, emails: 0, phones: 0 };
    if (!text) return out;
    var s = plain(text), kept = [];
    if (!/@|%40|\d{3}|\d[ .-]\d|\bat\b|\.me\/|whatsapp|mailto:|tel:|sms:/i.test(s)) return out;
    function mail() { out.emails++; return '[email removed]'; }
    function phone() { out.phones++; return '[phone removed]'; }
    s = s.replace(URL, function (u) {
      if (CONTACT_LINK.test(u)) return IS_MAIL.test(u) ? mail() : phone();
      u = u.replace(MAIL, mail);
      kept.push(u);
      return '\u0000' + (kept.length - 1) + '\u0001';
    });
    /* Hold the link markers apart from the numbers around them. */
    s = s.split(/(\u0000\d+\u0001)/).map(function (part) {
      if (part.charCodeAt(0) === 0) return part;
      return part.replace(MAIL, mail).replace(CODED, mail).replace(WORDS, mail).replace(SPACED, mail).replace(SPOKEN, mail).replace(INTL, phone).replace(ONE_BY_ONE, phone).replace(TRUNK, phone).replace(PAIRS, function (m) { return counting(m) ? m : phone(); }).replace(NANP, function (m, i, whole) {
        return /\d/.test(whole.charAt(i - 1)) ? m : phone();
      });
    }).join('');
    s = s.replace(/\u0000(\d+)\u0001/g, function (m, n) { return kept[+n]; });
    out.text = out.emails + out.phones ? s : text;
    return out;
  }
  function has(value) { var r = strip(value); return r.emails + r.phones > 0; }

  var api = { strip: strip, has: has };
  root.GNClean = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
