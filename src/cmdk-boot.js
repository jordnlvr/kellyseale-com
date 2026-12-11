/* Loads /cmdk.js on the first Ctrl K, Cmd K, or [data-cmdk] press, then opens it. Nothing else loads until then.
   If the file fails to load or to start, the pending state clears and a short message says to try again. */
(function () {
  var waiting = null;
  function fail() {
    if (waiting) { waiting.remove(); waiting = null; }
    // Drop a broken instance so the next press loads a fresh copy.
    try { delete window.ksCmdk; } catch (e) { window.ksCmdk = undefined; }
    Array.prototype.forEach.call(document.querySelectorAll('dialog.ks-cmdk, style[data-ks-cmdk]'), function (n) { n.remove(); });
    var old = document.querySelector('.ks-boot-msg'); if (old) old.remove();
    var p = document.createElement('p');
    p.className = 'ks-boot-msg'; p.setAttribute('role', 'alert');
    p.textContent = 'Jump to did not load. Try again.';
    p.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:50;margin:0;background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:8px;font:600 15px/1.3 sans-serif';
    document.body.appendChild(p);
    setTimeout(function () { p.remove(); }, 4000);
  }
  function open() {
    if (window.ksCmdk) { try { return window.ksCmdk.open(); } catch (e) { return fail(); } }
    if (waiting) return;
    waiting = document.createElement('script');
    waiting.src = '/cmdk.js';
    waiting.onload = function () {
      if (!window.ksCmdk) return fail();
      waiting = null;
      try { window.ksCmdk.open(); } catch (e) { fail(); }
    };
    waiting.onerror = fail;
    document.head.appendChild(waiting);
  }
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); open(); }
  });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-cmdk]');
    if (b) { e.preventDefault(); open(); }
  });
})();
