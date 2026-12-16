/*
 * Human Studios booking widget.
 * Served by the outreach app at /book/widget.js and shown by the booking page on humanstudios.co:
 *   <div data-hs-booking></div>
 *   <script src="https://<outreach app>/book/widget.js" async crossorigin="anonymous"></script>
 * It shows the free times from the app's public booking API (/api/public/booking on the same server
 * as this script), books a call, and changes or cancels one from the private link in the calendar
 * invitation (?booking=…). No cookies, no tracking, no other company's name or logo.
 * The page can ask for the free times itself while this script loads, so the calendar shows them as soon
 * as it appears: window.hsBookingTimes = { api: '<the API's address>', promise: <fetch resolving to its
 * JSON, or null if it failed> }. Until the times come, the calendar's frame is shown, never "loading".
 * Styled like humanstudios.co: Helvetica, black on #fafafa, lowercase headings, square corners.
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var API = (script && script.getAttribute('data-api'))
    || (script && script.src ? new URL(script.src).origin + '/api/public/booking' : '/api/public/booking');

  var CSS = [
    '.hsb{--hsb-fg:var(--hs-booking-text,#000);--hsb-bg:var(--hs-booking-background,#fafafa);--hsb-fill:var(--hs-booking-fill,#ededed);',
    '--hsb-muted:var(--hs-booking-muted,#6e6e6e);--hsb-accent:var(--hs-booking-accent,#000);--hsb-on-accent:var(--hs-booking-on-accent,#fafafa);',
    'color:var(--hsb-fg);font-family:inherit;font-size:16px;line-height:1.5;-webkit-font-smoothing:antialiased}',
    '.hsb *,.hsb *::before,.hsb *::after{box-sizing:border-box}',
    '.hsb :where(button){font:inherit;color:inherit;background:none;border:0;border-radius:0;margin:0;padding:0;cursor:pointer;text-transform:none;letter-spacing:inherit;box-shadow:none;min-height:0;-webkit-tap-highlight-color:transparent}',
    '.hsb :where(button):disabled{cursor:default}',
    '.hsb :focus-visible{outline:2px solid var(--hsb-fg);outline-offset:3px}',
    '.hsb :where(p){margin:0}',
    '.hsb__label{display:block;margin:0 0 10px;font-size:12px;line-height:1.4}',
    '.hsb__bar{display:flex;flex-wrap:wrap;gap:8px 28px;align-items:baseline;margin:0 0 36px;padding:0 0 16px;border-bottom:1px solid var(--hsb-fg);font-size:13px;line-height:1.4}',
    '.hsb__bar .hsb__label{margin:0}',
    '.hsb__tz{margin-inline-start:auto}',
    '.hsb__link{text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}',
    '.hsb__link:hover{text-decoration:none}',
    '.hsb__grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:60px;align-items:start}',
    '.hsb__cal{max-width:460px}',
    '.hsb__month{display:flex;align-items:center;justify-content:space-between;margin:0 0 18px;font-size:16px}',
    '.hsb__nav{display:flex;gap:6px}',
    '.hsb__arrow{width:36px;height:36px;display:inline-grid;place-items:center;border:1px solid var(--hsb-fg)!important;font-size:15px;line-height:1}',
    '.hsb__arrow:disabled{opacity:.25}',
    '.hsb__arrow:not(:disabled):hover{background:var(--hsb-fg)!important;color:var(--hsb-bg)!important}',
    '.hsb__week,.hsb__days{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}',
    '.hsb__week{margin:0 0 8px;font-size:11px;color:var(--hsb-muted)}',
    '.hsb__week span{text-align:center}',
    '.hsb__day{position:relative;aspect-ratio:1/1;min-height:40px;display:grid;place-items:center;font-size:15px;color:var(--hsb-muted)}',
    '.hsb__day[data-free]{background:var(--hsb-fill)!important;color:var(--hsb-fg)}',
    '.hsb__day[data-free]:hover{outline:1px solid var(--hsb-fg);outline-offset:-1px}',
    '.hsb__day[aria-pressed="true"]{background:var(--hsb-accent)!important;color:var(--hsb-on-accent)!important}',
    '.hsb__day[data-today]::after{content:"";position:absolute;bottom:18%;left:50%;width:4px;height:4px;margin-left:-2px;background:currentColor}',
    '.hsb__slots{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;max-width:460px}',
    '.hsb__slot{display:block;width:100%;padding:13px 16px!important;text-align:left;background:var(--hsb-fill)!important;font-size:15px}',
    '.hsb__slot:hover{outline:1px solid var(--hsb-fg);outline-offset:-1px}',
    '.hsb__slot[aria-pressed="true"]{background:var(--hsb-accent)!important;color:var(--hsb-on-accent)!important}',
    '.hsb__big{margin:0 0 12px;font-size:40px;font-weight:300;letter-spacing:-.045em;line-height:1}',
    '.hsb__big+.hsb__label{margin-top:34px}',
    '.hsb__when{margin:0 0 4px;font-size:24px;font-weight:300;letter-spacing:-.02em;line-height:1.15}',
    '.hsb__meta{margin:0 0 22px;color:var(--hsb-muted);font-size:14px}',
    '.hsb__text{max-width:420px;margin:0 0 16px}',
    '.hsb__actions{display:flex;flex-wrap:wrap;gap:14px 24px;align-items:center;margin-top:8px}',
    '.hsb__field{margin:0 0 27px}',
    '.hsb__field label,.hsb__legend{display:block;margin:0 0 6px;padding:0;font-size:11px;line-height:1.4}',
    '.hsb__field input,.hsb__field textarea{display:block;width:100%;min-height:40px;padding:8px 0;border:0;border-bottom:1px solid var(--hsb-fg);border-radius:0;',
    'background:transparent;color:var(--hsb-fg);font:inherit;font-size:16px;-webkit-appearance:none;appearance:none}',
    '.hsb__field textarea{min-height:110px;resize:vertical}',
    '.hsb__field input:focus,.hsb__field textarea:focus{outline:none;box-shadow:none;border-bottom-width:2px;padding-bottom:7px}',
    '.hsb__field input:-webkit-autofill{-webkit-text-fill-color:var(--hsb-fg);-webkit-box-shadow:0 0 0 1000px var(--hsb-bg) inset;transition:background-color 600000s 0s}',
    '.hsb__field[data-invalid] input,.hsb__field[data-invalid] textarea{border-bottom-color:#b3261e}',
    '.hsb__opts{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 27px;padding:0;border:0}',
    '.hsb__opt{position:relative}',
    '.hsb__opt input{position:absolute;opacity:0;pointer-events:none}',
    '.hsb__opt span{display:inline-block;padding:9px 14px;background:var(--hsb-fill);font-size:14px;cursor:pointer}',
    '.hsb__opt input:checked+span{background:var(--hsb-accent);color:var(--hsb-on-accent)}',
    '.hsb__opt input:focus-visible+span{outline:2px solid var(--hsb-fg);outline-offset:3px}',
    '.hsb__btn{display:inline-block;padding:9px 16px!important;background:var(--hsb-accent)!important;color:var(--hsb-on-accent)!important;font-size:13px!important;line-height:1.2;',
    'text-transform:uppercase;letter-spacing:0}',
    '.hsb__btn:hover{opacity:.85}',
    '.hsb__btn:disabled{opacity:.4}',
    '.hsb__hp{position:absolute!important;left:-10000px!important;width:1px;height:1px;overflow:hidden}',
    '.hsb__note{min-height:1.5em;margin:18px 0 0;font-size:14px}',
    '.hsb__note[data-tone="error"]{color:#b3261e}',
    '.hsb__empty{max-width:420px;color:var(--hsb-fg)}',
    '.hsb__wait .hsb__bar{color:transparent}',
    '.hsb__wait .hsb__arrow{opacity:.25;cursor:default}',
    '.hsb__sr{position:absolute!important;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
    '.hsb__fill{animation:hsb-fill .2s ease-out}',
    '@keyframes hsb-fill{from{opacity:0}to{opacity:1}}',
    '.hsb__fade{animation:hsb-fade .2s ease-out}',
    '@keyframes hsb-fade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}',
    '@media (prefers-reduced-motion:reduce){.hsb__fade,.hsb__fill{animation:none}}',
    '@media (max-width:749px){.hsb__grid{grid-template-columns:minmax(0,1fr);gap:36px}.hsb__tz{margin-inline-start:0}',
    '.hsb__cal,.hsb__slots{max-width:none}.hsb__big{font-size:34px}.hsb__when{font-size:22px}}',
  ].join('');

  function injectCss() {
    if (document.getElementById('hsb-style')) return;
    var style = document.createElement('style');
    style.id = 'hsb-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  // ---- Small helpers -------------------------------------------------------------------------
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var fmtCache = {};
  function partsOf(date, tz) {
    var key = 'p' + tz;
    if (!fmtCache[key]) {
      fmtCache[key] = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      });
    }
    var out = {};
    fmtCache[key].formatToParts(date).forEach(function (p) { out[p.type] = p.value; });
    out.hour = String(Number(out.hour) % 24);
    return out;
  }
  function dayKey(date, tz) { var p = partsOf(date, tz); return p.year + '-' + p.month + '-' + p.day; }
  function timeLabel(date, tz) {
    var p = partsOf(date, tz);
    var h = Number(p.hour);
    return (h % 12 || 12) + ':' + p.minute + (h < 12 ? 'am' : 'pm');
  }
  function dateLabel(date, tz) {
    return new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(date).replace(',', '').toLowerCase();
  }
  function keyLabel(key) { // 'YYYY-MM-DD' (a calendar date) -> 'tuesday 16 december'
    var d = key.split('-').map(Number);
    return dateLabel(new Date(Date.UTC(d[0], d[1] - 1, d[2], 12)), 'UTC');
  }
  function monthLabel(y, m) {
    return new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, 15))).toLowerCase();
  }
  function tzName(tz) {
    var city = String(tz).split('/').pop().replace(/_/g, ' ').toLowerCase();
    var short = '';
    try {
      short = new Intl.DateTimeFormat('en-AU', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date())
        .filter(function (p) { return p.type === 'timeZoneName'; })[0].value;
    } catch (e) { short = ''; }
    return city + ' time' + (short && !/^GMT[+-]/.test(short) ? ' (' + short.toLowerCase() + ')' : '');
  }
  function localTz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; }
  }
  // "a", "a and b", "a, b and c"
  function listJoin(items) {
    return items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
  }

  function mailLink(email) { return '<a class="hsb__link" href="mailto:' + esc(email) + '">' + esc(email) + '</a>'; }

  function request(api, path, opts) {
    opts = opts || {};
    return fetch(api + (path || ''), {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'omit',
      cache: 'no-store',
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.message || 'Something went wrong.');
          err.status = res.status;
          err.code = data.code;
          throw err;
        }
        return data;
      });
    });
  }

  // The times the booking page asked for while this script loaded (see the top): used once, for the first
  // look, if they're for this API. If that request failed, the times are asked for again.
  function earlyTimes(api) {
    var early = window.hsBookingTimes;
    var same = function (a) { return String(a || '').replace(/\/+$/, ''); };
    if (!early || early.used || !early.promise || same(early.api) !== same(api)) return null;
    early.used = true;
    return Promise.resolve(early.promise).then(function (data) {
      return data && typeof data === 'object' && Array.isArray(data.slots) ? data : request(api, '');
    }, function () { return request(api, ''); });
  }

  var WEEK = '<div class="hsb__week" aria-hidden="true"><span>mon</span><span>tue</span><span>wed</span><span>thu</span><span>fri</span><span>sat</span><span>sun</span></div>';

  // ---- The widget ----------------------------------------------------------------------------
  var instances = 0;

  function Booking(root) {
    this.root = root;
    this.uid = 'hsb' + (instances += 1);
    this.api = root.getAttribute('data-api') || API;
    this.fallbackEmail = root.getAttribute('data-email') || 'hello@humanstudios.co';
    this.state = { view: 'loading', mode: 'new', data: null, tz: null, day: null, slot: null, month: null, booking: null, token: null, note: '', tone: '' };
    var self = this;
    root.classList.add('hsb');
    root.addEventListener('click', function (e) { self.onClick(e); });
    root.addEventListener('keydown', function (e) { self.onKey(e); });
    root.addEventListener('submit', function (e) { self.onSubmit(e); });
    root.addEventListener('change', function (e) { if (e.target.name === 'location') self.togglePhone(); });
    var token = new URLSearchParams(window.location.search).get('booking');
    if (token) this.openBooking(token); else this.load();
  }

  Booking.prototype.set = function (patch) {
    for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) this.state[k] = patch[k];
    this.render();
  };

  Booking.prototype.email = function () { return (this.state.data && this.state.data.email) || this.fallbackEmail; };

  Booking.prototype.useTimes = function (data) {
    var s = this.state;
    var home = data.timeZone || 'Australia/Sydney';
    var mine = localTz();
    s.data = data;
    if (!s.tz) s.tz = mine || home;
    var days = this.days();
    var first = Object.keys(days).sort()[0] || dayKey(new Date(), s.tz);
    if (!s.day || !days[s.day]) s.day = Object.keys(days).length ? first : null;
    var f = (s.day || first).split('-').map(Number);
    s.month = { y: f[0], m: f[1] };
  };

  Booking.prototype.load = function (note, tone) {
    var self = this;
    this.set({ view: 'loading', waiting: 'times', mode: 'new', slot: null });
    (earlyTimes(this.api) || request(this.api, '')).then(function (data) {
      self.useTimes(data);
      self.set({ view: data.open ? 'pick' : 'closed', note: note || '', tone: tone || '' });
    }).catch(function () {
      self.set({ view: 'error' });
    });
  };

  Booking.prototype.openBooking = function (token) {
    var self = this;
    this.set({ view: 'loading', waiting: 'booking', token: token });
    request(this.api, '/' + encodeURIComponent(token)).then(function (data) {
      if (data.slots) self.useTimes(data); else self.state.data = data;
      self.set({ view: data.booking.status === 'cancelled' ? 'cancelled' : 'manage', booking: data.booking, canChange: data.canChange, data: data });
    }).catch(function (err) {
      self.set({ view: 'badlink', note: err.status === 404 ? '' : err.message });
    });
  };

  /**
   * The free times grouped by date in the time zone shown: worked out once for each answer and time zone.
   * A year of times is thousands, so a time's date is only looked up afresh once it could be another date:
   * the dates change at midnight, and the 3 hours either side allow for the clocks changing on the way.
   */
  Booking.prototype.days = function () {
    var s = this.state;
    if (this.grouped && this.grouped.data === s.data && this.grouped.tz === s.tz) return this.grouped.days;
    var out = {};
    var key = null;
    var from = Infinity;
    var until = -Infinity;
    ((s.data && s.data.slots) || []).forEach(function (iso) {
      var t = Date.parse(iso);
      if (!(t >= from && t < until)) {
        var p = partsOf(new Date(t), s.tz);
        var into = Number(p.hour) * 60 + Number(p.minute); // minutes since that date's midnight
        key = p.year + '-' + p.month + '-' + p.day;
        from = t - (into - 180) * 60000;
        until = t + (1440 - into - 180) * 60000;
      }
      (out[key] = out[key] || []).push(iso);
    });
    this.grouped = { data: s.data, tz: s.tz, days: out };
    return out;
  };

  Booking.prototype.home = function () { return (this.state.data && this.state.data.timeZone) || 'Australia/Sydney'; };

  // ---- Rendering -----------------------------------------------------------------------------
  Booking.prototype.render = function () {
    var s = this.state;
    var html = '';
    // A new view fades in; picking a day or a time within one just updates it. When the times come after
    // the calendar's frame has been on screen a moment, the calendar stays put and only the times fade in.
    this.filling = s.view === 'pick' && this.shownView === 'loading' && Date.now() - this.waitSince > 120;
    if (s.view === 'loading') html = s.waiting === 'booking' ? '<p class="hsb__sr" role="status">loading your booking…</p>' : this.waitView();
    else if (s.view === 'error') html = this.messageView('the calendar didn’t load.', 'check your connection and <button type="button" class="hsb__link" data-action="retry">try again</button>, or email ' + mailLink(this.email()) + ' and we’ll find a time.');
    else if (s.view === 'closed') html = this.messageView('booking online isn’t open right now.', 'email ' + mailLink(this.email()) + ' and we’ll find a time that suits you.');
    else if (s.view === 'badlink') html = this.messageView('this link doesn’t match a booking.', (s.note ? esc(s.note) + ' ' : 'check it’s the whole link from your calendar invitation. ') + '<button type="button" class="hsb__link" data-action="new">book a new call</button> or email ' + mailLink(this.email()) + '.');
    else if (s.view === 'pick') html = this.pickView();
    else if (s.view === 'form') html = this.formView();
    else if (s.view === 'confirm-move') html = this.moveView();
    else if (s.view === 'done') html = this.doneView();
    else if (s.view === 'manage') html = this.manageView();
    else if (s.view === 'cancel') html = this.cancelView();
    else if (s.view === 'cancelled') html = this.cancelledView();
    var fade = s.view !== this.shownView && !this.filling;
    if (s.view === 'loading' && this.shownView !== 'loading') this.waitSince = Date.now();
    this.shownView = s.view;
    this.root.innerHTML = '<div' + (fade ? ' class="hsb__fade"' : '') + '>' + html + '</div>';
    this.filling = false;
  };

  // While the times load: the calendar's frame (this month, nothing to pick yet) and quiet blocks where the
  // times go, so the page has its shape at once and nothing says "loading".
  Booking.prototype.waitView = function () {
    var tz = this.state.tz || localTz() || this.home();
    var t = dayKey(new Date(), tz).split('-').map(Number);
    var firstDow = (new Date(Date.UTC(t[0], t[1] - 1, 1)).getUTCDay() + 6) % 7; // Monday first
    var count = new Date(Date.UTC(t[0], t[1], 0)).getUTCDate();
    var cells = '';
    for (var i = 0; i < firstDow; i += 1) cells += '<span></span>';
    for (var d = 1; d <= count; d += 1) cells += '<span class="hsb__day"' + (d === t[2] ? ' data-today' : '') + '>' + d + '</span>';
    var slots = '';
    for (var k = 0; k < 8; k += 1) slots += '<span class="hsb__slot">&nbsp;</span>';
    return '<p class="hsb__sr" role="status">finding the free times…</p><div class="hsb__wait" aria-hidden="true">'
      + '<div class="hsb__bar"><span class="hsb__label">&nbsp;</span></div><div class="hsb__grid"><div class="hsb__cal">'
      + '<div class="hsb__month"><span>' + esc(monthLabel(t[0], t[1])) + '</span><span class="hsb__nav"><span class="hsb__arrow">&larr;</span>'
      + '<span class="hsb__arrow">&rarr;</span></span></div>' + WEEK + '<div class="hsb__days">' + cells + '</div></div>'
      + '<div class="hsb__times"><p class="hsb__label">&nbsp;</p><div class="hsb__slots">' + slots + '</div></div></div></div>';
  };

  Booking.prototype.messageView = function (title, body) {
    return '<div class="hsb__empty"><p class="hsb__when">' + title + '</p><p class="hsb__text">' + body + '</p></div>';
  };

  Booking.prototype.barHtml = function () {
    var s = this.state;
    var d = s.data || {};
    var home = this.home();
    var locs = (d.locations || []).map(function (l) { return esc(l.label.toLowerCase()); });
    var tzSwitch = '';
    var mine = localTz();
    if (mine && mine !== home) {
      var other = s.tz === home ? mine : home;
      tzSwitch = ' · <button type="button" class="hsb__link" data-action="tz" data-tz="' + esc(other) + '">show ' + esc(tzName(other).replace(/ time.*/, '')) + ' time</button>';
    }
    return '<div class="hsb__bar"><span class="hsb__label">[ ' + esc(d.duration || 30) + ' min ]</span>'
      + (locs.length ? '<span>' + locs.join(' or ') + '</span>' : '')
      + '<span class="hsb__tz">times in ' + esc(tzName(s.tz)) + tzSwitch + '</span></div>';
  };

  Booking.prototype.calendarHtml = function () {
    var s = this.state;
    var days = this.days();
    var keys = Object.keys(days).sort();
    var today = dayKey(new Date(), s.tz);
    var y = s.month.y;
    var m = s.month.m;
    var t = today.split('-').map(Number);
    // The calendar goes up to the month of the last date that can be booked.
    var last = [(s.data && s.data.until) || '', keys[keys.length - 1] || '', today].sort().pop().split('-').map(Number);
    var canPrev = y * 12 + m > t[0] * 12 + t[1];
    var canNext = y * 12 + m < last[0] * 12 + last[1];
    var firstDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
    var count = new Date(Date.UTC(y, m, 0)).getUTCDate();
    var cells = '';
    // The month's days are one stop for the Tab key (the chosen day, or the first free one), and the arrow keys
    // move between them, so the times are a few presses away rather than one press per day.
    var prefix = y + '-' + pad(m) + '-';
    var stop = s.day && s.day.indexOf(prefix) === 0 && days[s.day] ? s.day : keys.filter(function (k) { return k.indexOf(prefix) === 0; })[0];
    for (var i = 0; i < firstDow; i += 1) cells += '<span aria-hidden="true"></span>';
    for (var d = 1; d <= count; d += 1) {
      var key = prefix + pad(d);
      var free = days[key] ? days[key].length : 0;
      var label = keyLabel(key) + (free ? ', ' + free + (free === 1 ? ' time' : ' times') + ' free' : ', no times free');
      cells += '<button type="button" class="hsb__day" data-action="day" data-day="' + key + '"'
        + (free ? ' data-free tabindex="' + (key === stop ? '0' : '-1') + '"' : ' disabled') + (key === today ? ' data-today' : '')
        + ' aria-pressed="' + (key === s.day) + '" aria-label="' + esc(label) + '">' + d + '</button>';
    }
    return '<div class="hsb__cal"><div class="hsb__month"><span aria-live="polite">' + esc(monthLabel(y, m)) + '</span><span class="hsb__nav">'
      + '<button type="button" class="hsb__arrow" data-action="month" data-step="-1" aria-label="Previous month"' + (canPrev ? '' : ' disabled') + '>&larr;</button>'
      + '<button type="button" class="hsb__arrow" data-action="month" data-step="1" aria-label="Next month"' + (canNext ? '' : ' disabled') + '>&rarr;</button>'
      + '</span></div>' + WEEK + '<div class="hsb__days">' + cells + '</div></div>';
  };

  Booking.prototype.timesHtml = function () {
    var s = this.state;
    var days = this.days();
    if (!Object.keys(days).length) {
      return '<div class="hsb__empty"><p class="hsb__when">no times are free right now.</p><p class="hsb__text">email '
        + mailLink(this.email()) + ' and we’ll find a time that suits you.</p></div>';
    }
    var list = (s.day && days[s.day]) || [];
    if (!list.length) return '<p class="hsb__label">[ choose a day ]</p>';
    var tz = s.tz;
    return '<p class="hsb__label">[ ' + esc(keyLabel(s.day)) + ' ]</p><div class="hsb__slots" role="group" aria-label="Times free on ' + esc(keyLabel(s.day)) + '">'
      + list.map(function (iso) {
        return '<button type="button" class="hsb__slot" data-action="slot" data-slot="' + esc(iso) + '" aria-pressed="' + (iso === s.slot) + '">'
          + esc(timeLabel(new Date(iso), tz)) + '</button>';
      }).join('') + '</div>';
  };

  Booking.prototype.noteHtml = function () {
    var s = this.state;
    return '<p class="hsb__note" id="' + this.uid + '-note" role="status"' + (s.tone ? ' data-tone="' + esc(s.tone) + '"' : '') + '>' + esc(s.note || '') + '</p>';
  };

  Booking.prototype.pickView = function () {
    var s = this.state;
    var head = s.mode === 'move'
      ? '<p class="hsb__text">choose a new time for your call. <button type="button" class="hsb__link" data-action="manage">keep the current time</button></p>'
      : '';
    var fill = this.filling ? ' hsb__fill' : '';
    return head + this.barHtml().replace('class="hsb__bar"', 'class="hsb__bar' + fill + '"') + '<div class="hsb__grid">' + this.calendarHtml()
      + '<div class="hsb__times' + fill + '">' + this.timesHtml() + '</div></div>' + this.noteHtml();
  };

  Booking.prototype.whenHtml = function (startIso, endIso, label) {
    var tz = this.state.tz || this.home();
    var start = new Date(startIso);
    var end = new Date(endIso);
    return '<p class="hsb__label">[ ' + esc(label) + ' ]</p><p class="hsb__when">' + esc(dateLabel(start, tz)) + '<br>'
      + esc(timeLabel(start, tz)) + ' – ' + esc(timeLabel(end, tz)) + '</p><p class="hsb__meta">' + esc(tzName(tz)) + '</p>';
  };

  Booking.prototype.slotEnd = function (iso) {
    return new Date(new Date(iso).getTime() + ((this.state.data && this.state.data.duration) || 30) * 60000).toISOString();
  };

  Booking.prototype.formView = function () {
    var s = this.state;
    var d = s.data || {};
    var locs = d.locations || [];
    var v = s.form || {};
    var field = function (name, label, type, attrs) {
      return '<div class="hsb__field"><label for="hsb-' + name + '">' + label + '</label><input id="hsb-' + name + '" name="' + name + '" type="' + type + '" value="'
        + esc(v[name] || '') + '" ' + (attrs || '') + '></div>';
    };
    var options = locs.length > 1
      ? '<fieldset class="hsb__opts"><legend class="hsb__legend">how would you like to meet?</legend>' + locs.map(function (l, i) {
        var checked = v.location ? v.location === l.key : i === 0;
        return '<label class="hsb__opt"><input type="radio" name="location" value="' + esc(l.key) + '"' + (checked ? ' checked' : '') + '><span>'
          + esc(l.label.toLowerCase()) + (l.detail && l.key !== 'phone' ? ' · ' + esc(String(l.detail).toLowerCase()) : '') + '</span></label>';
      }).join('') + '</fieldset>'
      : '<input type="hidden" name="location" value="' + esc((locs[0] || {}).key || 'meet') + '">';
    var chosen = v.location || (locs[0] || {}).key;
    return '<div class="hsb__grid"><div>' + this.whenHtml(s.slot, this.slotEnd(s.slot), 'your call')
      + '<p class="hsb__text">' + esc(d.title || 'initial consultation').toLowerCase() + ' · ' + esc(d.duration || 30) + ' minutes</p>'
      + '<button type="button" class="hsb__link" data-action="back">change the time</button></div>'
      + '<form class="hsb__form" novalidate>' + options
      + field('name', 'your name', 'text', 'autocomplete="name" required maxlength="120"')
      + field('email', 'email', 'email', 'autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" required maxlength="254"')
      + field('company', 'company', 'text', 'autocomplete="organization" maxlength="160"')
      + '<div data-phone' + (chosen === 'phone' ? '' : ' hidden') + '>' + field('phone', 'phone', 'tel', 'autocomplete="tel" maxlength="40"') + '</div>'
      + field('website', 'website', 'text', 'autocomplete="url" autocapitalize="off" spellcheck="false" maxlength="200" inputmode="url"')
      + '<div class="hsb__field"><label for="hsb-notes">anything we should know?</label><textarea id="hsb-notes" name="notes" maxlength="2000">' + esc(v.notes || '') + '</textarea></div>'
      + '<div class="hsb__hp" aria-hidden="true"><label>leave this empty<input type="text" name="url" tabindex="-1" autocomplete="off"></label></div>'
      + '<button type="submit" class="hsb__btn"' + (s.busy ? ' disabled' : '') + '>' + (s.busy ? 'booking…' : 'book call') + '</button>'
      + this.noteHtml() + '</form></div>';
  };

  Booking.prototype.moveView = function () {
    var s = this.state;
    return '<div class="hsb__grid"><div>' + this.whenHtml(s.slot, this.slotEnd(s.slot), 'new time')
      + '<button type="button" class="hsb__link" data-action="back">choose another time</button></div><div>'
      + '<p class="hsb__text">we’ll move your call and update the invitation in your calendar.</p><div class="hsb__actions">'
      + '<button type="button" class="hsb__btn" data-action="move"' + (s.busy ? ' disabled' : '') + '>' + (s.busy ? 'moving…' : 'move call') + '</button>'
      + '<button type="button" class="hsb__link" data-action="manage">keep the current time</button></div>' + this.noteHtml() + '</div></div>';
  };

  Booking.prototype.detailsHtml = function (b) {
    var lines = [];
    if (b.location === 'meet') lines.push(b.meetUrl ? 'video call: <a class="hsb__link" href="' + esc(b.meetUrl) + '" rel="noopener" target="_blank">' + esc(b.meetUrl.replace(/^https:\/\//, '')) + '</a>' : 'video call: the link is in your calendar invitation');
    if (b.location === 'phone') lines.push('phone call: we’ll call you' + (b.phone ? ' on ' + esc(b.phone) : ''));
    if (b.location === 'in_person') lines.push('in person' + (b.address ? ': ' + esc(b.address) : ''));
    return lines.map(function (l) { return '<p class="hsb__text">' + l + '</p>'; }).join('');
  };

  Booking.prototype.doneView = function () {
    var s = this.state;
    var b = s.booking;
    return '<div class="hsb__grid"><div><p class="hsb__label">[ ' + (s.moved ? 'moved' : 'booked') + ' ]</p><p class="hsb__big" tabindex="-1" data-focus>'
      + (s.moved ? 'your call has moved.' : 'you’re booked in.') + '</p>' + this.whenHtml(b.start, b.end, 'your call') + '</div><div>'
      + '<p class="hsb__text">' + (s.moved ? 'your calendar invitation has the new time' : 'a calendar invitation is on its way to ' + esc(b.email)) + '.</p>'
      + this.detailsHtml(b)
      + '<div class="hsb__actions"><button type="button" class="hsb__link" data-action="manage">change or cancel</button></div></div></div>';
  };

  Booking.prototype.manageView = function () {
    var s = this.state;
    var b = s.booking;
    var past = !s.canChange;
    return '<div class="hsb__grid"><div>' + this.whenHtml(b.start, b.end, 'your call') + '</div><div>'
      + '<p class="hsb__text">' + esc((b.title || 'initial consultation').toLowerCase()) + ' with human studios, booked by ' + esc(b.name) + '.</p>'
      + this.detailsHtml(b)
      + (past
        ? '<p class="hsb__text">this call can’t be changed any more. email ' + mailLink(this.email()) + ' if something’s come up.</p>'
        : '<div class="hsb__actions"><button type="button" class="hsb__btn" data-action="reschedule">move to another time</button>'
          + '<button type="button" class="hsb__link" data-action="cancel">cancel the call</button></div>')
      + this.noteHtml() + '</div></div>';
  };

  Booking.prototype.cancelView = function () {
    var s = this.state;
    var b = s.booking;
    return '<div class="hsb__grid"><div>' + this.whenHtml(b.start, b.end, 'cancel your call') + '</div><form class="hsb__form" data-form="cancel" novalidate>'
      + '<div class="hsb__field"><label for="hsb-reason">anything you’d like to tell us? (optional)</label><textarea id="hsb-reason" name="reason" maxlength="500"></textarea></div>'
      + '<div class="hsb__actions"><button type="submit" class="hsb__btn"' + (s.busy ? ' disabled' : '') + '>' + (s.busy ? 'cancelling…' : 'cancel call') + '</button>'
      + '<button type="button" class="hsb__link" data-action="manage">keep the call</button></div>' + this.noteHtml() + '</form></div>';
  };

  Booking.prototype.cancelledView = function () {
    var b = this.state.booking;
    return '<div class="hsb__grid"><div><p class="hsb__label">[ cancelled ]</p><p class="hsb__big" tabindex="-1" data-focus>your call is cancelled.</p>'
      + (b ? '<p class="hsb__meta">it was on ' + esc(dateLabel(new Date(b.start), this.state.tz || this.home())) + ' at ' + esc(timeLabel(new Date(b.start), this.state.tz || this.home())) + '.</p>' : '')
      + '</div><div><p class="hsb__text">if you’d like to talk another time, book a new call whenever suits.</p>'
      + '<div class="hsb__actions"><button type="button" class="hsb__btn" data-action="new">book a new call</button></div></div></div>';
  };

  // ---- Actions -------------------------------------------------------------------------------
  Booking.prototype.onClick = function (e) {
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el || !this.root.contains(el)) return;
    var s = this.state;
    var a = el.getAttribute('data-action');
    if (a === 'retry') return this.state.token ? this.openBooking(this.state.token) : this.load();
    // A click from the keyboard (Enter or Space) has no mouse presses (detail 0).
    var byKeys = e.detail === 0;
    if (a === 'day') {
      var picked = el.getAttribute('data-day');
      this.set({ day: picked, note: '', tone: '' });
      var first = byKeys && this.root.querySelector('.hsb__slot');
      if (!first) return this.refocus('[data-day="' + picked + '"]');
      first.focus({ preventScroll: true });
      return this.bringIntoView(first);
    }
    if (a === 'month') {
      var step = Number(el.getAttribute('data-step'));
      var n = s.month.y * 12 + (s.month.m - 1) + step;
      this.set({ month: { y: Math.floor(n / 12), m: (n % 12) + 1 } });
      return this.refocus('[data-action="month"][data-step="' + step + '"]:not([disabled])', '.hsb__day[tabindex="0"]');
    }
    if (a === 'tz') {
      this.state.tz = el.getAttribute('data-tz');
      var days = this.days();
      if (!days[s.day]) this.state.day = Object.keys(days).sort()[0] || null;
      if (this.state.day) { var f = this.state.day.split('-').map(Number); this.state.month = { y: f[0], m: f[1] }; }
      this.render();
      return this.refocus('[data-action="tz"]');
    }
    if (a === 'slot') {
      this.set({ slot: el.getAttribute('data-slot'), view: s.mode === 'move' ? 'confirm-move' : 'form', note: '', tone: '' });
      this.reveal(this.root.querySelector(s.mode === 'move' ? '[data-action="move"]' : 'input[name="name"]'));
      return undefined;
    }
    if (a === 'back') {
      this.saveForm();
      return this.set({ view: 'pick', note: '', tone: '' });
    }
    if (a === 'manage') return this.set({ view: 'manage', mode: 'new', note: '', tone: '' });
    if (a === 'reschedule') {
      var self = this;
      this.set({ view: 'loading', waiting: 'times' });
      return request(this.api, '/' + encodeURIComponent(this.state.token)).then(function (data) {
        self.useTimes(data);
        self.set({ view: data.open ? 'pick' : 'closed', mode: 'move', booking: data.booking, slot: null });
      }).catch(function (err) { self.set({ view: 'manage', note: err.message, tone: 'error' }); });
    }
    if (a === 'move') return this.move();
    if (a === 'cancel') return this.set({ view: 'cancel', note: '', tone: '' });
    if (a === 'new') {
      this.state.token = null;
      this.state.booking = null;
      this.state.form = null;
      this.setUrlToken(null);
      return this.load();
    }
    return undefined;
  };

  // The arrow keys move between the month's free days (left and right a day, up and down a week; Home and End
  // the first and last), and the day they land on becomes the calendar's stop for the Tab key.
  Booking.prototype.onKey = function (e) {
    var el = e.target;
    if (!el || !el.classList || !el.classList.contains('hsb__day') || e.altKey || e.ctrlKey || e.metaKey) return;
    var all = Array.prototype.slice.call(this.root.querySelectorAll('.hsb__day'));
    var at = all.indexOf(el);
    var free = function (b) { return b && !b.disabled; };
    var next = null;
    var walk = function (from, dir) {
      for (var j = from; j >= 0 && j < all.length; j += dir) if (free(all[j])) return all[j];
      return null;
    };
    if (e.key === 'ArrowRight') next = walk(at + 1, 1);
    else if (e.key === 'ArrowLeft') next = walk(at - 1, -1);
    else if (e.key === 'ArrowDown') next = walk(at + 7, 1);
    else if (e.key === 'ArrowUp') next = walk(at - 7, -1);
    else if (e.key === 'Home') next = walk(0, 1);
    else if (e.key === 'End') next = walk(all.length - 1, -1);
    else return;
    e.preventDefault();
    if (!next || next === el) return;
    all.forEach(function (b) { if (free(b)) b.setAttribute('tabindex', b === next ? '0' : '-1'); });
    next.focus();
  };

  // After the widget is drawn again, the focus goes back to where it was (or the first of these that's there).
  Booking.prototype.refocus = function () {
    for (var i = 0; i < arguments.length; i += 1) {
      var el = this.root.querySelector(arguments[i]);
      if (el) {
        el.focus({ preventScroll: true });
        return;
      }
    }
  };

  // Scrolls just enough to show an element the focus has moved to, clear of the site's header.
  Booking.prototype.bringIntoView = function (el) {
    var r = el.getBoundingClientRect();
    var cover = headerCover();
    if (r.top < cover + 8) window.scrollBy(0, r.top - cover - 16);
    else if (r.bottom > window.innerHeight - 8) window.scrollBy(0, r.bottom - window.innerHeight + 16);
  };

  // A field that needs fixing says so to screen readers too, and points at the note that says what to add.
  Booking.prototype.markField = function (input, bad) {
    if (!input) return;
    var wrap = input.closest('.hsb__field');
    if (bad) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', this.uid + '-note');
      if (wrap) wrap.setAttribute('data-invalid', '');
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
      if (wrap) wrap.removeAttribute('data-invalid');
    }
  };

  Booking.prototype.togglePhone = function () {
    var form = this.root.querySelector('form');
    var phone = this.root.querySelector('[data-phone]');
    if (!form || !phone) return;
    var checked = form.querySelector('input[name="location"]:checked') || form.querySelector('input[name="location"]');
    phone.hidden = !checked || checked.value !== 'phone';
  };

  Booking.prototype.saveForm = function () {
    var form = this.root.querySelector('form.hsb__form:not([data-form])');
    if (!form) return;
    var data = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name || el.name === 'url') return;
      if (el.type === 'radio' && !el.checked) return;
      data[el.name] = el.value;
    });
    this.state.form = data;
  };

  Booking.prototype.setUrlToken = function (token) {
    try {
      var url = new URL(window.location.href);
      if (token) url.searchParams.set('booking', token); else url.searchParams.delete('booking');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    } catch (e) { /* the address bar stays as it was */ }
  };

  // How far down a header that the website keeps on top of the page (sticky or fixed, like the one on
  // humanstudios.co) reaches, counting one that is hidden for now and comes back on scrolling up.
  function headerCover() {
    var cover = 0;
    var all = document.querySelectorAll('body *');
    for (var i = 0; i < all.length && i < 4000; i += 1) {
      var pos = window.getComputedStyle(all[i]).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      var r = all[i].getBoundingClientRect();
      if (r.width < window.innerWidth / 2 || r.height > window.innerHeight / 3) continue; // not a header bar
      if (r.top > 1 || r.bottom < -r.height) continue; // not at the top of the window
      cover = Math.max(cover, r.height);
    }
    return cover;
  }

  // A new step replaces what was on screen (the form once a time is picked, or the answer after booking):
  // it opens from its top, just below the site's header, with the focus in it. On a phone the visitor may
  // have scrolled far down the list of times, and the form would otherwise open half-way down, under the header.
  Booking.prototype.reveal = function (focusEl) {
    if (focusEl) focusEl.focus({ preventScroll: true });
    if (!this.root.scrollIntoView) return;
    var cover = headerCover();
    var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var how = still ? 'auto' : 'smooth';
    if (this.root.getBoundingClientRect().top < cover + 8) {
      this.root.style.scrollMarginTop = Math.round(cover + 24) + 'px';
      this.root.scrollIntoView({ behavior: how, block: 'start' });
    } else if (focusEl && focusEl.getBoundingClientRect().bottom > window.innerHeight) {
      // The top is in view, but the field with the focus is below the bottom of a short window: show the field.
      focusEl.scrollIntoView({ behavior: how, block: 'nearest' });
    }
  };

  // After booking, moving or cancelling: the answer gets the focus, and comes into view below the site's header.
  Booking.prototype.focusResult = function () {
    this.reveal(this.root.querySelector('[data-focus]'));
  };

  Booking.prototype.onSubmit = function (e) {
    e.preventDefault();
    var form = e.target;
    if (form.getAttribute('data-form') === 'cancel') return this.cancel(form.elements.reason.value);
    return this.book(form);
  };

  Booking.prototype.book = function (form) {
    var self = this;
    var s = this.state;
    this.saveForm();
    var v = s.form || {};
    var problems = [];
    var mark = function (name, bad) {
      var input = form.elements[name];
      self.markField(input, bad);
      if (bad && input) problems.push(input);
    };
    var needs = [];
    var email = String(v.email || '').trim();
    var badName = !String(v.name || '').trim();
    var badEmail = !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
    var badPhone = v.location === 'phone' && String(v.phone || '').replace(/\D/g, '').length < 6;
    mark('name', badName);
    mark('email', badEmail);
    if (v.location === 'phone') mark('phone', badPhone);
    if (badName) needs.push('your name');
    if (badEmail) needs.push(email ? 'a full email address' : 'your email address');
    if (badPhone) needs.push('a phone number we can call');
    if (problems.length) {
      var note = this.root.querySelector('.hsb__note');
      if (note) { note.textContent = 'add ' + listJoin(needs) + ' to book.'; note.setAttribute('data-tone', 'error'); }
      problems[0].focus();
      return;
    }
    var body = {
      start: s.slot, name: v.name, email: v.email, company: v.company, website: v.website, phone: v.phone, notes: v.notes,
      location: v.location, time_zone: localTz(), url: form.elements.url ? form.elements.url.value : '',
    };
    this.set({ busy: true, note: '', tone: '' });
    request(this.api, '', { method: 'POST', body: body }).then(function (data) {
      self.state.busy = false;
      self.state.token = data.token;
      self.setUrlToken(data.token);
      self.set({ view: 'done', moved: false, booking: data.booking, canChange: true, form: null });
      self.focusResult();
    }).catch(function (err) {
      self.state.busy = false;
      if (err.code === 'slot_gone') return self.load(err.message, 'error');
      self.set({ view: 'form', note: err.message || 'something went wrong. try again.', tone: 'error' });
      // The server named a field to fix (name, email or phone): mark it, and put the focus there.
      var again = self.root.querySelector('form');
      var named = again && /^(name|email|phone)$/.test(err.code || '') ? again.elements[err.code] : null;
      if (named) {
        self.markField(named, true);
        named.focus();
      }
      return undefined;
    });
  };

  Booking.prototype.move = function () {
    var self = this;
    this.set({ busy: true, note: '', tone: '' });
    request(this.api, '/' + encodeURIComponent(this.state.token) + '/reschedule', { method: 'POST', body: { start: this.state.slot } }).then(function (data) {
      self.state.busy = false;
      self.set({ view: 'done', moved: true, mode: 'new', booking: data.booking, canChange: true });
      self.focusResult();
    }).catch(function (err) {
      self.state.busy = false;
      if (err.code === 'slot_gone') {
        return request(self.api, '/' + encodeURIComponent(self.state.token)).then(function (data) {
          self.useTimes(data);
          self.set({ view: 'pick', mode: 'move', slot: null, note: err.message, tone: 'error' });
        });
      }
      self.set({ view: 'confirm-move', note: err.message, tone: 'error' });
      return undefined;
    });
  };

  Booking.prototype.cancel = function (reason) {
    var self = this;
    this.set({ busy: true, note: '', tone: '' });
    request(this.api, '/' + encodeURIComponent(this.state.token) + '/cancel', { method: 'POST', body: { reason: reason || '' } }).then(function (data) {
      self.state.busy = false;
      self.set({ view: 'cancelled', booking: data.booking });
      self.focusResult();
    }).catch(function (err) {
      self.state.busy = false;
      self.set({ view: 'cancel', note: err.message, tone: 'error' });
    });
  };

  function start() {
    injectCss();
    var roots = document.querySelectorAll('[data-hs-booking]');
    Array.prototype.forEach.call(roots, function (root) {
      if (!root.__hsBooking) root.__hsBooking = new Booking(root);
    });
  }
  // The page loads this script after the scheduler's place: it starts at once (the times may already be on
  // their way), and again once the page has loaded, for a place further down.
  start();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
}());
