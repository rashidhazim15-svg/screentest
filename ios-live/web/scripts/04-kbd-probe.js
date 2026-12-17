/* Installed-iOS keyboard probe — extracted verbatim (r102 split). */

/* Installed-iOS keyboard probe (hidden).
   Tap the version label five times to toggle it. It records the numbers the
   composer uses; the copy button always returns the lines captured while the
   keyboard was open, so pressing it after testing is safe even though the tap
   itself closes the keyboard. Does nothing on other platforms. */
(function () {
  try {
    var taps = 0, tapAt = 0, timer = 0, box = null, big = null, pre = null;
    var log = [], kbLog = [];
    function sample() {
      var b = document.getElementById('chatBox');
      if (!b) return '';
      var vv = window.visualViewport || { height: 0, offsetTop: 0 };
      var r = b.getBoundingClientRect();
      var c = document.getElementById('chatComposer');
      var cr = c ? c.getBoundingClientRect() : { bottom: 0 };
      var ae = document.activeElement;
      var ed = !!(ae && (/INPUT|TEXTAREA/.test(ae.tagName) || ae.isContentEditable));
      var sel = '#chatHeader,#chatComposer,#replyPreview,#pinBar,#scrollDownBtn,#chatClose,' +
        '#cinemaBtn,#gamesBtn,#chatSettings,#imgViewer,#devPanel,#musModal,#gamesModal';
      var live = [];
      var nodes = document.querySelectorAll(sel);
      for (var i = 0; i < nodes.length && live.length < 3; i++) {
        var e = nodes[i], s1 = getComputedStyle(e);
        if (s1.backdropFilter && s1.backdropFilter !== 'none') live.push((e.id || e.tagName) + ':' + s1.backdropFilter);
        var s2 = getComputedStyle(e, '::before');
        if (s2.backdropFilter && s2.backdropFilter !== 'none') live.push((e.id || e.tagName) + '::b:' + s2.backdropFilter);
      }
      return 'vvh=' + Math.round(vv.height) + ' off=' + Math.round(vv.offsetTop) +
        ' ih=' + Math.round(window.innerHeight) +
        ' boxB=' + Math.round(r.bottom) + ' compB=' + Math.round(cr.bottom) +
        ' kb=' + (b.style.getPropertyValue('--kb-h') || '0') +
        ' gV=' + (applyViewport.__gapVV || 0) + ' gI=' + (applyViewport.__gapIH || 0) +
        ' lk=' + (applyViewport.__kbRaw || 0) + ' fix=' + (b.__kbShellH || 0) + ' bTop=' + Math.round(r.top) +
        ' cls=' + (b.classList.contains('kb') ? 'kb' : '-') + ' ed=' + (ed ? 1 : 0) +
        ' ios=' + (document.documentElement.classList.contains('ios-glass') ? 1 : 0) +
        ' bf=' + (live.length ? live.join(' | ') : 'NONE');
    }
    function build() {
      box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:6px;right:6px;top:calc(env(safe-area-inset-top) + 4px);' +
        'z-index:2147483647;display:none;background:rgba(0,0,0,.9);color:#9dffa2;' +
        'font:11px/1.5 ui-monospace,Menlo,monospace;direction:ltr;text-align:left;' +
        'padding:7px 9px;border-radius:10px;border:1px solid rgba(255,255,255,.25);' +
        'pointer-events:none;max-height:46vh;overflow:hidden';
      big = document.createElement('div');
      big.style.cssText = 'font:700 12px/1.5 ui-monospace,Menlo,monospace;color:#fff;white-space:pre-wrap;' +
        'word-break:break-all;margin-bottom:3px';
      pre = document.createElement('div');
      pre.style.cssText = 'white-space:pre-wrap;word-break:break-all;opacity:.85';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'copy';
      btn.style.cssText = 'pointer-events:auto;margin-top:6px;padding:6px 16px;border-radius:8px;' +
        'border:1px solid #9dffa2;background:rgba(157,255,162,.12);color:#9dffa2;' +
        'font:700 12px ui-monospace,monospace';
      btn.onclick = function () {
        var txt = (kbLog.length ? kbLog : log).join('\n');
        try { navigator.clipboard.writeText(txt); btn.textContent = 'copied (' + (kbLog.length || log.length) + ')'; }
        catch (e) { btn.textContent = 'select text'; }
        setTimeout(function () { btn.textContent = 'copy'; }, 2000);
      };
      box.appendChild(big);
      box.appendChild(pre);
      box.appendChild(btn);
      document.body.appendChild(box);
    }
    function tick() {
      var s = sample();
      var open = /kb=([1-9]\d*)px/.test(s) || /cls=kb/.test(s);
      if (open) {
        kbLog.push(new Date().toISOString().slice(17, 23) + ' ' + s);
        if (kbLog.length > 24) kbLog.shift();
      }
      var last = kbLog.length ? kbLog[kbLog.length - 1].slice(7) : '';
      big.textContent = kbLog.length ? ('KBD> ' + last) : 'KBD> (closed) - open the keyboard, then copy';
      pre.textContent = s;
      log.push(new Date().toISOString().slice(17, 23) + ' ' + s);
      if (log.length > 40) log.shift();
    }
    function toggle() {
      if (!document.documentElement.classList.contains('ios-glass')) return;
      if (!box) build();
      var on = box.style.display !== 'block';
      box.style.display = on ? 'block' : 'none';
      clearInterval(timer);
      if (on) { log = []; kbLog = []; tick(); timer = setInterval(tick, 300); }
    }
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || t.id !== 'verTag') return;
      var now = Date.now();
      taps = (now - tapAt < 900) ? taps + 1 : 1;
      tapAt = now;
      if (taps >= 5) { taps = 0; toggle(); }
    }, true);
  } catch (e) {}
})();
