/* Motion/glass layer — extracted verbatim (r102 split). */

/* ══════════════════════════════════════════════════════════════════════
   LIQUID MOTION — site-wide micro-interactions (r55)
   Works with the global CSS sweep: every movement is a WAAPI animation on
   transform / opacity / scale / translate, so it stays on the GPU and never
   triggers layout. Hover only runs on precise pointers.
   Public knobs:   LX.set({ press, lift, dur, reveal, glass })
   Public helpers: LX.toast(text) · LX.ok(el) · LX.err(el) · LX.reveal(el)
   ══════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var doc = document;
  var root = doc.documentElement;
  var RM = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var bootT = Date.now();
  var reduce = function () { return !!(RM && RM.matches) || (Date.now() - bootT < 1500); };
  var fine = window.matchMedia ? window.matchMedia('(pointer: fine)').matches : false;
  var cfg = { press: 0.965, lift: -1, dur: 170, reveal: 12 };

  function cssNum(name, fallback) {
    try {
      var v = parseFloat(getComputedStyle(root).getPropertyValue(name));
      return isNaN(v) ? fallback : v;
    } catch (e) { return fallback; }
  }
  function syncCfg() {
    cfg.press = cssNum('--lx-press', cfg.press);
    cfg.lift = cssNum('--lx-lift', cfg.lift);
    cfg.dur = cssNum('--lx-dur', cfg.dur);
    cfg.reveal = cssNum('--lx-reveal', cfg.reveal);
  }
  syncCfg();

  function ms(scale, min) { return Math.max(min || 1, Math.round(cfg.dur * scale)); }
  function anim(el, frames, opts) {
    if (!el || typeof el.animate !== 'function') return null;
    try { return el.animate(frames, opts); } catch (e) { return null; }
  }
  /* Reverse, then release the fill once it is back at the base state so a
     page full of hovered buttons never keeps hundreds of finished
     animations alive on the compositor. */
  function settle(a) {
    if (!a) return;
    try {
      a.reverse();
      a.finished.then(function () {
        try { a.cancel(); } catch (e) {}
      }).catch(function () {});
    } catch (e) { try { a.cancel(); } catch (e2) {} }
  }

  /* ── press / hover / ripple ─────────────────────────────────────────── */
  var PRESS = 'button, .gm-tile, .rp-btns button, [role="button"], [data-lx-press], [data-lx-hover]';
  var SKIP = '#capShell, #capsuleDock *, #gameScreen *, #drawScreen *, #unoScreen *, #lgScreen *, #poolModesModal *, #fxMenu *, #messagesList *, video, iframe, canvas, input, textarea, select, [contenteditable="true"], [data-lx-no]';
  var states = new WeakMap();
  var lastDown = null;

  function st(el) {
    var s = states.get(el);
    if (!s) { s = { down: false, over: false, press: null, hover: null }; states.set(el, s); }
    return s;
  }
  function usable(el) {
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    if (el.closest(SKIP)) return false;
    return true;
  }
  function press(el, on) {
    var s = st(el);
    if (on === s.down) return;
    s.down = on;
    if (on) {
      if (reduce()) return;
      s.press = anim(el, [
        { scale: '1' },
        { scale: String(cfg.press) }
      ], { duration: ms(0.55, 70), easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });
    } else if (s.press) {
      settle(s.press);
      s.press = null;
    }
  }
  function hover(el, on) {
    if (!fine || reduce()) return;
    var s = st(el);
    if (on === s.over) return;
    s.over = on;
    if (on) {
      s.hover = anim(el, [
        { translate: '0 0' },
        { translate: '0 ' + cfg.lift + 'px' }
      ], { duration: ms(1, 90), easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'forwards' });
    } else if (s.hover) {
      settle(s.hover);
      s.hover = null;
    }
  }
  function ripple(el, x, y) {
    if (reduce() || !el.hasAttribute('data-lx-ripple')) return;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    var size = Math.max(r.width, r.height) * 1.8;
    var d = doc.createElement('span');
    d.className = 'lx-ripple';
    d.style.width = d.style.height = size + 'px';
    d.style.left = (x - r.left - size / 2) + 'px';
    d.style.top = (y - r.top - size / 2) + 'px';
    el.appendChild(d);
    var a = anim(d, [
      { transform: 'scale(.2)', opacity: 0.5 },
      { transform: 'scale(1)', opacity: 0 }
    ], { duration: ms(3.1, 320), easing: 'cubic-bezier(.2,.7,.3,1)' });
    var kill = function () { try { d.remove(); } catch (e) {} };
    if (a) { a.onfinish = kill; a.oncancel = kill; } else { setTimeout(kill, 0); }
  }

  doc.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var el = e.target && e.target.closest ? e.target.closest(PRESS) : null;
    if (!usable(el)) return;
    lastDown = el;
    press(el, true);
    var r = el.getBoundingClientRect();
    var x = e.clientX || (r.left + r.width / 2);
    var y = e.clientY || (r.top + r.height / 2);
    ripple(el, x, y);
  }, { passive: true });

  function endPress() {
    if (!lastDown) return;
    var el = lastDown;
    lastDown = null;
    press(el, false);
  }
  window.addEventListener('pointerup', endPress, { passive: true });
  window.addEventListener('pointercancel', endPress, { passive: true });
  window.addEventListener('blur', endPress);

  doc.addEventListener('pointerover', function (e) {
    if (!fine) return;
    var el = e.target && e.target.closest ? e.target.closest(PRESS) : null;
    if (!usable(el)) return;
    if (el.contains(e.relatedTarget)) return;
    hover(el, true);
  }, { passive: true });
  doc.addEventListener('pointerout', function (e) {
    if (!fine) return;
    var el = e.target && e.target.closest ? e.target.closest(PRESS) : null;
    if (!usable(el)) return;
    if (el.contains(e.relatedTarget)) return;
    hover(el, false);
  }, { passive: true });

  /* ── Evil Shrimp switch: spring check-tick driven by the input state ── */
  var tickAnims = new Map();
  doc.addEventListener('change', function (e) {
    var t = e.target;
    var lbl = (t && t.closest) ? (t.closest('label.cs-switch') || t) : t;
    if (!lbl || !lbl.classList || !lbl.classList.contains('cs-switch')) return;
    var pill = lbl.querySelector('span');
    var tick = pill ? pill.querySelector('.cs-tick') : null;
    if (!tick) return;
    var prev = tickAnims.get(tick);
    if (prev) { try { prev.cancel(); } catch (err) {} tickAnims.delete(tick); }
    if (reduce()) return;
    var a = anim(tick, [
      { opacity: 0, transform: 'translate(-50%, -50%) rotate(-45deg) scale(0)' },
      { opacity: 1, transform: 'translate(-50%, -50%) rotate(-45deg) scale(1)' }
    ], { duration: ms(2.8, 240), easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'forwards' });
    if (t.checked) { try { a.play(); } catch (err) {} }
    else { try { a.reverse(); } catch (err) {} }
    tickAnims.set(tick, a);
  });

  /* ── entrances / reveals ────────────────────────────────────────────── */
  function reveal(el, opts) {
    if (!el || reduce()) return null;
    var o = opts || {};
    var frames;
    if (o.fade) {
      frames = [{ opacity: 0 }, { opacity: 1 }];
    } else {
      var y = o.y == null ? cfg.reveal : o.y;
      var sc = o.scale == null ? 0.985 : o.scale;
      frames = [
        { opacity: 0, transform: 'translateY(' + y + 'px) scale(' + sc + ')' },
        { opacity: 1, transform: 'translateY(0px) scale(1)' }
      ];
    }
    return anim(el, frames, {
      duration: o.dur || ms(1.8, 220),
      delay: o.delay || 0,
      easing: 'cubic-bezier(.2,.9,.3,1.16)',
      fill: 'backwards'
    });
  }
  function revealList(list, step, y) {
    if (reduce()) return;
    var i = 0;
    Array.prototype.forEach.call(list, function (el) {
      if (!el || typeof el.animate !== 'function') return;
      reveal(el, { y: y == null ? 8 : y, dur: ms(1.5, 200), delay: Math.min(i * (step == null ? ms(0.15, 18) : step), 180) });
      i++;
    });
  }

  var OPEN = {
    rolePick: function (el) {
      reveal(el.querySelector('.rp-card'), { y: 16 });
      revealList(el.querySelectorAll('.rp-btns button'), 55, 8);
    },
    chatMenu: function (el) { revealList(el.children, 22, 6); },
    musModal: function (el) { reveal(el.querySelector('.gm-card'), { y: 14 }); },
    cinemaModal: function (el) { reveal(el.querySelector('.gm-card'), { y: 14 }); },
    allMediaModal: function (el) {
      reveal(el.querySelector('.gm-card'), { y: 14 });
      revealList(el.querySelectorAll('.media-grid > *'), 18, 6);
    },
    imgViewer: function (el) { var im = el.querySelector('img'); if (im) reveal(im, { y: 0, scale: 0.94 }); },
    avaViewer: function (el) { var s = el.querySelector('.av-stage'); if (s) reveal(s, { y: 0, scale: 0.9 }); },
    chatSettings: function (el) {
      reveal(el.querySelector('.cs-head'), { y: -8, dur: ms(1.5, 200) });
      revealList(el.querySelectorAll('.cs-body > *'), 24, 10);
    },
    devPanel: function (el) { reveal(el.querySelector('.dv-head'), { y: -6, dur: ms(1.5, 200) }); },
    chatBox: function (el) {
      if (el.classList.contains('match') || el.classList.contains('cinema')) return;
      reveal(el, { fade: true, dur: ms(1.4, 180) });
      var h = doc.getElementById('chatHeader');
      var l = doc.getElementById('messagesList');
      var c = doc.getElementById('chatComposer');
      if (h) reveal(h, { y: -8, dur: ms(1.6, 220), delay: 30 });
      if (l) reveal(l, { y: 12, dur: ms(1.8, 240), delay: 50 });
      if (c) reveal(c, { y: 14, dur: ms(1.8, 240), delay: 70 });
    }
  };
  var CLOSE = {
    chatBox: function () {
      var w = doc.querySelector('.wrap');
      if (w) reveal(w, { y: 8, dur: ms(1.6, 220) });
    }
  };

  var seen = new WeakMap();
  var modalObs = new MutationObserver(function (muts) {
    for (var i = 0; i < muts.length; i++) {
      var el = muts[i].target;
      if (!el || !el.id) continue;
      var open = el.classList && el.classList.contains('open');
      var was = seen.get(el);
      if (open && !was) {
        seen.set(el, true);
        (function (id, node) {
          requestAnimationFrame(function () {
            try { if (OPEN[id]) OPEN[id](node); } catch (e) {}
          });
        })(el.id, el);
      } else if (!open && was) {
        seen.set(el, false);
        try { if (CLOSE[el.id]) CLOSE[el.id](el); } catch (e) {}
      }
    }
  });
  Object.keys(OPEN).forEach(function (id) {
    var el = doc.getElementById(id);
    if (el) modalObs.observe(el, { attributes: true, attributeFilter: ['class'] });
  });

  /* ── scroll-aware reveal for the landing page ───────────────────────── */
  var io = null;
  function startReveals() {
    if (io || reduce() || !('IntersectionObserver' in window)) return;
    var els = doc.querySelectorAll('.hero, .legend, .week-switcher, .section-title, .day-card, .chip-card, .harm-card, .need-card');
    if (!els.length) return;
    io = new IntersectionObserver(function (entries) {
      var batch = [];
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].isIntersecting) {
          io.unobserve(entries[i].target);
          batch.push(entries[i].target);
        }
      }
      batch.sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });
      batch.forEach(function (el, i) {
        reveal(el, { y: 22, scale: 0.99, dur: ms(2.4, 300), delay: Math.min(i * 45, 180) });
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    Array.prototype.forEach.call(els, function (el) { io.observe(el); });
  }

  /* ── scroll-aware chat header ───────────────────────────────────────── */
  (function () {
    var list = doc.getElementById('messagesList');
    var head = doc.getElementById('chatHeader');
    var box = doc.getElementById('chatBox');
    if (!list || !head || !box) return;
    var raf = 0;
    function upd() {
      raf = 0;
      if (box.classList.contains('match') || box.classList.contains('cinema')) {
        head.classList.remove('lx-scrolled');
        return;
      }
      head.classList.toggle('lx-scrolled', list.scrollTop > 6);
    }
    list.addEventListener('scroll', function () {
      if (!raf) raf = requestAnimationFrame(upd);
    }, { passive: true });
    upd();
  })();

  /* ── slow liquid drift for the hero, paused when hidden ─────────────── */
  var drift = [];
  function syncDrift() {
    var paused = doc.hidden || root.classList.contains('chat-open');
    drift.forEach(function (a) { try { paused ? a.pause() : a.play(); } catch (e) {} });
  }
  function startDrift() {
    if (reduce() || drift.length) return;
    var blobs = doc.querySelectorAll('.hero .blob');
    Array.prototype.forEach.call(blobs, function (el, i) {
      var a = anim(el, [
        { translate: '0 0' },
        { translate: '0 -12px' },
        { translate: '0 0' }
      ], { duration: 10000 + i * 1800, iterations: Infinity, easing: 'ease-in-out' });
      if (a) drift.push(a);
    });
    syncDrift();
  }
  doc.addEventListener('visibilitychange', syncDrift);
  if (RM && RM.addEventListener) {
    RM.addEventListener('change', function () {
      if (reduce()) drift.forEach(function (a) { try { a.pause(); } catch (e) {} });
      else syncDrift();
    });
  }

  /* ── copy confirmation + success / error helpers ────────────────────── */
  var toast = null, toastT = 0;
  function lxToast(text) {
    if (!text) return;
    if (!toast) {
      toast = doc.createElement('div');
      toast.id = 'lxToast';
      toast.setAttribute('role', 'status');
      (doc.body || doc.documentElement).appendChild(toast);
    }
    toast.textContent = text;
    anim(toast, [
      { opacity: 0, translate: '0 8px' },
      { opacity: 1, translate: '0 0' }
    ], { duration: reduce() ? 0 : ms(1.3, 140), easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'forwards' });
    clearTimeout(toastT);
    toastT = setTimeout(function () {
      var a = anim(toast, [
        { opacity: 1, translate: '0 0' },
        { opacity: 0, translate: '0 6px' }
      ], { duration: reduce() ? 0 : ms(1.2, 140), easing: 'ease-in', fill: 'forwards' });
      if (a && a.finished) a.finished.then(function () { if (toast) toast.textContent = ''; }).catch(function () {});
    }, 1600);
  }
  try {
    var clip = navigator.clipboard;
    if (clip && typeof clip.writeText === 'function') {
      var origWrite = clip.writeText.bind(clip);
      clip.writeText = function (text) {
        var p = origWrite(text);
        if (p && p.then) p.then(function () { lxToast('تم النسخ'); }, function () {});
        else lxToast('تم النسخ');
        return p;
      };
    }
  } catch (e) {}

  window.LX = {
    config: cfg,
    set: function (o) {
      if (!o) return cfg;
      if (o.press != null) root.style.setProperty('--lx-press', String(o.press));
      if (o.lift != null) root.style.setProperty('--lx-lift', o.lift + 'px');
      if (o.dur != null) root.style.setProperty('--lx-dur', o.dur + 'ms');
      if (o.reveal != null) root.style.setProperty('--lx-reveal', o.reveal + 'px');
      if (o.glass != null) root.style.setProperty('--lx-glass-a', String(o.glass));
      syncCfg();
      return cfg;
    },
    reveal: reveal,
    toast: lxToast,
    ok: function (el) {
      if (!el || reduce()) return;
      anim(el, [{ scale: '1' }, { scale: '1.06' }, { scale: '1' }], { duration: ms(1.5, 200), easing: 'cubic-bezier(.2,.9,.3,1)' });
    },
    err: function (el) {
      if (!el || reduce()) return;
      anim(el, [
        { translate: '0 0' },
        { translate: '-4px 0' },
        { translate: '4px 0' },
        { translate: '-3px 0' },
        { translate: '2px 0' },
        { translate: '0 0' }
      ], { duration: ms(1.9, 240), easing: 'ease-out' });
    }
  };

  /* ── decorate + boot ────────────────────────────────────────────────── */
  function decorate() {
    ['.gm-card', '.rp-card', '.gm-tile', '#chatSend', '.week-btn'].forEach(function (sel) {
      Array.prototype.forEach.call(doc.querySelectorAll(sel), function (el) { el.classList.add('lx-glass'); });
    });
    ['#chatSend', '.gm-tile', '.rp-btns button', '.week-btn'].forEach(function (sel) {
      Array.prototype.forEach.call(doc.querySelectorAll(sel), function (el) { el.setAttribute('data-lx-ripple', ''); });
    });
  }

  /* Heavy Warthog delete-button hover fan — from Uiverse.io by nathAd17 - https://uiverse.io/nathAd17/heavy-warthog-57 (MIT License, Copyright (c) nathAd17 (nathan ady)) */
  (function hwBtnFan() {
    var btns = doc.querySelectorAll('.hw-btn');
    Array.prototype.forEach.call(btns, function (btn) {
      var fill = btn.querySelector('.hw-fill');
      var arrow = btn.querySelector('.hw-arrow');
      if (!fill || !arrow) return;
      var aFill = null, aArr = null;
      function fan(on) {
        if (reduce()) return;
        if (on) {
          if (!aFill) aFill = anim(fill, [
            { transform: 'scale(0)', opacity: 0 },
            { transform: 'scale(1)', opacity: 1 }
          ], { duration: 650, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
          if (!aArr) aArr = anim(arrow, [
            { transform: 'rotate(45deg)' },
            { transform: 'rotate(90deg)' }
          ], { duration: 320, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'forwards' });
          try { if (aFill) { aFill.play(); } } catch (e) {}
          try { if (aArr) { aArr.play(); } } catch (e) {}
        } else {
          if (aFill && aFill.playState === 'running') { try { aFill.reverse(); } catch (e) {} }
          if (aArr && aArr.playState === 'running') { try { aArr.reverse(); } catch (e) {} }
        }
      }
      btn.addEventListener('pointerover', function (e) { if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return; fan(true); }, { passive: true });
      btn.addEventListener('pointerout', function (e) { if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return; fan(false); }, { passive: true });
    });
  })();

  var cloudAnims = null, cloudHost = null;
  function cloudStop() {
    if (cloudAnims) { try { cloudAnims.forEach(function (a) { if (a) a.cancel(); }); } catch (e) {} cloudAnims = null; }
    if (cloudHost && cloudHost.parentNode) { try { cloudHost.parentNode.removeChild(cloudHost); } catch (e) {} cloudHost = null; }
  }
  function mountCloud() {
    cloudStop();
    /* cloud loading logo removed — upload busy state is silent on the chat surface */
  }
  (function busyRing() {
    var btn = doc.getElementById('attachBtn');
    if (!btn) return;
    var ring = null;
    function sync() {
      var on = btn.classList.contains('busy');
      if (on && !ring && !reduce()) {
        ring = doc.createElement('span');
        ring.className = 'lx-spin';
        btn.appendChild(ring);
        ring._a = anim(ring, [
          { transform: 'rotate(0deg)' },
          { transform: 'rotate(360deg)' }
        ], { duration: 800, iterations: Infinity });
      } else if (!on && ring) {
        try { if (ring._a) ring._a.cancel(); } catch (e) {}
        try { ring.remove(); } catch (e) {}
        ring = null;
      }
      if (on) mountCloud(); else cloudStop();
    }
    new MutationObserver(sync).observe(btn, { attributes: true, attributeFilter: ['class'] });
    sync();
  })();

    function boot() {
    decorate();
    startReveals();
    startDrift();
    var box = doc.getElementById('chatBox');
    if (box && box.classList.contains('open')) {
      seen.set(box, true);
      try { OPEN.chatBox(box); } catch (e) {}
    }
    Object.keys(OPEN).forEach(function (id) {
      var el = doc.getElementById(id);
      if (el && id !== 'chatBox' && el.classList.contains('open')) {
        seen.set(el, true);
        try { OPEN[id](el); } catch (e) {}
      }
    });
  }

  /* Keep the landing reveal in sync when the chat overlay opens/closes. */
  var chatWasOpen = root.classList.contains('chat-open');
  new MutationObserver(function () {
    var now = root.classList.contains('chat-open');
    if (now === chatWasOpen) return;
    chatWasOpen = now;
    syncDrift();
    if (!now) startReveals();
  }).observe(root, { attributes: true, attributeFilter: ['class'] });

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot);
  } else {
    requestAnimationFrame(boot);
  }
})();
