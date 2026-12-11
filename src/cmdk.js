/* Ctrl K / Cmd K: jump to any page, section, file, or action on kellyseale.com.
   build.mjs writes dist/cmdk.js as `var KS_CMDS = [...]` (generated from the same data as the pages) followed by this file.
   /cmdk-boot.js loads it on the first Ctrl K or button press, so it costs nothing on first load.
   A native <dialog> gives the focus trap, Escape, inert page, and focus return. The input is an ARIA 1.2 combobox. */
(function () {
  'use strict';
  if (window.ksCmdk) return;
  var CMDS = window.KS_CMDS || [];
  var d = document, root = d.documentElement;
  var css = '' +
    '.ks-cmdk{border:1px solid var(--line-strong);border-radius:12px;padding:0;width:min(600px,calc(100vw - 24px));max-height:min(560px,calc(100vh - 48px));margin:10vh auto auto;background:var(--surface);color:var(--ink);box-shadow:0 24px 64px rgba(0,0,0,.45);overflow:hidden;font:inherit}' +
    '.ks-cmdk[open]{display:flex;flex-direction:column}' +
    '.ks-cmdk::backdrop{background:rgba(0,0,0,.55)}' +
    '.ks-cmdk-in{display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--line)}' +
    '.ks-cmdk-in svg{width:18px;height:18px;flex:none;color:var(--ink-2)}' +
    '.ks-cmdk input{flex:1;min-width:0;min-height:56px;border:0;background:transparent;color:var(--ink);font:inherit;font-size:17px;outline:none}' +
    '.ks-cmdk input::placeholder{color:var(--ink-3)}' +
    '.ks-cmdk-in:focus-within{box-shadow:inset 0 -2px 0 var(--accent)}' +
    '.ks-cmdk-x{display:none;flex:none;min-height:44px;padding:0 12px;border:1px solid var(--line-strong);border-radius:6px;background:none;color:var(--ink);font:inherit;font-size:15px;font-weight:600;cursor:pointer}' +
    '.ks-cmdk ul{list-style:none;margin:0;padding:8px;overflow-y:auto;flex:1;overscroll-behavior:contain}' +
    '.ks-cmdk li{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:44px;padding:8px 12px;border-left:2px solid transparent;border-radius:0 8px 8px 0;cursor:pointer;font-size:15px;line-height:1.35}' +
    '.ks-cmdk li .k{color:var(--ink-2);font-size:13px;flex:none}' +
    '.ks-cmdk li[aria-selected="true"]{background:var(--well);border-left-color:var(--accent)}' +
    '.ks-cmdk .ks-cmdk-none{padding:20px 12px;color:var(--ink-2);font-size:15px}' +
    '.ks-cmdk-foot{display:flex;gap:16px;flex-wrap:wrap;padding:10px 16px;border-top:1px solid var(--line);color:var(--ink-2);font-size:13px}' +
    '.ks-cmdk kbd{font:inherit;border:1px solid var(--line-strong);border-radius:4px;padding:0 5px;color:var(--ink)}' +
    '.ks-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:50;background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:8px;font-size:15px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,.3)}' +
    '.ks-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}' +
    '@media (max-width:640px){.ks-cmdk{margin-top:12px;max-height:calc(100vh - 24px)}.ks-cmdk-foot{display:none}.ks-cmdk-x{display:inline-flex;align-items:center}}';
  var style = d.createElement('style'); style.setAttribute('data-ks-cmdk', ''); style.textContent = css; d.head.appendChild(style);

  var dlg = d.createElement('dialog');
  dlg.className = 'ks-cmdk';
  dlg.setAttribute('aria-label', 'Jump to');
  dlg.innerHTML =
    '<div class="ks-cmdk-in"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>' +
    '<input type="text" role="combobox" aria-expanded="true" aria-controls="ks-cmdk-list" aria-autocomplete="list" aria-label="Jump to a page, file, or action" placeholder="Jump to a page, file, or action" autocomplete="off" spellcheck="false"><button type="button" class="ks-cmdk-x">Close</button></div>' +
    '<ul id="ks-cmdk-list" role="listbox" aria-label="Results"></ul>' +
    '<div class="ks-cmdk-foot" aria-hidden="true"><span><kbd>Up</kbd> <kbd>Down</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span><kbd>Esc</kbd> to close</span></div>';
  d.body.appendChild(dlg);
  var live = d.createElement('p'); live.className = 'ks-sr'; live.setAttribute('role', 'status'); d.body.appendChild(live);
  var input = dlg.querySelector('input'), list = dlg.querySelector('ul');
  dlg.querySelector('.ks-cmdk-x').addEventListener('click', function () { dlg.close(); });
  var shown = [], sel = 0;

  function norm(s) { return String(s).toLowerCase(); }
  function filter(q) {
    q = norm(q).trim();
    if (!q) return CMDS.slice();
    var words = q.split(/\s+/);
    return CMDS.map(function (c, i) {
      var hay = norm(c.label + ' ' + c.kind + ' ' + (c.keys || ''));
      if (!words.every(function (w) { return hay.indexOf(w) !== -1; })) return null;
      var l = norm(c.label), score = l.indexOf(q) === 0 ? 0 : l.indexOf(q) !== -1 ? 1 : 2;
      return { c: c, s: score, i: i };
    }).filter(Boolean).sort(function (a, b) { return a.s - b.s || a.i - b.i; }).map(function (x) { return x.c; });
  }
  function render() {
    shown = filter(input.value);
    if (sel >= shown.length) sel = 0;
    list.innerHTML = '';
    if (!shown.length) {
      var none = d.createElement('li'); none.className = 'ks-cmdk-none'; none.setAttribute('role', 'presentation');
      none.textContent = 'No match. Try "work", "email", or "llms".';
      list.appendChild(none); input.removeAttribute('aria-activedescendant'); return;
    }
    shown.forEach(function (c, i) {
      var li = d.createElement('li');
      li.id = 'ks-cmdk-o' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === sel));
      var a = d.createElement('span'); a.textContent = c.label;
      var k = d.createElement('span'); k.className = 'k'; k.textContent = c.kind;
      li.appendChild(a); li.appendChild(k);
      li.addEventListener('mousedown', function (e) { e.preventDefault(); });
      li.addEventListener('click', function () { sel = i; run(c); });
      li.addEventListener('mousemove', function () { if (sel !== i) { sel = i; mark(); } });
      list.appendChild(li);
    });
    mark();
  }
  function mark() {
    Array.prototype.forEach.call(list.children, function (li, i) { if (li.getAttribute('role') === 'option') li.setAttribute('aria-selected', String(i === sel)); });
    var cur = d.getElementById('ks-cmdk-o' + sel);
    if (cur) { input.setAttribute('aria-activedescendant', cur.id); cur.scrollIntoView({ block: 'nearest' }); }
  }
  function say(t) {
    live.textContent = ''; setTimeout(function () { live.textContent = t; }, 30);
    var old = d.querySelector('.ks-toast'); if (old) old.remove();
    var toast = d.createElement('p'); toast.className = 'ks-toast'; toast.setAttribute('aria-hidden', 'true'); toast.textContent = t;
    d.body.appendChild(toast); setTimeout(function () { toast.remove(); }, 2200);
  }
  function setTheme() {
    var next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    // Prefer the page's own control so its labels and state stay in step.
    var own = d.querySelector('.pill.mode button[data-t="' + next + '"]') || d.querySelector('[data-mode]');
    if (own) own.click();
    else { root.setAttribute('data-theme', next); try { localStorage.setItem('ks-theme', next); } catch (e) { /* storage blocked */ } }
    say((next === 'light' ? 'Light' : 'Dark') + ' mode');
  }
  function copy(text, done) {
    var ok = function () { say(done); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(ok, function () { say('Copy failed. The address is ' + text); });
    else say('The address is ' + text);
  }
  function run(c) {
    dlg.close();
    if (c.act === 'theme') return setTheme();
    if (c.act === 'copy') return copy(c.text, c.done || 'Copied');
    if (!c.href) return;
    if (/^https?:/.test(c.href)) {
      // A real link click: one navigation, new tab, no opener. (window.open with noopener returns null even on success.)
      var a = d.createElement('a'); a.href = c.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; d.body.appendChild(a); a.click(); a.remove(); return;
    }
    var here = location.pathname, hash = c.href.indexOf('#');
    if (hash !== -1 && c.href.slice(0, hash) === here) {
      var t = d.getElementById(c.href.slice(hash + 1));
      if (t) { history.pushState(null, '', c.href.slice(hash)); t.scrollIntoView({ block: 'start' }); if (!t.hasAttribute('tabindex')) t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); return; }
    }
    location.href = c.href;
  }
  input.addEventListener('input', function () { sel = 0; render(); });
  input.addEventListener('keydown', function (e) {
    var n = shown.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); sel = (sel + 1) % n; mark(); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); sel = (sel - 1 + n) % n; mark(); }
    else if (e.key === 'Home' && n && e.ctrlKey) { e.preventDefault(); sel = 0; mark(); }
    else if (e.key === 'End' && n && e.ctrlKey) { e.preventDefault(); sel = n - 1; mark(); }
    else if (e.key === 'Enter' && n) { e.preventDefault(); run(shown[sel]); }
  });
  // A click on the backdrop (outside the box) closes it.
  dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close(); });

  window.ksCmdk = {
    open: function () {
      if (dlg.open) { input.focus(); return; }
      input.value = ''; sel = 0; render();
      dlg.showModal(); input.focus();
    },
    commands: CMDS,
  };
})();
