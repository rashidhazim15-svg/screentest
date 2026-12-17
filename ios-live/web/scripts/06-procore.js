/* r101 system-bar colour — extracted verbatim (r102 split).
   r122: quick privacy lock cover removed by request — the chat simply stays
   as it was when the app is backgrounded and reopened. */

/* r101 — system-bar colour follows the chat.
   Plain script by design: independent of the app bundle above. */
(function () {
  try {
    var meta = document.querySelector('meta[name="theme-color"]');
    var cb = document.getElementById('chatBox');
    if (meta && cb) {
      var paint = function () {
        var stage = cb.classList.contains('match') || cb.classList.contains('cinema');
        var open = cb.classList.contains('open');
        var c = stage ? '#000000' : (open ? '#07080b' : '#3C4A34');
        if (meta.getAttribute('content') !== c) meta.setAttribute('content', c);
      };
      paint();
      new MutationObserver(paint).observe(cb, { attributes: true, attributeFilter: ['class'] });
    }
  } catch (e) {}
})();
