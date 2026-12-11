/* build-trace.js: inspectable visualization of /lab/build-trace.json (zero network beyond same-origin JSON). */
(function () {
  'use strict';

  var ROLES = {
    commit: 'Commit',
    builder: 'Builder',
    'gemini-builder': 'Builder',
    'fable-reviewer': 'Reviewer',
    reviewer: 'Reviewer',
    jax: 'Reviewer',
    'page-design': 'Page design',
    optics: 'Visual check',
    'ux-critic': 'Critic',
    'linear-ops': 'Tracker',
  };

  var PROVIDERS = {
    anthropic: 'Claude',
    openai: 'Codex',
    google: 'Gemini',
    xai: 'Grok',
  };

  var PROBLEMS = { error: true, retried: true, partial: true };

  var listEl = document.getElementById('bt-list');
  var detailEl = document.getElementById('bt-detail');
  var errorEl = document.getElementById('bt-error');
  var railEl = document.getElementById('bt-rail');
  var summaryEl = document.getElementById('bt-summary');
  var findingsSec = document.getElementById('bt-findings-section');
  var findingsListEl = document.getElementById('bt-findings-list');
  var statusEl = document.getElementById('bt-status');
  var filterBtns = Array.prototype.slice.call(document.querySelectorAll('.bt-filter'));
  var reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');

  function roleLabel(role) {
    return Object.prototype.hasOwnProperty.call(ROLES, role) ? ROLES[role] : String(role || 'Unknown');
  }

  function providerLabel(provider) {
    if (!provider) return null;
    return Object.prototype.hasOwnProperty.call(PROVIDERS, provider) ? PROVIDERS[provider] : String(provider);
  }

  function formatDuration(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '0 sec';
    if (ms < 1000) return '1 sec';
    var totalSec = Math.round(ms / 1000);
    if (totalSec < 60) return totalSec + ' sec';
    var totalMin = Math.round(totalSec / 60);
    if (totalMin < 60) return totalMin + ' min';
    var hours = Math.floor(totalMin / 60);
    var remMin = totalMin % 60;
    return remMin ? (hours + ' hr ' + remMin + ' min') : (hours + ' hr');
  }

  function formatTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function statusClass(status) {
    if (status === 'error') return 'bt-status is-error';
    if (status === 'partial' || status === 'retried') return 'bt-status is-partial';
    if (status === 'fixed') return 'bt-status is-fixed';
    return 'bt-status';
  }

  function showLoadError() {
    errorEl.hidden = false;
    railEl.hidden = true;
    findingsSec.hidden = true;
    detailEl.textContent = '';
    listEl.textContent = '';
  }

  function init(data) {
    if (!data || data.schemaVersion !== 1 || !Array.isArray(data.spans) || !Array.isArray(data.findings)) {
      showLoadError();
      return;
    }

    var spans = data.spans;
    var findings = data.findings;
    var spanById = Object.create(null);
    var findingById = Object.create(null);
    var openCountBySpan = Object.create(null);
    var openCount = 0;
    var problemCount = 0;

    spans.forEach(function (s) {
      spanById[s.id] = s;
      if (PROBLEMS[s.status]) problemCount++;
    });

    findings.forEach(function (f) {
      findingById[f.id] = f;
      if (f.fixedByCommit === null) {
        openCount++;
        if (f.fromSpan) {
          openCountBySpan[f.fromSpan] = (openCountBySpan[f.fromSpan] || 0) + 1;
        }
      }
    });

    summaryEl.textContent = spans.length + ' spans · ' + findings.length + ' findings · ' + openCount + ' open · ' + problemCount + ' problems';
    summaryEl.hidden = false;

    var activeFilter = 'all';
    var firstError = null;
    for (var i = 0; i < spans.length; i++) {
      if (spans[i].status === 'error') { firstError = spans[i]; break; }
    }
    var selectedId = firstError ? firstError.id : (spans[0] ? spans[0].id : null);

    function visibleSpans() {
      if (activeFilter === 'problems') {
        return spans.filter(function (s) { return !!PROBLEMS[s.status]; });
      }
      if (activeFilter === 'open-findings') {
        return spans.filter(function (s) { return !!openCountBySpan[s.id]; });
      }
      return spans;
    }

    function renderFilterButtons() {
      filterBtns.forEach(function (btn) {
        var isCurrent = btn.getAttribute('data-filter') === activeFilter;
        btn.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
      });
    }

    function renderFixNode(finding) {
      var wrap = el('span', finding.fixedByCommit === null ? 'bt-fix is-open' : 'bt-fix');
      if (finding.fixedByCommit) {
        wrap.appendChild(document.createTextNode('Fixed by '));
        wrap.appendChild(el('span', 'bt-hex', finding.fixedByCommit));
      } else {
        wrap.textContent = 'Still open';
      }
      return wrap;
    }

    function renderReverify(finding) {
      var id = finding.reverifiedBySpan;
      if (!id) return el('span', 'bt-fix', 'No reverification recorded');
      if (spanById[id]) {
        var btn = el('button', 'bt-jump', 'Reverified by ' + roleLabel(spanById[id].role) + ' span');
        btn.type = 'button';
        btn.addEventListener('click', function () {
          selectSpan(id, { scrollToRow: true, focusRow: true });
        });
        return btn;
      }
      return el('span', 'bt-fix', 'Reverified by span ' + id);
    }

    function selectSpan(id, opts) {
      if (!spanById[id]) return;
      var filtered = visibleSpans();
      var inFilter = filtered.some(function (s) { return s.id === id; });
      if (!inFilter) {
        activeFilter = 'all';
        renderFilterButtons();
      }
      selectedId = id;
      renderList();
      renderDetail();
      if (statusEl) {
        var s = spanById[id];
        statusEl.textContent = 'Selected ' + roleLabel(s.role) + ' span, status ' + s.status;
      }
      if (opts && opts.scrollToRow) revealRow(id);
      if (opts && opts.focusRow) {
        var focusBtn = rowSelector(id);
        if (focusBtn) focusBtn.focus({ preventScroll: true });
      }
    }

    function rowSelector(id) {
      if (!/^[a-f0-9]+$/i.test(id)) return null;
      return listEl.querySelector('[data-span-id="' + id + '"]');
    }

    function revealRow(id) {
      var btn = rowSelector(id);
      var wrap = listEl.parentElement;
      if (!btn || !wrap) return;
      var wrapRect = wrap.getBoundingClientRect();
      var btnRect = btn.getBoundingClientRect();
      if (btnRect.top >= wrapRect.top && btnRect.bottom <= wrapRect.bottom) return;
      wrap.scrollTop += btnRect.top - wrapRect.top;
    }

    function renderList() {
      var active = document.activeElement;
      var focusedId = active && listEl.contains(active) ? active.getAttribute('data-span-id') : null;
      var rows = visibleSpans();
      var frag = document.createDocumentFragment();
      if (!rows.length) {
        var emptyLi = el('li');
        var p = el('p', 'bt-empty', 'No spans match this filter.');
        p.style.padding = '16px';
        emptyLi.appendChild(p);
        frag.appendChild(emptyLi);
        listEl.replaceChildren(frag);
        return;
      }

      rows.forEach(function (s) {
        var li = el('li');
        var hasOpen = !!openCountBySpan[s.id];
        var btn = el('button', hasOpen ? 'bt-row is-open-finding' : 'bt-row');
        btn.type = 'button';
        btn.setAttribute('data-span-id', s.id);
        btn.setAttribute('aria-pressed', s.id === selectedId ? 'true' : 'false');

        var main = el('span', 'bt-row-main');
        main.appendChild(el('span', 'bt-role', roleLabel(s.role)));
        var prov = providerLabel(s.provider);
        if (prov) main.appendChild(el('span', 'bt-prov', prov));
        if (hasOpen) {
          var nOpen = openCountBySpan[s.id];
          main.appendChild(el('span', 'bt-open-tag', nOpen + (nOpen === 1 ? ' open finding' : ' open findings')));
        }

        var side = el('span', 'bt-row-side');
        if (s.commitSha) side.appendChild(el('span', 'bt-hex', s.commitSha));
        side.appendChild(el('span', 'bt-dur', formatDuration(s.durationMs)));
        side.appendChild(el('span', statusClass(s.status), s.status));

        btn.appendChild(main);
        btn.appendChild(side);
        btn.addEventListener('click', function () {
          selectSpan(s.id);
        });
        li.appendChild(btn);
        frag.appendChild(li);
      });

      listEl.replaceChildren(frag);
      if (focusedId) {
        var again = rowSelector(focusedId);
        if (again) again.focus({ preventScroll: true });
      }
    }

    function addDetailRow(dl, label, valueNode) {
      var row = el('div');
      row.appendChild(el('dt', null, label));
      var dd = el('dd');
      if (typeof valueNode === 'string') dd.textContent = valueNode;
      else dd.appendChild(valueNode);
      row.appendChild(dd);
      dl.appendChild(row);
    }

    function renderDetail() {
      var s = selectedId ? spanById[selectedId] : null;
      if (!s) {
        detailEl.replaceChildren(el('p', 'bt-empty', 'Select a span to inspect its recorded fields.'));
        return;
      }

      var frag = document.createDocumentFragment();
      var head = el('div', 'bt-detail-head');
      head.appendChild(el('h2', null, roleLabel(s.role)));
      head.appendChild(el('span', statusClass(s.status), s.status));
      frag.appendChild(head);

      var dl = el('dl', 'bt-dl');
      var prov = providerLabel(s.provider);
      if (prov) addDetailRow(dl, 'Provider', prov);
      addDetailRow(dl, 'Status', s.status);

      var timeEl = el('time', null, formatTime(s.startedAt));
      if (s.startedAt) timeEl.setAttribute('datetime', s.startedAt);
      addDetailRow(dl, 'Started', timeEl);

      addDetailRow(dl, 'Duration', formatDuration(s.durationMs));
      addDetailRow(dl, 'Commit', s.commitSha ? el('span', 'bt-hex', s.commitSha) : 'No commit');
      addDetailRow(dl, 'Receipt', s.receiptSha ? el('span', 'bt-hex', s.receiptSha) : 'No receipt digest on this span');
      frag.appendChild(dl);

      var findingsWrap = el('div', 'bt-detail-findings');
      var spanFindings = (s.findingIds || []).map(function (id) { return findingById[id]; }).filter(Boolean);
      findingsWrap.appendChild(el('h3', null, spanFindings.length ? ('Findings (' + spanFindings.length + ')') : 'Findings'));

      if (!spanFindings.length) {
        findingsWrap.appendChild(el('p', 'bt-empty', 'No findings on this span.'));
      } else {
        var ul = el('ul', 'bt-detail-flist');
        spanFindings.forEach(function (f) {
          var item = el('li');
          var top = el('div', 'bt-finding-main');
          top.appendChild(el('span', f.severity === 'must-fix' ? 'bt-sev is-must' : 'bt-sev', f.severity));
          top.appendChild(el('span', 'bt-fid', f.id));
          top.appendChild(renderFixNode(f));
          item.appendChild(top);
          item.appendChild(renderReverify(f));
          if (f.fromSpan && f.fromSpan !== s.id && spanById[f.fromSpan]) {
            var jump = el('button', 'bt-jump', 'Select ' + roleLabel(spanById[f.fromSpan].role) + ' span');
            jump.type = 'button';
            jump.addEventListener('click', function () {
              selectSpan(f.fromSpan, { scrollToRow: true, focusRow: true });
            });
            item.appendChild(jump);
          }
          ul.appendChild(item);
        });
        findingsWrap.appendChild(ul);
      }

      frag.appendChild(findingsWrap);
      detailEl.replaceChildren(frag);
    }

    function renderAllFindings() {
      var title = document.getElementById('bt-findings-title');
      if (title) title.textContent = 'Findings (' + findings.length + ')';
      var frag = document.createDocumentFragment();
      findings.forEach(function (f) {
        var li = el('li', f.fixedByCommit === null ? 'bt-finding-item is-open' : 'bt-finding-item');
        var main = el('div', 'bt-finding-main');
        main.appendChild(el('span', f.severity === 'must-fix' ? 'bt-sev is-must' : 'bt-sev', f.severity));
        main.appendChild(el('span', 'bt-fid', f.id));
        main.appendChild(renderFixNode(f));
        li.appendChild(main);
        li.appendChild(renderReverify(f));

        if (f.fromSpan && spanById[f.fromSpan]) {
          var fromRole = roleLabel(spanById[f.fromSpan].role);
          var btn = el('button', 'bt-jump', 'Select ' + fromRole + ' span');
          btn.type = 'button';
          btn.setAttribute('data-from-span', f.fromSpan);
          btn.setAttribute('aria-label', 'Select ' + fromRole + ' span for finding ' + f.id);
          btn.addEventListener('click', function () {
            selectSpan(f.fromSpan, { scrollToRow: true });
          });
          li.appendChild(btn);
        }

        frag.appendChild(li);
      });
      findingsListEl.replaceChildren(frag);
      findingsSec.hidden = false;
    }

    filterBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        activeFilter = btn.getAttribute('data-filter') || 'all';
        renderFilterButtons();
        var rows = visibleSpans();
        if (!rows.some(function (s) { return s.id === selectedId; })) {
          selectedId = rows[0] ? rows[0].id : null;
        }
        renderList();
        renderDetail();
        if (selectedId) revealRow(selectedId);
      });
    });

    renderFilterButtons();
    renderList();
    renderDetail();
    renderAllFindings();
    if (selectedId) revealRow(selectedId);
  }

  fetch('/lab/build-trace.json')
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    })
    .then(init)
    .catch(showLoadError);
})();
