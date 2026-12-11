/* Landing wiring. Palette swatches render from data the build injects; no colors are authored here. */
(function () {
  'use strict';
  var L = window.Lathe, html = document.documentElement;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var data = JSON.parse($('#palette-data').textContent);


  function mode() {
    var t = L.get().theme;
    if (t === 'system') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    return t;
  }
  var modeBtn = $('#mode');
  function syncMode() { modeBtn.setAttribute('aria-label', mode() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'); }
  modeBtn.addEventListener('click', function () { L.set({ theme: mode() === 'dark' ? 'light' : 'dark' }); });

  var host = $('#swatches'), renderedMode = null;
  function render() {
    var m = data[mode()], cur = L.get().world;
    var existing = $$('.swatch', host);
    if (existing.length) {
      // Update in place (pressed state and, after a mode flip, colors) so a focused swatch keeps focus.
      existing.forEach(function (b) {
        var w = b.getAttribute('data-world');
        b.setAttribute('aria-pressed', String(w === cur));
        if (renderedMode !== mode()) {
          var info = data.worlds.filter(function (x) { return x.id === w; })[0];
          var t = m.worlds[w], cols = [t.bg, t.surface, t.raised, t['line-strong'], m.accents[info.accent]];
          $$('.swatch__strip > span', b).forEach(function (sp, i) { sp.style.backgroundColor = cols[i]; });
        }
      });
      renderedMode = mode();
      return;
    }
    renderedMode = mode();
    data.worlds.forEach(function (w) {
      var t = m.worlds[w.id], acc = m.accents[w.accent];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lt-card swatch';
      b.setAttribute('data-world', w.id);
      b.setAttribute('aria-pressed', String(w.id === cur));
      var strip = document.createElement('span');
      strip.className = 'swatch__strip';
      strip.setAttribute('aria-hidden', 'true');
      [t.bg, t.surface, t.raised, t['line-strong'], acc].forEach(function (c) {
        var s = document.createElement('span'); s.style.backgroundColor = c; strip.appendChild(s);
      });
      var meta = document.createElement('span');
      meta.className = 'swatch__meta';
      meta.innerHTML = '<strong></strong><span></span>';
      meta.firstChild.textContent = w.name;
      meta.lastChild.textContent = w.note;
      b.appendChild(strip); b.appendChild(meta);
      b.addEventListener('click', function () { L.set({ world: w.id, accent: null }); saved = { world: w.id, accent: null }; });
      host.appendChild(b);
    });
  }

  var sel = $('#hero-world'), saved = { world: L.get().world, accent: L.get().accent };
  if (sel) {
    data.worlds.forEach(function (w) { var o = document.createElement('option'); o.value = w.id; o.textContent = w.name; sel.appendChild(o); });
    // The card previews a world without saving it; Save keeps it, Cancel goes back to the last saved world.
    sel.addEventListener('change', function () { L.set({ world: sel.value, accent: null }, { persist: false }); });
    $('#hero-save').addEventListener('click', function () { saved = { world: L.get().world, accent: L.get().accent }; L.set(saved); L.toast('Saved. This page now opens in ' + sel.options[sel.selectedIndex].text + '.', { tone: 'ok' }); });
    $('#hero-cancel').addEventListener('click', function () { L.set(saved, { persist: false }); });
  }
  function sync() { render(); syncMode(); if (sel) sel.value = L.get().world; }
  html.addEventListener('lathe:change', sync);
  sync();

  $$('.lt-segmented').forEach(function (g) {
    g.addEventListener('click', function (e) {
      var btn = e.target.closest('button'); if (!btn) return;
      $$('button', g).forEach(function (x) { x.setAttribute('aria-pressed', String(x === btn)); });
    });
  });
  $$('[data-toast]').forEach(function (b) { b.addEventListener('click', function () { L.toast(b.getAttribute('data-toast'), { tone: 'ok' }); }); });
})();
