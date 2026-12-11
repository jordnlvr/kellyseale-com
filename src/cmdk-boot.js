/* Loads /cmdk.js on the first Ctrl K, Cmd K, or [data-cmdk] press, then opens it. Nothing else loads until then. */
(function () {
  var waiting = null;
  function open() {
    if (window.ksCmdk) return window.ksCmdk.open();
    if (waiting) return;
    waiting = document.createElement('script');
    waiting.src = '/cmdk.js';
    waiting.onload = function () { window.ksCmdk.open(); };
    waiting.onerror = function () { waiting.remove(); waiting = null; };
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
