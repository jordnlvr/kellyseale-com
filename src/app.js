/* kellyseale.com: the Hardware Deck (screen, LCD, fader, buttons, dial) and the live ui-gate self-check.
   Content is pre-rendered by build.mjs; this file only adds interaction. Needs render.js (KSR) first. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var root = document.documentElement;
  var D = JSON.parse($('#ks-data').textContent);
  var SYSTEMS = D.systems, PALETTES = D.palettes;
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  var status = $('#status');
  var say = function (t) { status.textContent = t; };
  var palIndex = function (id) { for (var i = 0; i < PALETTES.length; i++) if (PALETTES[i].id === id) return i; return 0; };

  var state = { palette: root.getAttribute('data-palette'), theme: root.getAttribute('data-theme'), sys: 0, view: 'sys', year: D.to, turns: 0 };
  state.turns = palIndex(state.palette);

  /* ---------- Screen ---------- */
  var panel = $('#panel');
  // The adoption line lives only in the pre-rendered Concord2 screen (build.mjs caps the figure per file), so reuse it on re-render.
  var adopt = $('.p-adopt', panel);
  if (adopt) SYSTEMS[0].adoption = adopt.textContent;
  var navBtns = function () { return $$('.snav button[data-sys]'); };
  function markNav() {
    navBtns().concat($$('.sys-list button')).forEach(function (b) {
      b.setAttribute('aria-current', state.view === 'sys' && +b.getAttribute('data-sys') === state.sys ? 'true' : 'false');
    });
  }
  // Any re-render is a fresh screen: a playing tour goes back to its poster.
  function render(animate) {
    // Leaving a screen never leaves its audio playing (or still downloading) off-screen.
    unmountVideos(panel);
    panel.classList.toggle('swap', !animate);
    panel.innerHTML = state.view === 'sys' ? KSR.panelSystem(SYSTEMS[state.sys]) : KSR.panelEra(D, state.year);
    $('#lcd-idx').textContent = state.view === 'sys' ? (state.sys + 1) + '/' + SYSTEMS.length : 'era';
    $('#lcd-year').textContent = state.year;
    markNav();
  }
  function selectSys(i, announce) {
    state.sys = (i + SYSTEMS.length) % SYSTEMS.length; state.view = 'sys'; render(true);
    if (announce) say(SYSTEMS[state.sys].name);
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-sys]'); if (!b) return;
    selectSys(+b.getAttribute('data-sys'));
    if (b.closest('.sys-list')) focusDevice();
  });

  /* ---------- Voiced tour: the <video> exists only after a click, so the MP4 and captions cost 0 bytes on load ---------- */
  // m: { src, vtt, poster, title }. Builds the player, swaps it into host and starts it.
  function mountVideo(host, m) {
    var v = document.createElement('video');
    v.className = 'tour-video';
    v.controls = true; v.playsInline = true; v.preload = 'none';
    v.setAttribute('playsinline', ''); v.setAttribute('preload', 'none');
    v.setAttribute('poster', m.poster);
    v.setAttribute('aria-label', m.title);
    var t = document.createElement('track');
    t.kind = 'captions'; t.srclang = 'en'; t.label = 'English'; t.default = true; t.src = m.vtt;
    v.appendChild(t);
    v.setAttribute('src', m.src);
    host.textContent = ''; host.appendChild(v); host.classList.add('is-playing');
    v.focus({ preventScroll: true });
    // Autoplay rules or a missing codec reject play(); the native controls stay, so that is never a page error.
    var p = v.play(); if (p && p.catch) p.catch(function () { /* the user can press play */ });
    say('Playing ' + m.title);
    return v;
  }
  // Pause, drop the source (stops any range download) and remove every player inside scope.
  function unmountVideos(scope) {
    $$('video', scope).forEach(function (v) { v.pause(); v.removeAttribute('src'); try { v.load(); } catch (e) { /* already detached */ } v.remove(); });
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-tour]'); if (!b) return;
    var host = b.getAttribute('data-target') ? $(b.getAttribute('data-target')) : b.closest('.tour-host');
    if (!host) return;
    var v = $('video', host);
    if (v) { v.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'center' }); var q = v.play(); if (q && q.catch) q.catch(function () {}); return; }
    mountVideo(host, { src: b.getAttribute('data-tour'), vtt: b.getAttribute('data-vtt'), poster: b.getAttribute('data-poster'), title: b.getAttribute('data-title') });
  });

  /* ---------- Concord2 demo, work card: a collapsed player that stays empty until clicked (the console uses the poster stage above) ---------- */
  var DEMO = SYSTEMS[0] && SYSTEMS[0].kind === 'employer' ? SYSTEMS[0].video : null;
  var cardBtn = $('[data-demo="card"]'), cardHost = $('#concord-demo');
  function closeCardDemo() {
    if (!cardBtn || cardBtn.getAttribute('aria-expanded') !== 'true') return;
    unmountVideos(cardHost); cardHost.hidden = true; cardHost.classList.remove('is-playing');
    cardBtn.setAttribute('aria-expanded', 'false'); $('.demo-label', cardBtn).textContent = DEMO.label;
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-demo="card"]'); if (!b || !DEMO) return;
    if (b.getAttribute('aria-expanded') === 'true') { closeCardDemo(); say('Demo closed'); return; }
    cardHost.hidden = false;
    b.setAttribute('aria-expanded', 'true'); $('.demo-label', b).textContent = 'Close demo';
    mountVideo(cardHost, DEMO);
    var r = cardHost.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) cardHost.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'center' });
  });
  // One tour at a time: starting one pauses any other.
  document.addEventListener('play', function (ev) {
    $$('video').forEach(function (v) { if (v !== ev.target) v.pause(); });
  }, true);

  /* ---------- Era fader ---------- */
  var era = $('#era');
  era.addEventListener('input', function () {
    state.year = +era.value; state.view = 'era';
    era.setAttribute('aria-valuetext', KSR.eraLabel(D, state.year));
    $('#era-out').textContent = KSR.eraFor(D, state.year).company;
    render(false);
  });

  /* ---------- Palette + theme ---------- */
  var favicon = $('#favicon'), themeMeta = $('meta[name="theme-color"]'), dial = $('#dial');
  function apply(dimension) {
    var pi = palIndex(state.palette);
    root.setAttribute('data-palette', state.palette); root.setAttribute('data-theme', state.theme);
    if (dimension) { try { localStorage.setItem('ks-' + dimension, state[dimension]); } catch (e) { /* private mode */ } }
    $$('.swatch').forEach(function (s) { s.setAttribute('aria-pressed', s.getAttribute('data-p') === state.palette ? 'true' : 'false'); });
    $$('.mode button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-t') === state.theme ? 'true' : 'false'); });
    $$('.dial-pos i').forEach(function (d, i) { d.classList.toggle('on', i === pi); });
    $('.dial-knob').style.setProperty('--rot', (state.turns * 72) + 'deg');
    dial.setAttribute('aria-valuenow', pi + 1); dial.setAttribute('aria-valuetext', PALETTES[pi].name);
    var css = getComputedStyle(root);
    var bg = css.getPropertyValue('--bg').trim() || '#111111';
    favicon.href = 'data:image/svg+xml,' + encodeURIComponent(keycap(PALETTES[pi].hex, css.getPropertyValue('--on-accent').trim() || '#111111'));
    themeMeta.content = bg;
  }
  /* The KS keycap: identical geometry to favicon.svg and the header mark. The base is the accent at 70%. */
  function keycap(hex, ink) {
    var n = parseInt(hex.slice(1), 16), base = '#';
    [16, 8, 0].forEach(function (sh) { base += ('0' + Math.round(((n >> sh) & 255) * 0.7).toString(16)).slice(-2).toUpperCase(); });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32"><rect x="2" y="2" width="28" height="28" rx="6" fill="' + base +
      '"/><rect x="2" y="2" width="28" height="25" rx="6" fill="' + hex + '"/><path d="M5 6H8V13L11 6H14.5L10.3 14.5L14.5 23H11L8 16V23H5Z" fill="' + ink +
      '"/><path d="M21 6H27V9H21V13H24L27 16V20L24 23H18V20H24V16H21L18 13V9Z" fill="' + ink + '"/></svg>';
  }
  window.ksKeycap = keycap;
  function setPalette(id, dir) {
    var cur = palIndex(state.palette), next = palIndex(id);
    var delta = ((next - cur) % 5 + 5) % 5;
    if (dir === -1 && delta) delta -= 5;
    state.turns += delta; state.palette = id; apply('palette');
    say(PALETTES[next].name + ' palette');
  }
  function stepPalette(d) { setPalette(PALETTES[(palIndex(state.palette) + d + 5) % 5].id, d); }
  function setTheme(theme) {
    state.theme = theme; apply('theme');
    say(state.theme === 'dark' ? 'Dark mode' : 'Light mode');
  }
  function toggleTheme() { setTheme(state.theme === 'dark' ? 'light' : 'dark'); }
  $$('.swatch').forEach(function (s) { s.addEventListener('click', function () { setPalette(s.getAttribute('data-p')); }); });
  $$('.mode button').forEach(function (b) { b.addEventListener('click', function () { setTheme(b.getAttribute('data-t')); }); });
  dial.addEventListener('click', function () { stepPalette(1); });
  dial.addEventListener('keydown', function (e) {
    var k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowUp') { e.preventDefault(); stepPalette(1); }
    else if (k === 'ArrowLeft' || k === 'ArrowDown') { e.preventDefault(); stepPalette(-1); }
    else if (k === 'Home') { e.preventDefault(); setPalette(PALETTES[0].id, -1); }
    else if (k === 'End') { e.preventDefault(); setPalette(PALETTES[PALETTES.length - 1].id); }
  });
  dial.addEventListener('wheel', function (e) { if (!e.deltaY) return; e.preventDefault(); stepPalette(e.deltaY > 0 ? 1 : -1); }, { passive: false });

  $$('[data-act]').forEach(function (b) {
    b.addEventListener('click', function () {
      var a = b.getAttribute('data-act');
      if (a === 'prev') selectSys(state.view === 'sys' ? state.sys - 1 : state.sys, true);
      else if (a === 'next') selectSys(state.view === 'sys' ? state.sys + 1 : state.sys, true);
      else if (a === 'theme') toggleTheme();
      else if (a === 'palette') stepPalette(1);
    });
  });
  // Left and right arrows step systems from the page or inside the console (the fader and dial keep their own keys).
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    var t = e.target;
    if (t === era || t === dial || /INPUT|TEXTAREA|SELECT|VIDEO/.test(t.tagName) || t.isContentEditable) return;
    if (t !== document.body && !t.closest('#device')) return;
    e.preventDefault();
    var btn = $('.hw[data-act="' + (e.key === 'ArrowLeft' ? 'prev' : 'next') + '"]');
    btn.classList.add('press'); setTimeout(function () { btn.classList.remove('press'); }, 120);
    selectSys(state.sys + (e.key === 'ArrowLeft' ? -1 : 1), true);
    if (t.closest && t.closest('.snav')) { var cur = $('.snav button[aria-current="true"]'); if (cur) cur.focus(); }
  });

  /* ---------- Explore + copy ---------- */
  function focusDevice() {
    var dev = $('#device'), r = dev.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) dev.scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth', block: 'start' });
    dev.classList.remove('pulse'); void dev.offsetWidth; dev.classList.add('pulse');
    var cur = $('.snav button[aria-current="true"]') || navBtns()[0];
    if (cur) cur.focus({ preventScroll: true });
  }
  $('#explore').addEventListener('click', function () { if (state.view !== 'sys') selectSys(state.sys); focusDevice(); });

  // Short | Full bio: both states stay in the DOM and only the inactive one is hidden. The track is a mouse shortcut;
  // the two labelled buttons are the keyboard path.
  function setBio(v) {
    $$('[data-bio]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-bio') === v)); });
    $$('[data-bio-text]').forEach(function (t) { t.hidden = t.getAttribute('data-bio-text') !== v; });
    $$('.switch').forEach(function (s) { s.setAttribute('data-state', v); });
  }
  $$('[data-bio]').forEach(function (b) { b.addEventListener('click', function () { setBio(b.getAttribute('data-bio')); }); });
  $$('.switch .track').forEach(function (t) { t.addEventListener('click', function () { setBio(t.closest('.switch').getAttribute('data-state') === 'full' ? 'short' : 'full'); }); });
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('.copy, .copy-email'); if (!b) return;
    var text = b.getAttribute('data-copy'), settled = false, email = b.classList.contains('copy-email');
    var done = function () {
      b.classList.add('done'); say(email ? 'Email copied: ' + text : 'Copied ' + text);
      if (email) { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy email'; }, 1800); }
      setTimeout(function () { b.classList.remove('done'); }, 1400);
    };
    var fallback = function () {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) { /* nothing else to try */ } ta.remove(); done();
    };
    var ok = function () { if (!settled) { settled = true; done(); } }, bad = function () { if (!settled) { settled = true; fallback(); } };
    if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(ok, bad); setTimeout(bad, 500); } else bad();
  });
  $('#roles-btn').addEventListener('click', function () {
    var open = this.getAttribute('aria-expanded') === 'true';
    this.setAttribute('aria-expanded', open ? 'false' : 'true'); $('#roles').hidden = open;
  });

  /* ---------- Section reveal (only below the fold; content is visible without JS) ---------- */
  if ('IntersectionObserver' in window && !reduced.matches) {
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px' });
    $$('section.band .sec-head, section.band .split-label, section.band .card, .contact .wrap > *').forEach(function (el) {
      if (el.getBoundingClientRect().top < window.innerHeight) return;
      var sib = Array.prototype.indexOf.call(el.parentElement.children, el);
      el.style.setProperty('--d', Math.min(sib, 5) * 0.06 + 's');
      el.classList.add('reveal'); io.observe(el);
    });
    // Printing never scrolls, so the observer never fires: show every section before the print snapshot.
    window.addEventListener('beforeprint', function () { $$('.reveal').forEach(function (el) { el.classList.add('in'); io.unobserve(el); }); });
    // An in-page jump (nav, "Explore LeagueManage") must land on the final position, not on the 16px slide-in offset.
    document.addEventListener('click', function (ev) {
      var a = ev.target.closest('a[href^="#"]'), t = a && document.getElementById(a.getAttribute('href').slice(1));
      if (t && t.classList.contains('reveal')) { t.classList.remove('reveal'); io.unobserve(t); }
    });
  }

  /* ---------- Live ui-gate self-check ---------- */
  function parseColor(c) {
    var m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null;
    var p = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  function blend(fg, bg) { var a = fg[3]; return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]; }
  function lum(c) { var f = function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function bgOf(el) {
    var layers = [];
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var c = parseColor(getComputedStyle(n).backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    var base = parseColor(getComputedStyle(document.body).backgroundColor) || [0, 0, 0, 1];
    for (var i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base);
    return base;
  }
  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    var s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05;
  }
  function contrastScan() {
    var min = 99, fails = [], n = 0;
    $$('body *').forEach(function (el) {
      if (el.closest('.sr-only, [aria-hidden="true"], svg, script, style, .skip')) return;
      var own = false;
      for (var k = 0; k < el.childNodes.length; k++) if (el.childNodes[k].nodeType === 3 && el.childNodes[k].textContent.trim()) { own = true; break; }
      if (!own || !visible(el)) return;
      var s = getComputedStyle(el), fg = parseColor(s.color); if (!fg) return;
      var bg = bgOf(el), r = ratio(blend(fg, bg), bg), size = parseFloat(s.fontSize), wt = +s.fontWeight;
      var need = (size >= 24 || (size >= 18.66 && wt >= 700)) ? 3 : 4.5;
      n++; if (r < min) min = r;
      if (r < need) fails.push({ text: el.textContent.trim().slice(0, 40), ratio: +r.toFixed(2), need: need });
    });
    return { min: n ? min : 21, fails: fails, n: n };
  }
  // Touch screens and narrow windows need 44px targets; desktop pointers use the WCAG 2.2 AA minimum of 24px.
  function tapScan() {
    var touch = window.matchMedia('(pointer: coarse)').matches || window.innerWidth <= 768, minPx = touch ? 44 : 24;
    var els = $$('a[href], button, input, [role="slider"]').filter(function (el) { return visible(el) && !el.closest('.skip'); });
    var small = els.filter(function (el) { var r = el.getBoundingClientRect(); return r.width < minPx - 0.5 || r.height < minPx - 0.5; });
    return { min: minPx, total: els.length, ok: els.length - small.length, small: small.map(function (el) { return (el.getAttribute('aria-label') || el.textContent.trim() || el.tagName).slice(0, 30); }) };
  }
  function audit() {
    var vw = window.innerWidth, vh = window.innerHeight;
    var over = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
    var con = contrastScan(), taps = tapScan(), errs = window.__ksErrors ? window.__ksErrors() : 0;
    var res = {
      viewport: { pass: true, v: vw + ' × ' + vh, note: '' },
      overflow: { pass: over === 0, v: over + 'px', note: over ? 'sideways' : 'none' },
      contrast: { pass: con.fails.length === 0, v: con.min.toFixed(1) + ':1', note: con.fails.length ? con.fails.length + ' low' : 'lowest' },
      taps: { pass: taps.small.length === 0, v: taps.ok + '/' + taps.total, note: taps.min + 'px+' },
      errors: { pass: errs === 0, v: String(errs), note: '' }
    };
    window.__ksAudit = { overflow: over, contrastMin: +con.min.toFixed(2), contrastFails: con.fails, textChecked: con.n, taps: taps, errors: errs, viewport: [vw, vh], palette: state.palette, theme: state.theme };
    return res;
  }
  var gateLed = $('#gate-led'), gateWhen = $('#gate-when'), rerun = $('#rerun');
  var railLed = $('#rail-live-led'), railCount = $('#rail-live-n');
  var paintTimers = [];
  function paint(res, animate) {
    paintTimers.forEach(clearTimeout);
    paintTimers.length = 0;
    var keys = Object.keys(res), passed = 0;
    keys.forEach(function (k, i) {
      var cell = $('[data-check="' + k + '"]'), led = $('.led', cell), r = res[k];
      if (r.pass) passed += 1;
      var show = function () {
        led.classList.remove('run'); led.classList.toggle('fail', !r.pass); cell.classList.toggle('bad', !r.pass);
        $('.v', cell).innerHTML = KSR.esc(r.v) + (r.note ? '<small>' + KSR.esc(r.note) + '</small>' : '');
      };
      if (animate) { led.classList.add('run'); paintTimers.push(setTimeout(show, 90 * (i + 1))); } else show();
    });
    var allPass = passed === keys.length;
    var fin = function () {
      gateLed.classList.toggle('fail', !allPass);
      railLed.classList.toggle('fail', !allPass);
      var count = passed + '/' + keys.length + ' passing';
      if (railCount.textContent !== count) railCount.textContent = count;
      var t = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      gateWhen.textContent = (allPass ? 'All ' + keys.length + ' passed · ' : 'Needs a look · ') + t;
    };
    if (animate) paintTimers.push(setTimeout(fin, 90 * (keys.length + 1))); else fin();
  }
  var timer = null;
  function scheduleAudit(ms, animate) { clearTimeout(timer); timer = setTimeout(function () { paint(audit(), animate); }, ms || 0); }
  window.ksRunAudit = function () { paint(audit(), false); return window.__ksAudit; };
  rerun.addEventListener('click', function () {
    rerun.classList.remove('spin'); void rerun.offsetWidth; rerun.classList.add('spin');
    scheduleAudit(0, !reduced.matches);
  });
  // Re-check after a palette or mode change (once the colour transition settles) and after a resize.
  new MutationObserver(function () { scheduleAudit(450, !reduced.matches); }).observe(root, { attributes: true, attributeFilter: ['data-palette', 'data-theme'] });
  var lastW = window.innerWidth, lastH = window.innerHeight;
  window.addEventListener('resize', function () {
    if (window.innerWidth === lastW && window.innerHeight === lastH) return;
    lastW = window.innerWidth; lastH = window.innerHeight; scheduleAudit(200, false);
  });

  /* ---------- Boot ---------- */
  apply(); markNav();
  $('#era-out').textContent = KSR.eraFor(D, state.year).company;
  era.setAttribute('aria-valuetext', KSR.eraLabel(D, state.year));
  (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(function () { scheduleAudit(150, !reduced.matches); });
  window.ksDeck = { get state() { return JSON.parse(JSON.stringify(state)); } };
})();
