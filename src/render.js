/* Shared render helpers. build.mjs runs these in Node to pre-render the page;
   app.js runs the same functions in the browser when the deck changes. Pure string in, string out. */
var KSR = (function () {
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var ico = function (id, cls) { return '<svg class="ico' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#' + id + '"/></svg>'; };
  var range = function (s, e, now) { return e === s ? String(s) : s + '–' + (e == null ? now : e); };
  var copyBtn = function (cmd, label) {
    return '<button class="copy" type="button" data-copy="' + esc(cmd) + '" aria-label="Copy ' + esc(label) + '">' +
      ico('i-copy', 'i-copy') + ico('i-check', 'i-done') + '</button>';
  };
  var ext = function (href, inner, cls) {
    return '<a class="' + cls + '" href="' + esc(href) + '" target="_blank" rel="noopener">' + inner + '</a>';
  };
  /* A command split into tokens so it wraps between words, never inside a short one. A bare "--" travels with the
     argument after it, so a wrap never strands it at the end of a line. */
  var cmdCode = function (cmd) {
    var toks = [];
    String(cmd).split(' ').forEach(function (t) { if (toks.length && toks[toks.length - 1] === '--') toks[toks.length - 1] += ' ' + t; else toks.push(t); });
    return '<code translate="no">' + toks.map(function (t) { return '<span class="tok' + (t.length > 26 ? ' long' : '') + '">' + esc(t).replace(/=/g, '=<wbr>') + '</span>'; }).join(' ') + '</code>';
  };

  var checkList = function (items, cls) {
    return '<ul class="checks' + (cls ? ' ' + cls : '') + '">' + items.map(function (c) { return '<li>' + ico('i-check') + esc(c) + '</li>'; }).join('') + '</ul>';
  };

  /* The voiced-tour button. Pure markup: app.js swaps its host (.tour-host, or data-target) for a <video> on click,
     so the MP4 and captions are never requested before someone asks to watch. */
  function tourButton(t, cls, target, pill) {
    return '<button type="button" class="' + cls + '" data-tour="' + esc(t.src) + '" data-vtt="' + esc(t.vtt) + '" data-poster="' + esc(t.poster) + '" data-title="' + esc(t.title) + '"' +
      (target ? ' data-target="' + esc(target) + '"' : '') + '>' + ico('i-play', 'i-play') + '<span class="tour-label">' + esc(t.label) + '</span><span class="sr-only">, with audio and captions</span>' +
      (pill ? '<span class="tour-pill" aria-hidden="true">' + esc(t.pill) + '</span>' : '') + '</button>';
  }
  /* Quiet hardware chips: one flex item each, so a wrap never leaves a dangling separator. */
  var chips = function (items, cls, label) {
    return '<ul class="' + cls + '"' + (label ? ' aria-label="' + esc(label) + '"' : '') + '>' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
  };
  /* A framed product screenshot that opens the repo (or the live site) in a new tab, with one readable takeaway below it. */
  function shotLink(s) {
    var href = s.live ? s.live.url : s.repo, where = s.live ? s.live.label : 'GitHub';
    var stage = '<a class="p-stage" href="' + esc(href) + '" target="_blank" rel="noopener"><span class="p-frame"><img src="' + esc(s.shot.src) + '" width="' + s.shot.width + '" height="' + s.shot.height +
      '" alt="' + esc(s.shot.alt) + '" decoding="async"></span><span class="sr-only"> (opens ' + esc(s.name) + ' ' + esc(where) + ')</span></a>';
    return '<figure class="p-fig">' + stage + (s.takeaway ? '<figcaption class="p-cap"><span class="dot" aria-hidden="true"></span>' + esc(s.takeaway) + '</figcaption>' : '') + '</figure>';
  }
  var head = function (s, line) {
    return '<div class="p-meta"><span class="dot" aria-hidden="true"></span>' + esc(s.meta) + '</div>' +
      '<div class="p-title"><h2 translate="no">' + esc(s.name) + '</h2></div>' + (line ? '<p class="p-line">' + esc(line) + '</p>' : '');
  };

  /* One console screen. Concord2 keeps its 3-step architecture; every other screen is visual-first:
     a short header, one framed screenshot, video or studio render that owns the stage, and a single action row. */
  function panelSystem(s) {
    if (s.kind === 'commercial') {
      var t = s.video;
      var stage = t ? '<div class="p-stage"><div class="p-frame is-tour tour-host"><img src="' + esc(t.poster) + '" width="' + t.w + '" height="' + t.h + '" alt="' + esc(t.alt) + '" decoding="async">' +
        tourButton(t, 'tour-play', null, true) + '</div></div>' : '';
      // Private source: the only actions are the on-page spotlight and the public, zero-login guide.
      return head(s) + stage + '<div class="p-well is-acts"><div><div class="p-acts">' +
        '<a class="p-btn" href="#' + esc(s.id) + '">Explore ' + esc(s.name) + ico('i-down', 'i-out') + '</a>' +
        ext(s.link.url, esc(s.link.label) + ico('i-ext', 'i-out'), 'p-btn alt') + '</div></div></div>';
    }
    if (s.kind === 'mit') {
      // The repo (and the live site, when there is one) sit right beside the command, never only in a corner.
      var acts = '<div class="p-acts">' + ext(s.repo, ico('i-gh') + 'GitHub' + ico('i-ext', 'i-out'), 'p-btn') +
        (s.live ? ext(s.live.url, esc(s.live.label) + ico('i-ext', 'i-out'), 'p-btn alt') : '') + '</div>';
      // A plugin collection's install line is long; its five plugin names say more in the same row.
      var left = s.plugins ? '<ul class="p-plugins" translate="no" aria-label="Plugins">' + s.checks.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>' :
        '<div class="cmd">' + cmdCode(s.cmd) + copyBtn(s.cmd, 'command for ' + s.name) + '</div>';
      // A long command takes the full row (two tidy lines at most); the repo button drops below it.
      return head(s, s.line) + (s.shot ? shotLink(s) : '') + '<div class="p-cmd' + (!s.plugins && s.cmd.length > 44 ? ' is-long' : '') + '">' + left + acts + '</div>';
    }
    if (s.kind === 'lab') {
      // The spec bar is the figure's own caption, below the render (never over the hardware), as separator-free chips.
      return head(s) + '<figure class="p-fig is-rig"><div class="p-stage"><div class="p-frame is-rig"><img src="' + esc(s.image.src) + '" width="' + s.image.width + '" height="' + s.image.height + '" alt="' + esc(s.image.alt) + '" decoding="async"></div></div>' +
        '<figcaption class="p-strip">' + chips(s.strip, 'p-chips') + '</figcaption></figure>' +
        '<div class="p-well is-acts is-lab-acts"><div><div class="p-acts"><a class="p-btn" href="#rig">Inspect benchmarks' + ico('i-down', 'i-out') + '</a></div>' +
        '<span class="lab-k">' + esc(s.note) + '</span></div></div>';
    }
    // Concord2: the summary stays the default screen. The demo is one quiet button beside the Marketplace link; the
    // demo screen is an empty 16:9 stage that app.js fills with a <video> only after the click.
    var market = ext(s.link.url, esc(s.link.label) + ico('i-ext'), 'p-btn');
    if (s.demo && s.video) {
      return head(s) + '<div class="p-stage is-demo"><div class="p-frame is-tour is-demo tour-host" data-demo-stage></div></div>' +
        '<div class="p-well is-acts is-demo-acts"><div><div class="p-acts"><button type="button" class="p-btn alt" data-demo-back>' + ico('i-left') + 'Back to summary</button>' +
        market + '</div></div></div>';
    }
    var demo = s.video ? '<button type="button" class="p-btn alt is-demo" data-demo="console">' + ico('i-play') + esc(s.video.label) +
      '<span class="sr-only">, ' + esc(s.video.seconds) + ' seconds, with audio and captions</span></button>' : '';
    return head(s) + '<p class="p-sum">' + esc(s.sum) + '</p>' +
      (s.adoption ? '<p class="p-adopt"><span class="dot" aria-hidden="true"></span>' + esc(s.adoption) + '</p>' : '') +
      '<div class="p-cards"><div class="p-card"><h3>How it works</h3><div class="flow">' +
      s.flow.map(function (f, i) { return '<div><b aria-hidden="true">' + (i + 1) + '</b>' + esc(f) + '</div>'; }).join('') +
      '</div></div><div class="p-card"><h3>What it covers</h3>' + checkList(s.checks) + '</div></div>' +
      '<div class="p-well"><div><div class="well-l"><span class="lab-k">Works with</span><ul translate="no">' +
      s.agents.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul></div>' +
      (demo ? '<div class="well-acts">' + demo + market + '</div>' : market) + '</div></div>';
  }

  /* The fader's era screen for one year. */
  function eraFor(d, y) {
    for (var i = 0; i < d.eras.length; i++) if (y >= d.eras[i].from && y <= d.eras[i].to) return d.eras[i];
    return d.eras[d.eras.length - 1];
  }
  function panelEra(d, y) {
    var e = eraFor(d, y), m = e.milestone != null ? d.milestones[e.milestone] : null;
    var years = m ? range(m.start, m.end, 'now') : String(y);
    years = years.replace(/–(\w+)$/, '–<em>$1</em>');
    var text = m ? m.text : e.roles[0] + ' at ' + e.company + '.';
    var roleLine = m || e.roles.length > 1 ? e.roles.join(' · ') : '';
    var ticks = '';
    for (var yr = d.from; yr <= d.to; yr++) {
      var isM = d.milestones.some(function (x) { return x.start === yr; });
      var on = m ? (yr >= m.start && yr <= (m.end == null ? d.to : m.end)) : yr === y;
      ticks += '<i class="' + (on ? 'on' : (isM ? 'm' : '')) + '"></i>';
    }
    var mid = Math.round((d.from + d.to) / 2);
    return '<div class="p-meta"><span class="dot" aria-hidden="true"></span>Builder era · ' + y + '</div>' +
      '<div class="era-years">' + years + '</div>' +
      '<div class="era-co">' + esc(e.company) + '</div>' +
      (roleLine ? '<div class="era-role">' + esc(roleLine) + '</div>' : '') +
      '<p class="era-text">' + esc(text) + '</p>' +
      '<div class="ruler" aria-hidden="true" style="grid-template-columns: repeat(' + (d.to - d.from + 1) + ', minmax(0, 1fr))">' + ticks + '</div>' +
      '<div class="ruler-lab" aria-hidden="true"><span>' + d.from + '</span><span>' + mid + '</span><span>' + d.to + '</span></div>';
  }
  function eraLabel(d, y) {
    var e = eraFor(d, y), m = e.milestone != null ? d.milestones[e.milestone] : null;
    return (m ? range(m.start, m.end, 'now').replace('–now', ' to now') : String(y)) + ', ' + e.company;
  }

  /* Below-the-fold cards. */
  function toolCard(s) {
    var links = ext(s.repo, ico('i-gh') + 'GitHub' + ico('i-ext', 'i-out'), 'tlink') +
      (s.live ? ext(s.live.url, esc(s.live.label) + ico('i-ext', 'i-out'), 'tlink') : '');
    var plugins = s.plugins ? '<ul class="tool-plugins" aria-label="Plugins">' + s.checks.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ul>' : '';
    // A real report screenshot, framed and linked to the repo. Eager, so a gate never flags a lazy image.
    var proof = s.proof ? '<a class="tool-proof" href="' + esc(s.repo) + '" target="_blank" rel="noopener">' +
      '<img src="' + esc(s.proof.src) + '" width="' + s.proof.width + '" height="' + s.proof.height + '" alt="' + esc(s.proof.alt) + '" loading="eager" decoding="async"><span class="sr-only"> (opens ' + esc(s.name) + ' on GitHub)</span></a>' : '';
    return '<article class="card tool' + (s.proof ? ' has-proof' : '') + '">' + proof + '<h3><span translate="no">' + esc(s.name) + '</span><small>' + esc(s.registry) + '</small></h3><p>' + esc(s.sum) + '</p>' + plugins +
      '<div class="cmd">' + cmdCode(s.cmd) + copyBtn(s.cmd, 'command for ' + s.name) + '</div><div class="tool-links">' + links + '</div></article>';
  }
  function milestoneRow(m) {
    return '<li' + (m.current ? ' class="now"' : '') + '><span class="y">' + range(m.start, m.end, 'present') + '</span><span class="co">' + esc(m.company) + '</span><span class="d">' + esc(m.text) + '</span></li>';
  }
  function roleRow(r) {
    return '<li><span class="y">' + range(r.startYear, r.endYear, 'present') + '</span><span>' + esc(r.title) + '</span><span class="c">' + esc(r.company) + '</span></li>';
  }

  return { esc: esc, ico: ico, tourButton: tourButton, range: range, copyBtn: copyBtn, panelSystem: panelSystem, panelEra: panelEra, eraFor: eraFor, eraLabel: eraLabel, toolCard: toolCard, milestoneRow: milestoneRow, roleRow: roleRow };
})();
