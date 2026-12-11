/* Demo wiring only. Every visual comes from lathe.css. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // Dialogs
  $$('[data-open]').forEach(function (b) {
    b.addEventListener('click', function () { var d = document.getElementById(b.getAttribute('data-open')); if (d) d.showModal(); });
  });
  $$('[data-close]').forEach(function (b) { b.addEventListener('click', function () { b.closest('dialog').close(); }); });
  // Light dismiss: a click on the backdrop closes the dialog.
  $$('dialog').forEach(function (d) { d.addEventListener('click', function (e) { if (e.target === d) d.close(); }); });
  var form = $('#create-form');
  if (form) form.addEventListener('submit', function () {
    var o = form.origin.value.trim(), d = form.dest.value.trim();
    window.Lathe.toast('Draft created: ' + o + ' → ' + d + '. Waiting on ' + form.carrier.value + '.', { tone: 'ok' });
    form.reset();
  });
  $$('[data-toast]').forEach(function (b) { b.addEventListener('click', function () { window.Lathe.toast(b.getAttribute('data-toast')); }); });

  // Segmented control
  $$('.lt-segmented').forEach(function (g) {
    g.addEventListener('click', function (e) {
      var btn = e.target.closest('button'); if (!btn) return;
      $$('button', g).forEach(function (x) { x.setAttribute('aria-pressed', String(x === btn)); });
    });
  });

  // Table filter with a real empty state
  var input = $('#filter'), rows = $$('#rows tr'), empty = $('#no-rows');
  function apply() {
    var q = (input.value || '').trim().toLowerCase(), shown = 0;
    rows.forEach(function (r) { var hit = !q || r.textContent.toLowerCase().indexOf(q) > -1; r.hidden = !hit; if (hit) shown++; });
    empty.hidden = shown > 0;
  }
  if (input) {
    input.addEventListener('input', apply);
    $('#clear-filter').addEventListener('click', function () { input.value = ''; apply(); input.focus(); });
  }

  // Line chart drawn from fixture data with lathe chart classes
  var svg = $('#trend');
  function draw() {
    var data = [93.1, 93.6, 93.0, 94.2, 94.0, 94.6, 94.9, 94.4, 95.3, 95.6, 95.2, 95.9, 96.1, 96.4];
    svg.textContent = '';
    var W = Math.max(280, Math.round(svg.getBoundingClientRect().width)) || 640, H = 220;
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var L = 40, R = 12, T = 12, B = 28, min = 92, max = 97;
    var x = function (i) { return L + i * (W - L - R) / (data.length - 1); };
    var y = function (v) { return T + (max - v) * (H - T - B) / (max - min); };
    var ns = 'http://www.w3.org/2000/svg';
    var el = function (n, a) { var e = document.createElementNS(ns, n); for (var k in a) e.setAttribute(k, a[k]); svg.appendChild(e); return e; };
    [92, 93, 94, 95, 96, 97].forEach(function (v) {
      el('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) });
      el('text', { class: 'axis', x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }).textContent = v + '%';
    });
    ['Nov 28', 'Dec 4', 'Dec 11'].forEach(function (t, i) {
      el('text', { class: 'axis', x: x([0, 6, 13][i]), y: H - 6, 'text-anchor': ['start', 'middle', 'end'][i] }).textContent = t;
    });
    var pts = data.map(function (v, i) { return x(i).toFixed(1) + ',' + y(v).toFixed(1); });
    el('path', { class: 'area', d: 'M' + pts.join(' L') + ' L' + x(data.length - 1) + ',' + y(min) + ' L' + x(0) + ',' + y(min) + 'Z' });
    el('line', { class: 'series--muted', x1: L, x2: W - R, y1: y(95), y2: y(95) });
    el('text', { class: 'axis', x: L + 6, y: y(95) - 6, 'text-anchor': 'start' }).textContent = 'Target 95%';
    el('path', { class: 'series', d: 'M' + pts.join(' L') });
    el('circle', { class: 'dot', cx: x(data.length - 1), cy: y(data[data.length - 1]), r: 4.5 });
  }
  if (svg) { draw(); var rt; addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(draw, 120); }); }
})();
