/* Maram app core (chat, watch, games, console bridge) — extracted verbatim from index.html (r102 split, order preserved). Delegated click handling is appended at the end of this file (r102). */

  const firebaseConfig = {
    // Firebase v8 requires databaseURL to be the database ROOT.
    // The "عدلو" node is applied by the db.ref() wrapper below instead.
    authDomain: "chatapp-e436f.firebaseapp.com",
    databaseURL: "https://chatapp-e436f-default-rtdb.firebaseio.com",
    projectId: "chatapp-e436f",
    storageBucket: "chatapp-e436f.firebasestorage.app"
    // If you enable Firebase Auth/Storage later, add the web apiKey,
    // messagingSenderId and appId from the new project's settings here.
  };

  firebase.initializeApp(firebaseConfig);
  const db = firebase.database();

  // Keep every existing db.ref(...) call working, but store everything under /عدلو.
  // Firebase's reserved ".info" paths must stay at the DATABASE ROOT — prefixing
  // them with a node makes them invalid and breaks connection/status listeners.
  const ROOT_NODE = 'عدلو';
  let fbConnected = false;
  const _rawDbRef = db.ref.bind(db);
  db.ref = function (path) {
    if (!path) return _rawDbRef(ROOT_NODE);
    const p = String(path);
    if (/^\.info(\/|$)/.test(p)) return _rawDbRef(p);
    return _rawDbRef(ROOT_NODE + '/' + p.replace(/^\/+/, ''));
  };

  /* Connection indicator must work even before the user picks a role / opens
     the chat. trackPresence() only runs after startChat(), so listen here too. */
  try {
    db.ref('.info/connected').on('value', (snap) => {
      fbConnected = snap.val() === true;
      try { updateStatusText(); } catch (e) {}
    });
  } catch (e) {}

  let myDevId = (function () {
    try {
      let v = localStorage.getItem("chat_devid");
      if (!v) { v = "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); localStorage.setItem("chat_devid", v); }
      return v;
    } catch (e) { return "d" + Math.random().toString(36).slice(2, 10); }
  })();
  let myRole = localStorage.getItem('chat_role') || '';
  let myName = myRole || '';
  /* A message belongs to THIS device when its sender device id matches, even if
     two phones accidentally picked the same role. Old messages without `dev`
     fall back to the role name. */
  function isMyMsg(m) {
    m = m || {};
    if (m.ai) return false;
    if (m.dev) return m.dev === myDevId;
    return m.user === myName;
  }
  let chatStarted = false;
  let replyingTo = null;
  let menuMsgId = null;
  const messages = {};
  let partnerData = null;
  let partnerTyping = false;
  let partnerRecording = false;
  let myRecRef = null;
  let isTyping = false, typingTimeout = null, myTypingRef = null;
  let watchState = 'closed';
  let watchVideoUrl = '';
  let loadedVideoId = '';
  let ytApiReady = false, ytApiFailed = false;
  let ytPlayer = null, ytPlayerReady = false;
  let suppressUntil = 0;
  let watchControl = null;
  let serverOffset = 0;
  let lastTick = null;
  const RTC_CONFIG = { iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
  ] };
  /* Two independent screen channels. The phone keeps the original
     `watch_together/screen` path byte-for-byte; a laptop/desktop uses its own
     `watch_together/screen_laptop` path, so one cannot block or replace the
     other. Viewing can follow either channel, chosen by whoever is sharing. */
  const IS_LAPTOP = (function () {
    try {
      const ua = navigator.userAgent || '';
      if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return false;
      return (navigator.maxTouchPoints || 0) === 0;
    } catch (e) { return false; }
  })();
  const SHARE_CH = IS_LAPTOP ? 'screen_laptop' : 'screen';
  const OTHER_CH = IS_LAPTOP ? 'screen' : 'screen_laptop';
  const shareRef = (path) => db.ref('watch_together/' + SHARE_CH + (path ? '/' + path : ''));
  const viewRef = (ch, path) => db.ref('watch_together/' + ch + (path ? '/' + path : ''));
  const infoByChannel = { screen: null, screen_laptop: null };
  let VIEW_CH = SHARE_CH;

  let screenShare = null;
  let screenStream = null, sharerReqRef = null, sharerPeers = {};
  /* r128 adaptive share quality (tiers driven by RTCStats; see tuneSender) */
  let shareTier = 0, shareKbps = 0, shareGoodN = 0, shareBadN = 0;
  let shareStarting = false, shareBeat = 0, shareTakeover = 0, mmRestarting = false;
  let viewerPc = null, viewSession = '', viewReqRef = null, viewConnRef = null;

  const $ = (id) => document.getElementById(id);

  const SETTINGS_KEY = 'chat_settings_v1';
  const DEFAULT_SETTINGS = { sound: false, streamMuted: true, notify: true, hideNotif: false, taps: 10, bio: false, accent: '#e91e63', font: 15, theme: 'auto' };
  const ACCENTS = ['#e91e63', '#e53935', '#f4511e', '#8e24aa', '#5e35b1', '#00897b', '#2e7d32', '#37474f'];

  function loadSettings() {
    let st = Object.assign({}, DEFAULT_SETTINGS);
    try { Object.assign(st, JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch (e) {}
    st.sound = !!st.sound;
    st.streamMuted = st.streamMuted !== false;
    st.notify = st.notify !== false;
    st.hideNotif = !!st.hideNotif;
    st.taps = Math.min(15, Math.max(1, parseInt(st.taps, 10) || 10));
    st.bio = !!st.bio;
    if (!/^#[0-9a-f]{6}$/i.test(st.accent)) st.accent = DEFAULT_SETTINGS.accent;
    st.font = [14, 15, 17].indexOf(Number(st.font)) >= 0 ? Number(st.font) : 15;
    if (['auto', 'light', 'dark'].indexOf(st.theme) < 0) st.theme = 'auto';
    return st;
  }
  let settings = loadSettings();

  function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} }

  let recentMediaCache = null, recentMediaAt = 0;
  function recentMedia(force) {
    if (!force && recentMediaCache && Date.now() - recentMediaAt < 5000) return recentMediaCache;
    const items = [];
    Object.keys(messages).forEach((id) => {
      const m = messages[id];
      if (!m || !m.mid || m.deleted || (m.type !== 'image' && m.type !== 'video')) return;
      items.push(Object.assign({}, m, { _id: id }));
    });
    items.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
    recentMediaCache = items;
    recentMediaAt = Date.now();
    return items;
  }

  /* Settings preview is refreshed gently: a single throttled pass after new
     messages land, and only while the settings sheet is actually open. */
  let mediaPreviewTimer = null;
  function scheduleMediaPreview() {
    if (mediaPreviewTimer) return;
    mediaPreviewTimer = setTimeout(() => {
      mediaPreviewTimer = null;
      const el = $('chatSettings');
      if (!el || !el.classList.contains('open')) return;
      try { renderMediaPreview(); } catch (e) {}
    }, 300);
  }

  function thumbClearWatch(btn) {
    if (btn && btn.__mpWatch) { clearTimeout(btn.__mpWatch); btn.__mpWatch = 0; }
  }
  function thumbPlaceholder(btn, icon) {
    if (!btn || !btn.isConnected) return;
    btn.dataset.loaded = '1';
    thumbClearWatch(btn);
    const sk = btn.querySelector('.mp-skel');
    if (sk) sk.remove();
    let s = btn.querySelector('.mp-fallback');
    if (!s) {
      s = document.createElement('span');
      s.className = 'mp-fallback';
      btn.insertBefore(s, btn.firstChild);
    }
    s.textContent = icon || '🖼️';
  }

  function thumbImage(btn, src, req) {
    if (!btn || !btn.isConnected) return;
    if (req && btn.__mpReq && btn.__mpReq !== req) return;
    btn.dataset.loaded = '1';
    if (!src) { thumbPlaceholder(btn, '🖼️'); return; }
    const old = btn.querySelector('img');
    if (old) {
      if (old.dataset.ok === '1') { const sk0 = btn.querySelector('.mp-skel'); if (sk0) sk0.remove(); thumbClearWatch(btn); return; }
      old.remove();
    }
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.onload = () => {
      if (!btn.isConnected || (req && btn.__mpReq && btn.__mpReq !== req)) return;
      img.dataset.ok = '1';
      const sk = btn.querySelector('.mp-skel');
      if (sk) sk.remove();
      const fb = btn.querySelector('.mp-fallback');
      if (fb) fb.remove();
      thumbClearWatch(btn);
    };
    img.onerror = () => {
      if (!btn.isConnected || (req && btn.__mpReq && btn.__mpReq !== req)) return;
      img.remove();
      thumbPlaceholder(btn, '🖼️');
    };
    btn.insertBefore(img, btn.firstChild);
    img.src = src;
  }

  function mediaThumbLoad(btn, m) {
    if (!btn || !m || btn.dataset.loaded) return;
    btn.dataset.loaded = '1';
    btn.dataset.tries = String((Number(btn.dataset.tries) || 0) + 1);
    const req = Date.now().toString(36) + ':' + Math.random().toString(36).slice(2);
    btn.__mpReq = req;
    /* Some WebViews never fire the RTDB callback on a flaky connection. Without
       this watchdog the shimmer overlay stayed on screen forever (the "fog"
       reported after pressing More). */
    const arm = (ms) => {
      thumbClearWatch(btn);
      btn.__mpWatch = setTimeout(() => {
        btn.__mpWatch = 0;
        if (!btn.isConnected || btn.__mpReq !== req) return;
        if (btn.querySelector('.mp-fallback')) return;
        const ex = btn.querySelector('img');
        if (ex) {
          if (ex.dataset.ok === '1') return;
          ex.remove();
        }
        delete btn.dataset.loaded;
        if ((Number(btn.dataset.tries) || 0) < 2) mediaThumbLoad(btn, m);
        else thumbPlaceholder(btn, '🖼️');
      }, ms);
    };
    /* Retry quickly once, then replace a stalled shimmer with a placeholder
       after at most 8.5s. */
    const guard = () => ((Number(btn.dataset.tries) || 0) < 2 ? 5000 : 3500);
    if (m.type === 'image') {
      const inline = /^data:image\//.test(String(m.d || '')) ? String(m.d) : '';
      if (inline) { thumbImage(btn, inline, req); arm(guard()); return; }
      if (mediaCache.has(m.mid)) { thumbImage(btn, mediaCache.get(m.mid), req); arm(guard()); return; }
      arm(guard());
      const fetchData = (attempt) => {
        if (!btn.isConnected || btn.__mpReq !== req) return;
        db.ref('chat_media/' + m.mid + '/d').once('value', (snap) => {
          if (!btn.isConnected || btn.__mpReq !== req) return;
          const d = snap.val();
          if (d) { trackDown(String(d).length); cacheMedia(m.mid, d); thumbImage(btn, d, req); return; }
          if (attempt < 1) { setTimeout(() => fetchData(attempt + 1), 520); return; }
          thumbPlaceholder(btn, '🖼️');
        }, () => {
          if (!btn.isConnected || btn.__mpReq !== req) return;
          if (attempt < 1) { setTimeout(() => fetchData(attempt + 1), 820); return; }
          thumbPlaceholder(btn, '🖼️');
        });
      };
      fetchData(0);
      return;
    }
    /* Videos already ship with a poster frame captured on the sender's
       device, so the grid can show a real still instead of a black tile or a
       permanently shimmering placeholder. */
    const vposter = /^data:image\//.test(String(m.poster || '')) ? String(m.poster) : '';
    if (vposter) { thumbImage(btn, vposter, req); arm(guard()); return; }
    thumbPlaceholder(btn, '🎬');
  }

  function mediaThumbEl(m, i) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mp-thumb';
    if (i != null) btn.dataset.mi = String(i);
    btn.setAttribute('aria-label', m.type === 'image' ? 'صورة' : 'فيديو');
    btn.innerHTML = '<span class="mp-skel"></span>' + (m.type === 'video' ? '<span class="mp-play">▶</span>' : '');
    btn.onclick = () => openMediaItem(m);
    return btn;
  }

  /* If the chat listener hasn't loaded anything yet (settings opened before
     the chat was ever opened), read the latest page once so the preview is
     never mysteriously empty. */
  let mediaFallback = null, mediaFallbackAt = 0, mediaFallbackBusy = false, mediaFallbackTries = 0;
  function mediaFallbackLoad() {
    if (mediaFallbackBusy) return;
    if (mediaFallback && Date.now() - mediaFallbackAt < 8000) return;
    mediaFallbackBusy = true;
    const out = [];
    let oldest = null, pages = 0;
    const finish = () => {
      out.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
      mediaFallbackBusy = false;
      mediaFallbackTries = 0;
      mediaFallback = out.slice(0, 3);
      mediaFallbackAt = Date.now();
      const box = $('mediaPrev');
      if (box) box.dataset.sig = '';
      const sheet = $('chatSettings');
      if (sheet && sheet.classList.contains('open')) { try { renderMediaPreview(); } catch (e) {} }
    };
    const step = () => {
      pages++;
      const target = MEDIA_PAGE + (oldest ? 1 : 0);
      const ref = db.ref('chat_messages');
      const q = oldest
        ? ref.orderByKey().endAt(oldest).limitToLast(target)
        : ref.orderByKey().limitToLast(target);
      q.once('value', (snap) => {
        const rows = [];
        snap.forEach((ch) => {
          if (oldest && ch.key === oldest) return;
          rows.push(ch);
        });
        if (!rows.length) { finish(); return; }
        oldest = rows[0].key;
        rows.forEach((ch) => {
          const d = ch.val();
          if (!d || d.deleted || !d.mid || (d.type !== 'image' && d.type !== 'video')) return;
          out.push(Object.assign({}, d, { _id: ch.key }));
        });
        if (out.length >= 3 || rows.length < MEDIA_PAGE || pages >= 2) { finish(); return; }
        step();
      }, () => {
        mediaFallbackBusy = false;
        mediaFallbackTries++;
        if (mediaFallbackTries >= 2) { mediaFallback = []; mediaFallbackAt = Date.now(); return; }
        const sheet = $('chatSettings');
        if (sheet && sheet.classList.contains('open')) {
          setTimeout(() => { try { renderMediaPreview(); } catch (e) {} }, 1600);
        }
      });
    };
    step();
  }

  function previewMedia() {
    const rec = recentMedia(true);
    if (rec.length) return rec;
    if (mediaFallback) return mediaFallback;
    const sheet = $('chatSettings');
    if (sheet && sheet.classList.contains('open')) mediaFallbackLoad();
    return [];
  }

  /* One shared number drives both the tile height and the grid row height, so
     a thumbnail can never overlap the row below it (that was the old bug).
     Measured from a real column; falls back to the grid width. */
  function sizeMediaGrid(grid) {
    if (!grid) return;
    const sample = grid.querySelector('.mp-thumb');
    let row = sample ? Math.ceil(sample.getBoundingClientRect().width) : 0;
    if (!row) {
      const w = grid.clientWidth;
      if (!w) return;
      const cs = getComputedStyle(grid);
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const gap = parseFloat(cs.columnGap) || 10;
      row = Math.ceil((w - pad - gap * 2) / 3);
    }
    row = Math.max(64, Math.min(180, row));
    const v = row + 'px';
    if (grid.style.getPropertyValue('--tile') !== v) grid.style.setProperty('--tile', v);
  }
  function sizeAllMediaGrids() {
    sizeMediaGrid($('allMediaGrid'));
    sizeMediaGrid($('mediaPrev'));
  }
  if (!window.__mpSizeBound) {
    window.__mpSizeBound = true;
    /* The keyboard fires resize repeatedly while it animates. Coalesce the
       grid measurements into one frame instead of forcing layout many times. */
    let mpRaf = 0;
    const mpResize = () => {
      if (mpRaf) return;
      mpRaf = requestAnimationFrame(() => { mpRaf = 0; try { sizeAllMediaGrids(); } catch (e) {} });
    };
    window.addEventListener('resize', mpResize, { passive: true });
    window.addEventListener('orientationchange', () => { setTimeout(mpResize, 250); });
  }

  function renderMediaPreview(force) {
    const box = $('mediaPrev');
    if (!box) return;
    sizeMediaGrid(box);
    const items = previewMedia().slice(0, 3);
    const sig = items.map((m) => String(m._id || '') + ':' + m.type).join('|');
    if (!force && box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    if (!items.length) { box.innerHTML = '<div class="mp-empty">ما في صور أو فيديوهات محفوظة بعد.</div>'; return; }
    box.innerHTML = '';
    items.forEach((m, i) => {
      const el = mediaThumbEl(m, i);
      box.appendChild(el);
      mediaThumbLoad(el, m);
    });
    sizeMediaGrid(box);
  }

  const MEDIA_PAGE = 300;
  let allMediaItems = [];
  let allMediaSeen = new Set();
  let allMediaOldest = null;
  let allMediaHasMore = true;
  let allMediaBusy = false;
  let allMediaGen = 0;
  let allMediaRetried = false;
  let allMediaScrollBound = false;
  let allMediaTimer = 0;

  /* Geometry-based lazy loading: reliable on every browser (some iOS
     WebViews never deliver IntersectionObserver callbacks inside modals). */
  function allMediaLazy() {
    const grid = $('allMediaGrid');
    if (!grid || !allMediaItems.length) return;
    sizeMediaGrid(grid);
    const gr = grid.getBoundingClientRect();
    if (!gr.height) return;
    const thumbs = grid.querySelectorAll('.mp-thumb');
    for (let i = 0; i < thumbs.length; i++) {
      const t = thumbs[i];
      if (t.dataset.loaded) continue;
      const r = t.getBoundingClientRect();
      if (r.bottom < gr.top - 320) continue;
      if (r.top > gr.bottom + 320) break;
      const idx = t.dataset.mi != null ? Number(t.dataset.mi) : i;
      mediaThumbLoad(t, allMediaItems[idx]);
    }
  }

  function allMediaBindScroll() {
    const grid = $('allMediaGrid');
    if (!grid) return;
    if (!allMediaScrollBound) {
      allMediaScrollBound = true;
      grid.addEventListener('scroll', () => {
        allMediaLazy();
        if (allMediaBusy || !allMediaHasMore) return;
        if (grid.scrollTop + grid.clientHeight > grid.scrollHeight - 220) allMediaFetch(null);
      }, { passive: true });
    }
    /* Safety net: some iOS WebViews skip scroll events during momentum
       scrolling. A light tick keeps thumbnails appearing. */
    if (!allMediaTimer) {
      allMediaTimer = setInterval(() => {
        const modal = $('allMediaModal');
        if (!modal || !modal.classList.contains('open')) {
          clearInterval(allMediaTimer);
          allMediaTimer = 0;
          return;
        }
        allMediaLazy();
      }, 900);
    }
  }

  function allMediaEmpty(msg) {
    const grid = $('allMediaGrid');
    if (!grid) return;
    const old = grid.querySelector('.mp-empty');
    if (old) old.remove();
    const d = document.createElement('div');
    d.className = 'mp-empty';
    d.textContent = msg || 'ما في صور أو فيديوهات بالشات بعد.';
    grid.appendChild(d);
  }

  function allMediaAppend(items) {
    const grid = $('allMediaGrid');
    if (!grid || !items.length) return;
    const ph = grid.querySelector('.mp-empty, .media-loading');
    if (ph) ph.remove();
    const start = allMediaItems.length;
    const frag = document.createDocumentFragment();
    items.forEach((m, i) => frag.appendChild(mediaThumbEl(m, start + i)));
    allMediaItems = allMediaItems.concat(items);
    grid.appendChild(frag);
    sizeMediaGrid(grid);
    /* Fill the visible rows immediately, then let the scroll ticker handle
       the rest. Relying on scroll alone left blank tiles on several Android
       WebViews when the grid was opened scrolled to the top. */
    let eager = 0;
    grid.querySelectorAll('.mp-thumb').forEach((t) => {
      if (t.dataset.loaded || eager >= 24) return;
      eager++;
      mediaThumbLoad(t, allMediaItems[Number(t.dataset.mi)]);
    });
    allMediaLazy();
    requestAnimationFrame(allMediaLazy);
    setTimeout(allMediaLazy, 220);
  }

  function allMediaFinish(msg) {
    const st = $('allMediaStatus'), more = $('allMediaMore'), grid = $('allMediaGrid');
    if (grid) { const ld = grid.querySelector('.media-loading'); if (ld) ld.remove(); }
    if (!allMediaItems.length) {
      allMediaEmpty(msg || (allMediaHasMore ? 'ما في وسائط بهذا الجزء، فيك تحمّل وسائط أقدم.' : null));
      if (st) { st.hidden = true; st.textContent = ''; }
      if (more) more.classList.toggle('on', !allMediaBusy && allMediaHasMore);
      return;
    }
    if (st) {
      if (msg) { st.textContent = msg; st.hidden = false; }
      else { st.textContent = ''; st.hidden = true; }
    }
    if (more) more.classList.toggle('on', !allMediaBusy && allMediaHasMore);
  }

  function allMediaSeed() {
    const out = [];
    recentMedia(true).forEach((m) => {
      if (!m._id || allMediaSeen.has(m._id)) return;
      allMediaSeen.add(m._id);
      out.push(m);
    });
    return out;
  }

  function allMediaFetch(done) {
    if (allMediaBusy || !allMediaHasMore) { if (done) done(); return; }
    allMediaBusy = true;
    const gen = allMediaGen;
    let tries = 0;
    const step = () => {
      if (gen !== allMediaGen) return;
      tries++;
      const st = $('allMediaStatus');
      if (st) { st.textContent = allMediaItems.length ? 'عم نحمّل وسائط أقدم…' : 'عم ندوّر على الوسائط…'; st.hidden = false; }
      const more = $('allMediaMore');
      if (more) more.classList.remove('on');
      const target = MEDIA_PAGE + (allMediaOldest ? 1 : 0);
      const ref = db.ref('chat_messages');
      const q = allMediaOldest
        ? ref.orderByKey().endAt(allMediaOldest).limitToLast(target)
        : ref.orderByKey().limitToLast(target);
      q.once('value', (snap) => {
        if (gen !== allMediaGen) return;
        const rows = [];
        snap.forEach((ch) => {
          if (allMediaOldest && ch.key === allMediaOldest) return;
          rows.push([ch.key, ch.val()]);
        });
        if (!rows.length) { allMediaHasMore = false; allMediaBusy = false; allMediaFinish(); if (done) done(); return; }
        allMediaOldest = rows[0][0];
        if (rows.length < MEDIA_PAGE) allMediaHasMore = false;
        const found = [];
        rows.forEach((row) => {
          const id = row[0], d = row[1];
          if (!d || d.deleted || !d.mid || (d.type !== 'image' && d.type !== 'video')) return;
          if (allMediaSeen.has(id)) return;
          allMediaSeen.add(id);
          found.push(Object.assign({}, d, { _id: id }));
        });
        found.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));
        allMediaAppend(found);
        if (allMediaHasMore && allMediaItems.length < 9 && tries < 5) { step(); return; }
        allMediaBusy = false;
        allMediaFinish();
        if (done) done();
      }, () => {
        if (gen !== allMediaGen) return;
        allMediaBusy = false;
        if (!allMediaRetried) {
          allMediaRetried = true;
          setTimeout(() => { if (gen === allMediaGen) allMediaFetch(done); }, 700);
          return;
        }
        /* Keep the retry button available: a transient network hiccup must not
           permanently disable "load older media" for this session. */
        allMediaHasMore = true;
        allMediaFinish(allMediaItems.length ? 'ما قدرنا نحمّل وسائط أقدم، اضغط الزر للمحاولة من جديد.' : 'ما قدرنا نحمّل الوسائط، اضغط الزر للمحاولة من جديد.');
        if (done) done();
      });
    };
    step();
  }

  function loadMoreMedia() {
    if (allMediaBusy || !allMediaHasMore) return;
    allMediaFetch(null);
  }

  function openAllMedia() {
    const modal = $('allMediaModal'), grid = $('allMediaGrid');
    if (!modal || !grid) return;
    allMediaGen++;
    allMediaItems = [];
    allMediaSeen = new Set();
    allMediaOldest = null;
    allMediaHasMore = true;
    allMediaBusy = false;
    allMediaRetried = false;
    const st = $('allMediaStatus'), more = $('allMediaMore');
    if (st) { st.hidden = true; st.textContent = ''; }
    if (more) more.classList.remove('on');
    grid.scrollTop = 0;
    grid.innerHTML = '<div class="media-loading">عم نحمّل الوسائط…</div>';
    /* Keep the sheet above every other layer no matter where it was opened
       from (home screen or inside the chat). */
    try { if (modal.parentNode !== document.body) document.body.appendChild(modal); } catch (e) {}
    modal.style.zIndex = '2147483000';
    modal.classList.add('open');
    sizeMediaGrid(grid);
    allMediaBindScroll();
    const seed = allMediaSeed();
    if (seed.length) allMediaAppend(seed);
    if (noMoreOlder) { allMediaHasMore = false; allMediaFinish(); return; }
    allMediaFetch(null);
    setTimeout(() => { try { sizeMediaGrid(grid); allMediaLazy(); } catch (e) {} }, 140);
  }

  function closeAllMedia() {
    smoothClose('allMediaModal');
    allMediaGen++;
    allMediaBusy = false;
    allMediaItems = [];
    allMediaSeen = new Set();
  }
  (function () { const m = $('allMediaModal'); if (m) m.addEventListener('click', (e) => { if (e.target === m) closeAllMedia(); }); })();

  let mediaViewEl = null;
  function closeMediaVideo() {
    if (!mediaViewEl) return;
    try {
      const v = mediaViewEl.querySelector('video');
      if (v) { try { v.pause(); } catch (e) {} v.removeAttribute('src'); try { v.load(); } catch (e) {} }
      mediaViewEl.remove();
    } catch (e) {}
    mediaViewEl = null;
  }

  function showMediaVideo(url) {
    if (!url) return;
    closeMediaVideo();
    const wrap = document.createElement('div');
    wrap.id = 'mediaVidView';
    wrap.style.cssText = 'position:fixed;inset:0;z-index:10065;background:rgba(0,0,0,.94);display:flex;align-items:center;justify-content:center;padding:12px;';
    const v = document.createElement('video');
    v.controls = true;
    v.setAttribute('playsinline', '');
    v.autoplay = true;
    v.style.cssText = 'max-width:100%;max-height:100%;width:auto;height:auto;border-radius:14px;background:#000;';
    const x = document.createElement('button');
    x.type = 'button';
    x.setAttribute('aria-label', 'إغلاق');
    x.textContent = '✕';
    x.style.cssText = 'position:absolute;top:max(12px,env(safe-area-inset-top));right:14px;width:42px;height:42px;border-radius:50%;border:none;background:rgba(255,255,255,.2);color:#fff;font-size:20px;line-height:1;cursor:pointer;z-index:2;';
    x.onclick = closeMediaVideo;
    wrap.onclick = (e) => { if (e.target === wrap) closeMediaVideo(); };
    v.onended = closeMediaVideo;
    v.src = url;
    wrap.appendChild(v);
    wrap.appendChild(x);
    document.body.appendChild(wrap);
    mediaViewEl = wrap;
    try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }

  function openMediaItem(m) {
    if (!m || !m.mid) return;
    if (m.type === 'video') {
      const known = videoUrls.get(m.mid);
      if (known) { showMediaVideo(known); return; }
      db.ref('chat_media/' + m.mid).once('value', (snap) => {
        const node = snap.val();
        let u = '';
        try { u = node ? nodeToVideoUrl(node) : ''; } catch (e) { u = ''; }
        if (!u) { try { chatToast('ما قدرت أفتح الفيديو'); } catch (e) {} return; }
        rememberVideoUrl(m.mid, u);
        showMediaVideo(u);
      }, () => { try { chatToast('ما قدرت أفتح الفيديو'); } catch (e) {} });
      return;
    }
    const open = (src) => {
      if (!src) { try { chatToast('ما قدرت أفتح الصورة'); } catch (e) {} return; }
      const im = $('imgViewerImg');
      if (im) im.src = src;
      const v = $('imgViewer');
      if (v) v.classList.add('open');
    };
    if (mediaCache.has(m.mid)) { open(mediaCache.get(m.mid)); return; }
    db.ref('chat_media/' + m.mid + '/d').once('value', (snap) => {
      const d = snap.val();
      if (d) { trackDown(String(d).length); cacheMedia(m.mid, d); open(d); }
      else open('');
    }, () => open(''));
  }


  function mixWhite(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const mix = (c) => Math.round(c + (255 - c) * amt);
    const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
    return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
  }

  function inkOn(hex) {
    const n = parseInt(String(hex).slice(1), 16);
    if (isNaN(n)) return '#ffffff';
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return l > 0.62 ? '#161219' : '#ffffff';
  }

  function applySettings() {
    const root = document.documentElement.style;
    root.setProperty('--chat-accent', settings.accent);
    root.setProperty('--chat-accent-soft', mixWhite(settings.accent, 0.88));
    root.setProperty('--chat-accent-border', mixWhite(settings.accent, 0.6));
    root.setProperty('--chat-accent-ink', inkOn(settings.accent));
    root.setProperty('--chat-font', settings.font + 'px');
    applyTheme();
  }
  function themePrefersDark() {
    try { return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
  }
  function applyTheme() {
    const eff = settings.theme === 'auto' ? (themePrefersDark() ? 'dark' : 'light') : settings.theme;
    const el = document.documentElement;
    el.setAttribute('data-theme', eff);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', eff === 'dark' ? '#0e0f12' : '#ffffff');
    el.style.setProperty('--chat-accent-soft', eff === 'dark' ? mixDark(settings.accent, 0.72) : mixWhite(settings.accent, 0.88));
  }
  function mixDark(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const mix = (c) => Math.round(c * (1 - amt));
    const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }
  try {
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onSys = () => { if (settings.theme === 'auto') applyTheme(); };
      if (mq.addEventListener) mq.addEventListener('change', onSys);
      else if (mq.addListener) mq.addListener(onSys);
    }
  } catch (e) {}
  applySettings();

  function renderSettingsUI() {
    $('csSound').checked = settings.sound;
    const sb = $('streamMute');
    if (sb) sb.classList.toggle('muted', !!settings.streamMuted);
    const iBtn = $('csInstallBtn'), iCard = $('csInstallCard'), iHint = $('csInstallHint');
    if (iBtn && iCard) {
      if (installed) {
        iBtn.textContent = 'التطبيق مثبّت';
        iBtn.disabled = true;
        iHint.textContent = 'التطبيق مثبّت على جهازك ويعمل ملء الشاشة.';
      } else if (installEvt) {
        iBtn.textContent = 'تثبيت كتطبيق';
        iBtn.disabled = false;
        iHint.textContent = 'اضغط الزر لتثبيت التطبيق على شاشتك الرئيسية.';
      } else if (isTouchIOS()) {
        iBtn.textContent = 'طريقة التثبيت على الآيفون';
        iBtn.disabled = false;
        iHint.textContent = 'سفاري ما يدعم التثبيت من زر، بنعرض لك الخطوات.';
      } else {
        iBtn.textContent = 'إضافة إلى الشاشة الرئيسية';
        iBtn.disabled = false;
        iHint.textContent = 'افتح قائمة المتصفح ثم اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
      }
    }
    const nOk = notifSupported();
    $('csNotify').disabled = !nOk;
    $('csNotify').checked = nOk && settings.notify && Notification.permission !== 'denied';
    $('csHideNotif').checked = settings.hideNotif;
    $('csNotifHint').textContent = !nOk
      ? 'هذا المتصفح لا يدعم الإشعارات (على الآيفون لازم تثبّت الموقع على الشاشة الرئيسية أولاً)'
      : (Notification.permission === 'denied'
          ? 'الإذن مرفوض، فعّل الإشعارات للموقع من إعدادات المتصفح ثم أعد المحاولة'
          : 'إشعار على جهازك عند وصول رسالة جديدة وأنت خارج الدردشة');
    $('csTaps').textContent = settings.taps;
    renderBioSettings();
    const box = $('csColors');
    if (!box.dataset.built) {
      box.innerHTML = ACCENTS.map((c) => '<button type="button" data-c="' + c + '" style="background:' + c + '" aria-label="' + c + '"></button>').join('') +
        '<input type="color" id="csCustom" title="لون مخصص">';
      box.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-c]');
        if (btn) setSetting('accent', btn.dataset.c);
      });
      $('csCustom').addEventListener('input', (e) => setSetting('accent', e.target.value));
      $('csFont').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-v]');
        if (btn) setSetting('font', Number(btn.dataset.v));
      });
      box.dataset.built = '1';
    }
    const acc = settings.accent.toLowerCase();
    let preset = false;
    box.querySelectorAll('button[data-c]').forEach((b) => {
      const on = b.dataset.c === acc;
      if (on) preset = true;
      b.classList.toggle('sel', on);
    });
    $('csCustom').value = acc;
    $('csCustom').classList.toggle('sel', !preset);
    $('csFont').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === settings.font));
    const th = $('csTheme');
    if (th && !th.dataset.built) {
      th.dataset.built = '1';
      th.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-v]');
        if (btn) setSetting('theme', btn.dataset.v);
      });
    }
    if (th) th.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === settings.theme));
    /* The thumbnail grid is filled by the throttled scheduler so opening the
       sheet never blocks on image decoding. */
    scheduleMediaPreview();
  }

  /* Profiles are stored per role. A single shared key made A and B overwrite
     each other's name/picture whenever the same phone switched role. The old
     shared key is still read once, only for the role that claims it, so an
     existing profile is not lost on upgrade. */
  const PF_KEY = 'chat_profile_v1';
  function pfKeyFor(role) {
    const r = (role === 'A' || role === 'B') ? role : (myRole === 'A' || myRole === 'B' ? myRole : '');
    return r ? PF_KEY + '_' + r : PF_KEY;
  }
  function pfReadKey(k) {
    try { const v = JSON.parse(localStorage.getItem(k) || '{}'); return (v && typeof v === 'object') ? v : {}; } catch (e) { return {}; }
  }
  const myProf = { nick: '', ava: '' };
  let peerProf = { nick: '', ava: '' };
  let peerKey = '';
  let profBound = false;
  let nickTimer = null;
  let myRemoteProf = null;
  let profLoaded = false;
  let lastPushed = '';

  function loadProfLocal(role) {
    const r = (role === 'A' || role === 'B') ? role : '';
    let src = null;
    if (r) {
      src = pfReadKey(PF_KEY + '_' + r);
      if (!src.nick && !src.ava) {
        let claimed = '';
        try { claimed = localStorage.getItem(PF_KEY + '_claimed') || ''; } catch (e) {}
        const legacy = pfReadKey(PF_KEY);
        if ((legacy.nick || legacy.ava) && (!claimed || claimed === r)) {
          src = { nick: legacy.nick || '', ava: legacy.ava || '' };
          try {
            localStorage.setItem(PF_KEY + '_' + r, JSON.stringify(src));
            localStorage.setItem(PF_KEY + '_claimed', r);
            localStorage.removeItem(PF_KEY);
          } catch (e) {}
        }
      }
    } else {
      src = pfReadKey(PF_KEY);
    }
    myProf.nick = (src && src.nick) || '';
    myProf.ava = (src && src.ava) || '';
  }
  loadProfLocal(myRole || '');

  function saveProfLocal() {
    const key = pfKeyFor(myRole || myName);
    try {
      localStorage.setItem(key, JSON.stringify(myProf));
      return true;
    } catch (e) {
      try {
        const small = { nick: myProf.nick, ava: '' };
        localStorage.setItem(key, JSON.stringify(small));
      } catch (e2) {}
      return false;
    }
  }
  function pfClean(s) { return String(s == null ? '' : s).replace(/[<>&"']/g, '').replace(/\s+/g, ' ').trim().slice(0, 24); }
  function pfLetter(name) {
    const s = String(name || '').trim();
    if (!s) return '؟';
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      const it = seg.segment(s)[Symbol.iterator]().next();
      if (it && it.value && it.value.segment) return it.value.segment;
    } catch (e) {}
    return Array.from(s)[0] || '؟';
  }

  function pfPaint(el, prof, fallbackName) {
    if (!el) return;
    const ava = prof && prof.ava;
    if (ava) { el.style.backgroundImage = 'url("' + ava + '")'; el.textContent = ''; }
    else { el.style.backgroundImage = ''; el.innerHTML = aeText(pfLetter(prof && prof.nick ? prof.nick : fallbackName)); }
  }

  function peerDisplayName() { return (peerProf && peerProf.nick) || peerKey || 'الطرف الآخر'; }

  function pfStat() {
    const el = $('pfStat');
    if (!el) return;
    let a = String(myProf && myProf.ava ? myProf.ava : '').trim();
    if (!a) { el.textContent = 'ما في صورة محفوظة — اضغطي على الدائرة مطوّلاً لرفع صورة.'; return; }
    const kb = Math.round(a.length / 1024);
    const isImg = /^data:image\//i.test(a);
    let stored = 'نعم';
    try { stored = localStorage.getItem(pfKeyFor(myRole || myName)) ? 'نعم' : 'لا'; } catch (e) { stored = 'ممنوع'; }
    el.textContent = 'حجم الصورة: ' + kb + ' ك.ب · ' + (isImg ? 'صيغة سليمة' : 'صيغة غير معروفة') + ' · محفوظة بالجهاز: ' + stored;
  }

  function renderProfile() {
    pfPaint($('chAva'), peerProf, peerKey);
    const t = $('chNick');
    if (t) t.innerHTML = aeText(peerDisplayName());
    pfPaint($('pfAva'), myProf, myName);
    pfStat();
    const n = $('pfNick');
    if (n && document.activeElement !== n) n.value = myProf.nick || '';
    stageIdPaint();
  }

  function stageIdPaint() {
    const av = $('siAva');
    if (!av) return;
    pfPaint(av, peerProf, peerKey);
    const nk = $('siNick');
    if (nk) nk.textContent = peerDisplayName();
  }
  function adoptMyRemote() {
    if (!myRole || !myRemoteProf) return false;
    const rn = myRemoteProf.nick || '';
    const ra = myRemoteProf.ava || '';
    if (!rn && !ra) return false;
    let changed = false;
    if (!myProf.nick && rn) { myProf.nick = rn; changed = true; }
    if (!myProf.ava && ra) { myProf.ava = ra; changed = true; }
    if (!changed) return false;
    saveProfLocal();
    renderProfile();
    return true;
  }

  function pushProfile(force) {
    if (!myName) return;
    if (!profLoaded && !force) return;
    adoptMyRemote();
    const nick = myProf.nick || '';
    const ava = myProf.ava || '';
    if (!force && !nick && !ava) return;
    const sig = nick + '\u0001' + ava;
    if (!force && sig === lastPushed) return;
    lastPushed = sig;
    try { db.ref('profiles/' + myName).set({ nick: nick, ava: ava, t: Date.now() }); } catch (e) {}
  }

  let profAll = null;
  function applyProfiles(all) {
    profAll = all || {};
    /* Peer is always the OTHER role; recomputed from live myRole so a role
       picked after the listener starts (first launch) still maps correctly. */
    const k = (myRole === 'A') ? 'B' : 'A';
    peerKey = k;
    peerProf = profAll[k] || { nick: '', ava: '' };
    myRemoteProf = profAll[myRole] || null;
    profLoaded = true;
    adoptMyRemote();
    pushProfile();
    renderProfile();
  }
  function refreshProfiles() { applyProfiles(profAll); }

  function listenProfiles() {
    if (profBound) return;
    profBound = true;
    db.ref('profiles').on('value', (snap) => applyProfiles(snap.val() || {}), () => {});
    pushProfile();
  }

  function onNickInput(v) {
    myProf.nick = pfClean(v);
    saveProfLocal();
    const a = $('pfAva');
    if (a && !myProf.ava) a.textContent = pfLetter(myProf.nick || myName);
    const h = $('pfHint');
    if (h) h.textContent = 'جاري الحفظ…';
    if (nickTimer) clearTimeout(nickTimer);
    nickTimer = setTimeout(() => {
      nickTimer = null;
      pushProfile();
      if (h) h.textContent = 'تم الحفظ ✓';
    }, 600);
  }

  function pickAvatar() { const i = $('avaPick'); if (i) i.click(); }

  async function onAvatarFile(file) {
    if (!file || !/^image\//.test(file.type)) { chatToast('اختاري صورة صالحة'); return; }
    try {
      let src = null;
      try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e2) { src = null; }
      if (!src) {
        src = await new Promise((res, rej) => {
          const u = URL.createObjectURL(file), im = new Image();
          im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 4000); };
          im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('load')); };
          im.src = u;
        });
      }
      const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
      if (!w || !h) throw new Error('size');

      let scale = Math.min(1, 900 / Math.max(w, h)), q = 0.86, data = '';
      const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
      for (let i = 0; i < 12; i++) {
        const cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
        cv.width = cw; cv.height = ch;
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(src, 0, 0, cw, ch);
        try { data = cv.toDataURL('image/jpeg', q); } catch (e3) { data = ''; }
        if (data && data.length > 32 && data.length <= 260000) break;
        if (data && data.length <= 32) data = '';
        if (q > 0.55) q -= 0.08; else scale *= 0.8;
        if (scale < 0.06) break;
      }
      if (src && src.close) { try { src.close(); } catch (e4) {} }
      cv.width = cv.height = 0;
      if (!data || data.length < 32) { chatToast('تعذّرت معالجة الصورة، جربي صورة أصغر'); return; }
      myProf.ava = data;
      const ok = saveProfLocal();
      renderProfile();
      pushProfile();
      chatToast(ok ? 'تم تحديث الصورة' : 'تم تحديث الصورة (مساحة الجهاز ممتلئة)');
    } catch (e) { chatToast('تعذّرت معالجة الصورة'); }
  }

  (function () {
    const pick = $('avaPick');
    if (pick) pick.addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) onAvatarFile(f); });
    const id = $('chId');
    if (id) {
      /* One tap on the status island opens the settings smoothly. */
      id.addEventListener('click', (e) => {
        if (e.target.closest('#chAva') || e.target.closest('button')) return;
        try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
        openSettings();
      });
      id.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    bindImgZoom('imgViewer', 'imgViewerImg');
    avaInitGestures();
    const av = $('chAva');
    if (av) {
      av.addEventListener('click', function (e) { e.stopPropagation(); openPeerAva(); });
      av.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
    const pf = $('pfAva');
    if (pf) {
      pf.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    }
  })();

  function resolveAvaUrl(el, prof) {
    let u = '';
    if (el) u = avatarBgUrl(el);
    if (!u && prof && prof.ava) u = prof.ava;
    u = String(u || '').trim();
    if (!u || u === 'none') return '';
    if (/^url\(/i.test(u)) {
      const m = u.match(/url\((["']?)([\s\S]*?)\1\)/);
      if (m && m[2]) u = m[2].trim();
    }
    if (!/^(data:image\/|https?:|blob:)/i.test(u)) return '';
    return u;
  }
  function openMyAva() {
    const u = resolveAvaUrl($('pfAva'), myProf);
    if (!u) { chatToast('ما عندك صورة شخصية بعد'); return; }
    avaShow(u);
  }
  function openPeerAva() {
    const u = resolveAvaUrl($('chAva'), peerProf);
    if (!u) { chatToast('الطرف الآخر ما حط صورة'); return; }
    avaShow(u);
  }
  let _avaPressT = null, _avaPressed = false;
  function avaPressStart(el) {
    _avaPressed = false;
    if (_avaPressT) { clearTimeout(_avaPressT); _avaPressT = null; }
    /* Long press = view full size (no user gesture needed). */
    _avaPressT = setTimeout(function () {
      _avaPressT = null;
      _avaPressed = true;
      try { openMyAva(); } catch (e) {}
    }, 480);
  }
  function avaPressEnd(el) {
    if (_avaPressT) { clearTimeout(_avaPressT); _avaPressT = null; }
  }
  function avaPressCancel() {
    if (_avaPressT) { clearTimeout(_avaPressT); _avaPressT = null; }
    /* Short tap = change picture. Must run synchronously inside the click
       gesture — calling .click() on a file input from a setTimeout is
       blocked by browsers, which is why picking a photo never worked. */
    if (!_avaPressed) pickAvatar();
    _avaPressed = false;
  }

  let swReg = null, lastNotif = null, notifAsked = false;
  function notifSupported() { return 'Notification' in window; }

  /* The service worker asks us before showing a push notification whether
     the chat is currently open & visible — if yes it must stay silent. */
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e.data;
        if (d && d.type === 'chat-open-query' && e.ports && e.ports[0]) {
          let open = false;
          try { open = isChatOpen(); } catch (_) {}
          try { e.ports[0].postMessage(open); } catch (_) {}
        }
      });
    }
  } catch (e) {}

  /* ---------- Web Push (إشعارات حتى والتطبيق مسكّر) ---------- */
  const VAPID_PUBLIC = 'BCP4TF7TAH4_DObVL6wbojqiRfoBRUXJpmQl_Yp4NxGc7-L9CN3ZD4IM04nZZ16NwAn546rjUz8zwbskVa4c1jA';
  const PUSH_WORKER = 'https://rough-surf-5351.maramm.workers.dev/';
  const NTFY_TOPIC = 'maramm-7f3k9q2x8v4n';
  const TG_TOKEN = '8610870367:AAHj9yhSSmkRML_BlmS8PcI-eAypoGa9Ioc';
  const TG_CHAT = '6425274070';
  const TG_ROLE = 'A';
  const PUSH_SECRET = 'sh7k2m9q4t8v1x6z3b5n0c';
  let pushBusy = false, pushSub = null;
  let chatPresenceOn = null, chatPresenceTimer = 0;
  /* The "in the chat" flag is only trusted while it is fresh: a killed app or
     a lost connection used to leave on:1 behind forever, which muted every
     notification for the other side. */
  const CHAT_FLAG_TTL = 180000;

  function urlB64ToU8(base64) {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const s = (base64 + pad).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(s);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function isIOSDevice() {
    return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandaloneMode() {
    try { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; } catch (e) { return false; }
  }
  function pushSupportedNow() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return false;
    if (isIOSDevice() && !isStandaloneMode()) return false;
    return true;
  }
  function savePushSub() {
    if (!pushSub || !myName) return;
    try {
      const j = pushSub.toJSON ? pushSub.toJSON() : pushSub;
      if (!j || !j.endpoint) return;
      db.ref('push_subs/' + myName).set({
        endpoint: j.endpoint,
        p256dh: (j.keys && j.keys.p256dh) || '',
        auth: (j.keys && j.keys.auth) || '',
        ts: Date.now()
      }).catch(() => {});
    } catch (e) {}
  }
  function initPush() {
    if (pushBusy || !pushSupportedNow() || !myName) return;
    if (Notification.permission !== 'granted') return;
    if (isIOSDevice()) return;
    pushBusy = true;
    navigator.serviceWorker.ready.then((reg) =>
      reg.pushManager.getSubscription().then((sub) =>
        sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToU8(VAPID_PUBLIC) })
      )
    ).then((sub) => {
      pushSub = sub; savePushSub(); pushBusy = false;
    }).catch(() => { pushBusy = false; });
  }

  /* iOS/Safari: الاشتراك لازم يصير جوّا لمسة المستخدم، وإلا بيرفض */
  let pushDiagSent = false, pushBusyAt = 0, pushClickSeen = false, pushPending = false, pushPendingAt = 0;
  function kickPush() {
    if (!pushClickSeen) { pushClickSeen = true; pushDiag({ clicked: 1 }); }
    if (!swReg) { pushDiag({ stop: 'no-sw' }); return; }
    if (!myName) { pushDiag({ stop: 'no-name' }); return; }
    if (!pushSupportedNow()) {
      if (!pushDiagSent) { pushDiagSent = true; pushDiag({ note: 'unsupported' }); }
      return;
    }
    if (Notification.permission === 'default') {
      if (notifAsked) return;
      notifAsked = true;
      try {
        Notification.requestPermission().then((p) => {
          renderSettingsUI();
          pushDiag({ asked: p });
          if (p === 'granted') initPush();
        }).catch(() => {});
      } catch (e) {}
      return;
    }
    if (Notification.permission !== 'granted') {
      if (!pushDiagSent) { pushDiagSent = true; pushDiag({ note: 'denied' }); }
      return;
    }
    if (pushSub) { pushDiag({ stop: 'has-sub' }); return; }
    if (pushPending) { pushDiag({ stop: 'pending', wait: Date.now() - pushPendingAt }); return; }
    pushPending = true; pushPendingAt = Date.now();
    pushDiag({ stop: 'subscribing', act: (navigator.userActivation ? navigator.userActivation.isActive : 'na'), ctrl: !!navigator.serviceWorker.controller });
    try {
      const p = swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToU8(VAPID_PUBLIC) });
      setTimeout(() => { if (pushPending) pushDiag({ slow: 1, wait: Date.now() - pushPendingAt }); }, 30000);
      p.then((sub) => { pushSub = sub; savePushSub(); pushPending = false; pushDiag({ ok: 1, end: String(sub.endpoint).slice(0, 50) }); })
        .catch((err) => { pushPending = false; pushDiag({ err: ((err && err.name) || '') + ': ' + ((err && err.message) || String(err)) }); });
    } catch (e) { pushPending = false; pushDiag({ err: 'throw: ' + String((e && e.message) || e) }); }
  }
  document.addEventListener('click', kickPush, true);

  function pushDebug() {
    const lines = [];
    lines.push('مثبّت على الشاشة: ' + (isStandaloneMode() ? 'نعم' : 'لا'));
    lines.push('دعم الإشعارات: ' + (('Notification' in window) ? 'نعم' : 'لا'));
    lines.push('الصلاحية: ' + (('Notification' in window) ? Notification.permission : '-'));
    lines.push('PushManager: ' + (('PushManager' in window) ? 'نعم' : 'لا'));
    lines.push('Service Worker: ' + (swReg ? 'جاهز' : 'غير جاهز'));
    lines.push('المنصة: ' + (isIOSDevice() ? 'iOS' : 'أخرى'));
    const show = (extra) => {
      const el = document.getElementById('pushDbg');
      const txt = 'فحص الإشعارات\n' + lines.join('\n') + (extra ? '\n' + extra : '');
      if (el) { el.style.display = 'block'; el.textContent = txt; }
      try { console.log(txt); } catch (e) {}
    };
    if (!pushSupportedNow()) { show('⛔ غير مدعوم بهذا الوضع'); return; }
    if (Notification.permission !== 'granted') { show('⛔ لازم السماح بالإشعارات أول'); return; }
    if (!swReg) { show('⛔ الـService Worker مش جاهز، جرّب بعد ثانية'); return; }
    swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToU8(VAPID_PUBLIC) })
      .then((sub) => { pushSub = sub; savePushSub(); show('✅ تم التسجيل بنجاح'); })
      .catch((e) => show('❌ ' + ((e && e.name) || '') + ': ' + ((e && e.message) || e)));
  }
  (function () {
    const b = document.getElementById('pushTest');
    if (b) b.addEventListener('click', function (e) { e.preventDefault(); pushDebug(); });
  })();
  function pushNotify(text) {
    if (!myRole) return;
    /* Don't notify the other side while they are actually in the chat.
       Read the live flag and ignore a stale one (old bare 1 or an expired ts). */
    const partner = myRole === 'A' ? 'B' : 'A';
    try {
      db.ref('status/' + partner + '/chat').once('value').then((s) => {
        if (chatFlagFresh(s.val())) return;
        deliverNotify(text);
      }, () => deliverNotify(text));
      return;
    } catch (e) {}
    deliverNotify(text);
  }

  function deliverNotify(text) {
    const body = String(text || '').slice(0, 160);
    if (!body) return;
    if (NTFY_TOPIC) {
      try {
        const ntfyPayload = {
          topic: NTFY_TOPIC,
          title: myName ? ('رسالة من ' + myName) : 'رسالة جديدة',
          message: body,
          priority: 4,
          tags: ['speech_balloon'],
          click: 'https://m.maramm.workers.dev/'
        };
        fetch('https://ntfy.sh/', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(ntfyPayload),
          keepalive: true
        }).catch(() => {});
      } catch (e) {}
    }
    telegramNotify(text);
    if (!PUSH_WORKER) return;
    try {
      fetch(PUSH_WORKER, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          secret: PUSH_SECRET,
          to: myRole === 'A' ? 'B' : 'A',
          from: myRole,
          body: String(text || '').slice(0, 140)
        }),
        keepalive: true
      }).catch(() => {});
    } catch (e) {}
  }
  function telegramNotify(text) {
    if (!TG_TOKEN || !TG_CHAT) return;
    if (myRole === TG_ROLE) return;
    const body = String(text || '').slice(0, 500);
    if (!body) return;
    const msg = (myName ? ('رسالة من ' + myName + ':\n') : '') + body;
    try {
      fetch('https://api.telegram.org/bot' + TG_TOKEN + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'chat_id=' + encodeURIComponent(TG_CHAT) + '&text=' + encodeURIComponent(msg) + '&disable_web_page_preview=true',
        keepalive: true
      }).catch(() => {});
    } catch (e) {}
  }
  function chatFlagFresh(v) {
    if (!v || typeof v !== 'object') return false;
    if (!v.on) return false;
    const ts = Number(v.ts) || 0;
    if (!ts) return false;
    return (Date.now() - ts) < CHAT_FLAG_TTL;
  }
  function writeChatPresence(on) {
    if (!myName) return;
    try {
      db.ref('status/' + myName + '/chat')
        .set(on ? { on: 1, ts: Date.now() } : null)
        .catch(() => {});
    } catch (e) {}
  }
  function stopChatHeartbeat() {
    if (chatPresenceTimer) { clearInterval(chatPresenceTimer); chatPresenceTimer = 0; }
  }
  function startChatHeartbeat() {
    stopChatHeartbeat();
    /* Keeps the timestamp fresh while the chat stays open, so the other side
       can tell "really inside the chat" from "app was killed with chat open". */
    chatPresenceTimer = setInterval(() => {
      if (!document.hidden && isChatOpen()) writeChatPresence(true);
      else stopChatHeartbeat();
    }, 60000);
  }
  function markChatPresence(on) {
    if (!myName) return;
    const v = !!on;
    if (chatPresenceOn === v) {
      if (v) writeChatPresence(true);
      return;
    }
    chatPresenceOn = v;
    writeChatPresence(v);
    if (v) startChatHeartbeat(); else stopChatHeartbeat();
  }
  try {
    window.addEventListener('pagehide', () => {
      stopChatHeartbeat();
      if (chatPresenceOn) { chatPresenceOn = false; writeChatPresence(false); }
    });
  } catch (e) {}

  function pushDiag(extra) {
    try {
      const info = {
        stand: isStandaloneMode(),
        perm: ('Notification' in window) ? Notification.permission : 'none',
        pushMgr: ('PushManager' in window),
        sw: !!swReg,
        ios: isIOSDevice(),
        ua: String(navigator.userAgent || '').slice(0, 120),
        build: APP_BUILD,
        ts: Date.now()
      };
      if (extra) Object.assign(info, extra);
      db.ref('push_diag/' + (myName || 'anon')).update(info).catch(() => {});
    } catch (e) {}
  }

  async function toggleNotify(on) {
    if (!on || !notifSupported()) { setSetting('notify', false); return; }
    let perm = Notification.permission;
    if (perm === 'default') {
      try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
    }
    setSetting('notify', perm === 'granted');
    if (perm === 'granted') initPush();
  }

  function maybeAskNotifPermission() {
    if (notifAsked || !settings.notify || !notifSupported() || Notification.permission !== 'default') return;
    notifAsked = true;
    try { Notification.requestPermission().then((p) => { renderSettingsUI(); if (p === 'granted') initPush(); }).catch(() => {}); } catch (e) {}
  }

  function openChatFromNotif() {
    try { window.focus(); } catch (e) {}
    if (!$('chatBox').classList.contains('open')) toggleChat();
  }

  function notifyIncoming(data, count) {
    if (isChatOpen()) return;
    if (!settings.notify || !notifSupported() || Notification.permission !== 'granted') return;
    const hide = settings.hideNotif;
    const title = hide ? 'رسالة جديدة' : (data.user || 'رسالة جديدة');
    const body = hide ? '' : (count > 1 ? count + ' رسائل جديدة' : String(data.text || '').slice(0, 120));
    const opts = { body: body, tag: 'chat-new', renotify: true, dir: 'rtl', lang: 'ar', vibrate: [80, 40, 80] };
    const direct = () => {
      try {
        const n = new Notification(title, opts);
        n.onclick = () => { try { n.close(); } catch (e) {} openChatFromNotif(); };
        lastNotif = n;
      } catch (e) {}
    };
    if (!swReg) { direct(); return; }
    let done = false;
    const to = setTimeout(() => { if (!done) { done = true; direct(); } }, 1500);
    swReg.showNotification(title, opts).then(() => { done = true; clearTimeout(to); })
      .catch(() => { clearTimeout(to); if (!done) { done = true; direct(); } });
  }

  function clearNotifs() {
    try { if (swReg && swReg.getNotifications) swReg.getNotifications().then((l) => l.forEach((n) => n.close())).catch(() => {}); } catch (e) {}
    if (lastNotif) { try { lastNotif.close(); } catch (e) {} lastNotif = null; }
  }

  function setSetting(key, val) {
    settings[key] = (key === 'accent') ? String(val).toLowerCase() : val;
    saveSettings();
    applySettings();
    renderSettingsUI();
    if (key === 'sound' && val) playSoftSound();
  }
  function changeTaps(d) { setSetting('taps', Math.min(15, Math.max(1, settings.taps + d))); }
  function resetSettings() { settings = Object.assign({}, DEFAULT_SETTINGS); saveSettings(); applySettings(); renderSettingsUI(); }

  /* Free-plan cleanup: removes old text/voice messages, their media payloads,
     and old tap markers. Image/video messages are intentionally kept so the
     photo/video album ("كل الوسائط") still works. */
  async function cleanupOldMessages() {
    const btn = $('csCleanBtn');
    if (btn && btn.disabled) return;
    const ok = confirm('سيتم حذف الرسائل والملاحظات الصوتية الأقدم من ٢٤ ساعة.\nالصور والفيديو القديمة بتفضل محفوظة ومنشوفة في ألبوم «كل الوسائط».\nمتابعة؟');
    if (!ok) return;
    if (btn) { btn.disabled = true; btn.textContent = 'عم ننظّف…'; }
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    try {
      const snap = await db.ref('chat_messages').orderByChild('timestamp').endAt(cutoff).once('value');
      const upd = {}, mediaDel = {};
      let bytes = 0, n = 0;
      snap.forEach((ch) => {
        const m = ch.val() || {};
        const t = m.type;
        if (t === 'image' || t === 'video') return;
        upd[ch.key] = null;
        bytes += JSON.stringify(m).length + String(m.mid || '').length;
        if (m.mid) mediaDel[m.mid] = null;
        n++;
      });
      if (n) await db.ref('chat_messages').update(upd);
      if (Object.keys(mediaDel).length) await db.ref('chat_media').update(mediaDel);

      let tapsN = 0;
      try {
        const tsnap = await db.ref('taps').orderByChild('t').endAt(cutoff).once('value');
        const tupd = {};
        tsnap.forEach((ch) => { tupd[ch.key] = null; tapsN++; });
        if (tapsN) await db.ref('taps').update(tupd);
      } catch (e) {}

      Object.keys(mediaDel).forEach((k) => { try { mediaCache.delete(k); } catch (e) {} try { videoUrls.delete(k); } catch (e) {} });
      recentMediaCache = null;
      chatToast('تم حذف ' + n + ' رسالة قديمة' + (tapsN ? ' و' + tapsN + ' تفاعل' : '') + '. الصور والفيديو سليمة.');
      try { refreshPlanStorage(true); } catch (e) {}
    } catch (e) {
      chatToast('تعذّر التنظيف: ' + (e && e.message ? e.message : 'خطأ'));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'مسح الرسائل والصوت القديم (أكثر من ٢٤ ساعة)'; }
    }
  }

  /* ---- Firebase plan storage (synced with the actual عدلو node) ---------- */
  const PLAN_LIMIT = 1073741824; // Firebase Spark plan: 1 GB RTDB storage
  const MEDIA_TTL_DAYS = 7;      // media older than this is removed by the cleanup button
  let planAt = 0, planBusy = false;
  function jsonBytes(v) {
    try {
      const s = JSON.stringify(v);
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
      return s.length;
    } catch (e) { return 0; }
  }
  /* Firebase SDK once() on the whole /عدلو node hangs on a phone: chat_media
     holds full data-URL images, so the socket never finishes the snapshot.
     The REST shallow endpoint gives us the key list instantly; we measure the
     text nodes exactly and sample the media nodes instead of downloading every
     image just to draw a percentage ring. */
  const RTDB_REST = 'https://chatapp-e436f-default-rtdb.firebaseio.com/' + encodeURIComponent(ROOT_NODE);
  async function restRead(path, ms, raw) {
    const [pure, qs] = String(path || '').split('?');
    const parts = pure ? pure.split('/').filter(Boolean).map(encodeURIComponent) : [];
    const url = RTDB_REST + (parts.length ? '/' + parts.join('/') : '') + '.json' + (qs ? '?' + qs : '');
    const ctl = ('AbortController' in window) ? new AbortController() : null;
    const to = ctl ? setTimeout(() => ctl.abort(), ms || 7000) : 0;
    try {
      const r = await fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return raw ? await r.text() : await r.json();
    } finally { if (to) clearTimeout(to); }
  }
  const strBytes = (s) => {
    s = String(s || '');
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
    return s.length;
  };

  let msgMeasure = null, msgMeasureAt = 0;
  async function measureMessages(force) {
    if (!force && msgMeasure && Date.now() - msgMeasureAt < 45000) return msgMeasure;
    const txt = await restRead('/chat_messages', 10000, true);
    let obj = {};
    try { obj = JSON.parse(txt) || {}; } catch (e) { obj = {}; }
    let msgs = 0, words = 0;
    Object.keys(obj).forEach((k) => {
      const m = obj[k];
      if (!m || m.deleted) return;
      msgs++;
      const t = String(m.text || m.gift || '').trim();
      if (t) words += t.split(/\s+/).filter(Boolean).length;
    });
    msgMeasure = { bytes: strBytes(txt), msgs: msgs, words: words };
    msgMeasureAt = Date.now();
    return msgMeasure;
  }
  function paintCounts() {
    const mEl = $('stMsgs'), wEl = $('stWords');
    if (mEl) mEl.textContent = msgMeasure ? msgMeasure.msgs.toLocaleString('ar') : '…';
    if (wEl) wEl.textContent = msgMeasure ? msgMeasure.words.toLocaleString('ar') : '…';
  }
  async function measureMedia() {
    const shallow = await restRead('/chat_media?shallow=true', 5000);
    const keys = Object.keys(shallow || {});
    if (!keys.length) return { bytes: 0, count: 0, kinds: [] };
    const at = [0, Math.floor(keys.length / 2), keys.length - 1];
    const picks = at.filter((v, i) => v >= 0 && at.indexOf(v) === i).map((i) => keys[i]);
    const samples = await Promise.all(picks.map((k) => restRead('/chat_media/' + k, 4500).then((m) => ({ b: strBytes(JSON.stringify(m)), k: m && m.k })).catch(() => null)));
    const good = samples.filter((x) => x && x.b > 0);
    const avg = good.length ? good.reduce((a, x) => a + x.b, 0) / good.length : 0;
    return { bytes: Math.round(avg * keys.length), count: keys.length, kinds: good.map((x) => x.k) };
  }
  async function refreshPlanStorage(force) {
    if (planBusy) return;
    if (!force && Date.now() - planAt < 45000) return;
    planBusy = true;
    const note = $('planNote'), pctEl = $('planPct');
    if (note) note.textContent = 'عم نحسب المساحة من «عدلو»…';
    if (pctEl) pctEl.textContent = '…';
    try {
      const rootKeys = Object.keys(await restRead('?shallow=true', 6000) || {});
      const [msg, media, others] = await Promise.all([
        measureMessages(force),
        measureMedia().catch(() => ({ bytes: 0, count: 0 })),
        Promise.all(rootKeys.filter((k) => k !== 'chat_messages' && k !== 'chat_media').map((k) =>
          restRead('/' + k, 6000, true).then(strBytes).catch(() => 0)))
          .then((sizes) => sizes.reduce((a, b) => a + b, 0))
      ]);
      paintCounts();
      const parts = { image: 0, video: 0, audio: 0, messages: msg.bytes, other: others + media.bytes };
      /* Same five-way breakdown, but only from the 3 samples already fetched —
         no second wave of image downloads just to draw the bars. */
      {
        const tally = { image: 0, video: 0, audio: 0, other: 0 };
        (media.kinds || []).forEach((k) => {
          if (k === 'image') tally.image++;
          else if (k === 'video') tally.video++;
          else if (k === 'audio' || k === 'voice') tally.audio++;
          else tally.other++;
        });
        const sum = tally.image + tally.video + tally.audio + tally.other;
        if (sum) {
          parts.image = Math.round(media.bytes * tally.image / sum);
          parts.video = Math.round(media.bytes * tally.video / sum);
          parts.audio = Math.round(media.bytes * tally.audio / sum);
          parts.other = others + Math.round(media.bytes * tally.other / sum);
        }
      }
      const total = msg.bytes + media.bytes + others;
      const pct = Math.min(100, (total / PLAN_LIMIT) * 100);
      const shown = (total > 0 && pct < 0.1 ? '<0.1' : pct.toFixed(1)) + '%';
      if (pctEl) pctEl.textContent = (media.count ? '≈' : '') + shown;
      const ring = $('planRingFg');
      if (ring) {
        const C = 2 * Math.PI * 52;
        ring.style.strokeDasharray = C.toFixed(2);
        ring.style.strokeDashoffset = (C * (1 - pct / 100)).toFixed(2);
        ring.style.stroke = pct >= 85 ? '#e53935' : (pct >= 60 ? '#f57c00' : 'var(--chat-accent,#e91e63)');
      }
      const rows = [
        ['صور', parts.image, '#e91e63'],
        ['فيديو', parts.video, '#8e24aa'],
        ['صوت', parts.audio, '#00897b'],
        ['رسائل', parts.messages, '#f9a825'],
        ['أخرى', parts.other, '#90a4ae']
      ];
      const bd = $('planBreakdown');
      if (bd) bd.innerHTML = rows.map((r) => {
        const f = total > 0 ? (r[1] / total) * 100 : 0;
        const lab = (f > 0 && f < 0.1 ? '<0.1' : f.toFixed(1)) + '%';
        return '<div class="plan-br"><i class="dot" style="background:' + r[2] + '"></i><span class="lbl">' + r[0] + '</span><span class="track"><i style="width:' + f.toFixed(1) + '%;background:' + r[2] + '"></i></span><em>' + lab + '</em></div>';
      }).join('');
      if (note) note.textContent = (media.count ? 'تقدير سريع (≈): الرسائل دقيقة والوسائط من عيّنة ' + media.count + ' عنصر · ' : '') +
        'آخر تحديث ' + new Date().toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
      planAt = Date.now();
    } catch (e) {
      if (note) note.textContent = 'ما قدرنا نقرأ المساحة: ' + (e && e.message ? e.message : 'خطأ') + ' — اضغط ↻ للمحاولة.';
      if (pctEl) pctEl.textContent = '!';
    } finally { planBusy = false; }
  }

  async function cleanupOldMedia() {
    const btn = $('csCleanMediaBtn');
    if (btn && btn.disabled) return;
    const ok = confirm('سيتم حذف الصور والفيديو والملاحظات الصوتية الأقدم من أسبوع، مع رسائلها.\nكل شي أحدث من أسبوع بيفضل منشوف.\nمتابعة؟');
    if (!ok) return;
    if (btn) { btn.disabled = true; btn.textContent = 'عم نحذف الوسائط القديمة…'; }
    const cutoff = Date.now() - MEDIA_TTL_DAYS * 24 * 60 * 60 * 1000;
    try {
      const msnap = await db.ref('chat_media').orderByChild('t').endAt(cutoff).once('value');
      const ids = {}; let freed = 0;
      msnap.forEach((ch) => { ids[ch.key] = 1; freed += jsonBytes(ch.val()); });
      const keys = Object.keys(ids);
      if (!keys.length) { chatToast('ما فيه صور أو فيديو أقدم من أسبوع'); return; }
      const msgsnap = await db.ref('chat_messages').orderByChild('timestamp').endAt(cutoff).once('value');
      const mupd = {};
      msgsnap.forEach((ch) => {
        const m = ch.val() || {};
        if ((m.mid && ids[m.mid]) || m.type === 'image' || m.type === 'video' || m.type === 'audio' || m.type === 'voice') mupd[ch.key] = null;
      });
      const mediaUpd = {};
      keys.forEach((k) => { mediaUpd[k] = null; });
      if (Object.keys(mupd).length) await db.ref('chat_messages').update(mupd);
      await db.ref('chat_media').update(mediaUpd);
      keys.forEach((k) => { try { mediaCache.delete(k); } catch (e) {} try { videoUrls.delete(k); } catch (e) {} });
      recentMediaCache = null; allMediaGen++;
      chatToast('تم حذف ' + keys.length + ' ملف وسائط قديم و' + Object.keys(mupd).length + ' رسالة (~' + usageBytes(freed) + '). الأحدث من أسبوع سليمة.');
      try { refreshPlanStorage(true); } catch (e) {}
    } catch (e) {
      chatToast('تعذّر حذف الوسائط: ' + (e && e.message ? e.message : 'خطأ'));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'مسح الصور والفيديو القديم (أكثر من أسبوع)'; }
    }
  }

  /* Automatic cleanup. The two manual buttons worked, but nothing ever ran
     unless someone opened settings and pressed them — so old messages and
     media just kept piling up in the free Firebase plan. Same rules as the
     buttons: text/voice older than 24h, everything older than 7 days. */
  let autoCleanBusy = false;
  async function autoCleanupOldData() {
    if (autoCleanBusy) return;
    autoCleanBusy = true;
    try {
      const now = Date.now();
      const cut24 = now - 24 * 60 * 60 * 1000;
      const cut7 = now - MEDIA_TTL_DAYS * 24 * 60 * 60 * 1000;
      const [oldAll, oldText, media, taps] = await Promise.all([
        db.ref('chat_messages').orderByChild('timestamp').endAt(cut7).once('value'),
        db.ref('chat_messages').orderByChild('timestamp').endAt(cut24).once('value'),
        db.ref('chat_media').orderByChild('t').endAt(cut7).once('value'),
        db.ref('taps').orderByChild('t').endAt(cut24).once('value')
      ]);
      const msgUpd = {}, mediaUpd = {}, tapUpd = {}, mids = {};
      media.forEach((ch) => { mediaUpd[ch.key] = null; mids[ch.key] = 1; });
      oldAll.forEach((ch) => { msgUpd[ch.key] = null; });
      oldText.forEach((ch) => {
        const m = ch.val() || {};
        msgUpd[ch.key] = null;
        if (m.mid && !mids[m.mid] && (m.type === 'voice' || m.type === 'audio')) mediaUpd[m.mid] = null;
      });
      taps.forEach((ch) => { tapUpd[ch.key] = null; });
      if (Object.keys(msgUpd).length) await db.ref('chat_messages').update(msgUpd);
      if (Object.keys(mediaUpd).length) await db.ref('chat_media').update(mediaUpd);
      if (Object.keys(tapUpd).length) await db.ref('taps').update(tapUpd);
      Object.keys(mediaUpd).forEach((k) => { try { mediaCache.delete(k); } catch (e) {} try { videoUrls.delete(k); } catch (e) {} });
      recentMediaCache = null;
      if (Object.keys(msgUpd).length || Object.keys(mediaUpd).length) {
        diagAdd('autoclean', Object.keys(msgUpd).length + '/' + Object.keys(mediaUpd).length);
      }
    } catch (e) {} finally { autoCleanBusy = false; }
  }
  /* `orderByChild('timestamp')` is not indexed on the server, so Firebase
     downloads the whole chat_messages node (thousands of messages with media)
     to sort it locally. That flood starved the live child_added listener and
     was the reason new messages only showed up after a reload. Cleanup is now
     MANUAL ONLY — it runs from the settings buttons, never by a timer. */

  const DEV_KEY = 'chat_dev_v1';
  const DEFAULT_DEV = { on: false, noRead: false, noReadForce: false, myState: 'online', seenOffset: 0, seenAbs: 0 };
  function loadDev() {
    let d = Object.assign({}, DEFAULT_DEV);
    try { Object.assign(d, JSON.parse(localStorage.getItem(DEV_KEY) || '{}')); } catch (e) {}
    d.on = !!d.on;
    d.noRead = !!d.noRead;
    d.noReadForce = !!d.noReadForce;
    d.myState = d.myState === 'offline' ? 'offline' : 'online';
    d.seenOffset = Math.max(0, parseInt(d.seenOffset, 10) || 0);
    d.seenAbs = parseInt(d.seenAbs, 10) || 0;
    return d;
  }
  let dev = loadDev();
  function devSave() { try { localStorage.setItem(DEV_KEY, JSON.stringify(dev)); } catch (e) {} }

  function myStatusPayload() {
    if (dev.on && dev.myState === 'offline') {
      return { state: 'offline', lastSeen: dev.seenAbs || (Date.now() - (dev.seenOffset || 0)) };
    }
    return { state: 'online', lastSeen: firebase.database.ServerValue.TIMESTAMP };
  }

  function publishMyStatus() {
    if (!myName) return;
    const ref = db.ref('status/' + myName);
    const offline = dev.on && dev.myState === 'offline';
    try {
      ref.onDisconnect().set(offline
        ? { state: 'offline', lastSeen: dev.seenAbs || (Date.now() - (dev.seenOffset || 0)) }
        : { state: 'offline', lastSeen: firebase.database.ServerValue.TIMESTAMP });
    } catch (e) {}
    ref.set(myStatusPayload());
    chatPresenceOn = null;
    markChatPresence(!document.hidden && isChatOpen());
  }

  function arNum(n) { return String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]); }
  function arAgo(n, one, two, few, many) {
    if (n <= 1) return one;
    if (n === 2) return two;
    if (n <= 10) return arNum(n) + ' ' + few;
    return arNum(n) + ' ' + many;
  }
  function devSeenLabel() {
    const ts = dev.seenAbs || (Date.now() - (dev.seenOffset || 0));
    return 'آخر ظهور: ' + relSeen(ts);
  }

  function devApply() {
    const chip = $('devStatus');
    if (chip) {
      if (dev.on) {
        chip.classList.add('show');
        chip.textContent = (dev.myState === 'offline' ? 'المطوّر: مخفي' : 'المطوّر: متصل') + ' — اضغط لتغيير';
      } else { chip.classList.remove('show'); chip.textContent = ''; }
    }
    const st = $('statusText');
    if (st) st.style.cursor = dev.on ? 'pointer' : 'default';
    const cb = $('dvNoRead');
    if (cb) cb.checked = !!dev.noRead;
    const hint = $('dvStateHint');
    if (hint) hint.textContent = dev.myState === 'offline' ? ('غير متصل · ' + devSeenLabel()) : 'متصل الآن';
    if ($('devSheet').classList.contains('open')) devSheetRender();
  }

  function devSet(key, val) { dev[key] = val; devSave(); devApply(); }

  function openDevPanel() {
    devApply();
    $('devPanel').classList.add('open');
    try { if (navigator.vibrate) navigator.vibrate(35); } catch (_) {}
  }
  function closeDevPanel() { $('devPanel').classList.remove('open'); closeDevSheet(); }
  function openDevSheet() { devSheetRender(); $('devSheet').classList.add('open'); }
  function closeDevSheet() { $('devSheet').classList.remove('open'); }

  function dtLocalValue(ts) {
    const d = ts ? new Date(ts) : new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function devSheetRender() {
    const c = $('devSheetCard');
    if (!c) return;
    const presets = [[0, 'الآن'], [5 * 60000, 'قبل ٥ دقائق'], [3600000, 'قبل ساعة'], [3 * 3600000, 'قبل ٣ ساعات'], [86400000, 'أمس']];
    let html = '<h3>حالتي الظاهرة</h3><div style="font-size:12.5px;color:#6b7280;margin-bottom:4px">هيك بيشوفك الطرف الآخر</div>';
    html += '<button class="dv-opt' + (dev.myState === 'online' ? ' on' : '') + '" data-act="setDevState" data-arg1="online"><span class="ic ic-on"></span> متصل الآن</button>';
    html += '<button class="dv-opt' + (dev.myState === 'offline' ? ' on' : '') + '" data-act="setDevState" data-arg1="offline"><span class="ic ic-off"></span> غير متصل (مخفي)</button>';
    if (dev.myState === 'offline') {
      html += '<div class="dv-sub">شو بدك يطلع «آخر ظهور»؟</div>';
      for (let i = 0; i < presets.length; i++) {
        const on = !dev.seenAbs && (dev.seenOffset || 0) === presets[i][0];
        html += '<button class="dv-opt' + (on ? ' on' : '') + '" data-act="setDevSeen" data-arg1="' + escapeHtml(String(presets[i][0])) + '">' + presets[i][1] + '</button>';
      }
      html += '<div class="dv-sub">أو وقت مخصص</div>';
      html += '<input type="datetime-local" id="dvSeenAt" class="dv-dt" value="' + dtLocalValue(dev.seenAbs) + '">';
      html += '<button class="dv-opt' + (dev.seenAbs ? ' on' : '') + '" data-act="applyDevSeenCustom"><span class="ic ic-clock"></span> تثبيت الوقت المخصص</button>';
    }
    html += '<button class="ds-close" data-act="closeDevSheet">تم</button>';
    c.innerHTML = html;
  }

  function setDevState(s) {
    dev.myState = s === 'offline' ? 'offline' : 'online';
    if (dev.myState === 'offline' && !dev.seenOffset && !dev.seenAbs) dev.seenOffset = 5 * 60000;
    devSave();
    publishMyStatus();
    devApply();
  }
  function setDevSeen(off) { dev.seenOffset = off; dev.seenAbs = 0; devSave(); publishMyStatus(); devApply(); }
  function applyDevSeenCustom() {
    const el = $('dvSeenAt');
    if (!el || !el.value) return;
    const t = new Date(el.value).getTime();
    if (!t || isNaN(t)) return;
    dev.seenAbs = t; dev.seenOffset = 0;
    devSave();
    publishMyStatus();
    devApply();
  }

  function devOff() {
    dev = Object.assign({}, DEFAULT_DEV);
    devSave();
    publishMyStatus();
    closeDevPanel();
    devApply();
    chatToast('تم إيقاف وضع المطور');
  }

  let csHeavyTimer = 0;
  function openSettings() {
    const sheet = $('chatSettings');
    if (!sheet) return;
    /* One tap must feel instant: show the sheet at once, let the browser paint
       it, and only then fill the heavy media/usage blocks. While the sheet is
       up the chat behind it stops animating (body.cs-open), which is what used
       to make "open from inside the chat" feel sluggish. */
    document.body.classList.add('cs-open');
    sheet.classList.add('open');
    document.body.style.overflow = 'hidden';
    /* Kick the async data reads in this same task. They never block painting;
       putting them inside rAF used to leave the numbers empty whenever the
       browser delayed that frame (background tab, low-power mode, headless). */
    try { refreshPlanStorage(); } catch (e) {}
    try { refreshStats(); } catch (e) {}
    requestAnimationFrame(() => {
      try {
        renderSettingsUI();
        renderProfile();
        devApply();
      } catch (e) {}
      const ph = $('pfHint');
      if (ph && !nickTimer) ph.textContent = myRole ? ('أنت المستخدم ' + myRole) : '';
    });
    clearTimeout(csHeavyTimer);
    csHeavyTimer = setTimeout(() => {
      if (!sheet.classList.contains('open')) return;
      try { renderMediaPreview(true); } catch (e) {}
      setTimeout(() => {
        if (!sheet.classList.contains('open')) return;
        try { sizeAllMediaGrids(); } catch (e) {}
      }, 180);
    }, 420);
  }
  function closeSettings() {
    const sheet = $('chatSettings');
    if (sheet) sheet.classList.remove('open');
    document.body.classList.remove('cs-open');
    clearTimeout(csHeavyTimer);
    document.body.style.overflow = $('chatBox').classList.contains('open') ? 'hidden' : '';
  }

  (function () {
    const el = $('settingsTrigger');
    if (!el) return;
    let n = 0, t = null;
    el.addEventListener('click', () => {
      n++;
      clearTimeout(t);
      if (n >= settings.taps) {
        n = 0;
        try { if (navigator.vibrate) navigator.vibrate(40); } catch (_) {}
        openSettings();
        return;
      }
      t = setTimeout(() => { n = 0; }, 600);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  })();

  /* ---------- biometric lock (single device owner) ---------- */
  var BIO_KEY = 'chat_bio_v1';
  let bioBusy = false;

  function bioSupported() {
    try {
      return !!(window.isSecureContext && window.PublicKeyCredential &&
        navigator.credentials &&
        typeof navigator.credentials.create === 'function' &&
        typeof navigator.credentials.get === 'function');
    } catch (e) { return false; }
  }
  function bioB64(buf) {
    const b = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function bioBuf(s) {
    s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bioRecord() {
    try {
      const raw = localStorage.getItem(BIO_KEY);
      if (!raw) return null;
      let r = null;
      try { r = JSON.parse(raw); } catch (e) { r = raw; }
      const id = (r && typeof r === 'object') ? r.id : r;
      return (typeof id === 'string' && id.length > 8) ? { id: id } : null;
    } catch (e) { return null; }
  }
  function bioStore(rec) { try { localStorage.setItem(BIO_KEY, JSON.stringify(rec)); } catch (e) {} }
  /* A credential that vanished from this browser must not silently unlock the
     chat. The owner can always re-link or switch the option off from Settings. */
  function bioChallenge() {
    const c = new Uint8Array(32);
    (window.crypto || window.msCrypto).getRandomValues(c);
    return c;
  }

  async function bioRegister() {
    if (!bioSupported()) throw new Error('unsupported');
    const cred = await navigator.credentials.create({
      publicKey: {
        challenge: bioChallenge(),
        rp: { name: 'البرنامج الصحي' },
        user: { id: bioChallenge().slice(0, 16), name: 'owner', displayName: 'صاحب الجهاز' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 60000,
        attestation: 'none'
      }
    });
    if (!cred || !cred.rawId) throw new Error('no-credential');
    bioStore({ id: bioB64(cred.rawId), ts: Date.now() });
    return true;
  }

  async function bioVerify() {
    const rec = bioRecord();
    /* Fail closed: if the option is on, nothing opens without a real check. */
    if (!bioSupported() || !rec) return false;
    const cred = await navigator.credentials.get({
      publicKey: {
        challenge: bioChallenge(),
        allowCredentials: [{ type: 'public-key', id: bioBuf(rec.id) }],
        userVerification: 'required',
        timeout: 60000
      }
    });
    return !!cred;
  }

  /* Silently asks the OS for fingerprint / Face ID. Nothing is drawn on the page;
     if verification fails or is cancelled the action simply does not run. */
  function bioGate(next, onFail) {
    if (!settings.bio) { next(); return; }
    if (bioBusy) return;
    bioBusy = true;
    bioVerify().then((ok) => {
      bioBusy = false;
      if (ok) next();
      else if (onFail) onFail();
    }).catch(() => { bioBusy = false; if (onFail) onFail(); });
  }

  function renderBioSettings() {
    const chk = $('csBio'), hint = $('csBioHint'), row = $('csBioRelinkRow');
    if (!chk) return;
    const ok = bioSupported();
    const has = !!bioRecord();
    chk.checked = !!(settings.bio && ok);
    chk.disabled = !ok;
    if (hint) {
      if (!ok) hint.textContent = 'هذا المتصفح أو الجهاز لا يدعم البصمة، أو أن الصفحة لا تعمل عبر اتصال آمن (HTTPS).';
      else if (settings.bio && !has) hint.textContent = 'البصمة مفعّلة بس التسجيل مش موجود على هذا الجهاز. الدردشة رح تضل مقفلة — اضغط «ربط البصمة من جديد» أو طفّي الخيار.';
      else hint.textContent = 'الفتح بيضل عادي بعدد الكبسات، والبصمة بتطلع قبل الضغطة الأخيرة (10 ← 9، 5 ← 4، 3 ← 2). إذا طابقت بتفتح، وإذا لا ما بتفتح حتى لو كمّلت العدد. ما في أي عنصر تابع للبصمة على الصفحة.';
    }
    if (row) row.style.display = (ok && settings.bio) ? 'flex' : 'none';
  }

  async function bioRelink() {
    if (!bioSupported()) return;
    const btn = $('csBioRelink');
    if (btn) btn.disabled = true;
    try {
      await bioRegister();
      setSetting('bio', true);
      chatToast('تم ربط البصمة من جديد ✓');
    } catch (e) {
      chatToast((e && e.name === 'NotAllowedError') ? 'تم إلغاء الربط' : 'تعذّر ربط البصمة');
    } finally {
      if (btn) btn.disabled = false;
      renderBioSettings();
    }
  }

  async function toggleBio(on) {
    const chk = $('csBio');
    if (!on) { setSetting('bio', false); return; }
    if (!bioSupported()) {
      setSetting('bio', false);
      chatToast('البصمة غير مدعومة على هذا الجهاز');
      return;
    }
    if (chk) chk.disabled = true;
    try {
      await bioRegister();
      setSetting('bio', true);
      chatToast('تم تفعيل المعايرة الحيوية ✓');
    } catch (e) {
      setSetting('bio', false);
      chatToast((e && e.name === 'NotAllowedError') ? 'تم إلغاء تسجيل البصمة' : 'تعذّر تسجيل البصمة على هذا الجهاز');
    } finally {
      if (chk) chk.disabled = false;
      renderBioSettings();
    }
  }

  let secretTaps = 0, secretTapTimer = null, secretTapBlocked = false;
  function secretTap() {
    /* Normal tap counting stays in charge. With biometric on, the OS fingerprint
       prompt shows one tap before the configured count (10 → 9, 5 → 4, 3 → 2),
       never on the very first tap. Only a match opens the chat. If the check
       fails, the remaining taps are burned so the full count still can't open.
       Closing never asks. */
    if (settings.bio && $('chatBox').classList.contains('open')) {
      secretTaps = 0;
      secretTapBlocked = false;
      clearTimeout(secretTapTimer);
      secretToggle();
      return;
    }
    if (!settings.bio) {
      secretTaps++;
      clearTimeout(secretTapTimer);
      if (secretTaps >= settings.taps) { secretTaps = 0; secretToggle(); return; }
      secretTapTimer = setTimeout(() => { secretTaps = 0; }, 600);
      return;
    }
    if (secretTapBlocked) {
      secretTapBlocked = false;
      secretTaps = 0;
      clearTimeout(secretTapTimer);
      return;
    }
    secretTaps++;
    clearTimeout(secretTapTimer);
    const gateAt = Math.max(1, (parseInt(settings.taps, 10) || 10) - 1);
    if (secretTaps >= gateAt) {
      secretTaps = 0;
      bioGate(secretToggle, () => { secretTapBlocked = true; });
      return;
    }
    secretTapTimer = setTimeout(() => { secretTaps = 0; }, 600);
  }

  function secretToggle() {
    if (window.getSelection) window.getSelection().removeAllRanges();
    toggleChat();
  }

  (function () {
    const ids = ['secretTitle', 'secretLabel'];
    let lpTimer = null, lpFired = false;
    const stop = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
    ids.forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('pointerdown', () => {
        lpFired = false;
        stop();
        lpTimer = setTimeout(() => { lpTimer = null; lpFired = true; openDevPanel(); }, 5000);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => el.addEventListener(ev, stop));
      el.addEventListener('contextmenu', (e) => { stop(); e.preventDefault(); });
    });
    document.addEventListener('click', (e) => {
      const t = e.target && e.target.closest ? e.target.closest('#secretTitle,#secretLabel') : null;
      if (lpFired && t) {
        e.preventDefault();
        e.stopImmediatePropagation();
        lpFired = false;
      }
    }, true);
  })();

  (function () {
    const go = (e) => { if (!dev.on) return; e.preventDefault(); openDevSheet(); };
    const a = $('statusText'), b = $('devStatus');
    if (a) a.addEventListener('click', go);
    if (b) b.addEventListener('click', go);
  })();

  let lockedY = 0;
  function wrapScroller() { return document.querySelector('.wrap'); }
  function toggleChat() {
    const box = $('chatBox');
    const opening = !box.classList.contains('open');
    if (opening && !startChat()) return;
    if (opening) {
      /* The page root is pinned now, so the remembered position lives on .wrap. */
      const w = wrapScroller();
      lockedY = (w ? w.scrollTop : 0) || window.pageYOffset || 0;
      document.body.style.top = '0px';
    }
    box.classList.toggle('open', opening);
    document.documentElement.classList.toggle('chat-open', opening);
    document.body.classList.toggle('chat-open', opening);
    if (!opening) {
      document.body.style.top = '';
      const w = wrapScroller();
      if (w) w.scrollTop = lockedY;
      try { window.scrollTo(0, 0); } catch (e) {}
    }
    if (opening) applyViewport(); else resetViewport();
    syncWatchUI();
    markChatPresence(opening && !document.hidden);
    if (opening) {
      autoMuteStream();
      const list = $('messagesList');
      list.scrollTop = list.scrollHeight;
      if (window.matchMedia && matchMedia('(pointer: fine)').matches) $('chatInput').focus();
      closeGifts();
      checkPendingLove();
      markAllAsRead();
      /* One bounded catch-up on open, then the 8-second health loop takes over. */
      setTimeout(checkMessageHealth, 250);
      clearNotifs();
      maybeAskNotifPermission();
      try { capOnState(); } catch (e) {}
      if (list.scrollHeight <= list.clientHeight + 40) loadOlder();
    } else {
      keepUnread.clear();
      closeMenu();
      closeFxMenu();
      closeCinemaModal();
      closeGamesModal();
      if (gamesLocal || drawLocal || unoLocal) leaveGame();
      closeGifts();
      secretKill();
      stopTyping();
      cancelRecording();
      try { capHide(); } catch (e) {}
    }
  }
  /* The floating X: inside watch mode it exits watch only (back to chat);
     otherwise it closes the chat panel. */
  function fbCloseAction() {
    const box = document.getElementById('chatBox');
    if (box) {
      const cls = box.classList;
      if (cls.contains('cinema') || cls.contains('match')) {
        try { closeWatch(); return; } catch (e) {}
      }
    }
    toggleChat();
  }
  function chatCloseAction() {
    const box = document.getElementById('chatBox');
    if (box) {
      const cls = box.classList;
      if (cls.contains('cinema') || cls.contains('match')) {
        try { closeWatch(); return; } catch (e) {}
      }
    }
    toggleChat();
  }

  function autoPickRole() {
    let done = false;
    const to = setTimeout(() => { if (!done) { done = true; openRolePick(); } }, 2200);
    db.ref("status").once("value", (snap) => {
      if (done) return;
      done = true;
      clearTimeout(to);
      const st = snap.val() || {};
      const online = (r) => !!(st[r] && st[r].state === "online");
      const aOn = online("A"), bOn = online("B");
      let pick = "";
      if (aOn && !bOn) pick = "B";
      else if (bOn && !aOn) pick = "A";
      if (pick) pickRole(pick);
      else openRolePick();
    }, () => { if (!done) { done = true; clearTimeout(to); openRolePick(); } });
  }

  function openRolePick() {
    const el = $('rolePick');
    if (!el) return;
    el.classList.add('open');
    /* Each button previews that role's OWN saved identity first, then falls
       back to what the other device published. This is what lets someone pick
       B and see B's name/picture instead of the name they used for A. */
    const generic = { A: 'المستخدم الأول', B: 'المستخدم الثاني' };
    const paint = (all) => {
      ['A', 'B'].forEach((r) => {
        const btn = el.querySelector('[data-role="' + r + '"]');
        if (!btn) return;
        const loc = (myRole === r) ? { nick: myProf.nick || '', ava: myProf.ava || '' } : pfReadKey(PF_KEY + '_' + r);
        const rem = (all && all[r]) || {};
        const nick = String(loc.nick || rem.nick || '');
        const ava = String(loc.ava || rem.ava || '');
        const sub = btn.querySelector('span');
        if (sub) sub.textContent = nick || generic[r];
        const b = btn.querySelector('b');
        if (b) {
          if (ava) { b.classList.add('rp-ava'); b.style.backgroundImage = 'url("' + ava + '")'; b.textContent = ''; }
          else { b.classList.remove('rp-ava'); b.style.backgroundImage = ''; b.textContent = r; }
        }
      });
    };
    paint(null);
    db.ref('profiles').once('value', (snap) => paint(snap.val() || {}), () => {});
  }
  function closeRolePick() { const el = $('rolePick'); if (el) el.classList.remove('open'); }

  function migrateOldUser(oldName, role) {
    if (!oldName || oldName === role) return;
    /* Switching roles on the same phone must never rewrite the other party's
       messages as mine. Only legacy (non A/B) names are migrated. */
    if (oldName === 'A' || oldName === 'B') return;
    const flag = 'chat_mig_' + role + '_' + oldName;
    try { if (localStorage.getItem(flag)) return; localStorage.setItem(flag, '1'); } catch (e) {}
    db.ref('chat_messages').orderByChild('user').equalTo(oldName).once('value', (snap) => {
      const up = {};
      snap.forEach((ch) => { const v = ch.val(); if (v && v.user === oldName) up[ch.key + '/user'] = role; });
      if (Object.keys(up).length) db.ref('chat_messages').update(up).then(() => {}, () => {});
    }, () => {});
  }

  function pickRole(role) {
    const r = (role === 'B') ? 'B' : 'A';
    const oldName = localStorage.getItem('chat_user') || '';
    const prevRole = myRole;
    myRole = r;
    myName = r;
    try {
      localStorage.setItem('chat_role', r);
      localStorage.removeItem('chat_user');
    } catch (e) {}
    /* Load this role's own saved name/picture before the profile listeners
       start, so switching roles on one phone never leaks the other identity. */
    if (prevRole !== r) { loadProfLocal(r); lastPushed = ''; }
    /* Re-map peer/self against the live role right away instead of waiting for
       the next Firebase snapshot (on first launch the listener may have run
       while myRole was still empty, leaving A looking at its own profile). */
    try { refreshProfiles(); } catch (e) {}
    closeRolePick();
    try { migrateOldUser(oldName, r); } catch (e) {}
    if (!startChat()) return;
    renderProfile();
    if (!$('chatBox').classList.contains('open')) toggleChat();
  }

  (function () {
    const box = $('rolePick');
    if (!box) return;
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-role]');
      if (b) pickRole(b.dataset.role);
    });
  })();

  function startChat() {
    if (chatStarted) return true;
    if (!myRole) { autoPickRole(); return false; }
    myName = myRole;
    chatStarted = true;
    /* One broken listener must never abort the rest of the chat startup. */
    const safeInit = (fn) => { try { fn(); } catch (e) { try { console.warn('chat init skipped:', e); } catch (_) {} } };
    safeInit(listenMessages);
    safeInit(trackPresence);
    safeInit(trackTyping);
    safeInit(trackWatch);
    safeInit(listenGames);
    safeInit(listenMusic);
    safeInit(listenVoiceNow);
    safeInit(listenApology);
    safeInit(listenProfiles);
    safeInit(listenPinned);
    safeInit(pushProfile);
    safeInit(renderProfile);
    return true;
  }

  const _timeFmt = new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' });
  const _dateFmt = new Intl.DateTimeFormat('ar-EG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  function formatTime(ts) { return _timeFmt.format(ts); }
  function formatDate(ts) { return _dateFmt.format(ts); }
  function relSeen(ts) {
    const t = Number(ts) || 0;
    if (!t) return '';
    const off = (typeof serverOffset === 'number') ? serverOffset : 0;
    const diff = Math.max(0, Date.now() - t + off);
    const sec = Math.floor(diff / 1000);
    if (sec < 60) return 'قبل لحظات';
    const m = Math.floor(sec / 60);
    if (m < 60) return 'قبل ' + arAgo(m, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة');
    const h = Math.floor(m / 60);
    if (h < 24) {
      const rest = m % 60;
      const head = 'قبل ' + arAgo(h, 'ساعة', 'ساعتين', 'ساعات', 'ساعة');
      return rest ? head + ' و' + arAgo(rest, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة') : head;
    }
    return formatDate(t) + ' · ' + formatTime(t);
  }
  function msgTime(data) {
    if (data && typeof data.timestamp === 'number') return formatTime(data.timestamp);
    return (data && data.time) || '';
  }

  devApply();

  function buildMsg(text, extra) {
    trackUp(300 + String(text || '').length * 2);
    if (!(extra && extra.fxOnly)) countMsg();
    const now = Date.now();
    const msg = {
      user: myName,
      dev: myDevId,
      text: text,
      time: formatTime(now),
      date: formatDate(now),
      read: false,
      timestamp: firebase.database.ServerValue.TIMESTAMP
    };
    if (extra) Object.assign(msg, extra);
    if (replyingTo) msg.replyTo = replyingTo;
    return msg;
  }

  function sendMsg() {
    if (rec) { stopRecording(true); return; }
    const input = $('chatInput');
    const text = input.value.trim();
    if (text === "") return;
    if (text.charAt(0) === '/') {
      input.value = "";
      syncComposer();
      cancelReply();
      stopTyping();
      try { aiHandle(text.slice(1).trim()); } catch (e) { try { chatToast('تعذّر تشغيل المساعد، جرّب تاني'); } catch (e2) {} }
      return;
    }
    const norm = text.replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 1632).replace(/[\u06F0-\u06F9]/g, (d) => d.charCodeAt(0) - 1776).replace(/[\s\u200b-\u200f\u064b-\u0652\u0640]/g, '').replace(/\u06A9/g, '\u0643').replace(/[\u0622\u0623\u0625]/g, '\u0627');
    const code = (Object.prototype.hasOwnProperty.call(SECRET_VIDEOS, norm) || SECRET_APOLOGY[norm]) ? norm : null;
    db.ref('chat_messages').push(buildMsg(text, code ? { fx: code, fxOnly: 1 } : null));
    if (!code) pushNotify(text);
    input.value = "";
    syncComposer();
    if (code) runFx(code);
    cancelReply();
    stopTyping();
    scrollChatBottom(false);
    try { if (window.LX) window.LX.ok($('chatSend')); } catch (e) {}
  }

  const _ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escapeHtml(text) {
    return text == null ? '' : String(text).replace(/[&<>"']/g, (c) => _ESC[c]);
  }
  /* CSS url() values come from stored/API data: allow only https images and
     raster data URLs, and never quotes/backslashes/whitespace that could
     break out of the url("...") token. */
  function safeCssUrl(u) {
    const s = String(u == null ? '' : u).trim();
    if (!/^(https:|data:image\/)/i.test(s)) return '';
    if (/["'\\\s\u0000-\u001f]/.test(s)) return '';
    return s;
  }

  /* fastly is the mirror that actually resolves on mainland networks (and on
     several MIUI builds that stall on cdn.jsdelivr.net); jsDelivr and unpkg stay
     as backups so one blocked host can never leave a message glyph-less. */
  const AE_MIRRORS = [
    'https://fastly.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/',
    'https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/',
    'https://unpkg.com/emoji-datasource-apple@15.1.2/img/apple/64/'
  ];
  const AE_TWEMOJI = 'https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/';
  let AE_RE = null;
  try {
    AE_RE = new RegExp('(?:\\p{Extended_Pictographic}(?:[\\uFE0F\\u200D\\u20E3]|[\\u{1F3FB}-\\u{1F3FF}]|[\\u{E0020}-\\u{E007F}]|\\p{Extended_Pictographic})*|[\\u{1F1E6}-\\u{1F1FF}][\\u{1F1E6}-\\u{1F1FF}]|[0-9#*]\\uFE0F?\\u20E3)', 'gu');
  } catch (e) {
    /* Old WebViews (MIUI 11 and below) ship a JS engine without Unicode
       property escapes. Without this branch AE_RE stayed null, so every emoji
       was printed as raw text and Xiaomi's missing glyph font showed a box. */
    try {
      AE_RE = new RegExp('(?:[\\uD83C-\\uDBFF][\\uDC00-\\uDFFF](?:[\\uFE0F\\u200D]|[\\uD83C-\\uDBFF][\\uDC00-\\uDFFF])*|[\\u2600-\\u27BF]\\uFE0F?|[\\u2B00-\\u2BFF]\\uFE0F?|[0-9#*]\\uFE0F?\\u20E3)', 'g');
    } catch (e2) { AE_RE = null; }
  }
  let aeRxHtml = null, aeRxText = null, aeRxHyd = null;

  function aeUnified(seq) {
    const out = [];
    for (const ch of seq) {
      const cp = ch.codePointAt(0);
      if (cp === 0xFE0F) continue;
      out.push(cp.toString(16));
    }
    return out.join('-');
  }

const AE_EMOJI = {
  '2764': 'data:image/png;base64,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',
  '1f48b': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAXp0lEQVR4Ae3ZBXBcR7Y38P/pvvcOCkZslCnkcBzGxdDzrpeZmZmZsZaZN7CMYWa2w3HiOAqIbNFoNHyhu8/55iurXrlcsUMvi/5VHTEdmC6daez232u33XbbbTfCP8k1L3ip7svnV1Ji2tna2AVBk9NBJYQ3B8DhH4TWv+Ed+Efa1NFGh1bKPXnnnq/C5vukUu4ES8KEBovMwrkLmrm2M3WhK4prFVq/Yf0kAMaTxLv94vPwj/KUZz+n7ym16ttUrbqWarXViJoZsRaaFAgyH+rwfKP2MmUSk27W5cierl882Gj+BECMFmTzOtus56enJ6sABE8QnVko4B9lv6OOf3FB3GkUhSkwowVEBAiklMQbUkoNZLVeqkTgnINiB2NsaTZsvo0HV93T4fsZa02fmhh/Y31m6rzhxJwGIMYT4AV+gH8UmZvtpsBPKVJAKwQCQCAA+ZDJ0VrttGXZzGcyRL2wFtY5eM51tYE+bbeONtOeXiHOKYRhh6/UU5TvRc0FS6/tb2tbIen0LLQyJtP2IIAmHiW664WvxJNtolHzrdL5/pmJV/RmMt8BhDSA0NqYmRMCfOesaYThT0OQXujp95C1gHOAtRBhEedYM2sWAQEgERjHo1NKXdyXy53iK+ULyBh2N1svON9091ze3HP1MACLXaDr3/QuPNmC0sz+VCy+Om3iA/KefjpEFAGIra2O12oXGpFKlMT3pRRFE8Zdf0g28+s2pfbXRJAkgYtCCDMsS6gJAUQ0MQMiiJintUjGA9ocWojAWjuXSg9LLn8tsrkb4PmjcaMWz1YqdwOYwnboohWr8GRaduiRy4Oo8SupVA72IHkRURAGszCcVWEcX7t+evrlH52eGf/lwWtyM7VKtKqt/W0L2zu/XIvjTZ1BsLo+N1vj2ZlU6Ox9pJRqYz6ERESJkBWBaoVs12oB4EQApQA/YNE6ioxJthrzZgB/xHa8ZqOOJ2rF2udl0uW5paZcWjLTbG7K9g/UMs51bS4WS7pa+ZgXhydAGASA2QHMqCfJ/S5Jok7gsP3S6aPOWbrkD+z5a5d1du0/5Qd/jf3UUM3Y3xFwgFJqzWQSP9Ch1IK6529oS+L968ylLNBLIornO4/5h4fMB5jBcaQAZEORyhzz/diBN+csHq8jnvPCIJskz1Sl4muoXj08MHEXCJdNTm69JpdKvXCpS26IauUj0p6GMEOE0ep4NbG2mmZWw/Xa31pf9/6M8LN/+eCDf1nbt3CoK4m+3tusr5CoGRei5pJ7lff1vUz8eyty3/oo+slgOjOgSL3SsamHRIqArAICLeKjxQHg+SBs0xRxM8y/32DtRuyA3trZicfjHS98WT7fbHxAV8rvdrVqJ9hBKQ2GSGTdNBGlNeAxEKcgXWCBYodmFI2M1+t/HvT9N0+F4WcCwpHtwCFDUbTOW74nltfKZ+l6dRlAHBlz/ybg2b2p1PukNaqlvoVfyxP6lpRLF9XD5lQNGEsA1Uu0Jg0sdNs9BEQEIEJdpDbp3E+HmL8EoIQdeEuVwmN19JEnePla9V2qPPcRrldTIAJIwTqXgIhSWvUrIkAAEs7BCcRasDUInFvUr9RTYI3fJnzKWJycmw+Cp3aQOm6uXJqiVMCKWTkRRZCBdtBK8jxXZdHLw/rXOdf+hxhyryK1XxukKw10ENAuaBEBAyAiGCIuMd+y1fE37nL2bAAhHoY3w4zHanEm/T9qrvQ+btRSSmmACALYyTj+U5qovZBOrxVmIudgrXNsDWnnFG0rgpdlt4acQwY4UgF/MyIjWa2OjKrlDXH/gk2aaBUxIwByHcBeOaLlnqKQatU9M3G81Ah3pyG9DmAAnsx3nYkgrWgAja3O/eYhY74MYHiACDtDX3uM/wme+IxT+wuN2p9RqxwLAhQpJMzGJ9JMVMG2xDsVM4xS4Wi9/lUbNmt9RK/Pi6wm5wBhYP7krlp3egRJ2oieXmO+2h9cOVsoTr1P5g/nEHSF8ryUjaMlGujQRO1ufsTnE4cF4IgQAs0a881Txvx4faXy9+/+9cL43qsv0wAMdoLufP9H8Fg0N6w/phdyrg/uFBAIQN26ibkkHu4Jgr1SIu1zUXiVda7Znske7hqN3w1NT30t0uro/VKpH2WAXsyPKxEhYR6fsfacfq1f51jGq8tW/LinWvkMF6dzAoAAZkBaNG+3JgoRDDOaRHGVebIB3FDX3tkD+x84tOeixW1eFO0NZw9DYlL1mZnvArgJD8PTN96Ax2JoduahTGfHA4UgtUYRWoBcEAwYZ7eMVCrfLwT+MZNx8onbt46PHtHV/bJBT394z0x61cYo+j0zN5ioV/3vDiBQgoUZomMFYI+wmCcn2i1hUgMrWQQtCtuNuBNBU8TWmEfKzl1eZb7UH1g4fMghhw52QE5UtdqneXR4IUdRTlmj2FjEYXPu3Zs2bXi4rZKOA+HR+tG6F66JSjMLJsslfzCf+0KnH6yGUogcF0u1yh1pkfRsGJ43p9TpxUpF93reuj7Is1rdfUro+K+RcHeX1s8gABoA8/wuABInTEoEVmRYA13E3O4A8Pz8hiLSEKlVRe6cY/7dVmMvOmHd8+LFvv80Xa2+DPXaMVKt5CWOIFqjBeQcoiiqjYbNlwE4Fw/D+9SK5Xi0NNtndWv1wXy+7dK6Tbay9lZrpeDbJG3i+K9Q6qCFvv++9mYzq4j+1DRJpQIabgNm2rR+QWJ5/aS15w8odaKAPIGAAChhgghaAU9kGYsgAaQqUqyLDNeYNzWAu8rcOtXD5h2vf+t7I392+vmqXnu7lOcObiUewFpAKVA6A9XRCZ4tAmLRZN74YBjudMy91ifxaCw49sTAr5dWKXHZlKeendZpR4oAa0HG5AOlXzhh7Q/zmfRhhXT6ExlrnjbO7pekqFh0fKUQnVBQ+sCqsxtEEBKhTQkgELAIwIz5jktDxG5h/vOYc9/dIjJ0TRiWAbir199Mw1/9+kFqaNNHUCmvlUY9C+dARIBSiJjriReUO5JkkZiEyFqYON74zYmJOewE7YVH5/enrDuwM4nOVUm4WAkAYYAUOI7AzqEkuKmSyl61MJs9INesnWynp2CS+N7xVhKBUs+wQCYPLC0otRotzEyEFhFuhRIRGEAiACPOnXabse8DMIftnLh6vzV97E4L4mhfcQ6kFARgT2klimCJKk1rx7Og1YodJXGMiUb9awA+jJ3wfrpkCR4N26gPgKQLzAiNafpa+0qcL9ZCByn0tXXup1nKKa3XkJ+CU8SB1nsvInrDqHW/7dP6pdPO/TwNfkcaWEEiQgDmXwFEYBEqMt82Jvhij+fNYQf3T02OV6w5c1E2++q2VGovTQQCqOHs9Gxk7lyQyx3bTrSvtRZwrTAJhMViFzxhwaMR59qmYKKaMnE2MWZarMunID3CDOUHUEEq1630cbAGLolkprXlpUT6O4gOGdBqzglTn1KLi+xOX0T0aTXfdd6WBGIAU8yzE8xf6gDux8NY2N3T1ZnE7ePl0hdTzr2wP50+usPzu32FFDEPJVG0SgPLyFqIMVDWQrFLsAueYodHo+ZcVUTqYO5v13rQOge2FooICVEYheF0Pp1epG3iuUYNBZHeB405XbR+cQeppwFwVpiazN9IiCopogIToRWIRTDl3JYtzn3iamP+ju286KkneQNx+BTMzcYP1WpjGUJhZXvH+6ai6KLpOAks877tnte/wPffCGZiZ2ET48RZwFqtROq7LoAIHo1CELRLI8xZYwDniJ2z5TAcbvO8RVl2Qc2a+8dK9YsLJv4fv9FY6AP7LG8l/6Bzf2QlrkB0sCeyzyKl3qWBtAMQiaAuEk0znz/p3DdvSJIbAThsZ8pPqyWV0psz1py6dyr483AU/1zDZRZlc28vm+S+KEmmy1F0VZ+nT8oLetkYNJJ4dsbaKwaIni4iZewCXdPfj12ZOegwtaBR36dLq3cEcfQmRKGCc2Dn3GSj/ruGyNjCjs6X5jOZxbV6/Xeby+ULBgnv6AKONiLN0VYBQpEH91TqvURUSEQQAklDZKrKfFNZ5G8PGXMegAp28JS+/gMMUdn4wQG9kI/3ZrNHONDQWNj8ZgZ4pgdwsdG4oV3kuDq7saXae2WKXcEZw7PMf58TmXPAXwBcgJ2g8x6hAOXDj0sdUin9Ot2ovkQcQ7Hbttm5ViRJVE+Si8dE/t7Z2ui6mZ8jpM4znjfREYXvMczNKZEfQOTwVqysi9xTEbmxKdhYFt40au2DD7elPe/U55KMj7YlU+NvbveCA8fZ/Xgwm/1Ubzr9TNIalmVkS632mw7htWTtJXONup8T2X+O+Z4B4HlpkQUO4LLI5ZuZXwlgEjvhFUWwK71xklXOLhXnoJihnENskmQijNbnFfWliE5aBhSqcXLGdDY3ttjZd6XiSDEztEguI/LmsVY3Rqz9wGbmTQCawDwi7OjdH/q4l77jjqeJid4546cusyLZxZ73ZuN4FEobrT1fKRlclM+9IwzDKOPcW2Olz7YmKXSJHPCQc1/MA4d2Ej07RdTXQyTYBa+HCLtSrJalJ25MdTMDrWBnoZzTeWF/JrbnW1JTA6ngJT3WfpOc2aqMSbNzHgNoiGDMuUvudO4DAIoDSuER3bLhFbpa+ZokcW+vpw+Zah2KOaVPbQivLybxrb1KHUEE+KB2RZQHO+qGPGeS+dYEWLRQqbV3iLylg/mv7UodXwPVsQv0+/4BPJKm7y1bnc19s4foOb7nkTDLXLUylRIJnMiFxUz2jl5j3p0xyUI331kHYNy5rfdZ+3wAN2Innvmq1/uKqCeK41kAydRVl79gqVa/CIB2iMCJVFgp0trLRETFTCroVyDF1gBhCNdsgOMYjjkqM2/NEi1tAj+bIfr4TVFsxfPqu7pBoo/39mFnnvLUZ5Id2pxxE1uSEUW9a/zgOwt6el9Ino9ofKQpzOQBGQOMCZBVIt2Yn6gagIes/emfw/AdO+7jbz7xFH9Re8cyMzeHhrX7ti5JP2Jmi98B8LvTb7818z89Pd/sJnqjD2gSASkF1hrkeYBSgAhgEnAYwkQRxDkoAEwkjpligQkJ37uX6GOPdHNEv1iwADuzev81Cwqlme9IqRgYZy+dMtZ0efo97cDeyhiwCLBdeZkINP96QmRkyJjnA7gFLauPe5oCwENDm3PL0+ljlrW1fblSq07ONRv1Ht9/StpxcdbaFwDYNF2vvclXtHKp1i/LKrXYEXHJ8W2tHWOVp1QHOQskBjZJIMIgrUFEIGYk1iJiRh24806REwFMYRe82DnszHRxOkajVixAXpUnelZGq3pijLSgCZRaUWwD9lTzXWe0KIUaYGed+/Gbi8Vb0XLni17ePTczvTgXR3u7KDwvxe5kmOTgjLOzKSLrOdehRfranf3wDdXq2/dJBd05pVY5Y6ZF68UgIt85KxFitDh2YOdASiPwUxAI2FqAGQqABdAA1l/FUsQjoBf39GJX+pM4dVI+v25AqY/kmA9SIkQAEpHZBCimgb0cAKUULICQSCaY//CgMe8AMPu+/Y6n9c2tH1Otzc04t4/PfMYYUNw7lfprSqRHAEfMBOeUMWbrljg+seps2yrP+1sWGLBAAlKiISkRQStgWyFKxZHWW/OtAjlrY18kx9ZKIqJKzOUR4GUALsAjoDP6+rAzeyxbeYRMT7ZNhuHdFebuAcIbeohekCNapIjAInBEkPnOhwAmHF8wFEdvft4b31bkhx46ujg5eXNxy8gRyzKZnwiR1cy14Th500Lf+2ynVqeKCNAKsQ4micNyYr58B/NpSwlfWNFaoCrM6wOgLQvaXyBgACqVgvY8OxGGFzFzmwAzncBeRiQZd24oErnnRmu/+mhujr1bkgQP59vfuJA2/uQ9L/UIb0p5+gFmeqDJPDEp8oPeVhE6gEN4fvRFKZhWzFq7YTiOPrDure+aUZs3fUxNTb4zV6l88jXj4z/55YoVfx7w/fcAoMWKXtA6IL/vB5kD8qDF1NMHF0dQW8YyBa0+tlp435pI7ESSjEghAJYIBA6ADgL4ng8S8fq1PmGLtefUBaUS5AYfWLnR8dea7GayQIxHgT62i4uRdUsGP1Wolj/jjKGIeaIM3NsF7AlAK2AARBClEBGhIjI8kiSv3eNFr7lucOyBD9HM5Me5Xs8wMDTebH5o0pjKfrncT7JBsIcjNTndaLy8xnb5IMu3U0GQLzs3EoTNjjTQGTMnI8x/6SHav4uwH4NgROD5PjzPA9DCDHIOsXO1Mee+ea3j7zWsSTqUagJweJTo87t4WvyovoGTF4SNPytjcizCjigkkQwDSohA88mXmIcnjHn3klPXXbqiNPseNTP1MdRrObQoCGbjZP14GP6hvbOzbTAIPkXNpqo16hde32y+6ZAg+GYX0QtmmM/Qvl8oOLeWti1JYyMsfx5U9LKAqNVsDdUKEgExw80f3lYEDcHmrZAXANiIx4jO3sUuMKO9hXuw+1U3cCID2P4CQrRGQ8QWnbt6S5J85rAjj9/Y3ah+xAub7+RGLUPYViAvnUHT2uJs69I0TOLz+0TelBFebpxrTlj7co9ov4VEnxegzFpHytoBiMACKItcOSty9zKt35DWOiXzV+KhSBlASgEZI4KSSGVS5PUA/oLHyKsz4+GoQne+o1r2lUid5w88IQK1wimFEvP9rbH+yQhw5rqDD1uSmpn8pZ9Epxrn4KWz0B2dUJkMXHkOXrPR3W2Tw5w1Sw1zIEQIRLJdoNeNMv+kT6kZH+iFMXDbFTpPdFwCmnLA/eLcvk4EiggWCGdF7skAe007N94ETrvdJOfhcaAPdrRjR0/Zc9+2jpnJL7W6eVwK2E8D2s4fdolSMuvcVaPWfqhz9UF3HczJm6hef+NMozbUn297SpFxbp/vrU2l04W42WBUq1DOKjgHy4xW1/+UJ1pQIDrWioTjzJ8qED2/DTjSbXfH7wCORZoZIl8TQURSaOH5mBH52xbn7m7F2QlwJ4AYj4OXVxo76occ54m8UoAOBcABCEW4yry1FX8fTszXAYwe1ai8pRLHJ+XiKGWj6KwYWJhiDhKRWQ8oxMZEJedGF2i9J5gVRJAH2pVIKAC0SKaT6IVNoJjdLrn5RNkAMxlgiRPxBPjfKXQiCETWgOiLizzvFjwB3nLPw/YWHNB6Vrs4+U5nko4YQFOkXBW5ssJ8eUnkmlbFNwGIX1zoOjJTLr17Lkk+WBEMpkUKrWJc2qf1exSzYgF85nTduXtCwM8BK0kEbUQnAhCaTzYLHEzAnAEEAAm2USJeFlieiDgFiADE80WIWjEnMlRlLuIJou93d2N7yxcN7t9eKf21Nb5eSXBpUfiPm629bvs9/qDWfB+WSf8kA7xyztq33mPtRb1Er02Irlql9RkZooUQATOj6NwVdaLrFhN9wAPSIgIGxAJNDWSpBfOHngCIRRIGoIEALSXgdojoPNHe85/TJeaztrB8EsAQniCPBdjeg1tHH9AiL01E6rdte8YmwQ6IeWk1jtdorSlH9NZBz7uLrc0pQVSHOzuj1FtIBKoVnUSHxyIXjDF/c5FS7w2UymgixERVH/A1czC/VKEmEsYiDZ8o4wNBDFS1IBpn/kWvUu+bZb6GgKlR574FYA544ugrhQIeqzqQXkp0QK/Wa1sj/7wAcB4RtWLzBPPdyzzvwwFRGvNioFh07pOJUoOLUqn3BUQBnBM2htg5GBEYAFPMd82yXNin6NUa6KwD99aYH3JE37UinYlIcqlzlwCI8X+EXtzZicfrHmPo9anU0sVKvbBDqZPzSi0TQAq+vzAiquY8rz2lVFYAuCQZGbbuzRlPv+j/P1zIWhLHsJBWAA5AIhKWRD692dqbskCXr9TiGebbQpZbAYR4EtDnOgt4on4XR3RSkMoNKhpY6nnP9YFT6sBsu1KpPqVOYqKaEyk3mH+ymeXMQzz9tS6RlzGg5hOH2fbaNURumwG9CsAm/APQab19+L90n0k8TdRPoLY0EQYIBzWZR5siY0qpEECxXamFA0SfDIieZoFKzDyWEA2FzBsbIncr7W0G0MQ/AP1wvgD/aCPWZNqIeg1QH3audlqjYQEI/sEInof/Zgr/5XYXYHcB/svtLsDuAvyX+3+LvYX+GpAxOQAAAABJRU5ErkJggg==',
  '1fae0': 'data:image/png;base64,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',
  '1f610': 'data:image/png;base64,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',
  '1f600': 'data:image/png;base64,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',
  '1f602': 'data:image/png;base64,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',
  '1f60d': 'data:image/png;base64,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',
  '1f525': 'data:image/png;base64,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',
  '1f618': 'data:image/png;base64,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',
  '1f970': 'data:image/png;base64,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',
  '1f60a': 'data:image/png;base64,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',
  '1f62d': 'data:image/png;base64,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',
  '2728': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAM5klEQVR4Ae3ZA5Qc29bA8f8+VdXVHCODGO/y2bZt27Zt27Zt27j2TTLOZKxW4Zz91bNzJ5Puz/+1fs2zdpvF//d/PGGTxT99pagRA1j+F+VHP38Vm2ptOjSe2S79px0CHO0P2X4NAZQ25vsHbsVmcr9+W4ckcgOcnQQi2l25Q/Ssjw/p+sIiENOmfPfjN7GZTM6VQU7R6kLuP+UOWD3iUVu7hnH2R8AybcoYZ9kMMVoRT3aK2jBD2yVrvkSL11Kt9WRoF7PpxTmvn1D2Si7pyNBuzlZLoKcKfn+GdjGbXYjnjeDrMCSDGdrNxLUOgRHwejO0i9n04ly4nezRh43BDO2mSdwJab9IPJihXcxmFq28+6M+YX4PgQsJvAMZ2i6XG8TXHiQdzdAuZjOLirc+UMQ3O/EbEOgB2/MWk6GdwAyL5+U18AYn3vF5ydAOfrbDZTX6pLsPS8HsobkEqTnNVN/VDSzRxjRnBnEW1GwbuNP1gnZ9FzDZcI4l+i7i9W27jeRlFK8B8fipsvi1G2dol7X3fdyI6E41FsmFI6ZcLGdoi2OdmSvMlfd/7+YPks7up6i34ZMLIU+ZYP5FlHpvaUcfFWRotdIpJiQwI3g1CNIekyt0ZmgHP9vB7LuB0emzS6wf7ZTQ6zCVfC9e8xTpvMbtZWDfDSgFJdJJJK9g8qjEJ5POfNirf/FrmL5v02RcF+eXtVZdo2ukKrtvVQccWyz1akX8ZABpoIF2SUAvMEYb8iUAgpJPqbeXxurVDPZWSHx96Qp30eE8uARtriHeOngGcooUPLQ2109z+YHEnfdlvbRCPfc7yXd9XfPlH2hz9dIT+bpsCp19GN2GiRHfdEiQ3w78ljZksuEw8f1YGjPjbvRKn3Wae6JdW3ywW575oC5fvKLLZ0N1FhILTsE6NI3BDyCspKrlM5TOF2nY9Vi6d7zL7b7G+a6rGGXYKvH9IQly3fgCOXIS5nZkaIv0m/fnX5WMLYTe4MKtTKn2UunkVKmUkXwIcYJGmbR3lY2ut7to5zuAaVqYNi66r79r4P2kFwXkd6GL4RuBJ9GGjIQe/0rupG2R1336F5N5eZQuu0PUG9BM0UYTXfPW7fq25yb5R73Qdt56OkMrmSDYRzEIyAdIUICguLf6rc8VMrSauawF8fnTP0nXeI9WE6dxFd2IcBvFz9N93/ebfJJkaKXmm27sSZjfTbEbKp1QyOSLI7ldo5UMreZnO1xWbt1+05Xd470wHaZq6uL6PydT72nQhgo3unIHYWEfgQeaQpBH8v6I390/DMzT4kw2mMuS1mRCI3eQyELsz4o/fEGGdqCUG5RiMIrOg6uCrkKY76KQ35+h1cxmFjUO9m9oUy7VpqLWm6IwspihHUyl5xQKhQHSFcQouCUknw9NR//VM7TcZhb13X2n1fTPd0BujP1Pr2VotcYZHzWmUrq+FIt5tAoC2DXICdIxdEM7deFghlYym11IlExStxbrj7kfX9dmaLX85fpOku7RW2nBABGIgNYys0jXyOW9bXvvmKGVzGYXEgUT1MqL4roOZmg5r6vb5HNPlZ7hA8gSIikoIArRhVA2OekdeqqrTl0/Q6uYTS9O5ChRflLCvqkMrRJXI6G4ejkpL79Rtp1yXy06JB0HAFUQAV2B6BfQW9hnyt47TZrcyaYn5TOcKLPphWvJCrFcIjaez3Ci7PKFOU0uOCXft/oMUw4+L7tOvZ/2lwLSX4Gr8ncZgXQS0fOQodLJUo7eF3DG20189g2lMd6RYcuiD9+IzeTO+k3OO+l6DzMjp3waWOAYJVe+tTHRpNHDvzHekSOeGdwf4Jp5vLQLpyOqi6cbt3xNPHdtujtG6evxyEfgFhCNQckoGf6SCDgHiUFrDlbq6LpbpmnOdE39pUvNOSbxZ9TkFzRqrGmps2E31hK98vXiY23Ok+pPnsxmcl98o5e71oNP93df8xKgnoEgDHVtrIvq6iBWB2ku9Bp1g2qjQclutvh+BaEkRkoaJBWCtJvQ9NBZqZCLDGECXoxIDSThLzkFVVQzKIIgIpBBFVIgUbRuoebQmkLDRsRpnVjWSL0VSb01YrfuUl3T2C7gB8sSdG7YuLZE/+BRM7hnTIavPOvnu6/EpnrQh6xdXrpIOg/E/ClduSCR8o41/HLiZi9Y1qQZil8oaJp0Y71RjeMD4uuVyHnbNRdvl6AZUEihJOArYldQl4KnoGRAVSGj/PUJoChkREEQ8MgIkvOgZKCZQD0NiZJQG3TTkF1aNw5n1kjMGGouxuoadn3NBOFRtTpF1FzG82NJL/wE7Sz95dvzku8ZMXlzdUrcxlTkhnSXhqUyLGIMqrOZRdTWwKWg7q83WgH+ci+g/DURwRgDTqEaQS3FVZ111XSGuv7CRd4PaejvVMrjrm/3KpD865fAp+/Jf1bpJb8Jw5HKKaYjf0/T1313M7Rvp+kYFfWqqM6CW0JtHU2bYJO/PBP4+7cDjCeIHyDOoEsN7Ox6064mv9WGfs5G8m096g4BEZtI1p67l//s/I4uj87a6f5Ax+O8kdG7meGTK4Q58JZQXUCjFTSuozYBBf0TEfB8g/g52Eiw06tpOt/8Vbru3usa4de38mNJVl93Mv9V+eQK3oC7q7998AXern17KXegZhXsAtrcwCUNsA6nAA7jGYwJkKU6yeT6QrqSvs2lne8GZtlisv6uK9Gq/MKo+GF3Wfp21QHLJktmvnQjf7jzzd7+XadRKoCs//FZ0KzirEVVMRohTpEVSzrduCSt5Z+RNvd+BbCcQMa5HbSKXZ707Mrk1bVRK2XYLL/npj+wC/WnuImxWeIN0ADxAvA8REA0RdIYs9LAHqlP2Fr4OEG/GOQP2gwnwmQ7tIqpbvherXEVqS5WMhyPpPTq77rZ2nt07qjiYpAc4gUggtgY03C4pTR2df+1xku/naElsh1ahVyYE5vuNdF6JcPxKK28xdlG/mNuZukg9RUAMD6gGGvRmiWt6m806fh0hlYxrRzmJa6IZ/c4rXVlOG599z2sa8n3WVwBtYjJIeqQWNENq7bBF50szWdoFdPKYZIL+iTUfWLSHRmOV375symJ+Ymu1BPiJoiPOAexw9bdIlH4owytZFo60LeDlKNe/Opohq1Q8udo1S4QJaBeBohcRsY0zWfytJJp6cB8sp1KUpZ8sje6+a8kw/FSf9uMRnaSRhPEAwzZcTTmouby7pUMrWRaOiywJ0vJCL7uD3/2xFKG45U0B9ZIuJRmAsYgatDIoak7WNp2hs3QSqZVg4q5wxUpeleSSggFdxL5yT0Zjldx+4rVmMPaTEGBFDTSmFguydBqphVDbGNMwlOGb216w6vTWUA6w1HT2fEIM3D7SobjpakeJJZEXA5SA7GrauqmMrSan+2wlcwN3ifm/A+FXsnfIR2PuIvk5NFaNJ1aDMDEIisXPYTZqQ51Q++UkRucn+67+8Zmv7bKL18+Tap1NOgU56EJ82rDadqQnw3mWOWv/wRDobsIVHTujB6a8W4Tre6RsbdtZ7jrgBT9U1Rmdqk/5Ws5j/G70XKCuoVQ0vX7srF4C+aWLwzmfzquaW5KCec0KI67Qv+lpmNkRvLlf/rdENvCUROzim10qgIpRzTxV9tzByQ+x8otH1Jv5BpNJUldY60htcWGi9PElMNt4lX3adHuoZAavF4k6ELDCng+hB1QriI1189q2qWrG11a9RfVuln8whgb8wuaKzSl2OX4+9BUFkjtUZLGTuIUtTIeVwdqtCE/G8yxin9yhsIZKZChmVnNHM6bmW/7BwrvMrbjPmao71FS9Ebx8+AXQHJABcy6y+6037pq/V02tt90R9OjgIMYAKa/zb/KSm/NT5eOEFs0SnGWSwojY5Y25GeD2WJqN5hoftC8Mn/n0d/6u3vfxjbZhwqiCVqrOh2f/URy6cJzgIkMpsSmMtDUhEMaO4htQso4bcqQwokIruacnZr8tp1YeBkryw3cKhotojPTP4kunH66S6OJDMdL1RykKRDLuqZyOEM7+NkOrSi+aOZrYSk9x6uMXkNXq6k9svZRv694hC3m6t4YjVxTY2+JlLn2PgNa4NxnjC+6pepvqMXoSm3JrdnfZdgq1EzR0GWNw5m0Xl/O0A6mVYNOeeGAat2ep7UYraczbv0P2CqxhUWazIv1xua/P1/P0A6mlcNIzRiRaRIzQ6OwkWGrbBqvaRQdItWJXQ+5ocvQDqaVw8SFsyRdq+oqh4JTuxoZtmywGBNxUGMZy9AuppXDkkTmtcGMcaXDGU6US+uHlHQ+Q7uYlg5brW5IUw+JBhMZThQSXIwJj2ZoFz/boVXFvjRycXo2VqdpRQO7xyTIR7QxX3acTqsq7jhd3dyhX6n487QgKffPKb7SxiT68YtpZTp9Ro/p3VkDIv77h8TfegL/l/sPdpL+U17BDg0AAAAASUVORK5CYII=',
  '1f339': 'data:image/png;base64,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',
  '1f381': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAYB0lEQVR4AaSXBXAkSZJFn0dEFouxu0fDTHvLzMzMzGt0fEbHzMzMzMy3zMw72KzuFpVUnJkR7qeRymRtw/DKfjH5j++RnsJD4La3vf3C6cHgPS7G61JZZqOyPBlr9c+l+bkPVh/9qNuAxL1waiVVBkc/cIV2Tzwz5TtPR8JmrCz+sS0/9+NAwZirb1ufmVzdvLHc6V1TFKWLtcqX9OHXfw4Y8BCoff5LQY6/5tU8GFb/8If9la/7rh+vF+k7NSbJ84IiJqJaHr0cTfXaX+qRpd8AznIem299Sxjc9IdHpHfs8ZZvPY/YeaKz8kLBKmZYqdnZ0k/8Y2os/eFy9XHfuPwLZ5+d7XTfaf3Bw/O8mB6OCjcoRxud4P7err/2+4F1HgLyyXe8jQfDYe+umzu7/i/e7OJ8mJOXkTIZKSmqStSoqVr5Z73y0m8Hbl9/bFguOjc9hnL7ORK7TxXLr/Bo1QkgAmPMjKiK5M3Vq1cfdutM1z1MyjgVy0helAzzkv5oxHpvuxwcXn4X8Ec8BEL39qM8GFqLS8/3Ti7WIhGTktRQNcwMRBDxTkbFS4qbbqmuP7X3FdZ2nu5Sfo0XbTgB9ivnLjho5RUuXr3w8MzAH8YJFjxOFedkT94HMh+yst953PWf+tyfAMqDJFz1/g/wQEnf+30T2de+8izvPWUqSKoHxZ+POC9hWD6v+bne89JVA2weEAfG3WKi1IYVLj15GdOjRcyBmGLmcN7hd+VE9hR8wCW95Ozv/nId6PMgCbtf8MDj3z53kXfuOkuJtCdDbd8AFVADRBAzgg+0zkwzWoVyZUS8qoQpEAPcWAgG1Ac1Ljl1KdOjecwBgCGIA5zDuQMTyJzH5aMj3Q99fP4hGbD7BTxQ6uqvdU4WrLCD+Mdx8QCM+xoFMcNnGaGYxN2aMbPh0TnDkhFdSV6LFEs5U9UmK+cupRVbmIMDRMCBeI+/Q+M2EO9hWF7d+OJXf612aOm3wiNv+D+gywMkLK4c4v7Sf8UL/Pav/diTuqt8y+TUfDWqktKuTMcJADlvU3P7zY5TcFlgYXqR6XqDchjJi12VkVFRsH1rh8nFeeqTDdSDExAB/EEMAHBxPwUi4zdA5na6L7D+4CnF6rn32/z8by087vHvfyCJCJNW595Ye8qVbvv29y/5wa2PTf/+H8/zi9sviL3lFfFLqB5sfnv3FRDAuf2eDV5QNSwajazK7NwMLilqiiRB1BEqGdW8Qa9fohOKF4c5geD3V9kMVEFkLDAzQAAQcaDWott7sfaHTz3Z3vrXzZULfhr4PPeD8IWvfJE7s/LDPyXtj//8nHZve7j73D8/15edZ3jyqyuS6q5u1OoVUI9hwH7/K5DMQEBUyQTIAiFz4CBr1vH1CjIscc7vKo7TAt4HoibUDC+CBb8nQZCxAZIU20/ZngByjFMuERMMSIzqvUmZXX89jfUrm5de+D1zFz/6Q/c1LIXKiy6FMfVKmIybX76+/a9veLbEznMq5Nd5iVPOGyICCBYNJxl4h4jsCwADTQCYCAmIeSTLPBgQHHKwaiAi7COYCENNFHmBAF6AlMCApMheihK6q5T22y2ZslaWfGzQIdVLGod2taRUG0I9jB7ZO9f/s17vzH9NTK/8wcyRx374ntoiLL7qF6X+/tdcvnn0+Aut2HphJQ0f7omzziPjoscCNQUMRwBxOO9xIvsyQUUwMxjL1NByP/IgSLUCyfCqhJiQXVlSco14J5T9HB2VZIOcLAs47wDBAFMlxUTcVVKlNGUn5IyOdPFziV5m9ArIojBV88wzmpnINl5Lp/vcQTz939XWoT8Ic4/64J2NCHNffOk3zT781t9aXOo8fPsbpe+3jZggmaDGAfuFgWKUkiPO4YIn7MqX+/E151BVBMMLhLEhwxhBE252FmsV+E6XzAlOE1qU+MxzpNUkU4eaoklJkvZXXsbmq5KX5f64jTFKJZ35ATITMQMMRPYVnNDIHK2qMFEvp6t+59UM+8+Jq2f/26qHfp/zjAjt2/PLMu1du/hI/OQVGZ0vJTZvSQy6RqmgJgcG6J4pDvO6n4Aso5IFijJiZjgTzHmiJjopcrzf4Wu9Djf3+9ywM837FubJGjWSJoZFwaiIjDRyy6jPiYpwfXOCeavg1BAzVBXGJsaUKMrx1GlGz3La1RwMDtqK/eKblTuKdzRqQqNSoeo9CFOqnVeV+eDZ8ey5/5H6od+cvPy5HwjDUbW9+TUZajs2pm7wzDze07jY0f5Con1KGY0gGoCgBhEliiJZhm/WqOQFIUZ2yoKzoyFHBz1u6ve4rd/nXJGTJwWBFEs+95nPc+HyIs4Jg0FOZzBkZ9Dno2vn+MwtQ45MNHnswgJPWlzgssYETRyitrfqZdRdJUozipRYkz7dSokwxsD7/eJn6p7JhtCoBqrB4x0IRqXiqNd1qjrReeUo5U9sn3n/d4TSXBvxo6JtbHwkMbhAmLrRs/ycQOtmZfMrie0NY1QY9MCfqFJsGKeX23x9bY3bz5zl1HaH490ua3lBLyWi2Xg1HK0sUA2BtoM/PLPKFVtbzNUzxAn9IrLaH3G8KGk6TzYq+Pixk3zg1CmWWxNcPjXBDdPTXFVr0jQhqZHMGKaStRix3ENDAUCgngnzjcB86w4DMhp7vw21CrQmhdaMIBWj01W2TvWW2vnao0JoLAxtIDkOTKB/0hitRSavdLSuclyw4qj8p7D1b550tIL2Mza0z998/YN8dXuHXkzk4zHYRKgAmQjBe2pZIHOObPx8AE7mQ74+HLKhiUEZKQWcCPXMM9+qcllWZScvOTYY8r9b2/ybnGCpUefRM7M8bnKWOV9hqxyy0fU0hrPo9IB8ekhoKUutjJWZjIXJjOlGYLIpTMwItUnIo7K2FWlvJfp9o4wgNUlBNQyNNDLACUgAS7D9FWVw2mhd7Jm+5QoaO3Xa1qbnhgTLubJSJTYarJYl7TJSmGHjHqz4QC0EJrxjBphDmDdwZhyLkS9qDlnicJYxqYHKnklQHSmFVy5ZmOKKkLHZG3K8N+DsMOcTG5vc3OnyhKkpBqlkR5VQBiobE8x068wvJo4cUi5a9izOBSZmwdWh102sHk90d5S8UIx9RAQVKYILk0PE90VAHAdIgLJjbH5EqX22z/TMIsvzU2yfWaO92eYCoOEdN+U5a0XEp0QAWgINEVreMyeOFkKpcDSOuDkr0eXEw5c8c1MZvnBUT3vq5xzVEkwgjhKjjS60ahxu1FmeaOylrDMa0RsVnOj12DTDfACBpoMrtM7KeoXGF5XFK4Y0lxObm4mto4n+QEnJMEDGsj2J+VDLQ9aYG1nX97kTIgIOJCiDbpu4bkwsLzK3cpjWzDSbq2dpbG0yVyiFs/FAJHiBDIcgbKnydV+wOVMydch40qEKMy2H90IyQw3KwwqbQnbMUT0nuFJJBrGbU+6qcAIO1JSYjEKNGlAXmPWOy6tVDldqCML2Vs7Gx5VmzCny/bZEgPOGtYObPQ8reegMXT5jfsdMzi+eAwJYgDgasX16ldFOl4nlBQ5fdSmTq03atx8nLyMmggFRHOsusdosGS6WzFwA1y1lzGaOVhQCoEBpEMeH1bQCowuU4WmP3JpR3TCqUUlioOzJENQEE0OzClpv4GoVVJV2LOjHkjIaWV/xuSLIuHDDAA4yYAgAWJ6PRmGt/rw40/njzvnj6fn1ixOcH/uniWF3h2I4pDEzTWtpgdru7fauCZ31LdZCwdZCDkdKLl4SWq2M4MGbMCnCdAW8AQamQkxGMmHooOcguyySH1b0RIXstoxKO0FSlISIQ0IG1RpFtUrfEu18yDBGlPPPwuUg54IBB7cYBmNLRMCJpTB569tj0arelJdoM8NxJ8SDZQkxDkixoLexQd7tMbG0yNSVl3L6hg5zl3VYyg1iQM0wAS+CC1ALEBz7JHARvI5nC4GKCGJC5o14dU464kjHmjROViAX8uDoC3RTSTfvUSbFuCs47gU5/75mLstD5jIGlQt/K+8NlqbKjfdMT1J1Tg4SIw4kcBfMlCK/oy3OkKqO6Xd2ueyVgbhqdL+s9E5AkQOAFygdFEBmgAMLoAolkAQAPBAQGhWoXmj4J/Q495k6nf+bZDsf0i9Lkhn3D7vH5wRAnKqEUVAJFDur627qib9ydu3fXjzo9y+en82oNxwA5kCqdn7l5/WIYRrJR5HR0cjWZ2HyGs/sCzzN48bOl5XBOUMLyBUUCALewATUQQmUY5NrTahPC5UpiKZsbyfWfZeNoaER7D5LNhAQxhIw4/wd4OB+VNcLZGeCkgEwEcKgOeOHThzrmwWNgWdmJuCDYBlghtidNggz9i4iWBTKs8bmeqJ+iTBxlWPhsGd4k7LzdWO0vasEYgctijgItf0prTYNrm4M+olzJ9PewDLKlU7fE1EcjvtGEDHGYHc6T1CFvDBGqX6S2pEfqTSv+mgomlcBYK6ROx8Gk01PY1fbO5HTZ3JmZzKqmaIYgtwpAWNMsORwIUIUhjcbxZlE82pH40ZPdcXofzXRPWaUIxCBSh1q00J1AiLGdjuxeTTR7SZiNAxADnS/MeEAGd+PCfLcyEtQM0Kt9ZHrX/5vvw+U4aonfC8A21//vUKHfmgIlSAszFYYDhPtnUg1L5mEe2wDZ0CU/acdeAfah85nlNFJo3WtY/JJnvqKURxTxIFkxqCvnDyV2N5M/H/xZgHjSLKk4S+i0tjcvTB8N3DMzMzMzEyCY2ZmZubHzMzMzPze4A40maoq/+dWl+yUa20t7yeF7ZxxjhWQkX+FNP1BJEpYqlbuAubT/aMc+kORFxAyaLeMzMGb2fDYuSMRIIw/AHD+le1BW3bNAAzMoNvNaLaNwZqBxDxMEHNDBqbp7WFAflkclHP3jLN8xvABXHtPyaW3lWzfKBkVcSZjdSTuGAYCBgONDSRoNGC5a2Se9ATPBqsrCCCMPwDwPv+MYoP/2k2TKyALRnNVlCogJiMwm84JDCeW9TI0wCrl03tTRDcgH0be8aaC3qCsCsmQxCKE7qD/h6Ve9EWz4TSb4A5G4pOMGOk/7rc+LAKE8QcA+Kk3RP1/c69WThi+BKVFyljiVo2mk0g5QK7p1QmoMhPV4BPy26BXinJsbkZELMK48zTbor3sZCSD5CRhZiIvyhEVPl5wYCt/8sGiLHclKpLIdSMKgiiiIjFGNDYOrHLSCkPM7E0XAlPtll6YfVEPiC2qEoG3DHdNna9tMjwLg7FxYGH8kpRu2I6yWq+zrqAB5IBEJKIo3BwDZAaF4fPSqMQhq/3xQtxYiNA0MA7WcMwSWYxmfs3IQmNaAeMFlYE1byiaSDNVRdVaESTSzKWVcPn82C7GejPTNHWCelbNqJGUr2aqRjB91XQlgUxYs8AwbNFBMiuofsDTWinKeENYUavDprCOUASbiX5UBCJvfUfJ4x7Z511vyen3Va9XA5RWweIgFCXs7Wgc1JIYZ3Ku9OikyRUWIgZgqfTVtBcAIbRHY+PQQjs5Ap1dRS9FbBgJmWBJEwfSBigJYqStwPVdg6Fx6VJOt+tsbmWEYKCZapiDBHkhhgOR58buZY11gjgt0ZTQ4kaBOVg25wuCdBBCRfAkANZc34uyHGhPfBSQgS0JqMnhCS0Mk1hbzWje6mxfi5x/b87GZmB5xfGqIhyrtYeyFMPR2IYQo8gyaLWNfksTh8R8zKoge8SC0tLH0Ox+jUb9aQDGCyoohv2eQixmM2Vm2IoWpFC0HdzAMmg2fDyjc/q9Q02/txvZuimjnRmuqeN5IfrDA8eFGTSbRiM4ZhAFoWE4izGY9CZ3IAjqLSgdhigQCypCIFJBFrr7wgdSQTpEwgTLEWyeHIaOG5kJo8o0sLSc0e4429dLLpzP2egGikZkrx/Z34/kxWG2Ox0jBMPNkn8bGpmTIVzGXKo9RLDgWDZ7v9h0JRCm4K2cipB5iwostPfiKOtJSQc2QIYtCfz2i0BAqLqMzSivLDM2bwoMB5Frl0uu7RYM8kgIot123NOnOIFAlQ8eRHAAmyuSJE0/hzinB6T7PRaWjagIRbJjMGK/S9hNEjwJpi0BWURlogIn79CygCmbOTpV/ASdtnP01oPG6Jy/MmI4isQI9U6W6I9MhMywWadnA2FgMgglZHHG52lVqXpzbFoB6Y1ZNm8axWHoKQrLbBqECNYGawI9wOpHoIUT5FPHJwFMqwE62eFU2OrP7rXmKK9mDYKU+hdBCM+mv5WU0mzQiixr9Knw8YLKaKx/WC7L9klFhg6NZoSGatJVEkI0EEGWOjO3dRsGRt35maR5xuQpjrQnAfWFYUFpwgFBXTcWeWQwNg4s5JEJjfxoQSz2JbDZ89MSdIDr3C4NMwwRmWS+3qsMFAFjMZrKYPdaDuuYYQJvgPni5wlJZb8/mErh8YLKaJ796kLW3NZsKgQWDF/W3CoMWKUMRYrN6Hrd0Wd9pQpxwUNW6mYThOY6jwCsNPd8bBxYMHeouPjkzylOrDYulIURQn08TlegqvPOzAbdnKY1Jrrc5ik/kVLX+4ln7hDcYUGQsGRfwzCz+u8q+bplRbPZyanw8YLUerr56du7jfcWI9XHPstloinT9FUjbU2GG/WvCCRQBEkLnVK125IRVw1Lz1W1sZGn/oLqARfE6KEcGwfm1YeJ2Uf/0dN2dO4Hr9xYfmFvX3HS9Axsef6UxhGt0hFJI5xphmb1q0xzG2X14nOCpfpmC5pbaZq8ZKP20k0HxoGFg5eU4Rv/PNI99aSd/vobh9tv+bn1/Pp3rSyXq5mDLwlcgGGkqu1wlcmJRTXqEjVvJVCSHqneC5RuMSHTHZsfGFhDYMCcwUteGLnCO9uNrWtUBGtszWnrW+/q6aN/Nr/+5OcPhhd+ZWN98OGhIwhAWY+uYzQxogSTHlCfopssDUT9/KclbdBwxxc5ryohLiwAM4GMURSlkcfOxdLXH2Xdk/9w/fyrpgEYL1jA4K3f9fwHfOxDv/w1+c47f2m12Pn6RqaWlSCEycCYEAw0G/qkyfncGyDdp6RcIVhSTXMRlhwBATp0XKNy6T0xbDzSlo48YPX0V70cGJEQVk5/BYv4uOf+hTjyRa/Z1mt+pHzva162xe6vBmk9vY+sqvlAoIgj0CQxWJoRpU7XnK+XroE580kfWBws2GHGRx7z2H6rmjc92FfPPvTUR3zz64AC6oT1tZu5Y3z+7spHfdbf+ov+dTNevvLTHmmTGSmtmKGYiGsljnBIFPUjYLXSTQaYNt/5CUJu5MqKPF96o2zjgbZ28qGbH/n9bwFiLzKX0IsN7ii9jcbw1Gd/1u8Pnv2cy7p67ee9KI95ZhPp15TwaAjwOXe/CwyrZV6LbjrqpKWkKNzDFdnJPw03n3jQ6S/8x3cD4g4Qtk5/DneG/dOfs7/2BV/8t/t/+kevLd/7vt/ScPRpWYaDEeSonLl/k8tCkQmqOz4nCvNVkyQwz63bfUXryE1/+RGf88MPAQpe/1TuKKE798vzyaFsfs93PS0+/FFvzt/znp/i+o3vzxTXGnIsGk6FamptfsoFWP2vMrdpFUip4yPvdF/Z3Nz879WzZx4OXHj3E5/MnSVUm+4a3c57Tn3Zl//S6NnPfhFXbvsFz/c+LvaFSsMqZ9I7LE7koSVVsPi5wK3aZ5UEdx+G7tJLwsb6/66ePvMY4DwSd5WAxN3h3W97y5DjRx908uiRl43e9MYf276gL+keH5xZW46dLBhojv6vVz42oxAjEKuuqSzbbiwvvaC1ufH/6x/xoU8ErnAPEJprHe4JLsFbs8/80l8cjd7x5xf33vjNg+GVn9pYzU922gZWf5KbI1cnM/+iMI1i60I/b79rfXPzdZ0jRx72gZ/yKc8HdrgHsdf85q9zT3Phs7/K9ZJf/LRu+c7f2Frqfd7qMsEDmCCO4N3Xh+z0ChTTjFOpNo9FbL+TbO0R1j72gLD6aW87uXpyDyi4F7CX/+vfc29xYee5R9qD1/zERvP6j22uFFutphHzNAAQK8fzwstC3TcrbD7Ml04+4OiHfeubgYJ7mdDf6HJvsb7xxRffc9uH/HZx9ckvGl678Gtby71P7DZwBBIUJYxyz0vrvroMWw9ubXzEQ2/++F94JxDFfYM992mv4L5g95W/c7ozeOPPboTt77g+6K1t9+mPYvdlMdv8/+bGhz767Nc+4Dwg7mMO/vd4AAruA17/+R/Q9SvP+cbBaO/LyrD6tLB05rHARe5H3g8RfFlRQeElhwAAAABJRU5ErkJggg==',
  '1f495': 'data:image/png;base64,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',
  '1f64f': 'data:image/png;base64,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',
  '1f44d': 'data:image/png;base64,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',
  '1f494': 'data:image/png;base64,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',
  '1f979': 'data:image/png;base64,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'};

  function aeClusters(seq) {
    const cps = Array.from(String(seq));
    const out = [];
    let cur = '', prev = 0, prevCp = 0;
    for (let i = 0; i < cps.length; i++) {
      const cp = cps[i].codePointAt(0);
      const ri = cp >= 0x1F1E6 && cp <= 0x1F1FF;
      const prevRi = prevCp >= 0x1F1E6 && prevCp <= 0x1F1FF;
      const join = cur && (prev === 0x200D || cp === 0x200D || cp === 0xFE0F || cp === 0x20E3 ||
        (cp >= 0x1F3FB && cp <= 0x1F3FF) || (cp >= 0xE0020 && cp <= 0xE007F) || (ri && prevRi));
      if (!join && cur) { out.push(cur); cur = ''; }
      cur += cps[i];
      prev = cp;
      prevCp = cp;
    }
    if (cur) out.push(cur);
    return out;
  }

  /* Remember the exact URL that finally loaded for each emoji cluster. Before
     this, every re-render restarted from alts[0] and, on devices where the
     fastest mirror is blocked, repeated the same 404 crawl for the same glyph.
     With the resolved URL cached the browser paints it from its own image cache
     instantly — no network round-trip, no visible reload while scrolling. */
  const AE_SRC = Object.create(null);
  function aeOne(cl) {
    const parts = aeUnified(cl).split('-');
    const inline = parts.length === 1 ? AE_EMOJI[parts[0]] : null;
    const alt = escapeHtml(cl);
    if (inline) return '<img class="ae" src="' + inline + '" alt="' + alt + '">';
    const cached = AE_SRC[cl];
    if (cached) return '<img class="ae" decoding="async" src="' + escapeHtml(cached) + '" alt="' + alt + '">';
    /* Build every plausible file name once, then probe each mirror. The Apple
       set stores most glyphs without the FE0F selector but a handful only with
       it, and some tone/ZWJ sequences are missing entirely — so we also try a
       stripped variant before giving up. */
    const keys = [];
    const addKey = (k) => { if (k && keys.indexOf(k) < 0) keys.push(k); };
    const plain = parts.filter((p) => p !== 'fe0f');
    const noTone = plain.filter((p) => !/^1f3f[b-f]$/.test(p));
    addKey(parts.join('-'));
    addKey([parts[0] + '-fe0f'].concat(parts.slice(1)).join('-'));
    addKey(plain.join('-'));
    addKey(noTone.join('-'));
    /* Try every filename variant on the fastest mirror first. A missing file
       is one fast 404; the old order retried the SAME wrong filename across
       all three mirrors, adding two extra round-trips per emoji glyph. */
    const alts = [];
    const seenAlt = Object.create(null);
    const pushAlt = (u) => { if (!seenAlt[u]) { seenAlt[u] = 1; alts.push(u); } };
    keys.forEach((k) => pushAlt(AE_MIRRORS[0] + k + '.png'));
    pushAlt(AE_TWEMOJI + noTone.join('-') + '.png');
    pushAlt(AE_TWEMOJI + plain.join('-') + '.png');
    for (let i = 1; i < AE_MIRRORS.length; i++) {
      keys.forEach((k) => pushAlt(AE_MIRRORS[i] + k + '.png'));
    }
    return '<img class="ae" loading="lazy" decoding="async" src="' + alts[0] + '" alt="' + alt + '" data-k="' + escapeHtml(cl) + '" data-a="' + escapeHtml(alts.slice(1).join(',')) + '" onload="aeOk(this)" onerror="aeFix(this)">';
  }

  function aeHtml(seq) {
    const s = String(seq || '');
    if (!s || !AE_RE) return escapeHtml(s);
    if (!aeRxHtml) aeRxHtml = new RegExp(AE_RE.source, AE_RE.flags);
    const re = aeRxHtml;
    let out = '', last = 0, m;
    while ((m = re.exec(s))) {
      out += escapeHtml(s.slice(last, m.index));
      out += aeClusters(m[0]).map(aeOne).join('');
      last = m.index + m[0].length;
      if (!m[0]) re.lastIndex++;
    }
    out += escapeHtml(s.slice(last));
    return out;
  }
  window.aeOk = function (img) {
    try {
      const k = img.getAttribute('data-k');
      if (k && !AE_SRC[k]) {
        const u = img.currentSrc || img.src || '';
        if (u && u.indexOf('data:') !== 0) AE_SRC[k] = u;
      }
      img.removeAttribute('data-k');
      img.removeAttribute('data-a');
    } catch (e) {}
  };
  window.aeFix = function (img) {
    const alts = String(img.getAttribute('data-a') || '').split(',').filter(Boolean);
    if (alts.length) {
      img.setAttribute('data-a', escapeHtml(alts.slice(1).join(',')));
      img.src = alts[0];
      return;
    }
    if (img.alt && img.alt !== img.src) img.outerHTML = img.alt;
    else img.style.display = 'none';
  };
  function aeText(str) {
    const s = str == null ? '' : String(str);
    if (!s || !AE_RE) return escapeHtml(s);
    /* aeText calls aeHtml from inside its own scan, so it needs its own regex
       instance — sharing one would rewind the outer loop's lastIndex. */
    if (!aeRxText) aeRxText = new RegExp(AE_RE.source, AE_RE.flags);
    const re = aeRxText;
    let out = '', last = 0, m;
    while ((m = re.exec(s))) {
      out += escapeHtml(s.slice(last, m.index)) + aeHtml(m[0]);
      last = m.index + m[0].length;
      if (!m[0]) re.lastIndex++;
    }
    out += escapeHtml(s.slice(last));
    return out;
  }
  let audioCtx = null;
  function applyStreamMute() {
    const v = document.getElementById('screenVideo');
    const b = document.getElementById('streamMute');
    if (b) b.classList.toggle('muted', !!settings.streamMuted);
    if (!v) return;
    if (settings.streamMuted) { v.muted = true; return; }
    if (!v.srcObject) return;
    v.muted = false;
    const p = v.play();
    if (p && p.catch) p.catch(() => {
      v.muted = true;
      settings.streamMuted = true;
      saveSettings();
      renderSettingsUI();
      try { viewTapOn(); } catch (e) {}
    });
  }
  function toggleStreamMute() {
    settings.streamMuted = !settings.streamMuted;
    saveSettings();
    applyStreamMute();
    renderSettingsUI();
    chatToast(settings.streamMuted ? 'تم كتم صوت البث' : 'تم تشغيل صوت البث');
  }
  function paintStreamFsButton(on) {
    const b = document.getElementById('streamFs');
    if (!b) return;
    b.classList.toggle('fs-on', !!on);
    const label = on ? 'تصغير الشاشة' : 'تكبير الشاشة';
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  function toggleStreamFullscreen() {
    const wrap = document.getElementById('screenWrap');
    if (!wrap) return;
    if (document.fullscreenElement || wrap.classList.contains('fs-zoom')) {
      try { document.exitFullscreen(); } catch (e) {}
      wrap.classList.remove('fs-zoom');
      paintStreamFsButton(false);
      return;
    }
    if (wrap.requestFullscreen) {
      wrap.requestFullscreen().catch(() => { wrap.classList.add('fs-zoom'); paintStreamFsButton(true); });
    } else {
      wrap.classList.add('fs-zoom');
    }
    paintStreamFsButton(true);
  }
  /* Native Fullscreen can also be exited with Esc / the system UI — keep the
     icon in sync in that case too. */
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      const wrap = document.getElementById('screenWrap');
      if (wrap) wrap.classList.remove('fs-zoom');
      paintStreamFsButton(false);
    } else {
      paintStreamFsButton(true);
    }
  });
  function autoMuteStream() {
    if (settings.streamMuted) return;
    settings.streamMuted = true;
    saveSettings();
    applyStreamMute();
    renderSettingsUI();
  }
  function audioReady() {
    try {
      if (!audioCtx || audioCtx.state === 'closed') audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      return audioCtx;
    } catch (e) { audioCtx = null; return null; }
  }
  function unlockAudio() {
    const ac = audioReady();
    if (ac && ac.state === 'suspended') { try { ac.resume().catch(() => {}); } catch (e) {} }
  }
  function playSoftSound() {
    const ac = audioReady();
    if (!ac) return;
    const ring = () => {
      try {
        if (ac.state !== 'running') return;
        const t = ac.currentTime;
        const master = ac.createGain();
        master.gain.value = 0.9;
        master.connect(ac.destination);
        const o1 = ac.createOscillator(), g1 = ac.createGain();
        o1.type = 'sine';
        o1.frequency.setValueAtTime(760, t);
        o1.frequency.exponentialRampToValueAtTime(330, t + 0.07);
        g1.gain.setValueAtTime(0.0001, t);
        g1.gain.linearRampToValueAtTime(0.2, t + 0.008);
        g1.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
        o1.connect(g1); g1.connect(master);
        const o2 = ac.createOscillator(), g2 = ac.createGain();
        o2.type = 'triangle';
        o2.frequency.setValueAtTime(1180, t);
        o2.frequency.exponentialRampToValueAtTime(520, t + 0.05);
        g2.gain.setValueAtTime(0.0001, t);
        g2.gain.linearRampToValueAtTime(0.05, t + 0.006);
        g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
        o2.connect(g2); g2.connect(master);
        o1.start(t); o2.start(t);
        o1.stop(t + 0.15); o2.stop(t + 0.11);
      } catch (e) {}
    };
    if (ac.state === 'suspended') {
      try { ac.resume().then(ring, () => {}); } catch (e) {}
    } else ring();
  }
  ['pointerdown', 'touchend', 'keydown'].forEach((ev) => document.addEventListener(ev, unlockAudio, { passive: true }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) unlockAudio(); });

  /* One message system: one Firebase window, one paint path, one repair path.
     - listenMessages() owns the live child_added/child_changed/child_removed stream.
     - enqueueMsg() is the only writer into the paint queue.
     - flushMessages() is the only place that creates DOM rows.
     - catchUpMessages() is the only repair: a bounded read newer than the last
       known key, merged through the exact same enqueue/flush path. */
  const INITIAL_LIMIT = 100, OLDER_BATCH = 20, CATCHUP_BATCH = 50;
  const pending = new Map();
  const readQueue = {};
  const keepUnread = new Set();
  function readAllowed() { return isChatOpen() && !dev.noReadForce; }
  let flushScheduled = false, initialDone = false, msgListening = false;
  let oldestKey = null, lastMsgKey = null, loadingOlder = false, noMoreOlder = false;
  let chatPinned = null, pinnedBound = false;
  let unreadWhileAway = 0;

  /* Firebase delivers a brand-new object for every child_changed event, so a
     read-flag echo used to stringify the same message twice on every device.
     Cache the canonical signature on the object itself — one stringify per
     object instead of two, and no sorted-key churn on the hot path. */
  const msgSigCache = new WeakMap();
  function msgSig(o) {
    let s = msgSigCache.get(o);
    if (s === undefined) {
      const c = {};
      Object.keys(o || {}).sort().forEach((k) => { if (k !== 'read') c[k] = o[k]; });
      s = JSON.stringify(c);
      msgSigCache.set(o, s);
    }
    return s;
  }

  let msgQuery = null, silentReplay = false, scrollBound = false;
  let catchUpBusy = false, lastCatchUpAt = 0, resubscribing = false, lastResubscribeAt = 0;

  /* The first snapshot and every repair use the same queue and the same
     painter as live messages. Nothing is painted directly here. */
  function renderInitialMessages(snap) {
    const children = [];
    snap.forEach((c) => { children.push(c); });
    children.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    if (children.length) noMoreOlder = children.length < INITIAL_LIMIT;
    children.forEach((c) => enqueueMsg(c.key, c.val() || {}, false, true));
    initialDone = true;
    flushMessages();
    scrollChatBottom(false);
  }

  function listenMessages() {
    if (msgListening) return;
    msgListening = true;
    const q = db.ref('chat_messages').limitToLast(INITIAL_LIMIT);
    msgQuery = q;
    if (!initialDone) {
      /* First attach: the snapshot paints the window, child_added before it
         is ignored so the same rows are never counted as brand-new. */
      q.once('value', (snap) => {
        try { renderInitialMessages(snap); } catch (e) { initialDone = true; }
      });
    } else {
      /* Re-attach after a dead socket: Firebase replays the whole window via
         child_added. Mark that replay silent and unmark it when the value
         event says the replay is finished. */
      silentReplay = true;
      q.once('value', () => {
        setTimeout(() => { if (msgQuery === q) silentReplay = false; }, 0);
      }, () => { if (msgQuery === q) silentReplay = false; });
    }
    q.on('child_added', (snap) => {
      if (!initialDone) return;
      enqueueMsg(snap.key, snap.val(), !silentReplay);
    });
    q.on('child_changed', (snap) => {
      const id = snap.key, data = snap.val() || {};
      if (!initialDone) return;
      enqueueMsg(id, data, false);
      /* Keep the sender's double-tick in sync even if the fast-path above
         decides the row doesn't need a full re-render. */
      if (isMyMsg(data)) {
        const row = document.getElementById('msg-' + id);
        const t = row && row.querySelector('.chat-ticks');
        if (t) {
          const rd = !!data.read;
          if (t.classList.contains('read') !== rd) {
            t.classList.toggle('read', rd);
            t.innerHTML = tickSvg(rd);
            t.setAttribute('aria-label', rd ? 'مقروءة' : 'أُرسلت');
          }
        }
      }
    });
    q.on('child_removed', (snap) => {
      const id = snap.key;
      if (!initialDone) return;
      const row = document.getElementById('msg-' + id);
      if (row) row.remove();
      delete messages[id];
      delete readQueue[id + '/read'];
    });
    if (!scrollBound) {
      scrollBound = true;
      const listEl = $('messagesList');
      let olderTimer = 0, scrollRaf = 0, scrollEndT = 0;
      listEl.addEventListener('scroll', () => {
        if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; scrollDownPaint(); });
        /* Drop the expensive backdrop blur while the list is moving. */
        document.body.classList.add('chat-scrolling');
        clearTimeout(scrollEndT);
        scrollEndT = setTimeout(() => document.body.classList.remove('chat-scrolling'), 180);
        if (listEl.scrollTop > 450) return;
        clearTimeout(olderTimer);
        olderTimer = setTimeout(() => {
          olderTimer = 0;
          maybeLoadOlder();
        }, 140);
      }, { passive: true });
    }
  }

  function preloadMessages() {
    if (msgListening) return;
    /* Start the Firebase window at APP LAUNCH, not when the chat opens. */
    try { listenMessages(); } catch (e) { setTimeout(() => { try { listenMessages(); } catch (e2) {} }, 300); }
  }

  /* Repair = one cheap read of keys NEWER than the last one we have, then the
     same enqueue/flush path live messages use. No direct DOM writes, no second
     painter, no unbounded full-node scans. A timeout always releases the lock. */
  function catchUpMessages(cb) {
    const skip = (why) => { if (cb) cb({ skipped: why }); };
    if (!initialDone || !msgListening || document.hidden || !fbConnected) return skip('idle');
    if (catchUpBusy) return skip('busy');
    const now = Date.now();
    if (now - lastCatchUpAt < 2500) return skip('throttled');
    lastCatchUpAt = now;
    catchUpBusy = true;
    let finished = false, timer = 0;
    const done = (res) => {
      if (finished) return;
      finished = true;
      catchUpBusy = false;
      clearTimeout(timer);
      if (cb) cb(res || {});
    };
    timer = setTimeout(() => {
      /* A hung read means the socket is stale: wake it and rebuild the listener. */
      try { db.goOnline(); } catch (e) {}
      done({ timedOut: true });
    }, 6000);
    let lastKey = lastMsgKey;
    if (!lastKey) { for (const k in messages) { if (!lastKey || k > lastKey) lastKey = k; } }
    let q;
    try {
      /* startAt (not startAfter) re-checks the newest known row too. If that
         one row vanished from the DOM, no newer key exists to trigger a repair. */
      q = lastKey
        ? db.ref('chat_messages').orderByKey().startAt(lastKey).limitToFirst(CATCHUP_BATCH)
        : db.ref('chat_messages').limitToLast(INITIAL_LIMIT);
      q.once('value', (snap) => {
        let added = 0;
        snap.forEach((c) => { enqueueMsg(c.key, c.val() || {}, false, true); added++; });
        if (added) flushMessages();
        done({ added: added });
      }, () => done({ error: true }));
    } catch (e) { done({ error: true }); }
  }

  /* If a catch-up found rows the live listener never delivered, the listener
     itself is stale. Re-attach it silently so future messages arrive too. */
  function resubscribeMessages(why) {
    if (!initialDone || resubscribing || document.hidden) return;
    const now = Date.now();
    if (now - lastResubscribeAt < 20000) return;
    lastResubscribeAt = now;
    resubscribing = true;
    try { if (msgQuery) msgQuery.off(); } catch (e) {}
    msgListening = false;
    try { listenMessages(); } catch (e) { msgListening = false; }
    setTimeout(() => { resubscribing = false; }, 1500);
  }

  function checkMessageHealth() {
    if (!initialDone || document.hidden) return;
    if (fbConnected === false) { try { db.goOnline(); } catch (e) {} return; }
    catchUpMessages((res) => {
      if (res && (res.added || res.timedOut)) resubscribeMessages(res.timedOut ? 'timeout' : 'gap');
    });
  }

  function enqueueMsg(id, data, live, skipFlush) {
    if (!data) return;
    const cur = messages[id];
    if (cur && !live) {
      /* A pure read-flag echo is normally a no-op — but only if the row is
         really still attached. A detached row is exactly the bug the recipient
         saw: data present, screen empty. Let it fall through and be rebuilt. */
      if (msgSig(cur) === msgSig(data)) {
        messages[id] = data;
        const row = document.getElementById('msg-' + id);
        const list = $('messagesList');
        if (row && row.parentNode === list) {
          const t = row.querySelector('.chat-ticks');
          if (t) {
            const rd = !!data.read;
            if (t.classList.contains('read') !== rd) {
              t.classList.toggle('read', rd);
              t.innerHTML = tickSvg(rd);
              t.setAttribute('aria-label', rd ? 'مقروءة' : 'أُرسلت');
            }
          }
          return;
        }
        if (row && row.parentNode) row.remove();
      }
    }
    const prev = pending.get(id);
    pending.set(id, { data: data, live: live || !!(prev && prev.live) });
    if (skipFlush) return;
    if (document.hidden) { flushScheduled = false; flushMessages(); return; }
    if (flushScheduled) return;
    flushScheduled = true;
    const run = () => { if (!flushScheduled) return; flushScheduled = false; flushMessages(); };
    requestAnimationFrame(run);
    setTimeout(run, 250);
  }

  const EMOJI_ONLY_RE = /^(?:(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:[\uFE0E\uFE0F\u200D\u{E0020}-\u{E007F}]|[\u{1F3FB}-\u{1F3FF}]|\p{Extended_Pictographic})*|[0-9#*]\uFE0F?\u20E3|[\u{1F1E6}-\u{1F1FF}]{2})+$/u;
  const EMOJI_UNIT_RE = /(?:\p{Extended_Pictographic}|\p{Emoji_Presentation}|[0-9#*]\uFE0F?\u20E3|[\u{1F1E6}-\u{1F1FF}]{2})/gu;
  function isOnlyEmoji(str) {
    const t = String(str == null ? '' : str);
    if (!t || t.length > 48) return false;
    const x = t.replace(/[\s\u200B\uFEFF]/g, '');
    if (!x || !EMOJI_ONLY_RE.test(x)) return false;
    let n = 0;
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
      for (const _s of seg.segment(x)) n++;
    } catch (e) {
      const m = x.match(EMOJI_UNIT_RE);
      n = m ? m.length : 0;
    }
    return n >= 1 && n <= 3;
  }

  function hasMessageContent(data) {
    if (!data || data.deleted) return true;
    if (String(data.text == null ? '' : data.text).trim()) return true;
    if (data.type === 'image' && data.mid) return true;
    if (data.type === 'video' && data.mid) return true;
    if (data.type === 'voice' && data.mid) return true;
    if (data.type === 'music' && (data.mp || data.vid)) return true;
    if (data.type === 'gift' && data.gift) return true;
    if (data.type === 'rps' || data.type === 'game') return true;
    if (data.image || data.audio) return true;
    if (data.fx) return true;
    return false;
  }

  function isChatOpen() {
    return $('chatBox').classList.contains('open') && !document.hidden;
  }

  function flushReadQueue() {
    const keys = Object.keys(readQueue);
    if (!keys.length) return;
    const upd = {};
    keys.forEach((k) => { if (!keepUnread.has(k.split('/')[0])) upd[k] = true; delete readQueue[k]; });
    if (!Object.keys(upd).length) return;
    /* Re-queue on failure. Previously the write had no callback, so one
       offline/denied update silently dropped the read flag forever and the
       sender's double tick stayed stuck on one check. */
    db.ref('chat_messages').update(upd, (err) => {
      if (!err) return;
      Object.keys(upd).forEach((k) => { readQueue[k] = true; });
      setTimeout(flushReadQueue, 2000);
    });
  }

  function markAllAsRead() {
    for (const id in messages) {
      const m = messages[id];
      if (keepUnread.has(id)) continue;
      if (!isMyMsg(m) && !m.read) {
        m.read = true;
        readQueue[id + '/read'] = true;
        const row = document.getElementById('msg-' + id);
        if (row) {
          const ticks = row.querySelector('.chat-ticks');
          if (ticks) { ticks.classList.add('read'); ticks.innerHTML = tickSvg(true); }
        }
      }
    }
    flushReadQueue();
  }

  function markUnread() {
    const id = menuMsgId, m = id && messages[id];
    closeMenu();
    if (!m || isMyMsg(m)) return;
    keepUnread.add(id);
    delete readQueue[id + '/read'];
    m.read = false;
    db.ref('chat_messages/' + id + '/read').remove();
    chatToast('ما عاد يبيّن إني شفتها');
    try { if (navigator.vibrate) navigator.vibrate(20); } catch (_) {}
  }

  /* ---------- pinned message ---------- */
  function pinText(m) {
    if (!m) return 'رسالة';
    if (m.deleted) return 'رسالة محذوفة';
    if (m.type === 'image') return '📷 صورة' + (m.text && m.text !== 'صورة' ? ' — ' + m.text : '');
    if (m.type === 'video') return '🎬 فيديو';
    if (m.type === 'voice') return '🎤 رسالة صوتية';
    if (m.type === 'music') return '🎵 ' + String(m.mt || '') + (m.ma ? ' — ' + m.ma : '');
    return String(m.text || 'رسالة').replace(/\s+/g, ' ').slice(0, 140);
  }

  function renderPinned() {
    const bar = $('pinBar'), tx = $('pinBarTxt');
    if (!bar || !tx) return;
    const on = !!(chatPinned && chatPinned.id && chatPinned.text);
    bar.classList.toggle('on', on);
    bar.setAttribute('aria-hidden', on ? 'false' : 'true');
    if (on) tx.textContent = chatPinned.text;
  }

  function listenPinned() {
    if (pinnedBound) return;
    pinnedBound = true;
    db.ref('chat_pinned').on('value', (snap) => {
      const v = snap.val();
      chatPinned = (v && v.id) ? v : null;
      renderPinned();
    }, () => {});
  }

  function togglePin() {
    const id = menuMsgId;
    closeMenu();
    if (!id) return;
    if (chatPinned && chatPinned.id === id) { unpinMessage(); return; }
    const m = messages[id];
    if (!m) return;
    chatPinned = { id: id, user: m.user || '', text: pinText(m), by: myName };
    renderPinned();
    try { db.ref('chat_pinned').set({ id: id, user: m.user || '', text: pinText(m), by: myName, t: firebase.database.ServerValue.TIMESTAMP }); } catch (e) {}
    chatToast('تثبّتت الرسالة فوق');
    try { if (navigator.vibrate) navigator.vibrate(18); } catch (_) {}
  }

  function unpinMessage() {
    chatPinned = null;
    renderPinned();
    try { db.ref('chat_pinned').remove(); } catch (e) {}
    chatToast('انلغى تثبيت الرسالة');
  }

  function jumpToPinned() {
    if (!chatPinned || !chatPinned.id) return;
    jumpTo(chatPinned.id);
  }

  /* ---------- scroll helpers ---------- */
  function chatBottomGap() {
    const list = $('messagesList');
    if (!list) return 0;
    return Math.max(0, list.scrollHeight - list.scrollTop - list.clientHeight);
  }

  function scrollChatBottom(smooth) {
    const list = $('messagesList');
    if (!list) return;
    unreadWhileAway = 0;
    scrollDownPaint();
    try {
      if (smooth && list.scrollTo) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
      else list.scrollTop = list.scrollHeight;
    } catch (e) { list.scrollTop = list.scrollHeight; }
    /* Programmatic scrolling may not emit a scroll event in every browser,
       so repaint the arrow/badge right after landing at the bottom. */
    scrollDownPaint();
    requestAnimationFrame(scrollDownPaint);
  }

  /* Late layout changes (images, videos, embeds, reply bar) used to push the
     last bubble above the composer. This re-pins the list to the bottom, but
     only when the reader is already near it, so browsing older messages is
     never interrupted. Timers cover slow media decode on iOS. */
  let chatBottomRaf = 0, chatBottomT1 = 0, chatBottomT2 = 0;
  function chatNearBottom(px) {
    const list = $('messagesList');
    if (!list) return false;
    return list.scrollHeight - list.scrollTop - list.clientHeight < (px || 160);
  }
  function scheduleChatBottom() {
    if (chatBottomRaf) return;
    chatBottomRaf = requestAnimationFrame(() => {
      chatBottomRaf = 0;
      const box = $('chatBox');
      if (!box || !box.classList.contains('open')) return;
      scrollChatBottom(false);
      clearTimeout(chatBottomT1); clearTimeout(chatBottomT2);
      chatBottomT1 = setTimeout(() => { if (chatNearBottom(240)) scrollChatBottom(false); }, 120);
      chatBottomT2 = setTimeout(() => { if (chatNearBottom(280)) scrollChatBottom(false); }, 380);
    });
  }
  function keepChatPinned() {
    const box = $('chatBox');
    if (!box || !box.classList.contains('open') || box.classList.contains('match')) return;
    if (chatNearBottom(300)) scheduleChatBottom();
  }

  /* Opening the keyboard has to reveal the latest message, like every other
     messenger. --msg-clear (the list's bottom clearance) grows in the same
     frame the keyboard is measured, and the tail ends up above that new
     padding instead of at the bottom — so re-pin the list a few times while
     iOS finishes the keyboard / emoji-panel transition. */
  let pinOpenSeq = 0, pinOpenRaf = 0, pinOpenTimer = 0;
  function pinChatBottomOpen(light) {
    const box = $('chatBox'), list = $('messagesList');
    if (!box || !list || !box.classList.contains('open') || box.classList.contains('match')) return;
    const jump = () => {
      if (!box.classList.contains('open')) return;
      try { list.scrollTop = list.scrollHeight; } catch (e) {}
      scrollDownPaint();
    };
    cancelAnimationFrame(pinOpenRaf);
    clearTimeout(pinOpenTimer);
    const seq = ++pinOpenSeq;
    pinOpenRaf = requestAnimationFrame(jump);
    /* One settle after the native keyboard frame is enough now that the shell
       no longer resizes. Five overlapping re-pins used to shake the list. */
    pinOpenTimer = setTimeout(() => {
      if (seq === pinOpenSeq && box.classList.contains('open')) jump();
    }, light ? 180 : 300);
  }

  function scrollDownPaint() {
    const b = $('scrollDownBtn');
    if (!b) return;
    const show = chatBottomGap() > 320;
    b.classList.toggle('on', show);
    if (!show) { unreadWhileAway = 0; b.classList.remove('has-new'); return; }
    const badge = $('scrollDownBadge');
    if (badge) badge.textContent = unreadWhileAway > 99 ? '99+' : String(unreadWhileAway);
    b.classList.toggle('has-new', unreadWhileAway > 0);
  }

  function maybeLoadOlder() {
    if (loadingOlder || noMoreOlder) return;
    const list = $('messagesList');
    if (!list || list.scrollTop > 450) return;
    loadOlder(() => { scrollDownPaint(); });
  }

  document.addEventListener('visibilitychange', () => { markChatPresence(!document.hidden && isChatOpen()); if (chatStarted && isChatOpen()) { markAllAsRead(); clearNotifs(); initPush(); } });
  window.addEventListener('focus', () => { try { if (chatStarted && isChatOpen()) { markAllAsRead(); clearNotifs(); } } catch (e) {} });

  function fillRow(row, id, data, isMe, pop) {
    if (data.deleted) {
      row.className = 'chat-row del-note';
      row.innerHTML = '<div class="del-text">تم حذف رسالة بواسطة ' + escapeHtml(data.delBy || '') + '</div>';
      return;
    }
    /* r51 — a capsule opening is a permanent, small centred chat note. */
    if (data.capsule) {
      row.className = 'chat-row cap-note';
      row.innerHTML = '<div class="cap-note-text">' + escapeHtml(data.text || 'نفتحت كبسولتكون') + '</div>';
      return;
    }
    const isImg = data.type === 'image' && !!data.mid;
    const isVid = data.type === 'video' && !!data.mid;
    const isVoice = data.type === 'voice' && !!data.mid;
    const isMus = data.type === 'music' && !!(data.mp || data.vid);
    const fxk = (data.type !== 'gift' && !isImg && !isVid && !isVoice && FX_BUBBLE[data.fx]) ? data.fx : null;
    const emojiOnly = !fxk && !isImg && !isVid && !isVoice && !data.replyTo && isOnlyEmoji(data.text);
    row.className = 'chat-row ' + (isMe ? 'me' : 'other') + (pop ? ' pop' : '');
    const oldMedia = (isImg || isVoice || isVid) ? row.querySelector('.chat-media, .chat-voice, .chat-video') : null;
    const oldCard = row.querySelector('.link-card.playing');
    const oldLegacy = row.querySelector('.chat-legacy');
    const isLegacy = !isImg && !isVid && !isVoice && !!(data.image || data.audio);
    const giftWasOpen = !!row.querySelector('.gift.open');

    let quote = '';
    if (data.replyTo) {
      const r = data.replyTo;
      const hasThumb = r.kind === 'image' && r.mid;
      quote = '<div class="chat-quote' + (hasThumb ? ' has-thumb' : '') + '" data-jump="' + escapeHtml(r.id) + '">' +
        (hasThumb ? '<span class="q-thumb" data-mid="' + escapeHtml(r.mid) + '"></span>' : '') +
        '<div class="q-col"><b>' + aeText(r.user) + '</b><div class="q-text">' + aeText(r.text) +
        '</div><div class="q-time">' + escapeHtml(msgTime(r)) + '</div></div></div>';
    }

    let badges = '';
    const reactions = data.reactions;
    if (reactions) {
      const counts = {};
      for (const u in reactions) counts[reactions[u]] = (counts[reactions[u]] || 0) + 1;
      const mine = reactions[myName];
      for (const e in counts) {
        badges += '<span class="chat-badge' + (e === mine ? ' mine' : '') + '" data-emoji="' + e + '">' + aeHtml(e) + (counts[e] > 1 ? ' ' + counts[e] : '') + '</span>';
      }
    }

    const ticks = isMe
      ? '<span class="chat-ticks' + (data.read ? ' read' : '') + '" role="img" aria-label="' + (data.read ? 'مقروءة' : 'أُرسلت') + '">' + tickSvg(data.read) + '</span>'
      : '';

    if (data.type === 'rps' || data.type === 'game') {
      row.className = 'chat-row game-row ' + (isMe ? 'me' : 'other') + (pop ? ' pop' : '');
      row.innerHTML = '<div class="chat-msg gmsg">' + (data.type === 'rps' ? rpsHtml(id, data) : inviteHtml(id, data)) + '<div class="chat-time">' + escapeHtml(msgTime(data)) + ticks + '</div></div>';
      return;
    }

    let body, isReelLink = false;
    if (isImg) {
      let w = Math.max(1, Math.min(4000, Number(data.w) || 240)), h = Math.max(1, Math.min(4000, Number(data.h) || 180));
      let dw = Math.min(240, w);
      if (dw * h / w > 320) dw = Math.round(320 * w / h);
      body = '<div class="chat-media" data-mid="' + escapeHtml(data.mid) + '" style="width:' + dw + 'px;aspect-ratio:' + w + '/' + h + '"></div>';
    } else if (isVid) {
      let w = Math.max(1, Math.min(4000, Number(data.w) || 360)), h = Math.max(1, Math.min(4000, Number(data.h) || 200));
      let dw = Math.min(250, w);
      if (dw * h / w > 300) dw = Math.round(300 * w / h);
      const dur = Math.max(0, Math.min(3600, Number(data.dur) || 0));
      const poster = (data.poster && /^data:image\//.test(String(data.poster))) ? '<img class="cv-poster" alt="" src="' + escapeHtml(data.poster) + '">' : '';
      body = '<div class="chat-video" data-mid="' + escapeHtml(data.mid) + '" style="width:' + dw + 'px;aspect-ratio:' + w + '/' + h + '">' + poster +
        '<span class="cv-play"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6c0 .9 1 1.5 1.8 1L20 13c.7-.5.7-1.5 0-2L9.8 4.2C9 3.7 8 4.3 8 5.2z"/></svg></span>' +
        (dur ? '<span class="cv-dur">' + fmtDur(dur) + '</span>' : '') + '</div>';
    } else if (isVoice) {
      const dur = Math.max(1, Math.min(600, Number(data.dur) || 1));
      body = '<div class="chat-voice" data-mid="' + escapeHtml(data.mid) + '" data-dur="' + dur + '">' +
        '<button type="button" class="vp" aria-label="تشغيل"><svg class="vpPlay" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6c0 .9 1 1.5 1.8 1L20 13c.7-.5.7-1.5 0-2L9.8 4.2C9 3.7 8 4.3 8 5.2z"/></svg><svg class="vpPause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.6"/><rect x="13.5" y="5" width="4" height="14" rx="1.6"/></svg></button>' +
        '<div class="vwave">' + vWaveHtml(data.mid) + '</div>' +
        '<span class="vdur">' + fmtDur(dur) + '</span>' + (data.vfil ? '<span class="vfil-badge">مفلتر</span>' : '') + '</div>' + vtrHtml(id, data);
    } else if (isLegacy) {
      body = '<div class="chat-legacy"></div>' + (data.text ? '<div>' + escapeHtml(data.text) + '</div>' : '');
    } else if (data.type === 'gift' && data.gift) {
      body = '<div class="gift"><div class="gift-body"><div class="gift-text">' + escapeHtml(data.gift) + '</div><div class="gift-lid"></div></div></div>';
    } else if (isMus) {
      body = musicHtml(id, data);
    } else if (emojiOnly) {
      body = '<div class="emoji-native">' + aeHtml(String(data.text == null ? '' : data.text)) + '</div>';
    } else {
      const lk = parseLink(data.text);
      isReelLink = !!(lk && lk.k === 'ig' && lk.t === 'reel');
      if (lk) {
        const rest = String(data.text).replace(lk.url, '').trim();
        body = (rest ? '<div>' + aeText(rest) + '</div>' : '') + linkCardHtml(lk);
      } else {
        body = '<div>' + aeText(data.text) + '</div>';
      }
    }

    row.innerHTML = '<div class="chat-msg' + (emojiOnly ? ' emoji-only' : '') + ((isImg || isVid) ? ' media' : '') + (isVoice ? ' voice' : '') + (data.type === 'gift' && data.gift ? ' gift-msg' : '') + (fxk ? ' fxmsg ' + FX_CLASS[fxk] : '') + (isReelLink ? ' reel-msg' : '') + '">' + quote +
      body +
      (badges ? '<div class="chat-reactions">' + badges + '</div>' : '') +
      '<div class="chat-time">' + escapeHtml(msgTime(data)) + ticks + '</div>' + (fxk ? FX_DECO[fxk] : '') + '</div>';
    row.querySelectorAll('.q-thumb[data-mid]').forEach(fillQuoteThumb);

    if (oldMedia && oldMedia.dataset.mid === data.mid) {
      const ph = row.querySelector('[data-mid]');
      if (ph) ph.replaceWith(oldMedia);
    }
    if (isLegacy) {
      const lg = row.querySelector('.chat-legacy');
      const key = data.image ? 'i' + String(data.image).length : 'a' + String(data.audio).length;
      if (oldLegacy && oldLegacy.dataset.k === key) lg.replaceWith(oldLegacy);
      else {
        lg.dataset.k = key;
        if (data.image) {
          const im = new Image();
          im.className = 'chat-img'; im.alt = 'صورة'; im.decoding = 'async'; im.loading = 'lazy';
          if (data.imgW && data.imgH) im.style.aspectRatio = data.imgW + ' / ' + data.imgH;
          im.src = data.image;
          lg.appendChild(im);
        } else {
          const au = document.createElement('audio');
          au.controls = true; au.preload = 'metadata'; au.src = data.audio;
          lg.appendChild(au);
        }
      }
    }
    if (oldCard) {
      const nc = row.querySelector('.link-card');
      if (nc && nc.dataset.id === oldCard.dataset.id) nc.replaceWith(oldCard);
    }
    if (giftWasOpen) { const g = row.querySelector('.gift'); if (g) g.classList.add('open'); }
    if (isImg) {
      const mEl = row.querySelector('.chat-media');
      if (mEl && !mEl.dataset.state) {
        if (mediaCache.has(mEl.dataset.mid) || !mediaObserver) loadImage(mEl);
        else mediaObserver.observe(mEl);
      }
    }
    if (isVid) {
      const vEl = row.querySelector('.chat-video');
      if (vEl && vEl.dataset.mid && videoUrls.has(vEl.dataset.mid)) loadVideo(vEl);
    }
  }

  /* Messages render in the SAME frame they arrive — no deferred frames, no
     staged insertion. Deferring this made the chat look blank on first open
     and added a visible "still loading" delay on slower phones. The cheap
     wins stay (signature cache, skipping redundant layout reads); the frame
     slicing that caused the complaint is gone. */
  function flushMessages() {
    if (!pending.size) return;
    const list = $('messagesList');
    const typingRow = $('typingRow');
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
    const open = isChatOpen();
    let frag = null, scroll = false, chime = false, partnerNew = false, incoming = null, incomingCount = 0, fxIn = null;

    pending.forEach((item, id) => {
      const data = item.data;
      messages[id] = data;
      /* Firebase keys are time-ordered, so the largest key is the cursor for
         every future catch-up read. Advance it even for secret/deleted rows. */
      if (oldestKey === null || id < oldestKey) oldestKey = id;
      if (lastMsgKey === null || id > lastMsgKey) lastMsgKey = id;
      const isMe = isMyMsg(data);
      if (secretKey(data.fx)) {
        if (item.live && !isMe && open && !playedFx.has(id)) { markFx(id); fxIn = data.fx; }
        if (!isMe && !data.read && open && readAllowed() && !keepUnread.has(id)) { data.read = true; readQueue[id + '/read'] = true; }
        return;
      }
      if (!hasMessageContent(data)) return;
      let row = document.getElementById('msg-' + id);
      /* getElementById can find a detached node left over from an older render.
         Treat it as missing so the row is rebuilt inside the real list. */
      if (row && row.parentNode !== list) { row.remove(); row = null; }
      const isNew = !row;
      if (isNew) {
        row = document.createElement('div');
        row.id = 'msg-' + id;
        row.dataset.id = id;
        (frag || (frag = document.createDocumentFragment())).appendChild(row);
        if (item.live) {
          if (isMe) scroll = true;
          else {
            partnerNew = true;
            if (open) { chime = true; if (data.fx && !playedFx.has(id)) { markFx(id); fxIn = data.fx; } }
            else { incoming = data; incomingCount++; }
          }
        }
      }
      fillRow(row, id, data, isMe, isNew && item.live);
      if (!isMe && !data.read && open && readAllowed() && !keepUnread.has(id)) { data.read = true; readQueue[id + '/read'] = true; }
    });
    pending.clear();
    recentMediaCache = null;
    scheduleMediaPreview();

    if (frag) list.insertBefore(frag, typingRow);
    /* The composer/list clearance only changes when the reply panel is open
       or the keyboard moves — not when a message arrives. Skip the forced
     layout read on every batch; openReply() already recalculates it. */
    if (frag && $('replyPreview') && $('replyPreview').classList.contains('open')) {
      try { syncReplyLayout(); } catch (e) {}
    }
    if (frag && (near || scroll)) {
      scrollChatBottom(false);
      scheduleChatBottom();
    } else if (frag && partnerNew && !near) {
      unreadWhileAway++;
    }
    scrollDownPaint();
    if (partnerNew && partnerTyping) { partnerTyping = false; updateTypingUI(); }
    flushReadQueue();
    if (chime && settings.sound) playSoftSound();
    if (incoming) notifyIncoming(incoming, incomingCount);
    if (fxIn) runFx(fxIn);
  }

  /* Older messages are built off-DOM and inserted ONCE. Inserting them a
     chunk at a time made the list twitch as every chunk shifted the scroll;
     one insertion with a measured scroll anchor keeps the message the user is
     reading pinned to the exact same pixel — no jump, no bounce. */
  function loadOlder(cb) {
    if (loadingOlder || noMoreOlder || !oldestKey) { if (cb && noMoreOlder) cb(); return; }
    loadingOlder = true;
    db.ref('chat_messages').orderByKey().endAt(oldestKey).limitToLast(OLDER_BATCH + 1).once('value', (snap) => {
      const items = [];
      snap.forEach((ch) => { if (ch.key !== oldestKey) items.push([ch.key, ch.val()]); });
      if (!items.length) { noMoreOlder = true; loadingOlder = false; if (cb) cb(); return; }
      const list = $('messagesList');
      const prevH = list.scrollHeight, prevTop = list.scrollTop;
      /* Keep the message the user is looking at fixed on screen while
         older rows are inserted above it (prevents the jump/bounce). */
      let anchor = null, anchorTop = 0;
      const rows = list.querySelectorAll('.chat-row');
      for (let ri = 0; ri < rows.length; ri++) {
        if (rows[ri].offsetTop + rows[ri].offsetHeight > list.scrollTop + 1) {
          anchor = rows[ri]; anchorTop = rows[ri].offsetTop; break;
        }
      }
      const frag = document.createDocumentFragment();
      items.forEach((it) => {
        const id = it[0], data = it[1];
        if (document.getElementById('msg-' + id)) return;
        messages[id] = data;
        if (!hasMessageContent(data)) return;
        const row = document.createElement('div');
        row.id = 'msg-' + id;
        row.dataset.id = id;
        fillRow(row, id, data, isMyMsg(data), false);
        frag.appendChild(row);
      });
      list.insertBefore(frag, list.firstChild);
      let lastOffset = anchorTop;
      const restore = () => {
        if (anchor && anchor.isConnected) {
          const d = anchor.offsetTop - lastOffset;
          if (d) { list.scrollTop += d; lastOffset += d; }
        } else {
          list.scrollTop = prevTop + (list.scrollHeight - prevH);
        }
      };
      restore();
      requestAnimationFrame(restore);
      setTimeout(restore, 120);
      setTimeout(restore, 400);
      oldestKey = items[0][0];
      if (items.length < OLDER_BATCH) noMoreOlder = true;
      loadingOlder = false;
      recentMediaCache = null;
      scheduleMediaPreview();
      if (cb) cb();
    });
  }

  let kissTapId = '', kissTapAt = 0;
  $('messagesList').addEventListener('click', (e) => {
    if (e.target.closest('audio')) return;
    const gAcc = e.target.closest('.game-accept');
    if (gAcc) { acceptGame(gAcc.dataset.id); return; }
    const gDec = e.target.closest('.game-decline');
    if (gDec) { declineGame(gDec.dataset.id); return; }
    const gCan = e.target.closest('.game-cancel');
    if (gCan) { cancelGameInvite(gCan.dataset.id); return; }
    const gOpen = e.target.closest('.game-open');
    if (gOpen) { openLiveFromCard(); return; }
    const rpsP = e.target.closest('.rps-opt');
    if (rpsP) {
      const gr = rpsP.closest('.chat-row');
      if (gr && gr.dataset.id) rpsPick(gr.dataset.id, rpsP.dataset.pick);
      return;
    }
    const rpsA = e.target.closest('.rps-again');
    if (rpsA) {
      const gr = rpsA.closest('.chat-row');
      if (gr && gr.dataset.id) rpsAgain(gr.dataset.id);
      return;
    }
    const lgImg = e.target.closest('.chat-legacy img');
    if (lgImg) { $('imgViewerImg').src = lgImg.src; $('imgViewer').classList.add('open'); $('imgViewer').classList.remove('zoomed', 'zooming'); imgZoomReset('imgViewer', 'imgViewerImg'); return; }
    const lx = e.target.closest('.lc-x');
    if (lx) { stopLinkCard(lx.closest('.link-card')); return; }
    const lc = e.target.closest('.link-card');
    if (lc) { playLinkCard(lc); return; }
    const vt = e.target.closest('.vtr-btn');
    if (vt) { toggleTr(vt); return; }
    const gf = e.target.closest('.gift');
    if (gf) {
      const opening = !gf.classList.contains('open');
      gf.classList.toggle('open');
      if (opening) { const grow = gf.closest('.chat-row'); if (grow && grow.dataset.id) sendTap(grow.dataset.id); }
      return;
    }
    const vp = e.target.closest('.vp');
    if (vp) { toggleVoice(vp.closest('.chat-voice')); return; }
    const mus = e.target.closest('.chat-music');
    if (mus) {
      /* The sleeve opens the music search — except while its own song is
         already playing, so tapping the artwork to stop the disc never
         throws the search sheet on top of the player. */
      if (e.target.closest('.cm-cover') && !mus.classList.contains('playing')) openMusic();
      return;
    }
    const cvid = e.target.closest('.chat-video');
    if (cvid) {
      const hasVid = !!cvid.querySelector('video');
      if (cvid.dataset.state === 'err') { cvid.classList.remove('err'); cvid.dataset.state = ''; loadVideo(cvid, true); }
      else if (!hasVid) loadVideo(cvid, true);
      return;
    }
    const media = e.target.closest('.chat-media');
    if (media) { onMediaTap(media); return; }
    const badge = e.target.closest('.chat-badge');
    if (badge) {
      const brow = badge.closest('.chat-row');
      if (brow && brow.dataset.id) react(brow.dataset.id, badge.dataset.emoji);
      return;
    }
    const msg = e.target.closest('.chat-msg');
    if (!msg) return;
    const row = msg.closest('.chat-row');
    if (!row || !row.dataset.id) return;
    const jump = e.target.closest('[data-jump]');
    if (jump) { e.stopPropagation(); jumpTo(jump.dataset.jump); return; }
    const now = Date.now();
    if (kissTapId === row.dataset.id && now - kissTapAt < 340) {
      kissTapId = ''; kissTapAt = 0;
      kissMsg(row, msg);
      return;
    }
    kissTapId = row.dataset.id; kissTapAt = now;
    if (fxTap(msg)) sendTap(row.dataset.id);
  });

  /* Vinyl card: drag the disc to spin it up and start the song; a plain tap
     stops whatever is playing on that card. */
  (function () {
    const list = $('messagesList');
    if (!list || list.__discBound) return;
    list.__discBound = true;
    let drag = null;
    const discFrom = (t) => (t && t.closest ? t.closest('.chat-music .cm-disc') : null);
    const midOf = (disc) => {
      const card = disc.closest('.chat-music');
      const row = disc.closest('.chat-row');
      return (card && card.dataset.mid) || (row && row.dataset.id) || '';
    };
    list.addEventListener('pointerdown', (e) => {
      const disc = discFrom(e.target);
      if (!disc || e.button === 2) return;
      const mid = midOf(disc);
      if (!mid) return;
      drag = { disc, mid, x: e.clientX, y: e.clientY, rot: 0, moved: false, scroll: false, pid: e.pointerId };
      disc.classList.add('dragging');
      disc.style.animation = 'none';
      disc.style.transform = 'rotate(0deg)';
      try { disc.setPointerCapture(e.pointerId); } catch (err) {}
    });
    list.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pid) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag.scroll = true; return; }
      if (!drag.moved && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) drag.moved = true;
      if (!drag.moved) return;
      drag.rot = dx * 1.8;
      drag.disc.style.transform = 'rotate(' + drag.rot + 'deg)';
    });
    const end = (e) => {
      if (!drag || (e && e.pointerId !== drag.pid)) return;
      const d = drag;
      drag = null;
      d.disc.classList.remove('dragging');
      d.disc.style.animation = '';
      d.disc.style.transform = '';
      if (d.scroll || (e && e.type === 'pointercancel')) return;
      if (d.moved && Math.abs(d.rot) > 16) {
        d.disc.style.animationDelay = (-Math.abs(d.rot) / 360 * 3.2) + 's';
        const r = musRemote;
        const same = !!(r && r.playing && r.mid === d.mid);
        const a = musEl();
        /* Spinning the vinyl while its song is already playing scrubs the
           track: one full turn ≈ ±90 s, clamped to the real duration. */
        if (same && a && isFinite(a.duration) && a.duration > 1) {
          const delta = (d.rot / 360) * Math.min(90, a.duration);
          try {
            a.currentTime = Math.max(0, Math.min(a.duration - 0.4, (a.currentTime || 0) + delta));
          } catch (err) {}
          if (musMsgId === d.mid) musPublish(true, a.currentTime || 0);
          musPaint(); playerPaint();
          return;
        }
        if (!same) musToggle(d.mid);
      } else {
        musToggle(d.mid);
      }
    };
    list.addEventListener('pointerup', end);
    list.addEventListener('pointercancel', end);
  })();

  (function () {
    const list = $('messagesList');
    let tm = 0, sx = 0, sy = 0, fired = false;
    let sMsg = null, sDir = 0, sId = 0, sSwiping = false, sHint = null, sRow = null;
    const resetSwipe = (animate) => {
      if (sMsg) {
        sMsg.style.transition = animate ? 'transform .18s ease-out' : 'none';
        sMsg.style.transform = '';
      }
      if (sHint) sHint.style.opacity = '0';
      sMsg = null; sRow = null; sDir = 0; sId = 0; sSwiping = false;
    };
    list.addEventListener('pointerdown', (e) => {
      /* Dragging the vinyl must not be read as a swipe-to-reply or a
         long-press menu on the message. */
      if (e.target.closest('.cm-disc')) return;
      const msg = e.target.closest('.chat-msg'), row = msg && msg.closest('.chat-row');
      if (!row || !row.dataset.id) return;
      fired = false; sx = e.clientX; sy = e.clientY;
      sMsg = msg; sRow = row; sId = row.dataset.id;
      sDir = row.classList.contains('me') ? -1 : 1;
      sSwiping = false;
      sHint = msg.querySelector('.swipe-hint');
      clearTimeout(tm);
      tm = setTimeout(() => { fired = true; try { if (navigator.vibrate) navigator.vibrate(15); } catch (_) {} openMenu(row.dataset.id, msg); }, 380);
    });
    list.addEventListener('pointermove', (e) => {
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearTimeout(tm);
      if (!sMsg) return;
      if (!sSwiping) {
        if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.6 && dx * sDir > 0) sSwiping = true;
        else if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { resetSwipe(false); return; }
        else return;
      }
      const v = Math.max(0, Math.min(dx * sDir, 72));
      sMsg.style.transition = 'none';
      sMsg.style.transform = 'translateX(' + (v * sDir) + 'px)';
      if (!sHint) { sHint = document.createElement('span'); sHint.className = 'swipe-hint'; sHint.textContent = '↩'; sMsg.appendChild(sHint); }
      const op = Math.min(1, v / 60);
      sHint.style.opacity = String(op);
      sHint.style.transform = 'translateY(-50%) scale(' + (0.6 + op * 0.45) + ')';
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => list.addEventListener(ev, (e) => {
      clearTimeout(tm);
      if (sMsg && sSwiping) {
        const dx = (typeof e.clientX === 'number' ? e.clientX : sx) - sx;
        const v = dx * sDir;
        const id = sId;
        resetSwipe(true);
        if (v >= 60 && id) { fired = true; startReply(id); return; }
      } else if (sMsg) { resetSwipe(true); }
    }));
    list.addEventListener('click', (e) => { if (fired) { fired = false; e.stopPropagation(); e.preventDefault(); } }, true);
    list.addEventListener('contextmenu', (e) => e.preventDefault());
  })();

  function jumpTo(id, depth) {
    const el = document.getElementById('msg-' + id);
    if (!el) {
      const d = depth || 0;
      if (!noMoreOlder && d < 60) loadOlder(() => {
        requestAnimationFrame(() => requestAnimationFrame(() => jumpTo(id, d + 1)));
      });
      return;
    }
    const list = $('messagesList');
    let prevSB = '';
    try { if (list) { prevSB = list.style.scrollBehavior || ''; list.style.scrollBehavior = 'auto'; } } catch (e) {}
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    if (list) setTimeout(() => { try { list.style.scrollBehavior = prevSB; } catch (e) {} }, 120);
    const bubble = el.querySelector('.chat-msg');
    if (bubble) {
      bubble.classList.remove('flash');
      void bubble.offsetWidth;
      bubble.classList.add('flash');
    }
  }

  const MAX_IMG_DIM = 1024, MAX_IMG_CHARS = 160000, MAX_VOICE_SEC = 300, MAX_VOICE_CHARS = 4000000;
  const mediaCache = new Map();
  function cacheMedia(id, data) {
    mediaCache.set(id, data);
    if (mediaCache.size > 40) mediaCache.delete(mediaCache.keys().next().value);
  }
  function fmtDur(sec) { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }

  function sendMedia(kind, data, extra) {
    const mref = db.ref('chat_media').push();
    trackUp(String(data).length);
    const payload = { k: kind, d: data, by: myName, t: firebase.database.ServerValue.TIMESTAMP };
    const label = kind === 'image' ? 'صورة' : (kind === 'video' ? 'فيديو' : 'رسالة صوتية');
    const post = () => {
      const mrefMsg = db.ref('chat_messages').push(buildMsg(label, Object.assign({ type: kind, mid: mref.key }, extra)));
      /* r122 photo streak: only real chat images count (this path). AI images
         bypass sendMedia, gifts are type 'gift', videos are kind 'video'. */
      if (kind === 'image') { try { streakOnPhoto(mrefMsg.key); } catch (e) {} }
      pushNotify(label);
      cancelReply();
      stopTyping();
    };
    if (kind === 'video') {
      mref.set(payload, (err) => {
        if (err) { try { chatToast('تعذّر إرسال الفيديو — جرّب مقطعاً أقصر أو أصغر'); } catch (e) {} return; }
        try { rememberVideoUrl(mref.key, dataUrlToBlobUrl(data)); } catch (e) {}
        post();
      });
    } else {
      mref.set(payload);
      cacheMedia(mref.key, data);
      post();
    }
  }

  const MUS_REF = 'music/now';
/* Optional: your own Instagram extractor backend origin (see README/backend notes).
   Leave empty to use the best-effort public CORS proxy. */
const EXTRACTOR_URL = '';
  /* r133: only hosts verified alive (checked 2026-12-16: the other five were
     502/410/timeout) — dead entries just burn the rotation timeout. */
  const MUS_HOSTS = ['api.piped.private.coffee', 'pipedapi.ducks.party'];
  const MUS_TIMEOUT = 3500;
  let musResults = [];
  let musMsgId = null;
  let musTrack = null;
  let musRemote = null;
  let musUnlocked = false;
  let musBusy = false;
  let musHost = 0;
  let musCache = {};
  let musSeeking = false;
  let musLoadToken = 0;
  let musSearchToken = 0;
  let musPreviewing = false;
  let musPreviewTrack = null;
  let musHookPending = false;

  function musEl() { return $('musAudio'); }

  /* Apple/Deezer 30-second previews already start on the catchy part, so for
     them we keep the clip from the top. Only full-length streams get a seek
     into the hook region (past the intro, before the outro). */
  function musHookTime(dur) {
    if (!isFinite(dur) || dur < 75) return 0;
    return Math.min(dur * 0.30, 80);
  }

  /* One place that swaps the audio source: pause, set, reload. Without the
     explicit load() several mobile WebViews keep the previous buffer and the
     new song never starts — the "music plays nothing" bug. */
  function musSetSrc(a, url) {
    if (!a || !url) return false;
    try { a.pause(); } catch (e) {}
    a.src = url;
    try { a.load(); } catch (e) {}
    return true;
  }

  function musFmt(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }

  function musUnlock() {
    if (musUnlocked) return;
    const a = musEl();
    if (!a) return;
    musUnlocked = true;
    /* Never touch a.src here. The previous silent-clip unlock used to resolve
       asynchronously and pause() the real track that had just started, which is
       why music seemed completely dead. The actual play() happens inside the
       user's tap, so it is already allowed by mobile browsers. */
  }

  function musPlay() {
    if (musYtActive()) { try { musYtPlayer.unMute(); musYtPlayer.playVideo(); } catch (e) { musAsk(); } return; }
    const a = musEl();
    if (!a || !a.src) return;
    let pr = null;
    try { pr = a.play(); } catch (e) { musAsk(); return; }
    if (pr && pr.catch) pr.catch((err) => {
      const name = String((err && err.name) || '');
      if (name === 'NotAllowedError') { musAsk(); return; }
      musAsk();
    });
    else if (!pr) musAsk();
    clearTimeout(a.__wd);
    a.__wd = setTimeout(() => {
      const g = $('musGate');
      if (g && g.classList.contains('on')) return;
      if (!musTrack || !musRemote || !musRemote.playing) return;
      if (a.paused && a.readyState < 2) musFail();
    }, 9000);
  }

  /* One bad URL (expired Piped stream, blocked host, dead preview) must not
     stop the music: step down to the preview, then re-search, then give up. */
  function musFail() {
    const a = musEl();
    const tr = musTrack;
    if (!a || !tr) return;
    if (tr.full && tr.mp) {
      tr.full = false;
      a.dataset.key = 'p' + (musMsgId || '') + ':' + String(tr.mp).slice(0, 44);
      musHookPending = false;
      musSetSrc(a, tr.mp);
      musPlay(); musPaint(); playerPaint();
      return;
    }
    const tries = Number(a.dataset.try || 0);
    if (tries >= 2) { musNote('تعذّر تشغيل هالاغنية، جرّب غيرها', true); return; }
    a.dataset.try = String(tries + 1);
    musPreviewFor(tries === 0 ? tr.t : '', tries === 0 ? '' : tr.a).then((p) => {
      if (!p || !p.url || musTrack !== tr) return;
      tr.mp = p.url; tr.full = false;
      a.dataset.key = 'p' + (musMsgId || '') + ':' + String(p.url).slice(0, 44);
      musHookPending = false;
      musSetSrc(a, p.url);
      musPlay(); playerPaint();
    }, () => {});
  }

  function musAsk() {
    const g = $('musGate');
    if (g) g.classList.add('on');
  }

  function musGateTap() {
    const g = $('musGate');
    if (g) g.classList.remove('on');
    const a = musEl();
    if (!a) return;
    musPlay();
    setTimeout(() => {
      const b = musEl();
      if (b && b.paused && musRemote && musRemote.playing) musApplyRemote();
    }, 600);
  }

  function musNote(txt, bad) {
    let n = $('musNote');
    if (!n) return;
    n.textContent = txt || '';
    n.classList.toggle('bad', !!bad);
    n.classList.add('on');
    clearTimeout(n._t);
    n._t = setTimeout(() => n.classList.remove('on'), 2600);
  }

  function musVid(u) {
    const s = String(u || '');
    const m = s.match(/[?&]v=([A-Za-z0-9_-]{11})/) || s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) || s.match(/\/shorts\/([A-Za-z0-9_-]{11})/) || s.match(/\/embed\/([A-Za-z0-9_-]{11})/);
    return m ? m[1] : '';
  }

  function musTimeout(p, ms) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), ms);
      p.then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
    });
  }

  function musPiped(path) {
    const order = MUS_HOSTS.map((h, i) => MUS_HOSTS[(musHost + i) % MUS_HOSTS.length]);
    return new Promise((resolve, reject) => {
      let i = 0;
      const next = () => {
        if (i >= order.length) return reject(new Error('no-host'));
        const h = order[i++];
        const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        const to = setTimeout(() => { try { if (ctl) ctl.abort(); } catch (e) {} }, MUS_TIMEOUT);
        fetch('https://' + h + path, ctl ? { signal: ctl.signal } : undefined)
          .then((r) => (r.ok ? r.json() : Promise.reject(new Error('http' + r.status))))
          .then((j) => {
            clearTimeout(to);
            if (!j || j.error) throw new Error(String((j && j.error) || 'bad').slice(0, 50));
            const k = MUS_HOSTS.indexOf(h);
            if (k >= 0) musHost = k;
            resolve(j);
          })
          .catch(() => { clearTimeout(to); next(); });
      };
      next();
    });
  }

  function musStream(vid) {
    const hit = musCache[vid];
    if (hit && Date.now() - hit.at < 12 * 60 * 1000) return Promise.resolve(hit.url);
    return musPiped('/streams/' + encodeURIComponent(vid)).then((j) => {
      const arr = (j.audioStreams || []).filter((s) => s && s.url);
      let pick = null;
      if (arr.length) {
        const el = musEl();
        const okMime = (s) => { try { return (!el || !el.canPlayType || !s.mimeType) ? true : !!el.canPlayType(String(s.mimeType)); } catch (e) { return true; } };
        const playable = arr.filter(okMime);
        const pool = playable.length ? playable : arr;
        const m4a = pool.filter((s) => /audio\/(mp4|aac)/i.test(String(s.mimeType || '')));
        const use = m4a.length ? m4a : pool;
        use.sort((x, y) => (Number(y.bitrate) || 0) - (Number(x.bitrate) || 0));
        pick = use.find((s) => { const b = Number(s.bitrate) || 0; return b >= 96000 && b <= 160000; }) || use[0];
      }
      /* The host often returns 0 audio streams but a muxed 360p MP4 (itag 18)
         that carries the full audio track. That still plays in <audio>. */
      if (!pick) {
        const mux = (j.videoStreams || []).filter((s) =>
          s && s.url && Number(s.itag) > 0 && s.videoOnly !== true && /^video\/mp4/i.test(String(s.mimeType || '')));
        mux.sort((a, b) => (Number(b.itag) === 18 ? 1 : 0) - (Number(a.itag) === 18 ? 1 : 0));
        pick = mux[0] || null;
      }
      if (!pick) throw new Error('no-audio');
      musCache[vid] = { url: pick.url, at: Date.now() };
      return pick.url;
    });
  }

  function musArt(u) {
    const s = String(u || '');
    if (!s) return '';
    return s.replace(/\/\d+x\d+[a-z]*\./, '/400x400bb.');
  }

  function musicHtml(id, data) {
    const art = String(data.mart || '');
    return '<div class="chat-music" data-mid="' + escapeHtml(id) + '">' +
      '<div class="cm-stage">' +
        '<button type="button" class="cm-cover"' + (art ? ' style="background-image:url(&quot;' + escapeHtml(safeCssUrl(art)) + '&quot;)"' : '') + ' aria-label="بحث في الموسيقى" title="بحث في الموسيقى"></button>' +
        '<span class="cm-disc" role="button" tabindex="0" aria-label="اسحب القرص للتدوير أو اضغط للإيقاف"><span class="cm-disc-art"' + (art ? ' style="background-image:url(&quot;' + escapeHtml(safeCssUrl(art)) + '&quot;)"' : '') + '></span></span>' +
      '</div>' +
      '<b class="cm-title">' + escapeHtml(data.mt || '') + '</b>' +
      '<small class="cm-artist">' + escapeHtml(data.ma || '') + '</small>' +
      '</div>';
  }

  function musPaint() {
    const a = musEl();
    const g = $('musGate');
    if (g && a && !a.paused) g.classList.remove('on');
    musMediaSession();
    const playing = !!(musRemote && musRemote.playing) && !!a && !a.paused;
    const mid = musRemote ? musRemote.mid : musMsgId;
    document.querySelectorAll('.chat-music').forEach((el) => {
      const active = !!(mid && el.dataset.mid === mid);
      el.classList.toggle('playing', active && playing);
    });
  }

  /* r132 segment picker: seeded waveform bars + draggable selection window
     over the preview. Dragging seeks the preview to the selection start and
     loops it there for audition; sending stamps ms/me on the message and
     shared playback starts at ms and stops (publishes pause) at me. */
  /* r134 embedded-YouTube transport for music: public stream extractors are
     bot-walled (LOGIN_REQUIRED), so full songs play through a dedicated
     hidden YT iframe player. The <audio> paths remain as fallback. */
  let musYtPlayer = null, musYtReady = false, musYtPending = null, musYtVid = '', musYtPaintTimer = 0, musYtPoll = 0, musYtFailed = false;
  function musYtActive() { return !!(musTrack && musTrack.mf && (musTrack.vid || (musPreviewing && musPreviewTrack && musPreviewTrack.vid)) && musYtPlayer); }
  function musCurT() {
    if (musYtActive()) { try { return musYtPlayer.getCurrentTime() || 0; } catch (e) { return 0; } }
    const a = musEl(); return a ? (a.currentTime || 0) : 0;
  }
  function musDurT() {
    if (musYtActive()) { try { const d = musYtPlayer.getDuration(); if (d > 1) return d; } catch (e) {} }
    const a = musEl();
    return (a && isFinite(a.duration) && a.duration > 1) ? a.duration : (Number((musTrack || {}).md) || 0);
  }
  function musPaused() {
    if (musYtActive()) { try { return musYtPlayer.getPlayerState() !== 1; } catch (e) { return true; } }
    const a = musEl(); return !a || a.paused;
  }
  function musSeekT(sec) {
    if (musYtActive()) { try { musYtPlayer.seekTo(sec, true); } catch (e) {} return; }
    const a = musEl();
    if (a) { try { a.currentTime = sec; } catch (e) {} }
  }
  function musYtPause() { try { if (musYtPlayer && musYtPlayer.pauseVideo) musYtPlayer.pauseVideo(); } catch (e) {} }
  function musYtPaintStart() {
    if (!musYtPaintTimer) musYtPaintTimer = setInterval(() => { try { playerPaint(); segTick(); } catch (e) {} }, 500);
  }
  function musYtDoLoad(vid, startSec) {
    try {
      /* Start muted so autoplay is allowed; the first explicit play tap
         unmutes (musPlay). Unmuted autoplay is blocked by the browser. */
      try { musYtPlayer.mute(); } catch (e) {}
      if (musYtVid === vid && musYtPlayer.seekTo) { musYtPlayer.seekTo(startSec || 0, true); musYtPlayer.playVideo(); }
      else { musYtVid = vid; musYtPlayer.loadVideoById({ videoId: vid, startSeconds: Math.max(0, startSec || 0) }); }
      musYtPaintStart();
    } catch (e) {}
  }
  function musYtEnsure() {
    if (musYtPlayer) return true;
    if (musYtFailed) return false;
    const host = $('plYt');
    if (!host) return false;
    try { loadYouTubeApi(); } catch (e) {}
    if (typeof YT === 'undefined' || !YT.Player) {
      if (!musYtPoll) {
        let tries = 0;
        musYtPoll = setInterval(() => {
          tries++;
          if (typeof YT !== 'undefined' && YT.Player) { clearInterval(musYtPoll); musYtPoll = 0; musYtEnsure(); }
          else if (tries > 24) { clearInterval(musYtPoll); musYtPoll = 0; musYtFailed = true; }
        }, 300);
      }
      return false;
    }
    try {
      musYtPlayer = new YT.Player(host, {
        width: '2', height: '2',
        playerVars: { playsinline: 1, controls: 0, modestbranding: 1, rel: 0, disablekb: 1 },
        events: {
          onReady: () => {
            musYtReady = true;
            if (musYtPending) {
              const p = musYtPending; musYtPending = null;
              if (musPreviewing || (musTrack && musTrack.mf)) musYtDoLoad(p.vid, p.start);
            }
          },
          onStateChange: () => { try { musPaint(); playerPaint(); } catch (e) {} }
        }
      });
      return true;
    } catch (e) { musYtFailed = true; return false; }
  }
  function musYtLoad(vid, startSec) {
    if (!vid || musYtFailed) return false;
    if (!musYtEnsure()) { musYtPending = { vid: vid, start: startSec || 0 }; return true; }
    if (!musYtReady) { musYtPending = { vid: vid, start: startSec || 0 }; return true; }
    musYtDoLoad(vid, startSec || 0);
    return true;
  }

  let segSel = { on: false, start: 0, end: 30 };
  function segHash(s) {
    let h = 2166136261;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function segDur() {
    const d = musDurT();
    return d > 1 ? d : (Number((musPreviewTrack || {}).md) || 30);
  }
  function segBuildWave() {
    const bars = $('plWaveBars');
    if (!bars) return;
    const key = ((musPreviewTrack && (musPreviewTrack.t + '|' + musPreviewTrack.a)) || (musTrack && (musTrack.t + '|' + musTrack.a)) || 'song');
    if (bars.dataset.k === key) return;
    bars.dataset.k = key;
    bars.innerHTML = '';
    let h = segHash(key) || 7;
    for (let i = 0; i < 72; i++) {
      h = (Math.imul(h, 1103515245) + 12345) >>> 0;
      const v = 0.25 + (((h >>> 8) % 100) / 100) * 0.75;
      const el = document.createElement('i');
      el.style.height = Math.round(v * 100) + '%';
      bars.appendChild(el);
    }
  }
  function segRender() {
    const wrap = $('plWave'), sel = $('plWaveSel');
    if (!wrap || !sel) return;
    wrap.hidden = !musPreviewing;
    if (!musPreviewing) return;
    segBuildWave();
    const dur = segDur();
    segSel.end = Math.min(segSel.end, dur);
    segSel.start = Math.max(0, segSel.start);
    if (segSel.end - segSel.start < 3) segSel.end = Math.min(dur, segSel.start + 3);
    const x0 = (segSel.start / dur) * 100, x1 = (segSel.end / dur) * 100;
    sel.style.left = x0 + '%';
    sel.style.width = Math.max(4, x1 - x0) + '%';
    const cur = musCurT();
    const fill = ((cur - segSel.start) / Math.max(0.1, segSel.end - segSel.start)) * 100;
    const f = $('plWsFill');
    if (f) f.style.width = Math.max(0, Math.min(100, fill)) + '%';
    const s1 = $('plWsStart'), s2 = $('plWsEnd'), s3 = $('plWsLen');
    if (s1) s1.textContent = musFmt(segSel.start);
    if (s2) s2.textContent = musFmt(segSel.end);
    if (s3) s3.textContent = segSel.on ? (musFmt(segSel.end - segSel.start) + ' مقطع') : '';
  }
  function segFitTime(clientX) {
    const bars = $('plWaveBars');
    if (!bars) return 0;
    const r = bars.getBoundingClientRect();
    return Math.max(0, Math.min(segDur(), ((clientX - r.left) / Math.max(1, r.width)) * segDur()));
  }
  function segTick() {
    if (!musTrack) return;
    if (musPreviewing) {
      if (segSel.on && musCurT() >= segSel.end - 0.05) musSeekT(segSel.start);
      segRender();
      return;
    }
    const me = Number(musTrack.me) || 0;
    if (me > 0 && musCurT() >= me) {
      musSeekT(me);
      if (musYtActive()) musYtPause();
      else { const a = musEl(); if (a) { try { a.pause(); } catch (e) {} } }
      if (musRemote && musRemote.by === myName) musPublish(false, me);
    }
  }

  function playerPaint() {
    const pl = $('musPlayer');
    if (!pl || !pl.classList.contains('open')) return;
    const a = musEl();
    const tr = musTrack;
    if (!tr) { closePlayer(); return; }
    const art = $('plArt');
    if (art) { const su = safeCssUrl(tr.art); art.style.backgroundImage = su ? 'url("' + su + '")' : ''; }
    $('plT').textContent = tr.t || '';
    $('plA').textContent = tr.a || '';
    const dur = musDurT();
    const cur = musCurT();
    $('plCur').textContent = musFmt(cur);
    $('plDur').textContent = dur ? musFmt(dur) : '--:--';
    const pct = (dur && !musPaused()) ? Math.min(100, (cur / dur) * 100) : 0;
    $('plBar').style.width = pct + '%';
    $('plKnob').style.left = pct + '%';
    const on = musPreviewing ? !musPaused() : (!!(musRemote && musRemote.playing) && !musPaused());
    $('musPlayer').classList.toggle('playing', on);
    const send = $('plSend');
    if (send) send.hidden = !musPreviewing;
    $('plNote').textContent = musPreviewing ? 'اسحب صندوق التحديد على الموجة للحظة اللي تعجبك، ثم أرسل' : (tr.full === false ? 'معاينة 30 ثانية' : '');
    segRender();
  }

  function openPlayer() {
    const pl = $('musPlayer');
    if (!pl || !musTrack) return;
    pl.classList.add('open');
    playerPaint();
  }

  function closePlayer() {
    smoothClose('musPlayer');
    if (musPreviewing) {
      musPreviewing = false;
      const a = musEl();
      if (a) { try { a.pause(); } catch (e) {} }
      const send = $('plSend');
      if (send) send.hidden = true;
    }
  }

  function musApplyRemote() {
    const a = musEl();
    const r = musRemote;
    if (!a || !r) return;
    if (r.by === myName) { musPaint(); playerPaint(); return; }
    if (!r.playing) {
      if (musYtActive()) musYtPause();
      if (!a.paused) { try { a.pause(); } catch (e) {} }
      musPaint(); playerPaint();
      return;
    }
    musMsgId = r.mid || musMsgId;
    const mp = r.p || '';
    const vid = r.vid || '';
    const target = Math.max(0, (Number(r.pos) || 0) + Math.max(0, (Date.now() + serverOffset - (r.at || Date.now())) / 1000));
    const token = ++musLoadToken;
    const ensure = (url, full) => {
      if (token !== musLoadToken || !url) return;
      const key = (full ? 'v' : 'p') + (r.mid || '') + ':' + String(url).slice(0, 44);
      if (!musTrack || musTrack.key !== key || musTrack.mid !== (r.mid || '')) {
        musTrack = { mid: r.mid || '', t: r.t, a: r.a, art: r.art, vid: vid, mp: mp, md: r.md || 0, u: r.u || '', full: full, key: key, mf: r.mf ? 1 : 0, me: Math.max(0, Number(r.me) || 0), _seekMs: (full && r.mf) ? target : null };
        if (!full && !musTrack.mp) musTrack.mp = url;
        a.dataset.key = key;
        a.dataset.try = '0';
        musHookPending = !!full;
        musSetSrc(a, url);
        try { a.currentTime = target; } catch (e) {}
      } else if (Math.abs((a.currentTime || 0) - target) > 4) {
        try { a.currentTime = target; } catch (e) {}
      }
      if (a.paused) musPlay();
      musPaint(); playerPaint();
    };
    const upgrade = () => {
      if (token !== musLoadToken || !vid) return;
      musStream(vid).then((u) => {
        if (token !== musLoadToken || !u) return;
        const pos = r.mf ? target : (a.currentTime || 0);
        const wasPlaying = !a.paused;
        ensure(u, true);
        if (a.dataset.key && a.dataset.key.indexOf('v') === 0) {
          try { a.currentTime = pos; } catch (e) {}
          if (wasPlaying && a.paused) musPlay();
        }
        musPaint(); playerPaint();
      }, () => {});
    };
    /* Prefer the 30-second store preview: those clips are cut from the hook /
       chorus. Only fall back to a full stream when no preview exists, which is
       the one case where we have to guess an excerpt. */
    if (r.mf && vid) {
      musTrack = { mid: r.mid || '', t: r.t, a: r.a, art: r.art, vid: vid, mp: mp, md: r.md || 0, u: r.u || '', full: true, key: 'yt' + (r.mid || ''), mf: 1, me: Math.max(0, Number(r.me) || 0), _seekMs: null };
      musMsgId = r.mid || musMsgId;
      if (musYtLoad(vid, target)) { musPaint(); playerPaint(); }
      else upgrade();
    }
    else if (mp) ensure(mp, false);
    else if (vid) {
      musPreviewFor(r.t, r.a).then((p) => {
        if (token !== musLoadToken) return;
        if (p && p.url) { ensure(p.url, false); return; }
        upgrade();
      }, () => upgrade());
    }
  }
  function musPublish(playing, pos) {
    if (!musTrack) return;
    const a = musEl();
    const p = (pos != null) ? pos : (a ? (a.currentTime || 0) : 0);
    const base = {
      mid: musMsgId, t: musTrack.t, a: musTrack.a, art: musTrack.art,
      vid: musTrack.vid || '', p: musTrack.mp || '', md: musTrack.md || 0, u: musTrack.u || '', mf: musTrack.mf || 0, me: musTrack.me || 0,
      playing: !!playing, pos: p, by: myName
    };
    musRemote = Object.assign({}, base, { at: Date.now() + serverOffset });
    if (!playing && musYtActive()) musYtPause();
    if (!playing && a && !a.paused) { try { a.pause(); } catch (e) {} }
    db.ref(MUS_REF).set(Object.assign({}, base, { at: firebase.database.ServerValue.TIMESTAMP }));
    musPaint(); playerPaint();
  }

  function musStart(mid, tr, quiet) {
    const a = musEl();
    if (!a) return;
    musUnlock();
    musPreviewing = false;
    musPreviewTrack = null;
    const send = $('plSend');
    if (send) send.hidden = true;
    musMsgId = mid;
    musTrack = { mid: mid, t: tr.t, a: tr.a, art: tr.art, vid: tr.vid || '', mp: tr.mp || '', md: tr.md || 0, u: tr.u || '', full: false, key: '', ms: Math.max(0, Number(tr.ms) || 0), me: Math.max(0, Number(tr.me) || 0), mf: tr.mf ? 1 : 0, _seekMs: null };
    /* A tap on the vinyl card should toggle sound in place; only the cover
       (or the music sheet) is allowed to pull the full player up. */
    if (!quiet) openPlayer();
    const token = ++musLoadToken;

    const upgrade = (onFail) => {
      if (token !== musLoadToken || !musTrack.vid) { if (onFail) onFail(); return; }
      musStream(musTrack.vid).then((u) => {
        if (token !== musLoadToken || !u) return;
        const pos = (a.currentTime || 0);
        const wasPlaying = !a.paused;
        a.dataset.try = '0';
        musTrack.full = true;
        musTrack.key = 'v' + mid + ':' + String(u).slice(0, 44);
        a.dataset.key = musTrack.key;
        musHookPending = true;
        musSetSrc(a, u);
        try { a.currentTime = pos; } catch (e) {}
        if (wasPlaying) musPlay();
        musPublish(true, pos);
        musPaint(); playerPaint();
      }, () => { if (onFail) onFail(); });
    };

    const begin = (url, seekTo) => {
      if (token !== musLoadToken || !url) return;
      a.dataset.try = '0';
      musTrack.full = false;
      musTrack.mp = musTrack.mp || url;
      musTrack.key = 'p' + mid + ':' + String(url).slice(0, 44);
      a.dataset.key = musTrack.key;
      musHookPending = false;
      musSetSrc(a, url);
      const at0 = Math.max(0, Number(seekTo) || 0);
      try { a.currentTime = at0; } catch (e) {}
      musPlay();
      musPublish(true, at0);
      playerPaint();
    };

    /* r131 chosen-point sends (mf): play the FULL stream starting at the
       picked second on this device too, so both hear the same part. */
    if (tr.vid && (tr.mf || tr.ms)) {
      const startMs = Math.max(0, Number(tr.ms) || 0);
      const fallFull = () => {
        musStream(tr.vid).then((u) => {
          if (token !== musLoadToken) return;
          if (u) {
            musTrack.full = true;
            musTrack.key = 'v' + mid + ':' + String(u).slice(0, 44);
            a.dataset.key = musTrack.key;
            a.dataset.try = '0';
            musHookPending = true;
            musTrack._seekMs = startMs;
            musSetSrc(a, u);
            try { a.currentTime = startMs; } catch (e) {}
            musPlay();
            musPublish(true, startMs);
            playerPaint();
            return;
          }
          if (tr.mp) begin(tr.mp, startMs);
        }, () => { if (token === musLoadToken && tr.mp) begin(tr.mp, startMs); });
      };
      /* r134: embedded YouTube first; extractor stream is the fallback. */
      if (musYtLoad(tr.vid, startMs)) {
        musTrack.full = true;
        musTrack.key = 'v' + mid + ':' + tr.vid;
        a.dataset.key = musTrack.key;
        musPublish(true, startMs);
        playerPaint();
        setTimeout(() => { if (token === musLoadToken && !musYtReady) fallFull(); }, 7000);
        return;
      }
      fallFull();
      return;
    }
    if (tr.mp) { begin(tr.mp, Math.max(0, Number(tr.ms) || 0)); return; }
    if (musTrack.vid) {
      musPreviewFor(tr.t, tr.a).then((p) => {
        if (token !== musLoadToken) return;
        if (p && p.url) { musTrack.mp = p.url; begin(p.url); return; }
        upgrade(() => {
          musPreviewFor('', tr.a).then((p2) => {
            if (token !== musLoadToken) return;
            if (p2 && p2.url) { musTrack.mp = p2.url; begin(p2.url); return; }
            musNote('تعذّر تشغيل هالاغنية، جرّب غيرها', true);
            musPublish(false);
          });
        });
      });
      return;
    }
    musNote('ما في مصدر صوت لهالاغنية', true);
  }
  let musMsKey = '';
  function musMediaSession() {
    if (!navigator.mediaSession || typeof MediaMetadata === 'undefined' || !musTrack) return;
    const key = (musTrack.t || '') + '|' + (musTrack.a || '') + '|' + (musTrack.art || '');
    if (key === musMsKey) return;
    musMsKey = key;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: String(musTrack.t || ''),
        artist: String(musTrack.a || ''),
        album: '',
        artwork: musTrack.art ? [{ src: String(musTrack.art), sizes: '400x400', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.setActionHandler('play', () => { if (musTrack) musPublish(true); musPlay(); });
      navigator.mediaSession.setActionHandler('pause', () => { if (musTrack) musPublish(false); });
    } catch (e) {}
  }

  const musPrevCache = {};
  function musPreviewFor(t, a) {
    const q = String(((t || '') + ' ' + (a || ''))).replace(/\s+/g, ' ').trim() || String(t || '') || String(a || '');
    if (!q) return Promise.resolve(null);
    const ck = q.toLowerCase();
    const c = musPrevCache[ck];
    if (c && Date.now() - c.at < 30 * 60 * 1000) return Promise.resolve(c.v);
    return musTimeout(fetch('https://itunes.apple.com/search?media=music&entity=song&limit=3&term=' + encodeURIComponent(q))
      .then((r) => r.json())
      .then((j) => {
        const x = (j.results || []).find((y) => y.previewUrl);
        return x ? { url: x.previewUrl, art: x.artworkUrl100 || '' } : null;
      }), 5500)
      .catch(() => null)
      .then((one) => {
        if (one) return one;
        return musDeezer(q).then((list) => {
          const x = list && list[0];
          return x ? { url: x.previewUrl, art: x.artworkUrl100 || '' } : null;
        }).catch(() => null);
      })
      .then((res) => {
        if (res && res.url) musPrevCache[ck] = { v: res, at: Date.now() };
        return res;
      });
  }

  function musToggle(mid) {
    const m = messages[mid];
    if (!m || m.type !== 'music' || !(m.mp || m.vid)) return;
    const a = musEl();
    if (musRemote && musRemote.playing && musRemote.mid === mid) {
      /* The room is playing this song but *this* device never got sound out
         (autoplay gate, failed buffer). A tap should resume locally instead
         of stopping the song for both people. */
      if (musPaused() && (a.src || musYtActive()) && !musPreviewing && musMsgId === mid) { musPlay(); return; }
      musPublish(false);
      return;
    }
    musStart(mid, { t: m.mt, a: m.ma, art: m.mart, vid: m.vid || '', mp: m.mp || '', md: m.md || 0, u: m.mu || '', ms: m.ms || 0, me: m.me || 0, mf: m.mf || 0 }, true);
  }

  /* Listen-before-you-send: tap a search result, the big player opens in a
     preview mode that never publishes to Firebase until the user hits send. */
  function musPreview(tr) {
    if (!tr) return;
    const a = musEl();
    if (!a) return;
    musUnlock();
    if (musRemote && musRemote.playing && musRemote.by === myName) musPublish(false);
    musPreviewing = true;
    musMsgId = '';
    musPreviewTrack = {
      t: String(tr.trackName || tr.t || ''),
      a: String(tr.artistName || tr.a || ''),
      art: musArt(tr.artworkUrl100 || tr.art || ''),
      vid: tr.vid || '',
      mp: String(tr.previewUrl || tr.mp || ''),
      md: Math.max(0, Math.round(Number(tr.trackTimeMillis || 0) / 1000)) || (Number(tr.dur || tr.md) || 0),
      u: 'https://open.spotify.com/search/' + encodeURIComponent(String(tr.trackName || tr.t || '') + ' ' + String(tr.artistName || tr.a || '')),
      mf: 0
    };
    segSel = { on: false, start: 0, end: (musPreviewTrack.md && musPreviewTrack.md < 30) ? musPreviewTrack.md : 30 };
    musTrack = Object.assign({}, musPreviewTrack, { mid: '', full: false, key: 'preview' });
    openPlayer();
    playerPaint();
    const token = ++musLoadToken;
    const begin = (url) => {
      if (token !== musLoadToken) return;
      if (!url) { musNote('تعذّر تشغيل هالاغنية، جرّب غيرها', true); musPreviewing = false; playerPaint(); return; }
      a.dataset.try = '0';
      a.dataset.key = 'preview:' + String(url).slice(0, 44);
      musHookPending = false;
      musSetSrc(a, url);
      try { a.currentTime = 0; } catch (e) {}
      musPlay();
      playerPaint();
    };
    /* r131/r133: preview the FULL stream so the user can pick any point of
       the song ("send from here"). r133 resolve-on-tap: a preview-only
       result (iTunes/Deezer store row) is first matched to its full YouTube
       stream; the 30s store clip is only the fallback. */
    const playMp = () => {
      musPreviewTrack.mf = 0;
      if (musPreviewTrack.mp) { begin(musPreviewTrack.mp); return; }
      musPreviewFor(musPreviewTrack.t, musPreviewTrack.a).then((p) => {
        if (token !== musLoadToken) return;
        if (p && p.url) { musPreviewTrack.mp = p.url; begin(p.url); }
        else begin('');
      });
    };
    const playFull = (vid) => {
      musPreviewTrack.vid = vid;
      /* r134: embedded YouTube first (extractors are bot-walled); stream
         extractor is the fallback, then the store preview. */
      if (musYtLoad(vid, 0)) {
        musPreviewTrack.mf = 1; musTrack.mf = 1; musTrack.vid = vid; playerPaint();
        setTimeout(() => { if (token === musLoadToken && musPreviewTrack.mf === 1 && !musYtReady) { musPreviewTrack.mf = 0; musTrack.mf = 0; playMp(); } }, 7000);
        return;
      }
      musStream(vid).then((u) => {
        if (token !== musLoadToken) return;
        if (u) { musPreviewTrack.mf = 1; begin(u); }
        else playMp();
      }, () => { if (token === musLoadToken) playMp(); });
    };
    if (musPreviewTrack.vid) { playFull(musPreviewTrack.vid); return; }
    try { musNote('جارٍ جلب الأغنية كاملة…'); } catch (e) {}
    musFullFor(musPreviewTrack.t, musPreviewTrack.a, musPreviewTrack.md).then((vid) => {
      if (token !== musLoadToken) return;
      if (vid) playFull(vid);
      else playMp();
    });
  }

  function musSendPreview() {
    const tr = musPreviewTrack;
    if (!tr || !musPreviewing) return;
    /* r131 "send from here": capture the exact preview position; receivers
       start the (full) stream at this second — same part for both. */
    const ms = segSel.on ? Math.round(segSel.start * 10) / 10 : Math.max(0, Math.round(musCurT() * 10) / 10);
    const me = segSel.on ? Math.round(segSel.end * 10) / 10 : 0;
    const msg = buildMsg('ميوزيك', {
      type: 'music',
      mt: String(tr.t || '').slice(0, 90),
      ma: String(tr.a || '').slice(0, 90),
      mart: tr.art || '',
      mp: tr.mp || '',
      vid: tr.vid || '',
      mu: tr.u || '',
      md: tr.md || 0,
      ms: ms,
      me: me,
      mf: tr.mf ? 1 : 0
    });
    const ref = db.ref('chat_messages').push();
    ref.set(msg);
    musPreviewing = false;
    const send = $('plSend');
    if (send) send.hidden = true;
    closeMusic();
    cancelReply();
    stopTyping();
    if (msg.mp || msg.vid) musStart(ref.key, { t: msg.mt, a: msg.ma, art: msg.mart, vid: msg.vid, mp: msg.mp, md: msg.md, u: msg.mu, ms: msg.ms || 0, me: msg.me || 0, mf: msg.mf || 0 });
  }

  function musRenderResults() {
    const list = $('musList');
    if (!list) return;
    let h = '';
    if (musRemote && musRemote.playing) {
      h += '<button type="button" class="mus-row mus-stop" data-stop="1"><span class="mus-art"' + (musRemote.art ? ' style="background-image:url(&quot;' + escapeHtml(safeCssUrl(musRemote.art)) + '&quot;)"' : '') + '></span><span class="mus-info"><b>إيقاف للطرفين</b><small>' + escapeHtml(String(musRemote.t || '') + ' — ' + String(musRemote.a || '')) + '</small></span></button>';
    }
    if (!musResults.length) { list.innerHTML = h + '<div class="mus-empty">ما لقينا نتائج، جرّب كلمة ثانية</div>'; return; }
    for (let i = 0; i < musResults.length; i++) {
      const x = musResults[i];
      const art = musArt(x.artworkUrl100 || x.thumb || '');
      const full = !!x.vid;
      const tag = '<span class="cm-tag' + (full ? ' full' : '') + '">' + (full ? (x.dur >= 65 ? musFmt(x.dur) : 'كاملة') : 'معاينة') + '</span>';
      h += '<button type="button" class="mus-row" data-i="' + i + '"><span class="mus-art"' + (art ? ' style="background-image:url(&quot;' + escapeHtml(safeCssUrl(art)) + '&quot;)"' : '') + '></span><span class="mus-info"><b>' + escapeHtml(x.trackName || '') + '</b><small>' + escapeHtml(x.artistName || '') + tag + '</small></span></button>';
    }
    list.innerHTML = h;
  }

  function musItunes(q) {
    return musTimeout(fetch('https://itunes.apple.com/search?media=music&entity=song&limit=25&term=' + encodeURIComponent(q))
      .then((r) => r.json())
      .then((j) => (j.results || []).filter((x) => x.previewUrl)), 6000)
      .catch(() => []);
  }

  /* Deezer's API has no CORS header for normal requests, so we use its JSONP
     mode. It gives a second, independent catalogue of 30s previews which makes
     music work even when the iTunes endpoint is blocked on the user's network. */
  let musJsonpId = 0;
  function musJsonp(url, ms) {
    return new Promise((res, rej) => {
      const cb = '__musCb' + (++musJsonpId) + Date.now().toString(36);
      const el = document.createElement('script');
      let done = false;
      const finish = (ok, data) => {
        if (done) return;
        done = true;
        clearTimeout(to);
        try { delete window[cb]; } catch (e) { try { window[cb] = undefined; } catch (e2) {} }
        if (el.parentNode) el.parentNode.removeChild(el);
        if (ok) res(data); else rej(new Error('jsonp'));
      };
      const to = setTimeout(() => finish(false), ms || 7000);
      window[cb] = (d) => finish(true, d);
      el.onerror = () => finish(false);
      el.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'callback=' + cb;
      document.head.appendChild(el);
    });
  }

  function musDeezer(q) {
    const u = 'https://api.deezer.com/search?q=' + encodeURIComponent(q) + '&limit=25&output=jsonp';
    return musJsonp(u, 6500).then((j) => (j && j.data ? j.data : []).filter((x) => x && x.preview).map((x) => ({
      trackName: x.title || '',
      artistName: (x.artist && x.artist.name) || '',
      artworkUrl100: (x.album && (x.album.cover_big || x.album.cover_medium)) || '',
      previewUrl: x.preview || '',
      vid: '',
      dur: Number(x.duration) || 0,
      trackTimeMillis: (Number(x.duration) || 0) * 1000
    }))).catch(() => []);
  }

  function musPipedSearch(q) {
    return musPiped('/search?q=' + encodeURIComponent(q) + '&filter=music_songs').then((j) => {
      const out = [];
      (j.items || []).forEach((it) => {
        const vid = musVid(it.url);
        if (!vid) return;
        out.push({ trackName: it.title || '', artistName: it.uploaderName || '', artworkUrl100: it.thumbnail || '', previewUrl: '', vid: vid, dur: Number(it.duration) || 0, trackTimeMillis: (Number(it.duration) || 0) * 1000 });
      });
      return out;
    }).catch(() => []);
  }

  function musMerge(full, prev) {
    const out = [];
    const seen = {};
    full.forEach((f) => {
      const key = String(f.trackName || '').toLowerCase().slice(0, 24) + '|' + String(f.artistName || '').toLowerCase().slice(0, 16);
      seen[key] = 1;
      out.push(f);
    });
    prev.forEach((p) => {
      const key = String(p.trackName || '').toLowerCase().slice(0, 24) + '|' + String(p.artistName || '').toLowerCase().slice(0, 16);
      if (seen[key]) return;
      out.push(p);
    });
    return out;
  }

  /* r133: resolve a preview-only result to its full YouTube stream by
     title+artist+duration match, so tapping ANY result can play the whole
     song (and segment-pick anywhere in it), not just the 30s store clip. */
  const musFullCache = {};
  function musFullFor(t, a, dur) {
    const q = String(((t || '') + ' ' + (a || ''))).replace(/\s+/g, ' ').trim();
    if (!q) return Promise.resolve(null);
    const ck = q.toLowerCase();
    const c = musFullCache[ck];
    if (c && Date.now() - c.at < 30 * 60 * 1000) return Promise.resolve(c.v);
    const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\u0600-\u06FF ]/g, ' ').replace(/\s+/g, ' ').trim();
    const wt = norm(t), wa = norm(a), wantDur = Number(dur) || 0;
    return musTimeout(musPipedSearch(q), 6000).then((list) => {
      let best = null, bestScore = 0;
      (list || []).forEach((it) => {
        if (!it || !it.vid) return;
        const nt = norm(it.trackName), na = norm(it.artistName);
        let score = 0;
        if (nt && wt && (nt.includes(wt) || wt.includes(nt))) score += 3;
        else if (nt && wt) {
          const tw = wt.split(' ').filter((w) => w.length > 2);
          const hits = tw.filter((w) => nt.includes(w)).length;
          if (tw.length && hits / tw.length >= 0.6) score += 2;
        }
        if (wa && na && (na.includes(wa) || wa.includes(na))) score += 2;
        if (wantDur > 30 && it.dur > 30) {
          const dd = Math.abs(it.dur - wantDur) / wantDur;
          if (dd < 0.08) score += 2; else if (dd < 0.2) score += 1;
        }
        if (score > bestScore) { bestScore = score; best = it; }
      });
      const vid = (best && bestScore >= 3) ? best.vid : null;
      musFullCache[ck] = { v: vid, at: Date.now() };
      return vid;
    }).catch(() => null);
  }

  function musSearch() {
    const q = $('musQ').value.trim();
    const list = $('musList');
    if (!q) { list.innerHTML = '<div class="mus-empty">اكتب اسم أغنية أو مغنّي</div>'; return; }
    if (musBusy) return;
    musBusy = true;
    const token = ++musSearchToken;
    list.innerHTML = '<div class="mus-empty">جارٍ البحث…</div>';
    const release = () => { if (token === musSearchToken) musBusy = false; };
    setTimeout(release, 12000);
    /* r133 unified search: previews AND full results land together (full
       first) instead of showing preview-only rows the user can tap before
       the full ones arrive. Piped gets a 4.5s budget inside the wait. */
    const fullP = musTimeout(musPipedSearch(q), 4500).catch(() => []);
    Promise.all([
      musTimeout(musItunes(q), 5000).catch(() => []),
      musTimeout(musDeezer(q), 5000).catch(() => []),
      fullP
    ]).then((r) => {
      if (token !== musSearchToken) return;
      musResults = musMerge(r[2] || [], musMerge(r[0] || [], r[1] || []));
      release();
      musRenderResults();
    }).catch(() => { release(); if (token === musSearchToken) { musResults = []; musRenderResults(); } });
  }

  /* Keep an overlay painted while it animates out instead of snapping to
     display:none — this is what makes the sheets feel native. Reopening in the
     meantime simply re-adds .open, which disables the closing animation. */
  function smoothClose(id) {
    const el = $(id);
    if (!el || !el.classList.contains('open')) return;
    el.classList.remove('open');
    el.classList.add('modal-closing');
    clearTimeout(el.__closeT);
    el.__closeT = setTimeout(() => { el.classList.remove('modal-closing'); }, 180);
  }

  function openMusic() {
    musUnlock();
    $('musModal').classList.add('open');
    if (!$('musList').children.length) $('musList').innerHTML = '<div class="mus-empty">اكتب اسم أغنية أو مغنّي</div>';
  }

  function closeMusic() {
    try { $('musQ').blur(); } catch (e) {}
    smoothClose('musModal');
  }

  function openAttMenu() {
    const box = $('chatBox').getBoundingClientRect();
    const comp = $('chatComposer').getBoundingClientRect();
    const menu = $('attMenu');
    menu.classList.add('open');
    /* In RTL the + lives at the RIGHT end of the composer, so dock the
       chooser to that same right edge — never on the opposite side. */
    const w = menu.offsetWidth;
    const fromRight = Math.max(10, Math.min(box.right - comp.right, box.width - w - 10));
    menu.style.left = 'auto';
    menu.style.right = fromRight + 'px';
    menu.style.top = 'auto';
    menu.style.bottom = Math.max(10, box.height - (comp.top - box.top) + 8) + 'px';
  }

  function closeAttMenu() { $('attMenu').classList.remove('open'); }

  function listenMusic() {
    db.ref(MUS_REF).on('value', (snap) => {
      const v = snap.val();
      musRemote = v || null;
      musApplyRemote();
    });
  }

  (function () {
    const a = musEl();
    if (a) {
      ['timeupdate', 'play', 'pause', 'loadedmetadata', 'ended'].forEach((ev) => a.addEventListener(ev, () => { musPaint(); playerPaint(); }));
      a.addEventListener('loadedmetadata', () => {
        if (!musHookPending) return;
        musHookPending = false;
        /* r131: a chosen start (mf) wins over the guessed hook point. */
        const at = (musTrack && musTrack._seekMs != null) ? musTrack._seekMs : musHookTime(a.duration);
        if (musTrack) musTrack._seekMs = null;
        if (!at) return;
        try { a.currentTime = at; } catch (e) {}
        /* Start both devices on the same "trend" moment. */
        if (!musPreviewing && musRemote && musRemote.by === myName) musPublish(true, at);
        musPaint(); playerPaint();
      });
      a.addEventListener('playing', () => { clearTimeout(a.__wd); });
      a.addEventListener('ended', () => { if (musPreviewing) { playerPaint(); return; } if (musTrack && musRemote && musRemote.by === myName) musPublish(false); });
      a.addEventListener('error', () => { if (musTrack) musFail(); });
    }
    $('musGo').addEventListener('click', musSearch);
    $('musQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); musSearch(); } });
    $('musList').addEventListener('click', (e) => {
      if (e.target.closest('[data-stop]')) { if (musRemote && musRemote.mid) musPublish(false); musRenderResults(); return; }
      const row = e.target.closest('.mus-row[data-i]');
      if (!row) return;
      const t = musResults[Number(row.dataset.i)];
      if (t) musPreview(t);
    });
    $('musModal').addEventListener('click', (e) => { if (e.target === $('musModal')) closeMusic(); });
    $('attMenu').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-att]');
      if (!b) return;
      closeAttMenu();
      if (b.dataset.att === 'music') openMusic();
      else $('mediaPick').click();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('#attMenu') && !e.target.closest('#attachBtn')) closeAttMenu();
    }, true);
    /* r132 waveform selection binding (preview only): drag window to move,
       drag edges to trim; preview loops the selection for audition. */
    const wsel = $('plWaveSel');
    if (wsel) {
      let segDrag = null;
      wsel.addEventListener('pointerdown', (e) => {
        if (!musPreviewing) return;
        const edgeEl = e.target.closest ? e.target.closest('.mp-ws-h') : null;
        segDrag = { mode: edgeEl ? edgeEl.dataset.edge : 'move', grab: segFitTime(e.clientX) - segSel.start };
        segSel.on = true;
        try { wsel.setPointerCapture(e.pointerId); } catch (err) {}
        e.preventDefault();
      });
      wsel.addEventListener('pointermove', (e) => {
        if (!segDrag || !musPreviewing) return;
        const dur = segDur(), t = segFitTime(e.clientX);
        if (segDrag.mode === 'l') segSel.start = Math.max(0, Math.min(t, segSel.end - 3));
        else if (segDrag.mode === 'r') segSel.end = Math.max(segSel.start + 3, Math.min(dur, t));
        else {
          const len = segSel.end - segSel.start;
          const ns = Math.max(0, Math.min(Math.max(0, dur - len), t - segDrag.grab));
          segSel.start = ns; segSel.end = ns + len;
        }
        musSeekT(segSel.start);
        segRender();
      });
      ['pointerup', 'pointercancel'].forEach((ev) => wsel.addEventListener(ev, () => { segDrag = null; }));
    }
    const aSeg = musEl();
    if (aSeg) aSeg.addEventListener('timeupdate', segTick);
    ['pointerdown', 'touchend', 'click'].forEach((ev) => document.addEventListener(ev, musUnlock, { passive: true }));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const b = musEl();
      if (b && b.paused && musRemote && musRemote.playing) musPlay();
      musPaint();
      playerPaint();
    });
    const pl = $('musPlayer');
    if (pl) {
      pl.addEventListener('click', (e) => { if (e.target === pl) closePlayer(); });
      $('plPlay').addEventListener('click', () => {
        if (musPreviewing) {
          if (musYtActive() && musYtPlayer.isMuted && musYtPlayer.isMuted()) { try { musYtPlayer.unMute(); musYtPlayer.playVideo(); } catch (e) {} playerPaint(); return; }
          if (musPaused()) musPlay();
          else if (musYtActive()) musYtPause();
          else { const a = musEl(); if (a) { try { a.pause(); } catch (e) {} } }
          playerPaint();
          return;
        }
        if (!musMsgId) return;
        if (musRemote && musRemote.playing) musPublish(false);
        else musToggle(musMsgId);
      });
      $('plPrev').addEventListener('click', () => { if (!musPreviewing) musStep(-1); });
      $('plNext').addEventListener('click', () => { if (!musPreviewing) musStep(1); });
      const plSend = $('plSend');
      if (plSend) plSend.addEventListener('click', musSendPreview);
      const prog = $('plProg');
      const seekAt = (cx) => {
        const dur = musDurT();
        if (!dur) return;
        const r = prog.getBoundingClientRect();
        const pct = Math.min(1, Math.max(0, (cx - r.left) / r.width));
        const pos = pct * dur;
        musSeekT(pos);
        if (musRemote && musRemote.playing) musPublish(true, pos);
        playerPaint();
      };
      prog.addEventListener('pointerdown', (e) => { musSeeking = true; try { prog.setPointerCapture(e.pointerId); } catch (err) {} seekAt(e.clientX); });
      prog.addEventListener('pointermove', (e) => { if (musSeeking) seekAt(e.clientX); });
      prog.addEventListener('pointerup', () => { musSeeking = false; });
      prog.addEventListener('pointercancel', () => { musSeeking = false; });
    }
  })();

  function musStep(d) {
    const ids = Object.keys(messages).filter((k) => messages[k] && messages[k].type === 'music' && (messages[k].mp || messages[k].vid));
    if (!ids.length) return;
    const cur = ids.indexOf(musMsgId);
    const next = ids[(cur < 0 ? 0 : cur + d + ids.length) % ids.length];
    const m = messages[next];
    musStart(next, { t: m.mt, a: m.ma, art: m.mart, vid: m.vid || '', mp: m.mp || '', md: m.md || 0, u: m.mu || '' });
  }
  async function compressImage(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e) {
      src = await new Promise((res, rej) => {
        const u = URL.createObjectURL(file), im = new Image();
        im.onload = () => { URL.revokeObjectURL(u); res(im); };
        im.onerror = rej;
        im.src = u;
      });
    }
    const w = src.width, h = src.height;
    let scale = Math.min(1, MAX_IMG_DIM / Math.max(w, h)), q = 0.65, data = '', cw = 1, ch = 1;
    const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
    for (let i = 0; i < 5; i++) {
      cw = Math.max(1, Math.round(w * scale)); ch = Math.max(1, Math.round(h * scale));
      cv.width = cw; cv.height = ch;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
      ctx.drawImage(src, 0, 0, cw, ch);
      data = cv.toDataURL('image/jpeg', q);
      if (data.length <= MAX_IMG_CHARS) break;
      if (q > 0.45) q -= 0.1; else scale *= 0.8;
    }
    if (src.close) src.close();
    cv.width = cv.height = 0;
    return { data: data, w: cw, h: ch };
  }

  async function sendPickedFiles(files) {
    const list = Array.from(files || []).filter(Boolean);
    if (!list.length) return;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const type = String(f.type || '').toLowerCase();
      const name = String(f.name || '').toLowerCase();
      const isImg = /^image\//.test(type) || (!type && /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/.test(name));
      const isVid = /^video\//.test(type) || (!type && /\.(mp4|mov|m4v|webm|3gp|avi|mkv)$/.test(name));
      if (isImg) await sendImageFile(f);
      else if (isVid) await sendVideoFile(f);
    }
  }

  async function sendImageFile(file) {
    const type = String((file && file.type) || '');
    if (!file || (type && !/^image\//.test(type)) || !myName) return;
    const btn = $('attachBtn');
    btn.classList.add('busy');
    try {
      const r = await compressImage(file);
      sendMedia('image', r.data, { w: r.w, h: r.h });
    } catch (e) { alert('تعذّرت معالجة الصورة، جرّب صورة ثانية.'); }
    btn.classList.remove('busy');
  }

  const MAX_POSTER_CHARS = 30000;
  const VIDEO_CHUNK_BYTES = 786432; // 768 KB per database write (multiple of 3)
  const videoUrls = new Map();
  /* Every set went through a different code path, and only one of them evicted.
     Over a long session that left blob URLs (and their video buffers) pinned in
     memory. Keep one bounded rule for all of them. */
  function rememberVideoUrl(id, url) {
    videoUrls.set(id, url);
    while (videoUrls.size > 6) {
      const old = videoUrls.keys().next().value;
      if (old === id && videoUrls.size === 1) break;
      try { URL.revokeObjectURL(videoUrls.get(old)); } catch (e) {}
      videoUrls.delete(old);
    }
  }

  function bytesToB64(bytes) {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }

  function b64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function dataUrlToBlobUrl(data) {
    const m = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(data));
    if (!m) return String(data);
    if (!m[2]) return String(data);
    try {
      return URL.createObjectURL(new Blob([b64ToBytes(m[3])], { type: m[1] || 'video/mp4' }));
    } catch (e) { return ''; }
  }

  function nodeToVideoUrl(node) {
    if (!node) return '';
    if (typeof node.d === 'string' && node.d) return dataUrlToBlobUrl(node.d);
    if (node.c && typeof node.c === 'object') {
      const keys = Object.keys(node.c).sort((a, b) => (Number(a) || 0) - (Number(b) || 0));
      const parts = [];
      for (let i = 0; i < keys.length; i++) {
        const raw = node.c[keys[i]];
        if (typeof raw !== 'string' || !raw) continue;
        parts.push(b64ToBytes(raw));
      }
      if (!parts.length) return '';
      try { return URL.createObjectURL(new Blob(parts, { type: node.m || 'video/mp4' })); } catch (e) { return ''; }
    }
    return '';
  }

  function videoMeta(file) {
    return new Promise((res) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement('video');
      let done = false, poster = '';
      v.muted = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.preload = 'metadata';
      const finish = (meta) => {
        if (done) return;
        done = true;
        try { v.removeAttribute('src'); v.load(); } catch (e) {}
        try { URL.revokeObjectURL(url); } catch (e) {}
        res(meta);
      };
      const grab = () => {
        if (!poster) {
          try {
            const w = v.videoWidth || 360, h = v.videoHeight || 200;
            const scale = Math.min(1, 360 / Math.max(w, h));
            const cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round(w * scale));
            cv.height = Math.max(1, Math.round(h * scale));
            cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
            const p = cv.toDataURL('image/jpeg', 0.55);
            if (p.length <= MAX_POSTER_CHARS) poster = p;
            cv.width = cv.height = 0;
          } catch (e) { poster = ''; }
        }
        finish({ w: v.videoWidth || 0, h: v.videoHeight || 0, dur: Math.round(v.duration || 0) || 0, poster: poster });
      };
      v.onloadedmetadata = () => {
        const t = Math.min(0.2, (v.duration || 1) / 3);
        try { v.currentTime = t; } catch (e) { setTimeout(grab, 120); }
        setTimeout(grab, 1500);
      };
      v.onseeked = grab;
      v.onerror = () => finish(null);
      setTimeout(() => { if (!done) finish(null); }, 10000);
      v.src = url;
    });
  }

  function pickVideoRecMime() {
    // Only MP4/H.264 output so the clip also plays on iPhone after compression.
    const list = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4'];
    for (let i = 0; i < list.length; i++) {
      try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {}
    }
    return '';
  }

  function compressVideoForSend(file, meta, actx) {
    const keep = { file: file, mime: file.type || 'video/mp4', compressed: false, w: (meta && meta.w) || 0, h: (meta && meta.h) || 0, dur: (meta && meta.dur) || 0, poster: (meta && meta.poster) || '' };
    return new Promise((resolve) => {
      let settled = false;
      const finish = (out) => { if (settled) return; settled = true; resolve(out || keep); };
      try {
        if (!file || file.size < 2.5 * 1024 * 1024) return finish(keep);
        if (!meta || !meta.dur || meta.dur < 1 || meta.dur > 30) return finish(keep);
        if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return finish(keep);
        if (!actx || actx.state !== 'running') return finish(keep);
        const vm = pickVideoRecMime();
        if (!vm) return finish(keep);

        const srcUrl = URL.createObjectURL(file);
        const v = document.createElement('video');
        v.src = srcUrl;
        v.muted = false;
        v.setAttribute('playsinline', '');
        v.setAttribute('webkit-playsinline', '');
        v.preload = 'auto';
        let ready = false;
        const onReady = () => { ready = true; };
        v.onloadeddata = onReady;
        v.oncanplay = onReady;
        setTimeout(() => {
          if (!ready) {
            try { v.removeAttribute('src'); v.load(); } catch (e) {}
            try { URL.revokeObjectURL(srcUrl); } catch (e) {}
            return finish(keep);
          }
          start().catch(() => finish(keep));
        }, 1200);

        const start = async () => {
          let cv, cx, stream, srcNode = null, dest = null, mr = null, raf = 0;
          const cleanup = () => {
            try { cancelAnimationFrame(raf); } catch (e) {}
            try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
            try { if (srcNode) srcNode.disconnect(); } catch (e) {}
            try { if (v.paused === false) v.pause(); } catch (e) {}
            try { v.removeAttribute('src'); v.load(); } catch (e) {}
            try { URL.revokeObjectURL(srcUrl); } catch (e) {}
          };
          try {
            if (!v.videoWidth || !v.duration) { cleanup(); return finish(keep); }
            const sc = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
            let cw = Math.max(2, Math.round(v.videoWidth * sc));
            let ch = Math.max(2, Math.round(v.videoHeight * sc));
            cw -= cw % 2; ch -= ch % 2;
            cv = document.createElement('canvas');
            cv.width = cw; cv.height = ch;
            cx = cv.getContext('2d');
            stream = cv.captureStream(30);
            srcNode = actx.createMediaElementSource(v);
            dest = actx.createMediaStreamDestination();
            srcNode.connect(dest);
            dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
            if (!dest.stream.getAudioTracks().length) { cleanup(); return finish(keep); }
            mr = new MediaRecorder(stream, { mimeType: vm, videoBitsPerSecond: 1000000, audioBitsPerSecond: 96000 });
          } catch (e) { cleanup(); return finish(keep); }

          const chunks = [];
          mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
          const stopped = new Promise((res) => { mr.onstop = res; });
          let lastPct = -1;
          const draw = () => {
            if (v.paused || v.ended) return;
            try { cx.drawImage(v, 0, 0, cv.width, cv.height); } catch (e) {}
            raf = requestAnimationFrame(draw);
          };
          try {
            v.currentTime = 0;
            await v.play();
          } catch (e) { cleanup(); return finish(keep); }
          mr.start(500);
          v.ontimeupdate = () => {
            const p = Math.floor((v.currentTime / Math.max(0.1, v.duration)) * 100);
            if (p >= lastPct + 12) { lastPct = p; try { chatToast('جاري ضغط الفيديو… ' + Math.min(99, p) + '%'); } catch (e) {} }
          };
          draw();
          await new Promise((res) => {
            let done = false;
            const end = () => { if (done) return; done = true; res(); };
            v.onended = end;
            setTimeout(end, Math.max(2500, v.duration * 1000 + 6000));
          });
          try { v.pause(); } catch (e) {}
          try { cancelAnimationFrame(raf); } catch (e) {}
          await new Promise((r) => setTimeout(r, 200));
          try { if (mr.state !== 'inactive') mr.stop(); } catch (e) {}
          await Promise.race([stopped, new Promise((r) => setTimeout(r, 3000))]);
          const outType = (mr.mimeType || vm).split(';')[0];
          const blob = new Blob(chunks, { type: outType });
          cleanup();
          if (!blob.size || blob.size >= file.size * 0.92) return finish(keep);
          finish({ file: blob, mime: outType, compressed: true, w: cw, h: ch, dur: Math.round(v.duration || (meta && meta.dur) || 0), poster: (meta && meta.poster) || '' });
        };
      } catch (e) { finish(keep); }
    });
  }

  function uploadVideoChunks(mid, file, mime, onProgress) {
    return new Promise((resolve, reject) => {
      const ref = db.ref('chat_media/' + mid);
      const total = Math.max(1, Math.ceil(file.size / VIDEO_CHUNK_BYTES));
      ref.set({
        k: 'video',
        by: myName,
        t: firebase.database.ServerValue.TIMESTAMP,
        m: mime || file.type || 'video/mp4',
        n: total,
        sz: file.size
      }).then(() => {
        let done = 0, next = 0;
        const worker = async () => {
          while (true) {
            const i = next++;
            if (i >= total) return;
            const buf = await file.slice(i * VIDEO_CHUNK_BYTES, Math.min(file.size, (i + 1) * VIDEO_CHUNK_BYTES)).arrayBuffer();
            await ref.child('c').child(String(i)).set(bytesToB64(new Uint8Array(buf)));
            done++;
            if (onProgress) { try { onProgress(done / total); } catch (e) {} }
          }
        };
        Promise.all([worker(), worker(), worker(), worker()]).then(() => resolve(total)).catch(reject);
      }).catch(reject);
    });
  }

  async function sendVideoFile(file) {
    const type = String((file && file.type) || '');
    if (!file || (type && !/^video\//.test(type)) || !myName) return;
    const btn = $('attachBtn');
    btn.classList.add('busy');
    let actx = null, upMid = '', posted = false;
    try { actx = new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume().catch(() => {}); } catch (e) { actx = null; }
    try {
      if (!file.size) { chatToast('الفيديو غير صالح.'); return; }
      const meta = await videoMeta(file);
      const prepared = await compressVideoForSend(file, meta, actx);
      const out = prepared.file || file;
      const mref = db.ref('chat_media').push();
      upMid = mref.key;
      trackUp(Math.ceil(out.size * 1.37));
      chatToast(prepared.compressed ? 'جاري إرسال الفيديو المضغوط…' : 'جاري إرسال الفيديو…');
      await uploadVideoChunks(upMid, out, prepared.mime, (p) => {
        chatToast('جاري إرسال الفيديو… ' + Math.round(p * 100) + '%');
      });
      try { rememberVideoUrl(upMid, URL.createObjectURL(out)); } catch (e) {}
      const label = 'فيديو';
      db.ref('chat_messages').push(buildMsg(label, {
        type: 'video',
        mid: upMid,
        w: prepared.w || 0,
        h: prepared.h || 0,
        dur: prepared.dur || 0,
        poster: prepared.poster || ''
      }));
      posted = true;
      pushNotify(label);
      cancelReply();
      stopTyping();
      chatToast('تم إرسال الفيديو ✅');
    } catch (e) {
      if (upMid && !posted) { try { db.ref('chat_media/' + upMid).remove(); } catch (er) {} }
      chatToast('تعذّر إرسال الفيديو — جرّب فيديو ثاني.');
    } finally {
      try { if (actx && actx.state !== 'closed') actx.close(); } catch (e) {}
      btn.classList.remove('busy');
    }
  }

  function showVideo(el, src) {
    el.dataset.state = 'done';
    el.classList.remove('loading', 'err');
    const v = document.createElement('video');
    v.controls = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.preload = 'metadata';
    v.addEventListener('loadeddata', () => { el.classList.add('ready'); keepChatPinned(); });
    v.addEventListener('error', () => {
      el.classList.remove('ready');
      el.dataset.state = '';
      el.classList.add('err');
    });
    v.src = src;
    el.appendChild(v);
    if (el.dataset.autoplay) {
      delete el.dataset.autoplay;
      try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    }
  }

  function loadVideo(el, autoplay) {
    if (!el) return;
    const live = el.querySelector('video');
    if (live) {
      if (autoplay) { try { const p = live.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
      return;
    }
    const mid = el.dataset.mid;
    if (!mid) return;
    const known = videoUrls.get(mid);
    if (known) { if (autoplay) el.dataset.autoplay = '1'; showVideo(el, known); return; }
    if (el.dataset.state === 'loading') { if (autoplay) el.dataset.autoplay = '1'; return; }
    el.dataset.state = 'loading';
    el.classList.add('loading');
    if (autoplay) el.dataset.autoplay = '1';
    const fail = () => {
      el.dataset.state = '';
      el.classList.remove('loading');
      el.classList.add('err');
    };
    db.ref('chat_media/' + mid).once('value', (snap) => {
      const node = snap.val();
      if (!node) { fail(); return; }
      let raw = 0;
      if (typeof node.d === 'string') raw = node.d.length;
      else if (node.c) { for (const k in node.c) raw += String(node.c[k] || '').length; }
      trackDown(raw + 200);
      let url = '';
      try { url = nodeToVideoUrl(node); } catch (e) { url = ''; }
      if (!url) { fail(); return; }
      rememberVideoUrl(mid, url);
      showVideo(el, url);
    }, fail);
  }

  $('attachBtn').addEventListener('click', () => { if (window.__attFx) { window.__attFx = false; return; } if (rec) return; if ($('chatInput').value.trim() === '') openAttMenu(); else openFxMenu(); });
  (function () {
    const comp = $('chatComposer');
    if (!comp) return;
    comp.addEventListener('click', (e) => {
      const box = $('chatBox');
      if (!box || !box.classList.contains('match')) return;
      if ($('chatInput').value.trim() !== '') return;
      const r = comp.getBoundingClientRect();
      if (e.clientX > r.left + 46) return;
      e.preventDefault();
      $('attachBtn').click();
    }, true);
  })();
  $('mediaPick').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    sendPickedFiles(files);
  });
  $('chatInput').addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === 'file' && /^image\//.test(items[i].type)) {
        e.preventDefault();
        sendImageFile(items[i].getAsFile());
        return;
      }
    }
  });

  const mediaObserver = ('IntersectionObserver' in window)
    ? new IntersectionObserver((entries) => {
        entries.forEach((en) => { if (en.isIntersecting) { mediaObserver.unobserve(en.target); loadImage(en.target); } });
      }, { root: $('messagesList'), rootMargin: '250px' })
    : null;

  function showImage(el, src) {
    el.dataset.state = 'done';
    el.classList.remove('loading', 'err');
    const img = new Image();
    img.alt = ''; img.decoding = 'async'; img.src = src;
    img.addEventListener('load', keepChatPinned);
    el.textContent = '';
    el.appendChild(img);
  }

  function loadImage(el) {
    const mid = el.dataset.mid;
    if (!mid || el.dataset.state) return;
    const cached = mediaCache.get(mid);
    if (cached) { showImage(el, cached); return; }
    el.dataset.state = 'loading';
    el.classList.add('loading');
    db.ref('chat_media/' + mid + '/d').once('value', (snap) => { trackDown(String(snap.val() || '').length);
      const d = snap.val();
      if (d) { cacheMedia(mid, d); showImage(el, d); }
      else { el.dataset.state = ''; el.classList.remove('loading'); el.classList.add('err'); }
    });
  }

  function onMediaTap(el) {
    if (el.classList.contains('err')) { el.classList.remove('err'); loadImage(el); return; }
    const img = el.querySelector('img');
    if (!img) return;
    $('imgViewerImg').src = img.src;
    $('imgViewer').classList.add('open');
    $('imgViewer').classList.remove('zoomed', 'zooming');
    imgZoomReset('imgViewer', 'imgViewerImg');
    document.body.classList.add('zoom-lock');
  }

  var _zoomState = {};
  function imgZoomReset(vid, iid) {
    _zoomState[vid] = { z: 1, x: 0, y: 0 };
    const img = $(iid);
    if (img) img.style.transform = '';
  }
  function imgZoomApply(vid, iid) {
    const s = _zoomState[vid] || (_zoomState[vid] = { z: 1, x: 0, y: 0 });
    const img = $(iid);
    if (!img) return;
    s.z = Math.min(4, Math.max(1, s.z));
    if (s.z <= 1.02) { s.z = 1; s.x = 0; s.y = 0; }
    const maxX = (s.z - 1) * img.clientWidth / 2;
    const maxY = (s.z - 1) * img.clientHeight / 2;
    s.x = Math.max(-maxX, Math.min(maxX, s.x));
    s.y = Math.max(-maxY, Math.min(maxY, s.y));
    img.style.transform = s.z === 1 ? '' : 'translate3d(' + s.x + 'px,' + s.y + 'px,0) scale(' + s.z + ')';
  }
  function bindImgZoom(vid, iid) {
    const v = $(vid), img = $(iid);
    if (!v || !img || v.dataset.zbound) return;
    let pd = 0, pz = 1, drag = false, sx = 0, sy = 0, px = 0, py = 0, last = 0, moved = false;
    const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    v.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        e.preventDefault(); pd = dist(e.touches[0], e.touches[1]);
        pz = (_zoomState[vid] || {}).z || 1; drag = false; v.classList.add('zooming');
      } else if (e.touches.length === 1) {
        drag = true; moved = false;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
        const s = _zoomState[vid] || {}; px = s.x || 0; py = s.y || 0;
      }
    }, { passive: false });
    v.addEventListener('touchmove', (e) => {
      const s = _zoomState[vid] || (_zoomState[vid] = { z: 1, x: 0, y: 0 });
      if (e.touches.length === 2 && pd) {
        e.preventDefault();
        s.z = pz * (dist(e.touches[0], e.touches[1]) / pd);
        imgZoomApply(vid, iid);
        if (s.z > 1.05) v.classList.add('zoomed');
      } else if (e.touches.length === 1 && drag && s.z > 1) {
        const t = e.touches[0];
        const dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
        s.x = px + dx; s.y = py + dy;
        v.classList.add('zooming');
        imgZoomApply(vid, iid);
      }
    }, { passive: false });
    v.addEventListener('touchend', (e) => {
      v.classList.remove('zooming');
      const s = _zoomState[vid] || (_zoomState[vid] = { z: 1, x: 0, y: 0 });
      if (e.touches.length === 0) {
        drag = false;
        if (pd) {
          pd = 0;
          if (s.z > 1.1) { v.classList.add('zoomed'); imgZoomApply(vid, iid); }
          else { v.classList.remove('zoomed'); imgZoomReset(vid, iid); }
          return;
        }
        if (e.changedTouches.length === 1 && !moved) {
          const now = Date.now();
          if (now - last < 320) {
            last = 0;
            if (s.z > 1.1) { v.classList.remove('zoomed'); imgZoomReset(vid, iid); }
            else { s.z = 2.4; imgZoomApply(vid, iid); v.classList.add('zoomed'); }
          } else last = now;
        }
      }
    });
    v.addEventListener('wheel', (e) => {
      if (!v.classList.contains('open')) return;
      e.preventDefault();
      const s = _zoomState[vid] || (_zoomState[vid] = { z: 1, x: 0, y: 0 });
      v.classList.add('zooming');
      s.z += (e.deltaY < 0 ? 0.22 : -0.22);
      imgZoomApply(vid, iid);
      if (s.z > 1.1) v.classList.add('zoomed'); else v.classList.remove('zoomed');
      clearTimeout(v._zt);
      v._zt = setTimeout(() => v.classList.remove('zooming'), 120);
    }, { passive: false });

    let md = false, mx = 0, my = 0, mpx = 0, mpy = 0;
    v.addEventListener('mousedown', (e) => {
      const s = _zoomState[vid] || {};
      if ((s.z || 1) <= 1) return;
      md = true; mx = e.clientX; my = e.clientY; mpx = s.x || 0; mpy = s.y || 0;
      v.classList.add('zooming');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!md) return;
      const s = _zoomState[vid] || (_zoomState[vid] = { z: 1, x: 0, y: 0 });
      s.x = mpx + (e.clientX - mx); s.y = mpy + (e.clientY - my);
      imgZoomApply(vid, iid);
    });
    window.addEventListener('mouseup', () => { if (md) { md = false; v.classList.remove('zooming'); } });
  }
  function closeImgViewer() { $('imgViewer').classList.remove('open', 'zoomed', 'zooming'); imgZoomReset('imgViewer', 'imgViewerImg'); $('imgViewerImg').removeAttribute('src'); document.body.classList.remove('zoom-lock'); }

  function avatarBgUrl(el) {
    if (!el) return '';
    let bg = '';
    try { bg = getComputedStyle(el).backgroundImage || ''; } catch (e) {}
    if (!bg || bg === 'none') bg = el.style.backgroundImage || '';
    if (!bg || bg === 'none') return '';
    let m = bg.match(/url\((["']?)([\s\S]*?)\1\)/);
    if (m && m[2]) return m[2].trim();
    m = bg.match(/url\(([\s\S]*)\)/);
    if (m && m[1]) return m[1].replace(/^["']|["']$/g, '').trim();
    return '';
  }
  let avaZ = 1, avaX = 0, avaY = 0;
  function avaApply() {
    const img = $('avaViewerImg');
    if (!img) return;
    avaZ = Math.min(5, Math.max(1, avaZ));
    if (avaZ <= 1.02) { avaZ = 1; avaX = 0; avaY = 0; }
    const mx = (avaZ - 1) * img.offsetWidth / 2;
    const my = (avaZ - 1) * img.offsetHeight / 2;
    avaX = Math.max(-mx, Math.min(mx, avaX));
    avaY = Math.max(-my, Math.min(my, avaY));
    img.style.transform = avaZ === 1 ? '' : 'translate3d(' + avaX + 'px,' + avaY + 'px,0) scale(' + avaZ + ')';
    const v = $('avaViewer');
    if (v) v.classList.toggle('zoomed', avaZ > 1.02);
  }
  function avaShow(url) {
    const v = $('avaViewer'), img = $('avaViewerImg');
    if (!v || !img || !url) return;
    avaZ = 1; avaX = 0; avaY = 0;
    img.style.transform = '';
    img.onerror = function () { img.onerror = null; chatToast('تعذّر عرض الصورة، أعيدي رفعها'); };
    img.src = url;
    v.classList.add('open');
    v.classList.remove('zoomed', 'zooming');
    document.body.classList.add('zoom-lock');
    try { v.focus(); } catch (e) {}
  }
  function closeAvaViewer() {
    const v = $('avaViewer');
    if (v) v.classList.remove('open', 'zoomed', 'zooming');
    const img = $('avaViewerImg');
    if (img) { img.onerror = null; img.removeAttribute('src'); img.style.transform = ''; }
    avaZ = 1; avaX = 0; avaY = 0;
    document.body.classList.remove('zoom-lock');
  }
  function avaInitGestures() {
    const v = $('avaViewer');
    if (!v || v.dataset.gest) return;
    v.dataset.gest = '1';
    let d0 = 0, z0 = 1, drag = false, sx = 0, sy = 0, x0 = 0, y0 = 0, lastTap = 0, moved = false;
    const dist = function (a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };

    v.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        e.preventDefault();
        d0 = dist(e.touches[0], e.touches[1]);
        z0 = avaZ;
        drag = false;
        v.classList.add('zooming');
      } else if (e.touches.length === 1) {
        drag = true; moved = false;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY;
        x0 = avaX; y0 = avaY;
      }
    }, { passive: false });

    v.addEventListener('touchmove', function (e) {
      if (e.touches.length === 2 && d0) {
        e.preventDefault();
        avaZ = z0 * (dist(e.touches[0], e.touches[1]) / d0);
        v.classList.add('zooming');
        avaApply();
      } else if (e.touches.length === 1 && drag && avaZ > 1) {
        e.preventDefault();
        const t = e.touches[0];
        const dx = t.clientX - sx, dy = t.clientY - sy;
        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) moved = true;
        avaX = x0 + dx; avaY = y0 + dy;
        v.classList.add('zooming');
        avaApply();
      }
    }, { passive: false });

    v.addEventListener('touchend', function (e) {
      v.classList.remove('zooming');
      if (e.touches.length !== 0) return;
      drag = false;
      if (d0) {
        d0 = 0;
        if (avaZ > 1.1) avaApply();
        else { avaZ = 1; avaX = 0; avaY = 0; avaApply(); }
        return;
      }
      if (e.changedTouches.length === 1 && !moved) {
        const now = Date.now();
        if (now - lastTap < 300) {
          lastTap = 0;
          if (avaZ > 1.1) { avaZ = 1; avaX = 0; avaY = 0; }
          else avaZ = 2.5;
          avaApply();
        } else lastTap = now;
      }
    });

    v.addEventListener('wheel', function (e) {
      if (!v.classList.contains('open')) return;
      e.preventDefault();
      v.classList.add('zooming');
      avaZ += (e.deltaY < 0 ? 0.25 : -0.25);
      avaApply();
      clearTimeout(v._zt);
      v._zt = setTimeout(function () { v.classList.remove('zooming'); }, 130);
    }, { passive: false });

    let md = false, mx0 = 0, my0 = 0, mX = 0, mY = 0;
    v.addEventListener('mousedown', function (e) {
      if (avaZ <= 1) return;
      md = true; mx0 = e.clientX; my0 = e.clientY; mX = avaX; mY = avaY;
      v.classList.add('zooming');
      e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!md) return;
      avaX = mX + (e.clientX - mx0); avaY = mY + (e.clientY - my0);
      avaApply();
    });
    window.addEventListener('mouseup', function () { if (md) { md = false; v.classList.remove('zooming'); } });

    v.addEventListener('dblclick', function (e) {
      e.preventDefault();
      if (avaZ > 1.1) { avaZ = 1; avaX = 0; avaY = 0; } else avaZ = 2.5;
      avaApply();
    });
  }

  const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  let voiceAudio = null, voiceEl = null, voiceMid = '', voiceSeeking = false, voiceLastOn = -1, voicePendingSeek = -1;
  const VOICE_BARS = 26;

  function vHash(s) {
    let h = 2166136261;
    s = String(s || '');
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h >>> 0;
  }
  function vWaveHtml(mid) {
    let h = vHash(mid) || 1;
    const out = [];
    for (let i = 0; i < VOICE_BARS; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      const r = ((h >>> 9) % 1000) / 1000;
      const env = Math.sin(Math.PI * (i + 0.5) / VOICE_BARS);
      let pct = Math.round((0.22 + 0.78 * r) * (0.42 + 0.58 * env) * 100);
      pct = Math.max(14, Math.min(100, pct));
      out.push('<i style="--h:' + pct + '" data-i="' + i + '"></i>');
    }
    return out.join('');
  }
  function vWave(el) { return el ? el.querySelector('.vwave') : null; }
  function vMark(el, on) {
    if (!el || on === voiceLastOn) return;
    voiceLastOn = on;
    const bars = el.querySelectorAll('.vwave i');
    for (let i = 0; i < bars.length; i++) bars[i].classList.toggle('on', i < on);
  }
  function vDurOf(el) {
    const d = Number(el && el.dataset ? el.dataset.dur : 0) || 1;
    if (voiceAudio && isFinite(voiceAudio.duration) && voiceAudio.duration > 0.4) return voiceAudio.duration;
    return d;
  }
  function vPaint(el, ratio) {
    if (!el) return;
    const bars = el.querySelectorAll('.vwave i');
    const on = Math.max(0, Math.min(bars.length, Math.round(ratio * bars.length)));
    vMark(el, on);
  }
  function vReset() {
    if (!voiceEl) return;
    voiceEl.classList.remove('playing');
    vMark(voiceEl, 0);
    const d = voiceEl.dataset.dur;
    const dd = voiceEl.querySelector('.vdur');
    if (dd && d) dd.textContent = fmtDur(Number(d) || 1);
  }
  function voiceUI(el, playing) {
    if (!el) return;
    el.classList.toggle('playing', playing);
    if (!playing) vPaint(el, 0);
  }
  let voiceRemote = null, voiceNowBound = false, voicePosT = 0;
  function vPublish(playing) {
    const mid = voiceMid || (voiceEl && voiceEl.dataset.mid) || '';
    if (!mid) return;
    const total = (voiceEl && voiceEl.dataset) ? vDurOf(voiceEl) : 0;
    const cur = (voiceAudio && voiceEl && voiceMid === voiceEl.dataset.mid) ? (voiceAudio.currentTime || 0) : 0;
    const pos = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
    try {
      db.ref('voice_now').set({
        mid: mid,
        by: myDevId,
        playing: !!playing,
        pos: playing ? pos : 0,
        at: firebase.database.ServerValue.TIMESTAMP
      });
    } catch (e) {}
  }
  /* Throttled position heartbeat while the local note plays, so the sender on
     the other phone can watch the glow move across the bars instead of only
     seeing on/off. ~3 writes/s is negligible for Firebase. */
  function vPublishPos() {
    if (!voiceAudio || !voiceEl || voiceAudio.paused || voiceSeeking) return;
    if (voiceMid !== voiceEl.dataset.mid) return;
    const now = Date.now();
    if (now - voicePosT < 340) return;
    voicePosT = now;
    vPublish(true);
  }
  function vApplyRemote() {
    const r = voiceRemote;
    /* `by` is the playing device id now (not the role letter), so the sender
       of a note can see exactly where the OTHER phone is, and your own device
       never mistakes its own playback for the partner's. */
    const remote = !!(r && r.playing && r.by && r.by !== myDevId);
    document.querySelectorAll('.chat-voice[data-mid]').forEach((el) => {
      const on = !!(remote && r.mid === el.dataset.mid);
      el.classList.toggle('remote-play', on);
      const bars = el.querySelectorAll('.vwave i');
      if (!on) {
        if (el.__ron !== undefined) {
          el.__ron = undefined;
          for (let i = 0; i < bars.length; i++) bars[i].classList.remove('ron');
        }
        return;
      }
      const pos = Math.max(0, Math.min(1, Number(r.pos) || 0));
      const n = Math.round(pos * bars.length);
      if (el.__ron !== n) {
        el.__ron = n;
        for (let i = 0; i < bars.length; i++) bars[i].classList.toggle('ron', i < n);
      }
    });
  }
  function listenVoiceNow() {
    if (voiceNowBound) return;
    voiceNowBound = true;
    try {
      db.ref('voice_now').on('value', (snap) => {
        voiceRemote = snap.val() || null;
        vApplyRemote();
      }, () => {});
    } catch (e) {}
  }
  function vShowTr(r) {
    const w = $('recTrWrap'), t = $('recTr');
    if (!w || !t) return;
    const s = ((r.acc || '') + ' ' + (r.cur || '')).replace(/\s+/g, ' ').trim();
    if (s) { t.textContent = s; w.classList.add('on'); } else { w.classList.remove('on'); }
  }
  function vHideTr() {
    const w = $('recTrWrap');
    if (w) w.classList.remove('on');
    const t = $('recTr');
    if (t) t.textContent = '';
  }
  function vSeekTo(el, clientX) {
    const w = vWave(el);
    if (!w) return;
    const r = w.getBoundingClientRect();
    let x = (clientX - r.left) / Math.max(1, r.width);
    x = Math.max(0, Math.min(1, x));
    const total = vDurOf(el);
    if (voiceAudio && voiceEl === el && voiceMid === el.dataset.mid) {
      try { voiceAudio.currentTime = x * total; } catch (e) {}
    } else {
      voicePendingSeek = x;
    }
    vPaint(el, x);
    const dd = el.querySelector('.vdur');
    if (dd) dd.textContent = fmtDur(x * total);
    if (voiceAudio && voiceEl === el && voiceMid === el.dataset.mid && !voiceAudio.paused) {
      voicePosT = 0;
      vPublish(true);
    }
  }

  function toggleVoice(el) {
    if (!el) return;
    if (!voiceAudio) {
      voiceAudio = new Audio();
      voiceAudio.preload = 'auto';
      voiceAudio.addEventListener('timeupdate', () => {
        if (!voiceEl || voiceSeeking) return;
        const total = vDurOf(voiceEl);
        const cur = voiceAudio.currentTime || 0;
        vPaint(voiceEl, total > 0 ? cur / total : 0);
        const dd = voiceEl.querySelector('.vdur');
        if (dd) dd.textContent = fmtDur(cur);
        vPublishPos();
      });
      voiceAudio.addEventListener('ended', () => { const e = voiceEl; vPublish(false); voiceUI(e, false); vReset(); voiceMid = ''; });
      voiceAudio.addEventListener('error', () => { if (voiceEl) { voiceEl.classList.add('err'); voiceEl.classList.remove('loading'); } });
      voiceAudio.src = SILENT_WAV;
      voiceAudio.play().catch(() => {});
    }
    const mid = el.dataset.mid;
    if (voiceEl === el && voiceMid === mid) {
      if (voiceAudio.paused) {
        voiceAudio.play().then(() => { voiceUI(el, true); vPublish(true); }).catch(() => {});
      } else {
        voiceAudio.pause();
        voiceUI(el, false);
        vPublish(false);
      }
      return;
    }
    if (voiceEl && voiceEl !== el) { voiceAudio.pause(); voiceUI(voiceEl, false); vReset(); }
    voiceEl = el; voiceMid = ''; voiceLastOn = -1;
    const start = (src) => {
      if (voiceEl !== el) return;
      voiceMid = mid;
      el.classList.remove('loading', 'err');
      voiceAudio.src = src;
      try { voiceAudio.currentTime = 0; } catch (e) {}
      voiceAudio.play().then(() => {
        voiceUI(el, true);
        vPublish(true);
        if (voicePendingSeek >= 0) {
          const total = vDurOf(el);
          try { voiceAudio.currentTime = voicePendingSeek * total; } catch (e) {}
          vPaint(el, voicePendingSeek);
          const dd = el.querySelector('.vdur');
          if (dd) dd.textContent = fmtDur(voicePendingSeek * total);
          voicePendingSeek = -1;
        } else vPaint(el, 0);
      }).catch(() => { el.classList.remove('loading'); });
    };
    const cached = mediaCache.get(mid);
    if (cached) { start(cached); return; }
    el.classList.add('loading');
    db.ref('chat_media/' + mid + '/d').once('value', (snap) => {
      trackDown(String(snap.val() || '').length);
      const d = snap.val();
      if (d) { cacheMedia(mid, d); start(d); }
      else { el.classList.remove('loading'); el.classList.add('err'); }
    });
  }
  let voiceSeekBlockClick = false;
  document.addEventListener('pointerdown', (e) => {
    const w = e.target && e.target.closest ? e.target.closest('.chat-voice .vwave') : null;
    if (!w) return;
    e.stopPropagation();
    const el = w.closest('.chat-voice');
    if (voiceEl !== el) { try { toggleVoice(el); } catch (er) {} }
    voiceSeeking = true;
    voiceSeekBlockClick = true;
    try { w.setPointerCapture(e.pointerId); } catch (er) {}
    vSeekTo(el, e.clientX);
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!voiceSeeking) return;
    e.stopPropagation();
    if (voiceEl) vSeekTo(voiceEl, e.clientX);
  }, true);
  document.addEventListener('pointerup', (e) => {
    if (!voiceSeeking) return;
    voiceSeeking = false;
    e.stopPropagation();
    setTimeout(() => { voiceSeekBlockClick = false; }, 60);
  }, true);
  document.addEventListener('pointercancel', () => { voiceSeeking = false; voiceSeekBlockClick = false; }, true);
  document.addEventListener('click', (e) => {
    if (!voiceSeekBlockClick) return;
    const w = e.target && e.target.closest ? e.target.closest('.chat-voice .vwave') : null;
    if (!w) return;
    e.stopPropagation(); e.preventDefault();
  }, true);

  let rec = null;
  /* ── r124 filtered voice (RNNoise on-device, user choice) ──────────────
     Mic -> RNNoise worklet (@sapphi-red/web-noise-suppressor, MIT; rnnoise
     wasm by shiguredo, Apache-2.0) -> voice EQ chain -> MediaRecorder with
     the same mp4/opus encode as plain takes. Assets under scripts/rnnoise/
     lazy-load only when the filter is first switched on. Toggling during a
     take swaps the recorder segment and discards what came before the
     switch (by design). Load failure asks first (user choice). */
  let recFilterWanted = false, recFilterBusy = false;
  let vfCtx = null, vfModuleP = null, vfKitP = null;
  function vfSimdOk() {
    try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch (e) { return false; }
  }
  function vfLoadKit() {
    if (!vfKitP) vfKitP = (async () => {
      const url = 'scripts/rnnoise/' + (vfSimdOk() ? 'rnnoise_simd.wasm' : 'rnnoise.wasm');
      const res = await fetch(url);
      if (!res.ok) throw new Error('rnnoise wasm ' + res.status);
      return { wasmBinary: await res.arrayBuffer() };
    })().catch((e) => { vfKitP = null; throw e; });
    return vfKitP;
  }
  /* Create+resume the context synchronously inside the tap handler, before
     any await: after the mic-permission await the transient activation may
     be gone and resume() would never settle (silent hang on phones). */
  function vfWarmCtx() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !window.AudioWorkletNode) return;
      if (!vfCtx) vfCtx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
      if (vfCtx.state === 'suspended') vfCtx.resume().catch(() => {});
    } catch (e) {}
  }
  async function vfCtxReady() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || !window.AudioWorkletNode) throw new Error('no audioworklet');
    if (!vfCtx) vfCtx = new AC({ sampleRate: 48000, latencyHint: 'interactive' });
    if (vfCtx.state === 'suspended') await Promise.race([vfCtx.resume(), new Promise((_, rej) => setTimeout(() => rej(new Error('ctx-resume-timeout')), 2500))]);
    if (!vfModuleP) {
      const loadP = Promise.race([
        vfCtx.audioWorklet.addModule('scripts/rnnoise/workletProcessor.js?v=r125'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('worklet-timeout')), 6000))
      ]);
      vfModuleP = loadP.catch((e) => { vfModuleP = null; throw e; });
    }
    await vfModuleP;
    return vfCtx;
  }
  async function vfBuildChain(micStream) {
    const kit = await vfLoadKit();
    const ctx = await vfCtxReady();
    const src = ctx.createMediaStreamSource(micStream);
    const rn = new AudioWorkletNode(ctx, '@sapphi-red/web-noise-suppressor/rnnoise', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: { maxChannels: 1, wasmBinary: kit.wasmBinary } });
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 75; hp.Q.value = 0.7;
    const mud = ctx.createBiquadFilter(); mud.type = 'peaking'; mud.frequency.value = 250; mud.Q.value = 0.8; mud.gain.value = -2;
    const pres = ctx.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 3200; pres.Q.value = 0.9; pres.gain.value = 3;
    const deess = ctx.createBiquadFilter(); deess.type = 'peaking'; deess.frequency.value = 6500; deess.Q.value = 1.2; deess.gain.value = -2.5;
    const air = ctx.createBiquadFilter(); air.type = 'highshelf'; air.frequency.value = 9000; air.gain.value = 2;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 18; comp.ratio.value = 3; comp.attack.value = 0.003; comp.release.value = 0.25;
    const dest = ctx.createMediaStreamDestination();
    src.connect(rn); rn.connect(hp); hp.connect(mud); mud.connect(pres); pres.connect(deess); deess.connect(air); air.connect(comp); comp.connect(dest);
    return { nodes: [src, rn, hp, mud, pres, deess, air, comp], rn: rn, destStream: dest.stream };
  }
  function vfTeardown(chain) {
    if (!chain) return;
    try { if (chain.rn && chain.rn.port) chain.rn.port.postMessage('destroy'); } catch (e) {}
    (chain.nodes || []).forEach((n) => { try { n.disconnect(); } catch (e) {} });
  }
  function vfSyncBtn() {
    const btn = $('recFilterBtn');
    if (btn) btn.setAttribute('aria-pressed', recFilterWanted ? 'true' : 'false');
    const bar = $('recBar');
    if (bar) bar.dataset.fmode = rec ? (rec.filtered ? 'filtered' : 'plain') : (recFilterWanted ? 'filtered' : 'plain');
  }
  function attachRecHandlers(r, mr, segId) {
    mr.ondataavailable = (e) => { if (segId === r.segId && e.data && e.data.size) r.chunks.push(e.data); };
    mr.onstop = () => {
      if (segId !== r.segId) return;
      r.stream.getTracks().forEach((t) => t.stop());
      if (r.chain) { vfTeardown(r.chain); r.chain = null; }
      const raw = (Date.now() - r.segT0) / 1000;
      const dur = Math.max(1, Math.min(MAX_VOICE_SEC, Math.round(raw)));
      if (!r.send || raw < 0.4 || !r.chunks.length) return;
      const fr = new FileReader();
      fr.onload = () => {
        if (!fr.result) return;
        if (fr.result.length >= MAX_VOICE_CHARS) { chatToast('التسجيل طويل كتير — جرّب تسجيل أقصر.'); return; }
        Promise.race([r.rcDone || Promise.resolve(), new Promise((ok) => setTimeout(ok, 1500))]).then(() => {
          const tr = ((r.acc || '') + ' ' + (r.cur || '')).replace(/\s+/g, ' ').trim().slice(0, 1000);
          sendMedia('voice', fr.result, Object.assign({ dur: dur }, tr ? { tr: tr } : null, r.filtered ? { vfil: 1 } : null));
        });
      };
      fr.readAsDataURL(new Blob(r.chunks, { type: r.mime || 'audio/webm' }));
    };
  }
  function vfSwapSegment(r, streamToRec, filtered, chain) {
    const oldMr = r.mr, oldChain = r.chain;
    const mime = pickAudioMime();
    let mr;
    try { mr = new MediaRecorder(streamToRec, mime ? { mimeType: mime, audioBitsPerSecond: 96000 } : { audioBitsPerSecond: 96000 }); }
    catch (e) { return false; }
    r.segId++;
    r.chunks = [];
    r.segT0 = Date.now();
    r.filtered = !!filtered;
    r.chain = chain || null;
    r.mr = mr;
    r.mime = mr.mimeType || mime;
    attachRecHandlers(r, mr, r.segId);
    mr.start(1000);
    try { if (oldMr && oldMr.state !== 'inactive') oldMr.stop(); } catch (e) {}
    if (oldChain && oldChain !== chain) vfTeardown(oldChain);
    vfSyncBtn();
    return true;
  }
  async function toggleRecFilter() {
    vfWarmCtx();
    const r = rec, btn = $('recFilterBtn');
    if (!r || recFilterBusy) return;
    if (!recFilterWanted) {
      recFilterBusy = true;
      if (btn) btn.disabled = true;
      let chain = null;
      try { chain = await vfBuildChain(r.stream); }
      catch (e) {
        recFilterBusy = false;
        if (btn) btn.disabled = false;
        const cont = confirm('تعذّر تشغيل فلتر الصوت على هذا الجهاز.\nأكمل التسجيل عادي بدون فلتر؟');
        if (!cont && rec === r) { stopRecording(false); vfSyncBtn(); }
        return;
      }
      recFilterBusy = false;
      if (btn) btn.disabled = false;
      if (rec !== r) { vfTeardown(chain); return; }
      recFilterWanted = true;
      if (!vfSwapSegment(r, chain.destStream, true, chain)) {
        recFilterWanted = false;
        vfTeardown(chain);
        chatToast('تعذّر بدء التسجيل المفلتر — أكملنا عاديًا');
      }
    } else {
      recFilterWanted = false;
      vfSwapSegment(r, r.stream, false, null);
    }
    vfSyncBtn();
  }
  function pickAudioMime() {
    const list = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (let i = 0; i < list.length; i++) {
      try { if (MediaRecorder.isTypeSupported(list[i])) return list[i]; } catch (e) {}
    }
    return '';
  }

  async function startRecording() {
    if (rec) return;
    if (!myName) return;
    if (recFilterWanted) vfWarmCtx();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
      alert('التسجيل الصوتي غير مدعوم على هذا المتصفح.');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          sampleRate: { ideal: 48000 },
          echoCancellation: true,
          /* RNNoise does the work when filtered: browser NS/AGC off avoids double processing */
          noiseSuppression: !recFilterWanted,
          autoGainControl: !recFilterWanted
        }
      });
    } catch (e) { alert('لازم تسمح للموقع بالوصول إلى المايك.'); return; }
    if (rec) { stream.getTracks().forEach((t) => t.stop()); return; }

    let chain = null, recStream = stream;
    if (recFilterWanted) {
      try { chain = await vfBuildChain(stream); recStream = chain.destStream; }
      catch (e) {
        const cont = confirm('تعذّر تشغيل فلتر الصوت على هذا الجهاز.\nأكمل التسجيل عادي بدون فلتر؟');
        if (!cont) { stream.getTracks().forEach((t) => t.stop()); vfSyncBtn(); return; }
        recFilterWanted = false;
      }
    }
    const mime = pickAudioMime();
    let mr;
    try { mr = new MediaRecorder(recStream, mime ? { mimeType: mime, audioBitsPerSecond: 96000 } : { audioBitsPerSecond: 96000 }); }
    catch (e) { stream.getTracks().forEach((t) => t.stop()); if (chain) vfTeardown(chain); alert('تعذّر بدء التسجيل على هذا الجهاز.'); return; }

    const tNow = Date.now();
    const r = { mr: mr, stream: stream, chain: chain, filtered: !!chain, segId: 1, segT0: tNow, chunks: [], t0: tNow, send: false, timer: null, mime: mr.mimeType || mime };
    rec = r;
    try {
      myRecRef = db.ref('recording/' + myName);
      myRecRef.onDisconnect().remove();
      myRecRef.set(true);
    } catch (e) {}
    attachRecHandlers(r, mr, r.segId);
    mr.start(1000);
    vfSyncBtn();
    // On phones/tablets the live speech-recognition session fights the recorder
    // for the microphone and causes chopped/distorted audio, so only use it on
    // desktop where it is safe.
    const SR = (('ontouchstart' in window) || (navigator.maxTouchPoints > 0)) ? null : (window.SpeechRecognition || window.webkitSpeechRecognition);
    r.acc = ''; r.cur = ''; r.langIx = 0;
    r.rcDone = new Promise((res) => { r.rcRes = res; });
    const RCLANGS = ['ar-SA', 'ar-EG', 'ar', ''];
    const startRc = () => {
      const rc = new SR();
      rc.lang = RCLANGS[r.langIx];
      rc.continuous = true; rc.interimResults = true; rc.maxAlternatives = 1;
      rc.onresult = (e) => {
        let s = '';
        for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript + ' ';
        r.cur = s;
        vShowTr(r);
      };
      rc.onerror = (e) => {
        const er = e && e.error;
        if (er === 'language-not-supported' || er === 'bad-grammar') {
          if (r.langIx < RCLANGS.length - 1) { r.langIx++; r.retryLang = true; }
          return;
        }
        if (er === 'not-allowed' || er === 'service-not-allowed' || er === 'audio-capture') r.rcFail = true;
      };
      rc.onend = () => {
        r.acc = (r.acc + ' ' + r.cur).replace(/\s+/g, ' ').trim(); r.cur = '';
        if (rec === r && !r.rcFail) {
          const wait = r.retryLang ? 0 : 140;
          r.retryLang = false;
          setTimeout(() => { if (rec === r && !r.rcFail) { try { startRc(); } catch (e) { r.rcRes(); } } else r.rcRes(); }, wait);
        } else r.rcRes();
      };
      r.rc = rc; rc.start();
    };
    if (SR) { try { startRc(); } catch (e) { r.rcRes(); } } else r.rcRes();
    $('chatComposer').classList.add('recording');
    $('recTime').textContent = '0:00';
    r.timer = setInterval(() => {
      const sec = (Date.now() - r.t0) / 1000;
      $('recTime').textContent = fmtDur(sec);
      if (sec >= MAX_VOICE_SEC) stopRecording(true);
    }, 250);
  }

  function stopRecording(send) {
    const r = rec;
    if (!r) return;
    rec = null;
    clearInterval(r.timer);
    if (r.chain && r.mr.state === 'inactive') { vfTeardown(r.chain); r.chain = null; }
    r.send = !!send;
    $('chatComposer').classList.remove('recording');
    try { if (myRecRef) { myRecRef.remove(); myRecRef = null; } } catch (e) {}
    vHideTr();
    try { if (r.rc) r.rc.stop(); } catch (e) {}
    try { if (r.mr.state !== 'inactive') r.mr.stop(); } catch (e) { r.stream.getTracks().forEach((t) => t.stop()); }
  }
  function cancelRecording() { stopRecording(false); }

  $('micBtn').addEventListener('click', startRecording);
  $('recCancel').addEventListener('click', cancelRecording);
  $('recFilterBtn').addEventListener('click', toggleRecFilter);
  vfSyncBtn();

  let composerHasText = false;
  function syncComposer() {
    const has = $('chatInput').value.trim() !== '';
    if (has === composerHasText) return;
    composerHasText = has;
    $('chatComposer').classList.toggle('has-text', has);
  }
  $('chatInput').addEventListener('input', syncComposer);
  $('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendMsg(); } });

  const LINK_RE = /https?:\/\/(?:www\.|m\.)?(?:instagram\.com\/(reels?|p|tv)\/([A-Za-z0-9_-]+)|youtube\.com\/shorts\/([A-Za-z0-9_-]{11})|youtu\.be\/([A-Za-z0-9_-]{11}))[^\s]*/i;
  function parseLink(text) {
    if (!text || text.indexOf('http') < 0) return null;
    const m = LINK_RE.exec(text);
    if (!m) return null;
    if (m[2]) return { k: 'ig', t: /^reel/i.test(m[1]) ? 'reel' : m[1].toLowerCase(), id: m[2], url: m[0] };
    return { k: 'yt', id: m[3] || m[4], vertical: !!m[3], url: m[0] };
  }
  const IG_GLYPH = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.2" y="3.2" width="17.6" height="17.6" rx="5.4" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="4.2" stroke="currentColor" stroke-width="1.7"/><circle cx="17.3" cy="6.7" r="1.15" fill="currentColor"/></svg>';
  function linkCardHtml(lk) {
    const yt = lk.k === 'yt';
    /* Reels are kept inside the message box (not full-screen); only IGTV/Shorts
       get the tall vertical stage. */
    const vert = yt ? !!lk.vertical : (lk.t === 'reel' || lk.t === 'tv');
    const label = yt ? (lk.vertical ? 'يوتيوب شورتس' : 'فيديو يوتيوب')
                    : (lk.t === 'reel' ? 'ريلز إنستغرام' : lk.t === 'tv' ? 'IGTV' : 'منشور إنستغرام');
    const brand = yt ? (lk.vertical ? 'Shorts' : 'YouTube') : 'Instagram';
    const thumb = yt ? 'https://i.ytimg.com/vi/' + encodeURIComponent(lk.id) + '/hqdefault.jpg' : '';
    return '<div class="link-card' + (vert ? '' : ' wide') + '" data-k="' + lk.k + '" data-id="' + escapeHtml(lk.id) + '" data-t="' + (lk.t || '') + '" data-v="' + (lk.vertical ? 1 : 0) + '">' +
      '<span class="lc-poster' + (yt ? '' : ' ig') + '"' + (thumb ? ' style="background-image:url(&quot;' + escapeHtml(safeCssUrl(thumb)) + '&quot;)"' : '') + '>' +
        (yt ? '' : '<span class="lc-logo">' + IG_GLYPH + '</span>') +
        '<span class="lc-brand">' + label + '</span>' +
        '<span class="lc-playbtn"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6c0 .9 1 1.5 1.8 1L20 13c.7-.5.7-1.5 0-2L9.8 4.2C9 3.7 8 4.3 8 5.2z"/></svg></span>' +
        '<span class="lc-cap"><b>' + label + '</b><small>اضغط للتشغيل داخل الدردشة</small></span>' +
      '</span></div>';
  }
  function playLinkCard(lc) {
    if (!lc || lc.classList.contains('playing')) return;
    const id = lc.dataset.id;
    /* Reels stay inside the message box (not full-screen); only Shorts/IGTV
       get the tall vertical stage. */
    const vert = lc.dataset.k === 'ig' ? (lc.dataset.t === 'reel' || lc.dataset.t === 'tv') : lc.dataset.v === '1';
    const isIg = lc.dataset.k === 'ig';
    let src;
    if (isIg) {
      src = 'https://www.instagram.com/' + (lc.dataset.t || 'p') + '/' + encodeURIComponent(id) + '/embed?hidecaption=1';
    } else {
      src = 'https://www.youtube.com/embed/' + encodeURIComponent(id) + '?autoplay=1&playsinline=1&rel=0';
    }
    /* For Instagram reels, try to extract a direct MP4 URL so the reel plays as
       a native <video>. Prefer the user's own extractor backend (reliable);
       fall back to a public CORS proxy (best-effort). */
    if (isIg && (lc.dataset.t === 'reel' || lc.dataset.t === 'tv')) {
      const igUrl = 'https://www.instagram.com/' + (lc.dataset.t || 'reel') + '/' + encodeURIComponent(id) + '/';
      const backend = (typeof EXTRACTOR_URL !== 'undefined' && EXTRACTOR_URL) ? (EXTRACTOR_URL.replace(/\/$/, '') + '/extract?url=' + encodeURIComponent(igUrl)) : '';
      const tries = [];
      if (backend) tries.push({ u: backend, json: true });
      tries.push({ u: 'https://corsproxy.io/?' + encodeURIComponent(igUrl) });
      tries.push({ u: 'https://api.allorigins.win/raw?url=' + encodeURIComponent(igUrl) });
      tries.push({ u: 'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(igUrl) });
      const tryNext = (ti) => {
        if (ti >= tries.length || !lc.classList.contains('playing')) return;
        const tr = tries[ti];
        fetch(tr.u).then((r) => tr.json ? r.json() : r.text()).then((data) => {
          if (!lc.classList.contains('playing')) return;
          let vurl = null;
          if (tr.json && data && data.video_url) vurl = data.video_url;
          else if (typeof data === 'string') {
            const m = data.match(/"video_url"\s*:\s*"([^"]+)"/) || data.match(/"playable_url[^"]*"\s*:\s*"([^"]+)"/) || data.match(/"video_versions"\s*:\s*\[\s*{\s*"url"\s*:\s*"([^"]+)"/) || data.match(/"contentUrl"\s*:\s*"([^"]+\.mp4[^"]*)"/);
            if (m && m[1]) vurl = m[1].replace(/\\u0026/g, '&').replace(/\\/g, '');
          }
          if (!vurl) { tryNext(ti + 1); return; }
          const existing = lc.querySelector('.lc-embed video');
          if (existing) return;
          const wrap = lc.querySelector('.lc-embed');
          if (wrap) {
            const vid = document.createElement('video');
            vid.src = vurl;
            vid.controls = true;
            vid.autoplay = true;
            vid.muted = true;
            vid.playsInline = true;
            vid.style.width = '100%';
            vid.style.height = '100%';
            vid.style.objectFit = 'contain';
            const fr = wrap.querySelector('.lc-frame');
            if (fr) fr.style.display = 'none';
            wrap.appendChild(vid);
            try { vid.play().catch(() => {}); } catch (e) {}
          }
        }).catch(() => tryNext(ti + 1));
      };
      tryNext(0);
    }
    const wrap = document.createElement('div');
    wrap.className = 'lc-embed' + (vert ? ' vert' : '') + (isIg ? ' igfe' : '');
    const f = document.createElement('iframe');
    f.className = 'lc-frame';
    f.src = src;
    f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture; clipboard-write';
    f.allowFullscreen = true;
    f.setAttribute('scrolling', 'no');
    f.setAttribute('webkitallowfullscreen', '');
    f.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
    wrap.appendChild(f);
    /* MIUI / some Android WebViews refuse third-party embeds. Always offer a
       direct escape hatch so a reel still opens even when the frame stays
       black. */
    /* no external watch button on embeds (removed by request) */
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'lc-x'; x.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>'; x.setAttribute('aria-label', 'إغلاق');
    lc.classList.add('playing');
    const row = lc.closest('.chat-row');
    if (row) row.classList.add('wide');
    lc.appendChild(wrap); lc.appendChild(x);
    if (row) setTimeout(() => { try { keepChatPinned(); } catch (e) {} }, 80);
  }
  function stopLinkCard(lc) {
    if (!lc) return;
    lc.classList.remove('playing');
    const row = lc.closest('.chat-row');
    if (row) row.classList.remove('wide');
    lc.querySelectorAll('.lc-embed, .lc-frame, .lc-x').forEach((n) => n.remove());
  }

  function closeGifts() { $('messagesList').querySelectorAll('.gift.open').forEach((g) => g.classList.remove('open')); }

  function syncReplyLayout() {
    const box = $('chatBox'), comp = $('chatComposer'), rp = $('replyPreview');
    if (!box || !comp || !box.classList.contains('open') || box.classList.contains('match')) return;
    /* The composer's `bottom` includes the keyboard lift while the keyboard is
       open, so subtract it: `b` is the base gap above the safe area, and the
       keyboard height is added back into --msg-clear (the list clearance). */
    const kbH = parseFloat(box.style.getPropertyValue('--kb-h')) || 0;
    let b = 10;
    try {
      const v = parseFloat(getComputedStyle(comp).bottom);
      if (!isNaN(v)) b = Math.max(0, v - kbH);
    } catch (e) {}
    const ch = comp.offsetHeight;
    box.style.setProperty('--comp-bottom', b + 'px');
    box.style.setProperty('--comp-h', ch + 'px');
    const rh = (rp && rp.classList.contains('open')) ? rp.offsetHeight : 0;
    box.style.setProperty('--msg-clear', Math.round(kbH + b + ch + (rh ? rh + 8 : 0) + 18) + 'px');
    /* While the keyboard is up, pinChatBottomOpen() is the only scroll owner.
       Running the generic scheduler on top of it fires competing timers and
       makes the conversation twitch. */
    if (!box.classList.contains('kb') && chatNearBottom(200)) scheduleChatBottom();
  }

  function applyViewport() {
    const box = $('chatBox'), vv = window.visualViewport;
    if (!box || !box.classList.contains('open')) return;
    const list = $('messagesList');
    if (!vv) { syncReplyLayout(); return; }
    const isMatch = box.classList.contains('match');
    /* Capture the height the shell is ACTUALLY rendered at before any inline
       height is written. On iOS standalone this is --app-h, which can be
       larger than innerHeight/visualViewport; freezing to the smaller number
       used to shrink the shell mid-typing, lift the island too high and leave
       a dark strip under it. */
    const naturalH = Math.round(box.getBoundingClientRect().height) || (window.innerHeight || 0);
    const rp0 = $('replyPreview');
    const ae0 = document.activeElement;
    const editing0 = !!(ae0 && (ae0.tagName === 'INPUT' || ae0.tagName === 'TEXTAREA' || ae0.isContentEditable));

    /* A signature check must come before even one layout read. Typing, tapping
       and viewport polls all reach here; only a real viewport/focus change is
       allowed to invalidate the chat shell. */
    const vpSig = [
      window.innerHeight || 0,
      Math.round(vv.offsetTop || 0),
      Math.round(vv.height),
      editing0 ? 1 : 0,
      isMatch ? 1 : 0,
      box.classList.contains('cinema') ? 1 : 0,
      box.classList.contains('open') ? 1 : 0,
      (rp0 && rp0.classList.contains('open')) ? 1 : 0,
      applyViewport.__restIH || 0,
      applyViewport.__restVB || 0
    ].join('|');
    if (vpSig === applyViewport.__sig) return;
    applyViewport.__sig = vpSig;
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 90;

    const ih = window.innerHeight || 0;
    const vvTop = Math.round(vv.offsetTop || 0);
    const vvH = Math.round(vv.height);
    const vvBottom = vvTop + vvH;
    const prevRaw = applyViewport.__kbRaw || 0;

    /* r128 rotation root-fix: the grow-only baseline below never shrinks, so
       after rotating, the portrait height reads as a phantom keyboard and
       the shell freezes at portrait height (match bottom cropped off-screen).
       Detect the flip from the dimensions themselves — resize can beat the
       orientationchange event, and inside iframes it may never fire. */
    const orientNow = (vv.width > vv.height) ? 'L' : 'P';
    if (applyViewport.__orient && applyViewport.__orient !== orientNow) {
      applyViewport.__restIH = 0; applyViewport.__restVB = 0;
      applyViewport.__kbRaw = 0; applyViewport.__kbSeen = 0;
      if (box.__kbShellH) {
        box.__kbShellH = 0;
        box.style.top = ''; box.style.height = ''; box.style.minHeight = ''; box.style.maxHeight = '';
      }
      box.style.removeProperty('--stage-h');
    }
    applyViewport.__orient = orientNow;

    /* Baseline is captured only on a quiet, unfocused frame and only ever
       grows. Every keyboard height below is a difference against this fixed
       number, never against the shell's own rect (which would feed back into
       itself and make the island jump). */
    if (!editing0 && prevRaw < 40) {
      applyViewport.__restIH = Math.max(applyViewport.__restIH || 0, ih);
      applyViewport.__restVB = Math.max(applyViewport.__restVB || 0, vvBottom);
    }
    const fullH = applyViewport.__restIH || ih;
    const fullVB = Math.max(applyViewport.__restVB || 0, fullH);

    /* Either signal can reveal the keyboard; the larger difference wins when
       one source lags during a text→emoji swap.
       r130 rebuilt detection core — three signals:
       - kbIH: layout shrink (Android: innerHeight shrinks with keyboard)
       - kbVV: visual-bottom shrink (iOS without pan)
       - kbVVH: visual-HEIGHT shrink while editing — the pan-invariant signal.
         iOS pans the visual viewport up to the focused field, which pins
         vvBottom back to the full height and blinds kbVV (composer stayed
         under the keyboard, send button untappable). vv.height always
         shrinks by the real keyboard height regardless of pan. Gated on
         editing so Safari toolbar show/hide in tab mode cannot fake it. */
    const kbIH = Math.max(0, fullH - ih);
    const kbVV = Math.max(0, fullVB - vvBottom);
    const kbVVH = editing0 ? Math.max(0, fullH - vvH) : 0;
    let kbH = Math.max(kbIH, kbVV, kbVVH);
    /* Quantise to whole 2px steps: sub-pixel keyboard frames are the source of
       the tiny visible jitter, and they never change where the island belongs. */
    kbH = kbH >= 45 ? Math.round(kbH / 2) * 2 : 0;
    applyViewport.__gapIH = kbIH;
    applyViewport.__gapVV = kbVV;
    applyViewport.__gapVVH = kbVVH;

    const now = Date.now();
    if (kbH > 40) {
      applyViewport.__kbRaw = kbH;
      applyViewport.__kbSeen = now;
    } else if (editing0 && applyViewport.__kbSeen && now - applyViewport.__kbSeen < 900) {
      /* Short bridge only for a text→emoji swap. On blur the field is no longer
         editing, so the height drops immediately instead of leaving the island
         floating as if the keyboard were still open. */
      kbH = applyViewport.__kbRaw;
    } else {
      applyViewport.__kbRaw = 0;
      applyViewport.__kbSeen = 0;
    }
    const kb = kbH > 40;
    const kbChanged = box.classList.contains('kb') !== kb;
    const prevApplied = applyViewport.__kbApplied || 0;
    let kbResized = false;

    /* Professional keyboard handling: the shell keeps ONE stable height for
       the whole session. Resizing #chatBox on every native animation frame is
       what produced the small jumps — the header, list and island all moved
       together and fought the browser's own animation. We now freeze the shell
       at the pre-keyboard size once, and let only the bottom island ride on
       --kb-h. The part of the shell under the keyboard is simply clipped. */
    if (kb && !box.__kbShellH) {
      box.__kbShellH = Math.max(naturalH, fullH, fullVB, ih) || ih;
      box.style.top = '0px';
      box.style.height = box.__kbShellH + 'px';
      box.style.minHeight = box.__kbShellH + 'px';
    } else if (!kb && box.__kbShellH) {
      box.__kbShellH = 0;
      box.style.top = ''; box.style.height = ''; box.style.minHeight = ''; box.style.maxHeight = '';
    }

    /* iPhone: the only distance that matters is from the shell's bottom edge
       to the top of what is actually visible. The shell top is pinned to the
       visible top while the keyboard is up, so the visible bottom sits exactly
       `shellHeight - visualViewportHeight` below the shell's bottom edge — never
       `shellHeight - visualViewportBottom`, which would re-subtract the pan
       offset and push the bottom island back under the keyboard whenever iOS
       pans the viewport on a taller panel such as the emoji keyboard. */
    if (kb && isTouchIOS() && box.__kbShellH) {
      const dist = Math.round(box.__kbShellH - vvH);
      if (Math.abs(dist) > 1) kbH = dist >= 45 ? Math.round(dist / 2) * 2 : 0;
      /* iOS pans the visual viewport down when a taller panel opens (the
         emoji keyboard is the worst case). A fixed shell stays glued to the
         layout viewport, so its top island drifts under the status bar. Pin
         the shell's top to the visible top while the keyboard is up; at rest
         it drops back to 0. Xiaomi/Android keep top 0 because their viewport
         itself shrinks. */
      box.style.top = (vvTop > 0 ? vvTop : 0) + 'px';
    }
    if (kb) {
      kbResized = Math.abs(prevApplied - kbH) > 1;
      applyViewport.__kbApplied = kbH;
    } else {
      applyViewport.__kbApplied = 0;
    }

    box.style.setProperty('--kb-h', kbH + 'px');
    box.classList.toggle('kb', kb);

    if (isMatch) {
      box.classList.remove('sliding');
      box.style.transform = '';
      if (kb) box.style.setProperty('--stage-h', vvH + 'px');
      else box.style.removeProperty('--stage-h');
      if (near || kbChanged) list.scrollTop = list.scrollHeight;
      return;
    }

    box.style.transform = '';
    syncReplyLayout();
    if (kb) {
      /* One settle on open (and a light one only when the panel really changes
         size). No stacking timers on every animation frame. */
      if (kbChanged) pinChatBottomOpen();
      else if (kbResized && chatNearBottom(120)) pinChatBottomOpen(true);
    } else if (near || kbChanged) {
      scrollChatBottom(false);
    }
  }
  function resetViewport() {
    const box = $('chatBox');
    box.style.height = ''; box.style.top = ''; box.style.maxHeight = ''; box.style.minHeight = ''; box.style.transform = '';
    box.classList.remove('kb');
    box.__vvh = 0; box.__vvt = 0; box.__pinned = 0; box.__kbShellH = 0;
    applyViewport.__gapVV = 0; applyViewport.__gapIH = 0;
    applyViewport.__kbRaw = 0; applyViewport.__kbSeen = 0;
    applyViewport.__restIH = 0; applyViewport.__restVB = 0;
    applyViewport.__sig = '';
    box.style.removeProperty('--stage-h');
    box.style.removeProperty('--kb-h');
    document.documentElement.style.removeProperty('--chat-vh');
    document.documentElement.style.height = '';
    document.body.style.height = '';
  }
  (function () {
    const inp = $('chatInput');
    let raf = 0;
    const vv = window.visualViewport;
    let lastH = vv ? Math.round(vv.height) : 0;
    let lastT = vv ? Math.round(vv.offsetTop) : 0;
    let lastIh = window.innerHeight || 0;
    let lastCh = (document.documentElement && document.documentElement.clientHeight) || 0;
    const sched = () => {
      if (vv) { lastH = Math.round(vv.height); lastT = Math.round(vv.offsetTop); }
      lastIh = window.innerHeight || 0;
      lastCh = (document.documentElement && document.documentElement.clientHeight) || 0;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; applyViewport(); });
    };
    if (vv) {
      vv.addEventListener('resize', sched);
      vv.addEventListener('scroll', sched);
    }
    /* iOS does not always fire a visualViewport resize when the keyboard
       switches (text -> emoji -> stickers); the composer would then stay
       under it and a strip of page would show. While something editable is
       focused we keep polling the viewport for as long as the keyboard is up
       and re-pin the shell the moment the height or the pan offset really
       changes. Cheap: reading two numbers, and applyViewport only runs on a
       real change. */
    let poll = 0, pollEvery = 0, pollFastUntil = 0;
    const stopPoll = () => { if (poll) { clearInterval(poll); poll = 0; } pollEvery = 0; };
    const setPollRate = (ms) => {
      if (poll && pollEvery === ms) return;
      stopPoll();
      pollEvery = ms;
      poll = setInterval(checkVv, ms);
    };
    const checkVv = () => {
      if (!vv) return;
      const h = Math.round(vv.height), t = Math.round(vv.offsetTop);
      const ih = window.innerHeight || 0;
      const ch = (document.documentElement && document.documentElement.clientHeight) || 0;
      if (h === lastH && t === lastT && ih === lastIh && ch === lastCh) {
        /* Fast only while the keyboard/emoji panel is moving. Once it settles,
           drop to a cheap 300 ms watch — switching to emoji still fires either
           a resize event or one of these ticks, but we stop doing 12 layout
           probes a second while the user is just typing. */
        if (poll && pollEvery === 80 && Date.now() > pollFastUntil) setPollRate(300);
        return;
      }
      lastH = h; lastT = t; lastIh = ih; lastCh = ch;
      pollFastUntil = Date.now() + 1800;
      if (poll && pollEvery !== 80) setPollRate(80);
      applyViewport();
    };
    const startPoll = () => {
      pollFastUntil = Date.now() + 1800;
      setPollRate(80);
      checkVv();
    };
    inp.addEventListener('focus', startPoll);
    document.addEventListener('focusin', startPoll);
    document.addEventListener('focusout', () => {
      setTimeout(() => {
        const ae = document.activeElement;
        if (!ae || (ae.tagName !== 'INPUT' && ae.tagName !== 'TEXTAREA' && !ae.isContentEditable)) stopPoll();
      }, 120);
    });
    /* Text input does not change the viewport. Routing every keystroke through
       sched() scheduled a rAF that read viewport state and could invalidate the
       shell layout — pure overhead while typing. visualViewport events plus the
       focused-state poll below already catch every real keyboard change. */
    window.addEventListener('resize', sched);
    window.addEventListener('orientationchange', () => {
      applyViewport.__restIH = 0; applyViewport.__restVB = 0;
      applyViewport.__kbRaw = 0; applyViewport.__kbSeen = 0; applyViewport.__kbApplied = 0;
      const bx = $('chatBox');
      if (bx && bx.__kbShellH) {
        bx.__kbShellH = 0;
        bx.style.top = ''; bx.style.height = ''; bx.style.minHeight = ''; bx.style.maxHeight = '';
        bx.style.removeProperty('--stage-h');
      }
      applyViewport.__sig = '';
      setTimeout(sched, 120);
    });
    inp.addEventListener('blur', () => {
      stopPoll();
      /* Release the held keyboard height immediately. The old 2.5 s bridge
         kept the island lifted after the keyboard was gone, which felt like
         the keyboard never closed. No window.scrollTo(): moving the document
         on blur was another visible jump. */
      applyViewport.__kbRaw = 0; applyViewport.__kbSeen = 0;
      const settle = () => { applyViewport.__sig = ''; applyViewport(); };
      requestAnimationFrame(settle);
      setTimeout(settle, 140);
    });
    // Focus on pointerdown instead of click: the keyboard starts opening in the
    // same frame as the tap, which makes daily use feel instant on iOS/Android.
    inp.addEventListener('pointerdown', (e) => {
      if (document.activeElement !== inp) {
        try { inp.focus({ preventScroll: true }); } catch (err) { try { inp.focus(); } catch (e2) {} }
      }
    }, { passive: true });
    // iOS sometimes drops focus on a tap inside a fixed/full-screen shell.
    inp.addEventListener('click', () => {
      if (document.activeElement !== inp) { try { inp.focus({ preventScroll: true }); } catch (e) {} }
    });
    /* A tap (not a scroll) on the conversation releases the field, which is how
       the keyboard is dismissed on iOS. It also releases the held keyboard
       height in applyViewport(), so the composer drops back to the bottom edge. */
    const list = $('messagesList');
    if (list) {
      let px = 0, py = 0, moved = false, downEl = null, blurTimer = 0;
      const cancelPendingBlur = () => { if (blurTimer) { clearTimeout(blurTimer); blurTimer = 0; } };
      inp.addEventListener('focus', cancelPendingBlur);
      inp.addEventListener('pointerdown', cancelPendingBlur, { passive: true });
      list.addEventListener('pointerdown', (e) => { px = e.clientX; py = e.clientY; moved = false; downEl = e.target || null; }, { passive: true });
      list.addEventListener('pointermove', (e) => {
        if (Math.abs(e.clientX - px) > 8 || Math.abs(e.clientY - py) > 8) moved = true;
      }, { passive: true });
      list.addEventListener('pointerup', (e) => {
        /* r135 guard: iOS pans the shell while the keyboard slides up, so a
           tap that STARTED on the input can land its pointerup on the list —
           blurring then made the keyboard flicker (open/close/reopen on every
           return to the field). Only dismiss when the whole tap lived on the
           same list element, and cancel a deferred blur if focus returns to
           the field within 500ms. */
        const sameEl = downEl && downEl === e.target;
        downEl = null;
        if (moved || !sameEl || document.activeElement !== inp) return;
        cancelPendingBlur();
        blurTimer = setTimeout(() => {
          blurTimer = 0;
          if (document.activeElement === inp) { try { inp.blur(); } catch (err) {} }
        }, 500);
      }, { passive: true });
    }
  })();

  const FX_EMOJI = {};
  const playedFx = new Set();
  /* Effect ids only need to be remembered long enough to avoid replaying the
     same incoming effect on a Firebase echo. Cap the set so an all-day chat does
     not keep every id forever. */
  function markFx(id) {
    playedFx.add(id);
    if (playedFx.size > 120) playedFx.delete(playedFx.values().next().value);
  }

  function closeFxMenu() { $('fxMenu').classList.remove('open'); }
  function openFxMenu() {
    const box = $('chatBox').getBoundingClientRect();
    const btn = $('chatSend').getBoundingClientRect();
    const menu = $('fxMenu');
    const label = $('chatInput').value.trim().slice(0, 24);
    menu.querySelectorAll('.fxt').forEach((b) => { b.textContent = label; });
    menu.classList.add('open');
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.top = Math.max(8, btn.top - box.top - mh - 10) + 'px';
    menu.style.left = Math.min(Math.max(8, btn.left - box.left), box.width - mw - 8) + 'px';
  }

  function sendWithFx(kind) {
    const input = $('chatInput');
    const text = input.value.trim();
    const msg = kind === 'gift' ? buildMsg('هدية', { type: 'gift', gift: text.slice(0, 500) || 'هدية' })
                                : buildMsg(text, { fx: kind });
    db.ref('chat_messages').push(msg);
    input.value = '';
    syncComposer();
    cancelReply();
    stopTyping();
    closeFxMenu();
    if (kind !== 'gift') playFx(kind);
  }

  (function () {
    const btn = $('chatSend');
    const keepFocus = (e) => { if (e.cancelable) e.preventDefault(); };
    btn.addEventListener('touchstart', keepFocus, { passive: false });
    btn.addEventListener('mousedown', keepFocus);
    let down = false, sentUp = false;
    /* r130: capture the pointer so pointerup always lands on the button even
       if the finger slides during the keyboard animation; click is a safe
       fallback (sendMsg no-ops on an empty field after a pointerup send). */
    btn.addEventListener('pointerdown', (e) => {
      down = true; sentUp = false;
      try { if (e.pointerId !== undefined && btn.setPointerCapture) btn.setPointerCapture(e.pointerId); } catch (_) {}
    });
    btn.addEventListener('pointerup', () => { if (!down) return; down = false; sentUp = true; sendMsg(); });
    ['pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, () => { down = false; }));
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => { if (e.detail === 0 || !sentUp) sendMsg(); sentUp = false; });

    const att = $('attachBtn');
    let atimer = 0, aon = false;
    att.addEventListener('pointerdown', () => {
      aon = true;
      clearTimeout(atimer);
      atimer = setTimeout(() => {
        if (!aon || rec) return;
        window.__attFx = true;
        try { if (navigator.vibrate) navigator.vibrate(25); } catch (_) {}
        $('mediaPick').click();
      }, 420);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => att.addEventListener(ev, () => { aon = false; clearTimeout(atimer); }));
    att.addEventListener('contextmenu', (e) => e.preventDefault());

    $('fxMenu').addEventListener('mousedown', keepFocus);
    const pickFx = (e) => {
      const b = e.target.closest('button[data-fx]');
      if (b) { if (e.cancelable) e.preventDefault(); sendWithFx(b.dataset.fx); }
    };
    $('fxMenu').addEventListener('pointerup', pickFx);
    $('fxMenu').addEventListener('click', (e) => { if (e.detail === 0) pickFx(e); });
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('#fxMenu') && !e.target.closest('#attachBtn')) closeFxMenu();
    });
  })();

  const spriteCache = {};
  function emojiSprite(ch) {
    if (spriteCache[ch]) return spriteCache[ch];
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const x = c.getContext('2d');
    x.font = '72px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(ch, 48, 52);
    return (spriteCache[ch] = c);
  }

  let fxRaf = 0;
  function playFx(kind) {
    const ch = FX_EMOJI[kind];
    const box = $('chatBox'), cv = $('fxCanvas');
    const W = box.clientWidth, H = box.clientHeight;
    if (!ch || !W || !H) return;
    cancelAnimationFrame(fxRaf);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.display = 'block';
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sp = emojiSprite(ch), parts = [];
    for (let i = 0; i < 26; i++) {
      parts.push({ x: Math.random() * W, y: H + 20 + Math.random() * H * 0.5, s: 26 + Math.random() * 30,
                   v: 150 + Math.random() * 190, ph: Math.random() * 6.28, sw: 8 + Math.random() * 22, d: Math.random() * 0.6 });
    }
    const t0 = performance.now();
    let last = t0;
    function frame(now) {
      const t = (now - t0) / 1000, dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      ctx.clearRect(0, 0, W, H);
      let alive = 0;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (t < p.d) { alive++; continue; }
        p.y -= p.v * dt;
        if (p.y < -p.s) continue;
        alive++;
        ctx.globalAlpha = Math.min(1, Math.max(0, p.y / (H * 0.3)) * 1.4);
        ctx.drawImage(sp, p.x + Math.sin(t * 2 + p.ph) * p.sw - p.s / 2, p.y, p.s, p.s);
      }
      ctx.globalAlpha = 1;
      if (alive && t < 4.5) fxRaf = requestAnimationFrame(frame);
      else { ctx.clearRect(0, 0, W, H); cv.style.display = 'none'; }
    }
    fxRaf = requestAnimationFrame(frame);
  }

  /* ---- storage / monthly usage -------------------------------------------
     The first bar is the real device storage reported by the browser for this
     app (navigator.storage.estimate), so it is always in sync with the system.
     The second bar counts this device's own uploads/downloads for the current
     calendar month and resets automatically when the month changes.          */
  const USAGE_KEY = 'chat_usage_v2';
  const usageQ = { up: 0, down: 0 };
  let usageTimer = 0;
  let usageStore = { month: '', up: 0, down: 0 };
  const monthKey = (d) => { const x = d ? new Date(d) : new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0'); };
  function usageLoad() {
    const mk = monthKey();
    if (usageStore.month === mk) return usageStore;
    let s = null;
    try { s = JSON.parse(localStorage.getItem(USAGE_KEY) || 'null'); } catch (e) { s = null; }
    if (!s || typeof s !== 'object' || s.month !== mk) s = { month: mk, up: 0, down: 0 };
    s.up = Math.max(0, Number(s.up) || 0);
    s.down = Math.max(0, Number(s.down) || 0);
    usageStore = s;
    return s;
  }
  function usageSave() {
    try { localStorage.setItem(USAGE_KEY, JSON.stringify(usageStore)); } catch (e) {}
  }
  function usageSoon() {
    if (usageTimer) return;
    usageTimer = setTimeout(() => { usageTimer = 0; usageSave(); }, 1200);
  }
  function trackUp(b) { b = Number(b) || 0; if (b <= 0) return; if (usageStore.month !== monthKey()) usageLoad(); usageQ.up += b; usageStore.up += b; usageSoon(); }
  function trackDown(b) { b = Number(b) || 0; if (b <= 0) return; if (usageStore.month !== monthKey()) usageLoad(); usageQ.down += b; usageStore.down += b; usageSoon(); }
  function flushUsage() {
    usageSave();
    const u = usageQ.up, d = usageQ.down;
    if (!u && !d) return;
    usageQ.up = usageQ.down = 0;
    try {
      db.ref('usage/months/' + monthKey()).transaction((v) => {
        v = v || {};
        v.up = (Number(v.up) || 0) + u;
        v.down = (Number(v.down) || 0) + d;
        v.at = Date.now();
        return v;
      });
    } catch (e) {}
  }
  const usageBytes = (b) => {
    b = Math.max(0, Number(b) || 0);
    if (b >= 1073741824) return (b / 1073741824).toFixed(b >= 10737418240 ? 0 : 1) + ' جيجا';
    if (b >= 1048576) return (b / 1048576).toFixed(b >= 104857600 ? 0 : 1) + ' ميجا';
    if (b >= 1024) return Math.round(b / 1024) + ' كيلو';
    return Math.round(b) + ' بايت';
  };
  setInterval(flushUsage, 30000);
  setInterval(() => { if (usageStore.month !== monthKey()) { usageLoad(); usageSave(); } }, 120000);
  usageLoad();

  $('messagesList').addEventListener('load', (e) => {
    const im = e.target, m = im.tagName === 'IMG' && im.closest('.chat-msg.media');
    if (!m) return;
    try {
      const c = document.createElement('canvas'); c.width = 8; c.height = 4;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(im, 0, im.naturalHeight * 0.82, im.naturalWidth * 0.4, im.naturalHeight * 0.18, 0, 0, 8, 4);
      const d = x.getImageData(0, 0, 8, 4).data; let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      m.dataset.tone = sum / (d.length / 4) > 150 ? 'light' : 'dark';
    } catch (err) {}
  }, true);

  const FX_BUBBLE = { heart: 1, fire: 1, meh: 1 };
  const FX_CLASS = { heart: 'effect-hearts', fire: 'effect-fire', meh: 'effect-celebrate' };
  const FX_DECO = { heart: '<i class="hh n1"></i><i class="hh n2"></i><i class="hh n3"></i><i class="hh n4"></i><i class="hh n5"></i><i class="hh n6"></i><i class="hh n7"></i>', fire: '<span class="ff fl"><svg viewBox="0 0 46 100" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true"><path class="t1" fill="#ff7a00" d="M44 100C42 82 34 74 32 62C30 50 36 44 30 30C27 22 30 14 24 4C23 14 14 22 12 36C11 46 16 50 12 60C9 70 2 80 4 100Z"/><path class="t2" fill="#ffa400" d="M44 100C44 86 38 80 36 70C34 60 38 54 34 44C28 50 22 58 22 70C22 82 16 90 18 100Z"/><path class="t3" fill="#ffd24a" d="M44 100C44 92 40 88 38 82C34 86 30 90 31 100Z"/><ellipse cx="34" cy="99" rx="14" ry="5" fill="#fff4c2"/></svg></span><span class="ff fr"><svg viewBox="0 0 46 100" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true"><path class="t1" fill="#ff7a00" d="M44 100C42 82 34 74 32 62C30 50 36 44 30 30C27 22 30 14 24 4C23 14 14 22 12 36C11 46 16 50 12 60C9 70 2 80 4 100Z"/><path class="t2" fill="#ffa400" d="M44 100C44 86 38 80 36 70C34 60 38 54 34 44C28 50 22 58 22 70C22 82 16 90 18 100Z"/><path class="t3" fill="#ffd24a" d="M44 100C44 92 40 88 38 82C34 86 30 90 31 100Z"/><ellipse cx="34" cy="99" rx="14" ry="5" fill="#fff4c2"/></svg></span>', meh: '<span class="cfw"><i class="cf r" style="left:6%;top:16%;--s:16px;--c:#ec2f93"></i><i class="cf r" style="left:25%;top:60%;--s:12px;--c:#c03fe0"></i><i class="cf s" style="left:14%;top:6%;--s:16px;--r0:-30deg"></i><i class="cf p" style="left:34%;top:68%;--r0:20deg"></i><i class="cf r" style="left:57%;top:10%;--s:18px;--c:#ec2f93"></i><i class="cf s" style="left:69%;top:56%;--s:15px;--r0:35deg"></i><i class="cf p" style="left:83%;top:16%;--r0:-25deg;background:#ff7ab8"></i><i class="cf r" style="left:91%;top:58%;--s:13px;--c:#c03fe0"></i><i class="cf s" style="left:49%;top:76%;--s:13px;--r0:-50deg"></i><i class="cf r" style="left:40%;top:30%;--s:9px;--c:#ffd166"></i><i class="cf p" style="left:3%;top:64%;--r0:40deg;background:#c03fe0"></i><i class="cf s" style="left:78%;top:2%;--s:13px;--r0:20deg"></i><i class="cfe" style="left:17%;top:50%"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="10" stroke="#fff" stroke-width="2"/><circle cx="9" cy="9.8" r="1.35" fill="#fff"/><circle cx="15" cy="9.8" r="1.35" fill="#fff"/><path d="M8.4 15.2h7.2" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></i><i class="cfe" style="left:80%;top:12%"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="10" stroke="#fff" stroke-width="2"/><circle cx="9" cy="9.8" r="1.35" fill="#fff"/><circle cx="15" cy="9.8" r="1.35" fill="#fff"/><path d="M8.4 15.2h7.2" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></i></span>' };
  function tickSvg(read) {
  return '<svg viewBox="0 0 19 12" fill="none" aria-hidden="true"><path d="M1.4 6.6 4.3 9.5 9.4 3.1" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>' + (read ? '<path d="M7.6 6.6 10.5 9.5 15.6 3.1" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>' : '') + '</svg>';
}
function upDist(m) {
    return Math.max(140, m.getBoundingClientRect().top - $('messagesList').getBoundingClientRect().top + 30);
  }
  function fxTap(m) {
    if (m.classList.contains('effect-hearts')) {
      const up = upDist(m), fd = Math.min(3.4, 1.5 + up / 450);
      m.style.setProperty('--up', up + 'px'); m.style.setProperty('--fd', fd.toFixed(2) + 's');
      m.classList.remove('fly'); void m.offsetWidth; m.classList.add('fly');
      clearTimeout(m._ft); m._ft = setTimeout(() => m.classList.remove('fly'), (fd + .6) * 1000);
      heartsBurst(m);
      return true;
    }
    if (m.classList.contains('effect-celebrate')) { confettiBurst(m); return true; }
    if (m.classList.contains('effect-fire')) { fireBurst(m); return true; }
    return false;
  }
  function heartsBurst(m) {
    if (!m) return;
    const up = upDist(m);
    for (let i = 0; i < 12; i++) {
      const e = document.createElement('i');
      e.className = 'hh';
      e.style.cssText = '--s:' + (12 + Math.random() * 18).toFixed(0) + 'px;left:' + (6 + Math.random() * 88).toFixed(0) + '%;top:40%;animation:none;opacity:1';
      m.appendChild(e);
      const dx = (Math.random() - .5) * 70, tail = up + 20 + Math.random() * 30;
      e.animate([{ transform: 'translateY(0) scale(.4)', opacity: 1 },
                 { transform: 'translate(' + (dx * .5).toFixed(0) + 'px,' + (-tail * .45).toFixed(0) + 'px) scale(1) rotate(' + ((Math.random() - .5) * 40).toFixed(0) + 'deg)', opacity: 1, offset: .35 },
                 { transform: 'translate(' + dx.toFixed(0) + 'px,' + (-tail).toFixed(0) + 'px) scale(.8)', opacity: 1, offset: .9 },
                 { transform: 'translate(' + dx.toFixed(0) + 'px,' + (-tail - 20).toFixed(0) + 'px) scale(.6)', opacity: 0 }],
        { duration: 1300 + Math.min(1600, up * 2.2) + Math.random() * 400, delay: Math.random() * 300, easing: 'cubic-bezier(.25,.6,.35,1)', fill: 'backwards' }).onfinish = () => e.remove();
    }
  }
  const tapSeen = {}; let tapsInit = false, tapLast = {};
  function sendTap(id) {
    const now = Date.now();
    if (tapLast[id] && now - tapLast[id] < 700) return;
    tapLast[id] = now;
    db.ref('taps/' + id).set({ u: myName, t: now }, (err) => { if (err) chatToast('تعذّر مزامنة التفاعل (' + (err.code || 'خطأ') + ') — تأكد من قواعد Firebase'); });
  }
  function applyTap(id) {
    const row = document.getElementById('msg-' + id);
    if (!row) return;
    const gf = row.querySelector('.gift');
    if (gf) { if (!gf.classList.contains('open')) { gf.classList.add('open'); heartsBurst(row.querySelector('.chat-msg')); } return; }
    const m = row.querySelector('.chat-msg');
    if (m) fxTap(m);
  }
  function startTaps() {
    if (startTaps.on) return;
    startTaps.on = true;
    db.ref('taps').limitToLast(60).on('value', (sn) => {
      const o = sn.val() || {};
      Object.keys(o).forEach((id) => {
        const tp = o[id]; if (!tp) return;
        const prev = tapSeen[id]; tapSeen[id] = tp.t;
        if (tapsInit && prev !== tp.t && tp.u !== myName) applyTap(id);
      });
      tapsInit = true;
    });
  }
  function confettiBurst(m) {
    const kinds = [['r', '#ec2f93', 22], ['r', '#c03fe0', 18], ['s', '', 30], ['p', '', 16], ['s', '', 24]];
    for (let i = 0; i < 22; i++) {
      const [t, c, sz] = kinds[i % 5], e = document.createElement('i');
      e.className = 'cf ' + t; e.style.cssText = 'left:50%;top:50%;--s:' + sz + 'px;' + (c ? '--c:' + c : '');
      m.appendChild(e);
      const a = (-170 + Math.random() * 160) * Math.PI / 180, d = 70 + Math.random() * 90, dx = Math.cos(a) * d, dy = Math.sin(a) * d, r = (Math.random() - .5) * 720;
      const tf = (x, y, rot, sc) => 'translate(calc(-50% + ' + x + 'px),calc(-50% + ' + y + 'px)) rotate(' + rot + 'deg) scale(' + sc + ')';
      e.animate([{ transform: tf(0, 0, 0, .3), opacity: 1 }, { transform: tf(dx, dy, r / 2, 1), opacity: 1, offset: .5 }, { transform: tf(dx * 1.1, dy + 90, r, 1), opacity: 0 }],
        { duration: 1100 + Math.random() * 500, easing: 'cubic-bezier(.2,.7,.3,1)' }).onfinish = () => e.remove();
    }
  }
  function fireBurst(m) {
    if (m.querySelector('.ffb')) return;
    const f = document.createElement('span'); f.className = 'ffb';
    for (let i = 0; i < 5; i++) {
      const b = document.createElement('i');
      b.style.cssText = '--l:' + (10 + i * 20 + Math.random() * 6).toFixed(0) + '%;--w:' + (30 + Math.random() * 12).toFixed(0) + 'px;--dl:' + (Math.random() * .4).toFixed(2) + 's';
      f.appendChild(b);
    }
    m.appendChild(f); setTimeout(() => f.remove(), 2600);
  }

  const trOpen = new Set();
  function vtrHtml(id, data) {
    const txt = data.tr ? String(data.tr).slice(0, 1000).trim() : '';
    if (!txt) return '';
    const on = trOpen.has(id);
    return '<button type="button" class="vtr-btn" data-id="' + escapeHtml(id) + '">' + (on ? 'إخفاء النص' : 'عرض النص') + '</button><div class="vtr-text' + (on ? ' show' : '') + '">' + escapeHtml(txt) + '</div>';
  }
  function toggleTr(btn) {
    const box = btn.nextElementSibling, on = box.classList.toggle('show');
    if (on) trOpen.add(btn.dataset.id); else trOpen.delete(btn.dataset.id);
    btn.textContent = on ? 'إخفاء النص' : 'عرض محتوى النص';
  }

  function deleteMsg() {
    const id = menuMsgId, m = id && messages[id];
    closeMenu();
    if (!m || m.deleted) return;
    /* r122 streak: deleting a photo clears type/mid below, so unregister
       FIRST while the cached message still says image + its timestamp. */
    if (m.type === 'image') { try { streakOnDeletePhoto(id, m.timestamp, m.dev || '', m.user || ''); } catch (e) {} }
    if (m.mid) { try { db.ref('chat_media/' + m.mid).remove(); } catch (e) {} }
    if (chatPinned && chatPinned.id === id) { chatPinned = null; renderPinned(); }
    db.ref('chat_messages/' + id).update({ deleted: true, delBy: myName, text: '', gift: null, mid: null, type: null, dur: null, tr: null, fx: null, fxOnly: null, boom: null, replyTo: null, reactions: null }, (err) => { if (err) chatToast('تعذّر حذف الرسالة (' + (err.code || 'خطأ') + ') — تأكد من قواعد Firebase'); });
  }

  const dayKey = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  function countMsg() { try { db.ref('stats/msgs/' + dayKey(new Date())).transaction((v) => (v || 0) + 1); } catch (e) {} }

  /* ── r122 photo streak (shared state for the two phones) ──────────────
     Node photoStreak: { tz (minutes east of UTC, fixed by the first device
       that creates it), p1/p2 device ids + r1/r2 roles, current, longest,
       lastDay, prev (streak length before todayDay), todayDay,
       today:{p1:[msgIds],p2:[msgIds]}, warn:{day:devId} }
     A day completes only when BOTH slots sent an image that unified day.
     The sender registers once after posting; the peer only renders.
     Deleting today's sole photo undoes today; older deletions never
     rewrite history. Warning claims use a transaction (capsule pattern)
     so exactly one small chat message is posted in the last 3 hours. */
  const ST_REF = 'photoStreak';
  let streakState = null, streakShown = null, streakSig = '', streakLock = false, streakPillW = 52;
  function stTzEast(ts) { return -new Date(ts).getTimezoneOffset(); }
  function stPad(n) { return String(n).padStart(2, '0'); }
  function stKey(ts, tzEast) {
    const d = new Date(ts + (tzEast || 0) * 60000);
    return d.getUTCFullYear() + '-' + stPad(d.getUTCMonth() + 1) + '-' + stPad(d.getUTCDate());
  }
  function stAdd(key, n) {
    const p = String(key).split('-').map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
    return d.getUTCFullYear() + '-' + stPad(d.getUTCMonth() + 1) + '-' + stPad(d.getUTCDate());
  }
  function stNowTs() { return Date.now() + (serverOffset || 0); }
  function stSlotOf(cur, dev, role) {
    if (dev && cur.p1 === dev) return 'p1';
    if (dev && cur.p2 === dev) return 'p2';
    if (role && cur.r1 === role && cur.p1 && cur.r2 !== role) { cur.p1 = dev; return 'p1'; }
    if (role && cur.r2 === role && cur.p2 && cur.r1 !== role) { cur.p2 = dev; return 'p2'; }
    if (!cur.p1) { cur.p1 = dev; cur.r1 = role || ''; return 'p1'; }
    if (!cur.p2) { cur.p2 = dev; cur.r2 = role || ''; return 'p2'; }
    return '';
  }
  function streakOnPhoto(msgId) {
    if (!msgId) return;
    const ts = stNowTs(), tzCand = stTzEast(ts);
    db.ref(ST_REF).transaction((cur) => {
      if (!cur) cur = { tz: tzCand, current: 0, longest: 0, lastDay: null, prev: 0, todayDay: null, today: {}, warn: {} };
      const slot = stSlotOf(cur, myDevId, myName);
      if (!slot) return undefined;
      const day = stKey(ts, cur.tz);
      if (cur.todayDay && cur.todayDay !== day) { cur.today = {}; cur.prev = 0; }
      cur.todayDay = day;
      if (!cur.today || typeof cur.today !== 'object' || Array.isArray(cur.today)) cur.today = {};
      const arr = Array.isArray(cur.today[slot]) ? cur.today[slot] : (cur.today[slot] = []);
      if (arr.indexOf(msgId) < 0) arr.push(msgId);
      if (cur.warn) { const floor = stAdd(day, -3); Object.keys(cur.warn).forEach((k) => { if (k < floor) delete cur.warn[k]; }); }
      const both = cur.today.p1 && cur.today.p1.length && cur.today.p2 && cur.today.p2.length;
      if (both && cur.lastDay !== day) {
        const base = (cur.lastDay === stAdd(day, -1)) ? (cur.current || 0) : 0;
        cur.prev = base; cur.current = base + 1; cur.lastDay = day;
        cur.longest = Math.max(cur.longest || 0, cur.current);
      }
      return cur;
    }, (err, committed, snap) => {
      if (err || !committed) return;
      const v = snap && snap.val(); if (!v) return;
      streakRender(v, true);
      if (v.lastDay === stKey(stNowTs(), v.tz) && [7, 30, 100].indexOf(v.current) >= 0) streakPulse();
    });
  }
  function streakOnDeletePhoto(msgId, mTs, mDev, mUser) {
    const ts = (typeof mTs === 'number' && mTs > 0) ? mTs : stNowTs();
    db.ref(ST_REF).transaction((cur) => {
      if (!cur) return undefined;
      const day = stKey(ts, cur.tz);
      if (cur.todayDay !== day) return undefined;
      let slot = '';
      if (mDev && cur.p1 === mDev) slot = 'p1';
      else if (mDev && cur.p2 === mDev) slot = 'p2';
      else if (mUser && cur.r1 === mUser && cur.p1) slot = 'p1';
      else if (mUser && cur.r2 === mUser && cur.p2) slot = 'p2';
      if (!slot || !cur.today || !Array.isArray(cur.today[slot])) return undefined;
      const kept = cur.today[slot].filter((x) => x !== msgId);
      if (kept.length === cur.today[slot].length) return undefined;
      if (kept.length) cur.today[slot] = kept; else delete cur.today[slot];
      const both = cur.today.p1 && cur.today.p1.length && cur.today.p2 && cur.today.p2.length;
      if (!both && cur.lastDay === day) {
        cur.current = cur.prev || 0;
        cur.lastDay = (cur.prev > 0) ? stAdd(day, -1) : null;
      }
      return cur;
    }, (err, committed, snap) => {
      if (err || !committed) return;
      const v = snap && snap.val(); if (v) streakRender(v, true);
    });
  }
  function stDisplay(v) {
    const tz = (typeof v.tz === 'number') ? v.tz : 0;
    const today = stKey(stNowTs(), tz);
    let cur = 0;
    if (v.lastDay === today || v.lastDay === stAdd(today, -1)) cur = v.current || 0;
    const t = (v.todayDay === today && v.today) ? v.today : {};
    const doneToday = !!(t.p1 && t.p1.length && t.p2 && t.p2.length);
    const partial = !!((t.p1 && t.p1.length) || (t.p2 && t.p2.length));
    return { today: today, cur: cur, longest: v.longest || 0, doneToday: doneToday, partial: partial, tz: tz };
  }
  function stMsToMidnight(v, todayKey) {
    const p = todayKey.split('-').map(Number);
    return (Date.UTC(p[0], p[1] - 1, p[2] + 1) - (v.tz || 0) * 60000) - stNowTs();
  }
  function streakPulse() {
    const btn = $('streakBtn');
    if (btn && btn.animate) { try { btn.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 520, easing: 'ease-out', iterations: 2 }); } catch (e) {} }
  }
  function streakMaybeWarn(v, d) {
    if (streakLock || !myName) return;
    streakLock = true;
    db.ref(ST_REF + '/warn/' + d.today).transaction((curw) => {
      if (curw) return undefined;
      return { by: myDevId, at: firebase.database.ServerValue.TIMESTAMP };
    }, (err, committed, snap) => {
      streakLock = false;
      if (!err && committed && snap && snap.val() && snap.val().by === myDevId) {
        try { pushGameMsg('🔥 الستريك: اليوم لسّا ما اكتمل — باقي أقل من ٣ ساعات', { streakWarn: d.today }); } catch (e) {}
        streakPulse();
      }
    });
  }
  /* r122 placement: own island centered between name island and float
     buttons, measured against the offset parent. If the gap is too narrow
     (tiny screens / long names) it drops to a second row instead of
     overlapping either island or vanishing. */
  function streakPlace() {
    const btn = $('streakBtn'); if (!btn || btn.hidden) return;
    const hd = $('chatHeader'), fb = $('floatBar');
    if (!hd || !fb) return;
    const hr = hd.getBoundingClientRect(), fr = fb.getBoundingClientRect();
    if (!hr.width || !fr.width) return;
    if (btn.offsetWidth) streakPillW = btn.offsetWidth;
    const gapL = fr.right, gap = hr.left - gapL;
    const pr = btn.offsetParent ? btn.offsetParent.getBoundingClientRect() : { x: 0 };
    if (gap < streakPillW + 4) {
      /* No room between the islands: drop to a second row, still separate
         and visible on both phones instead of overlapping or vanishing. */
      btn.style.top = 'calc(env(safe-area-inset-top) + 56px)';
      btn.style.left = Math.round((innerWidth - streakPillW) / 2 - pr.x) + 'px';
    } else {
      btn.style.top = 'calc(env(safe-area-inset-top) + 10px)';
      btn.style.left = Math.round(gapL + (gap - streakPillW) / 2 - pr.x) + 'px';
    }
  }
  function streakRender(v, fromMine) {
    streakState = v;
    const btn = $('streakBtn'), num = $('streakNum');
    if (!btn || !num) return;
    if (!v) { btn.hidden = true; streakShown = null; streakSig = ''; return; }
    const d = stDisplay(v);
    const msLeft = stMsToMidnight(v, d.today);
    const warnNow = (d.cur > 0 || d.partial) && !d.doneToday && msLeft > 0 && msLeft <= 3 * 3600 * 1000;
    const sig = [d.cur, d.longest, d.today, d.doneToday ? 1 : 0, warnNow ? 1 : 0].join('|');
    const prevCur = streakShown ? streakShown.cur : null;
    streakShown = d;
    if (sig !== streakSig) {
      streakSig = sig;
      btn.hidden = false;
      num.textContent = String(d.cur);
      btn.classList.toggle('st-warn', !!warnNow);
    }
    if (!fromMine && prevCur !== null && d.cur > prevCur && [7, 30, 100].indexOf(d.cur) >= 0) streakPulse();
    if (warnNow) streakMaybeWarn(v, d);
    streakPlace();
  }
  function streakInfo() {
    const d = streakState && stDisplay(streakState);
    try {
      if (!d) chatToast('ستريك الصور يبدأ من أول صورة بعد التحديث 🔥');
      else chatToast('🔥 ستريك الصور: الحالي ' + d.cur + ' يوم · الأطول ' + d.longest + ' يوم');
    } catch (e) {}
  }
  function startStreak() {
    db.ref(ST_REF).on('value', (sn) => { streakRender(sn.val(), false); });
    setInterval(() => { if (streakState) streakRender(streakState, false); }, 60000);
    /* Placement must recompute when the chat opens (islands go from
       display:none to laid out) and when profile/name widths settle. */
    const cbx = $('chatBox');
    if (cbx && window.MutationObserver) new MutationObserver(streakPlace).observe(cbx, { attributes: true, attributeFilter: ['class'] });
    setInterval(streakPlace, 5000);
    window.addEventListener('resize', streakPlace, { passive: true });
    window.addEventListener('orientationchange', streakPlace, { passive: true });
  }
  startStreak();

  let statsOn = false, statusAll = {}, statsLast = 0;
  function startStats() {
    if (statsOn) return;
    statsOn = true; statsLast = Date.now();
    db.ref('status').on('value', (sn) => { statusAll = sn.val() || {}; });
    setInterval(() => {
      const now = Date.now(), dt = Math.min(70, (now - statsLast) / 1000);
      statsLast = now;
      const others = Object.keys(statusAll).filter((u) => u !== myName && statusAll[u] && statusAll[u].state === 'online').sort();
      if (!others.length || !statusAll[myName] || statusAll[myName].state !== 'online') return;
      if (myName > others[0]) return;
      db.ref('stats/shared/' + dayKey(new Date())).transaction((v) => (v || 0) + dt);
    }, 15000);
  }
  const fmtHM = (sec) => { const m = Math.round(sec / 60), h = Math.floor(m / 60); return h ? h + 'س ' + (m % 60) + 'د' : m + 'د'; };
  const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  let stDays = [];
  function selectDay(i) {
    const x = stDays[i];
    if (!x) return;
    $('stChart').querySelectorAll('.st-col').forEach((c, j) => c.classList.toggle('on', j === i));
    $('stDetail').innerHTML = AR_DAYS[x.d.getDay()] + ' ' + x.d.getDate() + '/' + (x.d.getMonth() + 1) + '<br><b>' + fmtHM(x.sec) + '</b> حديث مشترك · <b>' + x.msgs + '</b> رسالة';
  }
  function renderStats(data) {
    const sh = (data && data.shared) || {}, ms = (data && data.msgs) || {}, now = new Date();
    stDays = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i), k = dayKey(d); stDays.push({ d: d, sec: sh[k] || 0, msgs: ms[k] || 0 }); }
    const tot = stDays.reduce((a, x) => a + x.sec, 0), max = Math.max.apply(null, [3600].concat(stDays.map((x) => x.sec)));
    $('stTot').textContent = fmtHM(tot); $('stAvg').textContent = fmtHM(tot / 7);
    $('stChart').innerHTML = stDays.map((x) => '<div class="st-col"><div class="st-track"><i class="st-bar" style="height:' + Math.max(2, x.sec / max * 100).toFixed(1) + '%"></i></div><span>' + AR_DAYS[x.d.getDay()].slice(0, 3) + '</span></div>').join('');
    paintCounts();
    selectDay(6);
  }
  let statsListen = false;
  function refreshStats() {
    /* A live listener guarantees the numbers arrive whenever the socket is
       awake. REST is the fast foreground fill: Firebase once() can hang for
       many seconds when the tab was backgrounded, which is why the card used
       to stay stuck on "…". */
    if (!statsListen) {
      statsListen = true;
      try { db.ref('stats').on('value', (sn) => renderStats(sn.val() || {})); } catch (e) {}
    }
    restRead('/stats', 6000).then((s) => renderStats(s || {})).catch(() => {});
    measureMessages().then(paintCounts).catch(() => {});
  }
  (function () {
    const ch = $('stChart');
    const pick = (e) => { const c = document.elementFromPoint(e.clientX, ch.getBoundingClientRect().top + 8), col = c && c.closest('.st-col'); if (col) selectDay(Array.prototype.indexOf.call(ch.children, col)); };
    ch.addEventListener('pointerdown', pick);
    ch.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'touch') pick(e); });
  })();

  const SECRET_VIDEOS = {
    'بحبك10': 'videos/love10.mp4',
    'بحبك20': 'videos/love20.mp4',
    'بحبك30': 'videos/love30.mp4',
    'بحبك40': '',
    'حضن10': 'videos/hug10.mp4',
    'حضن20': 'videos/hug20.mp4'
  };
  const SECRET_VIDEO_BG = { 'حضن10': '#fff' };
  const SECRET_APOLOGY = { 'اسف20': 1 };
  const LEGACY_FX = { love: 'بحبك20', hug: 'حضن20', heart10: 'بحبك10', heart30: 'بحبك30', heart40: 'بحبك40' };
  function secretKey(fx) {
    if (!fx) return null;
    if (LEGACY_FX[fx]) return LEGACY_FX[fx];
    if (SECRET_APOLOGY[fx]) return fx;
    return Object.prototype.hasOwnProperty.call(SECRET_VIDEOS, fx) ? fx : null;
  }
  let secretCur = null;
  function chatToast(m) {
    let t = $('chatToast');
    if (!t) { t = document.createElement('div'); t.id = 'chatToast'; $('chatBox').appendChild(t); }
    t.textContent = m; t.classList.add('on');
    clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 4500);
  }
  const secretBlobs = {};
  function secretSrc(src) {
    if (secretBlobs[src]) return Promise.resolve(secretBlobs[src]);
    return fetch(src).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
      .then((buf) => {
        if (buf.byteLength < 20000) throw new Error('حجم الملف غير صحيح ' + buf.byteLength + 'B');
        return (secretBlobs[src] = URL.createObjectURL(new Blob([buf], { type: 'video/mp4' })));
      })
      .catch((e) => { if (e instanceof TypeError) return src; throw e; });
  }
  function playSecretVideo(code) {
    const src = SECRET_VIDEOS[code];
    if (!src || secretCur) return;
    const ov = $('secretVideo'), v = $('secretVid'), inp = $('chatInput'), t0 = Date.now(), bg = SECRET_VIDEO_BG[code] || '#000';
    if (document.activeElement === inp) inp.blur();
    let tm = document.querySelector('meta[name="theme-color"]'), tmNew = false, tmOld = null;
    if (!tm) { tm = document.createElement('meta'); tm.name = 'theme-color'; document.head.appendChild(tm); tmNew = true; } else tmOld = tm.getAttribute('content');
    tm.setAttribute('content', bg);
    ov.style.background = bg;
    v.loop = false;
    const end = () => {
      if (secretCur !== end) return;
      secretCur = null; v.onended = v.onerror = ov.onclick = null;
      ov.classList.remove('show', 'need');
      if (tmNew) tm.remove(); else if (tmOld !== null) tm.setAttribute('content', tmOld); else tm.removeAttribute('content');
      setTimeout(() => { if (secretCur) return; v.pause(); v.removeAttribute('src'); v.load(); ov.classList.remove('on'); }, 600);
    };
    secretCur = end;
    ov.classList.add('on');
    requestAnimationFrame(() => ov.classList.add('show'));
    const fail = (why) => { chatToast('تعذّر تشغيل الفيديو (' + why + ') — المسار: ' + src); setTimeout(end, 900); };
    const startPlay = () => {
      v.muted = false;
      v.volume = 1;
      const p = v.play();
      if (!p || !p.catch) return;
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          v.muted = true;
          ov.classList.add('need');
          const q = v.play();
          if (q && q.catch) q.catch(() => {});
        } else fail(err && err.name || 'play');
      });
    };
    v.onended = end;
    v.onerror = () => fail('error ' + (v.error ? v.error.code : '?'));
    ov.onclick = () => {
      if (ov.classList.contains('need')) { ov.classList.remove('need'); startPlay(); return; }
      if (Date.now() - t0 > 800) end();
    };
    secretSrc(src).then((u) => {
      if (secretCur !== end) return;
      v.src = u;
      startPlay();
    }).catch((e) => fail(e && e.message || 'تحميل'));
  }
  function secretKill() { if (secretCur) secretCur(); }
  function runFx(kind) {
    const k = secretKey(kind);
    if (k && SECRET_APOLOGY[k]) { apOpen(); return; }
    if (k) playSecretVideo(k); else playFx(kind);
  }

  const AP_REPLIES = {
    rose: 'خدي وردة… وكل الورد لعيونك يا أميرتي.',
    gift: 'هديتي إلك قلبي… وقلبي إلك من زمان.',
    letter: 'كتبتلك إني آسف… وصدقي إني ما بقصد.',
    sorry: 'أنا آسف يا أغلى من روحي.'
  };
  const AP_BASE = { rose: 5, gift: 1, letter: 1, sorry: 1 };
  const AP_KIND = { rose: 'rose', gift: 'heart', letter: 'heart', sorry: 'rose' };
  const AP_HEART = '<svg viewBox="0 0 100 100"><path d="M50 88C20 66 6 50 6 34 6 20 17 10 30 10c9 0 16 5 20 12 4-7 11-12 20-12 13 0 24 10 24 24 0 16-14 32-44 54z" fill="#ff4d7d"/></svg>';
  const AP_ROSE = '<svg viewBox="0 0 100 130"><path d="M50 84V128" stroke="#2e7d32" stroke-width="6" stroke-linecap="round"/><circle cx="50" cy="46" r="42" fill="#b3123a"/><circle cx="50" cy="46" r="32" fill="#d81b60"/><circle cx="50" cy="46" r="21" fill="#ff4d7d"/><circle cx="50" cy="46" r="11" fill="#ff8ab0"/><circle cx="50" cy="46" r="4" fill="#7f0f2b"/></svg>';
  let ap = { on: 0, step: 0, roses: 0, rep: '', env: 0, by: '', t: 0 };
  let apMuted = true, apRun = false, apRAF = 0, apTimer = 0, apVolT = 0, apDealt = false;
  let apW = 0, apH = 0, apDPR = 1, apParts = [], apCtx = null;
  const AP_PAL = ['#c2185b', '#e01e5a', '#ff4d7d', '#b3123a', '#ff6b95'];
  const AP_HPAL = ['#ff4d7d', '#e01e5a', '#ff8ab0', '#d81b60'];

  function apArNum(n) { return String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]); }
  function apRoseLabel(n) {
    n = n || 0;
    if (n === 1) return 'وردة';
    if (n === 2) return 'وردتين';
    if (n >= 3 && n <= 10) return apArNum(n) + ' ورود';
    return apArNum(n) + ' وردة';
  }
  function apBurst(cx, cy, n, kind) {
    const layer = $('apFx');
    if (!layer) return;
    for (let i = 0; i < n; i++) {
      const el = document.createElement('div');
      el.className = 'ap-fxp';
      el.innerHTML = kind === 'heart' ? AP_HEART : AP_ROSE;
      const a = Math.random() * Math.PI * 2;
      const d = 90 + Math.random() * 230;
      el.style.setProperty('--dx', (Math.cos(a) * d).toFixed(0) + 'px');
      el.style.setProperty('--dy', (Math.sin(a) * d - 70).toFixed(0) + 'px');
      el.style.setProperty('--rot', (Math.random() * 780 - 390).toFixed(0) + 'deg');
      el.style.setProperty('--s', (0.5 + Math.random()).toFixed(2));
      el.style.left = cx + 'px';
      el.style.top = cy + 'px';
      el.style.animationDelay = (Math.random() * 0.14).toFixed(2) + 's';
      layer.appendChild(el);
      setTimeout(() => el.remove(), 2100);
    }
  }
  function apDeal() {
    if (apDealt) return;
    apDealt = true;
    const scr = document.querySelectorAll('#apologyOv .ap-scr');
    const DECO = [
      [[6, 10, 64], [80, 16, 50], [3, 74, 56], [85, 66, 68], [20, 86, 40], [69, 90, 36]],
      [[3, 13, 46], [86, 9, 38], [4, 78, 44], [88, 74, 40]],
      [[4, 11, 44], [85, 15, 36], [6, 76, 42], [86, 79, 38]],
      [[5, 14, 42], [87, 11, 38], [4, 76, 46], [86, 72, 36]],
      [[3, 7, 40], [88, 11, 34], [4, 83, 36], [87, 85, 32]],
      [[4, 11, 44], [86, 9, 38], [5, 80, 40], [88, 76, 36]]
    ];
    Array.prototype.forEach.call(scr, (s, i) => {
      (DECO[i] || []).forEach((d, k) => {
        const el = document.createElement('div');
        el.className = 'ap-rose-deco ap-floaty';
        el.style.width = d[2] + 'px';
        el.style.height = (d[2] * 1.3) + 'px';
        el.style.left = d[0] + '%';
        el.style.top = d[1] + '%';
        el.style.opacity = i === 0 ? '0.95' : '0.5';
        el.style.setProperty('--d', (3.4 + k * 0.6 + i * 0.2) + 's');
        el.style.setProperty('--r', (k % 2 ? 14 : -14) + 'deg');
        el.innerHTML = AP_ROSE;
        s.appendChild(el);
      });
    });
  }
  function apShowStep() {
    const scr = document.querySelectorAll('#apologyOv .ap-scr');
    Array.prototype.forEach.call(scr, (s, i) => s.classList.toggle('on', i === ap.step));
  }
  function apPaintReply() {
    const rp = $('apReply');
    if (ap.rep && AP_REPLIES[ap.rep]) {
      rp.textContent = ap.roses >= 25 ? 'خلص… صارت حديقة ورود كلها إلك يا مرومتي.' : AP_REPLIES[ap.rep];
      rp.classList.add('on');
    } else rp.classList.remove('on');
  }
  function apApply(next, isLocal) {
    const prev = ap;
    const stepChanged = next.step !== prev.step;
    const rosesUp = (next.roses || 0) > (prev.roses || 0);
    const envChanged = !!next.env !== !!prev.env;
    ap = Object.assign({}, next);
    const ov = $('apologyOv');
    if (!ap.on) {
      apStop();
      clearTimeout(apTimer);
      $('apLetterFull').classList.remove('on');
      $('apEnv').classList.remove('open');
      try { $('apVid').pause(); } catch (e) {}
      ov.classList.remove('on');
      return;
    }
    const first = !ov.classList.contains('on');
    ov.classList.add('on');
    if (first) {
      try { apDeal(); } catch (e) {}
      try { apStart(); } catch (e) {}
    }
    if (first || stepChanged) apShowStep();
    $('apRose').textContent = apRoseLabel(ap.roses);
    apPaintReply();
    if (rosesUp && !isLocal) apBurst(window.innerWidth / 2, window.innerHeight * 0.44, 16, 'rose');
    if (envChanged || first) {
      clearTimeout(apTimer);
      const w = $('apEnv');
      if (ap.env) {
        w.classList.add('open');
        apTimer = setTimeout(() => { if (ap.env) $('apLetterFull').classList.add('on'); }, 520);
      } else {
        $('apLetterFull').classList.remove('on');
        apTimer = setTimeout(() => { if (!ap.env) w.classList.remove('open'); }, 380);
      }
    }
    if (first) { try { apAudioStart(); } catch (e) {} }
  }
  function apFade() {
    const v = $('apVid');
    clearInterval(apVolT);
    apVolT = setInterval(() => {
      let vol = (v.volume || 0) + 0.06;
      if (vol >= 0.85) { vol = 0.85; clearInterval(apVolT); }
      try { v.volume = vol; } catch (e) { clearInterval(apVolT); }
    }, 60);
  }
  function apAudioStart() {
    const v = $('apVid');
    try { v.currentTime = 0; } catch (e) {}
    apMuted = false;
    v.muted = false;
    try { v.volume = 0; } catch (e) {}
    const p = v.play();
    if (p && p.then) {
      p.then(() => { $('apologyOv').classList.remove('muted'); apFade(); })
        .catch(() => {
          apMuted = true;
          v.muted = true;
          try { v.volume = 1; } catch (e) {}
          $('apologyOv').classList.add('muted');
          const q = v.play();
          if (q && q.catch) q.catch(() => {});
        });
    } else apFade();
  }
  function apUnmute() {
    const v = $('apVid');
    const wasMuted = apMuted || v.muted;
    apMuted = false;
    v.muted = false;
    if (wasMuted) { try { v.volume = 0; } catch (e) {} }
    $('apologyOv').classList.remove('muted');
    const p = v.play();
    if (p && p.catch) p.catch(() => {});
    apFade();
  }
  function apPush(patch) {
    if (!chatStarted && !startChat()) return;
    const o = Object.assign({}, ap, patch, { by: myName, t: Date.now() });
    apApply(o, true);
    db.ref('apology').set(o);
  }
  function apOpen() {
    if (ap.on) { apApply(ap, false); return; }
    apPush({ on: 1, step: 0, roses: 0, rep: '', env: 0 });
  }
  function apClose() { apPush({ on: 0 }); }
  function listenApology() {
    if (listenApology.on) return;
    listenApology.on = true;
    db.ref('apology').on('value', (snap) => {
      try {
        const s = snap.val();
        if (!s || !s.on || (s.t && Date.now() - s.t > 2700000)) {
          if (s && s.on) db.ref('apology').remove();
          if (ap.on) apApply(Object.assign({}, ap, { on: 0 }), false);
          return;
        }
        if (s.by === myName && s.t && s.t <= ap.t) return;
        apApply(s, false);
      } catch (e) {}
    });
  }
  function apResize() {
    const cv = $('apPetals');
    if (!cv) return;
    apW = window.innerWidth;
    apH = window.innerHeight;
    apDPR = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.round(apW * apDPR);
    cv.height = Math.round(apH * apDPR);
    cv.style.width = apW + 'px';
    cv.style.height = apH + 'px';
    apCtx = cv.getContext('2d');
    apCtx.setTransform(apDPR, 0, 0, apDPR, 0, 0);
  }
  function apNewPart(init) {
    const heart = Math.random() < 0.3;
    return {
      x: Math.random() * apW,
      y: init ? Math.random() * apH : -50 - Math.random() * 120,
      s: (heart ? 11 : 15) + Math.random() * (heart ? 13 : 20),
      vy: 22 + Math.random() * 40,
      rot: Math.random() * 360,
      vr: (Math.random() - 0.5) * 52,
      sw: 12 + Math.random() * 30,
      ph: Math.random() * Math.PI * 2,
      heart: heart,
      col: heart ? AP_HPAL[(Math.random() * AP_HPAL.length) | 0] : AP_PAL[(Math.random() * AP_PAL.length) | 0],
      a: 0.55 + Math.random() * 0.4
    };
  }
  function apInitPetals() {
    const n = Math.max(12, Math.min(26, Math.round(apW / 26)));
    apParts = [];
    for (let i = 0; i < n; i++) apParts.push(apNewPart(true));
  }
  function apHeart(c, p) {
    c.save();
    c.translate(p.x, p.y);
    c.rotate(Math.PI / 4);
    c.beginPath();
    c.moveTo(0, p.s * 0.32);
    c.bezierCurveTo(-p.s, -p.s * 0.5, -p.s * 0.34, -p.s * 1.02, 0, -p.s * 0.4);
    c.bezierCurveTo(p.s * 0.34, -p.s * 1.02, p.s, -p.s * 0.5, 0, p.s * 0.32);
    c.closePath();
    c.restore();
  }
  function apRoseShape(c, p) {
    const s = p.s;
    c.save();
    c.translate(p.x, p.y);
    c.rotate(p.rot);
    c.save();
    c.beginPath();
    c.ellipse(s * 0.55, s * 0.75, s * 0.42, s * 0.2, 0.6, 0, Math.PI * 2);
    c.fillStyle = 'rgba(46,125,50,0.85)';
    c.fill();
    c.restore();
    const rings = [[1, 0.45], [0.7, 0.6], [0.44, 0.78], [0.2, 1]];
    for (let i = 0; i < rings.length; i++) {
      c.beginPath();
      c.arc(0, 0, s * rings[i][0] * 0.5, i * 1.1, i * 1.1 + Math.PI * 1.6);
      c.strokeStyle = 'rgba(255,255,255,' + (0.1 + i * 0.12) + ')';
      c.lineWidth = Math.max(1, s * 0.07);
      c.stroke();
    }
    c.restore();
  }
  function apFrame() {
    if (!apRun) return;
    const c = apCtx;
    if (!c) { apRAF = requestAnimationFrame(apFrame); return; }
    c.clearRect(0, 0, apW, apH);
    const t = Date.now() / 1000;
    for (let i = 0; i < apParts.length; i++) {
      const p = apParts[i];
      p.y += p.vy / 60;
      p.rot += p.vr / 60;
      const x = p.x + Math.sin(t * 0.7 + p.ph) * p.sw;
      c.globalAlpha = p.a;
      c.fillStyle = p.col;
      if (p.heart) { apHeart(c, { x: x, y: p.y, s: p.s }); c.fill(); }
      else { apRoseShape(c, { x: x, y: p.y, s: p.s, rot: p.rot }); }
      if (p.y - p.s > apH + 60) apParts[i] = apNewPart(false);
    }
    c.globalAlpha = 1;
    apRAF = requestAnimationFrame(apFrame);
  }
  function apStart() {
    if (apRun) return;
    apRun = true;
    apResize();
    apInitPetals();
    apRAF = requestAnimationFrame(apFrame);
  }
  function apStop() {
    if (!apRun) return;
    apRun = false;
    cancelAnimationFrame(apRAF);
    try { $('apVid').pause(); } catch (e) {}
  }
  $('apologyOv').addEventListener('click', (e) => {
    const go = e.target.closest('[data-apgo]');
    if (go) { apPush({ step: Math.max(0, Math.min(5, parseInt(go.dataset.apgo, 10) || 0)) }); return; }
    const ch = e.target.closest('.ap-ch');
    if (ch) {
      const k = ch.dataset.k;
      const r = ch.getBoundingClientRect();
      apBurst(r.left + r.width / 2, r.top + r.height / 2, k === 'rose' ? 18 : 14, AP_KIND[k]);
      ch.classList.add('hit');
      setTimeout(() => ch.classList.remove('hit'), 500);
      apPush({ roses: (ap.roses || 0) + AP_BASE[k], rep: k });
      return;
    }
    if (e.target.closest('#apRestart')) { apPush({ step: 0, roses: 0, rep: '', env: 0 }); return; }
    if (e.target.closest('#apExit')) { apClose(); return; }
    if (e.target.closest('#apLetterClose')) { apPush({ env: 0 }); return; }
    if (e.target.closest('#apSnd')) {
      const v = $('apVid');
      if (apMuted || v.paused) { apUnmute(); if (v.paused) { const p = v.play(); if (p && p.catch) p.catch(() => {}); } }
      else { apMuted = true; v.muted = true; $('apologyOv').classList.add('muted'); }
      return;
    }
    if (e.target.closest('#apEnv')) {
      if (ap.env) return;
      const r = $('apEnv').getBoundingClientRect();
      apBurst(r.left + r.width / 2, r.top + r.height / 2, 22, 'heart');
      apPush({ env: 1, roses: (ap.roses || 0) + 12 });
      return;
    }
    if (e.target === $('apLetterFull')) { apPush({ env: 0 }); return; }
  });
  $('apologyOv').addEventListener('pointerdown', () => { if (apMuted) apUnmute(); }, { once: true });
  window.addEventListener('resize', () => { if (apRun) { apResize(); apInitPetals(); } });
  listenApology();
  listenProfiles();
  renderProfile();

  function checkPendingLove() {
    for (const id in messages) {
      const m = messages[id];
      if (secretKey(m.fx) && !isMyMsg(m) && !m.read && !playedFx.has(id)) {
        markFx(id);
        const k = m.fx;
        setTimeout(() => runFx(k), 250);
        return;
      }
    }
  }

  function openMenu(id, anchor) {
    menuMsgId = id;
    const menu = document.getElementById('chatMenu');
    const mine = ((messages[id] || {}).reactions || {})[myName];
    menu.querySelectorAll('.emojis button').forEach(b => b.classList.toggle('active', b.dataset.emoji === mine));
    const ub = document.getElementById('menuUnread');
    if (ub) ub.style.display = (dev.on && (messages[id] || {}).user !== myName) ? 'block' : 'none';
    const pb = document.getElementById('menuPin');
    if (pb) {
      const on = !!(chatPinned && chatPinned.id === id);
      pb.classList.toggle('on', on);
      const pt = document.getElementById('menuPinTxt');
      if (pt) pt.textContent = on ? 'إلغاء التثبيت' : 'تثبيت الرسالة';
    }
    menu.classList.add('open');
    document.getElementById('chatMenuBackdrop').classList.add('open');

    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let top = r.top - mh - 8;
    if (top < 70) top = r.bottom + 8;
    if (top + mh > window.innerHeight - 10) top = window.innerHeight - mh - 10;
    let left = r.left + r.width / 2 - mw / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - mw - 10));
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
  }

  function closeMenu() {
    document.getElementById('chatMenu').classList.remove('open');
    document.getElementById('chatMenuBackdrop').classList.remove('open');
    menuMsgId = null;
  }

  function react(id, emoji) {
    const ref = db.ref('chat_messages/' + id + '/reactions/' + myName);
    const current = ((messages[id] || {}).reactions || {})[myName];
    const done = (err) => { if (err) chatToast('تعذّر حفظ التفاعل (' + (err.code || 'خطأ') + ') — تأكد من قواعد Firebase'); };
    if (current === emoji) ref.remove(done); else ref.set(emoji, done);
  }

  /* A quick double tap on a message reacts with a kiss. */
  function kissMsg(row, msg) {
    const id = row && row.dataset.id;
    if (!id) return;
    const bubble = msg || row.querySelector('.chat-msg');
    if (bubble) {
      bubble.classList.remove('kiss');
      void bubble.offsetWidth;
      bubble.classList.add('kiss');
      setTimeout(() => { try { bubble.classList.remove('kiss'); } catch (e) {} }, 720);
    }
    try { if (navigator.vibrate) navigator.vibrate(18); } catch (e) {}
    react(id, '💋');
  }

  document.querySelectorAll('#chatMenu .emojis button').forEach(b => {
    b.innerHTML = aeHtml(b.dataset.emoji);
    b.addEventListener('click', () => {
      if (menuMsgId) react(menuMsgId, b.dataset.emoji);
      closeMenu();
    })
  }
  );

  function startReply(idArg) {
    const id = idArg || menuMsgId;
    const data = messages[id];
    closeMenu();
    if (!data) return;
    replyingTo = {
      id: id,
      user: data.user || '',
      text: (data.text || '').slice(0, 300),
      time: data.time || '',
      date: data.date || ''
    };
    if (typeof data.timestamp === 'number') replyingTo.timestamp = data.timestamp;
    if (data.type === 'image' && data.mid) { replyingTo.kind = 'image'; replyingTo.mid = data.mid; }
    if (data.type === 'video' && data.mid) { replyingTo.kind = 'video'; replyingTo.mid = data.mid; }
    if (data.type === 'voice' && data.mid) { replyingTo.kind = 'voice'; replyingTo.mid = data.mid; }
    document.getElementById('replyUser').innerText = 'رد على ' + replyingTo.user;
    paintReplyText();
    document.getElementById('replyPreview').classList.add('open');
    document.getElementById('chatBox').classList.add('replying');
    syncReplyLayout();
    requestAnimationFrame(syncReplyLayout);
    document.getElementById('chatInput').focus();
  }

  function paintReplyText() {
    const rp = document.getElementById('replyText');
    if (!rp) return;
    rp.textContent = '';
    if (replyingTo && replyingTo.kind === 'image' && replyingTo.mid) {
      const s = document.createElement('span');
      s.className = 'rp-thumb';
      const c = mediaCache.get(replyingTo.mid);
      if (c) s.style.backgroundImage = 'url("' + c + '")';
      rp.appendChild(s);
    }
    const t = document.createElement('span');
    t.className = 'rp-txt';
    t.textContent = (replyingTo && replyingTo.text) || '';
    rp.appendChild(t);
  }

  function fillQuoteThumb(el) {
    const mid = el.dataset.mid;
    if (!mid || el.dataset.state) return;
    const cached = mediaCache.get(mid);
    if (cached) { el.style.backgroundImage = 'url("' + cached + '")'; return; }
    el.dataset.state = 'loading';
    db.ref('chat_media/' + mid + '/d').once('value', (snap) => {
      const d = snap.val();
      if (d) { cacheMedia(mid, d); el.style.backgroundImage = 'url("' + d + '")'; el.dataset.state = 'done'; }
      else { el.dataset.state = ''; el.style.display = 'none'; }
    });
  }

  function cancelReply() {
    replyingTo = null;
    document.getElementById('replyPreview').classList.remove('open');
    document.getElementById('chatBox').classList.remove('replying');
    syncReplyLayout();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('avaViewer').classList.contains('open')) { closeAvaViewer(); return; }
    if ($('imgViewer').classList.contains('open')) { closeImgViewer(); return; }
    if ($('cinemaModal').classList.contains('open')) { closeCinemaModal(); return; }
    if ($('fxMenu').classList.contains('open')) { closeFxMenu(); return; }
    if ($('allMediaModal') && $('allMediaModal').classList.contains('open')) { closeAllMedia(); return; }
    if ($('chatSettings').classList.contains('open')) { closeSettings(); return; }
    if ($('devSheet').classList.contains('open')) { closeDevSheet(); return; }
    if ($('devPanel').classList.contains('open')) { closeDevPanel(); return; }
    if (document.getElementById('chatMenu').classList.contains('open')) closeMenu();
    else if (replyingTo) cancelReply();
  });

  function updateStatusText() {
    const wrap = document.getElementById('statusText');
    if (!wrap) return;
    const t = document.getElementById('statusTxt') || wrap;
    const sw = document.getElementById('siStatus');
    const st = document.getElementById('siStatusTxt') || sw;
    let txt = fbConnected ? 'بانتظار الطرف الثاني' : 'جارٍ الاتصال…', cls = '';
    if (partnerData && partnerData.state === 'online') {
      txt = 'متصل الآن'; cls = 'on';
    } else if (partnerData && partnerData.lastSeen) {
      /* r122: clock time only (آخر ظهور 10:20) — a short line under the name
         frees header width; the streak pill sits in the middle gap. */
      txt = 'آخر ظهور ' + formatTime(partnerData.lastSeen); cls = 'away';
    }
    /* The 1.5s ticker used to tear down and re-add classes on five elements
       forever, even when the text and state were identical. That is a forced
       style recalculation every 1.5s for the whole session. Only touch the DOM
       when the rendered result actually differs. */
    const sig = txt + '\u0001' + cls;
    if (updateStatusText.__sig === sig) return;
    updateStatusText.__sig = sig;
    wrap.classList.remove('on', 'away');
    if (sw) sw.classList.remove('on', 'away');
    t.textContent = txt;
    if (cls) wrap.classList.add(cls);
    const cid = document.getElementById('chId');
    if (cid) {
      cid.classList.remove('on', 'away', 'off');
      cid.classList.add(cls ? cls : 'off');
    }
    const sid = document.getElementById('stageId');
    if (sid) {
      sid.classList.remove('on', 'away', 'off');
      sid.classList.add(cls ? cls : 'off');
    }
    if (st) st.textContent = txt;
    if (sw && cls) sw.classList.add(cls);
  }
  /* Always refresh — skipping while the partner was "online" meant a stale
     state could stick until the next Firebase event. */
  setInterval(updateStatusText, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateStatusText(); });

  function stopTyping() {
    clearTimeout(typingTimeout);
    if (isTyping && myTypingRef) {
      isTyping = false;
      myTypingRef.remove();
    }
  }

  function updateTypingUI() {
    const row = $('typingRow');
    const recRow = $('recRow');
    const list = $('messagesList');
    if (!row || !list) return;
    const near = list.scrollHeight - list.scrollTop - list.clientHeight < 90;
    /* While the other side records, the mic bubble replaces the dots instead
       of stacking two indicators on top of each other. */
    const showTyping = partnerTyping && !partnerRecording;
    if (row.classList.contains('show') !== showTyping) row.classList.toggle('show', showTyping);
    if (recRow && recRow.classList.contains('show') !== partnerRecording) recRow.classList.toggle('show', partnerRecording);
    if ((showTyping || partnerRecording) && near) list.scrollTop = list.scrollHeight;
  }

  function trackTyping() {
    myTypingRef = db.ref('typing/' + myName);
    myTypingRef.onDisconnect().remove();

    const input = $('chatInput');
    input.addEventListener('input', (e) => {
      if (e.target.value.trim() === '') { stopTyping(); return; }
      if (!isTyping) { isTyping = true; myTypingRef.set(true); }
      clearTimeout(typingTimeout);
      typingTimeout = setTimeout(stopTyping, 1500);
    });
    input.addEventListener('blur', stopTyping);

    db.ref('typing').on('value', (snap) => {
      const t = snap.val() || {};
      partnerTyping = Object.keys(t).some((u) => u !== myName && t[u] === true);
      updateTypingUI();
    });
    db.ref('recording').on('value', (snap) => {
      const t = snap.val() || {};
      partnerRecording = Object.keys(t).some((u) => u !== myName && t[u] === true);
      updateTypingUI();
    });
  }

  function extractYouTubeId(url) {
    url = String(url == null ? '' : url).trim();
    if (!url) return null;
    const m = url.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/))([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
    if (/^[A-Za-z0-9_-]{11}$/.test(url)) return url;
    return null;
  }

  function loadYouTubeApi() {
    if (window.YT && YT.Player) { ytApiReady = true; return; }
    if (document.getElementById('ytApiScript')) return;
    const tag = document.createElement('script');
    tag.id = 'ytApiScript';
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = () => { ytApiFailed = true; syncWatchUI(); };
    document.head.appendChild(tag);
  }
  window.onYouTubeIframeAPIReady = () => { ytApiReady = true; syncWatchUI(); };

  function destroyPlayer() {
    if (ytPlayer && ytPlayer.destroy) { try { ytPlayer.destroy(); } catch (e) {} }
    ytPlayer = null;
    ytPlayerReady = false;
    lastTick = null;
    stopTick();
    document.getElementById('ytWrap').innerHTML = '<div id="ytPlayer"></div>';
  }

  let tickTimer = 0;
  function startTick() { if (!tickTimer) tickTimer = setInterval(watchTick, 800); }
  function stopTick() { clearInterval(tickTimer); tickTimer = 0; }

  function ytIframeFallback(id) {
    const wrap = document.getElementById('ytWrap');
    if (!wrap) return;
    ytPlayer = null;
    ytPlayerReady = false;
    stopTick();
    wrap.innerHTML =
      '<iframe id="ytPlayer" src="https://www.youtube.com/embed/' + encodeURIComponent(id) +
      '?autoplay=1&playsinline=1&rel=0" title="YouTube video player" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>';
  }
  function createPlayer(id) {
    destroyPlayer();
    if (ytApiFailed || !window.YT || !YT.Player) { ytIframeFallback(id); return; }
    try {
      ytPlayer = new YT.Player('ytPlayer', {
        videoId: id,
        playerVars: { autoplay: 1, playsinline: 1, rel: 0 },
        events: { onReady: onPlayerReady, onStateChange: onPlayerStateChange }
      });
      startTick();
      /* If the API never reports ready (blocked/late script), swap in a plain
         iframe so the video still plays instead of stalling on a black box. */
      setTimeout(() => {
        if (loadedVideoId === id && !ytPlayerReady && ytPlayer && ytPlayer.playVideo) {
          try { ytPlayer.destroy(); } catch (e) {}
          ytIframeFallback(id);
        }
      }, 8000);
    } catch (e) {
      ytIframeFallback(id);
    }
  }

  let ambTimer = null, ambCv = null, ambCx = null, ambLast = '';
  let ambPoster = null, ambPosterId = '';

  function ambStop() {
    if (ambTimer) { clearInterval(ambTimer); ambTimer = null; }
  }

  function ambSync(on) {
    if (!on) {
      ambStop();
      if (ambLast) { ambLast = ''; document.documentElement.style.removeProperty('--amb-rgb'); }
      return;
    }
    if (ambTimer) return;
    ambTimer = setInterval(ambTick, 350);
    ambTick();
  }

  function ambTick() {
    if (document.hidden) return;
    const av = document.getElementById('ambLight');
    const sv = document.getElementById('screenVideo');
    let src = (av && av.videoWidth) ? av : ((sv && sv.videoWidth) ? sv : null);
    /* Cinema/YouTube has no <video> we can sample, so use the video poster.
       i.ytimg.com sends Access-Control-Allow-Origin: * so the canvas stays clean. */
    if (!src) {
      const yt = (watchState === 'open') ? extractYouTubeId(watchVideoUrl) : null;
      if (yt) {
        if (ambPosterId !== yt) {
          ambPosterId = yt;
          ambPoster = null;
          const im = new Image();
          im.crossOrigin = 'anonymous';
          im.onload = () => { if (ambPosterId === yt) ambPoster = im; };
          im.onerror = () => { if (ambPosterId === yt) ambPoster = null; };
          im.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(yt) + '/hqdefault.jpg';
        }
        if (ambPoster && ambPoster.complete && ambPoster.naturalWidth) src = ambPoster;
      } else if (ambPosterId) {
        ambPosterId = '';
        ambPoster = null;
      }
    }
    if (!src) return;
    if (!ambCv) {
      ambCv = document.createElement('canvas');
      ambCv.width = 24;
      ambCv.height = 14;
      ambCx = ambCv.getContext('2d', { willReadFrequently: true });
    }
    let d;
    try {
      ambCx.drawImage(src, 0, 0, 24, 14);
      d = ambCx.getImageData(0, 0, 24, 14).data;
    } catch (e) { ambStop(); return; }
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      const w = (lum < 14 || lum > 242) ? 0.2 : 1;
      r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w;
    }
    if (!n) return;
    r = r / n; g = g / n; b = b / n;
    const mx = Math.max(r, g, b) || 1;
    const k = Math.min(1.55, 186 / mx);
    r = Math.min(255, Math.round(r * k));
    g = Math.min(255, Math.round(g * k));
    b = Math.min(255, Math.round(b * k));
    const v = r + ',' + g + ',' + b;
    if (v !== ambLast) {
      ambLast = v;
      document.documentElement.style.setProperty('--amb-rgb', v);
    }
  }

  const VIEW_TXT = 'جارٍ الاتصال بالشاشة المشتركة…';
  let viewTimer = null, viewTicks = 0, viewTapShown = false;

  function isTouchIOS() {
    try { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); } catch (e) { return false; }
  }

  function isStandalone() {
    try { return (navigator.standalone === true) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches); } catch (e) { return false; }
  }

  /* The number the user asked to see stays "1"; APP_REV is the internal
     fingerprint the self-heal compares so a genuinely new build still forces
     a reload on devices that are parked on an old cached copy. */
  const APP_BUILD = 'r136';
  const APP_TAG = '1';
  const APP_REV = '2026-12-17-reel136';
  let diagLog = [], iosWarmed = false, mirrorRAF = 0, mirrorCanvas = null;
  let viewErr = '', lastSyncSig = '', viewWatch = null, viewAutoN = 0, viewAutoT = 0;

  function diagAdd(k, v) {
    try { diagLog.push(String(k) + '=' + String(v)); if (diagLog.length > 60) diagLog.shift(); } catch (e) {}
  }

  function diagPush(tag) {
    try {
      const v = document.getElementById('screenVideo');
      const box = document.getElementById('screenWrap');
      const amb = document.getElementById('ambLight');
      const data = {
        tag: String(tag || ''),
        at: Date.now(),
        build: APP_BUILD,
        ua: String(navigator.userAgent || '').slice(0, 220),
        sa: (function () { try { return navigator.standalone === true; } catch (e) { return null; } })(),
        dm: (function () { try { return window.matchMedia && window.matchMedia('(display-mode: standalone)').matches; } catch (e) { return null; } })(),
        ios: isTouchIOS(),
        role: String(myRole || ''),
        vis: String(document.visibilityState || ''),
        sharer: String((screenShare && screenShare.sharer) || ''),
        ws: String(watchState || ''),
        co: !!(document.getElementById('chatBox') && document.getElementById('chatBox').classList.contains('open')),
        iAmS: !!(screenShare && screenShare.sharer === myName),
        match: !!(document.getElementById('chatBox') && document.getElementById('chatBox').classList.contains('match')),
        vp: !!viewerPc,
        vsess: String(viewSession || ''),
        pc: viewerPc ? { ice: viewerPc.iceConnectionState, cs: viewerPc.connectionState, gs: viewerPc.iceGatheringState, ss: viewerPc.signalingState } : null,
        ambSrc: !!(amb && amb.srcObject),
        err: viewErr,
        vid: v ? {
          src: !!v.srcObject,
          trk: (v.srcObject && v.srcObject.getTracks) ? v.srcObject.getTracks().length : 0,
          pv: (v.srcObject && v.srcObject.getVideoTracks) ? v.srcObject.getVideoTracks().length : 0,
          paused: v.paused,
          muted: v.muted,
          w: v.videoWidth,
          h: v.videoHeight,
          rs: v.readyState,
          ns: v.networkState,
          verr: v.error ? (v.error.code + ':' + String(v.error.message || '')) : '',
          rect: (function () { try { const r = v.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); } catch (e) { return ''; } })(),
          css: (function () { try { const s = getComputedStyle(v); return s.display + '/' + s.visibility + '/' + s.opacity; } catch (e) { return ''; } })()
        } : null,
        box: box ? (function () { try { const r = box.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); } catch (e) { return ''; } })() : '',
        log: diagLog.join('; '),
        mm: (function () {
          try {
            return {
              on: MM.on,
              ready: MM.ready,
              f: MM.frames,
              fps: MM.fps,
              q: (MM.tracks ? MM.tracks.length : -1),
              ovt: MM.outVt ? MM.outVt.readyState : 'none',
              rd: MM.vid ? MM.vid.readyState : 0,
              delay: MM.sceneUntil > performance.now() ? 1 : 0,
              i: MM.inferMs,
              da: MM.detAvg,
              nm: Math.round((MM.nsfwScore || 0) * 1000),
              bf: MM.opts.blurFaces ? 1 : 0,
              bs: MM.opts.blockScenes ? 1 : 0,
              sen: MM.opts.sens,
              fo: MM.faceOk ? 1 : 0,
              go: MM.genderOk ? 1 : 0,
              no: MM.nsfwOk ? 1 : 0,
              ds: MM.det ? (MM.det.width + 'x' + MM.det.height) : '',
              ss: (function () { try { const t = (screenStream && screenStream.getVideoTracks) ? screenStream.getVideoTracks()[0] : null; const s = (t && t.getSettings) ? t.getSettings() : {}; return (s.frameRate || '') + '/' + (s.displaySurface || ''); } catch (e) { return ''; } })()
            };
          } catch (e) { return null; }
        })()
      };
      db.ref('watch_together/diag/' + (myRole || 'X') + '/last').set(data);
      db.ref('watch_together/diag/' + (myRole || 'X') + '/snaps').push(data);
    } catch (e) {}
  }

  function iosWarm() {
    if (iosWarmed) return;
    if (!(isTouchIOS() && isStandalone())) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { diagAdd('warm', 'no-gum'); return; }
    iosWarmed = true;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      try { s.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
      diagAdd('warm', 'ok');
      diagPush('warm-ok');
    }).catch(function (e) {
      iosWarmed = false;
      diagAdd('warm', 'fail:' + (e && e.name));
      diagPush('warm-fail');
    });
  }

  function mirrorOn() {
    const v = document.getElementById('screenVideo');
    const wrap = document.getElementById('screenWrap');
    if (!v || !wrap) return;
    if (!mirrorCanvas) {
      mirrorCanvas = document.createElement('canvas');
      mirrorCanvas.id = 'screenCanvas';
      wrap.appendChild(mirrorCanvas);
    }
    if (mirrorRAF) return;
    const tick = function () {
      mirrorRAF = requestAnimationFrame(tick);
      const c = mirrorCanvas.getContext('2d');
      if (!c) return;
      const r = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cw = Math.max(2, Math.round(r.width * dpr));
      const ch = Math.max(2, Math.round(r.height * dpr));
      if (mirrorCanvas.width !== cw) mirrorCanvas.width = cw;
      if (mirrorCanvas.height !== ch) mirrorCanvas.height = ch;
      c.imageSmoothingEnabled = true;
      try { c.imageSmoothingQuality = 'high'; } catch (e) {}
      c.fillStyle = '#000';
      c.fillRect(0, 0, cw, ch);
      if (!v.videoWidth || !v.videoHeight) return;
      const s = Math.min(cw / v.videoWidth, ch / v.videoHeight);
      const dw = v.videoWidth * s, dh = v.videoHeight * s;
      try { c.drawImage(v, (cw - dw) / 2, (ch - dh) / 2, dw, dh); } catch (e) {}
    };
    tick();
  }

  function mirrorOff() {
    if (mirrorRAF) { cancelAnimationFrame(mirrorRAF); mirrorRAF = 0; }
    const m = document.getElementById('screenCanvas');
    if (m) m.remove();
    mirrorCanvas = null;
  }

  function viewDiagBind() {
    const v = document.getElementById('screenVideo');
    if (!v || v.dataset.dg) return;
    v.dataset.dg = '1';
    ['loadedmetadata', 'loadeddata', 'canplay', 'playing', 'suspend', 'stalled', 'waiting', 'error', 'abort', 'emptied'].forEach(function (n) {
      v.addEventListener(n, function () {
        diagAdd(n, v.videoWidth + 'x' + v.videoHeight);
        if (n === 'playing' || n === 'canplay' || n === 'stalled' || n === 'error') diagPush('ev:' + n);
      });
    });
  }

  var appHealAt = 0, lastHealAt = 0;
  try { lastHealAt = +sessionStorage.getItem('maramm-heal-at') || 0; } catch (e) {}

  /* Fast reload when the server has a newer build. The cache-busting query
     already bypasses both the service worker (documents use cache:'reload')
     and the HTTP cache. Wiping every cache here only made the first open show
     a long blank screen while everything was downloaded again. */
  function hardReload() {
    try { sessionStorage.setItem('maramm-heal-at', String(Date.now())); } catch (e) {}
    location.replace(location.pathname + '?v=' + Date.now());
  }

  /* Manual "تحديث" button in the settings: clears the offline cache, asks the
     service worker to check for a new version and then reloads with a
     cache-busting URL. The SW registration itself is left alone so push
     notifications keep working. */
  window.forceAppUpdate = function () {
    var go = function () { location.replace(location.pathname + '?fresh=' + Date.now()); };
    try {
      var jobs = [];
      if (window.caches && caches.keys) {
        jobs.push(caches.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) { return caches.delete(k); }));
        }));
      }
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
        jobs.push(navigator.serviceWorker.getRegistration().then(function (r) { return r && r.update(); }));
      }
      Promise.all(jobs).catch(function () {}).then(go);
    } catch (e) { go(); }
  };

  function appSelfHeal() {
    try {
      var now = Date.now();
      if (now - appHealAt < 300000) return;
      appHealAt = now;
      var fq = /[?&](?:fresh|v)=(\d+)/.exec(location.search || '');
      if (fq && now - (+fq[1] || 0) < 600000) return;
      fetch('index.html?bust=' + now, { cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (h) {
        /* r103: after the file split the slim index carries only the
           APP_BUILD comment (APP_REV lives in the app script) — accept
           either fingerprint so update detection keeps working. */
        const m = h.match(/APP_REV\s*=\s*'([^']+)'/) || h.match(/APP_BUILD\s*=\s*'([^']+)'/);
        const mine = /APP_REV/.test((h.match(/APP_REV\s*=\s*'([^']+)'/) || [])[0] || '') ? APP_REV : APP_BUILD;
        /* Do not reload again right after a reload: if a middlebox keeps
           serving the old HTML this would become an endless loop. Never
           yank the page mid-game/stream either — the next foreground check
           applies the update once the session has ended. */
        const inSession = !!document.querySelector('#gameScreen.open, #drawScreen.open, #unoScreen.open, #lgScreen.open');
        if (!inSession && m && m[1] !== mine && Date.now() - lastHealAt > 600000) {
          var doneKey = 'maramm-healed-to';
          var already = '';
          try { already = sessionStorage.getItem(doneKey) || ''; } catch (e) {}
          if (already !== m[1]) {
            try { sessionStorage.setItem(doneKey, m[1]); } catch (e) {}
            hardReload();
          }
        }
      }).catch(function () {});
    } catch (e) {}
  }
  appSelfHeal();
  /* iOS keeps an installed app in memory for days: check again every time it
     comes back to the foreground, otherwise a new build never gets picked up. */
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) appSelfHeal();
  });
  viewDiagBind();
  if (document.getElementById('verTag')) document.getElementById('verTag').textContent = 'النسخة 1 · الطرف ' + (myRole || '-');
  setTimeout(function () { diagAdd('boot', myRole || '-'); diagPush('boot'); }, 4000);

  function viewOk() {
    if (viewTimer) { clearInterval(viewTimer); viewTimer = null; }
    viewAutoN = 0;
    if (viewAutoT) { clearTimeout(viewAutoT); viewAutoT = 0; }
    const m = document.getElementById('screenMsg');
    if (m) m.style.display = 'none';
    if (isTouchIOS()) mirrorOn();
    diagPush('ok');
  }

  function viewReset() {
    if (viewTimer) { clearInterval(viewTimer); viewTimer = null; }
    const m = document.getElementById('screenMsg');
    if (!m) return;
    m.textContent = VIEW_TXT;
    m.style.display = 'flex';
    m.style.removeProperty('pointer-events');
    viewTapShown = false;
  }

  function viewTapOn() {
    const m = document.getElementById('screenMsg');
    if (!m || viewTapShown) return;
    viewTapShown = true;
    m.innerHTML = '<button class="sm-tap" type="button" data-act="viewTapPlay"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6c0 .9 1 1.5 1.8 1L20 13c.7-.5.7-1.5 0-2L9.8 4.2C9 3.7 8 4.3 8 5.2z"/></svg><span>اضغط لتشغيل الشاشة</span></button>';
    m.style.display = 'flex';
  }

  function viewTapPlay() {
    const v = document.getElementById('screenVideo');
    const m = document.getElementById('screenMsg');
    if (!v) return;
    viewTapShown = false;
    iosWarm();
    if (isTouchIOS()) mirrorOn();
    diagAdd('tap', v.videoWidth + 'x' + v.videoHeight);
    diagPush('tap');
    if (m) { m.textContent = VIEW_TXT; m.style.display = 'flex'; }
    v.muted = true;
    try { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (e) {}
    setTimeout(() => { if (v.videoWidth) viewOk(); }, 900);
  }

  function viewFail() {
    if (viewTimer) { clearInterval(viewTimer); viewTimer = null; }
    const m = document.getElementById('screenMsg');
    if (!m) return;
    const v = document.getElementById('screenVideo');
    const st = (viewerPc && viewerPc.iceConnectionState) ? viewerPc.iceConnectionState : '-';
    const frame = (v && v.videoWidth) ? (v.videoWidth + 'x' + v.videoHeight) : 'ما وصلت';
    const tap = (v && v.srcObject) ? '<button type="button" data-act="viewTapPlay">شغّل الشاشة</button>' : '';
    const hint = isStandalone() ? '<span class="dg">' + (document.getElementById('screenCanvas') ? 'canvas' : 'video') + '</span>' : '';
    m.innerHTML = '<div class="sm-bad"><b>ما وصلت صورة الشاشة</b><span class="dg">' + st + ' | ' + frame + '</span><span>خلّي الجهازين على نفس شبكة الواي فاي</span>' + hint + tap + '<button type="button" data-act="retryView">إعادة المحاولة</button></div>';
    m.style.display = 'flex';
    diagPush('fail');
    if (viewAutoN < 1 && !viewAutoT) {
      viewAutoN++;
      viewAutoT = setTimeout(() => { viewAutoT = 0; try { retryView(); } catch (e) {} }, 2600);
    }
  }

  function retryView() {
    if (viewAutoT) { clearTimeout(viewAutoT); viewAutoT = 0; }
    try { stopViewing(); } catch (e) {}
    viewSession = '';
    viewReset();
    syncWatchUI();
  }

  function viewGuard() {
    if (viewTimer) { clearInterval(viewTimer); viewTimer = null; }
    viewTicks = 0;
    viewTimer = setInterval(() => {
      viewTicks++;
      const v = document.getElementById('screenVideo');
      if (!v) return;
      if (v.videoWidth) { viewOk(); return; }
      if (v.srcObject && v.paused) v.play().catch(() => {});
      const a = document.getElementById('ambLight');
      if (a && a.srcObject && a.paused) a.play().catch(() => {});
      if (isTouchIOS()) mirrorOn();
      if (v.srcObject && viewTicks >= 2 && viewTicks < 9) viewTapOn();
      if (viewTicks === 1 || viewTicks === 5 || viewTicks === 9) diagPush('t' + viewTicks);
      if (viewTicks >= 9) viewFail();
    }, 2000);
  }

  /* r127 broadcast fit: size #screenWrap to the real stream aspect at the
     largest size inside the stage (no crop, no stretch — minimal bars).
     Called from syncWatchUI, loadedmetadata, resize and rotation. */
  function fitScreenWrap() {
    try {
      const wr = document.getElementById('screenWrap'), v = document.getElementById('screenVideo'), sec = document.getElementById('watchSection'), box = document.getElementById('chatBox');
      if (!wr || !v || !sec || !box) return;
      if (!box.classList.contains('stage-on') && !box.classList.contains('cinema') && !box.classList.contains('match')) return;
      /* r128: match mode is contained by CSS (absolute fill + contain) —
         clear any fitted px so it can never fight the stage box. */
      if (box.classList.contains('match')) { wr.style.removeProperty('width'); wr.style.removeProperty('height'); return; }
      const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
      const headPx = parseFloat(getComputedStyle(box).getPropertyValue('--watch-head')) || 72;
      let availW, availH;
      if (box.classList.contains('match')) {
        const vvH = (window.visualViewport && visualViewport.height) || innerHeight;
        const vvW = (window.visualViewport && visualViewport.width) || innerWidth;
        availW = Math.min(sec.clientWidth, vvW);
        availH = Math.max(140, Math.min(sec.clientHeight, vvH) - headPx);
      } else {
        availW = sec.clientWidth || innerWidth;
        availH = Math.max(160, innerHeight - headPx);
      }
      if (!availW || !availH) return;
      const scale = Math.min(availW / vw, availH / vh);
      /* !important inline: the r100 block's height calc is !important too and
         would otherwise override the fitted px height (measured: 421px fit
         forced back to 628px section height, cropping the bottom). */
      wr.style.setProperty('width', Math.max(2, Math.round(vw * scale)) + 'px', 'important');
      wr.style.setProperty('height', Math.max(2, Math.round(vh * scale)) + 'px', 'important');
    } catch (e) {}
  }
  window.addEventListener('resize', fitScreenWrap, { passive: true });
  window.addEventListener('orientationchange', fitScreenWrap, { passive: true });
  if (window.visualViewport) visualViewport.addEventListener('resize', fitScreenWrap, { passive: true });
  const svFit = document.getElementById('screenVideo');
  if (svFit) svFit.addEventListener('loadedmetadata', fitScreenWrap);

  function syncWatchUI() {
    const section = document.getElementById('watchSection');
    const chatOpen = document.getElementById('chatBox').classList.contains('open');
    const show = watchState === 'open';
    section.classList.toggle('open', show);
    document.getElementById('cinemaBtn').classList.toggle('active', show);

    const screenOn = !!(screenShare && (screenShare.sharer || screenShare.sharerDev));
    const iAmSharer = screenOn && !!(screenShare.sharerDev ? screenShare.sharerDev === myDevId : screenShare.sharer === myName);
    const matchMode = !!(show && screenOn && screenShare.mode === 'match');
    const seeStage = !!(show && screenOn);
    const box = document.getElementById('chatBox');
    box.classList.toggle('match', matchMode);
    box.classList.toggle('cinema', !!(show && !matchMode));
    /* Stream controls are tied to a real stream, never to YouTube mode. */
    box.classList.toggle('stage-on', seeStage);
    if (!seeStage) paintStreamFsButton(false);
    stageIdPaint();
    const syncSig = [watchState, screenOn ? 1 : 0, iAmSharer ? 1 : 0, matchMode ? 1 : 0, seeStage ? 1 : 0, chatOpen ? 1 : 0].join('');
    if (syncSig !== lastSyncSig) { lastSyncSig = syncSig; diagPush('sync'); }
    document.getElementById('ytWrap').style.display = screenOn ? 'none' : '';
    document.getElementById('screenBar').style.display = 'none';
    document.getElementById('screenWrap').style.display = seeStage ? 'flex' : 'none';
    if (seeStage) requestAnimationFrame(fitScreenWrap);
    const mmb = document.getElementById('mmBadge');
    if (mmb) mmb.hidden = !(screenOn && screenShare.mode === 'movie');
    const ambEl = document.getElementById('ambLight');
    const stageVideo = document.getElementById('screenVideo');
    const staleShare = !!(screenOn && screenShare.beat && ((Date.now() + (serverOffset || 0)) - (Number(screenShare.beat) || 0) > 90000));
    if (show && chatOpen && screenOn && !iAmSharer && !staleShare) startViewing(screenShare.session, screenShare.channel);
    else stopViewing();
    if (iAmSharer) {
      const sm = document.getElementById('screenMsg');
      if (sm) sm.style.display = 'none';
      const selfStream = (screenShare.mode === 'movie' && MM.on && MM.out) ? MM.out : screenStream;
      if (selfStream) {
        stageVideo.muted = true;
        if (stageVideo.srcObject !== selfStream) stageVideo.srcObject = selfStream;
        if (stageVideo.paused) stageVideo.play().catch(() => {});
        if (ambEl && ambEl.srcObject !== selfStream) ambEl.srcObject = selfStream;
        if (ambEl && ambEl.paused) ambEl.play().catch(() => {});
      } else if (stageVideo.srcObject) {
        stageVideo.srcObject = null;
        stageVideo.muted = false;
        if (ambEl) ambEl.srcObject = null;
      }
    } else if (!matchMode && ambEl && ambEl.srcObject && !viewerPc) {
      ambEl.srcObject = null;
    }
    ambSync(show && chatOpen);
    applyStreamMute();
    if (iAmSharer && stageVideo) stageVideo.muted = true;

    const active = !screenOn && show && chatOpen;
    const id = active ? extractYouTubeId(watchVideoUrl) : null;
    const ig = (active && !id) ? extractInstagram(watchVideoUrl) : null;
    if (id) {
      if (loadedVideoId !== id) {
        if (!ytApiReady && !ytApiFailed) { loadYouTubeApi(); return; }
        loadedVideoId = id;
        createPlayer(id);
      }
    } else if (ig) {
      const key = 'ig:' + ig.t + ig.id;
      if (loadedVideoId !== key) {
        loadedVideoId = key;
        destroyPlayer();
        const page = 'https://www.instagram.com/' + ig.t + '/' + ig.id + '/';
        $('ytWrap').innerHTML = '<div class="ig-frame">' +
          '<iframe id="ytPlayer" class="ig" src="https://www.instagram.com/' + ig.t + '/' + ig.id + '/embed/?autoplay=1" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowfullscreen scrolling="no" referrerpolicy="no-referrer-when-downgrade"></iframe>' +
          '<a class="ig-open" href="' + page + '" target="_blank" rel="noopener">' +
          '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.8"/><circle cx="17.2" cy="6.8" r="1.2" fill="currentColor"/></svg>' +
          'ما اشتغل الريل؟ افتحو على إنستغرام</a></div>';
      }
    } else if (loadedVideoId) {
      loadedVideoId = '';
      destroyPlayer();
    }
  }

  let syncInterval = 0, syncTimeout = 0, lastPublishAt = 0;
  function onPlayerReady() {
    ytPlayerReady = true;
    lastTick = null;
    if (watchControl) {
      const c = watchControl;
      setTimeout(() => { if (ytPlayerReady) applyRemoteControl(c); }, 150);
      setTimeout(() => nudgeSync(), 1400);
    }
  }

  function onPlayerStateChange(e) {
    if (Date.now() < suppressUntil) return;
    if (e.data === 1 || e.data === 2 || e.data === 0) publishControl();
  }

  function publishControl() {
    if (!ytPlayer || !ytPlayerReady) return;
    const st = ytPlayer.getPlayerState();
    if (st !== 1 && st !== 2 && st !== 0) return;
    const now = Date.now();
    if (now - lastPublishAt < 150) return;
    lastPublishAt = now;
    db.ref('watch_together/control').set({
      playing: st === 1,
      time: st === 0 ? (ytPlayer.getDuration ? ytPlayer.getDuration() : ytPlayer.getCurrentTime()) : ytPlayer.getCurrentTime(),
      by: myName,
      at: firebase.database.ServerValue.TIMESTAMP
    });
  }

  function controlTarget(c) {
    let target = Number(c && c.time) || 0;
    if (c && c.playing && c.at) target += Math.max(0, (Date.now() + (serverOffset || 0) - Number(c.at)) / 1000);
    return Math.max(0, target);
  }

  /* Apply a control coming from the partner. If the player is not ready yet we
     keep retrying instead of silently dropping it (that was the "stuck until I
     press it myself" bug). */
  function applyRemoteControl(c) {
    if (!c) return;
    watchControl = c;
    if (!ytPlayer || !ytPlayerReady) {
      if (!syncInterval) {
        let n = 0;
        syncInterval = setInterval(() => {
          if (++n > 16) { clearInterval(syncInterval); syncInterval = 0; return; }
          if (!ytPlayer || !ytPlayerReady) return;
          clearInterval(syncInterval); syncInterval = 0;
          applyRemoteControl(watchControl);
        }, 500);
      }
      return;
    }
    const target = controlTarget(c);
    suppressUntil = Date.now() + 1800;
    try {
      const st = ytPlayer.getPlayerState();
      const cur = ytPlayer.getCurrentTime();
      const thNow = c.playing ? 0.45 : 0.35;
      if (Math.abs(cur - target) > thNow || st === -1 || st === 5) { ytPlayer.seekTo(target, true); try { if (ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(1); } catch (e2) {} }
      if (c.playing) {
        if (st !== 1 && st !== 3) ytPlayer.playVideo();
      } else if (st !== 2 && st !== 3) {
        ytPlayer.pauseVideo();
      }
    } catch (e) {}
    lastTick = null;
    clearTimeout(syncTimeout);
    syncTimeout = setTimeout(() => nudgeSync(), 1600);
  }

  /* Mobile browsers often block unmuted autoplay until the user touches the
     page. Retry on the next tap anywhere so the partner never has to hunt for
     the video controls. */
  function nudgeSync() {
    if (!ytPlayer || !ytPlayerReady || !watchControl) return;
    if (watchControl.by === myName) return;
    try {
      const st = ytPlayer.getPlayerState();
      if (watchControl.playing && st !== 1 && st !== 3) applyRemoteControl(watchControl);
      else if (!watchControl.playing && st === 1) ytPlayer.pauseVideo();
    } catch (e) {}
  }
  document.addEventListener('pointerdown', nudgeSync, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(nudgeSync, 500); });

  function watchTick() {
    if (!ytPlayer || !ytPlayerReady) return;
    let t, st;
    try { t = ytPlayer.getCurrentTime(); st = ytPlayer.getPlayerState(); } catch (e) { return; }
    const nowMs = Date.now();
    const remote = watchControl && watchControl.by !== myName ? watchControl : null;
    if (st !== 1) { try { if (ytPlayer.getPlaybackRate && ytPlayer.getPlaybackRate() !== 1) ytPlayer.setPlaybackRate(1); } catch (e) {} }
    // Continuous drift correction: hard seek only past 1.2s, gentle rate
    // nudge between 0.18s and 1.2s so sync stays tight without seek jumps.
    if (remote && remote.playing && st === 1 && nowMs >= suppressUntil) {
      const target = controlTarget(remote);
      const drift = target - t;
      if (Math.abs(drift) > 1.2) {
        suppressUntil = nowMs + 1800;
        try { ytPlayer.seekTo(target, true); if (ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(1); } catch (e) {}
      } else if (Math.abs(drift) > 0.18) {
        try {
          const want = Math.max(0.94, Math.min(1.06, 1 + drift * 0.1));
          const rates = (ytPlayer.getAvailablePlaybackRates && ytPlayer.getAvailablePlaybackRates()) || [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
          let best = 1, bd = 9;
          rates.forEach((r) => { const dd = Math.abs(r - want); if (dd < bd) { bd = dd; best = r; } });
          if (ytPlayer.getPlaybackRate && ytPlayer.setPlaybackRate && ytPlayer.getPlaybackRate() !== best) ytPlayer.setPlaybackRate(best);
        } catch (e) {}
      } else {
        try { if (ytPlayer.getPlaybackRate && ytPlayer.getPlaybackRate() !== 1) ytPlayer.setPlaybackRate(1); } catch (e) {}
      }
    } else if (remote && !remote.playing && st === 1 && nowMs >= suppressUntil) {
      suppressUntil = nowMs + 1200;
      try { if (ytPlayer.setPlaybackRate) ytPlayer.setPlaybackRate(1); ytPlayer.pauseVideo(); } catch (e) {}
    } else if (lastTick && nowMs >= suppressUntil && (st === 1 || st === 2)) {
      // Only the active side publishes; heartbeat every 2s while playing so
      // the follower's extrapolation never goes stale between events.
      if (!remote) {
        if (st === 1 && nowMs - lastPublishAt > 2000) publishControl();
        else {
          const expected = lastTick.t + (lastTick.playing ? (nowMs - lastTick.at) / 1000 : 0);
          if (Math.abs(t - expected) > 2.2) publishControl();
        }
      }
    }
    lastTick = { t: t, at: nowMs, playing: st === 1 };
  }

  function setWatchState(open) {
    if (!open && screenStream) stopScreenShare();
    const upd = { state: open ? 'open' : 'closed' };
    if (!open && ytPlayer && ytPlayerReady) {
      upd.control = { playing: false, time: ytPlayer.getCurrentTime(), by: myName, at: firebase.database.ServerValue.TIMESTAMP };
    }
    db.ref('watch_together').update(upd);
  }

  function closeWatch() { setWatchState(false); }
  function hideWatchChat() {
    const box = $('chatBox');
    if (!box) return;
    box.classList.add('chat-hidden');
    box.classList.remove('sliding');
  }
  function showWatchChat() {
    const box = $('chatBox');
    if (!box) return;
    box.classList.remove('chat-hidden');
  }
  /* True while any real video is actively playing: a chat video message, a
     link-card embed, or the shared screen on the stage. Swipe-to-close uses
     this so a right swipe can never tear the chat down and kill the video
     mid-watch; the user closes it explicitly with the X instead. */
  function videoActiveNow() {
    try {
      const sv = document.getElementById('screenVideo');
      if (sv && !sv.paused && !sv.ended && sv.readyState >= 2) return true;
      /* YouTube in watch mode is a video too, even though it lives in an
         iframe and never touches the <video> list below. */
      if (watchState === 'open' && ytPlayer && ytPlayerReady && ytPlayer.getPlayerState &&
          ytPlayer.getPlayerState() === 1) return true;
      const vids = document.querySelectorAll('#chatBox .chat-video video, #chatBox .lc-embed video');
      for (let i = 0; i < vids.length; i++) {
        const v = vids[i];
        if (v && !v.paused && !v.ended && v.readyState >= 2 && v.currentTime > 0) return true;
      }
    } catch (e) {}
    return false;
  }
  /* Stop whatever is playing without ending the watch session. Used when the
     user swipes to leave while a video is running: the video stops, but the
     viewing mode itself is left open. */
  function stopPlaybackKeepMode() {
    try {
      const media = document.querySelectorAll('#chatBox video, #chatBox audio');
      for (let i = 0; i < media.length; i++) {
        try { media[i].pause(); } catch (e) {}
      }
    } catch (e) {}
    try {
      if (ytPlayer && ytPlayerReady && ytPlayer.pauseVideo) {
        let wasPlaying = false;
        try { wasPlaying = !!(ytPlayer.getPlayerState && ytPlayer.getPlayerState() === 1); } catch (e) {}
        ytPlayer.pauseVideo();
        /* Pause for both sides, otherwise the partner's "playing" control
           would immediately resume it. Watch mode itself stays open. */
        if (wasPlaying && watchState === 'open') {
          db.ref('watch_together/control').set({
            playing: false,
            time: ytPlayer.getCurrentTime(),
            by: myName,
            at: firebase.database.ServerValue.TIMESTAMP
          });
        }
      }
    } catch (e) {}
    try { const mAudio = document.getElementById('musAudio'); if (mAudio && !mAudio.paused) mAudio.pause(); } catch (e) {}
    if (screenStream) {
      /* We own the stream: stop sharing for both sides. Watch mode stays open. */
      try { stopScreenShare(); } catch (e) {}
    }
    /* A viewer keeps the peer connection, so the remote beat cannot restart
       the video behind the swipe; the paused element simply stays paused. */
  }
  /* Website installs (Android/desktop) can really close their own window.
     iOS home-screen web apps cannot; the native iOS shell gets a bridge
     message instead, and only if all of that is refused do we show a clean
     dark exit screen so the swipe never drops back on the health page. */
  let __exitScreenArmed = false;
  function showAppExitScreen() {
    if (!__exitScreenArmed) {
      __exitScreenArmed = true;
      /* iOS keeps the web app alive in the background. Reload when it comes
         back so reopening it behaves like a fresh app launch on the health
         page instead of restoring a stale chat. */
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          try { location.reload(); } catch (e) {}
        }
      });
    }
    let d = document.getElementById('appExitScreen');
    if (d) return;
    d = document.createElement('div');
    d.id = 'appExitScreen';
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-label', 'تم إغلاق التطبيق');
    d.innerHTML = '<div style="width:64px;height:64px;border-radius:50%;background:rgba(255,255,255,.06);display:grid;place-items:center;margin-bottom:6px;">' +
      '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><path d="M12 3v9" stroke="#ff8ab0" stroke-width="1.9" stroke-linecap="round"/><path d="M6.6 6.9a8 8 0 1 0 10.8 0" stroke="#ff8ab0" stroke-width="1.9" stroke-linecap="round"/></svg></div>' +
      '<div style="font-size:17px;font-weight:800;color:#fff;">تم إغلاق التطبيق</div>' +
      '<button type="button" id="appExitBack" style="margin-top:8px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#ffd7e3;font-family:inherit;font-size:14px;font-weight:700;padding:11px 22px;border-radius:999px;">فتح التطبيق من جديد</button>';
    d.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0d0f14;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;direction:rtl;';
    document.body.appendChild(d);
    const back = document.getElementById('appExitBack');
    if (back) back.addEventListener('click', function () { try { location.reload(); } catch (e) {} });
  }
  function exitWholeApp() {
    try { document.activeElement && document.activeElement.blur(); } catch (e) {}
    try {
      if (window.__marammNative && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.marammNative) {
        window.webkit.messageHandlers.marammNative.postMessage({ action: 'exit' });
        return;
      }
    } catch (e) {}
    try { window.close(); } catch (e) {}
    if (!isStandalone() && history.length > 1) {
      /* A normal browser tab: step back to the page the user came from. */
      setTimeout(function () {
        try { if (!document.hidden) history.back(); } catch (e) {}
      }, 60);
      return;
    }
    /* Android/desktop installs close above. iOS home-screen apps refuse, so
       show the closed screen at once instead of flashing the health page. */
    try { showAppExitScreen(); } catch (e) {}
  }
  /* In any viewing mode a right swipe on the chat/stage leaves the whole app.
     If a video is running, the swipe only stops that video and keeps the
     viewing mode open (the next swipe then exits normally). */
  function exitViewingToProgram() {
    const box = $('chatBox');
    if (!box) return;
    const hadVideo = videoActiveNow();
    box.classList.remove('chat-hidden', 'sliding', 'swipe-ready');
    box.style.transform = '';
    if (hadVideo) {
      try { stopPlaybackKeepMode(); } catch (e) {}
      return;
    }
    try { if (screenStream) stopScreenShare(); } catch (e) {}
    try { if (watchState === 'open') closeWatch(); } catch (e) {}
    /* Land on the health page if the app is ever resumed instead of closed. */
    try { if (box.classList.contains('open')) toggleChat(); } catch (e) {}
    exitWholeApp();
  }
  (function () {
    const box = $('chatBox');
    if (!box) return;
    let sx = 0, sy = 0, dx = 0, on = false, lastX = 0, dirLock = '';
    const fadeEls = () => { const a = []; const l = $('messagesList'), c = $('chatComposer'); if (l) a.push(l); if (c) a.push(c); return a; };
    const panelW = () => { const m = $('messagesList'); return (m && m.getBoundingClientRect().width) || 220; };
    const clearDrag = () => {
      on = false; dx = 0; dirLock = '';
      box.style.transform = '';
      box.classList.remove('sliding', 'swipe-ready');
      fadeEls().forEach((el) => { el.style.opacity = ''; el.style.transition = ''; });
    };
    const inPanel = (t) => {
      if (!t) return false;
      if (t.closest('#viewEdge')) return true;
      if (t.closest('input, textarea, button, a, iframe, video, .chat-msg, .chat-media, .chat-audio, audio, #stageClose, #watchClose, #stageChatX, #attachBtn, #chatSend, #micBtn, #chatCallout, #pinBar, #scrollDownBtn')) return false;
      if (box.classList.contains('cinema')) return true;
      if (box.classList.contains('chat-hidden')) return true;
      const stage = $('watchSection');
      if (stage && stage.contains(t)) return false;
      if (t.closest('#chatHeader')) return false;
      return true;
    };
    const start = (x, y, t) => {
      /* Swipe-to-exit now works in every chat, not just viewing modes. */
      if (!box.classList.contains('open')) return;
      if (on) return; /* pointer + touch can both fire for one finger */
      if (!inPanel(t)) return;
      /* Swipe-to-exit only from the screen's left edge, and never from a game surface. */
      if (x > 28) return;
      if (t && t.closest && t.closest('#unoScreen, #gameScreen, #drawScreen, #lgScreen')) return;
      sx = x; sy = y; dx = 0; lastX = x; on = true; dirLock = '';
      box.classList.add('swipe-ready');
    };
    const move = (x, y, ev) => {
      if (!on) return;
      const mx = x - sx, my = y - sy;
      if (!dirLock) {
        if (Math.abs(mx) < 12 && Math.abs(my) < 12) return;
        /* Require a clearly horizontal gesture. A slightly crooked vertical
           scroll must never drag the whole page sideways. */
        dirLock = (mx > 0 && Math.abs(mx) > Math.abs(my) * 1.5 + 10) ? 'x' : 'y';
        if (dirLock === 'y') { clearDrag(); return; }
        box.classList.add('sliding');
      }
      if (dirLock !== 'x') return;
      if (ev && ev.cancelable) ev.preventDefault();
      lastX = x;
      /* Track the gesture without dragging the whole page: the shell stays
         put (no rubber-band wateriness); exit still fires past the threshold. */
      dx = Math.max(0, mx);
    };
    const finish = () => {
      if (!on) return;
      const pw = panelW();
      const go = dx > Math.max(52, Math.min(80, pw * 0.18));
      clearDrag();
      if (go) exitViewingToProgram();
    };
    box.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; start(e.clientX, e.clientY, e.target); });
    box.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') return; move(e.clientX, e.clientY, e); });
    box.addEventListener('pointerup', finish);
    box.addEventListener('pointercancel', finish);
    box.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return;
      start(e.touches[0].clientX, e.touches[0].clientY, e.target);
    }, { passive: true });
    box.addEventListener('touchmove', (e) => {
      if (!on || e.touches.length !== 1) return;
      move(e.touches[0].clientX, e.touches[0].clientY, e);
    }, { passive: false });
    box.addEventListener('touchend', finish);
    box.addEventListener('touchcancel', finish);
    box.addEventListener('mouseleave', finish);
  })();

  function extractInstagram(url) {
    const m = String(url || '').match(/instagram\.com\/(?:share\/)?(reels?|p|tv)\/([A-Za-z0-9_-]+)/i);
    return m ? { t: /^reel/i.test(m[1]) ? 'reel' : m[1].toLowerCase(), id: m[2] } : null;
  }

  function playWatchVideo(rawUrl) {
    const url = String(rawUrl || '').trim();
    const id = extractYouTubeId(url);
    if (!id && !extractInstagram(url)) return false;
    if (screenShare && screenShare.sharer) {
      if (screenShare.sharer !== myName) { alert('الطرف الثاني يشارك شاشته حالياً، اطلب منه يوقف المشاركة أولاً.'); return false; }
      stopScreenShare();
    }
    if (id && ytPlayer && ytPlayerReady && loadedVideoId === id) {
      suppressUntil = Date.now() + 1500;
      ytPlayer.seekTo(0, true);
      ytPlayer.playVideo();
    }
    db.ref('watch_together').update({
      video: url,
      state: 'open',
      control: { playing: true, time: 0, by: myName, at: firebase.database.ServerValue.TIMESTAMP }
    });
    return true;
  }

  function openCinemaModal() {
    $('cmUrlBox').hidden = true;
    $('cmUrl').value = '';
    $('cmUrl').placeholder = 'الصق الرابط هنا';
    $('cmUrl').classList.remove('bad');
    $('cmEnd').hidden = watchState !== 'open';
    $('cinemaModal').classList.add('open');
  }
  function closeCinemaModal() { smoothClose('cinemaModal'); }
  $('cinemaModal').addEventListener('click', (e) => { if (e.target === $('cinemaModal')) closeCinemaModal(); });
  $('cmVideo').addEventListener('click', () => { $('cmUrlBox').hidden = false; });
  $('cmPaste').addEventListener('click', async () => {
    const field = $('cmUrl');
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('clipboard unavailable');
      const text = String(await navigator.clipboard.readText() || '').trim();
      if (!text) { chatToast('الحافظة فاضية، انسخ الرابط أولاً.'); return; }
      field.value = text;
      field.classList.remove('bad');
      field.placeholder = 'الصق الرابط هنا';
    } catch (e) {
      chatToast('تعذّر الوصول للحافظة. اضغط مطولاً على الحقل للصق.');
    }
  });
  $('cmGo').addEventListener('click', () => {
    if (playWatchVideo($('cmUrl').value)) closeCinemaModal();
    else {
      $('cmUrl').classList.add('bad');
      $('cmUrl').placeholder = 'رابط غير صالح (يوتيوب / إنستغرام / شورتس)';
      $('cmUrl').value = '';
    }
  });
  $('cmUrl').addEventListener('keypress', (e) => { if (e.key === 'Enter') $('cmGo').click(); });
  $('cmUrl').addEventListener('input', () => $('cmUrl').classList.remove('bad'));
  $('cmScreen').addEventListener('click', () => { closeCinemaModal(); startScreenShare('screen'); });
  $('cmMatch').addEventListener('click', () => { closeCinemaModal(); startScreenShare('match'); });
  $('cmMovie').addEventListener('click', () => { closeCinemaModal(); startScreenShare('movie'); });
  $('cmEnd').addEventListener('click', () => { closeCinemaModal(); setWatchState(false); });

  function addIce(pc, cand) {
    if (!cand) return;
    if (pc.remoteDescription) pc.addIceCandidate(cand).catch(() => {});
    else (pc._q = pc._q || []).push(cand);
  }
  function flushIce(pc) {
    (pc._q || []).forEach(c => pc.addIceCandidate(c).catch(() => {}));
    pc._q = [];
  }
  /* r128 adaptive quality: bitrate/framerate/resolution tiers from RTCStats
     (loss + jitter) so weak links (Syria) degrade gracefully instead of
     freezing at a fixed 8Mbps. Low achieved kbps alone is NOT congestion
     (simple scenes compress to almost nothing) — judged on loss/jitter. */
  const SHARE_TIERS = [
    { br: 8000000, fps: 30, scale: 1 },
    { br: 2500000, fps: 24, scale: 1.25 },
    { br: 1200000, fps: 20, scale: 1.5 },
    { br: 700000, fps: 15, scale: 2 },
    { br: 450000, fps: 12, scale: 2.5 }
  ];
  function tuneSender(sender) {
    try {
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      const q = SHARE_TIERS[Math.max(0, Math.min(SHARE_TIERS.length - 1, shareTier | 0))];
      if (sender.track && sender.track.kind === 'audio') {
        p.encodings[0].maxBitrate = shareTier >= 3 ? 32000 : 64000;
      } else {
        p.encodings[0].maxBitrate = q.br;
        p.encodings[0].maxFramerate = q.fps;
        p.encodings[0].scaleResolutionDownBy = q.scale;
      }
      p.degradationPreference = 'maintain-resolution';
      sender.setParameters(p).catch(() => {});
    } catch (e) {}
    try {
      if (sender.track) sender.track.contentHint = 'detail';
    } catch (e) {}
  }
  let shareStatsTimer = 0, shareLastBytes = 0, shareLastT = 0, shareLastLost = 0, shareLastRecv = 0;
  function shareRetuneAll() {
    Object.keys(sharerPeers).forEach((pid) => {
      const pp = sharerPeers[pid];
      if (pp && pp.getSenders) pp.getSenders().forEach((s2) => { if (s2.track) tuneSender(s2); });
    });
  }
  function shareAdaptStep() {
    try {
      const ids = Object.keys(sharerPeers);
      if (!ids.length) return;
      let bytes = 0, lost = 0, recv = 0, done = 0;
      ids.forEach((id) => {
        const pc = sharerPeers[id];
        if (!pc || !pc.getStats) { done++; return; }
        pc.getStats().then((stats) => {
          let b = 0, l = 0, r = 0, jit = 0, found = false;
          stats.forEach((s) => {
            if (s.type === 'outbound-rtp' && s.kind === 'video') { b += s.bytesSent || 0; found = true; }
            if (s.type === 'remote-inbound-rtp') { l += s.packetsLost || 0; r += s.packetsReceived || 0; jit = Math.max(jit, s.jitter || 0); }
          });
          if (found) { bytes += b; lost += l; recv += r; }
          done++;
          if (done < ids.length) return;
          const t = performance.now();
          if (shareLastT && t > shareLastT) {
            const dt = (t - shareLastT) / 1000;
            shareKbps = Math.round(((bytes - shareLastBytes) * 8) / dt / 1000);
            const dLost = Math.max(0, lost - shareLastLost), dRecv = Math.max(0, recv - shareLastRecv);
            const lossRate = (dLost + dRecv) > 0 ? (dLost / (dLost + dRecv)) * 100 : 0;
            if ((lossRate > 8 && dLost > 20) || (jit > 0.09 && lossRate > 3)) { shareBadN++; shareGoodN = 0; }
            else if (lossRate < 2) { shareGoodN++; shareBadN = 0; }
            if (shareBadN >= 2 && shareTier < SHARE_TIERS.length - 1) {
              shareTier++; shareBadN = 0; shareGoodN = 0;
              diagAdd('share-tier', shareTier + ':' + shareKbps + 'k');
              shareRetuneAll();
            } else if (shareGoodN >= 3 && shareTier > 0) {
              shareTier--; shareGoodN = 0; shareBadN = 0;
              diagAdd('share-tier-up', shareTier + ':' + shareKbps + 'k');
              shareRetuneAll();
            }
          }
          shareLastBytes = bytes; shareLastLost = lost; shareLastRecv = recv; shareLastT = t;
        }).catch(() => {});
      });
    } catch (e) {}
  }
  function shareAdaptStart() {
    if (!shareStatsTimer) shareStatsTimer = setInterval(shareAdaptStep, 2000);
    shareLastT = 0; shareLastBytes = 0; shareLastLost = 0; shareLastRecv = 0;
  }

  async function startScreenShare(mode) {
    try { if (mode === 'movie') mmLoadModels(); } catch (e0) {}
    if (!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)) {
      alert('مشاركة الشاشة غير مدعومة على هذا الجهاز. افتح الموقع من لابتوب أو كمبيوتر (Chrome أو Edge).');
      return;
    }
    if (shareStarting) { try { chatToast('جارٍ فتح نافذة الاختيار…'); } catch (e1) {} return; }
    /* Only the SAME channel can block a new share. A phone session and a
       laptop session are independent and may run at the same time. */
    const ownInfo = infoByChannel[SHARE_CH];
    const other = (ownInfo && (ownInfo.sharerDev ? ownInfo.sharerDev !== myDevId : ((ownInfo.sharer || '') && ownInfo.sharer !== myName))) ? ownInfo : null;
    if (other) {
      const bt = Number(other.beat) || 0;
      const fresh = !!(bt && ((Date.now() + (serverOffset || 0)) - bt < 90000));
      if (fresh) { try { chatToast('الطرف التاني عم يشارك حالياً — جرّب بعد شوي'); } catch (e2) {} return; }
      if (!(shareTakeover && Date.now() - shareTakeover < 12000)) {
        shareTakeover = Date.now();
        try { chatToast('في جلسة مشاركة معلّقة — إذا بدك تتجاوزها اضغط الزر مرة تانية خلال ١٠ ثواني'); } catch (e3) {}
        return;
      }
      shareTakeover = 0;
      diagAdd('share-take', String(other.sharer || ''));
      try { shareRef().remove(); } catch (e4) {}
    } else {
      shareTakeover = 0;
    }
    if (screenStream) {
      if (screenShare && screenShare.mode === mode) { try { chatToast('الوضع شغال حالياً'); } catch (e5) {} return; }
      try { stopScreenShare(); } catch (e6) {}
    }

    shareStarting = true;
    let stream = null;
    /* Only universally supported constraints. The advanced hints that were
       here before (systemAudio, selfBrowserSurface, surfaceSwitching,
       preferCurrentTab) made getDisplayMedia throw on several laptop
       browsers, so the picker never opened at all. Three plain retries,
       all inside the same click gesture, cover audio/no-audio/any. */
    const isCancel = (e) => /NotAllowed|Abort|PermissionDenied|Security|InvalidState/i.test((e && e.name) || '');
    const variants = [
      { video: true, audio: true },
      { video: true, audio: false },
      { video: true }
    ];
    let lastErr = null;
    for (let i = 0; i < variants.length; i++) {
      try { stream = await navigator.mediaDevices.getDisplayMedia(variants[i]); break; }
      catch (e) { lastErr = e; if (isCancel(e)) break; }
    }
    shareStarting = false;
    if (!stream) {
      const nm = (lastErr && lastErr.name) || 'fail';
      if (isCancel(lastErr)) {
        diagAdd('share-cancel', nm);
        try { chatToast('ما اناختارت الشاشة — جرّب مرة تانية'); } catch (e7) {}
      } else {
        diagAdd('share-err', nm);
        diagPush('share-err');
        try { chatToast('ما انفتحت نافذة الاختيار — جرّب من Chrome أو Edge وتأكد إن الرابط https'); } catch (e9) {}
      }
      return;
    }

    screenStream = stream;
    const vt = stream.getVideoTracks()[0];
    try { vt.contentHint = 'detail'; } catch (e) {}
    vt.addEventListener('ended', stopScreenShare);

    const sid = db.ref().push().key;
    const smode = mode === 'match' ? 'match' : (mode === 'movie' ? 'movie' : 'share');
    if (mode === 'movie') { try { mmStart(stream, 'capture'); } catch (e) { diagAdd('mm-start-err', String(e && e.message || e).slice(0, 40)); } }
    screenShare = { sharer: myName, sharerDev: myDevId, session: sid, mode: smode, beat: Date.now() };
    try { syncWatchUI(); } catch (e) {}
    diagAdd('share-ok', smode);
    diagPush('share-ok');
    try { chatToast(mode === 'movie' ? '✅ وضع الفلم شغال — خلّي تاب البرنامج ظاهر (أو استعمل 👁 شاشة مفلترة)' : (mode === 'match' ? '✅ وضع المطابقة شغال' : '✅ مشاركة الشاشة شغالة')); } catch (e) {}
    const base = shareRef();
    try { base.set({ info: { sharer: myName, sharerDev: myDevId, session: sid, mode: smode, channel: SHARE_CH, beat: firebase.database.ServerValue.TIMESTAMP } }).catch(() => {}); } catch (e) {}
    try { base.onDisconnect().remove(); } catch (e) {}
    try { db.ref('watch_together/state').set('open'); } catch (e) {}
    if (shareBeat) { clearInterval(shareBeat); shareBeat = 0; }
    shareBeat = setInterval(() => { try { shareRef('info/beat').set(firebase.database.ServerValue.TIMESTAMP); } catch (e) {} }, 20000);

    sharerReqRef = base.child('requests');
    sharerReqRef.on('child_added', onViewerRequest);
    sharerReqRef.on('child_removed', (snap) => closeSharerPeer(snap.key));
  }

  async function onViewerRequest(snap) {
    const connId = snap.key;
    if (!screenStream || sharerPeers[connId]) return;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    sharerPeers[connId] = pc;
    const connRef = shareRef('conns/' + connId);

    const outSt = (MM.on && MM.out) ? MM.out : screenStream;
    outSt.getTracks().forEach((t) => {
      const sender = pc.addTrack(t, outSt);
      tuneSender(sender);
    });
    shareAdaptStart();
    pc.onicecandidate = (e) => { if (e.candidate) connRef.child('ice_s').push(e.candidate.toJSON()); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closeSharerPeer(connId);
      else if (pc.connectionState === 'disconnected') setTimeout(() => { if (sharerPeers[connId] === pc && pc.connectionState !== 'connected') closeSharerPeer(connId); }, 6000);
    };
    connRef.child('answer').on('value', async (s) => {
      const a = s.val();
      if (!a || pc.signalingState !== 'have-local-offer') return;
      try { await pc.setRemoteDescription(a); flushIce(pc); } catch (e) {}
    });
    connRef.child('ice_v').on('child_added', (s) => addIce(pc, s.val()));

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await connRef.child('offer').set({ type: offer.type, sdp: offer.sdp });
    } catch (e) { closeSharerPeer(connId); }
  }

  function closeSharerPeer(connId) {
    const pc = sharerPeers[connId];
    if (!pc) return;
    delete sharerPeers[connId];
    const connRef = shareRef('conns/' + connId);
    connRef.child('answer').off();
    connRef.child('ice_v').off();
    try { pc.close(); } catch (e) {}
    try { connRef.remove(); } catch (e) {}
  }

  function stopScreenShare() {
    try { mmStop(); } catch (e) {}
    if (shareBeat) { clearInterval(shareBeat); shareBeat = 0; }
    if (!screenStream) return;
    const ownVideo = document.getElementById('screenVideo');
    const ownAmb = document.getElementById('ambLight');
    if (ownVideo && ownVideo.srcObject) { ownVideo.srcObject = null; ownVideo.muted = false; }
    if (ownAmb && ownAmb.srcObject) ownAmb.srcObject = null;
    screenStream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
    screenStream = null;
    screenShare = null;
    try { syncWatchUI(); } catch (e0) {}
    if (sharerReqRef) { sharerReqRef.off(); sharerReqRef = null; }
    Object.keys(sharerPeers).forEach(closeSharerPeer);
    const base = shareRef();
    base.onDisconnect().cancel();
    base.remove();
  }

  function startViewing(session, channel) {
    if (viewerPc && viewSession === session && VIEW_CH === (channel || SHARE_CH)) return;
    stopViewing();
    VIEW_CH = channel || SHARE_CH;
    viewSession = session;

    const video = document.getElementById('screenVideo');
    video.onplaying = () => { if (video.videoWidth) viewOk(); };
    viewReset();
    viewGuard();
    viewDiagBind();
    diagAdd('start', viewTicks);
    diagPush('start');
    iosWarm();

    viewReqRef = viewRef(VIEW_CH, 'requests').push();
    viewConnRef = viewRef(VIEW_CH, 'conns/' + viewReqRef.key);
    const connRef = viewConnRef;

    const pc = new RTCPeerConnection(RTC_CONFIG);
    viewerPc = pc;

    pc.ontrack = (e) => {
      const st = e.streams[0];
      /* r128: ~3s receiver playout buffer absorbs jitter on weak links
         (guarded where unsupported). */
      try { const vt = st.getVideoTracks()[0]; if (vt && 'playoutDelayHint' in vt) vt.playoutDelayHint = 3; } catch (err) {}
      const ios = isTouchIOS() || isStandalone();
      if (ios && settings.streamMuted) video.muted = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      if (video.srcObject !== st) video.srcObject = st;
      const hasAudio = !!(st.getAudioTracks && st.getAudioTracks().length);
      const pr = video.play();
      if (pr && pr.then) {
        pr.then(() => {
          if (hasAudio && (!ios || !settings.streamMuted)) { try { video.muted = false; } catch (err) {} }
          applyStreamMute();
        }).catch(() => {
          video.muted = true;
          video.play().catch(() => { viewTapOn(); });
        });
      }
      diagAdd('ontrack', (st.getTracks ? st.getTracks().length : 0) + '/' + (st.getVideoTracks ? st.getVideoTracks().length : 0));
      diagPush('ontrack');
      if (isTouchIOS()) mirrorOn();
      const ambEl = document.getElementById('ambLight');
      if (ambEl && !ios && ambEl.srcObject !== st) { ambEl.srcObject = st; ambEl.play().catch(() => {}); }
    };
    pc.onicecandidate = (e) => { if (e.candidate) connRef.child('ice_v').push(e.candidate.toJSON()); };
    pc.oniceconnectionstatechange = () => { diagAdd('ice', pc.iceConnectionState); diagPush('ice:' + pc.iceConnectionState); };
    pc.onconnectionstatechange = () => {
      diagPush('cs:' + pc.connectionState);
      if (pc.connectionState === 'failed' && viewerPc === pc) viewFail();
      else if (pc.connectionState === 'disconnected' && viewerPc === pc) {
        setTimeout(() => { if (viewerPc === pc && pc.connectionState === 'disconnected') viewFail(); }, 6000);
      }
    };

    connRef.child('ice_s').on('child_added', (s) => addIce(pc, s.val()));
    connRef.child('offer').on('value', async (s) => {
      const o = s.val();
      if (!o || pc.remoteDescription) return;
      try {
        await pc.setRemoteDescription(o);
        flushIce(pc);
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        await connRef.child('answer').set({ type: ans.type, sdp: ans.sdp });
      } catch (e) {}
    });

    viewReqRef.set({ by: myName, at: firebase.database.ServerValue.TIMESTAMP });
    startViewWatchdog(pc);
  }

  function startViewWatchdog(pc) {
    if (viewWatch) { clearInterval(viewWatch); viewWatch = null; }
    let n = 0;
    viewWatch = setInterval(() => {
      n++;
      const v = document.getElementById('screenVideo');
      if (!v || viewerPc !== pc) { clearInterval(viewWatch); viewWatch = null; return; }
      const ios = isTouchIOS() || isStandalone();
      if (v.srcObject) {
        if (v.paused || v.readyState < 2) { try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
        if (v.videoWidth && v.videoHeight) {
          if (ios && settings.streamMuted) v.muted = true;
          else applyStreamMute();
          if (isTouchIOS()) mirrorOn();
          viewOk();
          clearInterval(viewWatch); viewWatch = null;
          return;
        }
      }
      if (n >= 60) { clearInterval(viewWatch); viewWatch = null; if (!v.videoWidth) viewFail(); }
    }, 500);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const v = document.getElementById('screenVideo');
    if (!v || !v.srcObject) return;
    try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    if (v.videoWidth && isTouchIOS()) mirrorOn();
  });

  function stopViewing() {
    if (viewTimer) { clearInterval(viewTimer); viewTimer = null; }
    if (viewWatch) { clearInterval(viewWatch); viewWatch = null; }
    if (!viewerPc && !viewConnRef) return;
    if (viewConnRef) {
      viewConnRef.child('ice_s').off();
      viewConnRef.child('offer').off();
      viewConnRef.remove();
    }
    if (viewReqRef) viewReqRef.remove();
    if (viewerPc) { try { viewerPc.close(); } catch (e) {} }
    viewerPc = null; viewConnRef = null; viewReqRef = null; viewSession = '';
    mirrorOff();
    diagAdd('stop', '');
    diagPush('stop');
    const video = document.getElementById('screenVideo');
    video.srcObject = null;
    video.muted = false;
    const ambEl = document.getElementById('ambLight');
    if (ambEl) ambEl.srcObject = null;
  }

  /* Pick the active stream across both channels. Prefer the OTHER device
     type (that is the one worth watching); fall back to our own channel so
     the sharer's own UI still sees its session as active. */
  function resolveScreenShare() {
    const now = Date.now() + (serverOffset || 0);
    const fresh = (s) => !!(s && Number(s.beat) && (now - Number(s.beat) < 90000));
    const mine = (s) => !!(s && (s.sharerDev ? s.sharerDev === myDevId : s.sharer === myName));
    const other = infoByChannel[OTHER_CH], own = infoByChannel[SHARE_CH];
    let chosen = null;
    if (fresh(other) && !mine(other)) { chosen = other; VIEW_CH = OTHER_CH; }
    else if (fresh(own)) { chosen = own; VIEW_CH = SHARE_CH; }
    else if (fresh(other)) { chosen = other; VIEW_CH = OTHER_CH; }
    screenShare = chosen ? Object.assign({}, chosen, { channel: chosen.channel || VIEW_CH }) : null;
    syncWatchUI();
  }

  function trackWatch() {
    db.ref('.info/serverTimeOffset').on('value', (snap) => { serverOffset = snap.val() || 0; });
    db.ref('watch_together/state').on('value', (snap) => {
      watchState = snap.val() === 'open' ? 'open' : 'closed';
      syncWatchUI();
    });
    db.ref('watch_together/video').on('value', (snap) => {
      watchVideoUrl = snap.val() || '';
      syncWatchUI();
    });
    /* Listen to BOTH channels. The viewer follows whichever device is
       actually sharing; a laptop session can no longer be mistaken for a
       phone session and vice versa. */
    db.ref('watch_together/screen/info').on('value', (snap) => {
      infoByChannel.screen = snap.val();
      resolveScreenShare();
    });
    db.ref('watch_together/screen_laptop/info').on('value', (snap) => {
      infoByChannel.screen_laptop = snap.val();
      resolveScreenShare();
    });
    db.ref('watch_together/control').on('value', (snap) => {
      watchControl = snap.val();
      if (watchControl && watchControl.by !== myName) applyRemoteControl(watchControl);
    });
    setTimeout(() => {
      try {
        shareRef('info').once('value').then((snap) => {
          const inf = snap.val();
          if (!inf || !inf.sharerDev || inf.sharerDev !== myDevId) return;
          const bt = Number(inf.beat) || 0;
          if (bt && ((Date.now() + (serverOffset || 0)) - bt < 150000)) return;
          diagAdd('stale', 'clear');
          diagPush('stale-clear');
          try { shareRef().remove(); } catch (e) {}
        }).catch(() => {});
      } catch (e) {}
    }, 6000);
  }

  function trackPresence() {
    startStats();
    startTaps();
    const isConnectedRef = db.ref('.info/connected');

    isConnectedRef.on('value', (snap) => {
      const wasConnected = fbConnected;
      fbConnected = snap.val() === true;
      if (fbConnected) {
        publishMyStatus();
        /* A socket that died while the PWA was asleep comes back here. Pull in
           anything that arrived during the gap instead of waiting for a reload. */
        if (!wasConnected) setTimeout(checkMessageHealth, 700);
      } else updateStatusText();
    });

    db.ref('status').on('value', (snap) => {
      const statuses = snap.val() || {};
      partnerData = null;

      for (let user in statuses) {
        if (user === myName) continue;
        const s = statuses[user];
        if (!partnerData ||
            (s.state === 'online' && partnerData.state !== 'online') ||
            (s.state === partnerData.state && (s.lastSeen || 0) > (partnerData.lastSeen || 0))) {
          partnerData = s;
        }
      }

      updateStatusText();
    });
  }

  preloadMessages();

  let installEvt = null;
  let installed = false;
  try { installed = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; } catch (e) {}
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e;
    renderSettingsUI();
    maybeShowInstallBanner();
  });
  window.addEventListener('appinstalled', () => {
    installEvt = null;
    installed = true;
    try { localStorage.setItem('chat_inst_done', '1'); } catch (e) {}
    dismissInstallBar();
    chatToast('تم تثبيت التطبيق');
    renderSettingsUI();
  });
  maybeShowInstallBanner();

  function maybeShowInstallBanner() {
    try {
      if (installed) return;
      /* Never advertise installing while the app already runs from the
         home screen: the banner is a light floating card at the very bottom
         of the screen and reads as a stray white box there. */
      if (isStandalone()) return;
      if (localStorage.getItem('chat_inst_done') === '1') return;
      if (localStorage.getItem('chat_inst_hide') === '1') return;
    } catch (e) {}
    setTimeout(() => {
      try {
        if (installed) return;
        if (isStandalone()) return;
        if (document.body.classList.contains('chat-open')) return;
        if (localStorage.getItem('chat_inst_done') === '1') return;
        if (localStorage.getItem('chat_inst_hide') === '1') return;
      } catch (e) {}
      if (document.getElementById('instBar')) return;
      const bar = document.createElement('div');
      bar.id = 'instBar';
      bar.className = 'inst-bar';
      bar.innerHTML = '<span class="inst-ic"><img src="icon-192.png" alt="" width="34" height="34"></span>'
        + '<span class="inst-tx"><b>ثبّت التطبيق</b><small>يفتح ملء الشاشة وتوصلك الإشعارات</small></span>'
        + '<button type="button" class="inst-go" data-act="doInstall">تثبيت</button>'
        + '<button type="button" class="inst-no" aria-label="لاحقاً" data-act="dismissInstallBar">×</button>';
      document.body.appendChild(bar);
      requestAnimationFrame(() => { requestAnimationFrame(() => bar.classList.add('show')); });
    }, 3200);
  }

  function dismissInstallBar() {
    const b = document.getElementById('instBar');
    if (b) b.classList.remove('show');
    setTimeout(() => { if (b && b.parentNode) b.parentNode.removeChild(b); }, 260);
    try { localStorage.setItem('chat_inst_hide', '1'); } catch (e) {}
  }

  async function doInstall() {
    if (installEvt) {
      const ev = installEvt;
      installEvt = null;
      try {
        ev.prompt();
        const r = await ev.userChoice;
        if (r && r.outcome === 'accepted') { installed = true; try { localStorage.setItem('chat_inst_done', '1'); } catch (e2) {} }
      } catch (e) {}
      dismissInstallBar();
      renderSettingsUI();
      return;
    }
    if (isTouchIOS() && !installed) {
      showIosInstallHelp();
      dismissInstallBar();
      return;
    }
    chatToast('افتح قائمة المتصفح ثم اختر: إضافة إلى الشاشة الرئيسية');
    dismissInstallBar();
  }

  function showIosInstallHelp() {
    let ov = document.getElementById('iosHelp');
    if (ov) { ov.classList.add('open'); return; }
    ov = document.createElement('div');
    ov.id = 'iosHelp';
    ov.className = 'iosh open';
    ov.innerHTML = '<div class="iosh-card"><b>تثبيت التطبيق على الآيفون</b>'
      + '<div class="iosh-step"><span class="iosh-n">١</span><span>اضغط زر <b>المشاركة</b> في أسفل سفاري <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 15V3m0 0L8.5 6.5M12 3l3.5 3.5M5 13v6a2 2 0 002 2h10a2 2 0 002-2v-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span></div>'
      + '<div class="iosh-step"><span class="iosh-n">٢</span><span>انزل للأسفل واختر <b>إضافة إلى الشاشة الرئيسية</b></span></div>'
      + '<div class="iosh-step"><span class="iosh-n">٣</span><span>اضغط <b>إضافة</b> — وتطلع الأيقونة عندك</span></div>'
      + '<button type="button" class="iosh-x" data-act="closeIosHelp">تم</button>'
      + '</div>';
    ov.addEventListener('click', (e) => { if (e.target === ov) ov.classList.remove('open'); });
    document.body.appendChild(ov);
  }

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((r) => {
        try { r.update(); } catch (e) {}
        return navigator.serviceWorker.ready;
      })
      .then((r) => { swReg = r; initPush(); pushDiag({ note: 'sw-ready' }); setTimeout(() => pushDiag({ note: 'late' }), 4000); })
      .catch(() => {});
    /* No reload on controllerchange: a forced reload on every SW update,
       combined with the self-heal check, could loop on iOS and trigger
       Safari's "problem repeatedly occurred" page. The new worker already
       serves fresh documents (cache:'reload') on the next load, so nothing
       here needs to reload the page. */
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open-chat') openChatFromNotif();
    });
  }

  const GAME_META = {
    uno: { name: 'أونو', sub: 'لعبة ورق ملونة بين الطرفين' },
    rps: { name: 'حجر ورقة مقص', sub: 'اختَر بالدردشة مباشرة' },
    pool: { name: 'بلياردو', sub: 'طاولة مباشرة بين الطرفين' },
    pool3: { name: 'بلياردو ٣', sub: 'أدخل ٣ كرات (آخر poker يفوز)' },
    pool7: { name: 'بلياردو ٧', sub: 'أدخل الكرة ٧ (الأدنى أولاً)' },
    pool8: { name: 'بلياردو ٨', sub: 'أدخل جميع كراتك ثم ٨' },
    pool9: { name: 'بلياردو ٩', sub: 'أدخل الكرة ٩ (الأدنى أولاً)' },
    pool10: { name: 'بلياردو ١٠', sub: 'أدخل الكرة ١٠ (الأدنى أولاً)' },
    pool14: { name: 'مستقيم ١٤.١', sub: 'نقاط (الهدف ٢٠)' },
    tennis: { name: 'تنس طاولة', sub: 'مباراة فوق الطاولة' },
    draw: { name: 'لعبة الرسم', sub: 'واحد يرسم والثاني يخمّن' },
    puzzle: { name: 'بازل الصورة', sub: 'تعاونوا على تركيب ١٠٠ قطعة' },
  };
  const RPS_LABEL = { rock: 'حجر', paper: 'ورقة', scissors: 'مقص' };
  const RPS_BEATS = { rock: 'scissors', scissors: 'paper', paper: 'rock' };
  const RPS_SVG = {
    rock: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M15 14l10-3 10 6 3 11-7 9.5H18L11 29l1-11z" fill="#e6d6b8" stroke="#b09256" stroke-width="1.9" stroke-linejoin="round"/><path d="M15 14l5.5 8.5L11 29" fill="none" stroke="#b09256" stroke-width="1.4" opacity=".6" stroke-linejoin="round"/><path d="M25 11l-4.5 11.5 12 5.5" fill="none" stroke="#b09256" stroke-width="1.4" opacity=".45" stroke-linejoin="round"/><path d="M20.5 22.5 17.8 37" fill="none" stroke="#b09256" stroke-width="1.2" opacity=".35"/></svg>',
    paper: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M13 8.5h15.5L37 17v22.5H13z" fill="#fdfbf4" stroke="#b3a58a" stroke-width="1.9" stroke-linejoin="round"/><path d="M28.5 8.5V17H37" fill="none" stroke="#b3a58a" stroke-width="1.9" stroke-linejoin="round"/><path d="M18 23h13M18 28h13M18 33h8.5" stroke="#cbc0a8" stroke-width="2.1" stroke-linecap="round"/></svg>',
    scissors: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M13.5 9 22 24l-6.5 11" fill="none" stroke="#d7dcea" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M34.5 9 26 24l6.5 11" fill="none" stroke="#aeb6c8" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="14.5" cy="38.5" r="4.8" fill="none" stroke="#8b7bd8" stroke-width="2.6"/><circle cx="33.5" cy="38.5" r="4.8" fill="none" stroke="#8b7bd8" stroke-width="2.6"/><circle cx="24" cy="24" r="1.7" fill="#8b7bd8"/></svg>'
  };
  const GAME_SVG = {
    uno: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="8" y="13" width="20" height="28" rx="4" fill="#2a2140" stroke="#8b7bd8" stroke-width="1.6" transform="rotate(-9 18 27)"/><rect x="18" y="7" width="22" height="31" rx="4" fill="#fff" stroke="#f2e9d8" stroke-width="1.5" transform="rotate(7 29 22)"/><rect x="22" y="11" width="14" height="23" rx="3" fill="#1b2338" transform="rotate(7 29 22)"/><circle cx="29" cy="21" r="6.6" fill="none" stroke="#fdd835" stroke-width="3" transform="rotate(7 29 22)"/><path d="M29 14.4A6.6 6.6 0 0 1 35.6 21H29z" fill="#e53935" transform="rotate(7 29 22)"/><path d="M29 27.6A6.6 6.6 0 0 1 22.4 21H29z" fill="#43a047" transform="rotate(7 29 22)"/><path d="M35.6 21A6.6 6.6 0 0 1 29 27.6V21z" fill="#1e88e5" transform="rotate(7 29 22)"/></svg>',
    rps: '<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="19" fill="none" stroke="#8b7bd8" stroke-width="1.6" opacity=".45"/><path d="M14 34 34 14" stroke="#ffd166" stroke-width="3.4" stroke-linecap="round"/><path d="M14 14 34 34" stroke="#ff8fb3" stroke-width="3.4" stroke-linecap="round"/><circle cx="14.4" cy="34.4" r="4.5" fill="none" stroke="#ffd166" stroke-width="2.8"/><circle cx="14.4" cy="13.6" r="4.5" fill="none" stroke="#ff8fb3" stroke-width="2.8"/></svg>',
    puzzle: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="7" width="16" height="16" rx="3.4" fill="#7fb8ff" stroke="#3d7fd6" stroke-width="1.8"/><rect x="25" y="7" width="16" height="16" rx="3.4" fill="#ffd166" stroke="#d69e2e" stroke-width="1.8"/><rect x="7" y="25" width="16" height="16" rx="3.4" fill="#ff8fb3" stroke="#d64b7c" stroke-width="1.8"/><path d="M28 33c2.6-4.6 8.4-3.2 8.4 1.2 0 3.4-4.2 6.4-8.4 8.4-4.2-2-8.4-5-8.4-8.4 0-4.4 5.8-5.8 8.4-1.2z" fill="#fff" stroke="#d64b7c" stroke-width="1.6" stroke-linejoin="round"/></svg>',
    pool: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="5" y="12" width="38" height="24" rx="9" fill="#14603c" stroke="#7a4a24" stroke-width="2.6"/><circle cx="12" cy="18" r="2.8" fill="#08130d"/><circle cx="36" cy="18" r="2.8" fill="#08130d"/><circle cx="12" cy="30" r="2.8" fill="#08130d"/><circle cx="36" cy="30" r="2.8" fill="#08130d"/><circle cx="23" cy="24" r="4.3" fill="#fff"/><circle cx="30" cy="20.5" r="3.3" fill="#e23b3b"/><circle cx="16.5" cy="27.5" r="3.3" fill="#3c7be0"/></svg>',
    tennis: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M12 35 25 22" stroke="#d9a15b" stroke-width="4.2" stroke-linecap="round"/><ellipse cx="30" cy="16" rx="10.5" ry="11.5" fill="#c62828" stroke="#8a1c1c" stroke-width="1.8"/><ellipse cx="30" cy="16" rx="7" ry="8" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="1"/><circle cx="39.5" cy="34" r="4" fill="#fff"/><path d="M35 39c-2.2 1-4.6 1-6.6 0" stroke="rgba(255,255,255,.35)" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>',
    draw: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 34c6-9 12 3 18-6s10-6 10-6" fill="none" stroke="#8b7bd8" stroke-width="2.6" stroke-linecap="round"/><path d="M30 10.5 37.5 18l-13 13-8.5-1 1-8.5z" fill="none" stroke="#ffd166" stroke-width="2.4" stroke-linejoin="round"/><path d="M24 22.5l8.5 8.5" stroke="#ffd166" stroke-width="2.4" stroke-linecap="round"/><circle cx="17.5" cy="30.5" r="1.6" fill="#ff8fb3"/></svg>',
  };

  function r3(v) { return Math.round(v * 1000) / 1000; }

  function gameSound(freq, dur, type, vol) {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const t = audioCtx.currentTime;
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(40, freq * 0.62), t + (dur || 0.08));
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol || 0.12, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.08));
      o.connect(g);
      g.connect(audioCtx.destination);
      o.start(t);
      o.stop(t + (dur || 0.08) + 0.02);
    } catch (e) {}
  }

  function pushGameMsg(text, extra) {
    trackUp(300 + String(text || '').length * 2);
    const now = Date.now();
    const msg = { user: myName, dev: myDevId, text: text, time: formatTime(now), date: formatDate(now), read: false, timestamp: firebase.database.ServerValue.TIMESTAMP };
    if (extra) Object.assign(msg, extra);
    return db.ref('chat_messages').push(msg);
  }

  function openGamesModal() {
    const el = $('gamesModal');
    el.classList.add('open');
    const card = el.querySelector('.gm-card');
    if (card) {
      try {
        const a = card.animate([
          { opacity: 0, transform: 'translateY(18px) scale(0.94)' },
          { opacity: 1, transform: 'translateY(0px) scale(1)' }
        ], { duration: 240, easing: 'cubic-bezier(0.2,0.9,0.3,1.4)', fill: 'forwards' });
        const fin = (a.finished || Promise.resolve()).then(() => { try { a.fill = 'none'; } catch (e2) {} });
        if (fin && fin.catch) fin.catch(() => {});
      } catch (e) {}
    }
    const tiles = el.querySelectorAll('.gm-tile');
    Array.prototype.forEach.call(tiles, (t, i) => {
      try {
        const a = t.animate([
          { opacity: 0, transform: 'translateY(12px) scale(0.96)' },
          { opacity: 1, transform: 'translateY(0px) scale(1)' }
        ], { duration: 190, delay: 60 + i * 42, easing: 'cubic-bezier(0.2,0.9,0.3,1.15)', fill: 'forwards' });
        const fin = (a.finished || Promise.resolve()).then(() => { try { a.fill = 'none'; } catch (e2) {} });
        if (fin && fin.catch) fin.catch(() => {});
      } catch (e) {}
    });
    gameSound(560, 0.07, 'sine', 0.06);
  }
  function closeGamesModal() {
    const el = $('gamesModal');
    if (!el || !el.classList.contains('open')) return;
    const card = el.querySelector('.gm-card');
    let done = null;
    if (card) {
      try {
        const a = card.animate([
          { opacity: 1, transform: 'translateY(0px) scale(1)' },
          { opacity: 0, transform: 'translateY(12px) scale(0.96)' }
        ], { duration: 170, easing: 'cubic-bezier(0.2,0.9,0.3,1)', fill: 'forwards' });
        done = a.finished;
      } catch (err) { done = null; }
    }
    const finish = () => { try { el.classList.remove('open'); el.classList.remove('modal-closing'); } catch (e) {} };
    if (done && typeof done.then === 'function') done.then(finish).catch(finish);
    else finish();
  }
const KITCHEN3D_HTML_B64 = 'PCFET0NUWVBFIGh0bWw+CjxodG1sIGxhbmc9ImFyIiBkaXI9InJ0bCI+CjxoZWFkPgo8bWV0YSBjaGFyc2V0PSJ1dGYtOCI+CjxtZXRhIG5hbWU9InZpZXdwb3J0IiBjb250ZW50PSJ3aWR0aD1kZXZpY2Utd2lkdGgsIGluaXRpYWwtc2NhbGU9MSwgbWF4aW11bS1zY2FsZT0xLCB1c2VyLXNjYWxhYmxlPW5vIj4KPHRpdGxlPtmF2LfYqNiuIDNEIOKAlCBLaXRjaGVuIENvLW9wIChUaHJlZS5qcyk8L3RpdGxlPgo8c3R5bGU+CiAgKiB7IGJveC1zaXppbmc6IGJvcmRlci1ib3g7IG1hcmdpbjogMDsgcGFkZGluZzogMDsgfQogIGJvZHkgeyBiYWNrZ3JvdW5kOiAjMGEwYTE0OyBjb2xvcjogI2ZmZjsgZm9udC1mYW1pbHk6IHN5c3RlbS11aSwgc2Fucy1zZXJpZjsgb3ZlcmZsb3c6IGhpZGRlbjsgdG91Y2gtYWN0aW9uOiBub25lOyB9CiAgI3dyYXAgeyBwb3NpdGlvbjogZml4ZWQ7IGluc2V0OiAwOyBkaXNwbGF5OiBmbGV4OyBmbGV4LWRpcmVjdGlvbjogY29sdW1uOyB9CiAgI2h1ZCB7IGRpc3BsYXk6IGZsZXg7IGp1c3RpZnktY29udGVudDogc3BhY2UtYmV0d2VlbjsgYWxpZ24taXRlbXM6IGNlbnRlcjsgcGFkZGluZzogOHB4IDEycHg7IGJhY2tncm91bmQ6IHJnYmEoMCwwLDAsLjYpOyBmb250LXNpemU6IDE0cHg7IGdhcDogOHB4OyBmbGV4LXdyYXA6IHdyYXA7IHotaW5kZXg6IDU7IH0KICAjaHVkIC5zY29yZSB7IGZvbnQtd2VpZ2h0OiA4MDA7IGNvbG9yOiAjZmZkMTY2OyB9CiAgI2h1ZCAudGltZXIgeyBjb2xvcjogI2ZmOGZiMzsgZm9udC13ZWlnaHQ6IDcwMDsgfQogICNodWQgLm9yZGVycyB7IGRpc3BsYXk6IGZsZXg7IGdhcDogNnB4OyBmbGV4OiAxOyBqdXN0aWZ5LWNvbnRlbnQ6IGNlbnRlcjsgZmxleC13cmFwOiB3cmFwOyB9CiAgLm9yZGVyIHsgYmFja2dyb3VuZDogcmdiYSgyNTUsMjU1LDI1NSwuMSk7IGJvcmRlcjogMXB4IHNvbGlkIHJnYmEoMjU1LDI1NSwyNTUsLjIpOyBib3JkZXItcmFkaXVzOiA4cHg7IHBhZGRpbmc6IDRweCA4cHg7IGZvbnQtc2l6ZTogMTJweDsgZGlzcGxheTogZmxleDsgYWxpZ24taXRlbXM6IGNlbnRlcjsgZ2FwOiA0cHg7IH0KICAub3JkZXIgLmJhciB7IHdpZHRoOiA0MHB4OyBoZWlnaHQ6IDRweDsgYmFja2dyb3VuZDogcmdiYSgyNTUsMjU1LDI1NSwuMTUpOyBib3JkZXItcmFkaXVzOiAycHg7IG92ZXJmbG93OiBoaWRkZW47IH0KICAub3JkZXIgLmJhciBpIHsgZGlzcGxheTogYmxvY2s7IGhlaWdodDogMTAwJTsgYmFja2dyb3VuZDogIzdlZTA4YzsgfQogIC5vcmRlci5kYW5nZXIgLmJhciBpIHsgYmFja2dyb3VuZDogI2ZmNGY2ZDsgfQogICNjIHsgZmxleDogMTsgZGlzcGxheTogYmxvY2s7IH0KICAjb3ZlcmxheSB7IHBvc2l0aW9uOiBmaXhlZDsgaW5zZXQ6IDA7IGJhY2tncm91bmQ6IHJnYmEoMCwwLDAsLjc1KTsgZGlzcGxheTogbm9uZTsgYWxpZ24taXRlbXM6IGNlbnRlcjsganVzdGlmeS1jb250ZW50OiBjZW50ZXI7IGZsZXgtZGlyZWN0aW9uOiBjb2x1bW47IGdhcDogMTJweDsgei1pbmRleDogMTA7IHBhZGRpbmc6IDIwcHg7IHRleHQtYWxpZ246IGNlbnRlcjsgfQogICNvdmVybGF5LnNob3cgeyBkaXNwbGF5OiBmbGV4OyB9CiAgI292ZXJsYXkgaDIgeyBmb250LXNpemU6IDI0cHg7IH0KICAjb3ZlcmxheSBidXR0b24geyBwYWRkaW5nOiAxMHB4IDI0cHg7IGJvcmRlcjogMDsgYm9yZGVyLXJhZGl1czogMTJweDsgYmFja2dyb3VuZDogI2U5MWU2MzsgY29sb3I6ICNmZmY7IGZvbnQtc2l6ZTogMTZweDsgZm9udC13ZWlnaHQ6IDcwMDsgY3Vyc29yOiBwb2ludGVyOyBtYXJnaW46IDRweDsgfQogICNjb250cm9scyB7IHBvc2l0aW9uOiBmaXhlZDsgYm90dG9tOiA4cHg7IGxlZnQ6IDhweDsgcmlnaHQ6IDhweDsgZGlzcGxheTogZmxleDsganVzdGlmeS1jb250ZW50OiBzcGFjZS1iZXR3ZWVuOyBwb2ludGVyLWV2ZW50czogbm9uZTsgei1pbmRleDogNTsgZm9udC1zaXplOiAxMXB4OyBjb2xvcjogcmdiYSgyNTUsMjU1LDI1NSwuNSk7IH0KICAjY29udHJvbHMgZGl2IHsgcG9pbnRlci1ldmVudHM6IGF1dG87IGJhY2tncm91bmQ6IHJnYmEoMCwwLDAsLjQpOyBwYWRkaW5nOiA0cHggOHB4OyBib3JkZXItcmFkaXVzOiA4cHg7IH0KPC9zdHlsZT4KPC9oZWFkPgo8Ym9keT4KPGRpdiBpZD0id3JhcCI+CiAgPGRpdiBpZD0iaHVkIj4KICAgIDxkaXYgY2xhc3M9InNjb3JlIj7ZhtmC2KfYtzogPHNwYW4gaWQ9InNjb3JlIj4wPC9zcGFuPjwvZGl2PgogICAgPGRpdiBjbGFzcz0ib3JkZXJzIiBpZD0ib3JkZXJzIj48L2Rpdj4KICAgIDxkaXYgY2xhc3M9InRpbWVyIj7ij7EgPHNwYW4gaWQ9InRpbWUiPjEyMDwvc3Bhbj5zPC9kaXY+CiAgICA8YnV0dG9uIGlkPSJtdXRlQnRuIiBvbmNsaWNrPSJ0b2dnbGVNdXRlKCkiIHN0eWxlPSJiYWNrZ3JvdW5kOnJnYmEoMjU1LDI1NSwyNTUsLjEpO2JvcmRlcjoxcHggc29saWQgcmdiYSgyNTUsMjU1LDI1NSwuMik7Ym9yZGVyLXJhZGl1czo4cHg7cGFkZGluZzo0cHggOHB4O2N1cnNvcjpwb2ludGVyO2ZvbnQtc2l6ZToxNHB4Ij7wn5SKPC9idXR0b24+CiAgPC9kaXY+CiAgPGNhbnZhcyBpZD0iYyI+PC9jYW52YXM+CjwvZGl2Pgo8ZGl2IGlkPSJyb29tSW5mbyIgc3R5bGU9InBvc2l0aW9uOmZpeGVkO3RvcDo1MnB4O2xlZnQ6NTAlO3RyYW5zZm9ybTp0cmFuc2xhdGVYKC01MCUpO2JhY2tncm91bmQ6cmdiYSgwLDAsMCwuNik7cGFkZGluZzo0cHggMTJweDtib3JkZXItcmFkaXVzOjhweDtmb250LXNpemU6MTJweDt6LWluZGV4OjY7ZGlzcGxheTpub25lO2NvbG9yOiNmZmQxNjYiPjwvZGl2Pgo8ZGl2IGlkPSJvdmVybGF5Ij4KICA8aDIgaWQ9Im92VGl0bGUiPtmF2LfYqNiuIDNEPC9oMj4KICA8cCBpZD0ib3ZTdWIiPlAxOiBXQVNEIMK3IFNwYWNlIMK3IFEgfCBQMjogQXJyb3dzIMK3IEVudGVyIMK3IFNoaWZ0PC9wPgogIDxidXR0b24gb25jbGljaz0ic3RhcnRHYW1lKCkiPtmF2K3ZhNmKPC9idXR0b24+CiAgPGJ1dHRvbiBvbmNsaWNrPSJjcmVhdGVSb29tKCkiPtij2YjZhtmE2KfZitmGIChIb3N0KTwvYnV0dG9uPgogIDxidXR0b24gb25jbGljaz0iam9pblJvb20oKSI+2KPZiNmG2YTYp9mK2YYgKEpvaW4pPC9idXR0b24+CjwvZGl2Pgo8ZGl2IGlkPSJjb250cm9scyI+CiAgPGRpdj5QMTogV0FTRCDCtyBTcGFjZSDCtyBRPC9kaXY+CiAgPGRpdj5QMjog4oaR4oaT4oaQ4oaSIMK3IEVudGVyIMK3IFNoaWZ0PC9kaXY+CjwvZGl2PgoKPHNjcmlwdCBzcmM9Imh0dHBzOi8vd3d3LmdzdGF0aWMuY29tL2ZpcmViYXNlanMvOS4yMy4wL2ZpcmViYXNlLWFwcC1jb21wYXQuanMiPjwvc2NyaXB0Pgo8c2NyaXB0IHNyYz0iaHR0cHM6Ly93d3cuZ3N0YXRpYy5jb20vZmlyZWJhc2Vqcy85LjIzLjAvZmlyZWJhc2UtZGF0YWJhc2UtY29tcGF0LmpzIj48L3NjcmlwdD4KPHNjcmlwdCBzcmM9Imh0dHBzOi8vY2RuanMuY2xvdWRmbGFyZS5jb20vYWpheC9saWJzL3RocmVlLmpzL3IxMjgvdGhyZWUubWluLmpzIj48L3NjcmlwdD4KPHNjcmlwdD4KY29uc3QgZmlyZWJhc2VDb25maWcgPSB7CiAgYXBpS2V5OiAiQUl6YVN5Q2pMY3JmbzYxUEZEX2FBYlZJSU0xWHRrUDk4a1NxSWdNIiwKICBhdXRoRG9tYWluOiAibWFyYW1tY2hhdC0yMDYzNy5maXJlYmFzZWFwcC5jb20iLAogIGRhdGFiYXNlVVJMOiAiaHR0cHM6Ly9tYXJhbW1jaGF0LTIwNjM3LWRlZmF1bHQtcnRkYi5maXJlYmFzZWlvLmNvbSIsCiAgcHJvamVjdElkOiAibWFyYW1tY2hhdC0yMDYzNyIsCiAgc3RvcmFnZUJ1Y2tldDogIm1hcmFtbWNoYXQtMjA2MzcuZmlyZWJhc2VzdG9yYWdlLmFwcCIsCiAgbWVzc2FnaW5nU2VuZGVySWQ6ICIxMDE3MTk1NjIwNzQwIiwKICBhcHBJZDogIjE6MTAxNzE5NTYyMDc0MDp3ZWI6YzVmNGJkMWI1ODM2OGYyNzJhOTVkMSIKfTsKZmlyZWJhc2UuaW5pdGlhbGl6ZUFwcChmaXJlYmFzZUNvbmZpZyk7CmNvbnN0IGRiID0gZmlyZWJhc2UuZGF0YWJhc2UoKTsKCi8vIEF1ZGlvIChtb3ZlZCB0byB0b3ApCmxldCBhdWRpb0N0eCA9IG51bGwsIG1hc3RlckdhaW4gPSBudWxsLCB2b2wgPSAwLjU7CmxldCBzY29yZSA9IDAsIHRpbWVMZWZ0ID0gMTIwLCBnYW1lUnVubmluZyA9IGZhbHNlLCBsYXN0VGltZSA9IDA7CmZ1bmN0aW9uIGluaXRBdWRpbygpIHsgaWYgKGF1ZGlvQ3R4KSByZXR1cm47IHRyeSB7IGF1ZGlvQ3R4ID0gbmV3ICh3aW5kb3cuQXVkaW9Db250ZXh0fHx3aW5kb3cud2Via2l0QXVkaW9Db250ZXh0KSgpOyBtYXN0ZXJHYWluID0gYXVkaW9DdHguY3JlYXRlR2FpbigpOyBtYXN0ZXJHYWluLmdhaW4udmFsdWUgPSB2b2w7IG1hc3RlckdhaW4uY29ubmVjdChhdWRpb0N0eC5kZXN0aW5hdGlvbik7IH0gY2F0Y2goZSl7fSB9CmZ1bmN0aW9uIGJlZXAoZnJlcSwgZHVyLCB0eXBlPSdzaW5lJykgeyBpZiAoIWF1ZGlvQ3R4KSByZXR1cm47IHRyeSB7IGNvbnN0IG8gPSBhdWRpb0N0eC5jcmVhdGVPc2NpbGxhdG9yKCk7IGNvbnN0IGcgPSBhdWRpb0N0eC5jcmVhdGVHYWluKCk7IG8udHlwZT10eXBlOyBvLmZyZXF1ZW5jeS52YWx1ZT1mcmVxOyBnLmdhaW4uc2V0VmFsdWVBdFRpbWUodm9sKjAuMTUsIGF1ZGlvQ3R4LmN1cnJlbnRUaW1lKTsgZy5nYWluLmV4cG9uZW50aWFsUmFtcFRvVmFsdWVBdFRpbWUoMC4wMDEsIGF1ZGlvQ3R4LmN1cnJlbnRUaW1lK2R1cik7IG8uY29ubmVjdChnKTsgZy5jb25uZWN0KG1hc3RlckdhaW4pOyBvLnN0YXJ0KCk7IG8uc3RvcChhdWRpb0N0eC5jdXJyZW50VGltZStkdXIpOyB9IGNhdGNoKGUpe30gfQpsZXQgbXV0ZWQgPSBmYWxzZTsKZnVuY3Rpb24gdG9nZ2xlTXV0ZSgpIHsKICBtdXRlZCA9ICFtdXRlZDsKICBpZiAobWFzdGVyR2FpbikgbWFzdGVyR2Fpbi5nYWluLnZhbHVlID0gbXV0ZWQgPyAwIDogdm9sOwp9Cgpjb25zdCBDT0xTID0gMTAsIFJPV1MgPSA2Owpjb25zdCBjYW52YXMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnYycpOwpjb25zdCByZW5kZXJlciA9IG5ldyBUSFJFRS5XZWJHTFJlbmRlcmVyKHsgY2FudmFzLCBhbnRpYWxpYXM6IHRydWUgfSk7CnJlbmRlcmVyLnNldFNpemUod2luZG93LmlubmVyV2lkdGgsIHdpbmRvdy5pbm5lckhlaWdodCAtIDQwKTsKcmVuZGVyZXIuc2V0Q2xlYXJDb2xvcigweDFhMWEyZSk7CnJlbmRlcmVyLnNoYWRvd01hcC5lbmFibGVkID0gdHJ1ZTsKcmVuZGVyZXIuc2hhZG93TWFwLnR5cGUgPSBUSFJFRS5QQ0ZTb2Z0U2hhZG93TWFwOwpjb25zdCBzY2VuZSA9IG5ldyBUSFJFRS5TY2VuZSgpOwpjb25zdCBjYW1lcmEgPSBuZXcgVEhSRUUuUGVyc3BlY3RpdmVDYW1lcmEoNTAsIHdpbmRvdy5pbm5lcldpZHRoIC8gKHdpbmRvdy5pbm5lckhlaWdodCAtIDQwKSwgMC4xLCAxMDApOwpjYW1lcmEucG9zaXRpb24uc2V0KDcsIDksIDExKTsKY2FtZXJhLmxvb2tBdChDT0xTLzIgLSAwLjUsIDAsIFJPV1MvMiAtIDAuNSk7CgovLyBMaWdodGluZwpjb25zdCBhbWJpZW50ID0gbmV3IFRIUkVFLkFtYmllbnRMaWdodCgweGZmZmZmZiwgMC40KTsKc2NlbmUuYWRkKGFtYmllbnQpOwpjb25zdCBoZW1pID0gbmV3IFRIUkVFLkhlbWlzcGhlcmVMaWdodCgweGZmZmZmZiwgMHg0NDQ0NjYsIDAuNSk7CnNjZW5lLmFkZChoZW1pKTsKY29uc3QgZGlyTGlnaHQgPSBuZXcgVEhSRUUuRGlyZWN0aW9uYWxMaWdodCgweGZmZmZmZiwgMC45KTsKZGlyTGlnaHQucG9zaXRpb24uc2V0KDUsIDEwLCA1KTsKZGlyTGlnaHQuY2FzdFNoYWRvdyA9IHRydWU7CmRpckxpZ2h0LnNoYWRvdy5tYXBTaXplLndpZHRoID0gMjA0ODsKZGlyTGlnaHQuc2hhZG93Lm1hcFNpemUuaGVpZ2h0ID0gMjA0ODsKZGlyTGlnaHQuc2hhZG93LmNhbWVyYS5uZWFyID0gMC41OwpkaXJMaWdodC5zaGFkb3cuY2FtZXJhLmZhciA9IDUwOwpkaXJMaWdodC5zaGFkb3cuY2FtZXJhLmxlZnQgPSAtMTA7CmRpckxpZ2h0LnNoYWRvdy5jYW1lcmEucmlnaHQgPSAxMDsKZGlyTGlnaHQuc2hhZG93LmNhbWVyYS50b3AgPSAxMDsKZGlyTGlnaHQuc2hhZG93LmNhbWVyYS5ib3R0b20gPSAtMTA7CnNjZW5lLmFkZChkaXJMaWdodCk7CgovLyBHcmlkIC8gRmxvb3IKY29uc3QgVElMRSA9IDE7Ci8vIEZsb29yIHRleHR1cmUgKGNoZWNrZXJib2FyZCB2aWEgY2FudmFzKQpjb25zdCBmbG9vckNhbnZhcyA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoJ2NhbnZhcycpOwpmbG9vckNhbnZhcy53aWR0aCA9IDI1NjsgZmxvb3JDYW52YXMuaGVpZ2h0ID0gMjU2Owpjb25zdCBmY3R4ID0gZmxvb3JDYW52YXMuZ2V0Q29udGV4dCgnMmQnKTsKZm9yIChsZXQgaT0wO2k8ODtpKyspIGZvciAobGV0IGo9MDtqPDg7aisrKSB7CiAgZmN0eC5maWxsU3R5bGUgPSAoaStqKSUyID09PSAwID8gJyMyYTJhM2UnIDogJyMyMjIyMzYnOwogIGZjdHguZmlsbFJlY3QoaSozMiwgaiozMiwgMzIsIDMyKTsKfQpjb25zdCBmbG9vclRleCA9IG5ldyBUSFJFRS5DYW52YXNUZXh0dXJlKGZsb29yQ2FudmFzKTsKZmxvb3JUZXgud3JhcFMgPSBUSFJFRS5SZXBlYXRXcmFwcGluZzsKZmxvb3JUZXgud3JhcFQgPSBUSFJFRS5SZXBlYXRXcmFwcGluZzsKZmxvb3JUZXgucmVwZWF0LnNldChDT0xTLzIsIFJPV1MvMik7CmNvbnN0IGZsb29yR2VvID0gbmV3IFRIUkVFLlBsYW5lR2VvbWV0cnkoQ09MUywgUk9XUyk7CmNvbnN0IGZsb29yTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgbWFwOiBmbG9vclRleCwgcm91Z2huZXNzOiAwLjggfSk7CmNvbnN0IGZsb29yID0gbmV3IFRIUkVFLk1lc2goZmxvb3JHZW8sIGZsb29yTWF0KTsKZmxvb3Iucm90YXRpb24ueCA9IC1NYXRoLlBJIC8gMjsKZmxvb3IucG9zaXRpb24uc2V0KENPTFMvMiAtIDAuNSwgMCwgUk9XUy8yIC0gMC41KTsKZmxvb3IucmVjZWl2ZVNoYWRvdyA9IHRydWU7CnNjZW5lLmFkZChmbG9vcik7CgovLyBHcmlkIGxpbmVzCmNvbnN0IGdyaWRIZWxwZXIgPSBuZXcgVEhSRUUuR3JpZEhlbHBlcihNYXRoLm1heChDT0xTLCBST1dTKSwgTWF0aC5tYXgoQ09MUywgUk9XUyksIDB4NDQ0NDY2LCAweDMzMzM1NSk7CmdyaWRIZWxwZXIucG9zaXRpb24uc2V0KENPTFMvMiAtIDAuNSwgMC4wMSwgUk9XUy8yIC0gMC41KTsKc2NlbmUuYWRkKGdyaWRIZWxwZXIpOwoKLy8gU3RhdGlvbnMgKDNEIGJveGVzKQpjb25zdCBTVEFUSU9OX0NPTE9SUyA9IHsgdG9tYXRvOjB4ZTIzYjNiLCBsZXR0dWNlOjB4M2Q5ZTVhLCBtZWF0OjB4OGI0YTJiLCBicmVhZDoweGQ5YTE1YiwgZmlzaDoweDdmYjhmZiwgcmljZToweGZmZmZmZiwgcGFzdGE6MHhmNGE0NjAsIGZsb3VyOjB4ZjVmNWRjLCBzdWdhcjoweGZmZmZmZiwgZWdnOjB4ZmZmYWNkLCBtaWxrOjB4ZThmNGY4LCBjb2ZmZWU6MHg2ZjRlMzcsIHRlYToweDdlZTA4Yywgb3JhbmdlOjB4ZmY4YTNkLCBjdXQ6MHg4YjdiZDgsIHN0b3ZlOjB4ZmY4YTNkLCBwbGF0ZToweGNjY2NjYywgc2VydmU6MHg3ZWUwOGMsIHRyYXNoOjB4NTU1NTU1LCBzaW5rOjB4NGE5MGQ5LCBtaXhlcjoweGM4YjZlYSB9Owpjb25zdCBzdGF0aW9ucyA9IFtdOwpjb25zdCBzdGF0aW9uTWFwID0ge307CmZ1bmN0aW9uIGFkZFN0YXRpb24oYywgciwgdHlwZSkgewogIGNvbnN0IGdlbyA9IG5ldyBUSFJFRS5Cb3hHZW9tZXRyeSgwLjgsIDAuNiwgMC44KTsKICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoeyBjb2xvcjogU1RBVElPTl9DT0xPUlNbdHlwZV0gfHwgMHg4ODg4ODgsIHJvdWdobmVzczogMC42LCBtZXRhbG5lc3M6IDAuMSB9KTsKICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpOwogIG1lc2gucG9zaXRpb24uc2V0KGMsIDAuMywgcik7CiAgbWVzaC5jYXN0U2hhZG93ID0gdHJ1ZTsKICBtZXNoLnJlY2VpdmVTaGFkb3cgPSB0cnVlOwogIHNjZW5lLmFkZChtZXNoKTsKICBzdGF0aW9ucy5wdXNoKHsgYywgciwgdHlwZSwgbWVzaCB9KTsKICBzdGF0aW9uTWFwW3IgKyAnLCcgKyBjXSA9IHR5cGU7Cn0KCi8vIERlZmF1bHQga2l0Y2hlbiBsYXlvdXQKY29uc3Qgc3RhdGlvbkxpc3QgPSBbCiAge3I6MSxjOjEsdHlwZTondG9tYXRvJ30se3I6MSxjOjIsdHlwZTonbGV0dHVjZSd9LHtyOjEsYzozLHR5cGU6J21lYXQnfSx7cjoxLGM6NCx0eXBlOidicmVhZCd9LHtyOjEsYzo1LHR5cGU6J2Zpc2gnfSx7cjoxLGM6Nix0eXBlOidyaWNlJ30se3I6MSxjOjcsdHlwZToncGFzdGEnfSx7cjoxLGM6OCx0eXBlOidmbG91cid9LHtyOjEsYzo5LHR5cGU6J3N1Z2FyJ30se3I6MSxjOjEwLHR5cGU6J2VnZyd9LAogIHtyOjIsYzoxLHR5cGU6J21pbGsnfSx7cjoyLGM6Mix0eXBlOidjb2ZmZWUnfSx7cjoyLGM6Myx0eXBlOid0ZWEnfSx7cjoyLGM6NCx0eXBlOidvcmFuZ2UnfSwKICB7cjoyLGM6Nyx0eXBlOidjdXQnfSx7cjozLGM6Nyx0eXBlOidjdXQnfSx7cjo0LGM6Nyx0eXBlOidjdXQnfSwKICB7cjoyLGM6OSx0eXBlOidzdG92ZSd9LHtyOjMsYzo5LHR5cGU6J3N0b3ZlJ30se3I6NCxjOjksdHlwZTonc3RvdmUnfSwKICB7cjo1LGM6MSx0eXBlOidwbGF0ZSd9LHtyOjUsYzoyLHR5cGU6J3BsYXRlJ30se3I6NSxjOjMsdHlwZToncGxhdGUnfSwKICB7cjo1LGM6Nyx0eXBlOidzZXJ2ZSd9LHtyOjUsYzo4LHR5cGU6J3NlcnZlJ30se3I6NSxjOjksdHlwZTonc2VydmUnfSwKICB7cjo1LGM6NSx0eXBlOid0cmFzaCd9LHtyOjUsYzo2LHR5cGU6J3NpbmsnfSx7cjo1LGM6MTAsdHlwZTonbWl4ZXInfSwKXTsKc3RhdGlvbkxpc3QuZm9yRWFjaChzID0+IGFkZFN0YXRpb24ocy5jLCBzLnIsIHMudHlwZSkpOwoKLy8gV2FsbHMKZnVuY3Rpb24gYWRkV2FsbChjLCByKSB7CiAgY29uc3QgZ2VvID0gbmV3IFRIUkVFLkJveEdlb21ldHJ5KDEsIDAuOCwgMSk7CiAgY29uc3QgbWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgY29sb3I6IDB4MmEyYTNlIH0pOwogIGNvbnN0IG1lc2ggPSBuZXcgVEhSRUUuTWVzaChnZW8sIG1hdCk7CiAgbWVzaC5wb3NpdGlvbi5zZXQoYywgMC40LCByKTsKICBtZXNoLmNhc3RTaGFkb3cgPSB0cnVlOwogIG1lc2gucmVjZWl2ZVNoYWRvdyA9IHRydWU7CiAgc2NlbmUuYWRkKG1lc2gpOwp9CmZvciAobGV0IGM9MDtjPENPTFM7YysrKXsgYWRkV2FsbChjLDApOyBhZGRXYWxsKGMsUk9XUy0xKTsgfQpmb3IgKGxldCByPTA7cjxST1dTO3IrKyl7IGFkZFdhbGwoMCxyKTsgYWRkV2FsbChDT0xTLTEscik7IH0KCi8vIERlY29yYXRpb25zOiBjb3VudGVyIHRvcHMsIHBvdHRlZCBwbGFudHMsIHdhbGwgYXJ0CmZ1bmN0aW9uIGFkZENvdW50ZXIoYywgciwgY29sb3IpIHsKICBjb25zdCBnZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMC45LCAwLjEsIDAuOSk7CiAgY29uc3QgbWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgY29sb3I6IGNvbG9yIHx8IDB4ZDljOWEzLCByb3VnaG5lc3M6IDAuNSB9KTsKICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpOwogIG1lc2gucG9zaXRpb24uc2V0KGMsIDAuNjUsIHIpOwogIG1lc2gucmVjZWl2ZVNoYWRvdyA9IHRydWU7CiAgc2NlbmUuYWRkKG1lc2gpOwp9CmZ1bmN0aW9uIGFkZFBsYW50KGMsIHIpIHsKICBjb25zdCBwb3RHZW8gPSBuZXcgVEhSRUUuQ3lsaW5kZXJHZW9tZXRyeSgwLjEyLCAwLjEsIDAuMTUsIDgpOwogIGNvbnN0IHBvdE1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7IGNvbG9yOiAweDhiNGEyYiB9KTsKICBjb25zdCBwb3QgPSBuZXcgVEhSRUUuTWVzaChwb3RHZW8sIHBvdE1hdCk7CiAgcG90LnBvc2l0aW9uLnNldChjLCAwLjA4LCByKTsKICBzY2VuZS5hZGQocG90KTsKICBjb25zdCBsZWF2ZXNHZW8gPSBuZXcgVEhSRUUuQ29uZUdlb21ldHJ5KDAuMTgsIDAuNCwgOCk7CiAgY29uc3QgbGVhdmVzTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgY29sb3I6IDB4M2Q5ZTVhIH0pOwogIGNvbnN0IGxlYXZlcyA9IG5ldyBUSFJFRS5NZXNoKGxlYXZlc0dlbywgbGVhdmVzTWF0KTsKICBsZWF2ZXMucG9zaXRpb24uc2V0KGMsIDAuMzUsIHIpOwogIHNjZW5lLmFkZChsZWF2ZXMpOwp9CmZ1bmN0aW9uIGFkZFNoZWxmKGMsIHIpIHsKICBjb25zdCBnZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMC44LCAwLjA1LCAwLjMpOwogIGNvbnN0IG1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7IGNvbG9yOiAweDVhM2UyYiB9KTsKICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpOwogIG1lc2gucG9zaXRpb24uc2V0KGMsIDAuNywgcik7CiAgc2NlbmUuYWRkKG1lc2gpOwp9Ci8vIGRlY29yYXRpb25zIGFsb25nIHRvcCB3YWxsCmFkZFBsYW50KDEsIDAuNSk7CmFkZFBsYW50KENPTFMtMiwgMC41KTsKYWRkU2hlbGYoMywgMC41KTsKYWRkU2hlbGYoNiwgMC41KTsKYWRkQ291bnRlcigyLCAxLCAweGQ5YzlhMyk7CmFkZENvdW50ZXIoNCwgMSwgMHhkOWM5YTMpOwphZGRDb3VudGVyKDEsIDUsIDB4ZDljOWEzKTsKYWRkQ291bnRlcigzLCA1LCAweGQ5YzlhMyk7CmFkZENvdW50ZXIoNywgNSwgMHhkOWM5YTMpOwphZGRDb3VudGVyKDksIDUsIDB4ZDljOWEzKTsKCi8vIFBsYXllcnMKY29uc3QgcGxheWVyQ29sb3JzID0gWzB4ZmY4ZmIzLCAweDdmYjhmZl07CmNvbnN0IHBsYXllcnMgPSBbXTsKZnVuY3Rpb24gY3JlYXRlUGxheWVyKGNvbG9yLCBuYW1lKSB7CiAgY29uc3QgZ3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTsKICAvLyBib2R5CiAgY29uc3QgYm9keUdlbyA9IG5ldyBUSFJFRS5DeWxpbmRlckdlb21ldHJ5KDAuMjUsIDAuMywgMC44LCA4KTsKICBjb25zdCBib2R5TWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgY29sb3IgfSk7CiAgY29uc3QgYm9keSA9IG5ldyBUSFJFRS5NZXNoKGJvZHlHZW8sIGJvZHlNYXQpOwogIGJvZHkucG9zaXRpb24ueSA9IDAuNDsKICBib2R5LmNhc3RTaGFkb3cgPSB0cnVlOwogIGdyb3VwLmFkZChib2R5KTsKICAvLyBoZWFkCiAgY29uc3QgaGVhZEdlbyA9IG5ldyBUSFJFRS5TcGhlcmVHZW9tZXRyeSgwLjIsIDgsIDgpOwogIGNvbnN0IGhlYWRNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoeyBjb2xvcjogMHhmZmRiYWMgfSk7CiAgY29uc3QgaGVhZCA9IG5ldyBUSFJFRS5NZXNoKGhlYWRHZW8sIGhlYWRNYXQpOwogIGhlYWQucG9zaXRpb24ueSA9IDAuOTU7CiAgaGVhZC5jYXN0U2hhZG93ID0gdHJ1ZTsKICBncm91cC5hZGQoaGVhZCk7CiAgLy8gaGF0CiAgY29uc3QgaGF0R2VvID0gbmV3IFRIUkVFLkNvbmVHZW9tZXRyeSgwLjIyLCAwLjE1LCA4KTsKICBjb25zdCBoYXRNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoeyBjb2xvcjogMHhmZmQxNjYgfSk7CiAgY29uc3QgaGF0ID0gbmV3IFRIUkVFLk1lc2goaGF0R2VvLCBoYXRNYXQpOwogIGhhdC5wb3NpdGlvbi55ID0gMS4xNTsKICBoYXQuY2FzdFNoYWRvdyA9IHRydWU7CiAgZ3JvdXAuYWRkKGhhdCk7CiAgLy8gbGVncwogIGNvbnN0IGxlZ0dlbyA9IG5ldyBUSFJFRS5DeWxpbmRlckdlb21ldHJ5KDAuMDgsIDAuMDgsIDAuNSwgNik7CiAgY29uc3QgbGVnTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHsgY29sb3I6IDB4MzMzMzMzIH0pOwogIGNvbnN0IGxlZ0wgPSBuZXcgVEhSRUUuTWVzaChsZWdHZW8sIGxlZ01hdCk7CiAgbGVnTC5wb3NpdGlvbi5zZXQoLTAuMTIsIC0wLjEsIDApOwogIGxlZ0wuY2FzdFNoYWRvdyA9IHRydWU7CiAgZ3JvdXAuYWRkKGxlZ0wpOwogIGNvbnN0IGxlZ1IgPSBuZXcgVEhSRUUuTWVzaChsZWdHZW8sIGxlZ01hdCk7CiAgbGVnUi5wb3NpdGlvbi5zZXQoMC4xMiwgLTAuMSwgMCk7CiAgbGVnUi5jYXN0U2hhZG93ID0gdHJ1ZTsKICBncm91cC5hZGQobGVnUik7CiAgLy8gYXJtcwogIGNvbnN0IGFybUdlbyA9IG5ldyBUSFJFRS5DeWxpbmRlckdlb21ldHJ5KDAuMDYsIDAuMDYsIDAuNDUsIDYpOwogIGNvbnN0IGFybU1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7IGNvbG9yIH0pOwogIGNvbnN0IGFybUwgPSBuZXcgVEhSRUUuTWVzaChhcm1HZW8sIGFybU1hdCk7CiAgYXJtTC5wb3NpdGlvbi5zZXQoLTAuMzIsIDAuNCwgMCk7CiAgYXJtTC5yb3RhdGlvbi56ID0gMC4zOwogIGFybUwuY2FzdFNoYWRvdyA9IHRydWU7CiAgZ3JvdXAuYWRkKGFybUwpOwogIGNvbnN0IGFybVIgPSBuZXcgVEhSRUUuTWVzaChhcm1HZW8sIGFybU1hdCk7CiAgYXJtUi5wb3NpdGlvbi5zZXQoMC4zMiwgMC40LCAwKTsKICBhcm1SLnJvdGF0aW9uLnogPSAtMC4zOwogIGFybVIuY2FzdFNoYWRvdyA9IHRydWU7CiAgZ3JvdXAuYWRkKGFybVIpOwogIHNjZW5lLmFkZChncm91cCk7CiAgcmV0dXJuIHsgZ3JvdXAsIG5hbWUsIGNvbG9yLCB4OiAxLjUsIHo6IDIuNSwgdng6MCwgdno6MCwgc3BlZWQ6IDQsIGRpcjoge3g6MCwgejoxfSwgaG9sZGluZzogbnVsbCwgY2hvcHBpbmc6IGZhbHNlLCBjaG9wVDogMCwgX2FjdGlvbkhlbGQ6IGZhbHNlLCBfdGhyb3dIZWxkOiBmYWxzZSwgc2VydmVBbmltOiAwLCBsZWdMLCBsZWdSLCBhcm1MLCBhcm1SLCBib2R5LCBoZWFkLCBoYXQgfTsKfQpwbGF5ZXJzLnB1c2goY3JlYXRlUGxheWVyKHBsYXllckNvbG9yc1swXSwgJ1AxJykpOwpwbGF5ZXJzLnB1c2goY3JlYXRlUGxheWVyKHBsYXllckNvbG9yc1sxXSwgJ1AyJykpOwpwbGF5ZXJzWzBdLnggPSAxLjU7IHBsYXllcnNbMF0ueiA9IDIuNTsKcGxheWVyc1sxXS54ID0gQ09MUy0yLjU7IHBsYXllcnNbMV0ueiA9IFJPV1MtMi41OwoKLy8gSXRlbXMKY29uc3QgaXRlbXMgPSBbXTsKY29uc3QgSVRFTV9DT0xPUlMgPSB7IHRvbWF0bzoweGUyM2IzYiwgbGV0dHVjZToweDNkOWU1YSwgbWVhdDoweDhiNGEyYiwgYnJlYWQ6MHhkOWExNWIsIGZpc2g6MHg3ZmI4ZmYsIHJpY2U6MHhmZmZmZmYsIHBhc3RhOjB4ZjRhNDYwLCBmbG91cjoweGY1ZjVkYywgc3VnYXI6MHhmZmZmZmYsIGVnZzoweGZmZmFjZCwgbWlsazoweGU4ZjRmOCwgY29mZmVlOjB4NmY0ZTM3LCB0ZWE6MHg3ZWUwOGMsIG9yYW5nZToweGZmOGEzZCwgcGxhdGU6MHhjY2NjY2MgfTsKZnVuY3Rpb24gY3JlYXRlSXRlbSh0eXBlLCB4LCB6KSB7CiAgY29uc3QgZ2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDAuMTIsIDgsIDgpOwogIGNvbnN0IG1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7IGNvbG9yOiBJVEVNX0NPTE9SU1t0eXBlXSB8fCAweGZmZmZmZiB9KTsKICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpOwogIG1lc2gucG9zaXRpb24uc2V0KHgsIDAuMTUsIHopOwogIHNjZW5lLmFkZChtZXNoKTsKICByZXR1cm4geyB0eXBlLCBzdGF0ZTogJ3JhdycsIHgsIHosIHZ4OjAsIHZ6OjAsIGhlbGRCeTogbnVsbCwgbWVzaCwgY29va1RpbWU6IDAgfTsKfQoKLy8gUGFydGljbGVzIChzbW9rZS9zdGVhbS9maXJlL3NwYXJrKQpjb25zdCBwYXJ0aWNsZXMgPSBbXTsKZnVuY3Rpb24gc3Bhd25QYXJ0aWNsZSh4LCB5LCB6LCB0eXBlKSB7CiAgY29uc3QgZ2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDAuMDUsIDQsIDQpOwogIGNvbnN0IGNvbG9ycyA9IHsgc21va2U6IDB4ODg4ODg4LCBzdGVhbTogMHhmZmZmZmYsIGZpcmU6IDB4ZmY4YTNkLCBzcGFyazogMHhmZmQxNjYsIGhlYXJ0OiAweGZmNGY4Yiwgc3RhcjogMHg3ZWUwOGMgfTsKICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuTWVzaEJhc2ljTWF0ZXJpYWwoeyBjb2xvcjogY29sb3JzW3R5cGVdIHx8IDB4ZmZmZmZmLCB0cmFuc3BhcmVudDogdHJ1ZSwgb3BhY2l0eTogMC45LCBkZXB0aFdyaXRlOiBmYWxzZSB9KTsKICBjb25zdCBtZXNoID0gbmV3IFRIUkVFLk1lc2goZ2VvLCBtYXQpOwogIG1lc2gucG9zaXRpb24uc2V0KHgsIHksIHopOwogIHNjZW5lLmFkZChtZXNoKTsKICBjb25zdCB2eSA9IHR5cGUgPT09ICdmaXJlJyA/IDEuNSA6IHR5cGUgPT09ICdzcGFyaycgPyAyLjAgOiAxLjA7CiAgcGFydGljbGVzLnB1c2goeyBtZXNoLCB2eSwgdng6IChNYXRoLnJhbmRvbSgpLTAuNSkqMC42LCB2ejogKE1hdGgucmFuZG9tKCktMC41KSowLjYsIGxpZmU6IDEuMCwgdHlwZSB9KTsKfQpmdW5jdGlvbiB1cGRhdGVQYXJ0aWNsZXMoZHQpIHsKICBmb3IgKGxldCBpID0gcGFydGljbGVzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7CiAgICBjb25zdCBwID0gcGFydGljbGVzW2ldOwogICAgcC5tZXNoLnBvc2l0aW9uLnggKz0gcC52eCAqIGR0OwogICAgcC5tZXNoLnBvc2l0aW9uLnkgKz0gcC52eSAqIGR0OwogICAgcC5tZXNoLnBvc2l0aW9uLnogKz0gcC52eiAqIGR0OwogICAgcC52eSAtPSAyLjAgKiBkdDsgLy8gZ3Jhdml0eQogICAgcC5saWZlIC09IGR0ICogKHAudHlwZSA9PT0gJ2ZpcmUnID8gMS41IDogcC50eXBlID09PSAnc3BhcmsnID8gMS4yIDogMC45KTsKICAgIHAubWVzaC5tYXRlcmlhbC5vcGFjaXR5ID0gTWF0aC5tYXgoMCwgcC5saWZlKTsKICAgIHAubWVzaC5zY2FsZS5zZXRTY2FsYXIoTWF0aC5tYXgoMC4wMSwgcC5saWZlKSk7CiAgICBpZiAocC5saWZlIDw9IDApIHsgc2NlbmUucmVtb3ZlKHAubWVzaCk7IHBhcnRpY2xlcy5zcGxpY2UoaSwgMSk7IH0KICB9Cn0KZnVuY3Rpb24gZW1pdFN0ZWFtKHgsIHopIHsgZm9yIChsZXQgaT0wO2k8MztpKyspIHNwYXduUGFydGljbGUoeCArIChNYXRoLnJhbmRvbSgpLTAuNSkqMC4zLCAwLjgsIHogKyAoTWF0aC5yYW5kb20oKS0wLjUpKjAuMywgJ3N0ZWFtJyk7IH0KZnVuY3Rpb24gZW1pdFNtb2tlKHgsIHopIHsgZm9yIChsZXQgaT0wO2k8NDtpKyspIHNwYXduUGFydGljbGUoeCArIChNYXRoLnJhbmRvbSgpLTAuNSkqMC4zLCAwLjgsIHogKyAoTWF0aC5yYW5kb20oKS0wLjUpKjAuMywgJ3Ntb2tlJyk7IH0KZnVuY3Rpb24gZW1pdFNwYXJrcyh4LCB6KSB7IGZvciAobGV0IGk9MDtpPDU7aSsrKSBzcGF3blBhcnRpY2xlKHggKyAoTWF0aC5yYW5kb20oKS0wLjUpKjAuMywgMC41LCB6ICsgKE1hdGgucmFuZG9tKCktMC41KSowLjMsICdzcGFyaycpOyB9CmZ1bmN0aW9uIGVtaXRGaXJlKHgsIHopIHsgZm9yIChsZXQgaT0wO2k8MztpKyspIHNwYXduUGFydGljbGUoeCArIChNYXRoLnJhbmRvbSgpLTAuNSkqMC4zLCAwLjcsIHogKyAoTWF0aC5yYW5kb20oKS0wLjUpKjAuMywgJ2ZpcmUnKTsgfQpmdW5jdGlvbiBlbWl0SGVhcnRzKHgsIHopIHsgZm9yIChsZXQgaT0wO2k8NDtpKyspIHNwYXduUGFydGljbGUoeCArIChNYXRoLnJhbmRvbSgpLTAuNSkqMC41LCAwLjgsIHogKyAoTWF0aC5yYW5kb20oKS0wLjUpKjAuNSwgJ2hlYXJ0Jyk7IH0KCi8vIElucHV0CndpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdrZXlkb3duJywgZSA9PiB7IGtleXNbZS5jb2RlXT10cnVlOyBpZiAoWydTcGFjZScsJ0VudGVyJywnU2hpZnRMZWZ0JywnU2hpZnRSaWdodCcsJ0Fycm93VXAnLCdBcnJvd0Rvd24nLCdBcnJvd0xlZnQnLCdBcnJvd1JpZ2h0J10uaW5jbHVkZXMoZS5jb2RlKSkgZS5wcmV2ZW50RGVmYXVsdCgpOyB9KTsKd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleXVwJywgZSA9PiB7IGtleXNbZS5jb2RlXT1mYWxzZTsgfSk7CgovLyBHYW1lIHN0YXRlCmNvbnN0IG9yZGVycyA9IFtdOwpsZXQgb3JkZXJUaW1lciA9IDA7CmxldCBpc0hvc3QgPSBmYWxzZSwgcm9vbUlkID0gbnVsbCwgcm9vbVJlZiA9IG51bGw7CmxldCBndWVzdElucHV0ID0geyB1cDpmYWxzZSwgZG93bjpmYWxzZSwgbGVmdDpmYWxzZSwgcmlnaHQ6ZmFsc2UsIGFjdGlvbjpmYWxzZSwgdGhyb3c6ZmFsc2UgfTsKbGV0IHJlbW90ZVN0YXRlID0gbnVsbCwgbGFzdFN5bmMgPSAwOwpjb25zdCBSRUNJUEVTID0gWwogIHsgbmFtZTon2KjYsdi62LEnLCBuZWVkOlsnYnJlYWQnLCdtZWF0JywndG9tYXRvJ10sIHJld2FyZDo2MCwgY29sb3I6MHhmZmQxNjYgfSwKICB7IG5hbWU6J9iz2YTYt9ipJywgbmVlZDpbJ2xldHR1Y2UnLCd0b21hdG8nXSwgcmV3YXJkOjQwLCBjb2xvcjoweDdlZTA4YyB9LAogIHsgbmFtZTon2K3Ys9in2KEnLCBuZWVkOlsnbWVhdCcsJ3RvbWF0bycsJ3RvbWF0byddLCByZXdhcmQ6NTAsIGNvbG9yOjB4ZmY4ZmIzIH0sCiAgeyBuYW1lOifYs9mI2LTZiicsIG5lZWQ6WydmaXNoJywncmljZSddLCByZXdhcmQ6NzAsIGNvbG9yOjB4N2ZiOGZmIH0sCiAgeyBuYW1lOifYqNmK2KrYstinJywgbmVlZDpbJ2JyZWFkJywnbWVhdCcsJ3RvbWF0bycsJ3RvbWF0byddLCByZXdhcmQ6ODAsIGNvbG9yOjB4ZmY4YTNkIH0sCiAgeyBuYW1lOifZhdi52YPYsdmI2YbYqScsIG5lZWQ6WydwYXN0YScsJ3RvbWF0bycsJ21lYXQnXSwgcmV3YXJkOjY1LCBjb2xvcjoweGZmOGEzZCB9LAogIHsgbmFtZTon2YPYudmD2KknLCBuZWVkOlsnZmxvdXInLCdzdWdhcicsJ2VnZyddLCByZXdhcmQ6OTAsIGNvbG9yOjB4ZmZkMTY2IH0sCiAgeyBuYW1lOifYotmK2LMg2YPYsdmK2YUnLCBuZWVkOlsnbWlsaycsJ3N1Z2FyJ10sIHJld2FyZDo0NSwgY29sb3I6MHg3ZmI4ZmYgfSwKICB7IG5hbWU6J9mC2YfZiNipJywgbmVlZDpbJ2NvZmZlZScsJ3N1Z2FyJ10sIHJld2FyZDozNSwgY29sb3I6MHg4YjRhMmIgfSwKICB7IG5hbWU6J9i02KfZiicsIG5lZWQ6Wyd0ZWEnLCdzdWdhciddLCByZXdhcmQ6MzAsIGNvbG9yOjB4N2VlMDhjIH0sCiAgeyBuYW1lOifYudi12YrYsScsIG5lZWQ6WydvcmFuZ2UnLCdzdWdhciddLCByZXdhcmQ6NDAsIGNvbG9yOjB4ZmZkMTY2IH0sCiAgeyBuYW1lOifYs9in2YbYr9mI2YrYtCcsIG5lZWQ6WydicmVhZCcsJ2xldHR1Y2UnLCd0b21hdG8nXSwgcmV3YXJkOjUwLCBjb2xvcjoweGQ5YTE1YiB9LAogIHsgbmFtZTon2KrYp9mD2YgnLCBuZWVkOlsnYnJlYWQnLCdtZWF0JywnbGV0dHVjZScsJ3RvbWF0byddLCByZXdhcmQ6NzUsIGNvbG9yOjB4ZmY4YTNkIH0sCiAgeyBuYW1lOifYsdin2YXZhicsIG5lZWQ6WydwYXN0YScsJ21lYXQnLCdlZ2cnXSwgcmV3YXJkOjg1LCBjb2xvcjoweGZmOGZiMyB9LApdOwoKZnVuY3Rpb24gaXNXYWxsKGMsIHIpIHsgcmV0dXJuIGMgPCAwIHx8IHIgPCAwIHx8IGMgPj0gQ09MUyB8fCByID49IFJPV1MgfHwgKHN0YXRpb25NYXBbcisnLCcrY10gPT09IHVuZGVmaW5lZCAmJiAoYz09PTB8fHI9PT0wfHxjPT09Q09MUy0xfHxyPT09Uk9XUy0xKSk7IH0KZnVuY3Rpb24gc3RhdGlvbkF0KGMsIHIpIHsgcmV0dXJuIHN0YXRpb25NYXBbcisnLCcrY10gfHwgbnVsbDsgfQoKZnVuY3Rpb24gc3Bhd25PcmRlcigpIHsKICBjb25zdCByZWNpcGUgPSBSRUNJUEVTW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSpSRUNJUEVTLmxlbmd0aCldOwogIG9yZGVycy5wdXNoKHsgcmVjaXBlLCB0aW1lOiAyNSArIE1hdGgucmFuZG9tKCkqMTAsIG1heFRpbWU6IDMwLCByZXdhcmQ6IHJlY2lwZS5yZXdhcmQgfSk7CiAgaWYgKG9yZGVycy5sZW5ndGggPiA1KSBvcmRlcnMuc2hpZnQoKTsKICByZW5kZXJPcmRlcnMoKTsKfQpmdW5jdGlvbiByZW5kZXJPcmRlcnMoKSB7CiAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ29yZGVycycpLmlubmVySFRNTCA9IG9yZGVycy5tYXAobyA9PiB7CiAgICBjb25zdCBwY3QgPSBNYXRoLm1heCgwLCBvLnRpbWUvby5tYXhUaW1lKjEwMCk7CiAgICBjb25zdCBjbHMgPSBwY3QgPCAzMCA/ICdkYW5nZXInIDogJyc7CiAgICByZXR1cm4gYDxkaXYgY2xhc3M9Im9yZGVyICR7Y2xzfSI+JHtvLnJlY2lwZS5uYW1lfSA8ZGl2IGNsYXNzPSJiYXIiPjxpIHN0eWxlPSJ3aWR0aDoke3BjdH0lIj48L2k+PC9kaXY+PC9kaXY+YDsKICB9KS5qb2luKCcnKTsKfQoKZnVuY3Rpb24gdXBkYXRlKGR0KSB7CiAgaWYgKCFnYW1lUnVubmluZykgcmV0dXJuOwogIHVwZGF0ZVBhcnRpY2xlcyhkdCk7CiAgaWYgKCFpc0hvc3QgJiYgcmVtb3RlU3RhdGUpIHsKICAgIC8vIHJlY29ubmVjdGlvbiBjaGVjawogICAgaWYgKERhdGUubm93KCkgLSBsYXN0U3RhdGVVcGRhdGUgPiAzMDAwKSB7CiAgICAgIHNjaGVkdWxlUmVjb25uZWN0KCk7CiAgICAgIGlmIChEYXRlLm5vdygpIC0gbGFzdFN0YXRlVXBkYXRlID4gMTUwMDApIHsKICAgICAgICBnYW1lUnVubmluZyA9IGZhbHNlOwogICAgICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdvdlRpdGxlJykudGV4dENvbnRlbnQgPSAn2YHZgtivINin2YTYp9iq2LXYp9mEJzsKICAgICAgICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnb3ZTdWInKS50ZXh0Q29udGVudCA9ICdIb3N0IGRpc2Nvbm5lY3RlZCc7CiAgICAgICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ292ZXJsYXknKS5jbGFzc0xpc3QuYWRkKCdzaG93Jyk7CiAgICAgIH0KICAgIH0KICAgIHNjb3JlID0gcmVtb3RlU3RhdGUuc2NvcmUgfHwgc2NvcmU7CiAgICB0aW1lTGVmdCA9IHJlbW90ZVN0YXRlLnRpbWVMZWZ0IHx8IHRpbWVMZWZ0OwogICAgb3JkZXJzID0gcmVtb3RlU3RhdGUub3JkZXJzIHx8IG9yZGVyczsKICAgIGNvbnN0IHJlbW90ZUl0ZW1zID0gcmVtb3RlU3RhdGUuaXRlbXMgfHwgW107CiAgICAvLyBlbnN1cmUgZ3Vlc3QgaGFzIG1lc2hlcyBmb3IgYWxsIHJlbW90ZSBpdGVtcwogICAgcmVtb3RlSXRlbXMuZm9yRWFjaCgocml0LCBpKSA9PiB7CiAgICAgIGlmICghaXRlbXNbaV0pIHsKICAgICAgICBjb25zdCBpdCA9IGNyZWF0ZUl0ZW0ocml0LnR5cGUgfHwgJ3RvbWF0bycsIHJpdC54LCByaXQueik7CiAgICAgICAgaXQuaGVsZEJ5ID0gcml0LmhlbGRCeTsKICAgICAgICBpdGVtc1tpXSA9IGl0OwogICAgICB9CiAgICAgIGl0ZW1zW2ldLnggPSByaXQueDsgaXRlbXNbaV0ueiA9IHJpdC56OyBpdGVtc1tpXS5zdGF0ZSA9IHJpdC5zdGF0ZTsKICAgICAgaXRlbXNbaV0ubWVzaC5wb3NpdGlvbi5zZXQocml0LngsIDAuNiwgcml0LnopOwogICAgICBpdGVtc1tpXS5oZWxkQnkgPSByaXQuaGVsZEJ5OwogICAgfSk7CiAgICAvLyB1cGRhdGUgcGxheWVycwogICAgKHJlbW90ZVN0YXRlLnBsYXllcnMgfHwgW10pLmZvckVhY2goKHAsIGkpID0+IHsKICAgICAgaWYgKHBsYXllcnNbaV0pIHsKICAgICAgICBwbGF5ZXJzW2ldLnggPSBwLng7IHBsYXllcnNbaV0ueiA9IHAuejsKICAgICAgICBwbGF5ZXJzW2ldLmdyb3VwLnBvc2l0aW9uLnNldChwLngsIDAuNSwgcC56KTsKICAgICAgICBwbGF5ZXJzW2ldLmhvbGRpbmcgPSBwLmhvbGRpbmc7CiAgICAgIH0KICAgIH0pOwogICAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Njb3JlJykudGV4dENvbnRlbnQgPSBzY29yZTsKICAgIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd0aW1lJykudGV4dENvbnRlbnQgPSBNYXRoLmNlaWwodGltZUxlZnQpOwogICAgcmV0dXJuOwogIH0KICBpZiAoIWlzSG9zdCkgcmV0dXJuOwogIHRpbWVMZWZ0IC09IGR0OwogIGlmICh0aW1lTGVmdCA8PSAwKSB7IGVuZEdhbWUoKTsgcmV0dXJuOyB9CgogIGNvbnN0IGlucHV0cyA9IFsKICAgIHsgdXA6J0tleVcnLCBkb3duOidLZXlTJywgbGVmdDonS2V5QScsIHJpZ2h0OidLZXlEJywgYWN0aW9uOidTcGFjZScsIHRocm93OidLZXlRJyB9LAogICAgeyB1cDonQXJyb3dVcCcsIGRvd246J0Fycm93RG93bicsIGxlZnQ6J0Fycm93TGVmdCcsIHJpZ2h0OidBcnJvd1JpZ2h0JywgYWN0aW9uOidFbnRlcicsIHRocm93OidTaGlmdExlZnQnIH0sCiAgXTsKCiAgcGxheWVycy5mb3JFYWNoKChwLCBpZHgpID0+IHsKICAgIGNvbnN0IGlucCA9IGlucHV0c1tpZHhdOwogICAgbGV0IGR4PTAsIGR6PTA7CiAgICBpZiAoa2V5c1tpbnAudXBdKSBkej0tMTsgaWYgKGtleXNbaW5wLmRvd25dKSBkej0xOwogICAgaWYgKGtleXNbaW5wLmxlZnRdKSBkeD0tMTsgaWYgKGtleXNbaW5wLnJpZ2h0XSkgZHg9MTsKICAgIGlmIChkeHx8ZHopIHsgY29uc3QgbGVuPU1hdGguaHlwb3QoZHgsZHopOyBwLnZ4PWR4L2xlbio0OyBwLnZ6PWR6L2xlbio0OyBwLmRpcj17eDpkeC9sZW4sIHo6ZHovbGVufTsgfQogICAgZWxzZSB7IHAudng9MDsgcC52ej0wOyB9CiAgICBsZXQgbnggPSBwLnggKyBwLnZ4KmR0LCBueiA9IHAueiArIHAudnoqZHQ7CiAgICBjb25zdCBjMSA9IE1hdGguZmxvb3IobngpLCByMSA9IE1hdGguZmxvb3IocC56KTsKICAgIGlmIChjMTwwfHxyMTwwfHxjMT49Q09MU3x8cjE+PVJPV1N8fHN0YXRpb25NYXBbcjErJywnK2MxXSkgbnggPSBwLng7CiAgICBjb25zdCBjMiA9IE1hdGguZmxvb3IocC54KSwgcjIgPSBNYXRoLmZsb29yKG56KTsKICAgIGlmIChjMjwwfHxyMjwwfHxjMj49Q09MU3x8cjI+PVJPV1N8fHN0YXRpb25NYXBbcjIrJywnK2MyXSkgbnogPSBwLno7CiAgICBwLnggPSBNYXRoLm1heCgwLjUsIE1hdGgubWluKENPTFMtMS41LCBueCkpOwogICAgcC56ID0gTWF0aC5tYXgoMC41LCBNYXRoLm1pbihST1dTLTEuNSwgbnopKTsKICAgIHAuZ3JvdXAucG9zaXRpb24uc2V0KHAueCwgMC41LCBwLnopOwogICAgLy8gZmFjZSBkaXJlY3Rpb24KICAgIGlmIChwLnZ4IHx8IHAudnopIHAuZ3JvdXAucm90YXRpb24ueSA9IE1hdGguYXRhbjIocC52eCwgcC52eik7CiAgICAvLyBhbmltYXRpb24KICAgIGNvbnN0IG1vdmluZyA9IChNYXRoLmFicyhwLnZ4KSArIE1hdGguYWJzKHAudnopKSA+IDAuMTsKICAgIGNvbnN0IHQgPSBwZXJmb3JtYW5jZS5ub3coKSAqIDAuMDA2OwogICAgY29uc3QgYm9iID0gbW92aW5nID8gTWF0aC5zaW4odCo4KSowLjA4IDogTWF0aC5zaW4odCoyKSowLjAzOwogICAgcC5ncm91cC5wb3NpdGlvbi55ID0gMC41ICsgYm9iOwogICAgaWYgKG1vdmluZykgewogICAgICBjb25zdCBzd2luZyA9IE1hdGguc2luKHQqMTApKjAuNTsKICAgICAgcC5sZWdMLnJvdGF0aW9uLnggPSBzd2luZzsKICAgICAgcC5sZWdSLnJvdGF0aW9uLnggPSAtc3dpbmc7CiAgICAgIHAuYXJtTC5yb3RhdGlvbi54ID0gLXN3aW5nKjAuNjsKICAgICAgcC5hcm1SLnJvdGF0aW9uLnggPSBzd2luZyowLjY7CiAgICB9IGVsc2UgewogICAgICBwLmxlZ0wucm90YXRpb24ueCA9IDA7CiAgICAgIHAubGVnUi5yb3RhdGlvbi54ID0gMDsKICAgICAgcC5hcm1MLnJvdGF0aW9uLnggPSAwOwogICAgICBwLmFybVIucm90YXRpb24ueCA9IDA7CiAgICAgIC8vIGlkbGUgYnJlYXRoaW5nCiAgICAgIHAuYm9keS5zY2FsZS55ID0gMSArIE1hdGguc2luKHQqMikqMC4wMzsKICAgIH0KICAgIGlmIChwLnNlcnZlQW5pbSAmJiBwLnNlcnZlQW5pbSA+IDApIHsKICAgICAgcC5zZXJ2ZUFuaW0gLT0gZHQgKiAyOwogICAgICBwLmFybUwucm90YXRpb24ueCA9IC1NYXRoLlBJICogMC44ICogTWF0aC5zaW4oTWF0aC5tYXgoMCwgcC5zZXJ2ZUFuaW0pICogTWF0aC5QSSk7CiAgICAgIHAuYXJtUi5yb3RhdGlvbi54ID0gLU1hdGguUEkgKiAwLjggKiBNYXRoLnNpbihNYXRoLm1heCgwLCBwLnNlcnZlQW5pbSkgKiBNYXRoLlBJKTsKICAgICAgcC5ib2R5LnNjYWxlLnkgPSAxICsgTWF0aC5zaW4oTWF0aC5tYXgoMCwgcC5zZXJ2ZUFuaW0pICogTWF0aC5QSSkgKiAwLjE7CiAgICB9CiAgICBpZiAocC5jaG9wcGluZykgewogICAgICBjb25zdCBhcm1BbmdsZSA9IC1NYXRoLlBJLzIgKyBwLmNob3BUKk1hdGguUEkqMjsKICAgICAgcC5hcm1SLnJvdGF0aW9uLnggPSBhcm1BbmdsZTsKICAgICAgLy8gZHVzdAogICAgICBpZiAoTWF0aC5yYW5kb20oKSA8IDAuMykgZW1pdFNwYXJrcyhwLngsIHAueik7CiAgICB9CgogICAgLy8gYWN0aW9uCiAgICBpZiAoa2V5c1tpbnAuYWN0aW9uXSAmJiAhcC5fYWN0aW9uSGVsZCkgewogICAgICBwLl9hY3Rpb25IZWxkID0gdHJ1ZTsKICAgICAgZG9BY3Rpb24ocCwgaWR4KTsKICAgIH0KICAgIGlmICgha2V5c1tpbnAuYWN0aW9uXSkgcC5fYWN0aW9uSGVsZCA9IGZhbHNlOwogIH0pOwoKICAvLyBjaG9wIHByb2dyZXNzCiAgcGxheWVycy5mb3JFYWNoKHAgPT4gewogICAgaWYgKHAuY2hvcHBpbmcpIHsKICAgICAgcC5jaG9wVCArPSBkdDsKICAgICAgaWYgKHAuY2hvcFQgPj0gMS4wKSB7CiAgICAgICAgY29uc3QgaXQgPSBwLmhvbGRpbmc7CiAgICAgICAgaWYgKGl0ICYmIGl0LnN0YXRlID09PSAncmF3JykgeyBpdC5zdGF0ZSA9ICdjaG9wcGVkJzsgaXQubWVzaC5tYXRlcmlhbC5jb2xvci5zZXRIZXgoMHhmZmZmZmYpOyBlbWl0U3BhcmtzKHAueCwgcC56KTsgYmVlcCg2MDAsIDAuMDYpOyB9CiAgICAgICAgcC5jaG9wcGluZyA9IGZhbHNlOyBwLmNob3BUID0gMDsKICAgICAgfQogICAgfQogIH0pOwogIC8vIGl0ZW1zIGZvbGxvdyArIGNvb2tpbmcKICBpdGVtcy5mb3JFYWNoKGl0ID0+IHsKICAgIGlmIChpdC5oZWxkQnkgIT09IG51bGwpIHsKICAgICAgY29uc3QgcCA9IHBsYXllcnNbaXQuaGVsZEJ5XTsKICAgICAgaXQueCA9IHAueCArIHAuZGlyLngqMC41OwogICAgICBpdC56ID0gcC56ICsgcC5kaXIueiowLjU7CiAgICAgIGl0Lm1lc2gucG9zaXRpb24uc2V0KGl0LngsIDAuNiwgaXQueik7CiAgICB9CiAgICBpZiAoaXQuc3RhdGUgPT09ICdjb29raW5nJykgewogICAgICBpdC5jb29rVGltZSArPSBkdDsKICAgICAgaWYgKGl0LmNvb2tUaW1lID49IDQpIHsgaXQuc3RhdGUgPSAnY29va2VkJzsgaXQuY29va1RpbWUgPSAwOyBpdC5tZXNoLm1hdGVyaWFsLmNvbG9yLnNldEhleCgweGZmZDE2Nik7IGJlZXAoNjYwLCAwLjA4KTsgfQogICAgfQogICAgaWYgKGl0LnN0YXRlID09PSAnY29va2VkJykgewogICAgICBpdC5jb29rVGltZSArPSBkdDsKICAgICAgaWYgKGl0LmNvb2tUaW1lID49IDYpIHsgaXQuc3RhdGUgPSAnYnVybmVkJzsgaXQuY29va1RpbWUgPSAwOyBpdC5tZXNoLm1hdGVyaWFsLmNvbG9yLnNldEhleCgweDMzMzMzMyk7IGJlZXAoMjAwLCAwLjEsICdzYXd0b290aCcpOyB9CiAgICB9CiAgfSk7CgogIC8vIHN0ZWFtIGZyb20gY29va2luZyBpdGVtcwogIGl0ZW1zLmZvckVhY2goaXQgPT4gewogICAgaWYgKGl0LnN0YXRlID09PSAnY29va2luZycpIHsgZW1pdFN0ZWFtKGl0LngsIGl0LnopOyBpZiAoTWF0aC5yYW5kb20oKSA8IDAuNCkgZW1pdEZpcmUoaXQueCwgaXQueik7IH0KICAgIGlmIChpdC5zdGF0ZSA9PT0gJ2J1cm5lZCcpIGVtaXRTbW9rZShpdC54LCBpdC56KTsKICB9KTsKCiAgLy8gb3JkZXJzCiAgb3JkZXJUaW1lciAtPSBkdDsKICBpZiAob3JkZXJUaW1lciA8PSAwKSB7IHNwYXduT3JkZXIoKTsgb3JkZXJUaW1lciA9IDQgKyBNYXRoLnJhbmRvbSgpKjM7IGJlZXAoNDQwLCAwLjA1KTsgfQogIG9yZGVycy5mb3JFYWNoKG8gPT4geyBvLnRpbWUgLT0gZHQ7IH0pOwogIGNvbnN0IGxvc3QgPSBvcmRlcnMuZmlsdGVyKG8gPT4gby50aW1lIDw9IDApLmxlbmd0aDsKICBpZiAobG9zdCA+IDApIGJlZXAoMTgwLCAwLjE1LCAnc2F3dG9vdGgnKTsKICBvcmRlcnMgPSBvcmRlcnMuZmlsdGVyKG8gPT4gby50aW1lID4gMCk7CgogIGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdzY29yZScpLnRleHRDb250ZW50ID0gc2NvcmU7CiAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3RpbWUnKS50ZXh0Q29udGVudCA9IE1hdGguY2VpbCh0aW1lTGVmdCk7CiAgcmVuZGVyT3JkZXJzKCk7Cn0KCmZ1bmN0aW9uIGRvQWN0aW9uKHAsIGlkeCkgewogIGNvbnN0IHRjID0gTWF0aC5yb3VuZChwLngpLCB0ciA9IE1hdGgucm91bmQocC56KTsKICBjb25zdCBmYyA9IHRjICsgTWF0aC5yb3VuZChwLmRpci54KSwgZnIgPSB0ciArIE1hdGgucm91bmQocC5kaXIueik7CiAgY29uc3Qgc3QgPSBzdGF0aW9uTWFwW2ZyKycsJytmY107CiAgaWYgKCFzdCkgcmV0dXJuOwogIGlmIChbJ3RvbWF0bycsJ2xldHR1Y2UnLCdtZWF0JywnYnJlYWQnLCdmaXNoJywncmljZScsJ3Bhc3RhJywnZmxvdXInLCdzdWdhcicsJ2VnZycsJ21pbGsnLCdjb2ZmZWUnLCd0ZWEnLCdvcmFuZ2UnXS5pbmNsdWRlcyhzdCkpIHsKICAgIGlmICghcC5ob2xkaW5nKSB7CiAgICAgIGNvbnN0IGl0ID0gY3JlYXRlSXRlbShzdCwgcC54LCBwLnopOwogICAgICBpdC5oZWxkQnkgPSBpZHg7IHAuaG9sZGluZyA9IGl0OwogICAgICBiZWVwKDUwMCwgMC4wNSk7CiAgICB9CiAgfSBlbHNlIGlmIChzdCA9PT0gJ2N1dCcpIHsKICAgIGlmIChwLmhvbGRpbmcgJiYgcC5ob2xkaW5nLnN0YXRlID09PSAncmF3JykgewogICAgICAvLyBjaG9wOiBob2xkIGFjdGlvbiAoaGFuZGxlZCBpbiB1cGRhdGUgdmlhIF9jaG9wcGluZyBmbGFnKQogICAgICBwLmNob3BwaW5nID0gdHJ1ZTsgcC5jaG9wVCA9IDA7CiAgICB9IGVsc2UgaWYgKHAuaG9sZGluZykgewogICAgICBwLmhvbGRpbmcuaGVsZEJ5ID0gbnVsbDsgcC5ob2xkaW5nID0gbnVsbDsKICAgIH0gZWxzZSB7CiAgICAgIC8vIHBpY2sgdXAgZnJvbSBib2FyZAogICAgICBjb25zdCBvbkJvYXJkID0gaXRlbXMuZmluZChpdCA9PiAhaXQuaGVsZEJ5ICYmIE1hdGgucm91bmQoaXQueCk9PT1mYyAmJiBNYXRoLnJvdW5kKGl0LnopPT09ZnIpOwogICAgICBpZiAob25Cb2FyZCkgeyBvbkJvYXJkLmhlbGRCeSA9IGlkeDsgcC5ob2xkaW5nID0gb25Cb2FyZDsgfQogICAgfQogIH0gZWxzZSBpZiAoc3QgPT09ICdzdG92ZScpIHsKICAgIGlmIChwLmhvbGRpbmcgJiYgKHAuaG9sZGluZy5zdGF0ZSA9PT0gJ3JhdycgfHwgcC5ob2xkaW5nLnN0YXRlID09PSAnY2hvcHBlZCcpKSB7CiAgICAgIHAuaG9sZGluZy5oZWxkQnkgPSBudWxsOwogICAgICBjb25zdCBpdCA9IHAuaG9sZGluZzsgcC5ob2xkaW5nID0gbnVsbDsKICAgICAgaXQuc3RhdGUgPSAnY29va2luZyc7IGl0LmNvb2tUaW1lID0gMDsKICAgICAgaXQubWVzaC5tYXRlcmlhbC5jb2xvci5zZXRIZXgoMHhmZjhhM2QpOwogICAgICBiZWVwKDMwMCwgMC4wNik7CiAgICB9IGVsc2UgewogICAgICBjb25zdCBvblN0b3ZlID0gaXRlbXMuZmluZChpdCA9PiAhaXQuaGVsZEJ5ICYmIE1hdGgucm91bmQoaXQueCk9PT1mYyAmJiBNYXRoLnJvdW5kKGl0LnopPT09ZnIgJiYgKGl0LnN0YXRlPT09J2Nvb2tlZCd8fGl0LnN0YXRlPT09J2J1cm5lZCcpKTsKICAgICAgaWYgKG9uU3RvdmUpIHsgb25TdG92ZS5oZWxkQnkgPSBpZHg7IHAuaG9sZGluZyA9IG9uU3RvdmU7IH0KICAgIH0KICB9IGVsc2UgaWYgKHN0ID09PSAncGxhdGUnKSB7CiAgICBpZiAoIXAuaG9sZGluZykgewogICAgICBjb25zdCBpdCA9IGNyZWF0ZUl0ZW0oJ3BsYXRlJywgcC54LCBwLnopOwogICAgICBpdC5oZWxkQnkgPSBpZHg7IHAuaG9sZGluZyA9IGl0OwogICAgfQogIH0gZWxzZSBpZiAoc3QgPT09ICdzZXJ2ZScpIHsKICAgIGlmIChwLmhvbGRpbmcgJiYgcC5ob2xkaW5nLnR5cGUgPT09ICdwbGF0ZScpIHsKICAgICAgY29uc3QgY29va2VkRm9vZCA9IGl0ZW1zLmZpbmQoaXQgPT4gIWl0LmhlbGRCeSAmJiBpdC5zdGF0ZT09PSdjb29rZWQnICYmIE1hdGguaHlwb3QoaXQueC1wLngsIGl0LnotcC56KSA8IDEuNSk7CiAgICAgIGlmIChjb29rZWRGb29kKSB7CiAgICAgICAgY29uc3QgZm9vZFR5cGUgPSBjb29rZWRGb29kLnR5cGU7CiAgICAgICAgbGV0IG1hdGNoZWQgPSBvcmRlcnMuZmluZChvID0+IG8ucmVjaXBlLm5lZWQuaW5jbHVkZXMoZm9vZFR5cGUpKTsKICAgICAgICBpZiAobWF0Y2hlZCkgewogICAgICAgICAgc2NvcmUgKz0gbWF0Y2hlZC5yZXdhcmQ7CiAgICAgICAgICBvcmRlcnMgPSBvcmRlcnMuZmlsdGVyKG8gPT4gbyAhPT0gbWF0Y2hlZCk7CiAgICAgICAgICAvLyByZW1vdmUgZm9vZCBhbmQgcGxhdGUgbWVzaAogICAgICAgICAgc2NlbmUucmVtb3ZlKGNvb2tlZEZvb2QubWVzaCk7CiAgICAgICAgICBzY2VuZS5yZW1vdmUocC5ob2xkaW5nLm1lc2gpOwogICAgICAgICAgaXRlbXMgPSBpdGVtcy5maWx0ZXIoaXQgPT4gaXQgIT09IGNvb2tlZEZvb2QgJiYgaXQgIT09IHAuaG9sZGluZyk7CiAgICAgICAgICBwLmhvbGRpbmcgPSBudWxsOwogICAgICAgICAgcC5zZXJ2ZUFuaW0gPSAxLjA7IC8vIHRyaWdnZXIgY2VsZWJyYXRpb24KICAgICAgICAgIGVtaXRIZWFydHMocC54LCBwLnopOwogICAgICAgICAgYmVlcCg4ODAsIDAuMTIpOyBiZWVwKDExMDAsIDAuMSwgJ3RyaWFuZ2xlJyk7CiAgICAgICAgfQogICAgICB9CiAgICB9CiAgfSBlbHNlIGlmIChzdCA9PT0gJ3RyYXNoJykgewogICAgaWYgKHAuaG9sZGluZykgewogICAgICBjb25zdCBpdCA9IHAuaG9sZGluZzsgcC5ob2xkaW5nID0gbnVsbDsKICAgICAgc2NlbmUucmVtb3ZlKGl0Lm1lc2gpOwogICAgICBpdGVtcyA9IGl0ZW1zLmZpbHRlcih4ID0+IHggIT09IGl0KTsKICAgICAgYmVlcCgxNTAsIDAuMDgsICdzYXd0b290aCcpOwogICAgfQogIH0gZWxzZSBpZiAoc3QgPT09ICdzaW5rJykgewogICAgaWYgKHAuaG9sZGluZyAmJiBwLmhvbGRpbmcudHlwZSA9PT0gJ3BsYXRlJyAmJiBwLmhvbGRpbmcuc3RhdGUgIT09ICdjbGVhbicpIHsKICAgICAgcC5ob2xkaW5nLnN0YXRlID0gJ2NsZWFuJzsKICAgIH0KICB9IGVsc2UgaWYgKHN0ID09PSAnbWl4ZXInKSB7CiAgICBpZiAocC5ob2xkaW5nICYmIHAuaG9sZGluZy5zdGF0ZSA9PT0gJ3JhdycpIHsKICAgICAgcC5jaG9wcGluZyA9IHRydWU7IHAuY2hvcFQgPSAwOwogICAgfQogIH0KfQoKZnVuY3Rpb24gbG9vcCh0cykgewogIGlmICghbGFzdFRpbWUpIGxhc3RUaW1lID0gdHM7CiAgY29uc3QgZHQgPSBNYXRoLm1pbigwLjA1LCAodHMtbGFzdFRpbWUpLzEwMDApOwogIGxhc3RUaW1lID0gdHM7CiAgdXBkYXRlKGR0KTsKICByZW5kZXJlci5yZW5kZXIoc2NlbmUsIGNhbWVyYSk7CiAgcmVxdWVzdEFuaW1hdGlvbkZyYW1lKGxvb3ApOwp9CgpmdW5jdGlvbiBjcmVhdGVSb29tKCkgewogIHJvb21JZCA9IGRiLnJlZigna2l0Y2hlbi9yb29tcycpLnB1c2goKS5rZXk7CiAgcm9vbVJlZiA9IGRiLnJlZigna2l0Y2hlbi9yb29tcy8nICsgcm9vbUlkKTsKICBpc0hvc3QgPSB0cnVlOwogIHJvb21SZWYuc2V0KHsgaG9zdDogJ2hvc3QnLCBndWVzdDogbnVsbCwgc3RhdGU6IG51bGwsIGlucHV0OiBudWxsLCBjcmVhdGVkOiBEYXRlLm5vdygpIH0pOwogIHJvb21SZWYuY2hpbGQoJ2d1ZXN0Jykub24oJ3ZhbHVlJywgc25hcCA9PiB7CiAgICBpZiAoc25hcC52YWwoKSkgeyBzdGFydE9ubGluZUdhbWUoKTsgfQogIH0pOwogIHJvb21SZWYuY2hpbGQoJ2lucHV0Jykub24oJ3ZhbHVlJywgc25hcCA9PiB7CiAgICBjb25zdCBpbnAgPSBzbmFwLnZhbCgpOwogICAgaWYgKGlucCkgZ3Vlc3RJbnB1dCA9IGlucDsKICB9KTsKICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnb3ZUaXRsZScpLnRleHRDb250ZW50ID0gJ9i62LHZgdipOiAnICsgcm9vbUlkLnNsaWNlKDAsNikudG9VcHBlckNhc2UoKTsKICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnb3ZTdWInKS50ZXh0Q29udGVudCA9ICfYtNin2LHZgyDYp9mE2LHZhdiyINmF2Lkg2KfZhNmE2KfYudioINin2YTYq9in2YbbjCc7CiAgY29uc3QgcmkgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncm9vbUluZm8nKTsKICBpZiAocmkpIHsgcmkuc3R5bGUuZGlzcGxheSA9ICdibG9jayc7IHJpLnRleHRDb250ZW50ID0gJ9i62LHZgdipOiAnICsgcm9vbUlkLnNsaWNlKDAsNikudG9VcHBlckNhc2UoKTsgfQp9CmZ1bmN0aW9uIGpvaW5Sb29tKCkgewogIGNvbnN0IGNvZGUgPSBwcm9tcHQoJ9ij2K/YrtmEINix2YXYsiDYp9mE2LrYsdmB2Kk6Jyk7CiAgaWYgKCFjb2RlKSByZXR1cm47CiAgZGIucmVmKCdraXRjaGVuL3Jvb21zJykub25jZSgndmFsdWUnLCBzbmFwID0+IHsKICAgIGNvbnN0IHJvb21zID0gc25hcC52YWwoKSB8fCB7fTsKICAgIGxldCBmb3VuZCA9IG51bGw7CiAgICBmb3IgKGNvbnN0IGsgaW4gcm9vbXMpIHsgaWYgKGsuc2xpY2UoMCw2KS50b1VwcGVyQ2FzZSgpID09PSBjb2RlLnRvVXBwZXJDYXNlKCkpIHsgZm91bmQgPSBrOyBicmVhazsgfSB9CiAgICBpZiAoIWZvdW5kKSB7IGFsZXJ0KCfYutix2YHYqSDYutmK2LEg2YXZiNis2YjYr9ipJyk7IHJldHVybjsgfQogICAgcm9vbUlkID0gZm91bmQ7CiAgICByb29tUmVmID0gZGIucmVmKCdraXRjaGVuL3Jvb21zLycgKyByb29tSWQpOwogICAgaXNIb3N0ID0gZmFsc2U7CiAgICByb29tUmVmLmNoaWxkKCdndWVzdCcpLnNldCgnZ3Vlc3QnKTsKICAgIHJvb21SZWYuY2hpbGQoJ3N0YXRlJykub24oJ3ZhbHVlJywgc25hcCA9PiB7CiAgICAgIGNvbnN0IHN0ID0gc25hcC52YWwoKTsKICAgICAgaWYgKHN0KSBhcHBseVJlbW90ZVN0YXRlKHN0KTsKICAgIH0pOwogICAgc3RhcnRHdWVzdEdhbWUoKTsKICAgIGNvbnN0IHJpID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Jvb21JbmZvJyk7CiAgICBpZiAocmkpIHsgcmkuc3R5bGUuZGlzcGxheSA9ICdibG9jayc7IHJpLnRleHRDb250ZW50ID0gJ9mF2KrYtdmEOiAnICsgY29kZS50b1VwcGVyQ2FzZSgpOyB9CiAgfSk7Cn0KZnVuY3Rpb24gc3RhcnRPbmxpbmVHYW1lKCkgewogIGlmICghaXNIb3N0KSByZXR1cm47CiAgaXNIb3N0ID0gdHJ1ZTsgZ2FtZVJ1bm5pbmcgPSB0cnVlOyBsYXN0VGltZSA9IDA7CiAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ292ZXJsYXknKS5jbGFzc0xpc3QucmVtb3ZlKCdzaG93Jyk7CiAgLy8gc3luYyBsb29wCiAgc2V0SW50ZXJ2YWwoKCkgPT4gewogICAgaWYgKCFnYW1lUnVubmluZyB8fCAhaXNIb3N0KSByZXR1cm47CiAgICByb29tUmVmLmNoaWxkKCdzdGF0ZScpLnNldCh7CiAgICAgIHBsYXllcnM6IHBsYXllcnMubWFwKHAgPT4gKHsgeDpwLngsIHo6cC56LCBob2xkaW5nOiBwLmhvbGRpbmcgPyB7IHR5cGU6cC5ob2xkaW5nLnR5cGUsIHN0YXRlOnAuaG9sZGluZy5zdGF0ZSB9IDogbnVsbCB9KSksCiAgICAgIGl0ZW1zOiBpdGVtcy5tYXAoaXQgPT4gKHsgeDppdC54LCB6Oml0LnosIHN0YXRlOml0LnN0YXRlLCB0eXBlOml0LnR5cGUsIGhlbGRCeTppdC5oZWxkQnkgfSkpLAogICAgICBvcmRlcnM6IG9yZGVycy5tYXAobyA9PiAoeyBuYW1lOm8ucmVjaXBlLm5hbWUsIHRpbWU6by50aW1lLCBtYXhUaW1lOm8ubWF4VGltZSwgcmV3YXJkOm8ucmV3YXJkIH0pKSwKICAgICAgc2NvcmUsIHRpbWVMZWZ0CiAgICB9KTsKICB9LCAxMDApOwogIHJlcXVlc3RBbmltYXRpb25GcmFtZShsb29wKTsKfQpmdW5jdGlvbiBzdGFydEd1ZXN0R2FtZSgpIHsKICBnYW1lUnVubmluZyA9IHRydWU7IGxhc3RUaW1lID0gMDsKICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnb3ZlcmxheScpLmNsYXNzTGlzdC5yZW1vdmUoJ3Nob3cnKTsKICAvLyBndWVzdCBzZW5kcyBpbnB1dAogIHNldEludGVydmFsKCgpID0+IHsKICAgIGlmICghZ2FtZVJ1bm5pbmcgfHwgaXNIb3N0KSByZXR1cm47CiAgICBjb25zdCBpbnAgPSB7CiAgICAgIHVwOiAhIWtleXNbJ0Fycm93VXAnXSwgZG93bjogISFrZXlzWydBcnJvd0Rvd24nXSwKICAgICAgbGVmdDogISFrZXlzWydBcnJvd0xlZnQnXSwgcmlnaHQ6ICEha2V5c1snQXJyb3dSaWdodCddLAogICAgICBhY3Rpb246ICEha2V5c1snRW50ZXInXSwgdGhyb3c6ICEha2V5c1snU2hpZnRMZWZ0J10KICAgIH07CiAgICByb29tUmVmLmNoaWxkKCdpbnB1dCcpLnNldChpbnApOwogIH0sIDUwKTsKICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUobG9vcCk7Cn0KbGV0IGxhc3RTdGF0ZVVwZGF0ZSA9IDA7CmxldCByZWNvbm5lY3RBdHRlbXB0cyA9IDA7CmxldCByZWNvbm5lY3RUaW1lciA9IG51bGw7CmZ1bmN0aW9uIHNjaGVkdWxlUmVjb25uZWN0KCkgewogIGlmIChyZWNvbm5lY3RUaW1lcikgcmV0dXJuOwogIHJlY29ubmVjdEF0dGVtcHRzKys7CiAgY29uc3QgZGVsYXkgPSBNYXRoLm1pbigxMDAwICogTWF0aC5wb3coMiwgcmVjb25uZWN0QXR0ZW1wdHMpLCA4MDAwKTsKICBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncm9vbUluZm8nKSAmJiAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Jvb21JbmZvJykudGV4dENvbnRlbnQgPSAn2KXYudin2K/YqSDYp9iq2LXYp9mELi4uICgnICsgcmVjb25uZWN0QXR0ZW1wdHMgKyAnKScpOwogIHJlY29ubmVjdFRpbWVyID0gc2V0VGltZW91dCgoKSA9PiB7CiAgICByZWNvbm5lY3RUaW1lciA9IG51bGw7CiAgICBpZiAocm9vbVJlZikgcm9vbVJlZi5jaGlsZCgnZ3Vlc3QnKS5zZXQoJ2d1ZXN0Jyk7CiAgfSwgZGVsYXkpOwp9CmZ1bmN0aW9uIGFwcGx5UmVtb3RlU3RhdGUoc3QpIHsKICBsYXN0U3RhdGVVcGRhdGUgPSBEYXRlLm5vdygpOwogIHJlY29ubmVjdEF0dGVtcHRzID0gMDsKICBpZiAocmVjb25uZWN0VGltZXIpIHsgY2xlYXJUaW1lb3V0KHJlY29ubmVjdFRpbWVyKTsgcmVjb25uZWN0VGltZXIgPSBudWxsOyB9CiAgcmVtb3RlU3RhdGUgPSB7CiAgICBzY29yZTogc3Quc2NvcmUsIHRpbWVMZWZ0OiBzdC50aW1lTGVmdCwKICAgIG9yZGVyczogKHN0Lm9yZGVyc3x8W10pLm1hcChvID0+ICh7IHJlY2lwZTogUkVDSVBFUy5maW5kKHI9PnIubmFtZT09PW8ubmFtZSkgfHwgUkVDSVBFU1swXSwgdGltZTogby50aW1lLCBtYXhUaW1lOiBvLm1heFRpbWUsIHJld2FyZDogby5yZXdhcmQgfSkpLAogICAgaXRlbXM6IHN0Lml0ZW1zIHx8IFtdLAogICAgcGxheWVyczogc3QucGxheWVycyB8fCBbXSwKICB9Owp9CgpmdW5jdGlvbiBzdGFydEdhbWUoKSB7CiAgZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ292ZXJsYXknKS5jbGFzc0xpc3QucmVtb3ZlKCdzaG93Jyk7CiAgaW5pdEF1ZGlvKCk7CiAgc2NvcmUgPSAwOyB0aW1lTGVmdCA9IDEyMDsgbGFzdFRpbWUgPSAwOwogIGdhbWVSdW5uaW5nID0gdHJ1ZTsKICByZXF1ZXN0QW5pbWF0aW9uRnJhbWUobG9vcCk7Cn0KCndpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdyZXNpemUnLCAoKSA9PiB7CiAgcmVuZGVyZXIuc2V0U2l6ZSh3aW5kb3cuaW5uZXJXaWR0aCwgd2luZG93LmlubmVySGVpZ2h0IC0gNDApOwogIGNhbWVyYS5hc3BlY3QgPSB3aW5kb3cuaW5uZXJXaWR0aCAvICh3aW5kb3cuaW5uZXJIZWlnaHQgLSA0MCk7CiAgY2FtZXJhLnVwZGF0ZVByb2plY3Rpb25NYXRyaXgoKTsKfSk7Cgpkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnb3ZlcmxheScpLmNsYXNzTGlzdC5hZGQoJ3Nob3cnKTsKPC9zY3JpcHQ+CjwvYm9keT4KPC9odG1s';
function openKitchen3D() {
  closeGamesModal();
  let iframe = document.getElementById('kitchen3dFrame');
  if (!iframe) {
    const bytes = Uint8Array.from(atob(KITCHEN3D_HTML_B64), c => c.charCodeAt(0));
    iframe = document.createElement('iframe');
    iframe.id = 'kitchen3dFrame';
    iframe.style.cssText = 'position:fixed;inset:0;width:100vw;height:100dvh;z-index:2150;border:none;background:#0a0a14;';
    iframe.srcdoc = new TextDecoder('utf-8').decode(bytes);
    document.body.appendChild(iframe);
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '✕';
    close.setAttribute('aria-label', 'إغلاق');
    close.style.cssText = 'position:fixed;top:max(12px,env(safe-area-inset-top));left:14px;z-index:2160;width:44px;height:44px;border-radius:50%;border:none;background:rgba(0,0,0,.6);color:#fff;font-size:22px;cursor:pointer;';
    close.onclick = () => { iframe.remove(); close.remove(); };
    document.body.appendChild(close);
  } else {
    iframe.style.display = 'block';
  }
}
  function openPoolModes() {
    const m = $('poolModesModal');
    if (m) { m.style.display = 'flex'; m.classList.add('open'); }
    gameSound(560, 0.07, 'sine', 0.06);
  }
  function closePoolModes() {
    const m = $('poolModesModal');
    if (m) { m.classList.remove('open'); m.style.display = 'none'; }
  }
  function openUnoModes() {
    const m = $('unoModesModal');
    if (m) { m.style.display = 'flex'; m.classList.add('open'); }
    gameSound(560, 0.07, 'sine', 0.06);
  }
  function closeUnoModes() {
    const m = $('unoModesModal');
    if (m) { m.classList.remove('open'); m.style.display = 'none'; }
  }
  (function () {
    const m = $('unoModesModal');
    if (!m) return;
    m.addEventListener('click', (e) => { if (e.target === m) closeUnoModes(); });
    Array.prototype.forEach.call(m.querySelectorAll('[data-unomode]'), (t) => {
      t.addEventListener('click', () => {
        const mode = t.dataset.unomode;
        closeUnoModes();
        closeGamesModal();
        inviteGame('uno', mode);
      });
    });
  })();
  (function () {
    const m = $('poolModesModal');
    if (!m) return;
    m.addEventListener('click', (e) => { if (e.target === m) closePoolModes(); });
    Array.prototype.forEach.call(m.querySelectorAll('[data-poolmode]'), (t) => {
      t.addEventListener('click', () => {
        const mode = t.dataset.poolmode;
        closePoolModes();
        closeGamesModal();
        inviteGame('pool' + mode);
      });
    });
  })();
  $('gamesModal').addEventListener('click', (e) => { if (e.target === $('gamesModal')) closeGamesModal(); });
  Array.prototype.forEach.call(document.querySelectorAll('#gamesModal .gm-tile'), (t) => {
    t.addEventListener('click', () => {
      if (t.dataset.long) openLongGame(t.dataset.long);
      else if (t.dataset.game === 'pool') openPoolModes();
      else if (t.dataset.game === 'uno') openUnoModes();
      else if (t.dataset.game === 'kitchen3d') openKitchen3D();
      else inviteGame(t.dataset.game);
    });
  });

  /* ══════════════════════════════════════════════════════════════════
     Long-term games — persistent co-op suites.
     State lives in localStorage and is mirrored to Firebase under
     longgames/<id> so both phones grow the same garden / galaxy / story.
     ══════════════════════════════════════════════════════════════════ */
  const LG_KEY = 'chat_longgames_v1';
  const LG_REF = 'longgames';
  const LG_META = {
    greenhouse: { name: 'الدفيئة الدافئة', sub: 'ازرعوا معاً وانتظروا النمو' },
    dungeon: { name: 'أبراج التعاون', sub: 'طوابق لا تنتهي وأعداء أقوى' },
    connections: { name: 'شبكة اليوم', sub: 'مجموعات كلمات جديدة كل يوم' },
    capsule: { name: 'كبسولة الزمن', sub: 'رسائل تُفتح في وقتها' },
    tree: { name: 'شجرة العلاقة', sub: 'تنمو مع كل لحظة تمر' },
    diner: { name: 'مطعمنا الصغير', sub: 'طلبات لا نهائية وصبر قصير' },
    empire: { name: 'إمبراطورية النجوم', sub: 'كون يتولّد بلا نهاية' },
    dreams: { name: 'لوحة الأحلام', sub: 'ادّخروا لأحلامكما خطوة بخطوة' },
    story: { name: 'كتاب السيناريوهات', sub: 'حكاية لا يعاد صفحة منها' },
    temple: { name: 'معبد المنطق', sub: 'شيفرة سرّية تُبنى من الجواب' },
  };
  const LG_PAINT = {};
  const LG_FRAME = {};
  const LG_MOUNT = {};
  let lgAll = {};
  let lgActive = '';
  let lgRaf = 0;
  let lgLastT = 0;
  let lgToastT = 0;
  let lgCnSel = [];
  let lgCnCache = null;
  let lgDgCache = { key: '', map: null, open: null };
  let lgGhEls = [];
  let lgDnEls = [];
  let lgVcSeen = {};
  let lgStT = 0;

  /* r51 — one floating capsule counter, local position only. The capsule
     DATA stays in longgames/capsule so both phones see the same nearest lock. */
  const CAP_POS_KEY = 'capsule_dock_pos_v1';
  let capTick = 0, capCurId = '', capRevealed = false;
  let capX = 0, capY = 0, capAnim = null;
  let capMoveAnim = null, capLiquidAnims = [], capFxAnims = [];
  let capShownAt = 0, capTouchAt = 0, capPos = null;
  let capBreakSeen = {};

  function lgPrng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function lgStamp() { return Date.now() + (serverOffset || 0); }
  function lgDays() { return Math.floor(lgStamp() / 86400000); }
  function lgAr(n) { return String(n == null ? '' : n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]); }
  function lgDur(ms) {
    if (ms <= 0) return 'الآن';
    const s = Math.ceil(ms / 1000);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), q = s % 60;
    if (d) return lgAr(d) + ' يوم ' + lgAr(h) + ' س';
    if (h) return lgAr(h) + ' س ' + lgAr(m) + ' د';
    if (m) return lgAr(m) + ' د ' + lgAr(q) + ' ث';
    return lgAr(q) + ' ث';
  }
  function lgState(id) {
    if (!lgAll[id] || typeof lgAll[id] !== 'object') lgAll[id] = { at: 0 };
    return lgAll[id];
  }
  function lgSaveLocal() {
    try { localStorage.setItem(LG_KEY, JSON.stringify(lgAll)); } catch (e) {}
  }
  function lgSync(id) {
    const st = lgState(id);
    st.at = lgStamp();
    st.by = myName || '';
    lgSaveLocal();
    try { db.ref(LG_REF + '/' + id).set(JSON.parse(JSON.stringify(st))); } catch (e) {}
    if (id === 'capsule') { try { capOnState(); } catch (e) {} }
  }
  function lgPush(id) {
    lgSync(id);
    if (lgActive !== id) return;
    /* An explicit action (water, serve, save, submit) must repaint even when
       a text field still holds focus, otherwise the new card never appears.
       Frame-driven paints never come through here, so typing stays safe. */
    const ae = document.activeElement;
    const body = $('lgBody');
    if (ae && body && body.contains(ae) && ae.blur) { try { ae.blur(); } catch (e) {} }
    lgPaint();
  }
  function lgToast(txt) {
    const n = $('lgToast');
    if (!n) return;
    n.textContent = txt || '';
    n.classList.add('on');
    clearTimeout(lgToastT);
    lgToastT = setTimeout(() => n.classList.remove('on'), 2300);
  }
  function lgInit() {
    try {
      const raw = localStorage.getItem(LG_KEY);
      lgAll = raw ? (JSON.parse(raw) || {}) : {};
    } catch (e) { lgAll = {}; }
    try {
      db.ref(LG_REF).on('value', (snap) => {
        const v = snap.val();
        if (!v || typeof v !== 'object') return;
        let changed = false;
        Object.keys(v).forEach((k) => {
          const r = v[k];
          if (!r || typeof r !== 'object') return;
          const l = lgAll[k];
          if (!l || (Number(r.at) || 0) >= (Number(l.at) || 0)) {
            if (!l || JSON.stringify(l) !== JSON.stringify(r)) changed = true;
            lgAll[k] = r;
          }
        });
        if (changed) {
          lgSaveLocal();
          if (lgActive) lgPaint();
          try { capOnState(); } catch (e) {}
        }
      });
    } catch (e) {}
  }
  function lgPillText() {
    const id = lgActive;
    if (id === 'greenhouse') return '🌾 ' + lgAr(lgGh().harvest);
    if (id === 'dungeon') return 'الطابق ' + lgAr(lgDg().level);
    if (id === 'connections') return lgAr(lgCn().found.length) + '/٤';
    if (id === 'capsule') return lgAr(lgVc().items.filter((x) => !x.opened).length) + ' مقفلة';
    if (id === 'tree') return 'مستوى ' + lgAr(lgTree().stage);
    if (id === 'diner') return '🪙 ' + lgAr(lgDn().coins);
    if (id === 'empire') return '🪐 ' + lgAr(Object.keys(lgSt().seen || {}).length);
    if (id === 'dreams') return lgAr(lgDm().done.length) + ' حلم';
    if (id === 'story') return 'صفحة ' + lgAr(lgSc().turn || 1);
    if (id === 'temple') return lgAr(lgTp().solved || 0) + ' لغز';
    return '—';
  }
  function lgPaint() {
    const body = $('lgBody');
    if (!body || !lgActive) return;
    const ae = document.activeElement;
    if (ae && body.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) return;
    const f = LG_PAINT[lgActive];
    body.innerHTML = f ? f() : '';
    if (LG_MOUNT[lgActive]) { try { LG_MOUNT[lgActive](); } catch (e) {} }
    const pill = $('lgPill');
    if (pill) pill.textContent = lgPillText();
  }
  function lgStartLoop() {
    lgStopLoop();
    lgLastT = performance.now();
    const step = (t) => {
      if (!lgActive) { lgRaf = 0; return; }
      const dt = Math.min(0.4, Math.max(0, (t - lgLastT) / 1000));
      lgLastT = t;
      const f = LG_FRAME[lgActive];
      if (f) { try { f(dt); } catch (e) {} }
      lgRaf = requestAnimationFrame(step);
    };
    lgRaf = requestAnimationFrame(step);
  }
  function lgStopLoop() { if (lgRaf) { cancelAnimationFrame(lgRaf); lgRaf = 0; } }

  function openLongGame(id) {
    if (!LG_META[id]) return;
    closeGamesModal();
    lgActive = id;
    lgCnSel = [];
    lgVcSeen = {};
    lgDgCache = { key: '', map: null, open: null };
    lgState(id);
    const scr = $('lgScreen');
    const title = $('lgTitle');
    if (title) title.textContent = LG_META[id].name;
    const body = $('lgBody');
    if (body) body.scrollTop = 0;
    if (scr) { scr.classList.add('open'); scr.setAttribute('aria-hidden', 'false'); }
    syncGameChrome();
    lgPaint();
    /* Only games with a live frame (bars, timers, canvas) need the loop. */
    if (LG_FRAME[id]) lgStartLoop(); else lgStopLoop();
    try { gameSound(620, 0.07, 'sine', 0.06); } catch (e) {}
  }
  function closeLongGame() {
    lgActive = '';
    lgStopLoop();
    const scr = $('lgScreen');
    if (scr) { scr.classList.remove('open'); scr.setAttribute('aria-hidden', 'true'); }
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
    syncGameChrome();
    const body = $('lgBody');
    if (body) body.innerHTML = '';
    try { gameSound(430, 0.06, 'sine', 0.05); } catch (e) {}
    /* Back returns to the game shelf, so switching titles is one tap. */
    openGamesModal();
  }

  /* ── 1) Cozy Shared Greenhouse ───────────────────────────────────── */
  const GH_KINDS = [
    { e: '🌱', n: 'نعناع', d: 45000, v: 2 },
    { e: '🍓', n: 'فراولة', d: 120000, v: 5 },
    { e: '🍅', n: 'بندورة', d: 180000, v: 7 },
    { e: '🌻', n: 'عبّاد الشمس', d: 240000, v: 10 },
    { e: '🌵', n: 'صبار', d: 360000, v: 14 }
  ];
  function lgGh() {
    const st = lgState('greenhouse');
    /* Firebase turns arrays that contain holes into plain objects, so empty
       plots are stored as 0 instead of null. This also migrates old saves. */
    if (!Array.isArray(st.plots) || st.plots.length !== 16) {
      const arr = new Array(16).fill(0);
      const src = st.plots;
      if (src && typeof src === 'object') {
        Object.keys(src).forEach((k) => {
          const i = Number(k);
          const p = src[k];
          if (i >= 0 && i < 16 && p && typeof p === 'object' && p.dur) arr[i] = p;
        });
      }
      st.plots = arr;
    }
    for (let i = 0; i < 16; i++) if (!st.plots[i]) st.plots[i] = 0;
    if (typeof st.harvest !== 'number') st.harvest = 0;
    if (typeof st.watered !== 'number') st.watered = 0;
    return st;
  }
  function lgGhSowAt(st, i) {
    const kind = GH_KINDS[Math.floor(Math.random() * GH_KINDS.length)];
    st.plots[i] = { e: kind.e, n: kind.n, t0: lgStamp(), dur: kind.d, v: kind.v };
  }
  function lgGhTap(i) {
    const st = lgGh();
    const p = st.plots[i];
    if (!p) {
      lgGhSowAt(st, i);
      lgPush('greenhouse');
      lgToast('زرعتم ' + st.plots[i].n + ' 🌱');
      return;
    }
    const left = p.dur - (lgStamp() - p.t0);
    if (left > 0) { lgToast('ينمو بعد ' + lgDur(left)); return; }
    st.harvest += p.v;
    st.plots[i] = 0;
    lgPush('greenhouse');
    lgToast('حصاد ' + p.n + ' +' + lgAr(p.v) + ' 🌾');
  }
  function lgGhAll() {
    const st = lgGh();
    let n = 0;
    for (let i = 0; i < 16; i++) if (!st.plots[i]) { lgGhSowAt(st, i); n++; }
    if (!n) { lgToast('كل الأصص مزروعة 🪴'); return; }
    lgPush('greenhouse');
    lgToast('زرعنا ' + lgAr(n) + ' بذرة');
  }
  function lgGhWater() {
    const st = lgGh();
    let n = 0;
    st.plots.forEach((p) => { if (p) { p.t0 -= 30000; n++; } });
    if (!n) { lgToast('ازرعوا أولاً ثم اسقوا 💧'); return; }
    st.watered = (st.watered || 0) + n;
    lgPush('greenhouse');
    lgToast('سقيتم الدفيئة — تسريع ٣٠ ثانية 💧');
  }
  LG_PAINT.greenhouse = function () {
    const st = lgGh();
    let grid = '';
    for (let i = 0; i < 16; i++) {
      const p = st.plots[i];
      grid += '<button type="button" class="gh-plot" data-gh="' + i + '" data-act="lgGhTap" data-arg1="' + escapeHtml(String(i)) + '">' +
        (p ? '<span class="gh-plant">' + p.e + '</span><span class="gh-bar"><i></i></span>'
           : '<span class="gh-plant" style="opacity:.28">＋</span>') +
        '</button>';
    }
    return '<div class="lg-card">' +
      '<div class="lg-row"><div style="flex:1"><div class="lg-h">حصادكما المشترك</div><div class="lg-big" id="ghCount">' + lgAr(st.harvest) + '</div></div><span class="lg-chip">🌾 حبة</span></div>' +
      '<div class="gh-grid" style="margin-top:10px">' + grid + '</div>' +
      '<div class="lg-row" style="margin-top:10px">' +
        '<button class="lg-btn" type="button" data-act="lgGhAll" style="flex:1">🌱 ازرعوا الكل</button>' +
        '<button class="lg-btn ghost" type="button" data-act="lgGhWater" style="flex:1">💧 اسقوا</button>' +
      '</div>' +
      '<p class="lg-hint">النمو يستمر حتى وأنتم بعيدون — الوقت هو السماد. اضغطوا النبتة الناضجة لتحصدوها.</p>' +
    '</div>';
  };
  LG_MOUNT.greenhouse = function () {
    lgGhEls = [];
    for (let i = 0; i < 16; i++) {
      const el = document.querySelector('#lgBody [data-gh="' + i + '"]');
      lgGhEls.push(el ? { el, p: el.querySelector('.gh-plant'), b: el.querySelector('.gh-bar i') } : null);
    }
  };
  LG_FRAME.greenhouse = function () {
    const st = lgGh();
    const now = lgStamp();
    for (let i = 0; i < 16; i++) {
      const r = lgGhEls[i];
      if (!r || !r.el) continue;
      const p = st.plots[i];
      if (!p) { r.el.classList.remove('ready'); continue; }
      const prog = Math.min(1, Math.max(0, (now - p.t0) / p.dur));
      r.el.classList.toggle('ready', prog >= 1);
      if (r.b) r.b.style.width = (prog * 100).toFixed(1) + '%';
      if (r.p) {
        r.p.style.transform = 'scale(' + (0.45 + prog * 0.8).toFixed(2) + ')';
        r.p.style.opacity = String(0.45 + prog * 0.55);
      }
    }
  };

  /* ── 2) Endless Co-op Dungeons ───────────────────────────────────── */
  const DG_N = 15;
  function lgDg() {
    const st = lgState('dungeon');
    if (!st.seed) st.seed = Math.floor(Math.random() * 1e9);
    if (!st.level) st.level = 1;
    if (typeof st.px !== 'number' || typeof st.py !== 'number') { st.px = 7; st.py = 7; }
    if (typeof st.maxHp !== 'number') st.maxHp = 100;
    if (typeof st.hp !== 'number') st.hp = st.maxHp;
    if (typeof st.best !== 'number') st.best = st.level;
    if (!Array.isArray(st.enemies)) st.enemies = [];
    if (typeof st.gen !== 'number') st.gen = 0;
    if (typeof st.kills !== 'number') st.kills = 0;
    if (typeof st.coins !== 'number') st.coins = 0;
    if (st.gen !== st.level) lgDgBuild(st);
    return st;
  }
  function lgDgMap(st) {
    const key = st.seed + ':' + st.level;
    if (lgDgCache.key === key && lgDgCache.map) return lgDgCache.map;
    const rnd = lgPrng((st.seed + st.level * 7919) >>> 0);
    const g = [];
    for (let y = 0; y < DG_N; y++) { const row = []; for (let x = 0; x < DG_N; x++) row.push(0); g.push(row); }
    let x = 7, y = 7;
    g[y][x] = 1;
    const open = [{ x, y }];
    for (let n = 0; n < 210; n++) {
      const d = Math.floor(rnd() * 4);
      x = Math.max(1, Math.min(DG_N - 2, x + (d === 0 ? 1 : d === 1 ? -1 : 0)));
      y = Math.max(1, Math.min(DG_N - 2, y + (d === 2 ? 1 : d === 3 ? -1 : 0)));
      if (!g[y][x]) { g[y][x] = 1; open.push({ x, y }); }
    }
    for (let n = 0; n < 28; n++) {
      const c = open[Math.floor(rnd() * open.length)];
      const rx = Math.max(1, Math.min(DG_N - 2, c.x + Math.floor(rnd() * 5) - 2));
      const ry = Math.max(1, Math.min(DG_N - 2, c.y + Math.floor(rnd() * 5) - 2));
      if (!g[ry][rx]) { g[ry][rx] = 1; open.push({ x: rx, y: ry }); }
    }
    /* The decoration pass can drop a tile two steps away from a corridor, so
       "open" is not automatically walkable. Only the component connected to
       the spawn tile may hold enemies or the portal — otherwise a floor can
       become impossible to finish. */
    const reach = [];
    const seen = { '7,7': 1 };
    const queue = [{ x: 7, y: 7 }];
    while (queue.length) {
      const c = queue.shift();
      reach.push(c);
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (let i = 0; i < 4; i++) {
        const nx = c.x + dirs[i][0], ny = c.y + dirs[i][1];
        const k = nx + ',' + ny;
        if (g[ny] && g[ny][nx] && !seen[k]) { seen[k] = 1; queue.push({ x: nx, y: ny }); }
      }
    }
    lgDgCache = { key, map: g, open, reach };
    return g;
  }
  function lgDgBuild(st) {
    st.gen = st.level;
    st.px = 7; st.py = 7;
    st.hp = st.maxHp = 100;
    const map = lgDgMap(st);
    const open = (lgDgCache.reach || lgDgCache.open || []).slice();
    const rnd = lgPrng((st.seed + st.level * 7919) >>> 0);
    const pool = open.filter((c) => Math.abs(c.x - 7) + Math.abs(c.y - 7) > 2);
    const count = Math.min(pool.length, 5 + st.level * 2);
    st.enemies = [];
    for (let i = 0; i < count && pool.length; i++) {
      const k = Math.floor(rnd() * pool.length);
      const c = pool.splice(k, 1)[0];
      const base = 18;
      const hp = Math.round(base * Math.pow(1.15, st.level));
      st.enemies.push({ x: c.x, y: c.y, hp, max: hp });
    }
    let far = null, fd = -1;
    open.forEach((c) => {
      const d = Math.abs(c.x - 7) + Math.abs(c.y - 7);
      if (d > fd) { fd = d; far = c; }
    });
    st.portal = far ? { x: far.x, y: far.y } : { x: 1, y: 1 };
    lgSync('dungeon');
  }
  function lgDgMove(dx, dy) {
    const st = lgDg();
    const g = lgDgMap(st);
    const nx = st.px + dx, ny = st.py + dy;
    if (!g[ny] || !g[ny][nx]) return;
    let en = null;
    st.enemies.forEach((e) => { if (e.hp > 0 && e.x === nx && e.y === ny) en = e; });
    if (en) {
      const dmg = 10 + st.level * 3 + Math.floor(Math.random() * 5);
      en.hp = Math.max(0, en.hp - dmg);
      let msg = '';
      if (en.hp <= 0) {
        st.kills++;
        st.coins += 4 + st.level * 2;
        msg = 'سقط العدو! +' + lgAr(4 + st.level * 2) + ' 🪙';
      } else {
        /* The monster hits back — HP on the HUD has to mean something. */
        const back = 4 + st.level * 2 + Math.floor(Math.random() * 3);
        st.hp = Math.max(0, st.hp - back);
        msg = 'ضربة ' + lgAr(dmg) + ' — ردّ بـ' + lgAr(back) + ' ❤️';
        if (st.hp <= 0) {
          const lost = Math.min(st.coins, 10 + st.level * 2);
          st.coins -= lost;
          st.hp = st.maxHp;
          st.px = 7; st.py = 7;
          msg = 'أُغمي عليكم… رجعتم للبداية وخسرتم ' + lgAr(lost) + ' 🪙';
        }
      }
      lgPush('dungeon');
      lgToast(msg);
      return;
    }
    if (st.portal && st.portal.x === nx && st.portal.y === ny) {
      if (st.enemies.some((e) => e.hp > 0)) { lgToast('اقضوا على الأعداء قبل البوابة 🚪'); return; }
      st.level++;
      st.best = Math.max(st.best || 1, st.level);
      lgDgBuild(st);
      lgPush('dungeon');
      lgToast('الطابق ' + lgAr(st.level) + ' — الأعداء أقوى الآن');
      return;
    }
    st.px = nx; st.py = ny;
    lgPush('dungeon');
  }
  LG_PAINT.dungeon = function () {
    const st = lgDg();
    const alive = st.enemies.some((e) => e.hp > 0);
    const hp = Math.round(18 * Math.pow(1.15, st.level));
    return '<div class="lg-card">' +
      '<div class="lg-row wrap"><span class="lg-chip">🗡️ طابق ' + lgAr(st.level) + '</span><span class="lg-chip">❤️ ' + lgAr(st.hp) + '/' + lgAr(st.maxHp) + '</span><span class="lg-chip">🪙 ' + lgAr(st.coins) + '</span><span class="lg-chip">🏆 ' + lgAr(st.best) + '</span></div>' +
      '<div class="dg-wrap" style="margin-top:10px"><canvas id="dgCanvas"></canvas></div>' +
      '<div class="dg-pad">' +
        '<span></span><button type="button" data-act="lgDgMove" data-arg1="0" data-arg2="-1" aria-label="فوق">▲</button><span></span>' +
        '<button type="button" data-act="lgDgMove" data-arg1="-1" data-arg2="0" aria-label="يسار">◀</button>' +
        '<span style="display:grid;place-items:center;font-size:15px">' + (alive ? '⚔️' : '🚪') + '</span>' +
        '<button type="button" data-act="lgDgMove" data-arg1="1" data-arg2="0" aria-label="يمين">▶</button>' +
        '<span></span><button type="button" data-act="lgDgMove" data-arg1="0" data-arg2="1" aria-label="تحت">▼</button><span></span>' +
      '</div>' +
      '<p class="lg-hint">HP العدو = ١٨ × 1.15<sup>الطابق</sup> (الآن ' + lgAr(hp) + '). كل ضربة ' + lgAr(10 + st.level * 3) + '–' + lgAr(14 + st.level * 3) + '. البوابة تُفتح بعد القضاء على الجميع.</p>' +
    '</div>';
  };
  function lgDgDraw() {
    const c = $('dgCanvas');
    if (!c) return;
    const st = lgDg();
    const g = lgDgMap(st);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const s = c.width / DG_N;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#0b0713';
    ctx.fillRect(0, 0, c.width, c.height);
    for (let y = 0; y < DG_N; y++) {
      for (let x = 0; x < DG_N; x++) {
        if (!g[y][x]) continue;
        ctx.fillStyle = (x + y) % 2 ? '#241a33' : '#1d1529';
        ctx.fillRect(x * s + 1, y * s + 1, s - 2, s - 2);
        ctx.strokeStyle = 'rgba(255,255,255,.045)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x * s + 1, y * s + 1, s - 2, s - 2);
      }
    }
    if (st.portal) {
      const alive = st.enemies.some((e) => e.hp > 0);
      const px = st.portal.x * s + s / 2, py = st.portal.y * s + s / 2;
      ctx.beginPath();
      ctx.arc(px, py, s * 0.27, 0, Math.PI * 2);
      ctx.fillStyle = alive ? 'rgba(255,209,102,.16)' : '#ffd166';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffd166';
      ctx.stroke();
    }
    st.enemies.forEach((e) => {
      if (e.hp <= 0) return;
      const ex = e.x * s + s / 2, ey = e.y * s + s / 2;
      ctx.beginPath();
      ctx.arc(ex, ey, s * 0.30, 0, Math.PI * 2);
      ctx.fillStyle = '#e2405f';
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.5)';
      ctx.fillRect(ex - s * 0.3, ey - s * 0.48, s * 0.6, s * 0.075);
      ctx.fillStyle = '#7ee08c';
      ctx.fillRect(ex - s * 0.3, ey - s * 0.48, s * 0.6 * Math.max(0, e.hp / e.max), s * 0.075);
    });
    const px = st.px * s + s / 2, py = st.py * s + s / 2;
    ctx.beginPath();
    ctx.arc(px, py, s * 0.29, 0, Math.PI * 2);
    ctx.fillStyle = '#5ee0ff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }
  LG_MOUNT.dungeon = function () {
    const c = $('dgCanvas');
    if (!c) return;
    const w = c.clientWidth || 320;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(w * dpr);
    c.height = c.width;
    lgDgDraw();
  };
  /* The board is static between moves, so lgPush → mount redraws it. */

  /* ── 3) Daily Connections Grid ───────────────────────────────────── */
  const CN_CATS = [
    { n: 'فواكه', w: ['تفاح', 'موز', 'عنب', 'مانجو'] },
    { n: 'ألوان', w: ['أحمر', 'أزرق', 'أخضر', 'أصفر'] },
    { n: 'حيوانات', w: ['قطة', 'كلب', 'أرنب', 'حصان'] },
    { n: 'مدن', w: ['باريس', 'طوكيو', 'القاهرة', 'بيروت'] },
    { n: 'مشروبات', w: ['قهوة', 'شاي', 'عصير', 'حليب'] },
    { n: 'فصول', w: ['ربيع', 'صيف', 'خريف', 'شتاء'] },
    { n: 'مدرسة', w: ['قلم', 'دفتر', 'مسطرة', 'ممحاة'] },
    { n: 'كواكب', w: ['عطارد', 'زهرة', 'مريخ', 'مشتري'] },
    { n: 'رياضات', w: ['سباحة', 'تنس', 'جري', 'ملاكمة'] },
    { n: 'ملابس', w: ['قميص', 'بنطال', 'جاكيت', 'حذاء'] },
    { n: 'حلويات', w: ['كنافة', 'بقلاوة', 'كيك', 'شوكولاتة'] },
    { n: 'طيور', w: ['نسر', 'بومة', 'ببغاء', 'حمامة'] }
  ];
  function lgCnPuzzle(day) {
    if (lgCnCache && lgCnCache.day === day) return lgCnCache;
    const rnd = lgPrng((Math.imul(day, 2654435761) >>> 0) || 1);
    const pool = CN_CATS.slice();
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    const cats = pool.slice(0, 4);
    const words = [];
    cats.forEach((c, ci) => c.w.forEach((w) => words.push({ w, c: ci })));
    for (let i = words.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = words[i]; words[i] = words[j]; words[j] = tmp;
    }
    lgCnCache = { day, cats, words };
    return lgCnCache;
  }
  function lgCn() {
    const st = lgState('connections');
    const day = lgDays();
    let reset = false;
    if (st.day !== day) { st.day = day; st.found = []; lgCnSel = []; reset = true; }
    if (!Array.isArray(st.found)) { st.found = []; reset = true; }
    if (reset) lgSync('connections');
    return st;
  }
  function lgCnTap(w) {
    const st = lgCn();
    const p = lgCnPuzzle(st.day);
    const info = p.words.find((o) => o.w === w);
    if (!info || st.found.indexOf(info.c) >= 0) return;
    const at = lgCnSel.indexOf(w);
    if (at >= 0) lgCnSel.splice(at, 1);
    else {
      if (lgCnSel.length >= 4) lgCnSel.shift();
      lgCnSel.push(w);
    }
    if (lgCnSel.length === 4) {
      const c0 = p.words.find((o) => o.w === lgCnSel[0]).c;
      const same = lgCnSel.every((x) => p.words.find((o) => o.w === x).c === c0);
      const sel = lgCnSel.slice();
      lgCnSel = [];
      if (same && st.found.indexOf(c0) < 0) {
        st.found.push(c0);
        lgPush('connections');
        lgToast(st.found.length === 4 ? 'أكملتوا شبكة اليوم! 🎉' : 'مجموعة صحيحة: ' + p.cats[c0].n);
        return;
      }
      lgPush('connections');
      lgToast('ليست نفس المجموعة — جرّبوا غيرها');
      return;
    }
    lgPaint();
  }
  LG_PAINT.connections = function () {
    const st = lgCn();
    const p = lgCnPuzzle(st.day);
    let cats = '';
    st.found.forEach((ci) => {
      const c = p.cats[ci];
      cats += '<div class="cn-cat">' + c.n + ': ' + c.w.join(' • ') + '</div>';
    });
    let grid = '';
    p.words.forEach((o) => {
      const sel = lgCnSel.indexOf(o.w) >= 0;
      const done = st.found.indexOf(o.c) >= 0;
      grid += '<button type="button" class="cn-word' + (sel ? ' sel' : '') + (done ? ' done' : '') +
        '" data-act="lgCnTap" data-arg1="' + escapeHtml(String(o.w)) + '">' + o.w + '</button>';
    });
    return '<div class="lg-card">' +
      '<div class="lg-row"><div style="flex:1"><div class="lg-h">شبكة اليوم</div><div class="lg-note">اختاروا ٤ كلمات تنتمي لنفس المجموعة.</div></div><span class="lg-chip">' + lgAr(st.found.length) + '/٤</span></div>' +
      cats + '<div class="cn-grid" style="margin-top:8px">' + grid + '</div>' +
      '<p class="lg-hint">' + (st.found.length === 4 ? 'خلصت شبكة اليوم — بتتجدّد لحالها بعد منتصف الليل 🌙' : 'نفس الشبكة للطرفين، وتتغيّر كل يوم.') + '</p>' +
    '</div>';
  };

  /* ── 4) Time-Capsule Vault ───────────────────────────────────────── */
  function lgVc() {
    const st = lgState('capsule');
    if (!Array.isArray(st.items)) st.items = [];
    return st;
  }
  function lgVcCapClamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function lgVcNum(el, max) {
    const n = parseInt(el && el.value, 10);
    return Number.isFinite(n) ? lgVcCapClamp(n, 0, max) : 0;
  }
  /* r51 fix: the old lgPush() wrote the WHOLE capsule object with set().
     When both phones opened two different capsules at once, the second stale
     write erased the first phone's `opened` flag and the capsule came back
     locked with an already-passed time ("بلا وقت"). Every capsule write now
     mutates the CURRENT server value inside a transaction, so no device can
     overwrite another device's opened flags. */
  function lgVcTx(mutate, done) {
    const draft = JSON.parse(JSON.stringify(lgVc() || {}));
    if (!Array.isArray(draft.items)) draft.items = [];
    if (mutate(draft) === false) { if (done) done(null, false, null); return; }
    draft.at = lgStamp();
    draft.by = myName || '';
    lgAll.capsule = draft;
    lgSaveLocal();
    const repaint = () => {
      if (lgActive === 'capsule') {
        const ae = document.activeElement, body = $('lgBody');
        if (ae && body && body.contains(ae) && ae.blur) { try { ae.blur(); } catch (e) {} }
        lgPaint();
      }
      try { capOnState(); } catch (e) {}
    };
    repaint();
    try {
      db.ref(LG_REF + '/capsule').transaction((cur) => {
        const st = cur && typeof cur === 'object' ? cur : { at: 0 };
        const src = st.items;
        const arr = Array.isArray(src) ? src.slice() :
          (src && typeof src === 'object' ? Object.keys(src).sort((a, b) => a - b).map((k) => src[k]) : []);
        const next = {};
        Object.keys(st).forEach((k) => { if (k !== 'items' && k !== 'at' && k !== 'by') next[k] = st[k]; });
        next.items = arr;
        if (mutate(next) === false) return undefined;
        next.at = firebase.database.ServerValue.TIMESTAMP;
        next.by = myName || '';
        return next;
      }, (err, committed, snap) => {
        if (!err && committed && snap && snap.val()) {
          lgAll.capsule = snap.val();
          lgSaveLocal();
        } else if (err) {
          try {
            db.ref(LG_REF + '/capsule').once('value', (s) => {
              if (s && s.val()) { lgAll.capsule = s.val(); lgSaveLocal(); }
            });
          } catch (e) {}
        }
        repaint();
        if (done) done(err, committed, snap);
      });
    } catch (e) { if (done) done(e, false, null); }
  }
  function lgVcAdd() {
    const t = $('vcTitle'), b = $('vcBody');
    const d = $('vcDays'), h = $('vcHours'), m = $('vcMinutes');
    const body = b ? String(b.value || '').trim() : '';
    if (!body) { lgToast('اكتبوا رسالة أولاً'); if (b) b.focus(); return; }
    const days = lgVcNum(d, 365), hours = lgVcNum(h, 23), mins = lgVcNum(m, 59);
    const dur = days * 86400000 + hours * 3600000 + mins * 60000;
    if (dur < 60000) { lgToast('اختاروا مدة لا تقل عن دقيقة'); if (m) m.focus(); return; }
    const now = lgStamp();
    const item = {
      id: 'c' + now.toString(36) + Math.floor(Math.random() * 999).toString(36),
      title: (t && String(t.value || '').trim()) || 'كبسولة',
      body: body,
      at: now,
      dur: dur,
      open: now + dur,
      opened: 0,
      by: myName || ''
    };
    if (d) d.value = '';
    if (h) h.value = '';
    if (m) m.value = '';
    lgVcTx((st) => {
      if (!Array.isArray(st.items)) st.items = [];
      if (st.items.some((x) => x && x.id === item.id)) return false;
      st.items.unshift(item);
      return true;
    });
    setTimeout(() => { try { lgVcRowLock(item.id); } catch (e) {} }, 40);
    lgToast('انقفلت الكبسولة ⏳');
  }
  /* One device wins the right to post the shared note. The transaction lives
     under longgames, which this app already writes for every co-op game. */
  function lgVcPostMsg(it) {
    try {
      db.ref('longgames/capsule_msgs/' + it.id).transaction((cur) => {
        if (cur) return undefined;
        return { by: myDevId, at: firebase.database.ServerValue.TIMESTAMP };
      }, (err, committed, snap) => {
        if (!err && committed && snap && snap.val() && snap.val().by === myDevId) {
          pushGameMsg('نفتحت كبسولتكون', { capsule: it.id });
        }
      });
    } catch (e) {}
  }
  function lgVcAutoOpen(it, manual) {
    if (!it || it.opened || capBreakSeen[it.id]) return;
    /* The floating counter may open itself when it is actually on screen.
       Inside the capsule game we never auto-open: the row stays locked until
       the user presses it. */
    if (!manual && !capCanShow()) return;
    if (lgStamp() < it.open) return;
    capBreakSeen[it.id] = 1;
    const id = String(it.id), when = lgStamp();
    const floating = capCurId === id && capCanShow();
    if (floating) capPlayBreak(id);
    if (manual || !floating) lgVcRowBreak(id);
    setTimeout(() => {
      lgVcTx((st) => {
        if (!Array.isArray(st.items)) st.items = [];
        const target = st.items.find((x) => x && String(x.id) === id);
        if (!target || target.opened) return false;
        target.opened = when;
        target.openedBy = myDevId;
        return true;
      });
      lgVcPostMsg({ id: id });
      if (lgActive === 'capsule') lgPaint();
      try { gameSound(760, 0.12, 'sine', 0.07); } catch (e) {}
      setTimeout(() => { try { delete capBreakSeen[id]; } catch (e) {} }, 900);
    }, 620);
  }
  function lgVcOpen(id) {
    const st = lgVc();
    const it = st.items.find((x) => x.id === id);
    if (!it || it.opened) return;
    if (lgStamp() < it.open) { lgToast('بتنفتح بعد ' + lgDur(it.open - lgStamp())); return; }
    lgVcAutoOpen(it, true);
  }
  function lgVcTap(id, ev) {
    /* The row itself is the big target; the explicit button keeps its own
       handler, so ignore clicks that started inside a button. */
    if (ev && ev.target && ev.target.closest && ev.target.closest('button')) return;
    lgVcOpen(id);
  }
  function lgVcRowEl(id) {
    try { return document.querySelector('.vc-item[data-vc="' + String(id).replace(/"/g, '') + '"]'); } catch (e) { return null; }
  }
  function lgVcRowLock(id) {
    const row = lgVcRowEl(id);
    if (!row || !row.animate) return;
    row.animate([
      { transform: 'scale(.93)', opacity: .45 },
      { transform: 'scale(1.015)', opacity: 1, offset: .68 },
      { transform: 'scale(1)', opacity: 1 }
    ], { duration: 520, easing: 'cubic-bezier(.2,1.25,.35,1)' });
    const ic = row.querySelector('.vc-ic');
    if (ic && ic.animate) ic.animate([
      { transform: 'rotate(-14deg) scale(.72)', opacity: .55 },
      { transform: 'rotate(4deg) scale(1.08)', opacity: 1, offset: .62 },
      { transform: 'rotate(0) scale(1)', opacity: 1 }
    ], { duration: 560, easing: 'cubic-bezier(.2,1.3,.35,1)' });
  }
  function lgVcRowBreak(id) {
    const row = lgVcRowEl(id);
    if (!row || !row.animate) return;
    row.style.pointerEvents = 'none';
    row.animate([
      { transform: 'translateX(0) scale(1)', opacity: 1 },
      { transform: 'translateX(-3px) scale(1)', opacity: 1, offset: .14 },
      { transform: 'translateX(3px) scale(1)', opacity: 1, offset: .28 },
      { transform: 'translateX(-2px) scale(1.01)', opacity: 1, offset: .42 },
      { transform: 'translateX(0) scale(1.035)', opacity: 1, offset: .58 },
      { transform: 'translateX(0) scale(.97)', opacity: 0 }
    ], { duration: 620, easing: 'cubic-bezier(.16,.8,.3,1)', fill: 'forwards' });
    const ic = row.querySelector('.vc-ic');
    if (ic && ic.animate) ic.animate([
      { transform: 'scale(1) rotate(0)', opacity: 1 },
      { transform: 'scale(1.2) rotate(-9deg)', opacity: 1, offset: .34 },
      { transform: 'scale(.55) rotate(12deg)', opacity: 0 }
    ], { duration: 620, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });
  }

  /* ── r51 floating capsule counter ───────────────────────────────── */
  function capGet(el) { return el ? $(el) : null; }
  function capMetrics() {
    const box = $('chatBox');
    const r = box ? box.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth || 360, height: window.innerHeight || 640 };
    const vv = window.visualViewport;
    return {
      left: r.left || 0,
      top: r.top || 0,
      w: r.width || window.innerWidth || 360,
      h: vv ? Math.min(r.height || window.innerHeight || 640, Math.round(vv.height)) : (r.height || window.innerHeight || 640)
    };
  }
  function capLoadPos() {
    if (capPos) return capPos;
    try {
      const raw = localStorage.getItem(CAP_POS_KEY);
      if (raw) capPos = JSON.parse(raw);
    } catch (e) {}
    if (!capPos || typeof capPos !== 'object' || !capPos.edge) capPos = { edge: 'right', x: 0.5, y: 0.45 };
    capPos.x = lgVcCapClamp(Number(capPos.x) || 0.5, 0, 1);
    capPos.y = lgVcCapClamp(Number(capPos.y) || 0.45, 0, 1);
    return capPos;
  }
  function capSavePos() { try { localStorage.setItem(CAP_POS_KEY, JSON.stringify(capLoadPos())); } catch (e) {} }
  function capTarget(revealed) {
    const m = capMetrics(), p = capLoadPos();
    const W = 172, H = 58, VIS = 20;
    const minX = Math.min(W / 2 + 12, m.w / 2), maxX = Math.max(minX, m.w - W / 2 - 12);
    const minY = Math.min(80 + H / 2, m.h / 2), maxY = Math.max(minY, m.h - 118 - H / 2);
    let x = minX + (maxX - minX) * p.x;
    let y = minY + (maxY - minY) * p.y;
    if (revealed) {
      if (p.edge.indexOf('left') >= 0) x = minX + 6;
      if (p.edge.indexOf('right') >= 0) x = maxX - 6;
      if (p.edge.indexOf('top') >= 0) y = minY + 6;
      if (p.edge.indexOf('bottom') >= 0) y = maxY - 6;
    } else {
      const alongX = W / 2 + (m.w - W) * p.x;
      const alongY = H / 2 + (m.h - H) * p.y;
      if (p.edge.indexOf('left') >= 0) x = -W / 2 + VIS;
      else if (p.edge.indexOf('right') >= 0) x = m.w + W / 2 - VIS;
      else x = alongX;
      if (p.edge.indexOf('top') >= 0) y = -H / 2 + VIS;
      else if (p.edge.indexOf('bottom') >= 0) y = m.h + H / 2 - VIS;
      else y = alongY;
    }
    return { x: x, y: y };
  }
  function capStopMove() { if (capMoveAnim) { try { capMoveAnim.cancel(); } catch (e) {} capMoveAnim = null; } }
  function capSetXY(x, y) {
    capX = x; capY = y;
    const s = capGet('capShell');
    if (s) s.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0)';
  }
  function capLabelFx(revealed) {
    const label = capGet('capShell') && capGet('capShell').querySelector('.cap-label');
    if (!label || !label.animate) return;
    if (label.getAnimations) {
      try { label.getAnimations().forEach((a) => { try { a.cancel(); } catch (e) {} }); } catch (e) {}
    }
    capFx(label, revealed ? [
      { opacity: 0, transform: 'translateY(5px) scale(.96)' },
      { opacity: 1, transform: 'translateY(0) scale(1)' }
    ] : [
      { opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(4px)' }
    ], { duration: revealed ? 280 : 200, easing: 'cubic-bezier(.2,.85,.3,1)', fill: 'forwards' });
  }
  function capPlace(revealed, instant) {
    const s = capGet('capShell');
    if (!s) return;
    const t = capTarget(revealed);
    s.classList.toggle('tip', !revealed);
    capLabelFx(revealed);
    capStopMove();
    if (instant || !s.animate) { capSetXY(t.x, t.y); return; }
    const from = 'translate3d(' + capX.toFixed(1) + 'px,' + capY.toFixed(1) + 'px,0)';
    const to = 'translate3d(' + t.x.toFixed(1) + 'px,' + t.y.toFixed(1) + 'px,0)';
    capMoveAnim = s.animate(
      [{ transform: from, opacity: revealed ? 0.72 : 1 }, { transform: to, opacity: 1 }],
      { duration: revealed ? 420 : 360, easing: 'cubic-bezier(.2,.85,.3,1)', fill: 'forwards' }
    );
    capMoveAnim.onfinish = () => { capSetXY(t.x, t.y); capStopMove(); };
  }
  function capStopLiquid() {
    capLiquidAnims.forEach((a) => { try { a.cancel(); } catch (e) {} });
    capLiquidAnims = [];
  }
  function capStopFx() {
    capFxAnims.forEach((a) => { try { a.cancel(); } catch (e) {} });
    capFxAnims = [];
  }
  function capFx(el, frames, opts, bucket) {
    if (!el || !el.animate) return null;
    try {
      const a = el.animate(frames, opts);
      (bucket || capFxAnims).push(a);
      return a;
    } catch (e) { return null; }
  }
  function capStopAllFx() {
    capStopLiquid();
    capStopFx();
    const s = capGet('capShell');
    if (!s) return;
    const nodes = [s].concat(Array.prototype.slice.call(s.querySelectorAll('*')));
    nodes.forEach((el) => {
      if (el.getAnimations) {
        try { el.getAnimations().forEach((a) => { try { a.cancel(); } catch (e) {} }); } catch (e) {}
      }
    });
    const clear = s.querySelectorAll('.cap-half, .cap-float, .cap-halo, .cap-label, .cap-fill, .cap-wave, .cap-bubble, .cap-seam, .cap-spark i');
    Array.prototype.forEach.call(clear, (el) => { el.style.opacity = ''; el.style.transform = ''; });
  }
  function capStartLiquid() {
    capStopLiquid();
    const s = capGet('capShell');
    if (!s) return;
    const fills = s.querySelectorAll('.cap-fill');
    Array.prototype.forEach.call(fills, (el, i) => {
      capFx(el, [
        { transform: 'translate3d(-8px,0,0) scaleY(1)' },
        { transform: 'translate3d(8px,-3px,0) scaleY(1.06)' },
        { transform: 'translate3d(-8px,0,0) scaleY(1)' }
      ], { duration: 1700 + i * 260, iterations: Infinity, easing: 'ease-in-out' }, capLiquidAnims);
    });
    const waves = s.querySelectorAll('.cap-wave');
    Array.prototype.forEach.call(waves, (el, i) => {
      capFx(el, [
        { transform: 'translate3d(-9px,0,0) scaleX(.94)' },
        { transform: 'translate3d(8px,-1px,0) scaleX(1.04)' },
        { transform: 'translate3d(-9px,0,0) scaleX(.94)' }
      ], { duration: 2400 + i * 420, iterations: Infinity, easing: 'ease-in-out' }, capLiquidAnims);
    });
    const bubbles = s.querySelectorAll('.cap-bubble');
    Array.prototype.forEach.call(bubbles, (el, i) => {
      capFx(el, [
        { opacity: 0, transform: 'translate3d(0,0,0) scale(.5)' },
        { opacity: .82, transform: 'translate3d(' + (i % 2 ? 3 : -3) + 'px,-9px,0) scale(1)', offset: .55 },
        { opacity: 0, transform: 'translate3d(' + (i % 2 ? 5 : -5) + 'px,-19px,0) scale(.45)' }
      ], {
        duration: 2500 + (i % 3) * 430,
        delay: i * 360,
        iterations: Infinity,
        easing: 'ease-out'
      }, capLiquidAnims);
    });
    const halo = s.querySelector('.cap-halo');
    if (halo) capFx(halo, [
      { opacity: .48, transform: 'scale(.97)' },
      { opacity: .76, transform: 'scale(1.035)' },
      { opacity: .48, transform: 'scale(.97)' }
    ], { duration: 3400, iterations: Infinity, easing: 'ease-in-out' }, capLiquidAnims);
    const float = s.querySelector('.cap-float');
    if (float) capFx(float, [
      { transform: 'translate3d(0,-1.4px,0) rotate(-.25deg)' },
      { transform: 'translate3d(0,1.4px,0) rotate(.25deg)' },
      { transform: 'translate3d(0,-1.4px,0) rotate(-.25deg)' }
    ], { duration: 3600, iterations: Infinity, easing: 'ease-in-out' }, capLiquidAnims);
    const seam = s.querySelector('.cap-seam');
    if (seam) capFx(seam, [
      { opacity: .48 }, { opacity: .95 }, { opacity: .48 }
    ], { duration: 2600, iterations: Infinity, easing: 'ease-in-out' }, capLiquidAnims);
  }
  function capEntryFx() {
    const s = capGet('capShell');
    if (!s) return;
    capStopFx();
    const halves = s.querySelectorAll('.cap-half');
    Array.prototype.forEach.call(halves, (el, i) => {
      capFx(el, [
        { opacity: .1, transform: 'scale(.76) translateY(7px)' },
        { opacity: 1, transform: 'scale(1.035) translateY(0)', offset: .72 },
        { opacity: 1, transform: 'scale(1) translateY(0)' }
      ], { duration: 520, delay: i * 35, easing: 'cubic-bezier(.2,1.3,.35,1)' });
    });
    const halo = s.querySelector('.cap-halo');
    if (halo) capFx(halo, [
      { opacity: .1, transform: 'scale(.7)' },
      { opacity: .7, transform: 'scale(1.05)', offset: .7 },
      { opacity: .55, transform: 'scale(1)' }
    ], { duration: 620, easing: 'cubic-bezier(.2,.8,.3,1)' });
  }
  function capLockFx() {
    const s = capGet('capShell');
    if (!s) return;
    capStopFx();
    const halves = s.querySelectorAll('.cap-half');
    Array.prototype.forEach.call(halves, (el, i) => {
      capFx(el, [
        { opacity: .35, transform: 'scale(1.14)' },
        { opacity: 1, transform: 'scale(.965)', offset: .54 },
        { opacity: 1, transform: 'scale(1.015)', offset: .78 },
        { opacity: 1, transform: 'scale(1)' }
      ], { duration: 540, delay: i * 28, easing: 'cubic-bezier(.2,1.25,.35,1)' });
    });
    const seam = s.querySelector('.cap-seam');
    if (seam) capFx(seam, [
      { opacity: 0, transform: 'translateX(-50%) scaleY(.4)' },
      { opacity: 1, transform: 'translateX(-50%) scaleY(1.08)', offset: .4 },
      { opacity: .8, transform: 'translateX(-50%) scaleY(1)' }
    ], { duration: 520, easing: 'ease-out' });
    const halo = s.querySelector('.cap-halo');
    if (halo) capFx(halo, [
      { opacity: .18, transform: 'scale(.82)' },
      { opacity: .75, transform: 'scale(1.08)', offset: .56 },
      { opacity: .62, transform: 'scale(1)' }
    ], { duration: 620, easing: 'ease-out' });
    const sparks = s.querySelectorAll('.cap-spark i');
    Array.prototype.forEach.call(sparks, (el, i) => {
      const ang = (i / Math.max(1, sparks.length)) * Math.PI * 2;
      const r = 44 + (i % 3) * 13;
      const dx = Math.cos(ang) * r, dy = Math.sin(ang) * r * .55;
      capFx(el, [
        { opacity: 0, transform: 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0) scale(.5)' },
        { opacity: .9, transform: 'translate3d(' + (dx * .38).toFixed(1) + 'px,' + (dy * .38).toFixed(1) + 'px,0) scale(1.15)', offset: .42 },
        { opacity: 0, transform: 'translate3d(0,0,0) scale(.3)' }
      ], { duration: 560, delay: i * 18, easing: 'ease-out' });
    });
  }
  function capSparkBurst() {
    const s = capGet('capShell');
    if (!s) return;
    const sparks = s.querySelectorAll('.cap-spark i');
    Array.prototype.forEach.call(sparks, (el, i) => {
      const ang = (i / Math.max(1, sparks.length)) * Math.PI * 2;
      const r = 52 + (i % 4) * 12;
      const dx = Math.cos(ang) * r, dy = Math.sin(ang) * r * .58;
      capFx(el, [
        { opacity: 0, transform: 'translate3d(0,0,0) scale(.45)' },
        { opacity: 1, transform: 'translate3d(' + (dx * .45).toFixed(1) + 'px,' + (dy * .45).toFixed(1) + 'px,0) scale(1.2)', offset: .28 },
        { opacity: 0, transform: 'translate3d(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px,0) scale(.25)' }
      ], { duration: 700, delay: i * 12, easing: 'cubic-bezier(.16,.8,.3,1)' });
    });
  }
  function capFitTitle(text) {
    const t = capGet('capTitle');
    if (!t) return;
    const s = String(text || 'كبسولة').trim() || 'كبسولة';
    t.textContent = s;
    const len = Array.from(s).length;
    /* The title is the one flexible element: every extra character shaves a
       little font size, so a 40-character title still fits on the capsule. */
    const fs = len <= 10 ? 10.5 : Math.max(5.8, 10.5 - (len - 10) * 0.17);
    t.style.fontSize = fs.toFixed(1) + 'px';
  }
  function capFillLevel(it) {
    if (!it) return 0.7;
    const left = Math.max(0, (Number(it.open) || 0) - lgStamp());
    const total = Math.max(60000, Number(it.dur) || ((Number(it.open) || 0) - (Number(it.at) || 0)) || 86400000);
    return lgVcCapClamp(left / total, 0, 1);
  }
  function capPaintLevel(it) {
    const lvl = capFillLevel(it);
    const fills = document.querySelectorAll('#capShell .cap-fill');
    Array.prototype.forEach.call(fills, (el) => { el.style.height = (20 + lvl * 66).toFixed(1) + '%'; });
  }
  function capCanShow() {
    const box = $('chatBox');
    return !!(box && box.classList.contains('open') && !box.classList.contains('match') &&
      !box.classList.contains('cinema') && !document.body.classList.contains('game-open'));
  }
  function capShow() { const d = $('capsuleDock'); if (d) { d.classList.remove('hidden-ui'); d.classList.add('show'); } }
  function capHide() {
    const d = $('capsuleDock');
    if (d) { d.classList.remove('show'); d.classList.add('hidden-ui'); }
    capRevealed = false;
    capCurId = '';
    capStopAllFx();
  }
  function capEnsureTick(on) {
    if (on && !capTick) capTick = setInterval(() => { try { capTickFn(); } catch (e) {} }, 1000);
    if (!on && capTick) { clearInterval(capTick); capTick = 0; }
  }
  function capReveal() {
    if (capRevealed || !capCurId) return;
    capRevealed = true;
    capShownAt = capTouchAt = Date.now();
    capPlace(true, false);
  }
  function capCollapse() {
    if (!capRevealed || !capCurId) return;
    capRevealed = false;
    capPlace(false, false);
  }
  function capPlayBreak(id) {
    if (capCurId !== id) return;
    /* At expiry the capsule comes out by itself before it splits. */
    if (!capRevealed) {
      capRevealed = true;
      capShownAt = capTouchAt = Date.now();
      capPlace(true, true);
    }
    capStopMove();
    capStopAllFx();
    const s = capGet('capShell');
    if (!s || !s.animate) { capOnState(true); return; }
    const halves = s.querySelectorAll('.cap-half');
    Array.prototype.forEach.call(halves, (el, i) => {
      const dir = i ? 1 : -1;
      capFx(el, [
        { transform: 'translate3d(0,0,0) rotate(0deg)', opacity: 1 },
        { transform: 'translate3d(' + (dir * 7) + 'px,' + (dir * -3) + 'px,0) rotate(' + (dir * 2) + 'deg)', opacity: 1, offset: .2 },
        { transform: 'translate3d(' + (dir * 62) + 'px,' + (dir * 24) + 'px,0) rotate(' + (dir * 19) + 'deg)', opacity: 0 }
      ], { duration: 720, easing: 'cubic-bezier(.16,.8,.3,1)', fill: 'forwards' });
    });
    const fills = s.querySelectorAll('.cap-fill');
    Array.prototype.forEach.call(fills, (el, i) => {
      capFx(el, [
        { transform: 'scaleY(1) translateY(0)', opacity: .94 },
        { transform: 'scaleY(1.2) translateY(-4px)', opacity: 1, offset: .3 },
        { transform: 'scaleY(.55) translateY(9px)', opacity: 0 }
      ], { duration: 700, delay: i * 24, easing: 'ease-out', fill: 'forwards' });
    });
    const label = s.querySelector('.cap-label');
    if (label) capFx(label, [
      { opacity: 1, transform: 'scale(1) translateY(0)' },
      { opacity: 0, transform: 'scale(1.22) translateY(-4px)' }
    ], { duration: 300, easing: 'ease-out', fill: 'forwards' });
    const seam = s.querySelector('.cap-seam');
    if (seam) capFx(seam, [
      { opacity: .9, transform: 'translateX(-50%) scaleY(1)' },
      { opacity: 0, transform: 'translateX(-50%) scaleY(1.5)' }
    ], { duration: 260, easing: 'ease-out', fill: 'forwards' });
    const halo = s.querySelector('.cap-halo');
    if (halo) capFx(halo, [
      { opacity: .55, transform: 'scale(1)' },
      { opacity: .9, transform: 'scale(1.2)', offset: .35 },
      { opacity: 0, transform: 'scale(1.45)' }
    ], { duration: 680, easing: 'ease-out', fill: 'forwards' });
    capSparkBurst();
  }
  function capTickFn() {
    /* The counter only auto-breaks while it is really on screen. Inside the
       capsule game the dock is hidden, so due capsules stay locked until the
       user presses the row. */
    if (!capCanShow()) { capHide(); capEnsureTick(false); return; }
    const items = lgVc().items.filter((x) => x && !x.opened && Number(x.open) > 0)
      .sort((a, b) => (Number(a.open) || 0) - (Number(b.open) || 0));
    if (!items.length) { capHide(); capEnsureTick(false); return; }
    const it = items[0], id = String(it.id || '');
    if (Date.now() - capTouchAt >= 5000 && capRevealed) capCollapse();
    if (capBreakSeen[id]) return;
    const left = (Number(it.open) || 0) - lgStamp();
    if (left <= 0) { lgVcAutoOpen(it); return; }
    if (capCurId !== id) { capOnState(); return; }
    const b = capGet('capTime');
    if (b) b.textContent = lgDur(left);
    capPaintLevel(it);
  }
  function capOnState(force) {
    const items = lgVc().items.filter((x) => x && !x.opened && Number(x.open) > 0)
      .sort((a, b) => (Number(a.open) || 0) - (Number(b.open) || 0));
    if (!capCanShow()) { capHide(); capEnsureTick(false); return; }
    if (!items.length) { capHide(); capEnsureTick(false); return; }
    const it = items[0], id = String(it.id || '');
    if (capBreakSeen[id]) return;
    const left = (Number(it.open) || 0) - lgStamp();
    if (left <= 0) { lgVcAutoOpen(it); return; }
    capEnsureTick(true);
    const s = capGet('capShell');
    if (!s) return;
    const d = $('capsuleDock');
    const wasShown = !!(d && d.classList.contains('show'));
    const changed = id !== capCurId;
    capCurId = id;
    if (changed) {
      capRevealed = false;
      capStopAllFx();
      capFitTitle(it.title);
      const time = capGet('capTime');
      if (time) time.textContent = lgDur(left);
      capPaintLevel(it);
      capPlace(false, true);
      capShow();
      capStartLiquid();
      if (wasShown) capLockFx(); else capEntryFx();
    } else {
      const time = capGet('capTime');
      if (time) time.textContent = lgDur(left);
      capPaintLevel(it);
      capShow();
    }
    if (force) capReveal();
  }
  function capNearestEdge(x, y, m) {
    const dl = x, dr = m.w - x, dt = y, db = m.h - y;
    const min = Math.min(dl, dr, dt, db);
    let base = min === dl ? 'left' : min === dr ? 'right' : min === dt ? 'top' : 'bottom';
    const corner = Math.min(m.w, m.h) * 0.22;
    let vert = (dt < corner || db < corner) ? (dt < db ? 'top' : 'bottom') : '';
    let horz = (dl < corner || dr < corner) ? (dl < dr ? 'left' : 'right') : '';
    if (vert && horz) return vert + '-' + horz;
    return base;
  }
  function capBind() {
    const s = capGet('capShell');
    if (!s || s.__r51bound) return;
    s.__r51bound = 1;
    let pid = null, sx = 0, sy = 0, bx = 0, by = 0, long = 0, dragging = false, moved = false;
    s.addEventListener('pointerdown', (e) => {
      if (!$('capsuleDock') || !$('capsuleDock').classList.contains('show')) return;
      e.preventDefault(); e.stopPropagation();
      pid = e.pointerId;
      try { s.setPointerCapture(e.pointerId); } catch (err) {}
      const m = capMetrics();
      sx = e.clientX - m.left; sy = e.clientY - m.top;
      bx = capX; by = capY;
      moved = false; dragging = false;
      /* Any touch during the five-second reveal restarts the countdown
         immediately, even if the finger stays down. */
      capTouch();
      clearTimeout(long);
      long = setTimeout(() => {
        if (!moved && pid === e.pointerId) { dragging = true; s.classList.add('dragging'); capReveal(); capTouchAt = Date.now(); }
      }, 340);
    });
    s.addEventListener('pointermove', (e) => {
      if (pid !== e.pointerId) return;
      const m = capMetrics();
      const dx = (e.clientX - m.left) - sx, dy = (e.clientY - m.top) - sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      if (dragging) {
        e.preventDefault(); e.stopPropagation();
        capStopMove();
        capSetXY(lgVcCapClamp(bx + dx, -70, m.w + 70), lgVcCapClamp(by + dy, -24, m.h + 24));
        capTouchAt = Date.now();
      }
    });
    const end = (e) => {
      if (pid !== e.pointerId) return;
      clearTimeout(long);
      try { s.releasePointerCapture(e.pointerId); } catch (err) {}
      pid = null;
      s.classList.remove('dragging');
      if (dragging) {
        const m = capMetrics();
        const edge = capNearestEdge(capX, capY, m);
        capPos = { edge: edge, x: lgVcCapClamp(capX / m.w, 0, 1), y: lgVcCapClamp(capY / m.h, 0, 1) };
        capSavePos();
        capPlace(false, false);
        capRevealed = false;
        capTouchAt = Date.now();
      } else if (!moved) {
        if (capRevealed) capTouchAt = Date.now();
        else capReveal();
      }
      dragging = false; moved = false;
    };
    s.addEventListener('pointerup', end);
    s.addEventListener('pointercancel', end);
    s.addEventListener('lostpointercapture', () => { clearTimeout(long); s.classList.remove('dragging'); dragging = false; pid = null; });
    s.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  function capTouch() { if (capRevealed) capTouchAt = Date.now(); }

  /* r129: opened capsules expire after 7 days (removed from the shared
     state + their opened-note claim nodes), checked on every paint. */
  let vcPruning = false;
  function lgVcPruneOpened() {
    if (vcPruning) return;
    const WEEK = 7 * 86400000;
    const now = lgStamp();
    const expired = lgVc().items.filter((x) => x && x.opened && now - Number(x.opened) > WEEK);
    if (!expired.length) return;
    vcPruning = true;
    const ids = expired.map((x) => x.id);
    lgVcTx((st) => {
      if (!Array.isArray(st.items)) return false;
      const before = st.items.length;
      const t = lgStamp();
      st.items = st.items.filter((x) => !(x && x.opened && t - Number(x.opened) > WEEK));
      return st.items.length !== before;
    }, (err, committed) => {
      vcPruning = false;
      if (!err && committed) ids.forEach((id) => { try { db.ref('longgames/capsule_msgs/' + id).remove(); } catch (e) {} });
    });
  }

  LG_PAINT.capsule = function () {
    lgVcPruneOpened();
    const st = lgVc();
    const now = lgStamp();
    let list = '';
    st.items.slice().sort((a, b) => (a.open || 0) - (b.open || 0)).forEach((it) => {
      const ready = !!it.opened || now >= it.open;
      list += '<div class="vc-item' + (it.opened ? ' opened' : ready ? ' locked ready' : ' locked') +
          '" data-vc="' + it.id + '" role="button" tabindex="0" data-act="lgVcTap" data-arg1="' + escapeHtml(String(it.id)) + '">' +
        '<span class="vc-ic">' + (it.opened ? '💌' : '🔒') + '</span>' +
        '<div style="flex:1;min-width:0"><b>' + escapeHtml(it.title || 'كبسولة') + '</b>' +
          '<small>' + (it.opened ? 'فتحها ' + escapeHtml(it.by || '') : ready ? 'مقفلة — اضغط لتفتحها' : 'تُفتح بعد ' + lgDur(it.open - now)) + '</small>' +
          (it.opened ? '<div class="vc-body">' + escapeHtml(it.body || '') + '</div>' : '') +
        '</div>' +
        '<div class="vc-count">' + (it.opened ? 'مفتوحة' : ready ? 'جاهزة' : lgDur(it.open - now)) + '</div>' +
        (ready && !it.opened ? '<button class="lg-btn small" type="button" data-act="lgVcOpen" data-arg1="' + escapeHtml(String(it.id)) + '">افتح</button>' : '') +
      '</div>';
    });
    return '<div class="lg-card">' +
      '<div class="lg-h">اكتبوا رسالة لا تُفتح قبل وقتها</div>' +
      '<div class="lg-form">' +
        '<input class="lg-input" id="vcTitle" placeholder="عنوان الكبسولة (اختياري)" autocomplete="off">' +
        '<textarea class="lg-input" id="vcBody" placeholder="رسالة للمستقبل…"></textarea>' +
        '<div class="lg-row wrap">' +
          '<input class="lg-input cap-num" id="vcDays" type="number" inputmode="numeric" min="0" max="365" placeholder="يوم" aria-label="أيام" style="flex:1;min-width:70px">' +
          '<input class="lg-input cap-num" id="vcHours" type="number" inputmode="numeric" min="0" max="23" placeholder="ساعة" aria-label="ساعات" style="flex:1;min-width:70px">' +
          '<input class="lg-input cap-num" id="vcMinutes" type="number" inputmode="numeric" min="0" max="59" placeholder="دقيقة" aria-label="دقائق" style="flex:1;min-width:70px">' +
          '<button class="lg-btn" type="button" data-act="lgVcAdd">أقفلوا</button>' +
        '</div>' +
        '<p class="lg-hint">المهلة بالأيام والساعات والدقائق من لحظة القفل — أدق من القائمة القديمة، ومتزامنة بين الطرفين.</p>' +
      '</div>' +
    '</div>' +
    '<div class="lg-card"><div class="lg-h">كبسولاتكما (' + lgAr(st.items.length) + ')</div>' +
      (list || '<p class="lg-note">ما في كبسولات بعد — أول رسالة تنتظر وقتها.</p>') +
    '</div>';
  };
  LG_FRAME.capsule = function () {
    const now = lgStamp();
    let need = false;
    lgVc().items.forEach((it) => {
      const row = document.querySelector('#lgBody [data-vc="' + it.id + '"]');
      if (!row) return;
      const cnt = row.querySelector('.vc-count');
      if (cnt) cnt.textContent = it.opened ? 'مفتوحة' : (now >= it.open ? 'جاهزة' : lgDur(it.open - now));
      if (!it.opened && now >= it.open && !row.classList.contains('ready')) need = true;
    });
    if (need) lgPaint();
  };

  /* ── 5) Relationship Tree ────────────────────────────────────────── */
  const TREE_NAMES = ['بذرة', 'برعم', 'شتلة', 'شجرة صغيرة', 'شجرة وارفة', 'شجرة كبيرة', 'شجرة العمر'];
  function lgTree() {
    const st = lgState('tree');
    if (typeof st.points !== 'number') st.points = 0;
    if (typeof st.today !== 'number') st.today = 0;
    if (typeof st.lastDay !== 'number') st.lastDay = 0;
    st.stage = Math.floor(Math.log2(st.points + 1));
    return st;
  }
  function lgTreeWater() {
    const st = lgTree();
    const day = lgDays();
    if (st.lastDay !== day) { st.lastDay = day; st.today = 0; }
    if (st.today >= 3) { lgToast('سقيتم الشجرة اليوم — عودوا غداً 🌙'); return; }
    st.today++;
    st.points++;
    lgPush('tree');
    lgToast('لحظة جديدة في الشجرة 🌱');
  }
  function lgTreeSvg(stage) {
    const rnd = lgPrng(1234 + stage * 77);
    const cols = ['#4fae62', '#63c777', '#3f9455', '#78d68a', '#2f7d46'];
    const trunkH = 50 + stage * 9;
    let leaves = '';
    const n = Math.min(70, 6 + stage * 10);
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 24 + rnd() * (26 + stage * 6);
      const x = 150 + Math.cos(a) * r;
      const y = 118 - Math.abs(Math.sin(a)) * r * 0.78;
      const s = 8 + rnd() * 9 + stage;
      leaves += '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + s.toFixed(1) + '" fill="' + cols[Math.floor(rnd() * cols.length)] + '" opacity=".93"/>';
    }
    let flowers = '';
    if (stage >= 3) {
      const fn = Math.min(16, (stage - 2) * 4);
      for (let i = 0; i < fn; i++) {
        const a = rnd() * Math.PI * 2, r = 26 + rnd() * 54;
        flowers += '<circle cx="' + (150 + Math.cos(a) * r).toFixed(1) + '" cy="' + (118 - Math.abs(Math.sin(a)) * r * 0.72).toFixed(1) + '" r="3.4" fill="#ff9ec4"/>';
      }
    }
    return '<svg id="treeSvg" viewBox="0 0 300 240" aria-hidden="true">' +
      '<ellipse cx="150" cy="220" rx="90" ry="14" fill="rgba(126,224,140,.12)"/>' +
      '<path d="M143 220 L' + (147 - trunkH * 0.1).toFixed(1) + ' ' + (218 - trunkH) + ' Q150 ' + (210 - trunkH) + ' 153 ' + (218 - trunkH) + ' L157 220 Z" fill="#7a4a24"/>' +
      leaves + flowers +
    '</svg>';
  }
  LG_PAINT.tree = function () {
    const st = lgTree();
    const stage = st.stage;
    const cur = Math.pow(2, stage) - 1;
    const next = Math.pow(2, stage + 1) - 1;
    const pct = Math.max(0, Math.min(1, (st.points - cur) / Math.max(1, next - cur)));
    return '<div class="lg-card">' +
      '<div class="lg-row"><div style="flex:1"><div class="lg-h">' + (TREE_NAMES[Math.min(stage, TREE_NAMES.length - 1)]) + '</div><div class="lg-big">' + lgAr(st.points) + ' لحظة</div></div><span class="lg-chip">🌳</span></div>' +
      lgTreeSvg(stage) +
      '<div class="tr-bar"><i style="width:' + (pct * 100).toFixed(1) + '%"></i></div>' +
      '<div class="lg-note">' + lgAr(st.points) + ' / ' + lgAr(next) + ' حتى المستوى القادم</div>' +
      '<div class="lg-row" style="margin-top:10px">' +
        '<button class="lg-btn" type="button" data-act="lgTreeWater" style="flex:1">🌿 أضيفوا لحظة (' + lgAr(3 - Math.min(3, st.today)) + ' اليوم)</button>' +
      '</div>' +
      '<p class="lg-hint">كل نقطة تنمو لوغاريتمياً: المستوى = log₂(النقاط + ١). ٣ لحظات في اليوم تكفي.</p>' +
    '</div>';
  };

  /* ── 6) Co-op Diner ──────────────────────────────────────────────── */
  const DN_ING = [
    { id: 'bread', e: '🍞', n: 'خبز' },
    { id: 'meat', e: '🥩', n: 'لحم' },
    { id: 'cheese', e: '🧀', n: 'جبن' },
    { id: 'lettuce', e: '🥬', n: 'خس' },
    { id: 'tomato', e: '🍅', n: 'بندورة' },
    { id: 'onion', e: '🧅', n: 'بصل' }
  ];
  const DN_FACES = ['🧑', '👩', '🧔', '👧', '🧓', '👨‍🦱', '👩‍🦰'];
  function dnIng(id) { return DN_ING.find((x) => x.id === id) || { id, e: '❔', n: id }; }
  function lgDn() {
    const st = lgState('diner');
    if (!st.seed) st.seed = Math.floor(Math.random() * 1e9);
    if (!Array.isArray(st.orders)) st.orders = [];
    if (typeof st.nextId !== 'number') st.nextId = 0;
    if (!Array.isArray(st.tray)) st.tray = [];
    if (typeof st.coins !== 'number') st.coins = 0;
    if (typeof st.served !== 'number') st.served = 0;
    if (typeof st.lost !== 'number') st.lost = 0;
    if (!st.nextAt) st.nextAt = lgStamp() + 6000;
    return st;
  }
  function lgDnMake(st) {
    const rnd = lgPrng((st.seed + st.nextId * 2654435761) >>> 0);
    const n = 1 + Math.floor(rnd() * 3);
    const pool = DN_ING.map((x) => x.id);
    const items = [];
    for (let i = 0; i < n; i++) items.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]);
    const id = 'o' + st.nextId;
    st.nextId++;
    return { id, items, at: lgStamp(), pat: (14 + n * 7) * 1000, face: DN_FACES[Math.floor(rnd() * DN_FACES.length)] };
  }
  function lgDnAdd(id) {
    const st = lgDn();
    if (st.tray.length >= 3) { lgToast('الصينية تكفي ٣ مكوّنات'); return; }
    st.tray.push(id);
    lgPush('diner');
  }
  function lgDnClear() {
    const st = lgDn();
    st.tray = [];
    lgPush('diner');
  }
  function lgDnServe() {
    const st = lgDn();
    if (!st.tray.length) { lgToast('حطّوا مكوّنات بالصينية أولاً'); return; }
    const key = st.tray.slice().sort().join('|');
    const idx = st.orders.findIndex((o) => o.items.slice().sort().join('|') === key);
    if (idx < 0) {
      st.tray = [];
      lgPush('diner');
      lgToast('ما في طلب مطابق — راجعوا المكوّنات');
      return;
    }
    const o = st.orders.splice(idx, 1)[0];
    const tip = Math.max(2, Math.round((o.pat - (lgStamp() - o.at)) / 4000));
    const gain = 10 + o.items.length * 5 + tip;
    st.coins += gain;
    st.served++;
    st.tray = [];
    lgPush('diner');
    lgToast('تسليم ناجح! +' + lgAr(gain) + ' 🪙');
  }
  LG_PAINT.diner = function () {
    const st = lgDn();
    const now = lgStamp();
    let cust = '';
    st.orders.forEach((o) => {
      const left = Math.max(0, 1 - (now - o.at) / o.pat);
      cust += '<div class="dn-card" data-dn="' + o.id + '">' +
        '<div class="dn-emoji">' + o.face + ' ' + o.items.map((id) => dnIng(id).e).join('') + '</div>' +
        '<b>' + o.items.map((id) => dnIng(id).n).join(' + ') + '</b>' +
        '<div class="dn-patience"><i style="width:' + (left * 100).toFixed(1) + '%;background:' + (left < .3 ? '#ff6b6b' : left < .6 ? '#ffd166' : '#7ee08c') + '"></i></div>' +
      '</div>';
    });
    let ing = '';
    DN_ING.forEach((it) => {
      ing += '<button type="button" data-act="lgDnAdd" data-arg1="' + escapeHtml(String(it.id)) + '">' + it.e + ' ' + it.n + '</button>';
    });
    const tray = st.tray.map((id) => dnIng(id).e).join(' ');
    return '<div class="lg-card">' +
      '<div class="lg-row"><span class="lg-chip">🧾 ' + lgAr(st.served) + ' طلب</span><span class="lg-chip">😞 ' + lgAr(st.lost) + '</span><span class="lg-chip">🪙 ' + lgAr(st.coins) + '</span></div>' +
      '<div class="dn-cust" style="margin-top:10px">' + (cust || '<div class="dn-card"><b>بانتظار زبون…</b><small>جهّزوا أنفسكم</small></div>') + '</div>' +
      '<div class="dn-ing">' + ing + '</div>' +
      '<div class="dn-tray"><span class="lg-note">الصينية:</span> ' + (tray || '<span class="lg-note">فاضية</span>') + '</div>' +
      '<div class="lg-row" style="margin-top:9px">' +
        '<button class="lg-btn" type="button" data-act="lgDnServe" style="flex:1">قدّموا الطلب</button>' +
        '<button class="lg-btn ghost" type="button" data-act="lgDnClear">مسح</button>' +
      '</div>' +
      '<p class="lg-hint">٤١ تركيبة ممكنة من ٦ مكوّنات. كل زبون يصبر ثوانٍ معدودة — تعاونوا بسرعة.</p>' +
    '</div>';
  };
  LG_MOUNT.diner = function () {
    lgDnEls = [];
    document.querySelectorAll('#lgBody [data-dn]').forEach((el) => {
      lgDnEls.push({ id: el.dataset.dn, bar: el.querySelector('.dn-patience i') });
    });
  };
  LG_FRAME.diner = function () {
    const st = lgDn();
    const now = lgStamp();
    let changed = false;
    for (let i = st.orders.length - 1; i >= 0; i--) {
      const o = st.orders[i];
      if (now > o.at + o.pat) { st.orders.splice(i, 1); st.lost++; changed = true; }
    }
    if (st.orders.length < 3 && now >= st.nextAt) {
      st.orders.push(lgDnMake(st));
      st.nextAt = now + 12000 + Math.floor(Math.random() * 6000);
      changed = true;
    }
    if (changed) { lgPush('diner'); return; }
    lgDnEls.forEach((r) => {
      const o = st.orders.find((x) => x.id === r.id);
      if (!o || !r.bar) return;
      const left = Math.max(0, 1 - (now - o.at) / o.pat);
      r.bar.style.width = (left * 100).toFixed(1) + '%';
      r.bar.style.background = left < .3 ? '#ff6b6b' : left < .6 ? '#ffd166' : '#7ee08c';
    });
  };

  /* ── 7) Couple's Star Empire (Perlin-noise endless universe) ─────── */
  const ST_NAMES = ['أورا', 'نوفا', 'سيلا', 'تيرا', 'لونا', 'فيرا', 'كايرو', 'زين', 'ريما', 'ميرا', 'أطلس', 'بيتا', 'غاما', 'دلتا', 'هيلا', 'أوميغا', 'ريغا', 'سيرين'];
  const ST_TYPES = [
    { n: 'صخري', e: '🪨', c1: '#c9b7a8', c2: '#6b5a4c', cost: 10, ore: 18, pop: 0 },
    { n: 'مائي', e: '🌊', c1: '#66d0ff', c2: '#1d5c9e', cost: 15, ore: 4, pop: 8 },
    { n: 'غازي', e: '💫', c1: '#ffd166', c2: '#c48a1e', cost: 25, ore: 22, pop: 3 }
  ];
  function lgHash2(x, y, s) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 144269504)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function lgNoise2(x, y, s) {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = lgHash2(x0, y0, s), b = lgHash2(x0 + 1, y0, s);
    const c = lgHash2(x0, y0 + 1, s), d = lgHash2(x0 + 1, y0 + 1, s);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  function lgStPlanet(gx, gy, seed) {
    const n = lgNoise2(gx / 2.6, gy / 2.6, seed);
    if (n < 0.60) return null;
    const kind = n > 0.83 ? 2 : n > 0.72 ? 1 : 0;
    const tail = Math.abs((gx * 31 + gy * 17) % 90) + 10;
    return { gx, gy, kind, name: ST_NAMES[Math.floor(lgHash2(gx, gy, seed + 9) * ST_NAMES.length)] + ' ' + tail };
  }
  function lgSt() {
    const st = lgState('empire');
    if (typeof st.cx !== 'number') st.cx = 0;
    if (typeof st.cy !== 'number') st.cy = 0;
    if (!st.seed) st.seed = 1337;
    if (!st.seen || typeof st.seen !== 'object') st.seen = {};
    if (typeof st.pop !== 'number') st.pop = 0;
    if (typeof st.ore !== 'number') st.ore = 30;
    lgStScan(st);
    return st;
  }
  function lgStScan(st) {
    let found = 0;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const gx = st.cx + dx, gy = st.cy + dy;
        const p = lgStPlanet(gx, gy, st.seed);
        if (!p) continue;
        const k = gx + ',' + gy;
        if (st.seen[k]) continue;
        st.seen[k] = { gx, gy, k: p.kind, name: p.name, claimed: 0, at: Date.now() };
        found++;
      }
    }
    if (found) lgSync('empire');
    return found;
  }
  function lgStMove(dx, dy) {
    const st = lgSt();
    st.cx += dx;
    st.cy += dy;
    lgStScan(st);
    lgPush('empire');
  }
  function lgStClaim(key) {
    const st = lgSt();
    const p = st.seen[key];
    if (!p || p.claimed) return;
    const t = ST_TYPES[p.k] || ST_TYPES[0];
    if (st.ore < t.cost) { lgToast('تحتاج ' + lgAr(t.cost) + ' خام لاستعمار ' + t.n); return; }
    st.ore -= t.cost;
    st.ore += t.ore;
    st.pop += t.pop;
    p.claimed = 1;
    lgPush('empire');
    lgToast('استعمرتم ' + p.name + ' ' + t.e);
  }
  function lgMod(v, m) { return ((v % m) + m) % m; }
  function lgStDraw() {
    const st = lgSt();
    const c = $('stCanvas');
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const W = c.width, H = c.height;
    if (!W || !H) return;
    ctx.fillStyle = '#02020a';
    ctx.fillRect(0, 0, W, H);
    const t = performance.now() / 1000;
    for (let i = 0; i < 130; i++) {
      const sx = lgMod(lgHash2(i, 1, 7) * W - st.cx * 7, W);
      const sy = lgMod(lgHash2(i, 2, 11) * H - st.cy * 6, H);
      const tw = 0.45 + 0.55 * Math.abs(Math.sin(t * 1.3 + i));
      ctx.fillStyle = 'rgba(255,255,255,' + (0.16 + 0.6 * tw).toFixed(2) + ')';
      ctx.fillRect(sx, sy, 1.3, 1.3);
    }
    const span = 3;
    const stepX = W / (span * 2 + 1), stepY = H / (span * 2 + 1);
    for (let gy = st.cy - span; gy <= st.cy + span; gy++) {
      for (let gx = st.cx - span; gx <= st.cx + span; gx++) {
        const p = lgStPlanet(gx, gy, st.seed);
        if (!p) continue;
        const x = W / 2 + (gx - st.cx) * stepX;
        const y = H / 2 + (gy - st.cy) * stepY;
        const tdef = ST_TYPES[p.kind];
        const rad = Math.min(stepX, stepY) * (0.16 + lgHash2(gx, gy, 3) * 0.13);
        if (p.kind === 2) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(-0.28);
          ctx.beginPath();
          ctx.ellipse(0, 0, rad * 1.75, rad * 0.55, 0, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255,209,102,.5)';
          ctx.lineWidth = Math.max(1, rad * 0.16);
          ctx.stroke();
          ctx.restore();
        }
        const g = ctx.createRadialGradient(x - rad * 0.35, y - rad * 0.4, rad * 0.15, x, y, rad);
        g.addColorStop(0, tdef.c1);
        g.addColorStop(1, tdef.c2);
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        const key = gx + ',' + gy;
        if (st.seen[key] && st.seen[key].claimed) {
          ctx.beginPath();
          ctx.arc(x, y, rad + 4, 0, Math.PI * 2);
          ctx.strokeStyle = '#7ee08c';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
    }
    ctx.beginPath();
    ctx.moveTo(W / 2, H / 2 - 7);
    ctx.lineTo(W / 2 - 5, H / 2 + 5);
    ctx.lineTo(W / 2 + 5, H / 2 + 5);
    ctx.closePath();
    ctx.fillStyle = '#5ee0ff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(94,224,255,.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, Math.min(stepX, stepY) * 2.5, 0, Math.PI * 2);
    ctx.stroke();
  }
  LG_PAINT.empire = function () {
    const st = lgSt();
    const keys = Object.keys(st.seen).sort((a, b) => (st.seen[b].at || 0) - (st.seen[a].at || 0));
    let list = '';
    keys.slice(0, 10).forEach((k) => {
      const p = st.seen[k];
      const t = ST_TYPES[p.k] || ST_TYPES[0];
      list += '<div class="st-planet"><span class="st-orb" style="background:radial-gradient(circle at 32% 28%,' + t.c1 + ',' + t.c2 + ')"></span>' +
        '<div style="flex:1;min-width:0"><b style="font-size:12.5px">' + escapeHtml(p.name) + '</b><small style="display:block;color:#a99cc6;font-size:11px">' + t.e + ' ' + t.n + (p.claimed ? ' • مستعمرة' : ' • خام ' + lgAr(t.cost)) + '</small></div>' +
        (p.claimed ? '<span class="lg-chip">✔</span>' : '<button class="lg-btn small" type="button" data-act="lgStClaim" data-arg1="' + escapeHtml(String(k)) + '">استعمار</button>') +
      '</div>';
    });
    return '<div class="lg-card">' +
      '<div class="lg-row wrap"><span class="lg-chip">🪐 ' + lgAr(keys.length) + ' مكتشف</span><span class="lg-chip">⛏️ ' + lgAr(st.ore) + '</span><span class="lg-chip">👥 ' + lgAr(st.pop) + '</span><span class="lg-chip">'+lgAr(st.cx)+','+lgAr(st.cy)+'</span></div>' +
      '<canvas id="stCanvas" style="margin-top:10px"></canvas>' +
      '<div class="dg-pad" style="margin-top:8px">' +
        '<span></span><button type="button" data-act="lgStMove" data-arg1="0" data-arg2="-1" aria-label="شمال">▲</button><span></span>' +
        '<button type="button" data-act="lgStMove" data-arg1="-1" data-arg2="0" aria-label="غرب">◀</button><span></span>' +
        '<button type="button" data-act="lgStMove" data-arg1="1" data-arg2="0" aria-label="شرق">▶</button>' +
        '<span></span><button type="button" data-act="lgStMove" data-arg1="0" data-arg2="1" aria-label="جنوب">▼</button><span></span>' +
      '</div>' +
      '<p class="lg-hint">الكون يُولَّد من ضجيج Perlin — كل خطوة تكشف كواكب جديدة. الاستعمار يستهلك خاماً ويعيد موارد.</p>' +
    '</div>' +
    '<div class="lg-card"><div class="lg-h">أحدث الكواكب</div>' + (list || '<p class="lg-note">تحرّكوا لكشف أول كوكب.</p>') + '</div>';
  };
  LG_MOUNT.empire = function () {
    const c = $('stCanvas');
    if (!c) return;
    const w = c.clientWidth || 320;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(w * dpr);
    c.height = Math.round(w * dpr * 0.74);
    lgStDraw();
  };
  LG_FRAME.empire = function () {
    const t = performance.now();
    if (t - lgStT < 55) return;
    lgStT = t;
    lgStDraw();
  };

  /* ── 8) Dream Board & Savings Tracker ────────────────────────────── */
  function lgDm() {
    const st = lgState('dreams');
    if (!Array.isArray(st.goals)) st.goals = [];
    if (!Array.isArray(st.done)) st.done = [];
    return st;
  }
  function lgDmAdd() {
    const t = $('dmTitle'), a = $('dmAmount');
    const title = t ? String(t.value || '').trim() : '';
    const target = Math.max(1, Math.round(Number(a && a.value) || 0));
    if (!title) { lgToast('سمّوا الحلم أولاً'); if (t) t.focus(); return; }
    if (!target) { lgToast('حدّدوا المبلغ المطلوب'); if (a) a.focus(); return; }
    const st = lgDm();
    st.goals.push({ id: 'g' + Date.now().toString(36), title: title.slice(0, 60), target, saved: 0, at: Date.now() });
    lgPush('dreams');
    lgToast('أضفتوا حلماً جديداً 🌠');
  }
  function lgDmSave(id, amt) {
    const st = lgDm();
    const g = st.goals.find((x) => x.id === id);
    if (!g) return;
    g.saved = Math.min(g.target, (g.saved || 0) + amt);
    /* Milestone queue: the oldest fully-funded dream is shifted out and the
       next one becomes the active milestone. */
    const goalsQueue = st.goals.slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    let hit = 0;
    while (goalsQueue.length && goalsQueue[0].saved >= goalsQueue[0].target) {
      const done = goalsQueue.shift();
      st.goals = st.goals.filter((x) => x.id !== done.id);
      st.done.unshift({ id: done.id, title: done.title, target: done.target, saved: done.saved, at: done.at, doneAt: Date.now() });
      hit++;
    }
    lgPush('dreams');
    if (hit) lgToast('تحقق الحلم: ' + ((st.done[0] && st.done[0].title) || '') + ' 🎉');
    else if (g.saved >= g.target) lgToast('وصلتم للهدف 🎉');
  }
  function lgDmRemove(id) {
    const st = lgDm();
    st.goals = st.goals.filter((x) => x.id !== id);
    lgPush('dreams');
  }
  LG_PAINT.dreams = function () {
    const st = lgDm();
    let goals = '';
    const sorted = st.goals.slice().sort((a, b) => (a.at || 0) - (b.at || 0));
    sorted.forEach((g, i) => {
      const pct = Math.max(0, Math.min(100, (g.saved / g.target) * 100));
      goals += '<div class="dm-goal">' +
        '<b>' + escapeHtml(g.title) + '</b>' +
        '<small>' + (i === 0 ? 'المرحلة الحالية • ' : '') + lgAr(g.saved) + ' من ' + lgAr(g.target) + ' (باقي ' + lgAr(Math.max(0, g.target - g.saved)) + ')</small>' +
        '<div class="dm-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' +
        '<div class="lg-row" style="margin-top:8px">' +
          '<button class="lg-btn small ghost" type="button" data-act="lgDmSave" data-arg1="' + escapeHtml(String(g.id)) + '" data-arg2="10">+١٠</button>' +
          '<button class="lg-btn small ghost" type="button" data-act="lgDmSave" data-arg1="' + escapeHtml(String(g.id)) + '" data-arg2="50">+٥٠</button>' +
          '<button class="lg-btn small" type="button" data-act="lgDmSave" data-arg1="' + escapeHtml(String(g.id)) + '" data-arg2="100">+١٠٠</button>' +
          '<button class="lg-btn small ghost" type="button" data-act="lgDmRemove" data-arg1="' + escapeHtml(String(g.id)) + '" aria-label="حذف">✕</button>' +
        '</div>' +
      '</div>';
    });
    let done = '';
    st.done.slice(0, 6).forEach((g) => {
      done += '<div class="lg-mini"><b>✅ ' + escapeHtml(g.title) + '</b><small>' + lgAr(g.target) + '</small></div>';
    });
    return '<div class="lg-card">' +
      '<div class="lg-h">حلم جديد</div>' +
      '<div class="lg-row"><input class="lg-input" id="dmTitle" maxlength="60" placeholder="مثلاً: رحلة إلى البحر" autocomplete="off"><input class="lg-input" id="dmAmount" style="flex:0 0 90px" inputmode="numeric" placeholder="المبلغ"></div>' +
      '<button class="lg-btn" type="button" data-act="lgDmAdd" style="width:100%;margin-top:8px">أضيفوا للحلم</button>' +
    '</div>' +
    '<div class="lg-card"><div class="lg-h">أحلامكما (' + lgAr(st.goals.length) + ')</div>' + (goals || '<p class="lg-note">ما في أحلام بعد — ابدأوا بحلم صغير.</p>') + '</div>' +
    (st.done.length ? '<div class="lg-card"><div class="lg-h">تحققت (' + lgAr(st.done.length) + ')</div>' + done + '</div>' : '');
  };

  /* ── 9) Infinite Scenario Book ───────────────────────────────────── */
  const SC_SCENES = [
    { id: 'rain', t: 'مقهى تحت المطر', q: 'المطر يهطل بغزارة والمقهى الصغير يضيق بالضحكات. مقعدان بجانب النافذة فقط.', o: [
      { t: 'تدخلون وتطلبون شراباً ساخناً', r: 'جلسة قريبة من البخار، ويداكما تتلامسان فوق الكوب. المطر صار موسيقى خلفية.' },
      { t: 'تبقون تحت المظلة متلاصقين', r: 'قطرات على كتفيكما، وضحكة واحدة تكفي لتدفئة الشارع كله.' }
    ]},
    { id: 'sea', t: 'آخر قطار إلى البحر', q: 'القطار شبه فارغ والساعة تقترب من منتصف الليل. المحطة الأخيرة تطل على ماء أسود.', o: [
      { t: 'تنزلون عند المحطة الأخيرة', r: 'رمل بارد تحت الأقدام، ونجوم تتسلل بين الغيوم. البحر يهمس شيئاً لا يُفهم.' },
      { t: 'تبقون في القطار حتى النهاية', r: 'الكونداكتور يطفئ الأنوار، وأنتما تشتركان في سماعة واحدة وأغنية قديمة.' }
    ]},
    { id: 'snow', t: 'أول ثلج', q: 'بينما تعودان من السوق، تبدأ أول ندفة بالهبوط. الشارع يخلو فجأة.', o: [
      { t: 'تصنعون رجلاً ثلجياً صغيراً', r: 'له أنف من جزرة ووشاح من scarfك. تضحكان كطفلين والثلج يغطي شعركما.' },
      { t: 'تهربان إلى أقرب مقهى', r: 'نافذة ضبابية، كاكاو ساخن، ورسومات بأصابعكما على البخار.' }
    ]},
    { id: 'stars', t: 'سطح المبنى والنجوم', q: 'سلّم معدني يوصل إلى سطح يطل على المدينة. السماء صافية بشكل غير معتاد.', o: [
      { t: 'تعدّان الشهب معاً', r: 'تعدّون حتى سبعة، ثم تنسون العد وتنظرون إلى بعضكما بدلاً من السماء.' },
      { t: 'تحضران بطانية وشاياً', r: 'ريح خفيفة، وشاي يبرد ببطء، وحديث لا ينتهي عن المستقبل.' }
    ]},
    { id: 'market', t: 'سوق شعبي قديم', q: 'أزقة ضيقة، فوانيس ورقية، ورائحة توابل. بائع يصرّ أن يهديكما تميمة حظ.', o: [
      { t: 'تشتريان التميمة', r: 'تعلقانها على حقيبة واحدة. \"حظنا صار مشترك\" تقولها وتضحك.' },
      { t: 'تتجولان حتى الإغلاق', r: 'آخر الفوانيس تنطفئ، وأنتما تحملان أكياساً صغيرة وضحكات كبيرة.' }
    ]},
    { id: 'kitchen', t: 'مطبخ منتصف الليل', q: 'الثلاجة شبه فارغة، لكن الرغبة في شيء دافئ أقوى من النوم.', o: [
      { t: 'تصنعان فطائر بالجبن', r: 'الدقيق على الأنف، والزبدة تفوح. تأكلان واقفين لأن الطاولة مليئة بالأكواب.' },
      { t: 'تطلبان طعاماً معاً', r: 'تنتظران عند الباب، وتقتسمان أول لقمة قبل أن يجفّ البخار.' }
    ]},
    { id: 'library', t: 'مكتبة صامتة', q: 'رفوف عالية وسلّم متحرك. كتاب واحد فقط مفتوح على الطاولة.', o: [
      { t: 'تقرآن فصلاً بصوت منخفض', r: 'رأسك على كتفها، وصفحة تنقلب كل دقيقة، والوقت يتوقف تقريباً.' },
      { t: 'تكتبان رسالة داخل الكتاب', r: 'رسالة قصيرة لمن سيجدها بعد سنوات. توقّعانها باسمان صغيران.' }
    ]},
    { id: 'power', t: 'انقطاع الكهرباء', q: 'البيت يغرق في الظلام فجأة. الهاتفان على وشك النفاد.', o: [
      { t: 'تشعلان شمعة واحدة', r: 'ظلال ترقص على الجدران، وقصص تُروى بصوت أخفض من المعتاد.' },
      { t: 'تخرجان إلى الشرفة', r: 'المدينة كلها مظلمة، والنجوم تظهر كأنها لأول مرة. تتشاركان سماعة.' }
    ]},
    { id: 'trip', t: 'خطة سفر مفاجئة', q: 'خريطة على الأرض، وثلاث مدن circled بالقلم. ما عندكما حجوزات بعد.', o: [
      { t: 'تحجزان أول تذكرة', r: 'قرار في دقيقة، وضحكة nerviosa. الحقيبة تبقى مفتوحة حتى الصباح.' },
      { t: 'تؤجلان وتخططان أكثر', r: 'قائمة أماكن، ميزانية على منديل، ووعد بأنها \"السنة الجاي أكيد\".' }
    ]},
    { id: 'garden', t: 'حديقة مهجورة', q: 'بوابة حديدية مفتوحة، وورود تنمو بلا ترتيب بين الحجارة.', o: [
      { t: 'تزرعان شيئاً صغيراً', r: 'حفرة صغيرة، بذرة، وماء من زجاجة. تتفقان على العودة كل أسبوع.' },
      { t: 'تجلسان على المقعد الخشبي', r: 'غروب برتقالي، ويد على يد، وصمت مريح لا يحتاج كلاماً.' }
    ]}
  ];
  function lgSc() {
    const st = lgState('story');
    if (!Array.isArray(st.queue)) st.queue = [];
    if (!Array.isArray(st.log)) st.log = [];
    if (typeof st.turn !== 'number') st.turn = 0;
    if (!st.cur) {
      st.cur = SC_SCENES[Math.floor(Math.random() * SC_SCENES.length)].id;
      lgSync('story');
    }
    return st;
  }
  function lgScPick(i) {
    const st = lgSc();
    if (st.pending) return;
    const sc = SC_SCENES.find((s) => s.id === st.cur);
    const op = sc && sc.o && sc.o[i];
    if (!op) return;
    st.pending = op.r;
    st.pick = i;
    st.turn = (st.turn || 0) + 1;
    st.log.unshift({ t: sc.t, c: op.t, at: Date.now() });
    if (st.log.length > 30) st.log.length = 30;
    lgPush('story');
  }
  function lgScNext() {
    const st = lgSc();
    if (!st.pending) return;
    st.pending = '';
    st.pick = -1;
    if (!st.queue.length) {
      const ids = SC_SCENES.map((s) => s.id).filter((id) => id !== st.cur);
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
      }
      st.queue = ids;
    }
    st.cur = st.queue.shift() || SC_SCENES[0].id;
    lgPush('story');
  }
  LG_PAINT.story = function () {
    const st = lgSc();
    const sc = SC_SCENES.find((s) => s.id === st.cur) || SC_SCENES[0];
    let page = '';
    if (st.pending) {
      page = '<div class="sc-page"><h4>' + escapeHtml(sc.t) + '</h4>' +
        '<div class="sc-res">' + escapeHtml(st.pending) + '</div>' +
        '<button class="sc-opt mine" type="button" data-act="lgScNext" style="margin-top:12px">الصفحة التالية ←</button>' +
      '</div>';
    } else {
      let opts = '';
      sc.o.forEach((op, i) => {
        opts += '<button class="sc-opt" type="button" data-act="lgScPick" data-arg1="' + escapeHtml(String(i)) + '">' + escapeHtml(op.t) + '</button>';
      });
      page = '<div class="sc-page"><h4>' + escapeHtml(sc.t) + '</h4>' +
        '<div class="lg-note" style="color:#6b543c">' + escapeHtml(sc.q) + '</div>' + opts + '</div>';
    }
    let log = '';
    st.log.slice(0, 5).forEach((l) => {
      log += '<div class="lg-mini"><b>' + escapeHtml(l.t) + '</b><small>' + escapeHtml(l.c) + '</small></div>';
    });
    return '<div class="lg-card"><div class="sc-book">' + page + '</div>' +
      '<p class="lg-hint">كل صفحة تُسحب من قائمة لم تُقرأ بعد، فلا تتكرر حكاية قبل أن تُقرأ كلها.</p></div>' +
      (log ? '<div class="lg-card"><div class="lg-h">آخر اختياراتكما</div>' + log + '</div>' : '');
  };

  /* ── 10) Co-op Logic Temple ──────────────────────────────────────── */
  function lgTpMake(seed) {
    const rnd = lgPrng(seed >>> 0);
    const pool = [1, 2, 3, 4, 5, 6];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }
    const code = pool.slice(0, 4);
    const sum = code.reduce((a, b) => a + b, 0);
    const cands = [
      'مجموع الأرقام = ' + lgAr(sum),
      'الرقم الأول + الأخير = ' + lgAr(code[0] + code[3]),
      'الرقم الثاني + الثالث = ' + lgAr(code[1] + code[2]),
      'الرقم الأول ' + (code[0] > code[2] ? 'أكبر' : 'أصغر') + ' من الثالث',
      'الرقم الثاني ' + (code[1] % 2 ? 'فردي' : 'زوجي'),
      'الرقم الأخير ' + (code[3] % 2 ? 'فردي' : 'زوجي'),
      'الأرقام الأربعة مختلفة'
    ];
    const clues = [];
    while (cands.length && clues.length < 4) {
      const k = Math.floor(rnd() * cands.length);
      clues.push(cands.splice(k, 1)[0]);
    }
    return { code, clues };
  }
  function lgTp() {
    const st = lgState('temple');
    let fresh = false;
    if (!st.seed) { st.seed = Math.floor(Math.random() * 1e9) || 1; fresh = true; }
    if (!st.puzzle || !Array.isArray(st.puzzle.code)) {
      st.puzzle = lgTpMake(st.seed);
      st.attempts = [];
      if (typeof st.solved !== 'number') st.solved = 0;
      fresh = true;
    }
    if (!Array.isArray(st.attempts)) { st.attempts = []; fresh = true; }
    if (typeof st.solved !== 'number') { st.solved = 0; fresh = true; }
    if (fresh) lgSync('temple');
    return st;
  }
  function lgTpSubmit() {
    const st = lgTp();
    if (st.done) return;
    const code = st.puzzle.code;
    const got = [];
    for (let i = 0; i < 4; i++) {
      const el = $('tp' + i);
      const v = el ? parseInt(String(el.value || '').replace(/[^0-9]/g, ''), 10) : NaN;
      if (!v || v < 1 || v > 6) { lgToast('كل خانة رقم من ١ إلى ٦'); if (el) el.focus(); return; }
      got.push(v);
    }
    if (new Set(got).size !== 4) { lgToast('أربعة أرقام مختلفة، بلا تكرار'); return; }
    let exact = 0, near = 0;
    got.forEach((v, i) => {
      if (v === code[i]) exact++;
      else if (code.indexOf(v) >= 0) near++;
    });
    if (exact === 4) {
      st.done = Date.now();
      st.solved = (st.solved || 0) + 1;
      lgPush('temple');
      lgToast('فتحتوا المعبد! الشيفرة ' + code.join(' '));
      return;
    }
    st.attempts.unshift({ code: got, exact, near, at: Date.now() });
    if (st.attempts.length > 8) st.attempts.length = 8;
    lgPush('temple');
    lgToast(lgAr(exact) + ' بالمكان الصحيح، ' + lgAr(near) + ' بمكان ثاني');
  }
  function lgTpNew() {
    const st = lgTp();
    st.seed = (Math.imul(st.seed, 1664525) + 1013904223) >>> 0;
    st.puzzle = lgTpMake(st.seed);
    st.attempts = [];
    st.done = 0;
    lgPush('temple');
    lgToast('لغز جديد من جواب جديد 🏛️');
  }
  LG_PAINT.temple = function () {
    const st = lgTp();
    let clues = '';
    st.puzzle.clues.forEach((c) => { clues += '<div class="tp-clue">🔹 ' + escapeHtml(c) + '</div>'; });
    let tries = '';
    st.attempts.forEach((a) => {
      tries += '<div class="lg-mini"><b style="direction:ltr;letter-spacing:3px">' + a.code.join(' ') + '</b><small>' + lgAr(a.exact) + ' صح • ' + lgAr(a.near) + ' قريب</small></div>';
    });
    const reveal = !!st.done || st.attempts.length >= 6;
    let inputs = '';
    for (let i = 0; i < 4; i++) {
      inputs += '<input id="tp' + i + '" type="tel" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="خانة ' + (i + 1) + '">';
    }
    return '<div class="lg-card">' +
      '<div class="lg-row"><div style="flex:1"><div class="lg-h">الشيفرة السرّية</div><div class="lg-note">كل تلميح صحيح، والجواب هو اللي وُلّدت منه.</div></div><span class="lg-chip">🏛️</span></div>' +
      clues +
      (reveal ? '<div class="tp-clue mine">الشيفرة: ' + (st.done ? st.puzzle.code.join(' ') : '••••') + (st.done ? ' ✅' : ' — ستظهر بعد ٦ محاولات') + '</div>' : '') +
      (st.done
        ? '<div class="lg-row" style="margin-top:10px"><button class="lg-btn" type="button" data-act="lgTpNew" style="flex:1">لغز جديد</button></div>'
        : '<div class="tp-code">' + inputs + '</div><div class="lg-row"><button class="lg-btn" type="button" data-act="lgTpSubmit" style="flex:1">افتحوا الباب</button><button class="lg-btn ghost" type="button" data-act="lgTpNew">لغز جديد</button></div>') +
      (tries ? '<div style="margin-top:10px"><div class="lg-h">محاولاتكما</div>' + tries + '</div>' : '') +
      '<p class="lg-hint">اللغز يُبنى بالعكس: نختار الجواب أولاً ثم نولّد تلميحات صحيحة منه.</p>' +
    '</div>';
  };

  lgInit();
  capBind();
  capOnState();
  $('gsLeave').addEventListener('click', () => leaveGame());
  $('dwLeave').addEventListener('click', () => leaveGame());
  if ($('gsPics')) $('gsPics').addEventListener('click', () => pzOpenPicker());
  if ($('pzPickerClose')) $('pzPickerClose').addEventListener('click', () => $('pzPicker').classList.remove('open'));
  if ($('pzPicker')) $('pzPicker').addEventListener('click', (e) => { if (e.target === $('pzPicker')) $('pzPicker').classList.remove('open'); });

  function inviteGame(game, modeKey) {
    closeGamesModal();
    if (!myName && !startChat()) return;
    const meta = GAME_META[game] || { name: game };
    if (game === 'rps') pushGameMsg('لعبة حجر ورقة مقص', { type: 'rps', game: 'rps', by: myName, st: 'pending' });
    else pushGameMsg('دعوة للعب ' + meta.name + (modeKey && UNO_MODES[modeKey] ? ' — ' + UNO_MODES[modeKey].name : ''), { type: 'game', game: game, mode: modeKey || '', by: myName, st: 'pending' });
    gameSound(640, 0.08, 'sine', 0.07);
  }

  function rpsPick(id, choice) {
    if (!myName || !RPS_LABEL[choice]) return;
    db.ref('chat_messages/' + id + '/picks/' + myName).set(choice);
    gameSound(680, 0.06, 'triangle', 0.07);
  }
  function rpsAgain(id) {
    db.ref('chat_messages/' + id + '/picks').remove();
    gameSound(430, 0.09, 'sine', 0.06);
  }

  function rpsHtml(id, data) {
    const picks = data.picks || {};
    const mine = picks[myName] || null;
    let otherName = '', other = null;
    for (const k in picks) { if (k !== myName) { otherName = k; other = picks[k]; } }
    const both = !!(mine && other && RPS_LABEL[mine] && RPS_LABEL[other]);
    let inner = '';
    if (both) {
      let verdict, cls;
      if (mine === other) { verdict = 'تعادل'; cls = 'tie'; }
      else if (RPS_BEATS[mine] === other) { verdict = escapeHtml(myName) + ' فاز'; cls = 'win'; }
      else { verdict = escapeHtml(otherName) + ' فاز'; cls = 'lose'; }
      inner += '<div class="rps-reveal"><div class="rps-side">' + RPS_SVG[other] + '<b>' + escapeHtml(otherName) + '</b><span>' + RPS_LABEL[other] + '</span></div><div class="rps-vs">ضد</div><div class="rps-side">' + RPS_SVG[mine] + '<b>' + escapeHtml(myName) + '</b><span>' + RPS_LABEL[mine] + '</span></div></div>';
      inner += '<div class="rps-res ' + cls + '">' + verdict + '</div>';
      inner += '<div class="gacts"><button class="gbtn ghost rps-again" type="button">لعبة جديدة</button></div>';
    } else {
      let opts = '';
      ['rock', 'paper', 'scissors'].forEach((k) => {
        opts += '<button type="button" class="rps-opt' + (mine === k ? ' mine' : '') + '" data-pick="' + k + '">' + RPS_SVG[k] + '<span>' + RPS_LABEL[k] + '</span></button>';
      });
      inner += '<div class="rps-opts">' + opts + '</div>';
      if (mine) inner += '<div class="gwait"><i></i><i></i><i></i><span>بانتظار اختيار الطرف الآخر…</span></div>';
      else inner += '<div class="gsub" style="text-align:center;margin-top:10px">اختر حركتك ثم انتظر الطرف الآخر</div>';
    }
    return '<div class="ghead"><span class="gic">' + GAME_SVG.rps + '</span><div><div class="gt">حجر ورقة مقص</div><div class="gsub">' + (both ? 'النتيجة' : 'لعبة سريعة') + '</div></div></div>' + inner;
  }

  function inviteHtml(id, data) {
    const game = data.game;
    const meta = GAME_META[game] || { name: game };
    const st = data.st || 'pending';
    const mine = data.by === myName;
    let sub = '', acts = '';
    if (st === 'pending') {
      if (mine) { sub = 'بانتظار موافقة الطرف الآخر…'; acts = '<button class="gbtn ghost game-cancel" type="button" data-id="' + id + '">إلغاء الدعوة</button>'; }
      else { sub = escapeHtml(data.by || 'الطرف الآخر') + ' يريد أن يلعب معك'; acts = '<button class="gbtn game-accept" type="button" data-id="' + id + '">موافق، لنلعب</button><button class="gbtn ghost game-decline" type="button" data-id="' + id + '">لاحقاً</button>'; }
    } else if (st === 'accepted') { sub = 'تم قبول الدعوة'; acts = '<button class="gbtn game-open" type="button" data-id="' + id + '">فتح الطاولة</button>'; }
    else if (st === 'declined') sub = 'تم رفض الدعوة';
    else if (st === 'cancelled') sub = 'تم إلغاء الدعوة';
    else if (st === 'ended') sub = data.resultText || 'انتهت المباراة';
    return '<div class="ghead"><span class="gic">' + (GAME_SVG[game] || '') + '</span><div><div class="gt">' + meta.name + '</div><div class="gsub">' + sub + '</div></div></div>' + (acts ? '<div class="gacts">' + acts + '</div>' : '');
  }

  function acceptGame(id) {
    const m = messages[id];
    if (!m || m.st !== 'pending' || m.by === myName) return;
    db.ref('chat_messages/' + id).update({ st: 'accepted', guest: myName });
    startLiveGame(m.game, m.by, myName, m.dev || '', myDevId || '', m.mode || '');
    gameSound(720, 0.1, 'triangle', 0.09);
  }
  function declineGame(id) {
    const m = messages[id];
    if (!m || m.st !== 'pending' || m.by === myName) return;
    db.ref('chat_messages/' + id).update({ st: 'declined' });
  }
  function cancelGameInvite(id) {
    const m = messages[id];
    if (!m || m.st !== 'pending' || m.by !== myName) return;
    db.ref('chat_messages/' + id).update({ st: 'cancelled' });
  }
  function openLiveFromCard() {
    if (gamesLocal) $('gameScreen').classList.add('open');
    if (drawLocal) $('drawScreen').classList.add('open');
    if (unoLocal) { $('unoScreen').classList.add('open'); syncGameChrome(); }
  }

  /* ---------------------------------------------------------------------
     Biliardo — geometry & physics constants.
     Coordinates are table-local: the playing surface is PT.W × PT.L with
     the origin at the top-left cushion. The cue ball starts near the
     bottom (head spot) and the rack sits 1/4 down (foot spot), so the
     table is drawn portrait on phones.
     --------------------------------------------------------------------- */
  const PT = {
    W: 1, L: 2, r: 0.0305, rail: 0.085,
    pr: 0.062,            /* pocket capture radius */
    stopV: 0.018,         /* below this speed a ball is at rest */
    FR: 1.55,             /* rolling friction, units / s² */
    REST: 0.84,           /* cushion restitution */
    BB: 0.96              /* ball-ball restitution */
  };

  function poolModeNum() {
    const L = gamesLocal;
    const n = parseInt((L && L.mode) || '8', 10);
    return isFinite(n) ? n : 8;
  }

  const POOL_POCKETS = [
    { x: 0, y: 0 }, { x: PT.W, y: 0 },
    { x: 0, y: PT.L }, { x: PT.W, y: PT.L },
    { x: 0, y: PT.L / 2 }, { x: PT.W, y: PT.L / 2 }
  ];
  function poolPockets() { return POOL_POCKETS; }

  /* Rack layouts. Counts describe each row of the triangle/diamond; the
     ball order is chosen so the money ball (8/7/9/10) sits in the middle
     of the pack, exactly like a real rack. */
  const POOL_RACKS = {
    '8': [1, 10, 2, 11, 8, 12, 3, 13, 4, 14, 5, 15, 6, 7, 9],
    '14': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    '9': [1, 2, 3, 4, 9, 5, 6, 7, 8],
    '10': [1, 2, 3, 4, 10, 5, 6, 7, 8, 9],
    '7': [1, 2, 3, 4, 7, 5, 6],
    '3': [1, 2, 3]
  };
  const POOL_ROWS = {
    '8': [1, 2, 3, 4, 5],
    '14': [1, 2, 3, 4, 5],
    '9': [1, 2, 3, 2, 1],
    '10': [1, 2, 3, 4],
    '7': [1, 2, 3, 1],
    '3': [1, 2]
  };

  function rackPositions(mode) {
    const counts = POOL_ROWS[String(mode)] || POOL_ROWS['8'];
    const sp = PT.r * 2 + 0.0014;
    const dy = sp * 0.866;
    /* The foot spot is 1/4 from the foot rail (y = 0.26L); the apex faces
       the cue ball at the head spot (0.75L) and the rack widens AWAY from
       it, toward the foot rail. */
    const apexY = PT.L * 0.26;
    const out = [];
    for (let row = 0; row < counts.length; row++) {
      const c = counts[row];
      for (let i = 0; i < c; i++) {
        out.push({ x: PT.W / 2 + (i - (c - 1) / 2) * sp, y: apexY - row * dy });
      }
    }
    return out;
  }

  function poolInitialBalls(mode) {
    mode = String(mode || '8');
    if (mode === 'pool') mode = '8';
    const nums = POOL_RACKS[mode] || POOL_RACKS['8'];
    const pos = rackPositions(mode);
    const balls = [{ x: PT.W / 2, y: PT.L * 0.75, vx: 0, vy: 0, n: 0 }];
    for (let i = 0; i < pos.length && i < nums.length; i++) {
      balls.push({ x: r3(pos[i].x), y: r3(pos[i].y), vx: 0, vy: 0, n: nums[i] });
    }
    return balls;
  }

  function poolClone(arr) {
    if (!arr || !arr.length) return null;
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const b = arr[i];
      if (!b) continue;
      out.push({ x: Number(b.x) || 0, y: Number(b.y) || 0, vx: 0, vy: 0, n: (b.n == null ? i : Number(b.n)), p: Number(b.p) ? 1 : 0 });
    }
    return out.length ? out : null;
  }
  function poolWire(balls) {
    const out = [];
    for (let i = 0; i < balls.length; i++) out.push({ x: r3(balls[i].x), y: r3(balls[i].y), p: balls[i].p ? 1 : 0, n: balls[i].n });
    return out;
  }
  function ballGroup(n) { return n === 8 ? 'eight' : (n < 8 ? 'solids' : 'stripes'); }
  function groupLeft(grp) {
    const L = gamesLocal; let n = 0;
    const bs = (L && L.balls) || [];
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.p || b.n === 0 || b.n === 8) continue;
      if (!grp || ballGroup(b.n) === grp) n++;
    }
    return n;
  }
  function lowestBall() {
    const L = gamesLocal;
    let low = null;
    const bs = (L && L.balls) || [];
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (b.p || b.n <= 0 || b.n === 8) continue;
      if (low == null || b.n < low) low = b.n;
    }
    return low;
  }
  function poolAimBase(cue) {
    const c = cue || (gamesLocal && gamesLocal.balls && gamesLocal.balls[0]);
    if (!c) return -Math.PI / 2;
    return Math.atan2(PT.L * 0.26 - c.y, PT.W / 2 - c.x);
  }
  function poolAimDir() {
    const L = gamesLocal;
    const a = (L && L.aimBase != null ? L.aimBase : -Math.PI / 2) + ((L && L.aimOffset) || 0);
    return { x: Math.cos(a), y: Math.sin(a), a: a };
  }

  /* Landscape billiards: the cloth keeps its portrait physics coordinates
     but is drawn rotated 90°, so the long rail is horizontal. Everything
     that maps screen ↔ table goes through poolMap() so input stays exact. */
  function poolMap(logW, logH) {
    const L = gamesLocal;
    const cw = (L && L.cw) || 1, ch = (L && L.ch) || 1;
    if (cw > ch * 1.06) {
      const s = Math.min(cw / logH, ch / logW) || 1;
      return { s: s, ox: cw / 2, oy: ch / 2, rot: -Math.PI / 2, logW: logW, logH: logH, land: true };
    }
    const s = Math.min(cw / logW, ch / logH) || 1;
    return { s: s, ox: (cw - logW * s) / 2, oy: (ch - logH * s) / 2, rot: 0, logW: logW, logH: logH, land: false };
  }

  function poolApplyMap(ctx, m, rail) {
    if (m.land) {
      ctx.translate(m.ox, m.oy);
      ctx.rotate(m.rot);
      ctx.scale(m.s, m.s);
      ctx.translate(-m.logW / 2, -m.logH / 2);
    } else {
      ctx.translate(m.ox, m.oy);
      ctx.scale(m.s, m.s);
    }
    ctx.translate(rail, rail);
  }

  /* Table tennis world: x is table width, y is table length, z is height.
     The values are tuned for a phone-sized rally: quick but readable arcs,
     a fixed 240 Hz simulation and just enough spin to reward a good swipe. */
  const TT = {
    W: 1, H: 1.7, r: 0.021, pr: 0.092, pz: 0.36, pvmax: 3.4,
    win: 7, gz: 3.1, netH: 0.085, REST: 0.74, MAXV: 1.55,
    SRV: 1.05, TOSS: 0.2
  };

  const DRAW_WORDS = [
    ['قطة', 'حيوانات'], ['كلب', 'حيوانات'], ['فيل', 'حيوانات'], ['أسد', 'حيوانات'], ['سمكة', 'حيوانات'],
    ['عصفور', 'حيوانات'], ['حصان', 'حيوانات'], ['جمل', 'حيوانات'], ['أرنب', 'حيوانات'], ['ثعبان', 'حيوانات'],
    ['بقرة', 'حيوانات'], ['دجاجة', 'حيوانات'], ['نحلة', 'حيوانات'], ['فراشة', 'حيوانات'], ['قرد', 'حيوانات'],
    ['سلحفاة', 'حيوانات'], ['ضفدع', 'حيوانات'], ['خروف', 'حيوانات'], ['دلفين', 'حيوانات'], ['بومة', 'حيوانات'],
    ['تفاحة', 'فواكه'], ['موز', 'فواكه'], ['عنب', 'فواكه'], ['بطيخ', 'فواكه'], ['برتقال', 'فواكه'],
    ['ليمون', 'فواكه'], ['فراولة', 'فواكه'], ['أناناس', 'فواكه'], ['كرز', 'فواكه'], ['خوخ', 'فواكه'],
    ['شمس', 'طبيعة'], ['قمر', 'طبيعة'], ['نجمة', 'طبيعة'], ['شجرة', 'طبيعة'], ['بحر', 'طبيعة'],
    ['جبل', 'طبيعة'], ['سحابة', 'طبيعة'], ['مطر', 'طبيعة'], ['زهرة', 'طبيعة'], ['نار', 'طبيعة'],
    ['قوس قزح', 'طبيعة'], ['بركان', 'طبيعة'], ['جزيرة', 'طبيعة'], ['صحراء', 'طبيعة'], ['ثلج', 'طبيعة'],
    ['سيارة', 'أشياء'], ['بيت', 'أشياء'], ['باب', 'أشياء'], ['كرسي', 'أشياء'], ['طاولة', 'أشياء'],
    ['ساعة', 'أشياء'], ['هاتف', 'أشياء'], ['قلم', 'أشياء'], ['كتاب', 'أشياء'], ['مفتاح', 'أشياء'],
    ['نظارة', 'أشياء'], ['حذاء', 'أشياء'], ['قبعة', 'أشياء'], ['مظلة', 'أشياء'], ['سيف', 'أشياء'],
    ['تاج', 'أشياء'], ['كوب', 'أشياء'], ['ملعقة', 'أشياء'], ['شمعة', 'أشياء'], ['بالون', 'أشياء'],
    ['سلم', 'أشياء'], ['جسر', 'أشياء'], ['برج', 'أشياء'], ['صندوق', 'أشياء'], ['مقص', 'أشياء'],
    ['طائرة', 'مواصلات'], ['قطار', 'مواصلات'], ['سفينة', 'مواصلات'], ['دراجة', 'مواصلات'], ['صاروخ', 'مواصلات'],
    ['قلب', 'رموز'], ['عين', 'جسم'], ['يد', 'جسم'], ['قدم', 'جسم'], ['وجه', 'جسم'], ['فم', 'جسم']
  ];

  function normAr(s) {
    return String(s == null ? '' : s)
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/[ىئ]/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ة/g, 'ه')
      .replace(/[^\u0621-\u064A0-9a-zA-Z ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function lev1(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    const m = a.length, n = b.length;
    let prev = [], cur = [];
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      let rowMin = cur[0];
      for (let j = 1; j <= n; j++) {
        const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > 1) return false;
      const t = prev; prev = cur; cur = t;
    }
    return prev[n] <= 1;
  }
  function guessOk(guess, word) {
    const g = normAr(guess), w = normAr(word);
    if (!g || !w || g.length < 2) return false;
    return lev1(g, w);
  }

  let gamesLocal = null, drawLocal = null, gameRaf = 0, lastFrame = 0, gamesListening = false;
  let unoLocal = null, unoSig = '', unoTimer = 0, unoToastTimer = 0;
  const netT = {};
  let lastAimKey = '', lastAimAt = 0;

  /* Publish the cue direction/power only when it actually changes. Before
     this guard the shooter rewrote games/live/aim every 90 ms for as long
     as the game was open, which drained phone batteries and the Firebase
     quota for no reason. */
  function pushPoolAim(x, y) {
    const key = x + ',' + y;
    if (key === lastAimKey) return;
    const now = performance.now();
    if (now - lastAimAt < 90) return;
    lastAimKey = key;
    lastAimAt = now;
    db.ref('games/live/aim').set({ x: x, y: y, by: myName });
  }

  function startLiveGame(game, host, guest, hostDev, guestDev, modeKey) {
    const live = { game: game, host: host, guest: guest, hostDev: hostDev || '', guestDev: guestDev || myDevId || '', sid: db.ref().push().key, state: 'playing', at: firebase.database.ServerValue.TIMESTAMP };
    if (game === 'tennis') {
      const p = {}, sc = {};
      p[host] = { x: 0.5, y: TT.H - 0.24 }; p[guest] = { x: 0.5, y: 0.24 }; sc[host] = 0; sc[guest] = 0;
      live.ball = { x: 0.5, y: TT.H - 0.4, z: TT.TOSS, vx: 0, vy: 0, vz: 0, cu: 0, to: 0 };
      live.p = p; live.sc = sc; live.server = host;
      live.status = 'serve'; live.rally = 0; live.lastHitter = host;
      live.serve = null; live.hit = null;
    } else if (game === 'pool' || game === 'pool3' || game === 'pool7' || game === 'pool8' || game === 'pool9' || game === 'pool10' || game === 'pool14') {
      live.game = 'pool';
      live.mode = game.replace('pool', '') || '8';
      if (live.mode === 'pool') live.mode = '8';
      live.turn = host; live.status = 'idle'; live.break = true;
      live.balls = poolWire(poolInitialBalls(live.mode));
      live.groups = {}; live.ballInHand = ''; live.winner = ''; live.aim = null;
      if (live.mode === '14') { live.score = {}; live.score[host] = 0; live.score[guest] = 0; live.target = 20; }
    } else if (game === 'draw') {
      live.round = 1; live.drawer = host; live.word = ''; live.wordSet = 0; live.cat = '';
      live.solved = 0; live.solvedBy = ''; live.score = {}; live.score[host] = 0; live.score[guest] = 0;
      live.guess = null; live.cur = null; live.strokes = null;
    } else if (game === 'puzzle') {
      live.pz = {
        art: Math.floor(Math.random() * PZ_ART_NAMES.length),
        seed: Math.floor(Math.random() * 90000) + 1000,
        diff: 'normal', pl: {}, done: {}
      };
    } else if (game === 'uno') {
      live.uno = unoNewRound(host, guest, 1, { host: 0, guest: 0 }, host, modeKey || 'classic');
    }
    db.ref('games/live').set(live);
  }

  function listenGames() {
    if (gamesListening) return;
    gamesListening = true;
    db.ref('games/live').on('value', (snap) => {
      const g = snap.val();
      if (!g) { closeGameScreen(); closeDrawScreen(); closeUnoScreen(); return; }
      /* Identity gate by stable device id too: myName can change when the
         profile snapshot lands, which used to make this device ignore its
         own live session entirely (leader taps, nothing ever starts). */
      if (g.host !== myName && g.guest !== myName && !(myDevId && (g.hostDev === myDevId || g.guestDev === myDevId))) return;
      if (g.at && Date.now() - g.at > 7200000) { db.ref('games/live').remove(); return; }
      if (g.game === 'uno') {
        if (gamesLocal) closeGameScreen();
        if (drawLocal) closeDrawScreen();
       
        openUnoScreen(g);
      } else if (g.game === 'draw') {
        if (gamesLocal) closeGameScreen();
        if (unoLocal) closeUnoScreen();
       
        openDrawScreen(g);
      } else {
        if (drawLocal) closeDrawScreen();
        if (unoLocal) closeUnoScreen();
       
        openGameScreen(g);
      }
    });
  }

  /* Keep the chat islands (status pill, games/cinema buttons, composer)
     behind a full-screen game or long-game screen. Called whenever one of
     those screens opens or closes. */
  function syncGameChrome() {
    const on = !!document.querySelector('#gameScreen.open, #drawScreen.open, #lgScreen.open, #unoScreen.open');
    document.body.classList.toggle('game-open', on);
    /* Opening a full-screen game parks the floating counter; closing it must
       wake the counter again without waiting for another state change. */
    try { capOnState(); } catch (e) {}
  }

  function openGameScreen(g) {
    if (unoLocal) closeUnoScreen();
    const screen = $('gameScreen');
    const opening = !screen.classList.contains('open') || !gamesLocal || gamesLocal.sid !== g.sid;
    if (!gamesLocal || gamesLocal.sid !== g.sid) initLocalGame(g);
    applyLive(g);
    $('gamesModal').classList.remove('open');
    $('drawScreen').classList.remove('open');
    screen.classList.add('open');
    if (opening) {
      /* Layout-affecting work happens only when the screen actually opens.
         Firebase stream updates must never force a reflow on Xiaomi. */
      syncGameChrome();
      const pics = $('gsPics');
      if (pics) pics.style.display = g.game === 'puzzle' ? '' : 'none';
      if (g.game !== 'puzzle') { const pk = $('pzPicker'); if (pk) pk.classList.remove('open'); }
      gcvDirty = true;
      poolCtlSync();
    }
    startGameLoop();
  }

  function closeGameScreen() {
    stopGameLoop();
    gamesLocal = null;
    const s = $('gameScreen');
    if (s) s.classList.remove('open');
    syncGameChrome();
    poolCtlSync();
    const o = $('gsOverlay');
    if (o) { o.classList.remove('show'); o.innerHTML = ''; }
    const pk = $('pzPicker');
    if (pk) pk.classList.remove('open');
  }

  function leaveGame() {
    closeGameScreen();
    closeDrawScreen();
    closeUnoScreen();
   
    db.ref('games/live').remove();
  }

  function initLocalGame(g) {
    const me = myName === g.host ? 'host' : 'guest';
    gamesLocal = {
      sid: g.sid, game: g.game, host: g.host, guest: g.guest,
      me: me, opp: me === 'host' ? 'guest' : 'host',
      meName: myName, oppName: me === 'host' ? g.guest : g.host,
      over: false, cw: 0, ch: 0, dpr: 1
    };
    let _name = GAME_META[g.game] ? GAME_META[g.game].name : g.game;
    if (g.game === 'pool' && g.mode) _name = 'بلياردو ' + g.mode;
    $('gsTitle').textContent = _name;
    const o = $('gsOverlay');
    o.classList.remove('show');
    o.innerHTML = '';
    if (g.game === 'tennis') initTennis(g);
    else if (g.game === 'puzzle') initPuzzle(g);
    else initPool(g);
    updateScore();
    poolCtlSync();
  }

  /* ══════════════════════════════════════════════════════════════════
     «أونو» — لعبة ورق أصلية للاعبين، بقواعد كلاسيكية + أوضاع (r120).
     الحالة كلها في games/live/uno، واللاعب صاحب الدور فقط هو من يكتب
     الحالة الجديدة، فيبقي الهاتفان متزامنين بدون خادم إضافي.
     ══════════════════════════════════════════════════════════════════ */
  const UNO_COLORS = { r: 'أحمر', y: 'أصفر', g: 'أخضر', b: 'أزرق' };
  const UNO_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  const UNO_TARGET = 500;
  /* r120 modes (2-player): classic / blitz (fast) / stacking draw (+2/+4 pile up) */
  const UNO_MODES = {
    classic: { name: 'كلاسيك', hand: 7, target: 500, stack: false },
    blitz: { name: 'سريع', hand: 5, target: 150, stack: false },
    stack: { name: 'تراكم', hand: 7, target: 300, stack: true }
  };
  function unoCfg(st) { return UNO_MODES[st && st.mode] || UNO_MODES.classic; }
  const UNO_CALL_MS = 10000;
  let unoDealRound = '';

  function unoNow() { return Date.now() + (serverOffset || 0); }
  function unoAr(n) {
    const s = String(n == null ? 0 : n);
    let out = '';
    for (let i = 0; i < s.length; i++) out += (s[i] >= '0' && s[i] <= '9') ? UNO_DIGITS[+s[i]] : s[i];
    return out;
  }
  function unoArr(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      return Object.keys(v).sort((a, b) => (Number(a) || 0) - (Number(b) || 0)).map((k) => v[k]);
    }
    return [];
  }
  function unoParse(id) {
    const s = String(id || '');
    const c = s.charAt(0) || 'w';
    const dash = s.indexOf('-');
    const v = dash > 0 ? s.slice(1, dash) : s.slice(1);
    return { c: c, v: v };
  }
  function unoLabel(id) {
    const p = unoParse(id);
    if (p.v === 'skip') return '⊘';
    if (p.v === 'rev') return '⇄';
    if (p.v === 'd2') return '+٢';
    if (p.v === 'wild') return '★';
    if (p.v === 'd4') return '+٤';
    return UNO_DIGITS[+p.v] || p.v;
  }
  function unoCardName(id) {
    const p = unoParse(id);
    const cn = UNO_COLORS[p.c] || '';
    if (p.c === 'w') return p.v === 'd4' ? '+٤ ملوّنة' : 'ورقة ملوّنة';
    if (p.v === 'skip') return 'تخطّي ' + cn;
    if (p.v === 'rev') return 'عكس ' + cn;
    if (p.v === 'd2') return '+٢ ' + cn;
    return (UNO_DIGITS[+p.v] || p.v) + ' ' + cn;
  }
  function unoCardHtml(id, cls, style) {
    const p = unoParse(id);
    const lab = unoLabel(id);
    return '<div class="uno-card c-' + p.c + (cls ? ' ' + cls : '') + '"' + (style ? ' style="' + style + '"' : '') + ' data-uno-card="' + id + '">' +
      '<div class="uf"><span class="uv">' + lab + '</span></div>' +
      '<span class="uc tl">' + lab + '</span><span class="uc br">' + lab + '</span></div>';
  }
  function unoAnimOK() {
    try { return !window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return true; }
  }
  function unoFlyEl(el, fromRect, dur) {
    if (!el || !fromRect || !unoAnimOK()) return;
    try {
      const r = el.getBoundingClientRect();
      if (!r.width) return;
      const dx = fromRect.left + fromRect.width / 2 - (r.left + r.width / 2);
      const dy = fromRect.top + fromRect.height / 2 - (r.top + r.height / 2);
      const endT = getComputedStyle(el).transform;
      el.animate([
        { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(-14deg) scale(.55)', opacity: 0.25 },
        { transform: endT && endT !== 'none' ? endT : 'translate(0px,0px)', opacity: 1 }
      ], { duration: dur || 420, easing: 'cubic-bezier(.2,.9,.3,1.12)', fill: 'backwards' });
    } catch (e) {}
  }
  function unoSparks(container) {
    if (!container || !unoAnimOK()) return;
    try {
      const cr = container.getBoundingClientRect();
      if (!cr.width) return;
      const cols = ['#ffd166', '#7ee0f9', '#ff8fb3', '#9dffa2', '#fff'];
      for (let i = 0; i < 10; i++) {
        const s = document.createElement('span');
        const ang = (i / 10) * Math.PI * 2, dist = 34 + (i % 3) * 13;
        s.style.cssText = 'position:absolute;left:50%;top:50%;width:7px;height:7px;margin:-3px;border-radius:50%;background:' + cols[i % cols.length] + ';z-index:5;pointer-events:none';
        container.appendChild(s);
        s.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: 'translate(' + Math.cos(ang) * dist + 'px,' + Math.sin(ang) * dist + 'px) scale(.3)', opacity: 0 }
        ], { duration: 520, easing: 'cubic-bezier(.2,.8,.4,1)' }).onfinish = () => { try { s.remove(); } catch (e) {} };
      }
    } catch (e) {}
  }
  function unoFlyPlay(id) {
    if (!unoAnimOK()) return;
    try {
      const el = document.querySelector('#unoHand [data-uno-card="' + id + '"]');
      const disc = $('unoDiscPile');
      if (!el || !disc) return;
      const r = el.getBoundingClientRect(), d = disc.getBoundingClientRect();
      if (!r.width || !d.width) return;
      const cl = el.cloneNode(true);
      cl.style.cssText = 'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;margin:0;z-index:2147483500;pointer-events:none;transform:none';
      document.body.appendChild(cl);
      const dx = (d.left + d.width / 2) - (r.left + r.width / 2);
      const dy = (d.top + d.height / 2) - (r.top + r.height / 2);
      const sc = d.width / r.width;
      const anim = cl.animate([
        { transform: 'rotate(0deg) scale(1)', opacity: 1 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + sc + ') rotate(7deg)', opacity: 1 }
      ], { duration: 360, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'forwards' });
      anim.onfinish = () => { try { cl.remove(); } catch (e) {} };
      setTimeout(() => { try { cl.remove(); } catch (e) {} }, 750);
    } catch (e) {}
  }
  function unoDeck() {
    const d = [];
    ['r', 'y', 'g', 'b'].forEach((c) => {
      d.push(c + '0-0');
      for (let n = 1; n <= 9; n++) { d.push(c + n + '-0'); d.push(c + n + '-1'); }
      ['skip', 'rev', 'd2'].forEach((v) => { d.push(c + v + '-0'); d.push(c + v + '-1'); });
    });
    for (let i = 0; i < 4; i++) { d.push('wwild-' + i); d.push('wd4-' + i); }
    return d;
  }
  function unoShuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }
  function unoNewRound(host, guest, round, scores, starter, mode) {
    const cfg = UNO_MODES[mode] || UNO_MODES.classic;
    const deck = unoShuffle(unoDeck());
    const hands = { host: [], guest: [] };
    for (let i = 0; i < cfg.hand; i++) { hands.host.push(deck.pop()); hands.guest.push(deck.pop()); }
    let top = '', tries = 0;
    while (deck.length && tries++ < 120) {
      const id = deck.pop();
      if (unoParse(id).c !== 'w' && /^[0-9]$/.test(unoParse(id).v)) { top = id; break; }
      deck.unshift(id);
    }
    if (!top) top = deck.pop() || 'r0-0';
    const start = (starter === 'host' || starter === 'guest') ? starter : 'host';
    return {
      hands: hands, deck: deck, disc: [top], color: unoParse(top).c,
      turn: start, seq: 1, status: 'playing', round: round || 1,
      scores: { host: Number(scores && scores.host) || 0, guest: Number(scores && scores.guest) || 0 },
      starter: start, drawn: '', last: '', lastBy: '', msg: '',
      winner: '', roundPts: 0, matchOver: false, unoPending: null,
      mode: UNO_MODES[mode] ? mode : 'classic', pendingDraw: 0, pendingType: ''
    };
  }
  function unoTop(st) {
    const d = unoArr(st.disc);
    return d.length ? d[d.length - 1] : '';
  }
  function unoCanPlay(st, id) {
    if (!st || st.status !== 'playing') return false;
    const top = unoTop(st);
    if (!top) return true;
    const c = unoParse(id), t = unoParse(top);
    if (unoCfg(st).stack && st.pendingDraw > 0) {
      if (st.pendingType === 'd2') return c.v === 'd2';
      if (st.pendingType === 'd4') return c.v === 'd4';
      return false;
    }
    if (c.c === 'w') return true;
    const active = st.color || t.c;
    if (c.c === active) return true;
    if (c.v === t.v && t.v !== 'wild' && t.v !== 'd4') return true;
    return false;
  }
  function unoTake(st) {
    let deck = unoArr(st.deck).slice();
    let disc = unoArr(st.disc).slice();
    if (!deck.length) {
      const top = disc.pop();
      deck = unoShuffle(disc);
      disc = top ? [top] : [];
      st.disc = disc;
    }
    const id = deck.pop() || '';
    st.deck = deck;
    return id;
  }
  function unoGive(st, side) {
    const id = unoTake(st);
    if (!id) return false;
    const hand = unoArr(st.hands[side]).slice();
    hand.push(id);
    st.hands = st.hands || {};
    st.hands[side] = hand;
    return true;
  }
  function unoPoints(hand) {
    let pts = 0;
    unoArr(hand).forEach((id) => {
      const p = unoParse(id);
      if (p.c === 'w') pts += 50;
      else if (p.v === 'skip' || p.v === 'rev' || p.v === 'd2') pts += 20;
      else pts += parseInt(p.v, 10) || 0;
    });
    return pts;
  }
  function unoEndRound(st, winner) {
    const opp = winner === 'host' ? 'guest' : 'host';
    const pts = unoPoints(st.hands[opp]);
    st.scores = st.scores || { host: 0, guest: 0 };
    st.scores[winner] = (Number(st.scores[winner]) || 0) + pts;
    st.status = 'over';
    st.winner = winner;
    st.roundPts = pts;
    st.matchOver = st.scores[winner] >= unoCfg(st).target;
    st.pendingDraw = 0; st.pendingType = '';
    st.unoPending = null;
    st.drawn = '';
    st.msg = '';
  }
  function unoPush(st) {
    st.seq = (Number(st.seq) || 0) + 1;
    if (unoLocal) unoLocal.st = st;
    try {
      db.ref('games/live').update({ at: firebase.database.ServerValue.TIMESTAMP, uno: st });
    } catch (e) {}
    unoRender();
  }
  function unoFlash(t) {
    const el = $('unoToast');
    if (!el) return;
    el.textContent = t;
    el.classList.add('show');
    clearTimeout(unoToastTimer);
    unoToastTimer = setTimeout(() => el.classList.remove('show'), 1900);
  }
  function unoMe() { return unoLocal ? unoLocal.side : ''; }
  function unoIsTurn() {
    const st = unoLocal && unoLocal.st;
    return !!(st && st.status === 'playing' && st.turn === unoLocal.side);
  }
  /* A one-card call window only lives for UNO_CALL_MS. Clearing an expired
     window on the next action keeps a stale pending flag out of the state. */
  function unoPrunePending(st) {
    if (!st || !st.unoPending) return;
    if (unoNow() - (Number(st.unoPending.at) || 0) > UNO_CALL_MS) st.unoPending = null;
  }

  function unoPlay(id) {
    const L = unoLocal;
    if (!L || !L.st || L.st.status !== 'playing') return;
    unoPrunePending(L.st);
    if (L.st.turn !== L.side) { unoFlash('ليس دورك الآن'); return; }
    const hand = unoArr(L.st.hands[L.side]);
    if (hand.indexOf(id) < 0) return;
    if (L.st.drawn && L.st.drawn !== id) { unoFlash('بعد السحب، العب الورقة المسحوبة أو مرّر'); return; }
    if (!unoCanPlay(L.st, id)) { unoFlash('هذه الورقة لا تطابق اللون أو الرقم'); gameSound(210, 0.09, 'sawtooth', 0.05); return; }
    const p = unoParse(id);
    if (p.c === 'w') {
      L.pendingWild = id;
      const picker = $('unoColorPick');
      if (picker) picker.classList.add('open');
      gameSound(520, 0.07, 'triangle', 0.06);
      return;
    }
    unoCommitPlay(id, '');
  }

  function unoCommitPlay(id, chosen) {
    const L = unoLocal;
    if (!L || !L.st) return;
    const st = L.st, me = L.side, opp = L.opp;
    unoPrunePending(st);
    if (st.status !== 'playing' || st.turn !== me) return;
    if (st.drawn && st.drawn !== id) return;
    if (unoArr(st.hands[me]).indexOf(id) < 0) return;
    if (!unoCanPlay(st, id)) return;
    unoFlyPlay(id);
    const p = unoParse(id);
    if (p.c === 'w' && !UNO_COLORS[chosen]) chosen = st.color || 'r';

    st.hands = st.hands || {};
    st.hands[me] = unoArr(st.hands[me]).filter((x) => x !== id);
    const disc = unoArr(st.disc).slice();
    disc.push(id);
    st.disc = disc;
    st.last = id;
    st.lastBy = me;
    st.drawn = '';

    let again = false;
    if (p.v === 'd2') {
      if (unoCfg(st).stack) {
        st.pendingDraw = (st.pendingDraw || 0) + 2;
        st.pendingType = 'd2';
        st.unoPending = null;
        st.msg = 'تراكم! على الخصم السحب أو لعب +٢';
      } else {
        unoGive(st, opp); unoGive(st, opp);
        again = true;
        st.unoPending = null;
        st.msg = 'الخصم سحب ورقتين';
      }
    } else if (p.v === 'd4') {
      if (unoCfg(st).stack) {
        st.pendingDraw = (st.pendingDraw || 0) + 4;
        st.pendingType = 'd4';
        st.unoPending = null;
        st.msg = 'تراكم! على الخصم السحب أو لعب +٤';
      } else {
        for (let i = 0; i < 4; i++) unoGive(st, opp);
        again = true;
        st.unoPending = null;
        st.msg = 'الخصم سحب أربع ورقات';
      }
    } else if (p.v === 'skip') {
      again = true;
      st.msg = 'تخطّي — العب مرة أخرى';
    } else if (p.v === 'rev') {
      again = true;
      st.msg = 'عكس — مع لاعبين تعني تخطّي';
    } else {
      st.msg = '';
    }
    if (p.c === 'w') st.color = chosen;
    else st.color = p.c;

    L.pendingWild = '';
    const picker = $('unoColorPick');
    if (picker) picker.classList.remove('open');

    if (!unoArr(st.hands[me]).length) {
      unoEndRound(st, me);
      gameSound(880, 0.16, 'sine', 0.1);
    } else {
      if (unoArr(st.hands[me]).length === 1) {
        st.unoPending = { side: me, at: unoNow() };
        st.msg = 'لديك ورقة واحدة — اضغط «أونو!» قبل أن يعترض الخصم';
      }
      st.turn = again ? me : opp;
    }
    unoPush(st);
    gameSound(again ? 430 : 610, 0.08, 'triangle', 0.07);
  }

  function unoDrawAction() {
    const L = unoLocal, st = L && L.st;
    if (!st || st.status !== 'playing') return;
    unoPrunePending(st);
    if (st.turn !== L.side) { unoFlash('انتظر دورك'); return; }
    if (st.pendingDraw > 0) {
      const n = st.pendingDraw;
      for (let i = 0; i < n; i++) unoGive(st, L.side);
      st.pendingDraw = 0; st.pendingType = '';
      st.turn = L.opp; st.drawn = '';
      st.msg = 'سحبت ' + unoAr(n) + ' ورقات متراكمة';
      if (st.unoPending && st.unoPending.side === L.side) st.unoPending = null;
      unoPush(st);
      gameSound(300, 0.1, 'sawtooth', 0.07);
      return;
    }
    if (st.drawn) {
      st.drawn = '';
      st.turn = L.opp;
      st.msg = 'مرّرت الدور';
      unoPush(st);
      return;
    }
    const id = unoTake(st);
    if (!id) { unoFlash('انتهت الأوراق'); return; }
    const hand = unoArr(st.hands[L.side]).slice();
    hand.unshift(id);
    st.hands = st.hands || {};
    st.hands[L.side] = hand;
    if (st.unoPending && st.unoPending.side === L.side) st.unoPending = null;
    L.jumpStart = true;
    if (unoCanPlay(st, id)) {
      st.drawn = id;
      st.msg = 'سحبت ' + unoCardName(id) + ' — العبها أو مرّر الدور';
    } else {
      st.turn = L.opp;
      st.drawn = '';
      st.msg = 'سحبت ' + unoCardName(id) + ' — لا تطابق، الدور للخصم';
    }
    unoPush(st);
    gameSound(350, 0.05, 'sine', 0.05);
  }

  function unoCall() {
    const L = unoLocal, st = L && L.st;
    if (!st || !st.unoPending || st.unoPending.side !== L.side) return;
    unoPrunePending(st);
    if (!st.unoPending) return;
    st.unoPending = null;
    st.msg = 'أونو! ✔';
    unoPush(st);
    gameSound(760, 0.12, 'triangle', 0.09);
  }
  function unoCatch() {
    const L = unoLocal, st = L && L.st;
    if (!st || !st.unoPending || st.unoPending.side === L.side) return;
    if (unoNow() - (Number(st.unoPending.at) || 0) > UNO_CALL_MS) {
      st.unoPending = null;
      unoPush(st);
      return;
    }
    const victim = st.unoPending.side;
    unoGive(st, victim); unoGive(st, victim);
    st.unoPending = null;
    st.msg = 'اعتراض! ' + (L.oppName || 'الطرف الآخر') + ' سحب ورقتين';
    unoPush(st);
    gameSound(300, 0.14, 'square', 0.08);
  }

  function unoPickColor(c) {
    if (!unoLocal || !unoLocal.pendingWild || !UNO_COLORS[c]) return;
    const id = unoLocal.pendingWild;
    unoLocal.pendingWild = '';
    const picker = $('unoColorPick');
    if (picker) picker.classList.remove('open');
    unoCommitPlay(id, c);
  }
  function unoCancelColor() {
    if (unoLocal) unoLocal.pendingWild = '';
    const picker = $('unoColorPick');
    if (picker) picker.classList.remove('open');
  }

  function unoNextRound() {
    const L = unoLocal, st = L && L.st;
    if (!st || st.status !== 'over') return;
    const scores = st.matchOver ? { host: 0, guest: 0 } : (st.scores || { host: 0, guest: 0 });
    const round = st.matchOver ? 1 : (Number(st.round) || 1) + 1;
    const starter = st.winner || st.starter || L.host;
    const next = unoNewRound(L.host, L.guest, round, scores, starter, st.mode);
    L.pendingWild = '';
    L.jumpStart = true;
    unoPush(next);
    gameSound(560, 0.1, 'sine', 0.07);
  }

  function openUnoScreen(g) {
    const st = g && g.uno;
    if (!st || (g.host !== myName && g.guest !== myName)) return;
    const side = (g.hostDev && myDevId === g.hostDev) ? 'host' : ((g.guestDev && myDevId === g.guestDev) ? 'guest' : (myName === g.host ? 'host' : 'guest'));
    if (!unoLocal || unoLocal.sid !== g.sid) {
      unoLocal = {
        sid: g.sid, host: g.host, guest: g.guest, side: side,
        opp: side === 'host' ? 'guest' : 'host',
        meName: myName, oppName: side === 'host' ? g.guest : g.host,
        st: st, pendingWild: '', jumpStart: false
      };
      unoSig = '';
    } else {
      unoLocal.st = st;
      unoLocal.host = g.host;
      unoLocal.guest = g.guest;
      unoLocal.side = side;
      unoLocal.opp = side === 'host' ? 'guest' : 'host';
      unoLocal.meName = myName;
      unoLocal.oppName = side === 'host' ? g.guest : g.host;
    }
    const scr = $('unoScreen');
    const opening = !!(scr && !scr.classList.contains('open'));
    /* The game screens live inside #chatBox, so a deep open (notification,
       reload, or a live game arriving while chat is closed) must wake it. */
    const box = $('chatBox');
    if (box && !box.classList.contains('open')) { try { toggleChat(); } catch (e) {} }
    $('gamesModal').classList.remove('open');
    $('gameScreen').classList.remove('open');
    $('drawScreen').classList.remove('open');
    if (scr) { scr.classList.add('open'); scr.setAttribute('aria-hidden', 'false'); }
    if (opening) { try { scr.scrollTop = 0; } catch (e) {} unoSig = ''; unoDealRound = ''; syncGameChrome(); }
    unoRender();
  }

  function closeUnoScreen() {
    unoLocal = null;
    unoSig = '';
    if (unoTimer) { clearTimeout(unoTimer); unoTimer = 0; }
    if (unoToastTimer) { clearTimeout(unoToastTimer); unoToastTimer = 0; }
    const scr = $('unoScreen');
    if (scr) { scr.classList.remove('open'); scr.setAttribute('aria-hidden', 'true'); }
    const picker = $('unoColorPick');
    if (picker) picker.classList.remove('open');
    const over = $('unoOver');
    if (over) over.classList.remove('show');
    syncGameChrome();
  }

  function unoRender() {
    const L = unoLocal;
    if (!L || !L.st) return;
    const st = L.st;
    const myHand = unoArr(st.hands[L.side]);
    const oppHand = unoArr(st.hands[L.opp]);
    const sig = [st.seq, st.status, st.turn, st.color, st.drawn, st.winner, st.roundPts, st.matchOver,
      st.msg, unoArr(st.deck).length, myHand.join(','), oppHand.join(','),
      st.unoPending ? (st.unoPending.side + ':' + st.unoPending.at) : ''].join('|');
    if (sig === unoSig) return;
    unoSig = sig;
    /* Legacy sessions stored a player name in turn/starter — normalize to a side so the badge and guards agree. */
    if (st.turn !== 'host' && st.turn !== 'guest') {
      if (st.turn === L.host) st.turn = 'host';
      else if (st.turn === L.guest) st.turn = 'guest';
      else st.turn = st.starter === L.guest ? 'guest' : 'host';
    }
    const dealing = unoDealRound !== String(st.round || 1);
    if (dealing) unoDealRound = String(st.round || 1);

    const sc = st.scores || {};
    const myTurn = st.status === 'playing' && st.turn === L.side;
    const over = st.status === 'over';
    const meEl = $('unoMeName'), oppEl = $('unoOppName');
    if (meEl) meEl.textContent = L.meName || 'أنت';
    if (oppEl) oppEl.textContent = L.oppName || 'الطرف الآخر';

    const scoreEl = $('unoScore');
    if (scoreEl) {
      scoreEl.textContent = unoAr(sc[L.side] || 0) + ' : ' + unoAr(sc[L.opp] || 0);
      scoreEl.title = 'نقاطك : نقاط الخصم';
    }

    const backs = $('unoOppHand');
    if (backs) {
      const n = oppHand.length;
      let h = '';
      const show = Math.min(n, 9);
      for (let i = 0; i < show; i++) h += '<span class="uno-back"></span>';
      if (n > show) h += '<span class="uno-back more">+' + unoAr(n - show) + '</span>';
      if (!n) h = '<span class="uno-empty">بدون ورقات</span>';
      backs.innerHTML = h;
    }
    const oppCount = $('unoOppCount');
    if (oppCount) oppCount.textContent = oppHand.length === 0 ? 'بدون ورقات' : (oppHand.length === 1 ? 'ورقة واحدة' : unoAr(oppHand.length) + ' ورقات');

    const chip = $('unoColorChip');
    if (chip) {
      chip.className = 'uno-colorchip c-' + (st.color || 'r');
      if (L._unoCol && L._unoCol !== st.color && unoAnimOK()) {
        try { chip.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.2,.9,.3,1.3)' }); } catch (e) {}
      }
      L._unoCol = st.color || 'r';
    }

    const top = unoTop(st);
    const disc = $('unoDiscPile');
    if (disc && top && disc.dataset.top !== top) {
      disc.dataset.top = top;
      const topP = unoParse(top);
      const actC = topP.c === 'w' ? (st.color || 'r') : topP.c;
      disc.innerHTML = unoCardHtml(top, 'disc') + '<span class="uno-discname c-' + actC + '">' + unoCardName(top) + '</span>';
      disc.classList.remove('dc-r', 'dc-y', 'dc-g', 'dc-b');
      disc.classList.add('dc-' + actC);
      if (unoAnimOK()) {
        try {
          const dcEl = disc.querySelector('.uno-card');
          if (dcEl) dcEl.animate([{ transform: 'scale(1.22) rotate(-5deg)' }, { transform: 'scale(1) rotate(0deg)' }], { duration: 330, easing: 'cubic-bezier(.2,.9,.3,1.25)', fill: 'backwards' });
          unoSparks(disc);
        } catch (e) {}
      }
    }
    const deckCnt = $('unoDeckCnt');
    if (deckCnt) deckCnt.textContent = unoAr(unoArr(st.deck).length);

    const handEl = $('unoHand');
    if (handEl) {
      let h = '';
      const nCards = myHand.length;
      const avail = Math.max(120, (handEl.clientWidth || 330) - 90);
      const spacing = nCards <= 1 ? 0 : Math.max(18, Math.min(48, Math.floor(avail / Math.max(1, nCards - 1))));
      const mid = (nCards - 1) / 2;
      myHand.forEach((id, idx) => {
        let can = false;
        if (myTurn) can = st.drawn ? (st.drawn === id && unoCanPlay(st, id)) : unoCanPlay(st, id);
        const off = idx - mid;
        const x = Math.round(off * spacing);
        const rot = (off * 3.4).toFixed(1);
        const lift = can ? -15 : Math.round(Math.abs(off) * 1.7);
        const stl = 'left:calc(50% + ' + x + 'px);transform:translateX(-50%) rotate(' + rot + 'deg) translateY(' + lift + 'px);z-index:' + (idx + 1);
        h += unoCardHtml(id, can ? 'can' : (myTurn ? 'no' : ''), stl);
      });
      handEl.innerHTML = h || '<span class="uno-empty">لا ورقات</span>';
      /* Draw-in flight for newly arrived cards (not instant spawn). */
      if (!dealing && unoAnimOK()) {
        try {
          const pileElD = $('unoDrawPile');
          const pr = pileElD ? pileElD.getBoundingClientRect() : null;
          const prevIds = L._unoPrevIds || [];
          if (pr && pr.width) {
            Array.prototype.forEach.call(handEl.querySelectorAll('.uno-card'), (el, i) => {
              if (prevIds.indexOf(el.getAttribute('data-uno-card')) < 0) {
                setTimeout(() => unoFlyEl(el, pr, 380), i * 55);
              }
            });
            const backsEl3 = $('unoOppHand');
            if (backsEl3 && oppHand.length > (L._unoPrevOppN || 0)) {
              const bels = backsEl3.querySelectorAll('.uno-back');
              if (bels.length) unoFlyEl(bels[bels.length - 1], pr, 380);
            }
          }
        } catch (e) {}
      }
      L._unoPrevIds = myHand.slice();
      L._unoPrevOppN = oppHand.length;
      L.jumpStart = false;
    }
    const meCount = $('unoMeCount');
    if (meCount) meCount.textContent = myHand.length === 0 ? 'بدون ورقات' : (myHand.length === 1 ? 'ورقة واحدة' : unoAr(myHand.length) + ' ورقات');

    if (dealing) {
      try {
        if (!window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          const pileEl = $('unoDrawPile');
          if (pileEl) {
            const pr = pileEl.getBoundingClientRect();
            const ox = pr.left + pr.width / 2, oy = pr.top + pr.height / 2;
            const animEls = function (els, delay0) {
              Array.prototype.forEach.call(els, function (el, i) {
                const r = el.getBoundingClientRect();
                if (!r.width) return;
                const dx = ox - (r.left + r.width / 2), dy = oy - (r.top + r.height / 2);
                el.animate([
                  { opacity: 0, transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(-10deg) scale(.55)' },
                  { opacity: 1, transform: 'translate(0px,0px) rotate(0deg) scale(1)' }
                ], { duration: 430, delay: delay0 + i * 85, easing: 'cubic-bezier(.2,.9,.3,1.15)', fill: 'backwards' });
              });
            };
            const backsEl2 = $('unoOppHand');
            if (backsEl2) animEls(backsEl2.querySelectorAll('.uno-back'), 30);
            if (handEl) animEls(handEl.querySelectorAll('.uno-card'), 80);
          }
        }
      } catch (e) {}
    }

    const turnEl = $('unoTurnBadge');
    if (turnEl) {
      turnEl.textContent = over ? 'انتهت الجولة' : (myTurn ? 'دورك الآن' : 'دور ' + (L.oppName || 'الخصم'));
      turnEl.classList.toggle('mine', !over && myTurn);
      if (!over && myTurn && L._unoWasTurn === false && unoAnimOK()) {
        try { turnEl.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 420, easing: 'cubic-bezier(.2,.9,.3,1.3)' }); } catch (e) {}
      }
      L._unoWasTurn = !over && myTurn;
    }

    const drawBtn = $('unoDrawBtn');
    if (drawBtn) {
      drawBtn.disabled = !myTurn || over;
      drawBtn.textContent = st.pendingDraw > 0 ? 'اسحب ' + unoAr(st.pendingDraw) + ' ورقات' : (st.drawn ? 'تمرير الدور' : 'اسحب ورقة');
    }

    const pending = st.unoPending;
    const fresh = !!(pending && !over && (unoNow() - (Number(pending.at) || 0)) < UNO_CALL_MS);
    const callBtn = $('unoCallBtn'), catchBtn = $('unoCatchBtn');
    if (callBtn) callBtn.hidden = !(fresh && pending.side === L.side);
    if (catchBtn) catchBtn.hidden = !(fresh && pending.side !== L.side);

    const hint = $('unoHint');
    if (hint) {
      if (over) hint.textContent = '';
      else {
        let canAny = false;
        if (myTurn) {
          if (st.drawn) canAny = myHand.indexOf(st.drawn) >= 0 && unoCanPlay(st, st.drawn);
          else { for (let i = 0; i < myHand.length; i++) { if (unoCanPlay(st, myHand[i])) { canAny = true; break; } } }
        }
        const guide = myTurn
          ? (st.drawn ? 'الورقة المسحوبة فقط يمكن لعبها — أو مرّر الدور' : (canAny ? 'اختر ورقة مطابقة للون أو الرقم' : 'لا يوجد مطابق — اسحب ورقة'))
          : 'بانتظار ' + (L.oppName || 'الطرف الآخر') + '…';
        hint.textContent = (st.msg ? st.msg + ' · ' : '') + guide;
      }
    }

    const overEl = $('unoOver');
    if (overEl) {
      if (over) {
        const iWon = st.winner === L.side;
        const title = $('unoOverTitle'), sub = $('unoOverSub'), ic = $('unoOverIc');
        if (title) title.textContent = iWon ? (st.matchOver ? 'فزت بالمباراة!' : 'فزت بالجولة!') : 'فاز ' + (L.oppName || 'الطرف الآخر');
        if (ic) ic.textContent = iWon ? (st.matchOver ? '🏆' : '🎉') : '💫';
        if (sub) {
          if (st.matchOver) sub.textContent = iWon ? 'وصلت إلى ' + unoAr(unoCfg(st).target) + ' نقطة — مباراة جديدة تبدأ من الصفر.' : 'وصل ' + (L.oppName || 'الطرف الآخر') + ' إلى ' + unoAr(unoCfg(st).target) + ' نقطة — مباراة جديدة من الصفر.';
          else sub.textContent = iWon ? 'أحرزت ' + unoAr(st.roundPts || 0) + ' نقطة من أوراق الخصم.' : (L.oppName || 'الطرف الآخر') + ' أحرز ' + unoAr(st.roundPts || 0) + ' نقطة هذه الجولة.';
        }
        const soc = $('unoOverScores');
        if (soc) soc.innerHTML = '<div><small>أنت</small><b>' + unoAr(sc[L.side] || 0) + '</b></div><div><small>' + escapeHtml(String(L.oppName || 'الطرف الآخر')) + '</small><b>' + unoAr(sc[L.opp] || 0) + '</b></div>';
        const nextBtn = $('unoNextBtn');
        if (nextBtn) nextBtn.textContent = st.matchOver ? 'مباراة جديدة' : 'الجولة التالية';
        overEl.classList.add('show');
        const overKey = (L.sid || '') + ':' + (st.round || 1) + ':' + st.winner;
        if (L._unoOverKey !== overKey) {
          L._unoOverKey = overKey;
          if (unoAnimOK()) {
            try {
              const cols = ['#ffd166', '#ff8fb3', '#7ee0f9', '#9dffa2', '#e53935', '#fdd835'];
              for (let i = 0; i < 26; i++) {
                const s = document.createElement('span');
                s.style.cssText = 'position:absolute;top:-14px;left:' + (4 + (i * 37) % 92) + '%;width:8px;height:13px;border-radius:2px;background:' + cols[i % cols.length] + ';z-index:9;pointer-events:none';
                overEl.appendChild(s);
                s.animate([
                  { transform: 'translateY(0) rotate(0deg)', opacity: 1 },
                  { transform: 'translateY(300px) rotate(' + (260 + (i * 47) % 300) + 'deg)', opacity: 0.7 }
                ], { duration: 1500 + (i % 5) * 180, delay: (i % 7) * 70, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' }).onfinish = () => { try { s.remove(); } catch (e) {} };
                setTimeout(() => { try { s.remove(); } catch (e) {} }, 2600);
              }
            } catch (e) {}
          }
        }
      } else {
        overEl.classList.remove('show');
      }
    }

    if (unoTimer) { clearTimeout(unoTimer); unoTimer = 0; }
    if (fresh) {
      const left = UNO_CALL_MS - (unoNow() - (Number(pending.at) || 0));
      if (left > 0) unoTimer = setTimeout(() => { unoSig = ''; unoRender(); }, left + 120);
    }
  }

  (function unoBind() {
    const scr = $('unoScreen');
    if (!scr) return;
    const leave = $('unoLeave');
    if (leave) leave.addEventListener('click', () => leaveGame());
    const overLeave = $('unoOverLeave');
    if (overLeave) overLeave.addEventListener('click', () => leaveGame());
    const drawBtn = $('unoDrawBtn');
    if (drawBtn) drawBtn.addEventListener('click', () => unoDrawAction());
    const drawPile = $('unoDrawPile');
    if (drawPile) drawPile.addEventListener('click', () => unoDrawAction());
    const callBtn = $('unoCallBtn');
    if (callBtn) callBtn.addEventListener('click', () => unoCall());
    const catchBtn = $('unoCatchBtn');
    if (catchBtn) catchBtn.addEventListener('click', () => unoCatch());
    const hand = $('unoHand');
    if (hand) hand.addEventListener('click', (e) => {
      const card = e.target && e.target.closest ? e.target.closest('[data-uno-card]') : null;
      if (card) unoPlay(card.getAttribute('data-uno-card'));
    });
    const nextBtn = $('unoNextBtn');
    if (nextBtn) nextBtn.addEventListener('click', () => unoNextRound());
    const picker = $('unoColorPick');
    if (picker) {
      Array.prototype.forEach.call(picker.querySelectorAll('[data-uno-color]'), (b) => {
        b.addEventListener('click', () => unoPickColor(b.getAttribute('data-uno-color')));
      });
      picker.addEventListener('click', (e) => { if (e.target === picker) unoCancelColor(); });
    }
    const cancel = $('unoCpCancel');
    if (cancel) cancel.addEventListener('click', () => unoCancelColor());
  })();

  function initPool(g) {
    const L = gamesLocal;
    L.mode = String((g && g.mode) || L.mode || '8');
    L.balls = poolClone(g.balls) || poolInitialBalls(L.mode);
    L.turn = g.turn || g.host;
    L.groups = g.groups || {};
    L.ballInHand = g.ballInHand || '';
    L.status = 'idle';
    L.score = (g && g.score) ? g.score : (L.mode === '14' ? { host: 0, guest: 0 } : null);
    L.target = (g && g.target) || (L.mode === '14' ? 20 : 0);
    L.aim = null; L.aiming = false; L.pcAimDrag = null; L.powArm = 0; L.powArmed = 0;
    poolResetAimUi();
    L.aimBase = poolAimBase(L.balls && L.balls[0]);
    lastAimKey = '';
    L.power = (L.power == null ? 0.5 : L.power);
    L.netBalls = null; L.oppAim = null;
    L.firstHit = null; L.shotPotted = []; L.cuePotted = false;
    L.railAfter = false; L.acc = 0; L.strikeAnim = 0; L.sndT = 0;
    L.isBreak = !(g && g.break === false);
    L.placeMode = (L.turn === myName && L.ballInHand === myName);
    L.placing = false;
    poolCtlSync();
    setPoolHint();
  }

  function setPoolHint() {
    const L = gamesLocal;
    if (!L || L.game !== 'pool') return;
    const hint = $('gsHint');
    if (L.over) { if (hint) hint.textContent = ''; return; }
    let msg;
    if (L.placeMode) msg = 'ضع الكرة البيضاء بإصبعك ثم ارفع — الكرة بيدك';
    else if (L.status === 'moving') msg = 'الكرات تتحرك…';
    else if (L.turn === myName) msg = 'اسحب على الطاولة للتصويب، دقّق بالشريط، واسحب القوة للأحمر ليضرب';
    else msg = 'دور ' + (L.oppName || 'الطرف الآخر') + '…';
    if (hint) hint.textContent = msg;
    poolCtlSync();
  }

  /* Keep the power slider, fine-aim bar and shoot button in sync with the
     game state. Called on every state change (never per frame) so Xiaomi
     stays smooth. The signature guard avoids redundant DOM writes while
     the opponent's balls stream in at 60 ms intervals. */
  let pcSig = '';
  let pcLand = null;
  function poolControlsLayout() {
    const aim = $('pcAimBlock'), top = $('poolAimTop'), aimRow = $('pcAimRow');
    const powRow = $('pcPowRow'), turn = $('pcTurn'), shoot = $('pcShoot');
    if (!aim || !top || !aimRow || !powRow || !turn) return;
    const land = window.innerWidth > window.innerHeight;
    if (land === pcLand) return;
    pcLand = land;
    if (land) {
      top.appendChild(aim);
      if (shoot) powRow.insertBefore(turn, shoot); else powRow.appendChild(turn);
      aimRow.style.display = 'none';
      top.classList.add('has');
    } else {
      aimRow.appendChild(aim);
      aimRow.appendChild(turn);
      aimRow.style.display = '';
      top.classList.remove('has');
    }
  }

  function poolAimUi() {
    const L = gamesLocal;
    if (!L) return;
    const off = L.aimOffset || 0;
    const deg = ((off * 180 / Math.PI) + 540) % 360 - 180;
    const av = $('pcAimVal');
    if (av) av.textContent = (deg > 0 ? '+' : '') + deg.toFixed(1) + '°';
    const aw = $('pcAim');
    if (aw && !L.pcAimDrag) {
      /* The strip repeats: a full window is 40°, so the thumb wraps from
         the right edge back to the left while the angle keeps turning. */
      const m = ((deg + 20) % 40 + 40) % 40;
      aw.value = String(Math.round(m / 40 * 200 - 100));
    }
  }

  function poolResetAimUi() {
    const L = gamesLocal;
    if (!L) return;
    L.aimOffset = 0;
    L.pcAimDrag = null;
    const aw = $('pcAim');
    if (aw) aw.value = '0';
    const av = $('pcAimVal');
    if (av) av.textContent = '0°';
  }

  function poolNudgeAim(deltaDeg) {
    const L = gamesLocal;
    if (!L || !isFinite(deltaDeg)) return;
    let off = (L.aimOffset || 0) + deltaDeg * Math.PI / 180;
    if (off > Math.PI) off -= Math.PI * 2;
    else if (off < -Math.PI) off += Math.PI * 2;
    L.aimOffset = off;
    poolAimUi();
  }

  function poolAimDragStart(e) {
    const L = gamesLocal;
    if (!L || L.game !== 'pool' || L.over) return;
    if (L.turn !== myName || L.status === 'moving' || L.placeMode) return;
    L.pcAimDrag = { x: e.clientX, id: e.pointerId };
    const aw = $('pcAim');
    if (aw) { try { aw.setPointerCapture(e.pointerId); } catch (err) {} }
    if (e.cancelable) e.preventDefault();
  }

  function poolAimDragMove(e) {
    const L = gamesLocal;
    const d = L && L.pcAimDrag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    d.x = e.clientX;
    if (dx) poolNudgeAim(dx * 0.12);
    if (e.cancelable) e.preventDefault();
  }

  function poolAimDragEnd(e) {
    const L = gamesLocal;
    if (L && L.pcAimDrag && L.pcAimDrag.id === e.pointerId) L.pcAimDrag = null;
  }

  function poolCtlSync() {
    const box = $('poolCtl');
    if (!box) return;
    const L = gamesLocal;
    const on = !!(L && L.game === 'pool' && !L.over);
    const screen = $('gameScreen');
    if (screen) screen.classList.toggle('pool-mode', on);
    poolControlsLayout();
    const sig = on
      ? ['1', L.status || '', L.turn || '', L.placeMode ? 1 : 0, Math.round((L.power == null ? 0.5 : L.power) * 100)].join('|')
      : '0';
    if (sig === pcSig) return;
    pcSig = sig;
    box.classList.toggle('on', on);
    if (!on) return;
    const btn = $('pcShoot');
    const turn = $('pcTurn');
    const mine = (L.turn === myName && L.status !== 'moving' && !L.placeMode);
    if (btn) {
      btn.disabled = !mine;
      btn.textContent = L.status === 'moving' ? '…' : (L.placeMode ? 'ضع الكرة' : (mine ? 'اضرب' : 'انتظر'));
    }
    if (turn) {
      const isMine = (L.turn === myName);
      turn.textContent = isMine ? 'دورك' : ('دور ' + (L.oppName || 'الخصم'));
      turn.classList.toggle('wait', !isMine);
    }
    const pw = $('pcPow');
    if (pw && document.activeElement !== pw) pw.value = String(Math.round((L.power == null ? 0.5 : L.power) * 100));
    const pv = $('pcPowVal');
    if (pv) pv.textContent = Math.round((L.power == null ? 0.5 : L.power) * 100) + '%';
    poolAimUi();
  }

  function poolShootFromControls() {
    const L = gamesLocal;
    if (!L || L.game !== 'pool' || L.over) return;
    if (L.turn !== myName || L.status === 'moving' || L.placeMode) return;
    const d = poolAimDir();
    shoot(d.x, d.y, L.power == null ? 0.5 : L.power);
  }

  function poolSetPower(v) {
    const L = gamesLocal;
    if (!L) return;
    L.power = Math.max(0.04, Math.min(1, Number(v) / 100));
    const pv = $('pcPowVal');
    if (pv) pv.textContent = Math.round(L.power * 100) + '%';
    /* Pull the bar all the way into the red and the cue fires by itself.
       powArmed latches until the finger lifts, so a held thumb cannot fire
       twice while the balls are still rolling. */
    if (L.power >= 0.985 && !L.powArmed && L.turn === myName && L.status !== 'moving' && !L.placeMode) {
      L.powArmed = 1;
      setTimeout(() => {
        if (gamesLocal !== L || L.power < 0.985) return;
        if (L.turn === myName && L.status !== 'moving' && !L.placeMode) poolShootFromControls();
      }, 40);
    } else if (L.power < 0.9) {
      L.powArmed = 0;
    }
  }

  function poolTapAt(p) {
    const L = gamesLocal;
    if (!L || L.game !== 'pool' || L.over) return;
    const cue = L.balls && L.balls[0];
    if (L.placeMode && cue) {
      cue.x = Math.max(PT.r * 1.5, Math.min(PT.W - PT.r * 1.5, p.x));
      cue.y = Math.max(PT.r * 1.5, Math.min(PT.L - PT.r * 1.5, p.y));
      return;
    }
    if (L.turn !== myName || L.status === 'moving' || !cue || cue.p) return;
    const dx = p.x - cue.x, dy = p.y - cue.y;
    if (Math.hypot(dx, dy) < 0.03) return;
    L.aimBase = Math.atan2(dy, dx);
    poolResetAimUi();
  }

  function poolPlaceCommit() {
    const L = gamesLocal;
    if (!L || !L.placeMode || !L.balls || !L.balls[0]) return;
    L.placeMode = false;
    L.ballInHand = '';
    nudgeFree(L.balls[0]);
    db.ref('games/live').update({ balls: poolWire(L.balls), ballInHand: '' });
    setPoolHint();
  }

  /* The vinyl / UI controls listeners are wired once, after the game
     section is defined. */

  function tennisHint() {
    const L = gamesLocal;
    if (!L) return;
    const el = $('gsHint');
    if (!el) return;
    const meKey = (myName === L.host) ? 'host' : 'guest';
    let txt = 'حرّك المضرب بإصبعك';
    if (L.status === 'serve') {
      txt = (L.server === meKey)
        ? 'أنت ترسل — اسحب للأعلى للإرسال أسرع، أو انتظر'
        : 'انتظر الإرسال… جهّز مضربك';
    } else if (L.status === 'rally') {
      txt = 'اسحب بإصبعك — الضربة الأمامية أقوى، واللمسة الجانبية تلفّ الكرة';
    }
    if (el.textContent !== txt) el.textContent = txt;
  }

  function tennisSrvKey(v) {
    const L = gamesLocal;
    if (!L) return 'host';
    if (v === L.host) return 'host';
    if (v === L.guest) return 'guest';
    if (v === 'guest') return 'guest';
    return 'host';
  }

  function initTennis(g) {
    const L = gamesLocal;
    L.sc = {};
    L.sc[g.host] = (g.sc && g.sc[g.host]) || 0;
    L.sc[g.guest] = (g.sc && g.sc[g.guest]) || 0;
    L.server = tennisSrvKey(g.server || g.host);
    const hostServes = L.server === 'host';
    L.ball = {
      x: 0.5, y: hostServes ? TT.H - 0.4 : 0.4, z: TT.TOSS,
      vx: 0, vy: 0, vz: 0, cu: 0, to: 0,
      bounces: 0, bounceSide: '', valid: false, lastHit: L.server
    };
    const hy = TT.H - 0.24, gy = 0.24;
    L.pads = { host: { x: 0.5, y: hy, vx: 0, vy: 0 }, guest: { x: 0.5, y: gy, vx: 0, vy: 0 } };
    L.targets = { host: { x: 0.5, y: hy }, guest: { x: 0.5, y: gy } };
    L.authority = (g.host === myName);
    L.mirror = (myName !== g.host);
    L.lastOppUpdate = 0;
    L.oppVel = { vx: 0, vy: 0 };
    L.oppAt = 0;
    L.tgAt = 0;
    L.rally = 0;
    L.status = g.status || 'serve';
    L.lastHitter = tennisSrvKey(g.lastHitter || L.server);
    L.served = false;
    L.serveAt = performance.now() + 1050;
    L.serveEarly = false;
    L.seenServeAt = 0;
    L.seenHitAt = 0;
    L.acc = 0;
    L.trail = [];
    L.fx = [];
    L.rings = [];
    L.announce = null;
    L.netBall = null;
    L.netVel = null;
    L.netAt = 0;
    L.pSig = '';
    L.hitCd = 0;
    tennisHint();
  }

  /* Standard jigsaw proportions: the finished 4:3 board matches the real
     500/1000-piece format (≈49×36 cm), and every grid below is 4:3 so the
     pieces stay square. Classic 10×10 is kept only for an old in-flight
     game saved before this round. */
  const PZ_PER_PAGE = 20, PZ_COLS = 5, PZ_ROWS = 4;
  const PZ_DIFFS = [
    { id: 'easy', cols: 8, rows: 6, label: 'سهل', count: '٤٨ قطعة' },
    { id: 'normal', cols: 12, rows: 9, label: 'متوسط', count: '١٠٨ قطع' },
    { id: 'hard', cols: 16, rows: 12, label: 'صعب', count: '١٩٢ قطعة' }
  ];
  const PZ_CLASSIC = { id: 'classic', cols: 10, rows: 10, label: 'كلاسيك', count: '١٠٠ قطعة' };
  function pzDiffById(id) {
    for (let i = 0; i < PZ_DIFFS.length; i++) if (PZ_DIFFS[i].id === id) return PZ_DIFFS[i];
    if (id === PZ_CLASSIC.id) return PZ_CLASSIC;
    return null;
  }
  function pzDiffFor(pz) {
    return pzDiffById(pz && pz.diff) || PZ_CLASSIC;
  }
  const PZ_ART_NAMES = ['غروب البحر', 'ليل النجوم', 'الجبال الثلجية', 'حقل الزهور', 'البالونات', 'مدينة الأضواء', 'شاطئ النخيل', 'قوس قزح', 'قلوب متوهجة', 'الفضاء', 'غابة الخريف', 'أمواج المحيط', 'مرج الشمس', 'بيت ريفي', 'سماء الأحلام', 'زخرفة هندسية'];
  const pzThumbCache = {};

  function pzRng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function pzHeart(ctx, cx, cy, s, fill) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(s / 100, s / 100);
    ctx.beginPath();
    ctx.moveTo(0, 30);
    ctx.bezierCurveTo(-9, 10, -42, -6, -42, -32);
    ctx.bezierCurveTo(-42, -56, -15, -62, 0, -38);
    ctx.bezierCurveTo(15, -62, 42, -56, 42, -32);
    ctx.bezierCurveTo(42, -6, 9, 10, 0, 30);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.restore();
  }

  function pzSkyGrad(x, S, stops) {
    const g = x.createLinearGradient(0, 0, 0, S);
    for (let i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);
  }

  function pzSoft(x, cx, cy, r, c0, c1) {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, r));
    g.addColorStop(0, c0);
    g.addColorStop(1, c1 || 'rgba(0,0,0,0)');
    x.fillStyle = g;
    x.beginPath();
    x.arc(cx, cy, Math.max(1, r), 0, 6.2832);
    x.fill();
  }

  function pzCloud(x, cx, cy, w, col, a) {
    x.save();
    x.globalAlpha = a;
    x.fillStyle = col;
    const h = w * 0.42;
    x.beginPath();
    x.ellipse(cx, cy, w * 0.46, h * 0.5, 0, 0, 6.2832);
    x.ellipse(cx - w * 0.28, cy + h * 0.14, w * 0.26, h * 0.4, 0, 0, 6.2832);
    x.ellipse(cx + w * 0.3, cy + h * 0.1, w * 0.28, h * 0.42, 0, 0, 6.2832);
    x.ellipse(cx - w * 0.02, cy - h * 0.22, w * 0.3, h * 0.42, 0, 0, 6.2832);
    x.fill();
    x.restore();
  }

  function pzStar4(x, cx, cy, r, col, a) {
    x.save();
    x.globalAlpha = a;
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(cx, cy - r);
    x.quadraticCurveTo(cx + r * 0.16, cy - r * 0.16, cx + r, cy);
    x.quadraticCurveTo(cx + r * 0.16, cy + r * 0.16, cx, cy + r);
    x.quadraticCurveTo(cx - r * 0.16, cy + r * 0.16, cx - r, cy);
    x.quadraticCurveTo(cx - r * 0.16, cy - r * 0.16, cx, cy - r);
    x.fill();
    x.restore();
  }

  function pzPine(x, bx, by, h, col) {
    x.fillStyle = col;
    const w = h * 0.36;
    for (let i = 0; i < 3; i++) {
      const yy = by - h * 0.22 * i;
      const ww = w * (1 - i * 0.2);
      x.beginPath();
      x.moveTo(bx, yy - h * 0.52);
      x.lineTo(bx + ww, yy);
      x.lineTo(bx - ww, yy);
      x.closePath();
      x.fill();
    }
    x.fillRect(bx - h * 0.026, by - h * 0.06, h * 0.052, h * 0.1);
  }

  function pzFlower(x, cx, cy, r, petal, center) {
    x.fillStyle = petal;
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3 + 0.28;
      x.beginPath();
      x.ellipse(cx + Math.cos(a) * r * 0.6, cy + Math.sin(a) * r * 0.6, r * 0.5, r * 0.34, a, 0, 6.2832);
      x.fill();
    }
    x.fillStyle = center;
    x.beginPath();
    x.arc(cx, cy, r * 0.35, 0, 6.2832);
    x.fill();
  }

  function pzPalm(x, bx, by, h, lean, trunk, leaf) {
    x.save();
    x.strokeStyle = trunk;
    x.lineWidth = Math.max(1.5, h * 0.05);
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(bx, by);
    x.quadraticCurveTo(bx + lean * h * 0.32, by - h * 0.56, bx + lean * h * 0.66, by - h);
    x.stroke();
    const tx = bx + lean * h * 0.66, ty = by - h;
    x.strokeStyle = leaf;
    x.lineWidth = Math.max(1.5, h * 0.042);
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI + 0.22 + i * (Math.PI - 0.44) / 6;
      const ex = tx + Math.cos(a) * h * 0.4;
      const ey = ty + Math.sin(a) * h * 0.3 + h * 0.06;
      x.beginPath();
      x.moveTo(tx, ty);
      x.quadraticCurveTo(tx + Math.cos(a) * h * 0.2, ty + Math.sin(a) * h * 0.06 - h * 0.07, ex, ey);
      x.stroke();
    }
    x.fillStyle = '#5c3d22';
    x.beginPath();
    x.arc(tx - h * 0.03, ty + h * 0.04, Math.max(2, h * 0.045), 0, 6.2832);
    x.fill();
    x.restore();
  }

  function pzBalloon(x, cx, cy, r, cols, a) {
    x.save();
    x.globalAlpha = a == null ? 1 : a;
    x.beginPath();
    x.moveTo(cx, cy - r * 1.12);
    x.bezierCurveTo(cx + r * 0.94, cy - r * 1.06, cx + r * 0.94, cy + r * 0.2, cx + r * 0.4, cy + r * 0.74);
    x.lineTo(cx + r * 0.15, cy + r * 0.96);
    x.lineTo(cx - r * 0.15, cy + r * 0.96);
    x.lineTo(cx - r * 0.4, cy + r * 0.74);
    x.bezierCurveTo(cx - r * 0.94, cy + r * 0.2, cx - r * 0.94, cy - r * 1.06, cx, cy - r * 1.12);
    x.closePath();
    x.save();
    x.clip();
    for (let i = 0; i < 5; i++) {
      x.fillStyle = cols[i % cols.length];
      x.fillRect(cx - r + i * r * 0.4, cy - r * 1.2, r * 0.4005, r * 2.5);
    }
    const sh = x.createRadialGradient(cx - r * 0.3, cy - r * 0.4, r * 0.05, cx, cy, r * 1.15);
    sh.addColorStop(0, 'rgba(255,255,255,0.34)');
    sh.addColorStop(0.45, 'rgba(255,255,255,0.02)');
    sh.addColorStop(1, 'rgba(0,0,0,0.24)');
    x.fillStyle = sh;
    x.fillRect(cx - r * 1.1, cy - r * 1.2, r * 2.2, r * 2.4);
    x.restore();
    x.strokeStyle = 'rgba(90,60,30,0.8)';
    x.lineWidth = Math.max(1, r * 0.035);
    x.beginPath();
    x.moveTo(cx - r * 0.15, cy + r * 0.95);
    x.lineTo(cx - r * 0.16, cy + r * 1.24);
    x.moveTo(cx + r * 0.15, cy + r * 0.95);
    x.lineTo(cx + r * 0.16, cy + r * 1.24);
    x.stroke();
    x.fillStyle = '#8a5a2b';
    x.beginPath();
    x.moveTo(cx - r * 0.19, cy + r * 1.22);
    x.lineTo(cx + r * 0.19, cy + r * 1.22);
    x.lineTo(cx + r * 0.14, cy + r * 1.42);
    x.lineTo(cx - r * 0.14, cy + r * 1.42);
    x.closePath();
    x.fill();
    x.restore();
  }

  function pzPeak(x, cx, baseY, w, h, col) {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(cx, baseY - h);
    x.lineTo(cx + w * 0.5, baseY);
    x.lineTo(cx - w * 0.5, baseY);
    x.closePath();
    x.fill();
    const capY = baseY - h * 0.56;
    x.fillStyle = '#f4fbff';
    x.beginPath();
    x.moveTo(cx, baseY - h);
    x.lineTo(cx + w * 0.205, capY + h * 0.05);
    x.lineTo(cx + w * 0.12, capY - h * 0.015);
    x.lineTo(cx + w * 0.05, capY + h * 0.075);
    x.lineTo(cx, capY + h * 0.005);
    x.lineTo(cx - w * 0.06, capY + h * 0.07);
    x.lineTo(cx - w * 0.13, capY - h * 0.01);
    x.lineTo(cx - w * 0.205, capY + h * 0.05);
    x.closePath();
    x.fill();
    x.fillStyle = 'rgba(120,170,210,0.38)';
    x.beginPath();
    x.moveTo(cx, baseY - h);
    x.lineTo(cx + w * 0.5, baseY);
    x.lineTo(cx + w * 0.08, baseY);
    x.closePath();
    x.fill();
  }

  function pzBuilding(x, bx, by, w, h, base, lit) {
    x.fillStyle = base;
    x.fillRect(bx, by - h, w, h);
    const cols = Math.max(2, Math.floor(w / (w * 0.28)));
    const rows = Math.max(3, Math.floor(h / (w * 0.3)));
    const pw = w / (cols * 2 + 1);
    const ph = h / (rows * 2 + 1);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (((r * 7 + c * 13 + Math.floor(bx)) % 5) < 2) continue;
        x.fillStyle = lit[(r + c) % lit.length];
        x.globalAlpha = 0.5 + ((r * 3 + c) % 5) * 0.1;
        x.fillRect(bx + pw * (c * 2 + 1), by - h + ph * (r * 2 + 1), pw, ph);
      }
    }
    x.globalAlpha = 1;
  }

  function pzWave(x, S, y, amp, col, foam) {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(0, y);
    x.bezierCurveTo(S * 0.22, y - amp, S * 0.42, y + amp, S * 0.66, y - amp * 0.4);
    x.bezierCurveTo(S * 0.8, y - amp * 0.9, S * 0.94, y + amp * 0.4, S, y - amp * 0.2);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    if (foam) {
      x.save();
      x.strokeStyle = 'rgba(255,255,255,' + foam + ')';
      x.lineWidth = Math.max(1.2, S * 0.004);
      x.beginPath();
      x.moveTo(0, y);
      x.bezierCurveTo(S * 0.22, y - amp, S * 0.42, y + amp, S * 0.66, y - amp * 0.4);
      x.bezierCurveTo(S * 0.8, y - amp * 0.9, S * 0.94, y + amp * 0.4, S, y - amp * 0.2);
      x.stroke();
      x.restore();
    }
  }

const PZ_PAINTERS = [
  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#241a5e'], [0.26, '#6c2a74'], [0.44, '#cf4a6d'], [0.53, '#ff8f5c'], [0.6, '#ffcf8a']]);
    pzSoft(x, S * 0.64, S * 0.52, S * 0.42, 'rgba(255,190,110,0.55)');
    for (let i = 0; i < 6; i++) {
      const y = S * (0.1 + rnd() * 0.34);
      x.fillStyle = 'rgba(255,190,170,' + (0.1 + rnd() * 0.16).toFixed(2) + ')';
      x.beginPath();
      x.ellipse(S * (0.1 + rnd() * 0.8), y, S * (0.1 + rnd() * 0.2), S * (0.008 + rnd() * 0.014), 0, 0, 6.2832);
      x.fill();
    }
    x.fillStyle = '#ffe9a8';
    x.beginPath();
    x.arc(S * 0.64, S * 0.52, S * 0.078, 0, 6.2832);
    x.fill();
    x.fillStyle = '#fff7d6';
    x.beginPath();
    x.arc(S * 0.64, S * 0.52, S * 0.056, 0, 6.2832);
    x.fill();
    x.fillStyle = '#1b1036';
    for (let i = 0; i < 5; i++) {
      const bx = S * (0.06 + i * 0.04), bw = S * (0.18 + rnd() * 0.16);
      x.beginPath();
      x.moveTo(bx, S * 0.6);
      x.quadraticCurveTo(bx + bw * 0.5, S * (0.5 + rnd() * 0.04), bx + bw, S * 0.6);
      x.lineTo(bx + bw, S * 0.62);
      x.lineTo(bx, S * 0.62);
      x.closePath();
      x.fill();
    }
    pzSkyGrad(x, S, [[0, 'rgba(0,0,0,0)'], [0.61, 'rgba(0,0,0,0)'], [0.62, '#7a2f57'], [0.78, '#3a1a4d'], [1, '#130c2a']]);
    const sea = x.createLinearGradient(0, S * 0.6, 0, S);
    sea.addColorStop(0, 'rgba(255,160,110,0.6)');
    sea.addColorStop(0.25, 'rgba(190,70,110,0.55)');
    sea.addColorStop(1, 'rgba(20,10,45,0.9)');
    x.fillStyle = sea;
    x.fillRect(0, S * 0.61, S, S * 0.39);
    for (let i = 0; i < 30; i++) {
      const t = i / 30;
      const yy = S * (0.63 + t * 0.36);
      const ww = S * (0.16 - t * 0.1) * (0.6 + rnd() * 0.7);
      x.fillStyle = 'rgba(255,215,150,' + (0.5 - t * 0.42).toFixed(2) + ')';
      x.beginPath();
      x.ellipse(S * 0.64 + Math.sin(i * 2.3) * S * 0.03, yy, ww, S * 0.006, 0, 0, 6.2832);
      x.fill();
    }
    x.strokeStyle = 'rgba(20,10,35,0.85)';
    x.lineWidth = S * 0.006;
    x.beginPath();
    x.moveTo(S * 0.13, S * 0.62);
    x.lineTo(S * 0.13, S * 0.5);
    x.lineTo(S * 0.18, S * 0.58);
    x.closePath();
    x.fill();
    x.beginPath();
    x.moveTo(S * 0.13, S * 0.5);
    x.lineTo(S * 0.2, S * 0.585);
    x.stroke();
    x.strokeStyle = 'rgba(30,15,40,0.7)';
    x.lineWidth = S * 0.005;
    for (let i = 0; i < 3; i++) {
      const bx = S * (0.74 + i * 0.035), by = S * (0.22 + i * 0.035);
      x.beginPath();
      x.moveTo(bx - S * 0.016, by);
      x.quadraticCurveTo(bx - S * 0.006, by - S * 0.012, bx, by);
      x.quadraticCurveTo(bx + S * 0.007, by - S * 0.012, bx + S * 0.017, by);
      x.stroke();
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#040820'], [0.45, '#0a1740'], [0.75, '#123563'], [1, '#0a1430']]);
    pzSoft(x, S * 0.3, S * 0.35, S * 0.55, 'rgba(94,52,160,0.34)');
    pzSoft(x, S * 0.78, S * 0.22, S * 0.4, 'rgba(40,120,180,0.26)');
    for (let i = 0; i < 150; i++) {
      const sx = rnd() * S, sy = rnd() * S * 0.82;
      const r = S * (0.002 + rnd() * 0.0045);
      x.fillStyle = 'rgba(255,255,255,' + (0.35 + rnd() * 0.6).toFixed(2) + ')';
      x.beginPath();
      x.arc(sx, sy, r, 0, 6.2832);
      x.fill();
      if (rnd() < 0.12) pzStar4(x, sx, sy, r * 5, '#e8f2ff', 0.85);
    }
    pzSoft(x, S * 0.73, S * 0.22, S * 0.19, 'rgba(200,225,255,0.35)');
    x.fillStyle = '#fdfbe8';
    x.beginPath();
    x.arc(S * 0.73, S * 0.22, S * 0.082, 0, 6.2832);
    x.fill();
    x.fillStyle = '#071128';
    x.beginPath();
    x.arc(S * 0.766, S * 0.2, S * 0.072, 0, 6.2832);
    x.fill();
    x.strokeStyle = 'rgba(255,255,255,0.7)';
    x.lineWidth = S * 0.004;
    x.beginPath();
    x.moveTo(S * 0.2, S * 0.18);
    x.lineTo(S * 0.27, S * 0.22);
    x.stroke();
    x.fillStyle = '#050a14';
    x.beginPath();
    x.moveTo(0, S * 0.78);
    x.lineTo(S * 0.14, S * 0.62);
    x.lineTo(S * 0.25, S * 0.74);
    x.lineTo(S * 0.38, S * 0.56);
    x.lineTo(S * 0.52, S * 0.76);
    x.lineTo(S * 0.68, S * 0.6);
    x.lineTo(S * 0.82, S * 0.75);
    x.lineTo(S * 1, S * 0.64);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    const lake = x.createLinearGradient(0, S * 0.8, 0, S);
    lake.addColorStop(0, '#122a4d');
    lake.addColorStop(1, '#050a18');
    x.fillStyle = lake;
    x.fillRect(0, S * 0.82, S, S * 0.18);
    for (let i = 0; i < 24; i++) {
      x.fillStyle = 'rgba(190,220,255,' + (0.1 + rnd() * 0.3).toFixed(2) + ')';
      x.fillRect(rnd() * S, S * (0.84 + rnd() * 0.13), S * (0.01 + rnd() * 0.05), S * 0.004);
    }
    for (let i = 0; i < 7; i++) {
      pzPine(x, S * (0.03 + i * 0.045), S * 0.98, S * (0.12 + rnd() * 0.07), '#04070f');
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#5fa9dd'], [0.55, '#a9d9f5'], [1, '#e6f5ff']]);
    pzSoft(x, S * 0.8, S * 0.14, S * 0.3, 'rgba(255,250,220,0.85)');
    pzCloud(x, S * 0.22, S * 0.16, S * 0.34, '#ffffff', 0.75);
    pzCloud(x, S * 0.7, S * 0.3, S * 0.28, '#ffffff', 0.5);
    pzCloud(x, S * 0.12, S * 0.38, S * 0.22, '#ffffff', 0.4);
    x.fillStyle = '#eaf6ff';
    x.fillRect(0, S * 0.78, S, S * 0.22);
    pzPeak(x, S * 0.78, S * 0.82, S * 0.66, S * 0.5, '#7fa9c8');
    pzPeak(x, S * 0.42, S * 0.84, S * 0.8, S * 0.62, '#5d8aae');
    pzPeak(x, S * 0.14, S * 0.86, S * 0.6, S * 0.44, '#8fb8d4');
    pzPeak(x, S * 0.6, S * 0.9, S * 0.9, S * 0.44, '#3d6a92');
    pzPeak(x, S * 1.0, S * 0.92, S * 0.8, S * 0.38, '#4f7fa5');
    x.fillStyle = '#dcefff';
    x.beginPath();
    x.moveTo(0, S * 0.93);
    x.bezierCurveTo(S * 0.3, S * 0.88, S * 0.6, S * 0.96, S, S * 0.9);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    for (let i = 0; i < 14; i++) {
      pzPine(x, S * (0.02 + rnd() * 0.96), S * (0.94 + rnd() * 0.06), S * (0.06 + rnd() * 0.06), '#1e3f52');
    }
    x.fillStyle = 'rgba(255,255,255,0.6)';
    for (let i = 0; i < 40; i++) {
      x.beginPath();
      x.arc(rnd() * S, S * (0.9 + rnd() * 0.1), S * 0.0035, 0, 6.2832);
      x.fill();
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#7cc7f2'], [0.5, '#c6e9ff'], [1, '#eefbff']]);
    pzSoft(x, S * 0.16, S * 0.14, S * 0.26, 'rgba(255,248,200,0.9)');
    pzCloud(x, S * 0.72, S * 0.14, S * 0.3, '#ffffff', 0.7);
    pzCloud(x, S * 0.38, S * 0.26, S * 0.24, '#ffffff', 0.5);
    x.fillStyle = '#9fd47a';
    x.beginPath();
    x.moveTo(0, S * 0.58);
    x.bezierCurveTo(S * 0.28, S * 0.48, S * 0.62, S * 0.62, S, S * 0.52);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#79c067';
    x.beginPath();
    x.moveTo(0, S * 0.68);
    x.bezierCurveTo(S * 0.3, S * 0.58, S * 0.68, S * 0.72, S, S * 0.62);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#4f9e4c';
    x.beginPath();
    x.moveTo(0, S * 0.8);
    x.bezierCurveTo(S * 0.34, S * 0.7, S * 0.7, S * 0.82, S, S * 0.74);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    const petals = ['#ff8fb3', '#ffd166', '#ffffff', '#b78cff', '#ff7a59', '#f7f3ff'];
    for (let i = 0; i < 46; i++) {
      const fy = S * (0.68 + rnd() * 0.3);
      const fx = rnd() * S;
      const r = S * (0.012 + rnd() * 0.02) * (0.7 + fy / S);
      x.strokeStyle = 'rgba(40,110,55,0.7)';
      x.lineWidth = Math.max(1, S * 0.004);
      x.beginPath();
      x.moveTo(fx, fy + r * 1.6);
      x.quadraticCurveTo(fx + r * 0.4, fy + r * 0.7, fx, fy);
      x.stroke();
      pzFlower(x, fx, fy, r, petals[Math.floor(rnd() * petals.length)], '#ffcf5c');
    }
    for (let i = 0; i < 5; i++) {
      const bx = S * (0.2 + rnd() * 0.6), by = S * (0.3 + rnd() * 0.25);
      x.fillStyle = 'rgba(255,255,255,0.9)';
      x.beginPath();
      x.ellipse(bx - S * 0.012, by, S * 0.014, S * 0.009, -0.5, 0, 6.2832);
      x.ellipse(bx + S * 0.012, by, S * 0.014, S * 0.009, 0.5, 0, 6.2832);
      x.fill();
      x.fillStyle = '#ffb3c9';
      x.beginPath();
      x.arc(bx, by, S * 0.0035, 0, 6.2832);
      x.fill();
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#6fc3ef'], [0.5, '#bfe8fb'], [1, '#eef9ff']]);
    pzSoft(x, S * 0.2, S * 0.12, S * 0.24, 'rgba(255,250,210,0.85)');
    pzCloud(x, S * 0.2, S * 0.24, S * 0.32, '#ffffff', 0.65);
    pzCloud(x, S * 0.8, S * 0.18, S * 0.26, '#ffffff', 0.6);
    pzCloud(x, S * 0.55, S * 0.42, S * 0.3, '#ffffff', 0.35);
    pzCloud(x, S * 0.12, S * 0.58, S * 0.24, '#ffffff', 0.3);
    const sets = [
      ['#ff6b6b', '#ffd166', '#4dabf7'],
      ['#b197fc', '#ff8fb3', '#ffd43b'],
      ['#38d9a9', '#ff922b', '#f783ac'],
      ['#4dabf7', '#f06595', '#ffe066'],
      ['#845ef7', '#22b8cf', '#ffa94d'],
      ['#ff8787', '#63e6be', '#e599f7']
    ];
    const pos = [[0.3, 0.3, 0.2], [0.68, 0.22, 0.13], [0.48, 0.68, 0.16], [0.14, 0.74, 0.1], [0.82, 0.6, 0.11], [0.6, 0.92, 0.085]];
    for (let i = 0; i < pos.length; i++) {
      pzBalloon(x, S * pos[i][0], S * pos[i][1], S * pos[i][2], sets[i], 1);
    }
    x.strokeStyle = 'rgba(40,70,100,0.5)';
    x.lineWidth = S * 0.004;
    for (let i = 0; i < 3; i++) {
      const bx = S * (0.75 + i * 0.03), by = S * (0.42 + i * 0.03);
      x.beginPath();
      x.moveTo(bx - S * 0.014, by);
      x.quadraticCurveTo(bx - S * 0.005, by - S * 0.011, bx, by);
      x.quadraticCurveTo(bx + S * 0.006, by - S * 0.011, bx + S * 0.015, by);
      x.stroke();
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#070b26'], [0.5, '#171a44'], [0.8, '#2c1a4e'], [1, '#120c28']]);
    for (let i = 0; i < 70; i++) {
      x.fillStyle = 'rgba(255,255,255,' + (0.2 + rnd() * 0.6).toFixed(2) + ')';
      x.beginPath();
      x.arc(rnd() * S, rnd() * S * 0.5, S * (0.0015 + rnd() * 0.003), 0, 6.2832);
      x.fill();
    }
    pzSoft(x, S * 0.2, S * 0.16, S * 0.12, 'rgba(255,245,210,0.45)');
    x.fillStyle = '#fff6d8';
    x.beginPath();
    x.arc(S * 0.2, S * 0.16, S * 0.055, 0, 6.2832);
    x.fill();
    const lit = ['#ffd166', '#ffe9a8', '#7ce7ff'];
    const base = ['#0e1533', '#111a3d', '#0b1129', '#141c44'];
    const bs = [
      [0.02, 0.38, 0.13], [0.15, 0.3, 0.1], [0.26, 0.46, 0.14],
      [0.4, 0.36, 0.12], [0.52, 0.5, 0.15], [0.67, 0.3, 0.11],
      [0.78, 0.44, 0.14], [0.9, 0.34, 0.12]
    ];
    for (let i = 0; i < bs.length; i++) {
      pzBuilding(x, S * bs[i][0], S * 0.82, S * bs[i][2], S * bs[i][1], base[i % base.length], lit);
    }
    x.fillStyle = 'rgba(10,8,26,0.9)';
    x.fillRect(0, S * 0.82, S, S * 0.18);
    for (let i = 0; i < 60; i++) {
      const bx = rnd() * S;
      x.fillStyle = 'rgba(255,209,102,' + (0.05 + rnd() * 0.22).toFixed(2) + ')';
      x.fillRect(bx, S * (0.84 + rnd() * 0.13), S * (0.005 + rnd() * 0.012), S * (0.01 + rnd() * 0.05));
    }
    x.fillStyle = 'rgba(120,200,255,0.12)';
    x.fillRect(0, S * 0.9, S, S * 0.06);
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#4fb8f0'], [0.5, '#a9e1fa'], [1, '#e9f9ff']]);
    pzSoft(x, S * 0.82, S * 0.14, S * 0.24, 'rgba(255,250,205,0.9)');
    x.fillStyle = '#fff6c9';
    x.beginPath();
    x.arc(S * 0.82, S * 0.14, S * 0.062, 0, 6.2832);
    x.fill();
    pzCloud(x, S * 0.24, S * 0.16, S * 0.3, '#ffffff', 0.7);
    pzCloud(x, S * 0.56, S * 0.3, S * 0.22, '#ffffff', 0.5);
    const sea = x.createLinearGradient(0, S * 0.48, 0, S * 0.7);
    sea.addColorStop(0, '#1fb5c9');
    sea.addColorStop(1, '#1e8fb0');
    x.fillStyle = sea;
    x.fillRect(0, S * 0.48, S, S * 0.24);
    x.strokeStyle = 'rgba(255,255,255,0.5)';
    x.lineWidth = Math.max(1, S * 0.004);
    for (let i = 0; i < 10; i++) {
      const yy = S * (0.5 + i * 0.022);
      x.beginPath();
      x.moveTo(S * (0.05 + rnd() * 0.2), yy);
      x.quadraticCurveTo(S * 0.3, yy - S * 0.008, S * (0.5 + rnd() * 0.4), yy);
      x.stroke();
    }
    const sand = x.createLinearGradient(0, S * 0.68, 0, S);
    sand.addColorStop(0, '#f7e3b8');
    sand.addColorStop(1, '#eccf9c');
    x.fillStyle = sand;
    x.beginPath();
    x.moveTo(0, S * 0.71);
    x.bezierCurveTo(S * 0.3, S * 0.67, S * 0.7, S * 0.73, S, S * 0.68);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    for (let i = 0; i < 90; i++) {
      x.fillStyle = 'rgba(180,140,90,' + (0.12 + rnd() * 0.2).toFixed(2) + ')';
      x.beginPath();
      x.arc(rnd() * S, S * (0.7 + rnd() * 0.28), S * (0.0015 + rnd() * 0.003), 0, 6.2832);
      x.fill();
    }
    x.save();
    x.translate(S * 0.2, S * 0.72);
    x.rotate(-0.12);
    x.strokeStyle = '#8a5a2b';
    x.lineWidth = S * 0.008;
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(0, -S * 0.24);
    x.stroke();
    const ucols = ['#ff6b6b', '#fff', '#ffd166', '#fff', '#4dabf7', '#fff'];
    for (let i = 0; i < 12; i++) {
      x.fillStyle = ucols[i % ucols.length];
      x.beginPath();
      x.moveTo(0, -S * 0.25);
      x.arc(0, -S * 0.25, S * 0.16, Math.PI + i * Math.PI / 12, Math.PI + (i + 1) * Math.PI / 12);
      x.closePath();
      x.fill();
    }
    x.restore();
    pzPalm(x, S * 0.76, S * 0.94, S * 0.5, -0.34, '#7a5230', '#2e8b57');
    pzPalm(x, S * 0.9, S * 0.97, S * 0.42, -0.18, '#6b4628', '#2a7a4d');
    x.fillStyle = '#ff6b6b';
    x.beginPath();
    x.arc(S * 0.45, S * 0.86, S * 0.035, 0, 6.2832);
    x.fill();
    x.fillStyle = '#4dabf7';
    x.beginPath();
    x.arc(S * 0.475, S * 0.855, S * 0.023, 0, 6.2832);
    x.fill();
    x.fillStyle = '#ffd166';
    x.beginPath();
    x.arc(S * 0.44, S * 0.835, S * 0.02, 0, 6.2832);
    x.fill();
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#9ed8f7'], [0.55, '#d6efff'], [1, '#f3fbff']]);
    pzSoft(x, S * 0.14, S * 0.12, S * 0.22, 'rgba(255,250,200,0.9)');
    x.fillStyle = '#fff7c2';
    x.beginPath();
    x.arc(S * 0.14, S * 0.12, S * 0.058, 0, 6.2832);
    x.fill();
    x.strokeStyle = 'rgba(255,235,150,0.55)';
    x.lineWidth = S * 0.012;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      x.beginPath();
      x.moveTo(S * 0.14 + Math.cos(a) * S * 0.085, S * 0.12 + Math.sin(a) * S * 0.085);
      x.lineTo(S * 0.14 + Math.cos(a) * S * 0.13, S * 0.12 + Math.sin(a) * S * 0.13);
      x.stroke();
    }
    const cols = ['#ff5d73', '#ff9f43', '#ffe066', '#63e6be', '#4dabf7', '#9775fa', '#f783ac'];
    x.lineWidth = S * 0.031;
    x.lineCap = 'butt';
    for (let i = 0; i < 7; i++) {
      x.strokeStyle = cols[i];
      x.globalAlpha = 0.82;
      x.beginPath();
      x.arc(S * 0.5, S * 0.92, S * (0.62 - i * 0.036), Math.PI * 1.02, Math.PI * 1.98);
      x.stroke();
    }
    x.globalAlpha = 1;
    pzCloud(x, S * 0.17, S * 0.68, S * 0.3, '#ffffff', 0.92);
    pzCloud(x, S * 0.83, S * 0.66, S * 0.32, '#ffffff', 0.92);
    pzCloud(x, S * 0.5, S * 0.42, S * 0.24, '#ffffff', 0.35);
    x.fillStyle = '#8ed07a';
    x.beginPath();
    x.moveTo(0, S * 0.83);
    x.bezierCurveTo(S * 0.3, S * 0.74, S * 0.66, S * 0.88, S, S * 0.78);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#5fae5a';
    x.beginPath();
    x.moveTo(0, S * 0.93);
    x.bezierCurveTo(S * 0.3, S * 0.86, S * 0.7, S * 0.96, S, S * 0.88);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    const fp = ['#ff8fb3', '#ffd166', '#ffffff', '#b78cff'];
    for (let i = 0; i < 26; i++) {
      pzFlower(x, rnd() * S, S * (0.86 + rnd() * 0.13), S * (0.008 + rnd() * 0.011), fp[Math.floor(rnd() * 4)], '#ffcf5c');
    }
  },

  function (x, S, rnd) {
    const bg = x.createRadialGradient(S * 0.5, S * 0.42, S * 0.05, S * 0.5, S * 0.5, S * 0.85);
    bg.addColorStop(0, '#ff7a9e');
    bg.addColorStop(0.42, '#b32b63');
    bg.addColorStop(0.78, '#56103a');
    bg.addColorStop(1, '#210615');
    x.fillStyle = bg;
    x.fillRect(0, 0, S, S);
    for (let i = 0; i < 18; i++) {
      x.fillStyle = 'rgba(255,190,215,' + (0.05 + rnd() * 0.1).toFixed(2) + ')';
      x.beginPath();
      x.arc(rnd() * S, rnd() * S, S * (0.02 + rnd() * 0.07), 0, 6.2832);
      x.fill();
    }
    pzSoft(x, S * 0.5, S * 0.48, S * 0.42, 'rgba(255,230,240,0.5)');
    pzHeart(x, S * 0.5, S * 0.5, S * 0.8, 'rgba(255,255,255,0.22)');
    const hg = x.createLinearGradient(S * 0.2, S * 0.2, S * 0.82, S * 0.84);
    hg.addColorStop(0, '#fff2f7');
    hg.addColorStop(0.42, '#ff9fc0');
    hg.addColorStop(1, '#e03a72');
    pzHeart(x, S * 0.5, S * 0.5, S * 0.68, hg);
    pzHeart(x, S * 0.5, S * 0.47, S * 0.3, 'rgba(255,255,255,0.14)');
    for (let i = 0; i < 34; i++) {
      const hs = S * (0.03 + rnd() * 0.09);
      x.globalAlpha = 0.12 + rnd() * 0.4;
      pzHeart(x, rnd() * S, rnd() * S, hs, rnd() < 0.5 ? '#ffd6e4' : '#ff9dbb');
    }
    x.globalAlpha = 1;
    for (let i = 0; i < 16; i++) pzStar4(x, rnd() * S, rnd() * S, S * (0.004 + rnd() * 0.01), '#fff0f6', 0.8);
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#03030f'], [0.55, '#0a0a26'], [1, '#120b2e']]);
    pzSoft(x, S * 0.28, S * 0.4, S * 0.5, 'rgba(110,60,190,0.3)');
    pzSoft(x, S * 0.7, S * 0.3, S * 0.42, 'rgba(40,150,200,0.22)');
    pzSoft(x, S * 0.55, S * 0.75, S * 0.36, 'rgba(220,70,150,0.18)');
    for (let i = 0; i < 170; i++) {
      const sx = rnd() * S, sy = rnd() * S;
      const r = S * (0.0015 + rnd() * 0.004);
      x.fillStyle = 'rgba(255,255,255,' + (0.25 + rnd() * 0.65).toFixed(2) + ')';
      x.beginPath();
      x.arc(sx, sy, r, 0, 6.2832);
      x.fill();
      if (rnd() < 0.09) pzStar4(x, sx, sy, r * 6, '#dfe9ff', 0.8);
    }
    const px = S * 0.68, py = S * 0.62, pr = S * 0.24;
    pzSoft(x, px, py, pr * 1.6, 'rgba(150,110,255,0.28)');
    x.save();
    x.beginPath();
    x.arc(px, py, pr, 0, 6.2832);
    x.clip();
    const pg = x.createLinearGradient(px - pr, py - pr, px + pr, py + pr);
    pg.addColorStop(0, '#ffd3a1');
    pg.addColorStop(0.45, '#e8855a');
    pg.addColorStop(1, '#7a2f45');
    x.fillStyle = pg;
    x.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    for (let i = 0; i < 6; i++) {
      x.fillStyle = 'rgba(255,235,200,' + (0.08 + i * 0.02).toFixed(2) + ')';
      x.beginPath();
      x.ellipse(px, py - pr * 0.6 + i * pr * 0.26, pr * 0.95, pr * 0.07, -0.1, 0, 6.2832);
      x.fill();
    }
    const sh = x.createRadialGradient(px - pr * 0.4, py - pr * 0.5, pr * 0.1, px, py, pr * 1.1);
    sh.addColorStop(0, 'rgba(255,255,255,0.32)');
    sh.addColorStop(0.5, 'rgba(255,255,255,0)');
    sh.addColorStop(1, 'rgba(0,0,0,0.55)');
    x.fillStyle = sh;
    x.fillRect(px - pr, py - pr, pr * 2, pr * 2);
    x.restore();
    x.save();
    x.translate(px, py);
    x.rotate(-0.36);
    x.strokeStyle = 'rgba(230,205,255,0.75)';
    x.lineWidth = S * 0.018;
    x.beginPath();
    x.ellipse(0, 0, pr * 1.72, pr * 0.46, 0, 0, 6.2832);
    x.stroke();
    x.restore();
    x.fillStyle = '#5b8fd9';
    x.beginPath();
    x.arc(S * 0.18, S * 0.2, S * 0.072, 0, 6.2832);
    x.fill();
    x.fillStyle = 'rgba(255,255,255,0.18)';
    x.beginPath();
    x.arc(S * 0.16, S * 0.18, S * 0.045, 0, 6.2832);
    x.fill();
    x.strokeStyle = 'rgba(180,220,255,0.8)';
    x.lineWidth = S * 0.004;
    x.beginPath();
    x.moveTo(S * 0.08, S * 0.44);
    x.lineTo(S * 0.24, S * 0.37);
    x.stroke();
    x.fillStyle = 'rgba(220,240,255,0.9)';
    x.beginPath();
    x.arc(S * 0.245, S * 0.365, S * 0.008, 0, 6.2832);
    x.fill();
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#ffe3ae'], [0.5, '#ffd08e'], [1, '#e8a45f']]);
    pzSoft(x, S * 0.24, S * 0.18, S * 0.28, 'rgba(255,250,210,0.85)');
    for (let i = 0; i < 9; i++) {
      x.fillStyle = 'rgba(255,255,255,0.13)';
      x.beginPath();
      x.ellipse(rnd() * S, S * (0.05 + rnd() * 0.4), S * (0.05 + rnd() * 0.12), S * (0.01 + rnd() * 0.02), 0, 0, 6.2832);
      x.fill();
    }
    x.fillStyle = 'rgba(150,80,40,0.35)';
    x.beginPath();
    x.moveTo(0, S * 0.62);
    x.bezierCurveTo(S * 0.3, S * 0.56, S * 0.7, S * 0.64, S, S * 0.58);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    const trunk = ['#8a5a35', '#7a4a2b', '#9b6a3f'];
    const leaf = ['#d4552f', '#e8873a', '#f2b23e', '#c9482c', '#e07a35'];
    for (let t = 0; t < 6; t++) {
      const bx = S * (0.08 + t * 0.17 + rnd() * 0.06);
      const by = S * (0.72 + rnd() * 0.06);
      const h = S * (0.3 + rnd() * 0.2);
      x.strokeStyle = trunk[t % 3];
      x.lineWidth = Math.max(2, h * 0.09);
      x.lineCap = 'round';
      x.beginPath();
      x.moveTo(bx, by);
      x.quadraticCurveTo(bx + h * 0.04, by - h * 0.5, bx + h * 0.01, by - h);
      x.stroke();
      for (let i = 0; i < 9; i++) {
        const a = rnd() * 6.2832, rr = rnd() * h * 0.34;
        x.fillStyle = leaf[Math.floor(rnd() * leaf.length)];
        x.globalAlpha = 0.85;
        x.beginPath();
        x.arc(bx + Math.cos(a) * rr, by - h * 0.94 + Math.sin(a) * rr * 0.8, h * (0.1 + rnd() * 0.09), 0, 6.2832);
        x.fill();
      }
      x.globalAlpha = 1;
    }
    const gnd = x.createLinearGradient(0, S * 0.86, 0, S);
    gnd.addColorStop(0, '#a8642f');
    gnd.addColorStop(1, '#7a441f');
    x.fillStyle = gnd;
    x.beginPath();
    x.moveTo(0, S * 0.9);
    x.bezierCurveTo(S * 0.35, S * 0.86, S * 0.7, S * 0.92, S, S * 0.88);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    for (let i = 0; i < 60; i++) {
      x.fillStyle = ['#e8873a', '#f2b23e', '#c9482c'][Math.floor(rnd() * 3)];
      x.globalAlpha = 0.6;
      x.beginPath();
      x.ellipse(rnd() * S, S * (0.9 + rnd() * 0.09), S * 0.009, S * 0.005, rnd() * 3, 0, 6.2832);
      x.fill();
    }
    x.globalAlpha = 1;
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#0b3a66'], [0.28, '#1f6f9e'], [0.4, '#5fb3cc'], [1, '#0d3f5c']]);
    pzSoft(x, S * 0.7, S * 0.24, S * 0.24, 'rgba(255,235,180,0.8)');
    x.fillStyle = '#fff0c2';
    x.beginPath();
    x.arc(S * 0.7, S * 0.24, S * 0.055, 0, 6.2832);
    x.fill();
    pzCloud(x, S * 0.24, S * 0.14, S * 0.32, '#dcefff', 0.35);
    pzCloud(x, S * 0.55, S * 0.1, S * 0.22, '#dcefff', 0.25);
    pzWave(x, S, S * 0.42, S * 0.035, '#1d7f96', 0.25);
    pzWave(x, S, S * 0.52, S * 0.045, '#166b86', 0.32);
    pzWave(x, S, S * 0.63, S * 0.055, '#0f5674', 0.4);
    pzWave(x, S, S * 0.75, S * 0.06, '#0a4560', 0.48);
    pzWave(x, S, S * 0.87, S * 0.05, '#073650', 0.55);
    for (let i = 0; i < 34; i++) {
      x.fillStyle = 'rgba(255,255,255,' + (0.2 + rnd() * 0.5).toFixed(2) + ')';
      x.beginPath();
      x.arc(rnd() * S, S * (0.45 + rnd() * 0.53), S * (0.003 + rnd() * 0.008), 0, 6.2832);
      x.fill();
    }
    x.save();
    x.translate(S * 0.2, S * 0.52);
    x.rotate(-0.18);
    x.fillStyle = 'rgba(255,240,200,0.85)';
    x.beginPath();
    x.moveTo(0, 0);
    x.lineTo(S * 0.07, -S * 0.02);
    x.lineTo(S * 0.045, S * 0.01);
    x.closePath();
    x.fill();
    x.restore();
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#8ad2f7'], [0.5, '#cfeeff'], [1, '#f2fcff']]);
    pzSoft(x, S * 0.5, S * 0.28, S * 0.32, 'rgba(255,245,170,0.55)');
    x.fillStyle = '#fff8c4';
    x.beginPath();
    x.arc(S * 0.5, S * 0.26, S * 0.09, 0, 6.2832);
    x.fill();
    x.strokeStyle = 'rgba(255,245,170,0.45)';
    x.lineWidth = S * 0.01;
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6;
      x.beginPath();
      x.moveTo(S * 0.5 + Math.cos(a) * S * 0.12, S * 0.26 + Math.sin(a) * S * 0.12);
      x.lineTo(S * 0.5 + Math.cos(a) * S * 0.2, S * 0.26 + Math.sin(a) * S * 0.2);
      x.stroke();
    }
    pzCloud(x, S * 0.18, S * 0.18, S * 0.24, '#ffffff', 0.75);
    pzCloud(x, S * 0.84, S * 0.2, S * 0.22, '#ffffff', 0.65);
    x.fillStyle = '#9ed77d';
    x.beginPath();
    x.moveTo(0, S * 0.68);
    x.bezierCurveTo(S * 0.3, S * 0.6, S * 0.7, S * 0.72, S, S * 0.62);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#74bd63';
    x.beginPath();
    x.moveTo(0, S * 0.82);
    x.bezierCurveTo(S * 0.32, S * 0.74, S * 0.68, S * 0.86, S, S * 0.78);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    for (let i = 0; i < 90; i++) {
      const gx = rnd() * S, gy = S * (0.82 + rnd() * 0.18);
      x.strokeStyle = 'rgba(40,110,50,' + (0.25 + rnd() * 0.3).toFixed(2) + ')';
      x.lineWidth = Math.max(1, S * 0.0035);
      x.beginPath();
      x.moveTo(gx, gy);
      x.quadraticCurveTo(gx + S * 0.012, gy - S * 0.03, gx + S * (rnd() - 0.5) * S * 0.03, gy - S * (0.03 + rnd() * 0.03));
      x.stroke();
    }
    for (let i = 0; i < 6; i++) {
      const dx = rnd() * S, dy = S * (0.84 + rnd() * 0.12);
      x.strokeStyle = 'rgba(255,255,255,0.85)';
      x.lineWidth = S * 0.004;
      x.beginPath();
      x.arc(dx, dy, S * (0.012 + rnd() * 0.01), 0, 6.2832);
      x.stroke();
      x.beginPath();
      x.moveTo(dx, dy);
      x.lineTo(dx + S * 0.014, dy - S * 0.03);
      x.stroke();
      x.fillStyle = 'rgba(255,255,255,0.9)';
      x.beginPath();
      x.arc(dx + S * 0.014, dy - S * 0.03, S * 0.008, 0, 6.2832);
      x.fill();
    }
    for (let i = 0; i < 4; i++) {
      const bx = S * (0.2 + rnd() * 0.6), by = S * (0.45 + rnd() * 0.2);
      x.fillStyle = '#ffb3c9';
      x.beginPath();
      x.ellipse(bx - S * 0.012, by, S * 0.014, S * 0.009, -0.5, 0, 6.2832);
      x.ellipse(bx + S * 0.012, by, S * 0.014, S * 0.009, 0.5, 0, 6.2832);
      x.fill();
    }
  },

  function (x, S, rnd) {
    pzSkyGrad(x, S, [[0, '#9fd8ff'], [0.55, '#dff2ff'], [1, '#f4fcff']]);
    pzSoft(x, S * 0.18, S * 0.14, S * 0.2, 'rgba(255,250,210,0.9)');
    x.fillStyle = '#fff6bf';
    x.beginPath();
    x.arc(S * 0.18, S * 0.14, S * 0.055, 0, 6.2832);
    x.fill();
    pzCloud(x, S * 0.72, S * 0.14, S * 0.3, '#ffffff', 0.75);
    pzCloud(x, S * 0.44, S * 0.24, S * 0.2, '#ffffff', 0.5);
    x.fillStyle = '#8fd07a';
    x.beginPath();
    x.moveTo(0, S * 0.6);
    x.bezierCurveTo(S * 0.3, S * 0.52, S * 0.7, S * 0.64, S, S * 0.56);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#6cb85f';
    x.beginPath();
    x.moveTo(0, S * 0.76);
    x.bezierCurveTo(S * 0.32, S * 0.7, S * 0.68, S * 0.8, S, S * 0.73);
    x.lineTo(S, S);
    x.lineTo(0, S);
    x.closePath();
    x.fill();
    x.fillStyle = '#e9d5a7';
    x.beginPath();
    x.moveTo(S * 0.56, S);
    x.bezierCurveTo(S * 0.52, S * 0.9, S * 0.6, S * 0.84, S * 0.55, S * 0.78);
    x.lineTo(S * 0.64, S * 0.78);
    x.bezierCurveTo(S * 0.68, S * 0.86, S * 0.62, S * 0.92, S * 0.66, S);
    x.closePath();
    x.fill();
    const hx = S * 0.3, hy = S * 0.64, hw = S * 0.28, hh = S * 0.2;
    x.fillStyle = '#b25a3e';
    x.beginPath();
    x.moveTo(hx - hw * 0.1, hy - hh * 0.05);
    x.lineTo(hx + hw * 0.5, hy - hh * 0.62);
    x.lineTo(hx + hw * 1.1, hy - hh * 0.05);
    x.closePath();
    x.fill();
    x.fillStyle = '#fff4de';
    x.fillRect(hx, hy - hh * 0.05, hw, hh * 0.9);
    x.fillStyle = '#7a4a2b';
    x.fillRect(hx + hw * 0.4, hy + hh * 0.42, hw * 0.2, hh * 0.45);
    x.fillStyle = '#ffe28a';
    x.fillRect(hx + hw * 0.1, hy + hh * 0.12, hw * 0.18, hh * 0.22);
    x.fillRect(hx + hw * 0.72, hy + hh * 0.12, hw * 0.18, hh * 0.22);
    x.strokeStyle = '#c9a06a';
    x.lineWidth = S * 0.005;
    x.strokeRect(hx + hw * 0.1, hy + hh * 0.12, hw * 0.18, hh * 0.22);
    x.strokeRect(hx + hw * 0.72, hy + hh * 0.12, hw * 0.18, hh * 0.22);
    x.fillStyle = '#c97b5a';
    x.fillRect(hx + hw * 0.72, hy - hh * 0.5, hw * 0.12, hh * 0.28);
    for (let i = 0; i < 4; i++) {
      x.fillStyle = 'rgba(255,255,255,' + (0.3 - i * 0.06).toFixed(2) + ')';
      x.beginPath();
      x.arc(hx + hw * 0.78 + i * S * 0.012, hy - hh * 0.56 - i * S * 0.028, S * (0.012 + i * 0.008), 0, 6.2832);
      x.fill();
    }
    x.strokeStyle = '#f3e6c8';
    x.lineWidth = S * 0.008;
    for (let i = 0; i < 16; i++) {
      const fx = S * (0.02 + i * 0.063);
      x.beginPath();
      x.moveTo(fx, S * 0.94);
      x.lineTo(fx, S * 0.86);
      x.stroke();
    }
    x.beginPath();
    x.moveTo(0, S * 0.87);
    x.lineTo(S, S * 0.87);
    x.moveTo(0, S * 0.92);
    x.lineTo(S, S * 0.92);
    x.stroke();
    for (let i = 0; i < 3; i++) {
      const tx = S * (0.08 + i * 0.38), ty = S * 0.7;
      x.fillStyle = '#7a4a2b';
      x.fillRect(tx - S * 0.008, ty, S * 0.016, S * 0.16);
      x.fillStyle = ['#4e9b52', '#5fae57', '#3f8f4b'][i];
      x.beginPath();
      x.arc(tx, ty - S * 0.03, S * 0.065, 0, 6.2832);
      x.arc(tx - S * 0.04, ty + S * 0.01, S * 0.045, 0, 6.2832);
      x.arc(tx + S * 0.04, ty + S * 0.01, S * 0.045, 0, 6.2832);
      x.fill();
    }
    const fp = ['#ff8fb3', '#ffd166', '#ffffff', '#b78cff'];
    for (let i = 0; i < 22; i++) {
      pzFlower(x, rnd() * S, S * (0.9 + rnd() * 0.09), S * (0.008 + rnd() * 0.009), fp[Math.floor(rnd() * 4)], '#ffcf5c');
    }
  },

  function (x, S, rnd) {
    const g = x.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#ffd3e6');
    g.addColorStop(0.38, '#d9c8ff');
    g.addColorStop(0.68, '#a9c8ff');
    g.addColorStop(1, '#ffe9c8');
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);
    pzSoft(x, S * 0.5, S * 0.72, S * 0.5, 'rgba(255,235,190,0.55)');
    pzSoft(x, S * 0.2, S * 0.24, S * 0.3, 'rgba(255,255,255,0.5)');
    pzCloud(x, S * 0.18, S * 0.62, S * 0.46, '#ffffff', 0.9);
    pzCloud(x, S * 0.82, S * 0.56, S * 0.42, '#fff3fb', 0.85);
    pzCloud(x, S * 0.5, S * 0.8, S * 0.52, '#ffffff', 0.9);
    pzCloud(x, S * 0.36, S * 0.36, S * 0.34, '#ffe6f2', 0.7);
    pzCloud(x, S * 0.74, S * 0.28, S * 0.28, '#ffffff', 0.55);
    pzSoft(x, S * 0.72, S * 0.14, S * 0.16, 'rgba(255,255,240,0.85)');
    x.fillStyle = '#fffbe8';
    x.beginPath();
    x.arc(S * 0.72, S * 0.14, S * 0.052, 0, 6.2832);
    x.fill();
    for (let i = 0; i < 22; i++) pzStar4(x, rnd() * S, rnd() * S * 0.7, S * (0.004 + rnd() * 0.011), '#ffffff', 0.55 + rnd() * 0.4);
    x.strokeStyle = 'rgba(90,70,130,0.5)';
    x.lineWidth = S * 0.004;
    for (let i = 0; i < 4; i++) {
      const bx = S * (0.36 + i * 0.07), by = S * (0.42 + i * 0.035);
      x.beginPath();
      x.moveTo(bx - S * 0.016, by);
      x.quadraticCurveTo(bx - S * 0.006, by - S * 0.013, bx, by);
      x.quadraticCurveTo(bx + S * 0.007, by - S * 0.013, bx + S * 0.018, by);
      x.stroke();
    }
  },

  function (x, S, rnd) {
    const bg = x.createRadialGradient(S * 0.5, S * 0.5, S * 0.04, S * 0.5, S * 0.5, S * 0.75);
    bg.addColorStop(0, '#1b2a5e');
    bg.addColorStop(0.6, '#0b1230');
    bg.addColorStop(1, '#04050f');
    x.fillStyle = bg;
    x.fillRect(0, 0, S, S);
    const cx = S * 0.5, cy = S * 0.5;
    const gold = '#e9c46a', teal = '#5fd3c4', pink = '#f28ab2', cream = '#f6eedb';
    x.save();
    x.translate(cx, cy);
    x.globalAlpha = 0.5;
    x.strokeStyle = gold;
    x.lineWidth = S * 0.004;
    for (let ring = 1; ring <= 4; ring++) {
      x.beginPath();
      x.arc(0, 0, S * 0.08 * ring, 0, 6.2832);
      x.stroke();
    }
    x.globalAlpha = 1;
    const ringDefs = [
      [0.34, 16, S * 0.055, S * 0.016, teal],
      [0.27, 12, S * 0.05, S * 0.017, gold],
      [0.2, 10, S * 0.042, S * 0.015, pink],
      [0.13, 8, S * 0.032, S * 0.013, cream]
    ];
    for (let rd = 0; rd < ringDefs.length; rd++) {
      const rr = S * ringDefs[rd][0], cnt = ringDefs[rd][1], ph = ringDefs[rd][2], pw = ringDefs[rd][3];
      for (let i = 0; i < cnt; i++) {
        const a = (i / cnt) * 6.2832 + (rd % 2 ? 0.2 : 0);
        x.save();
        x.rotate(a);
        x.fillStyle = ringDefs[rd][4];
        x.globalAlpha = rd % 2 ? 0.72 : 0.9;
        x.beginPath();
        x.ellipse(0, -rr, pw, ph, 0, 0, 6.2832);
        x.fill();
        x.restore();
      }
    }
    x.globalAlpha = 1;
    for (let i = 0; i < 24; i++) {
      const a = i / 24 * 6.2832;
      x.fillStyle = i % 2 ? gold : teal;
      x.beginPath();
      x.arc(Math.cos(a) * S * 0.41, Math.sin(a) * S * 0.41, S * 0.008, 0, 6.2832);
      x.fill();
    }
    for (let i = 0; i < 12; i++) {
      x.save();
      x.rotate(i / 12 * 6.2832);
      x.fillStyle = i % 3 === 0 ? pink : (i % 3 === 1 ? gold : teal);
      x.globalAlpha = 0.9;
      x.beginPath();
      x.moveTo(0, -S * 0.012);
      x.quadraticCurveTo(S * 0.05, -S * 0.04, 0, -S * 0.075);
      x.quadraticCurveTo(-S * 0.05, -S * 0.04, 0, -S * 0.012);
      x.fill();
      x.restore();
    }
    x.globalAlpha = 1;
    x.fillStyle = cream;
    x.beginPath();
    x.arc(0, 0, S * 0.028, 0, 6.2832);
    x.fill();
    x.fillStyle = gold;
    x.beginPath();
    x.arc(0, 0, S * 0.015, 0, 6.2832);
    x.fill();
    x.restore();
    for (let i = 0; i < 20; i++) pzStar4(x, rnd() * S, rnd() * S, S * (0.002 + rnd() * 0.005), '#ffffff', 0.35 + rnd() * 0.4);
  }
];
  function pzArt(id, size) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    const n = PZ_PAINTERS.length;
    const k = ((id % n) + n) % n;
    PZ_PAINTERS[k](x, size, pzRng(1000 + k * 7919));
    return c;
  }

  function pzThumbUrl(id) {
    if (pzThumbCache[id]) return pzThumbCache[id];
    const c = pzArt(id, 170);
    let url = '';
    try { url = c.toDataURL('image/jpeg', 0.8); } catch (e) { url = ''; }
    pzThumbCache[id] = url;
    return url;
  }

  function pzBuildEdges(seed, cols, rows) {
    const rnd = pzRng(((seed >>> 0) + 991) >>> 0);
    const V = [], H = [];
    for (let r = 0; r < rows; r++) {
      V[r] = [];
      for (let c = 0; c <= cols; c++) V[r][c] = (c === 0 || c === cols) ? 0 : (rnd() < 0.5 ? -1 : 1);
    }
    for (let r = 0; r <= rows; r++) {
      H[r] = [];
      for (let c = 0; c < cols; c++) H[r][c] = (r === 0 || r === rows) ? 0 : (rnd() < 0.5 ? -1 : 1);
    }
    return { V: V, H: H };
  }

  function pzBumpLocal(ctx, L, s) {
    if (!s) { ctx.lineTo(L, 0); return; }
    const d = s > 0 ? -1 : 1;
    const t = L * 0.17;
    ctx.lineTo(L * 0.36, 0);
    ctx.bezierCurveTo(L * 0.44, d * t * 0.06, L * 0.4, d * t * 0.56, L * 0.45, d * t * 0.7);
    ctx.bezierCurveTo(L * 0.3, d * t * 1.34, L * 0.7, d * t * 1.34, L * 0.55, d * t * 0.7);
    ctx.bezierCurveTo(L * 0.6, d * t * 0.56, L * 0.56, d * t * 0.06, L * 0.64, 0);
    ctx.lineTo(L, 0);
  }

  function pzBumpEdge(ctx, x0, y0, x1, y1, s) {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    ctx.save();
    ctx.translate(x0, y0);
    ctx.rotate(Math.atan2(dy, dx));
    pzBumpLocal(ctx, len, s);
    ctx.restore();
  }

  function pzPiecePath(ctx, cell, c, r, E) {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    pzBumpEdge(ctx, 0, 0, cell, 0, -E.H[r][c]);
    pzBumpEdge(ctx, cell, 0, cell, cell, E.V[r][c + 1]);
    pzBumpEdge(ctx, cell, cell, 0, cell, E.H[r + 1][c]);
    pzBumpEdge(ctx, 0, cell, 0, 0, -E.V[r][c]);
    ctx.closePath();
  }

  function pzLayout() {
    const L = gamesLocal;
    const cw = Math.max(200, (L && L.cw) || 360);
    const ch = Math.max(260, (L && L.ch) || 600);
    const cols = (L && L.pzCols) || PZ_CLASSIC.cols;
    const rows = (L && L.pzRows) || PZ_CLASSIC.rows;
    const aspect = cols / rows;
    const pad = 10;
    const trayH = Math.max(112, Math.min(ch * 0.31, 208));
    const pagerH = 32;
    const gridH = Math.max(80, trayH - pagerH - 14);
    /* Leave 26px under the board for the shared two-colour progress bar. */
    const availH = ch - trayH - pad * 2.4 - 26;
    const boardW = Math.max(120, Math.min(cw - pad * 2, availH * aspect));
    const boardH = boardW / aspect;
    const cell = boardW / cols;
    let tw = Math.min((cw - 24) / PZ_COLS, gridH / PZ_ROWS);
    tw = Math.max(24, tw);
    const trayY = ch - trayH;
    const tx0 = (cw - tw * PZ_COLS) / 2;
    const ty0 = trayY + 8;
    const pagerY = ch - pagerH + 1;
    const bx = (cw - boardW) / 2;
    const by = pad + Math.max(0, (availH - boardH) / 2);
    return {
      cw: cw, ch: ch, boardW: boardW, boardH: boardH, aspect: aspect,
      cell: cell, bx: bx, by: by,
      tw: tw, tx0: tx0, ty0: ty0, trayY: trayY, trayH: trayH, pagerH: pagerH,
      pagerY: pagerY, gridH: gridH,
      prev: { x: 6, y: pagerY - 3, w: 40, h: 30 },
      next: { x: cw - 46, y: pagerY - 3, w: 40, h: 30 }
    };
  }

  /* Crop the square painted artwork to the board's 4:3 window (cover, not
     stretch) so the picture keeps its real proportions. */
  function pzDrawArt(g, L, w, h) {
    const img = L && L.pzImg;
    if (!img) return;
    const sw = img.width || 720, sh = img.height || 720;
    let cw = sw, ch = sw * h / w;
    if (ch > sh) { ch = sh; cw = sh * w / h; }
    const sx = (sw - cw) / 2, sy = (sh - ch) / 2;
    g.drawImage(img, sx, sy, cw, ch, 0, 0, w, h);
  }

  function pzShuffle(seed, art, total) {
    const rnd = pzRng((((seed >>> 0) * 2246822519) + (art + 1) * 3266489917) >>> 0);
    const arr = [];
    for (let i = 0; i < total; i++) arr.push(i);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function pzBuildPieces(L, m) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cell = m.cell;
    const cols = L.pzCols || PZ_CLASSIC.cols;
    const total = L.pzTotal || (cols * (L.pzRows || PZ_CLASSIC.rows));
    const padPx = Math.max(2, cell * 0.3);
    const side = Math.max(2, Math.ceil((cell + padPx * 2) * dpr));
    L.pzPad = padPx;
    L.pzCellPx = cell;
    L.pzPieces = new Array(total);
    for (let p = 0; p < total; p++) {
      const col = p % cols, row = (p / cols) | 0;
      const cv = document.createElement('canvas');
      cv.width = cv.height = side;
      const g = cv.getContext('2d');
      g.scale(dpr, dpr);
      g.translate(padPx, padPx);
      g.beginPath();
      pzPiecePath(g, cell, col, row, L.pzEdges);
      g.save();
      g.clip();
      g.translate(-col * cell, -row * cell);
      pzDrawArt(g, L, m.boardW, m.boardH);
      g.restore();
      g.beginPath();
      pzPiecePath(g, cell, col, row, L.pzEdges);
      g.strokeStyle = 'rgba(255,255,255,0.12)';
      g.lineWidth = 0.7;
      g.stroke();
      g.save();
      g.beginPath();
      pzPiecePath(g, cell, col, row, L.pzEdges);
      g.clip();
      g.translate(0.45, 0.55);
      g.beginPath();
      pzPiecePath(g, cell, col, row, L.pzEdges);
      g.strokeStyle = 'rgba(0,0,0,0.12)';
      g.lineWidth = 1;
      g.stroke();
      g.restore();
      L.pzPieces[p] = cv;
    }
    L.pzBoardDirty = true;
  }

  function pzInvalidateBoard() {
    const L = gamesLocal;
    if (L) L.pzBoardDirty = true;
  }

  function pzRenderBoard(L, m) {
    const padPx = L.pzPad || 0;
    const w = m.boardW + padPx * 2;
    const h = m.boardH + padPx * 2;
    const cols = L.pzCols || PZ_CLASSIC.cols;
    const rows = L.pzRows || PZ_CLASSIC.rows;
    const total = L.pzTotal || (cols * rows);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let cv = L.pzBoardCache;
    if (!cv) { cv = document.createElement('canvas'); L.pzBoardCache = cv; }
    const bw = Math.max(2, Math.ceil(w * dpr));
    const bh = Math.max(2, Math.ceil(h * dpr));
    if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.45)';
    g.shadowBlur = 14;
    g.shadowOffsetY = 6;
    roundRect(g, padPx, padPx, m.boardW, m.boardH, 14);
    g.fillStyle = 'rgba(12,9,22,0.6)';
    g.fill();
    g.restore();
    g.save();
    roundRect(g, padPx, padPx, m.boardW, m.boardH, 14);
    g.clip();
    g.save();
    g.translate(padPx, padPx);
    pzDrawArt(g, L, m.boardW, m.boardH);
    g.restore();
    g.fillStyle = 'rgba(12,9,22,0.82)';
    g.fillRect(padPx, padPx, m.boardW, m.boardH);
    g.strokeStyle = 'rgba(255,255,255,0.09)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < cols; i++) {
      const o = padPx + i * m.cell;
      g.moveTo(o, padPx);
      g.lineTo(o, padPx + m.boardH);
    }
    for (let i = 1; i < rows; i++) {
      const o = padPx + i * m.cell;
      g.moveTo(padPx, o);
      g.lineTo(padPx + m.boardW, o);
    }
    g.stroke();
    for (let p = 0; p < total; p++) {
      if (!L.pzPlaced[p]) continue;
      const pc = L.pzPieces && L.pzPieces[p];
      if (!pc) continue;
      const col = p % cols, row = (p / cols) | 0;
      g.drawImage(pc, padPx + col * m.cell - padPx - 0.6, padPx + row * m.cell - padPx - 0.6, m.cell + padPx * 2 + 1.2, m.cell + padPx * 2 + 1.2);
    }
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.16)';
    g.lineWidth = 1.5;
    roundRect(g, padPx, padPx, m.boardW, m.boardH, 14);
    g.stroke();
    L.pzBoardDirty = false;
  }

  function pzPieceAt(sx, sy, m) {
    const L = gamesLocal;
    if (!L || !L.pzOrder) return -1;
    const start = (L.pzPage | 0) * PZ_PER_PAGE;
    const end = Math.min(L.pzOrder.length, start + PZ_PER_PAGE);
    for (let k = start; k < end; k++) {
      const p = L.pzOrder[k];
      if (p == null || L.pzPlaced[p]) continue;
      const slot = k - start;
      const x = m.tx0 + (slot % PZ_COLS) * m.tw;
      const y = m.ty0 + Math.floor(slot / PZ_COLS) * m.tw;
      if (sx >= x - m.tw * 0.1 && sx <= x + m.tw * 1.1 && sy >= y - m.tw * 0.1 && sy <= y + m.tw * 1.1) return p;
    }
    return -1;
  }

  function pzSlotOf(L, p) {
    const start = (L.pzPage | 0) * PZ_PER_PAGE;
    const end = Math.min(L.pzTotal || 0, start + PZ_PER_PAGE);
    for (let k = start; k < end; k++) if (L.pzOrder && L.pzOrder[k] === p) return k - start;
    return 0;
  }

  function pzDown(sx, sy) {
    const L = gamesLocal;
    if (!L || L.over || L.pzDrag || L.pzReturn) return;
    const m = pzLayout();
    if (sy >= m.pagerY - 6) {
      if (sx >= m.prev.x && sx <= m.prev.x + m.prev.w) { pzSetPage(-1); return; }
      if (sx >= m.next.x && sx <= m.next.x + m.next.w) { pzSetPage(1); return; }
    }
    const p = pzPieceAt(sx, sy, m);
    if (p < 0) return;
    const slot = pzSlotOf(L, p);
    const cx = m.tx0 + (slot % PZ_COLS) * m.tw + m.tw / 2;
    const cy = m.ty0 + Math.floor(slot / PZ_COLS) * m.tw + m.tw / 2;
    const lift = m.cell * 0.30;
    L.pzReturn = null;
    L.pzDrag = {
      p: p, slot: slot,
      x: cx, y: cy - lift, tx: cx, ty: cy - lift,
      ox: cx - sx, oy: cy - lift - sy,
      vx: 0, vy: 0, t: 0
    };
    L.pzDirty = true;
    gameSound(520, 0.04, 'sine', 0.05);
  }

  function pzMove(sx, sy) {
    const L = gamesLocal;
    if (!L || !L.pzDrag) return;
    L.pzDrag.tx = sx + L.pzDrag.ox;
    L.pzDrag.ty = sy + L.pzDrag.oy;
    L.pzDirty = true;
  }

  function pzStartReturn(d, snap) {
    const L = gamesLocal;
    const m = pzLayout();
    const cols = L.pzCols || PZ_CLASSIC.cols;
    let x1, y1;
    if (snap) {
      const col = d.p % cols, row = (d.p / cols) | 0;
      x1 = m.bx + col * m.cell + m.cell / 2;
      y1 = m.by + row * m.cell + m.cell / 2;
    } else {
      const slot = d.slot || 0;
      x1 = m.tx0 + (slot % PZ_COLS) * m.tw + m.tw / 2;
      y1 = m.ty0 + Math.floor(slot / PZ_COLS) * m.tw + m.tw / 2;
    }
    L.pzReturn = {
      p: d.p, x: d.x, y: d.y, x0: d.x, y0: d.y, x1: x1, y1: y1,
      t: 0, dur: snap ? 0.18 : 0.30, snap: !!snap
    };
    L.pzDirty = true;
  }

  function pzUp(sx, sy) {
    const L = gamesLocal;
    if (!L || !L.pzDrag) return;
    const d = L.pzDrag;
    L.pzDrag = null;
    L.pzDirty = true;
    if (L.over || L.pzPlaced[d.p]) return;
    const m = pzLayout();
    const cols = L.pzCols || PZ_CLASSIC.cols;
    const rows = L.pzRows || PZ_CLASSIC.rows;
    const col = Math.floor((d.tx - m.bx) / m.cell);
    const row = Math.floor((d.ty - m.by) / m.cell);
    if (row >= 0 && col >= 0 && col < cols && row < rows && row * cols + col === d.p) {
      pzPlace(d.p);
      return;
    }
    /* Magnetic snap: a drop close enough to the right slot is forgiven and
       pulled in. It also makes touch play feel physical instead of fussy. */
    const cc = d.p % cols, cr = (d.p / cols) | 0;
    const cx = m.bx + cc * m.cell + m.cell / 2;
    const cy = m.by + cr * m.cell + m.cell / 2;
    if (Math.hypot(d.tx - cx, d.ty - cy) < m.cell * 0.78) {
      pzStartReturn(d, true);
      gameSound(690, 0.05, 'sine', 0.05);
      return;
    }
    pzStartReturn(d, false);
    gameSound(200, 0.06, 'sine', 0.05);
  }

  function pzPlace(p) {
    const L = gamesLocal;
    if (!L || L.over || L.pzPlaced[p]) return;
    const now = performance.now();
    L.pzPlaced[p] = myName;
    L.pzCount = (L.pzCount | 0) + 1;
    L.pzDone[myName] = (L.pzDone[myName] || 0) + 1;
    L.pzMine = (L.pzMine | 0) + 1;
    L.pzBurst = { p: p, kind: 'place', t: 0, dur: 0.66, seed: Math.random() * 6.283 };
    pzInvalidateBoard();
    L.pzDirty = true;
    try { db.ref('games/live/pz/pl/' + p).set(myName); } catch (e) {}
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
    gameSound(560 + Math.min(30, L.pzCount * 8), 0.07, 'triangle', 0.08);
    updateScore();
    pzAutoPage();
    pzArmFinish(L);
  }

  function pzArmFinish(L) {
    if (!L || L.pzEnding || L.pzEnded) return;
    if ((L.pzCount | 0) < (L.pzTotal | 0)) return;
    L.pzEnding = true;
    L.pzDoneFx = { t: 0, dur: 2.0 };
    L.pzFinishAt = performance.now() + 1750;
    L.pzDirty = true;
    gameSound(660, 0.14, 'triangle', 0.1);
    setTimeout(() => gameSound(880, 0.16, 'triangle', 0.1), 160);
  }

  function pzFinishIfDue() {
    const L = gamesLocal;
    if (!L || L.pzEnded || !L.pzFinishAt) return;
    if (performance.now() >= L.pzFinishAt) pzFinish();
  }

  function pzFinish() {
    const L = gamesLocal;
    if (!L || L.pzEnded) return;
    L.pzEnded = true;
    try { db.ref('games/live').update({ state: 'ended', winner: '' }); } catch (e) {}
    showOver('');
  }

  function pzApplyRemote(L, pz) {
    const pl = (pz && pz.pl) || {};
    const total = L.pzTotal || 0;
    let changed = false, lastNew = -1;
    for (const k in pl) {
      const i = Number(k);
      if (i >= 0 && i < total && pl[k] && !L.pzPlaced[i]) {
        L.pzPlaced[i] = pl[k];
        changed = true;
        if (pl[k] !== myName) lastNew = i;
      }
    }
    if (!changed) return;
    L.pzDone = {};
    let count = 0;
    for (const k in L.pzPlaced) {
      const nm = L.pzPlaced[k];
      if (nm) { L.pzDone[nm] = (L.pzDone[nm] || 0) + 1; count++; }
    }
    L.pzCount = count;
    L.pzMine = L.pzDone[myName] || 0;
    pzInvalidateBoard();
    L.pzDirty = true;
    /* A remote piece lands with a cool ring + sparks so both players feel
       the same placement, but only one burst per batch keeps it light. */
    if (lastNew >= 0) {
      L.pzBurst = { p: lastNew, kind: 'remote', t: 0, dur: 0.9, seed: Math.random() * 6.283 };
      gameSound(430, 0.05, 'sine', 0.045);
    }
    if (!L.pzEnded) pzAutoPage();
    updateScore();
    pzArmFinish(L);
  }

  function pzAutoPage() {
    const L = gamesLocal;
    if (!L || !L.pzOrder) return;
    const total = L.pzTotal || L.pzOrder.length || 0;
    const pages = Math.max(1, Math.ceil(total / PZ_PER_PAGE));
    const cur = L.pzPage | 0;
    const has = function (pg) {
      for (let k = pg * PZ_PER_PAGE; k < Math.min(total, (pg + 1) * PZ_PER_PAGE); k++) {
        const p = L.pzOrder[k];
        if (p != null && !L.pzPlaced[p]) return true;
      }
      return false;
    };
    if (has(cur)) return;
    for (let d = 1; d <= pages; d++) {
      const pg = (cur + d) % pages;
      if (has(pg)) {
        L.pzPageAnim = { t: 0, dur: 0.22, dir: d };
        L.pzPage = pg;
        L.pzDirty = true;
        return;
      }
    }
  }

  function pzSetPage(d) {
    const L = gamesLocal;
    if (!L) return;
    const total = L.pzTotal || 0;
    const pages = Math.max(1, Math.ceil(total / PZ_PER_PAGE));
    const np = Math.max(0, Math.min(pages - 1, (L.pzPage | 0) + d));
    if (np === (L.pzPage | 0)) return;
    L.pzPage = np;
    L.pzPageAnim = { t: 0, dur: 0.20, dir: d };
    L.pzDirty = true;
    gameSound(520, 0.03, 'sine', 0.04);
  }

  function initPuzzle(g) {
    const L = gamesLocal;
    if (!L) return;
    const pz = (g && g.pz) || {};
    const art = ((Number(pz.art) || 0) % PZ_ART_NAMES.length + PZ_ART_NAMES.length) % PZ_ART_NAMES.length;
    const seed = Number(pz.seed) || 1234;
    const diff = pzDiffFor(pz);
    L.pzDiff = diff.id;
    L.pzCols = diff.cols;
    L.pzRows = diff.rows;
    L.pzTotal = diff.cols * diff.rows;
    L.pzArt = art;
    L.pzSeed = seed;
    L.pzImg = pzArt(art, 720);
    L.pzEdges = pzBuildEdges(seed, diff.cols, diff.rows);
    L.pzOrder = pzShuffle(seed, art, L.pzTotal);
    L.pzPlaced = {};
    L.pzDone = {};
    L.pzCount = 0;
    L.pzMine = 0;
    L.pzPage = 0;
    L.pzDrag = null;
    L.pzReturn = null;
    L.pzBurst = null;
    L.pzDoneFx = null;
    L.pzPageAnim = null;
    L.pzEnding = false;
    L.pzFinishAt = 0;
    L.pzEnded = false;
    L.pzPieces = null;
    L.pzCellPx = 0;
    L.pzBoardCache = null;
    L.pzBoardDirty = true;
    L.pzDirty = true;
    L.pzFlash = null;
    L.over = false;
    const pl = pz.pl || {};
    for (const k in pl) {
      const i = Number(k);
      if (i >= 0 && i < L.pzTotal && pl[k]) L.pzPlaced[i] = pl[k];
    }
    let count = 0;
    for (const k in L.pzPlaced) {
      const nm = L.pzPlaced[k];
      if (nm) { L.pzDone[nm] = (L.pzDone[nm] || 0) + 1; count++; }
    }
    L.pzCount = count;
    L.pzMine = L.pzDone[myName] || 0;
    const o = $('gsOverlay');
    if (o) { o.classList.remove('show'); o.innerHTML = ''; }
    const hint = $('gsHint');
    if (hint) hint.textContent = 'اسحبوا القطع معاً — ' + diff.label + ' ' + L.pzTotal + ' قطعة';
    pzAutoPage();
  }

  function pzDrawTray(ctx, m) {
    const L = gamesLocal;
    ctx.save();
    roundRect(ctx, 6, m.trayY, m.cw - 12, m.trayH - 4, 18);
    ctx.fillStyle = 'rgba(255,255,255,0.055)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.085)';
    ctx.lineWidth = 1;
    ctx.stroke();
    const total = L.pzTotal || 0;
    const start = (L.pzPage | 0) * PZ_PER_PAGE;
    const k = L.pzCellPx ? (m.tw / L.pzCellPx) : 1;
    const padT = (L.pzPad || 0) * k;
    const pa = L.pzPageAnim;
    let slide = 0;
    if (pa) {
      const q = Math.min(1, pa.t / pa.dur);
      const e = 1 - Math.pow(1 - q, 3);
      slide = pa.dir * (1 - e) * m.cw * 0.38;
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(6, m.trayY + 2, m.cw - 12, m.gridH + 10);
    ctx.clip();
    ctx.translate(slide, 0);
    for (let i = 0; i < PZ_PER_PAGE; i++) {
      const idx = start + i;
      if (idx >= total) break;
      const p = L.pzOrder[idx];
      if (p == null || L.pzPlaced[p]) continue;
      if (L.pzDrag && L.pzDrag.p === p) continue;
      const x = m.tx0 + (i % PZ_COLS) * m.tw;
      const y = m.ty0 + Math.floor(i / PZ_COLS) * m.tw;
      const pc = L.pzPieces && L.pzPieces[p];
      if (!pc) continue;
      ctx.drawImage(pc, x - padT - 0.35, y - padT - 0.35, m.tw + padT * 2 + 0.7, m.tw + padT * 2 + 0.7);
    }
    ctx.restore();
    const pages = Math.max(1, Math.ceil(total / PZ_PER_PAGE));
    const pg = (L.pzPage | 0) + 1;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 13px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.fillText('صفحة ' + pg + ' من ' + pages, m.cw * 0.68, m.pagerY + 15);
    ctx.font = '500 11.5px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillText('متبقي ' + Math.max(0, total - (L.pzCount | 0)), m.cw * 0.3, m.pagerY + 15);
    const drawArrow = function (r, dir, on) {
      ctx.globalAlpha = on ? 0.9 : 0.25;
      ctx.fillStyle = 'rgba(255,255,255,0.1)';
      roundRect(ctx, r.x, r.y, r.w, r.h, 11);
      ctx.fill();
      const cx = r.x + r.w / 2 + dir * 1.5;
      const cy = r.y + r.h / 2;
      ctx.beginPath();
      ctx.moveTo(cx - dir * 3.2, cy - 5.2);
      ctx.lineTo(cx + dir * 3.2, cy);
      ctx.lineTo(cx - dir * 3.2, cy + 5.2);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    drawArrow(m.prev, -1, (L.pzPage | 0) > 0);
    drawArrow(m.next, 1, (L.pzPage | 0) < pages - 1);
    ctx.restore();
  }

  function pzDrawDrag(ctx, m) {
    const L = gamesLocal;
    const d = L.pzDrag;
    if (!d) return;
    const pc = L.pzPieces && L.pzPieces[d.p];
    if (!pc) return;
    const cols = L.pzCols || PZ_CLASSIC.cols;
    const rows = L.pzRows || PZ_CLASSIC.rows;
    const s = m.cell * 1.10;
    const k = L.pzCellPx ? (s / L.pzCellPx) : 1;
    const padD = (L.pzPad || 0) * k;
    const col = Math.floor((d.x - m.bx) / m.cell);
    const row = Math.floor((d.y - m.by) / m.cell);
    const over = col >= 0 && row >= 0 && col < cols && row < rows && row * cols + col === d.p;
    const cc = d.p % cols, cr = (d.p / cols) | 0;
    const cx = m.bx + cc * m.cell + m.cell / 2;
    const cy = m.by + cr * m.cell + m.cell / 2;
    const near = !over && Math.hypot(d.x - cx, d.y - cy) < m.cell * 0.78;
    if (over || near) {
      ctx.save();
      ctx.strokeStyle = over ? 'rgba(120,255,170,0.95)' : 'rgba(255,209,102,0.8)';
      ctx.lineWidth = over ? 3 : 2;
      if (!over) ctx.setLineDash([5, 5]);
      roundRect(ctx, m.bx + cc * m.cell + 3, m.by + cr * m.cell + 3, m.cell - 6, m.cell - 6, 9);
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(d.x, d.y);
    ctx.rotate(d.tilt || 0);
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 10;
    ctx.drawImage(pc, -s / 2 - padD, -s / 2 - padD, s + padD * 2, s + padD * 2);
    ctx.restore();
  }

  function pzEaseOutCubic(p) { return 1 - Math.pow(1 - p, 3); }
  function pzEaseInOutCubic(p) { return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; }
  function pzEaseOutBack(p) {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  }

  function tickPuzzle(dt) {
    const L = gamesLocal;
    if (!L) return;
    const d = Math.max(0.001, Math.min(0.05, dt || 0.016));
    let anim = false;
    if (L.pzDrag) {
      /* Critically-damped spring: the piece trails the finger a few pixels
         and tilts with its own velocity, which reads as real weight. */
      const g = L.pzDrag, k = 34, damp = 11;
      g.vx += ((g.tx - g.x) * k - g.vx * damp) * d;
      g.vy += ((g.ty - g.y) * k - g.vy * damp) * d;
      g.x += g.vx * d;
      g.y += g.vy * d;
      g.tilt = Math.max(-0.16, Math.min(0.16, g.vx * 0.00075));
      anim = true;
    }
    if (L.pzReturn) {
      const r = L.pzReturn;
      r.t += d;
      const p = Math.min(1, r.t / r.dur);
      const e = r.snap ? pzEaseOutBack(p) : pzEaseInOutCubic(p);
      r.x = r.x0 + (r.x1 - r.x0) * e;
      r.y = r.y0 + (r.y1 - r.y0) * e;
      if (p >= 1) {
        const snap = r.snap, pce = r.p;
        L.pzReturn = null;
        if (snap) pzPlace(pce);
      }
      anim = true;
    }
    if (L.pzBurst) {
      L.pzBurst.t += d;
      if (L.pzBurst.t >= L.pzBurst.dur) L.pzBurst = null;
      anim = true;
    }
    if (L.pzDoneFx) {
      L.pzDoneFx.t += d;
      if (L.pzDoneFx.t >= L.pzDoneFx.dur) L.pzDoneFx = null;
      anim = true;
    }
    if (L.pzPageAnim) {
      L.pzPageAnim.t += d;
      if (L.pzPageAnim.t >= L.pzPageAnim.dur) L.pzPageAnim = null;
      anim = true;
    }
    pzFinishIfDue();
    if (!L.pzDrag && !anim && !L.pzDirty) return;
    drawStage();
    L.pzDirty = false;
  }

  function pzDrawProgress(ctx, m) {
    const L = gamesLocal;
    const total = L.pzTotal || 0;
    if (!total) return;
    const x = m.bx, y = m.by + m.boardH + 9, w = m.boardW, h = 7;
    const mine = Math.min(total, (L.pzDone && L.pzDone[myName]) || 0);
    const opp = Math.max(0, Math.min(total - mine, (L.pzCount | 0) - mine));
    const mw = w * mine / total;
    const ow = w * opp / total;
    ctx.save();
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fill();
    ctx.save();
    roundRect(ctx, x, y, w, h, h / 2);
    ctx.clip();
    if (mw) { ctx.fillStyle = '#ffd166'; ctx.fillRect(x, y, mw, h); }
    if (ow) { ctx.fillStyle = '#8f7cff'; ctx.fillRect(x + mw, y, ow, h); }
    ctx.restore();
    ctx.textBaseline = 'middle';
    ctx.font = '600 10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255,209,102,0.9)';
    ctx.fillText('أنت ' + mine, x, y + h + 10);
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fillText((L.pzCount | 0) + ' / ' + total, x + w / 2, y + h + 10);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(143,124,255,0.9)';
    ctx.fillText((L.pzOppName || L.oppName || 'الخصم') + ' ' + opp, x + w, y + h + 10);
    ctx.restore();
  }

  function pzDrawBurst(ctx, m) {
    const L = gamesLocal;
    const b = L.pzBurst;
    if (!b) return;
    const total = L.pzTotal || 0;
    if (!total) return;
    const p = Math.max(0, Math.min(1, b.t / b.dur));
    const cols = L.pzCols || PZ_CLASSIC.cols;
    const col = b.p % cols, row = (b.p / cols) | 0;
    const cx = m.bx + col * m.cell + m.cell / 2;
    const cy = m.by + row * m.cell + m.cell / 2;
    const col1 = b.kind === 'remote' ? '#8fdcff' : '#ffd166';
    ctx.save();
    ctx.strokeStyle = col1;
    ctx.globalAlpha = (1 - p) * 0.95;
    ctx.lineWidth = 2.6 * (1 - p) + 0.6;
    ctx.beginPath();
    ctx.arc(cx, cy, m.cell * (0.24 + p * 0.9), 0, 6.283);
    ctx.stroke();
    for (let i = 0; i < 10; i++) {
      const a = (b.seed || 0) + i * 2.399;
      const dist = m.cell * (0.12 + p * 1.0);
      const r = Math.max(1, m.cell * 0.055 * (1 - p));
      ctx.globalAlpha = (1 - p) * 0.9;
      ctx.fillStyle = i % 2 ? col1 : '#ffffff';
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * dist, cy + Math.sin(a) * dist, r, 0, 6.283);
      ctx.fill();
    }
    if (b.kind !== 'remote') {
      ctx.globalAlpha = 1 - p;
      ctx.fillStyle = '#ffd166';
      ctx.font = '700 ' + Math.max(11, m.cell * 0.42) + 'px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('+1', cx, cy - m.cell * (0.3 + p * 0.6));
    }
    ctx.restore();
  }

  function pzDrawReturn(ctx, m) {
    const L = gamesLocal;
    const r = L.pzReturn;
    if (!r) return;
    const pc = L.pzPieces && L.pzPieces[r.p];
    if (!pc) return;
    const s = m.cell * 1.05;
    const k = L.pzCellPx ? (s / L.pzCellPx) : 1;
    const padD = (L.pzPad || 0) * k;
    ctx.save();
    if (!r.snap) ctx.globalAlpha = Math.max(0.35, 1 - r.t / r.dur);
    ctx.drawImage(pc, r.x - s / 2 - padD, r.y - s / 2 - padD, s + padD * 2, s + padD * 2);
    ctx.restore();
  }

  function pzDrawConfetti(ctx, m) {
    const L = gamesLocal;
    const fx = L.pzDoneFx;
    if (!fx) return;
    const p = Math.max(0, Math.min(1, fx.t / fx.dur));
    const colors = ['#ffd166', '#8f7cff', '#42d392', '#ff6f91', '#ffffff'];
    ctx.save();
    for (let i = 0; i < 74; i++) {
      const x = ((i * 73.13) % 100) / 100 * m.cw + Math.sin((p * 3 + i) * 1.7) * m.cw * 0.06;
      const y = -14 + p * (m.ch * 0.95) + (i % 7) * 3;
      const size = 4 + (i % 3) * 1.5;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(p * 6 + i);
      ctx.globalAlpha = Math.max(0, 1 - p * 0.88);
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(-size / 2, -size / 2, size, size * 0.62);
      ctx.restore();
    }
    ctx.restore();
  }

  function drawPuzzle(ctx) {
    const L = gamesLocal;
    if (!L) return;
    const m = pzLayout();
    ctx.clearRect(0, 0, L.cw, L.ch);
    if (!L.pzPieces || L.pzPieces.length !== (L.pzTotal || 0) || Math.abs(m.cell - L.pzCellPx) > 0.35) pzBuildPieces(L, m);
    if (L.pzBoardDirty || !L.pzBoardCache) pzRenderBoard(L, m);
    if (L.pzBoardCache) {
      const padPx = L.pzPad || 0;
      ctx.drawImage(L.pzBoardCache, m.bx - padPx, m.by - padPx, m.boardW + padPx * 2, m.boardH + padPx * 2);
    }
    pzDrawProgress(ctx, m);
    pzDrawBurst(ctx, m);
    pzDrawTray(ctx, m);
    pzDrawReturn(ctx, m);
    pzDrawDrag(ctx, m);
    pzDrawConfetti(ctx, m);
  }

  function pzBuildDiffRow() {
    const row = $('pzDiffRow');
    if (!row) return;
    const cur = (gamesLocal && gamesLocal.pzDiff) || 'normal';
    Array.prototype.forEach.call(row.querySelectorAll('button'), function (b) {
      const id = b.getAttribute('data-diff');
      b.classList.toggle('on', id === cur);
      if (b.__pzBound) return;
      b.__pzBound = true;
      b.addEventListener('click', function () {
        if (!gamesLocal || gamesLocal.game !== 'puzzle') return;
        gamesLocal.pzDiff = id;
        pzBuildDiffRow();
        pzPickerNote();
        gameSound(620, 0.05, 'sine', 0.05);
      });
    });
  }

  function pzPickerNote() {
    const el = $('pzPickerNote');
    if (!el) return;
    const diff = pzDiffById(gamesLocal && gamesLocal.pzDiff) || PZ_DIFFS[1];
    el.innerHTML = 'صورة <b>٤:٣</b> — نفس نسبة ألغاز <b>٥٠٠/١٠٠٠</b> القياسية. المستوى: <b>' + diff.label + '</b> <b>' + diff.count + '</b>';
  }

  function pzBuildPicker() {
    pzBuildDiffRow();
    pzPickerNote();
    const grid = $('pzPickerGrid');
    if (!grid) return;
    let html = '';
    for (let i = 0; i < PZ_ART_NAMES.length; i++) {
      const on = gamesLocal && gamesLocal.pzArt === i ? ' on' : '';
      html += '<button type="button" data-art="' + i + '" class="' + on + '"><img src="' + pzThumbUrl(i) + '" alt=""><span>' + PZ_ART_NAMES[i] + '</span></button>';
    }
    grid.innerHTML = html;
    Array.prototype.forEach.call(grid.querySelectorAll('button'), function (b) {
      b.addEventListener('click', function () { pzChooseArt(Number(b.getAttribute('data-art'))); });
    });
  }

  function pzOpenPicker() {
    const L = gamesLocal;
    if (!L || L.game !== 'puzzle') return;
    pzBuildPicker();
    $('pzPicker').classList.add('open');
  }

  function pzChooseArt(id) {
    const L = gamesLocal;
    if (!L || L.game !== 'puzzle') return;
    $('pzPicker').classList.remove('open');
    restartPuzzle(id);
  }

  function restartPuzzle(artId) {
    const L = gamesLocal;
    if (!L) return;
    let art;
    if (typeof artId === 'number' && isFinite(artId)) art = ((artId | 0) % PZ_ART_NAMES.length + PZ_ART_NAMES.length) % PZ_ART_NAMES.length;
    else art = ((L.pzArt | 0) + 1) % PZ_ART_NAMES.length;
    const seed = Math.floor(Math.random() * 900000) + 1000;
    const diffId = (L.pzDiff && L.pzDiff !== 'classic') ? L.pzDiff : 'normal';
    const pz = { art: art, seed: seed, diff: diffId, pl: {}, done: {} };
    const o = $('gsOverlay');
    if (o) { o.classList.remove('show'); o.innerHTML = ''; }
    L.over = false;
    initPuzzle({ host: L.host, guest: L.guest, pz: pz });
    updateScore();
    startGameLoop();
    try { db.ref('games/live').update({ state: 'playing', winner: '', pz: pz }); } catch (e) {}
  }

  function applyLive(g) {
    const L = gamesLocal;
    if (!L) return;
    if (g.state === 'ended') {
      if (L.game === 'tennis' && g.sc) { L.sc[L.host] = g.sc[L.host] || 0; L.sc[L.guest] = g.sc[L.guest] || 0; }
      if (L.game === 'pool') {
        if (g.groups) L.groups = g.groups;
        if (g.score) L.score = g.score;
        if (g.balls) snapBalls(g.balls);
      }
      if (L.game === 'puzzle' && g.pz) { L.pzEnded = true; pzApplyRemote(L, g.pz); }
      updateScore();
      showOver(g.winner);
      return;
    }
    if (g.state === 'playing' && L.over) {
      L.over = false;
      const o = $('gsOverlay');
      o.classList.remove('show');
      o.innerHTML = '';
      if (L.game === 'tennis') initTennis(g);
      else if (L.game === 'puzzle') initPuzzle(g);
      else initPool(g);
      startGameLoop();
    }
    if (L.game === 'tennis') {
      if (g.sc) { L.sc[L.host] = g.sc[L.host] || 0; L.sc[L.guest] = g.sc[L.guest] || 0; }
      /* The wire uses player names; local state uses 'host'/'guest'. Keep the
         authority's fast local state untouched and only mirror it to the guest. */
      if (!L.authority) {
        if (g.server) {
          const sk = tennisSrvKey(g.server);
          if (sk !== L.server) { L.server = sk; tennisHint(); }
        }
      }
      if (g.p && L.targets) {
        const op = g.p[L.oppName];
        if (op && typeof op === 'object') {
          const ox = Math.max(0.05, Math.min(TT.W - 0.05, Number(op.x) || 0.5));
          let oy = Number(op.y) || 0;
          if (L.opp === 'host') oy = Math.max(TT.H / 2 + 0.09, Math.min(TT.H - 0.05, oy));
          else oy = Math.max(0.05, Math.min(TT.H / 2 - 0.09, oy));
          L.targets[L.opp].x = ox;
          L.targets[L.opp].y = oy;
          L.oppVel.vx = Math.max(-4, Math.min(4, Number(op.vx) || 0));
          L.oppVel.vy = Math.max(-4, Math.min(4, Number(op.vy) || 0));
          L.oppAt = performance.now();
        }
      }
      if (!L.authority && g.ball) {
        const nb = g.ball;
        L.netBall = { x: Number(nb.x) || 0.5, y: Number(nb.y) || TT.H / 2, z: Math.max(0, Number(nb.z) || 0) };
        L.netVel = { vx: Number(nb.vx) || 0, vy: Number(nb.vy) || 0, vz: Number(nb.vz) || 0 };
        L.netAt = performance.now();
        if (nb.st && nb.st !== L.status) {
          const prev = L.status;
          L.status = nb.st;
          if (nb.st === 'serve') {
            L.trail = []; L.ball.vx = 0; L.ball.vy = 0;
            if (prev === 'rally') gameSound(290, 0.18, 'sine', 0.08);
          } else if (nb.st === 'rally' && prev === 'serve') {
            gameSound(640, 0.04, 'triangle', 0.05);
          }
          tennisHint();
        }
        if (nb.rl != null) L.rally = Number(nb.rl) || 0;
        if (nb.lh && nb.lh !== L.lastHitter) L.lastHitter = nb.lh;
      }
      if (!L.authority && g.hit && Number(g.hit.at) !== L.seenHitAt) {
        L.seenHitAt = Number(g.hit.at);
        const sm = Number(g.hit.sm) === 1;
        tennisHitFx(Number(g.hit.x) || L.ball.x, Number(g.hit.y) || L.ball.y,
          Number(g.hit.z) || 0, Number(g.hit.pw) || 1, sm);
        gameSound(sm ? 940 : 780, sm ? 0.06 : 0.04, sm ? 'square' : 'triangle', sm ? 0.07 : 0.05);
        if (g.rally != null) L.rally = Number(g.rally) || L.rally;
        L.announce = sm
          ? { text: 'SMASH!', t: performance.now() + 700, big: true }
          : (L.rally >= 6 ? { text: 'RALLY ×' + L.rally, t: performance.now() + 600, big: false } : L.announce);
      }
      if (g.serve && L.authority && tennisSrvKey(g.serve.by) === L.server && Number(g.serve.at) !== L.seenServeAt) {
        L.seenServeAt = Number(g.serve.at) || 0;
        L.serveEarly = true;
      }
    } else if (L.game === 'pool') {
      if (g.groups) L.groups = g.groups;
      if (g.score) L.score = g.score;
      if (g.target) L.target = g.target;
      if (g.break === false) L.isBreak = false;
      if (g.ballInHand !== undefined) L.ballInHand = g.ballInHand || '';
      const turnChanged = !!(g.turn && g.turn !== L.turn);
      if (turnChanged) {
        L.turn = g.turn;
        L.aim = null; L.aiming = false;
        lastAimKey = '';
        if (g.turn === myName && g.balls) snapBalls(g.balls);
        L.aimBase = poolAimBase(L.balls && L.balls[0]);
        L.placeMode = (g.ballInHand === myName);
        poolResetAimUi();
        setPoolHint();
      } else if (g.ballInHand === myName && L.turn === myName && L.status !== 'moving' && !L.placeMode) {
        L.placeMode = true;
        setPoolHint();
      }
      if (g.status) L.status = g.status;
      L.oppAim = (g.turn && g.turn !== myName && g.aim && g.aim.by === g.turn) ? { x: Number(g.aim.x), y: Number(g.aim.y) } : null;
      if (g.turn !== myName && g.balls) L.netBalls = g.balls;
      else if (g.turn === myName) L.netBalls = null;
    } else if (L.game === 'puzzle') {
      if (g.pz) {
        const art = Number(g.pz.art) || 0;
        const seed = Number(g.pz.seed) || 1234;
        const diff = pzDiffFor(g.pz).id;
        if (art !== (L.pzArt | 0) || seed !== (L.pzSeed | 0) || diff !== (L.pzDiff || '')) initPuzzle(g);
        else pzApplyRemote(L, g.pz);
      }
    }
    updateScore();
  }

  function snapBalls(wire) {
    const L = gamesLocal;
    if (!L || !wire) return;
    if (!L.balls || L.balls.length !== wire.length) {
      L.balls = [];
      for (let i = 0; i < wire.length; i++) {
        const nb = wire[i] || {};
        L.balls.push({
          x: Number(nb.x) || 0, y: Number(nb.y) || 0, vx: 0, vy: 0,
          p: Number(nb.p) ? 1 : 0, n: (nb.n == null ? i : Number(nb.n))
        });
      }
      return;
    }
    for (let i = 0; i < L.balls.length; i++) {
      const nb = wire[i];
      if (!nb) continue;
      const a = L.balls[i];
      a.x = Number(nb.x);
      a.y = Number(nb.y);
      a.p = Number(nb.p) ? 1 : 0;
      if (nb.n != null) a.n = Number(nb.n);
      a.vx = 0; a.vy = 0;
    }
  }

  function updateScore() {
    const L = gamesLocal;
    if (!L) return;
    if (L.game === 'tennis') {
      const el = $('gsScore');
      const txt = (L.sc[L.host] || 0) + ' : ' + (L.sc[L.guest] || 0);
      if (el && el.textContent !== txt) el.textContent = txt;
    } else if (L.game === 'puzzle') {
      $('gsScore').textContent = (L.pzCount || 0) + ' / ' + (L.pzTotal || 0);
    } else if (L.game === 'pool') {
      const num = parseInt(L.mode, 10) || 8;
      if (num === 14 && L.score) {
        $('gsScore').textContent = (L.score[L.host] || 0) + ' : ' + (L.score[L.guest] || 0) + ' / ' + (L.target || 20);
      } else if (num === 3) {
        const rem = L.balls ? L.balls.filter((b) => b.n > 0 && !b.p).length : 0;
        $('gsScore').textContent = (3 - rem) + ' / 3';
      } else if (num === 7 || num === 9 || num === 10) {
        const low = lowestBall();
        $('gsScore').textContent = low ? ('الكرة ' + low) : '—';
      } else {
        const g = L.groups || {};
        const myG = g[myName] || '', opG = g[L.oppName] || '';
        if (!myG && !opG) $('gsScore').textContent = 'طاولة مفتوحة';
        else $('gsScore').textContent = groupLeft(myG) + ' : ' + groupLeft(opG);
      }
      poolCtlSync();
    }
  }

  function showOver(winner) {
    const L = gamesLocal;
    if (!L || L.over) return;
    L.over = true;
    stopGameLoop();
    poolCtlSync();
    if (L.game === 'puzzle') {
      const meN = (L.pzDone && L.pzDone[myName]) || 0;
      const opN = (L.pzDone && L.pzDone[L.oppName]) || 0;
      const o = $('gsOverlay');
      const diff = pzDiffById(L.pzDiff);
      o.innerHTML = '<h4>🎉 اكتملت الصورة!</h4><p>ركّبتوها سوا — ' + (L.pzTotal || 0) + ' قطعة' + (diff ? ' (' + diff.label + ')' : '') + '<br>أنت ' + meN + ' • ' + escapeHtml(L.oppName) + ' ' + opN + '</p><div class="gs-actions"><button type="button" id="gsAgain">صورة جديدة</button><button type="button" class="ghost" id="gsExit">خروج</button></div>';
      o.classList.add('show');
      $('gsAgain').onclick = () => restartGame();
      $('gsExit').onclick = () => leaveGame();
      gameSound(660, 0.16, 'triangle', 0.1);
      setTimeout(() => gameSound(880, 0.16, 'triangle', 0.1), 150);
      setTimeout(() => gameSound(1100, 0.24, 'triangle', 0.1), 320);
      return;
    }
    const iWon = winner === myName;
    let line = 'انتهت المباراة';
    if (L.game === 'tennis') line = 'النتيجة ' + (L.sc[L.host] || 0) + ' - ' + (L.sc[L.guest] || 0);
    else if (L.game === 'pool') {
      if (L.mode === '14' && L.score) line = 'النتيجة ' + (L.score[L.host] || 0) + ' - ' + (L.score[L.guest] || 0) + ' (هدف ' + (L.target || 20) + ')';
      else line = winner ? 'أنهى المجموعة' : '';
    }
    else if (L.game === 'puzzle') line = winner ? 'ركّب الصورة كاملةً قبل الطرف الآخر' : '';
    const o = $('gsOverlay');
    o.innerHTML = '<h4>' + (iWon ? 'فزت!' : 'فاز ' + escapeHtml(winner || 'الطرف الآخر')) + '</h4><p>' + line + '</p><div class="gs-actions"><button type="button" id="gsAgain">لعبة جديدة</button><button type="button" class="ghost" id="gsExit">خروج</button></div>';
    o.classList.add('show');
    $('gsAgain').onclick = () => restartGame();
    $('gsExit').onclick = () => leaveGame();
    gameSound(iWon ? 880 : 300, 0.26, 'triangle', 0.12);
  }

  function restartGame() {
    const L = gamesLocal;
    if (!L) return;
    L.over = false;
    const o = $('gsOverlay');
    o.classList.remove('show');
    o.innerHTML = '';
    if (L.game === 'tennis') {
      const sc = {};
      sc[L.host] = 0; sc[L.guest] = 0;
      initTennis({ host: L.host, guest: L.guest, sc: sc, server: L.host });
      const p = {};
      p[L.host] = { x: 0.5, y: TT.H - 0.24 }; p[L.guest] = { x: 0.5, y: 0.24 };
      db.ref('games/live').update({
        state: 'playing', winner: '', sc: L.sc, p: p, ball: tennisWire(),
        server: L.host, status: 'serve', rally: 0, lastHitter: L.host, serve: null, hit: null
      });
      updateScore();
    } else if (L.game === 'puzzle') {
      restartPuzzle();
      return;
    } else {
      L.balls = poolInitialBalls(L.mode);
      L.turn = L.host;
      L.groups = {};
      L.ballInHand = '';
      L.status = 'idle';
      L.placeMode = false;
      L.netBalls = null;
      L.oppAim = null;
      L.aim = null; L.aiming = false;
      poolResetAimUi();
      L.aimBase = poolAimBase(L.balls && L.balls[0]);
      lastAimKey = '';
      L.firstHit = null; L.shotPotted = []; L.cuePotted = false;
      L.railAfter = false; L.acc = 0; L.strikeAnim = 0; L.isBreak = true;
      if (L.mode === '14') { L.score = { host: 0, guest: 0 }; L.target = 20; }
      const upd = {
        state: 'playing', winner: '', balls: poolWire(L.balls),
        turn: L.host, status: 'idle', groups: {}, ballInHand: '',
        aim: null, break: true
      };
      if (L.mode === '14') { upd.score = L.score; upd.target = L.target; }
      db.ref('games/live').update(upd);
      setPoolHint();
      updateScore();
    }
    startGameLoop();
  }

  function startGameLoop() {
    if (gameRaf) return;
    lastFrame = performance.now();
    const loop = (t) => {
      gameRaf = requestAnimationFrame(loop);
      let dt = (t - lastFrame) / 1000;
      lastFrame = t;
      if (dt > 0.05) dt = 0.05;
      if (!gamesLocal) { stopGameLoop(); return; }
      tickGame(dt);
    };
    gameRaf = requestAnimationFrame(loop);
  }
  function stopGameLoop() { if (gameRaf) cancelAnimationFrame(gameRaf); gameRaf = 0; }

  function tickGame(dt) {
    resizeCanvas();
    if (gamesLocal.game === 'puzzle') { tickPuzzle(dt); return; }
    if (gamesLocal.game === 'tennis') tickTennis(dt); else tickPool(dt);
    drawStage();
  }

  let gcvSize = { w: 0, h: 0 }, gcvDirty = true;

  function resizeCanvas() {
    const c = $('gameCanvas');
    if (!c) return;
    const st = c.parentElement;
    if (gcvDirty || gcvSize.w < 2 || gcvSize.h < 2) {
      /* A hidden parent can report 0x0. Never cache that: the next frame
         (once the game screen is laid out) has to measure again. */
      gcvSize.w = st.clientWidth;
      gcvSize.h = st.clientHeight;
      gcvDirty = gcvSize.w < 2 || gcvSize.h < 2;
    }
    const w = gcvSize.w, h = gcvSize.h;
    if (w < 2 || h < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (c.width !== bw || c.height !== bh) {
      c.width = bw; c.height = bh;
      if (gamesLocal.game === 'puzzle') gamesLocal.pzDirty = true;
    }
    gamesLocal.cw = w;
    gamesLocal.ch = h;
    gamesLocal.dpr = dpr;
  }
  (function () {
    const st = document.querySelector('.gs-stage');
    if (!st || !window.ResizeObserver) {
      window.addEventListener('resize', () => { gcvDirty = true; });
      return;
    }
    let raf = 0;
    new ResizeObserver(() => {
      gcvDirty = true;
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; if (gamesLocal) resizeCanvas(); });
    }).observe(st);
  })();

  function courtMap(logW, logH) {
    const L = gamesLocal;
    const cw = (L && L.cw) || 1, ch = (L && L.ch) || 1;
    const s = Math.min(cw / logW, ch / logH);
    return { s: s || 1, ox: (cw - logW * s) / 2, oy: (ch - logH * s) / 2 };
  }
  function netTen(path, val, ms) {
    const now = performance.now();
    if (netT[path] && now - netT[path] < ms) return;
    netT[path] = now;
    db.ref(path).set(val);
  }

  function tickPool(dt) {
    const L = gamesLocal;
    if (!L || L.over) return;
    if (L.strikeAnim > 0) L.strikeAnim = Math.max(0, L.strikeAnim - dt * 6.5);
    if (L.turn === myName && L.status === 'idle' && !L.placeMode && L.balls && L.balls[0] && !L.balls[0].p) {
      const cue = L.balls[0];
      const d = poolAimDir();
      const pw = (L.power == null ? 0.5 : L.power);
      const reach = 0.22 + pw * 0.55;
      pushPoolAim(r3(cue.x + d.x * reach), r3(cue.y + d.y * reach));
    }
    if (L.turn !== myName || L.status !== 'moving') {
      if (L.netBalls) {
        const k = Math.min(1, dt * 18);
        for (let i = 0; i < L.balls.length; i++) {
          const nb = L.netBalls[i];
          if (!nb) continue;
          const a = L.balls[i];
          if (!a) continue;
          a.x += (Number(nb.x) - a.x) * k;
          a.y += (Number(nb.y) - a.y) * k;
          a.p = Number(nb.p) ? 1 : 0;
        }
      }
      return;
    }
    /* Fixed 240 Hz sub-stepping keeps collisions stable at every frame
       rate (60/90/120 Hz phones) without ever doing too much per frame. */
    L.acc = (L.acc || 0) + dt;
    const FIX = 1 / 240;
    let steps = 0;
    while (L.acc >= FIX && steps < 32) { stepPool(FIX); L.acc -= FIX; steps++; }
    if (steps >= 32) L.acc = 0;
    netTen('games/live/balls', poolWire(L.balls), 60);
    let moving = false;
    for (let i = 0; i < L.balls.length; i++) {
      const b = L.balls[i];
      if (!b.p && (b.vx || b.vy)) { moving = true; break; }
    }
    if (!moving) settlePool();
  }

  function poolNearPocket(b) {
    /* A ball may only cross the cushion line inside a pocket mouth. The
       radius is a touch larger than the capture radius (0.062) so the ball
       can reach the pocket without bouncing off the cushion first — but far
       smaller than the old 0.11 vacuum that swallowed rail-hugging balls. */
    const pockets = POOL_POCKETS;
    for (let p = 0; p < pockets.length; p++) {
      const dx = b.x - pockets[p].x, dy = b.y - pockets[p].y;
      if (dx * dx + dy * dy < 0.0085) return true;
    }
    return false;
  }

  function stepPool(h) {
    const L = gamesLocal, balls = L.balls, LW = PT.W, LL = PT.L, r = PT.r;
    const pockets = POOL_POCKETS;
    const dec = PT.FR * h;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.p) continue;
      b.x += b.vx * h;
      b.y += b.vy * h;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) {
        const ns = sp - dec;
        if (ns <= PT.stopV) { b.vx = 0; b.vy = 0; }
        else { b.vx = b.vx / sp * ns; b.vy = b.vy / sp * ns; }
      }
      /* Cushions: a ball right in a pocket mouth is allowed through. */
      const near = poolNearPocket(b);
      if (!near) {
        if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * PT.REST; }
        else if (b.x > LW - r) { b.x = LW - r; b.vx = -Math.abs(b.vx) * PT.REST; }
        if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * PT.REST; }
        else if (b.y > LL - r) { b.y = LL - r; b.vy = -Math.abs(b.vy) * PT.REST; }
        if (L.firstHit != null && Math.abs(b.vx) + Math.abs(b.vy) > 0.03) L.railAfter = true;
      }
    }
    /* Ball-ball: equal mass, impulse along the contact normal. */
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a.p) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (b.p) continue;
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        const min = r * 2;
        if (d < min) {
          if (d < 0.00001) { d = 0.00001; dx = 0.00001; dy = 0; }
          const nx = dx / d, ny = dy / d, ov = (min - d) / 2;
          a.x -= nx * ov; a.y -= ny * ov;
          b.x += nx * ov; b.y += ny * ov;
          const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (vn < 0) {
            const imp = -(1 + PT.BB) * vn / 2;
            a.vx -= imp * nx; a.vy -= imp * ny;
            b.vx += imp * nx; b.vy += imp * ny;
            if (L.firstHit == null) {
              if (i === 0) L.firstHit = b.n;
              else if (j === 0) L.firstHit = a.n;
            }
            if (Math.abs(vn) > 0.22 && performance.now() - (L.sndT || 0) > 35) {
              L.sndT = performance.now();
              gameSound(470 + Math.random() * 220, 0.03, 'triangle', 0.045);
            }
          }
        }
      }
    }
    /* Pockets. */
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.p) continue;
      let sunk = false;
      for (let p = 0; p < pockets.length; p++) {
        const ddx = b.x - pockets[p].x, ddy = b.y - pockets[p].y;
        if (ddx * ddx + ddy * ddy < PT.pr * PT.pr) { sunk = true; break; }
      }
      /* Escaped through a mouth: still a pot. */
      if (!sunk && (b.x < -0.02 || b.x > LW + 0.02 || b.y < -0.02 || b.y > LL + 0.02)) sunk = true;
      if (sunk) {
        b.p = 1; b.vx = 0; b.vy = 0;
        if (i === 0) L.cuePotted = true; else L.shotPotted.push(b.n);
        L.railAfter = true;
        if (performance.now() - (L.sndT || 0) > 45) {
          L.sndT = performance.now();
          gameSound(250, 0.16, 'sine', 0.09);
        }
      }
    }
  }

  function nudgeFree(ball) {
    const L = gamesLocal, r = PT.r * 2.04;
    for (let pass = 0; pass < 30; pass++) {
      let ok = true;
      for (let i = 0; i < L.balls.length; i++) {
        const b = L.balls[i];
        if (b === ball || b.p) continue;
        const d = Math.hypot(b.x - ball.x, b.y - ball.y);
        if (d < r) {
          ok = false;
          const nx = d > 0.0001 ? (ball.x - b.x) / d : 1;
          const ny = d > 0.0001 ? (ball.y - b.y) / d : 0;
          ball.x = b.x + nx * r; ball.y = b.y + ny * r;
        }
      }
      ball.x = Math.max(PT.r * 1.2, Math.min(PT.W - PT.r * 1.2, ball.x));
      ball.y = Math.max(PT.r * 1.2, Math.min(PT.L - PT.r * 1.2, ball.y));
      if (ok) break;
    }
  }

  function poolRespot(n) {
    const L = gamesLocal;
    let b = null;
    for (let i = 0; i < L.balls.length; i++) { if (L.balls[i].n === n) { b = L.balls[i]; break; } }
    if (!b) return;
    b.p = 0; b.vx = 0; b.vy = 0;
    b.x = PT.W / 2; b.y = PT.L * 0.26;
    for (let k = 0; k < 60; k++) {
      let clash = false;
      for (let j = 0; j < L.balls.length; j++) {
        const o = L.balls[j];
        if (o === b || o.p) continue;
        if (Math.hypot(o.x - b.x, o.y - b.y) < PT.r * 2.06) { clash = true; break; }
      }
      if (!clash) break;
      b.y += PT.r * 0.55;
      if (b.y > PT.L * 0.8) { b.y = PT.L * 0.26; b.x += PT.r * 0.7; }
      if (b.x > PT.W - PT.r * 1.3) b.x = PT.r * 1.3;
    }
  }

  function poolRerack14() {
    /* 14.1: when only one object ball is left, the other fourteen are
       re-racked in a triangle with the apex position left empty and the
       last ball stays exactly where it stopped. */
    const L = gamesLocal;
    const cue = L.balls[0];
    const cx = cue ? cue.x : PT.W / 2, cy = cue ? cue.y : PT.L * 0.75;
    const left = L.balls.filter((b) => b.n > 0 && !b.p);
    const keep = left.length ? left[0] : null;
    const keepN = keep ? keep.n : 15;
    const rackNums = [];
    for (let n = 1; n <= 15; n++) { if (n !== keepN) rackNums.push(n); }
    const counts = [0, 2, 3, 4, 5];
    const sp = PT.r * 2 + 0.0014;
    const dy = sp * 0.866;
    const apexY = PT.L * 0.26;
    const out = [{ x: cx, y: cy, vx: 0, vy: 0, n: 0, p: 0 }];
    let k = 0;
    for (let row = 0; row < counts.length; row++) {
      const c = counts[row];
      for (let i = 0; i < c; i++) {
        out.push({ x: PT.W / 2 + (i - (c - 1) / 2) * sp, y: apexY - row * dy, vx: 0, vy: 0, n: rackNums[k++], p: 0 });
      }
    }
    if (keep) out.push({ x: keep.x, y: keep.y, vx: 0, vy: 0, n: keep.n, p: 0 });
    L.balls = out;
    if (keep) nudgeFree(L.balls[L.balls.length - 1]);
  }

  function settlePool() {
    const L = gamesLocal;
    if (!L || L.turn !== myName || L.status !== 'moving') return;
    L.status = 'idle';
    L.acc = 0;
    const shooter = myName, opp = L.oppName;
    const potted = (L.shotPotted || []).slice();
    const cuePotted = !!L.cuePotted;
    const first = (L.firstHit == null ? null : L.firstHit);
    const railAfter = !!L.railAfter;
    const mode = String(L.mode || '8');
    const num = parseInt(mode, 10) || 8;
    const isBreak = !!L.isBreak;
    let foul = false, winner = '', continueTurn = false;

    if (num === 8) {
      /* Open table: the first LEGAL pot after the break chooses groups. A
         foul keeps the table open, so groups are only assigned after the
         legality checks pass. */
      const wasOpen = (!L.groups[shooter] && !isBreak);
      const grpPre = L.groups[shooter] || '';
      if (cuePotted) foul = true;
      else if (first == null) foul = true;
      else if (grpPre) {
        if (groupLeft(grpPre) === 0) { if (first !== 8) foul = true; }
        else if (first === 8) foul = true;
        else if (ballGroup(first) !== grpPre) foul = true;
      } else if (first === 8) foul = true;
      if (!foul && !railAfter && potted.length === 0) foul = true;

      if (wasOpen && !foul) {
        let pick = 0;
        for (let i = 0; i < potted.length; i++) {
          const n = potted[i];
          if (n > 0 && n !== 8) { pick = n; break; }
        }
        if (pick) {
          const g = ballGroup(pick);
          L.groups[shooter] = g;
          L.groups[opp] = g === 'solids' ? 'stripes' : 'solids';
        }
      }
      const grp = L.groups[shooter] || '';

      const potted8 = potted.indexOf(8) >= 0;
      if (potted8) {
        if (isBreak) poolRespot(8);
        else if (grp && groupLeft(grp) === 0 && !foul) winner = shooter;
        else winner = opp;
      }
      if (!winner && !foul && potted.length) {
        const g2 = L.groups[shooter] || '';
        if (isBreak) continueTurn = true;
        else if (g2 && potted.some((n) => n > 0 && n !== 8 && ballGroup(n) === g2)) continueTurn = true;
      }
    } else if (num === 7 || num === 9 || num === 10) {
      /* Rotation: lowest ball first, the high ball wins. */
      const target = (L.targetBall != null ? L.targetBall : lowestBall());
      const high = num;
      if (cuePotted) foul = true;
      else if (first == null) foul = true;
      else if (target != null && first !== target) foul = true;
      if (!foul && !railAfter && potted.length === 0) foul = true;
      const pottedHigh = potted.indexOf(high) >= 0;
      if (pottedHigh && !foul) winner = shooter;
      else if (pottedHigh) poolRespot(high);
      if (!winner && !foul && potted.length) continueTurn = true;
    } else if (num === 3) {
      /* Three-ball: hit the lowest ball first; clearing the table wins.
         Every ball pocketed on a foul is spotted again. */
      const target3 = lowestBall();
      if (cuePotted) foul = true;
      else if (first == null) foul = true;
      else if (target3 != null && first !== target3) foul = true;
      if (!foul && !railAfter && potted.length === 0) foul = true;
      const left = L.balls.filter((b) => b.n > 0 && !b.p).length;
      if (!foul && left === 0) winner = shooter;
      if (foul) for (let i = 0; i < potted.length; i++) { if (potted[i] !== 0) poolRespot(potted[i]); }
      if (!winner && !foul && potted.length) continueTurn = true;
    } else {
      /* 14.1 continuous: one point per ball, foul costs a point and every
         ball pocketed on the foul is spotted again. */
      if (cuePotted) foul = true;
      else if (first == null) foul = true;
      if (!foul && !railAfter && potted.length === 0) foul = true;
      if (L.score) {
        if (foul) {
          L.score[shooter] = Math.max(0, (L.score[shooter] || 0) - 1);
          for (let i = 0; i < potted.length; i++) { if (potted[i] !== 0 && potted[i] !== 8) poolRespot(potted[i]); }
        } else {
          L.score[shooter] = (L.score[shooter] || 0) + potted.length;
        }
      }
      if (!foul && potted.length) continueTurn = true;
      if (L.score && (L.score[shooter] || 0) >= (L.target || 20)) winner = shooter;
      const left14 = L.balls.filter((b) => b.n > 0 && !b.p).length;
      if (!winner && !foul && left14 <= 1) poolRerack14();
    }

    const cue = L.balls[0];
    if (cue && cue.p) {
      cue.p = 0;
      cue.x = PT.W / 2; cue.y = PT.L * 0.72;
      cue.vx = 0; cue.vy = 0;
      nudgeFree(cue);
    }

    let turn;
    if (winner) turn = (winner === shooter ? shooter : opp);
    else if (foul) turn = opp;
    else turn = continueTurn ? shooter : opp;

    L.turn = turn;
    L.ballInHand = (!winner && foul) ? opp : '';
    L.placeMode = (!winner && L.ballInHand === myName);
    L.firstHit = null;
    L.shotPotted = [];
    L.cuePotted = false;
    L.railAfter = false;
    L.targetBall = null;
    L.isBreak = false;
    L.aim = null;
    L.aiming = false;
    poolResetAimUi();
    L.aimBase = poolAimBase(cue);
    lastAimKey = '';
    const upd = {
      balls: poolWire(L.balls), turn: L.turn, status: 'idle',
      groups: L.groups || {}, ballInHand: L.ballInHand,
      aim: null, break: false
    };
    if (num === 14) { upd.score = L.score; upd.target = L.target; }
    if (winner) { upd.winner = winner; upd.state = 'ended'; }
    db.ref('games/live').update(upd);
    updateScore();
    setPoolHint();
    if (winner) showOver(winner);
  }


  function shoot(dx, dy, power) {
    const L = gamesLocal;
    if (!L || L.over) return;
    if (L.turn !== myName || L.status === 'moving' || L.placeMode) return;
    const cue = L.balls[0];
    if (!cue || cue.p) return;
    const len = Math.hypot(dx, dy) || 1;
    const p = Math.max(0.04, Math.min(1, Number(power) || 0.5));
    /* Strongest cue speed was raised ~32% (5.6 → 7.35 table-lengths/s) so a
       full red bar really opens the rack without changing the fixed step. */
    const spd = 1.05 + p * 6.3;
    cue.vx = dx / len * spd;
    cue.vy = dy / len * spd;
    L.power = 0.5;
    L.powArm = 0;
    const pw = $('pcPow');
    if (pw) pw.value = '50';
    const pv = $('pcPowVal');
    if (pv) pv.textContent = '50%';
    const num = parseInt(L.mode, 10) || 8;
    L.targetBall = (num === 7 || num === 9 || num === 10) ? lowestBall() : null;
    L.status = 'moving';
    L.aim = null;
    L.aiming = false;
    L.firstHit = null;
    L.shotPotted = [];
    L.cuePotted = false;
    L.railAfter = false;
    L.acc = 0;
    L.strikeAnim = 1;
    L.strikeX = cue.x; L.strikeY = cue.y;
    L.strikeDir = { x: dx / len, y: dy / len };
    lastAimKey = '';
    db.ref('games/live').update({ status: 'moving', aim: null });
    gameSound(150, 0.09, 'square', 0.12);
    setPoolHint();
  }

  function rayHit(ox, oy, dx, dy) {
    const r2 = PT.r * 2;
    let bestT = Infinity, hitBall = null;
    const balls = (gamesLocal && gamesLocal.balls) || [];
    for (let i = 1; i < balls.length; i++) {
      const b = balls[i];
      if (b.p) continue;
      const ex = b.x - ox, ey = b.y - oy;
      const proj = ex * dx + ey * dy;
      if (proj <= 0) continue;
      const perp = Math.hypot(ex - dx * proj, ey - dy * proj);
      if (perp < r2) {
        const t = proj - Math.sqrt(Math.max(0, r2 * r2 - perp * perp));
        if (t >= 0 && t < bestT) { bestT = t; hitBall = b; }
      }
    }
    let tw = Infinity;
    if (dx > 0.0001) tw = Math.min(tw, (PT.W - PT.r - ox) / dx);
    if (dx < -0.0001) tw = Math.min(tw, (PT.r - ox) / dx);
    if (dy > 0.0001) tw = Math.min(tw, (PT.L - PT.r - oy) / dy);
    if (dy < -0.0001) tw = Math.min(tw, (PT.r - oy) / dy);
    if (tw < bestT) { bestT = tw; hitBall = null; }
    return { pt: { x: ox + dx * bestT, y: oy + dy * bestT }, ball: hitBall, t: bestT };
  }

  function movePad(p, t, dt) {
    const k = 1 - Math.exp(-Math.max(0, dt) * 26);
    let nx = p.x + (t.x - p.x) * k, ny = p.y + (t.y - p.y) * k;
    const mdx = nx - p.x, mdy = ny - p.y, md = Math.hypot(mdx, mdy), cap = TT.pvmax * dt;
    if (md > cap && md > 0) { nx = p.x + mdx / md * cap; ny = p.y + mdy / md * cap; }
    if (dt > 0) { p.vx = (nx - p.x) / dt; p.vy = (ny - p.y) / dt; }
    p.x = Math.max(0.05, Math.min(TT.W - 0.05, nx));
    p.y = Math.max(0.04, Math.min(TT.H - 0.04, ny));
  }

  function tickTennis(dt) {
    const L = gamesLocal;
    if (!L || L.over) return;
    const meKey = (myName === L.host) ? 'host' : 'guest';
    if (L.pads && L.targets) {
      if (L.authority) {
        /* Host runs the only simulation. 240 Hz steps make bounces identical
           on 60/90/120 Hz phones and keep the network stream deterministic. */
        L.acc = (L.acc || 0) + dt;
        const FIX = 1 / 240;
        const opT = tennisOppTarget();
        let steps = 0;
        while (L.acc >= FIX && steps < 32) {
          movePad(L.pads.host, L.targets.host, FIX);
          movePad(L.pads.guest, opT, FIX);
          tennisStep(FIX);
          if (L.over) return;
          L.acc -= FIX;
          steps++;
        }
        if (steps >= 32) L.acc = 0;
        /* A rally needs a tight stream; the serve toss moves slowly, so it can
           stream lazily and save radio time while the players wait. */
        netTen('games/live/ball', tennisWire(), L.status === 'rally' ? 50 : 150);
      } else {
        movePad(L.pads.host, L.targets.host, dt);
        movePad(L.pads.guest, L.targets.guest, dt);
        const own = L.pads[meKey], tg = L.targets[meKey];
        if (own && tg) {
          const ox = own.x, oy = own.y;
          own.x = tg.x; own.y = tg.y;
          if (dt > 0) { own.vx = (own.x - ox) / dt; own.vy = (own.y - oy) / dt; }
        }
        tennisGuestBall(dt);
      }
      /* Paddle traffic is the noisiest stream. Skip identical frames entirely
         and cap the rest, so an idle paddle costs no writes on either phone. */
      const meT = L.targets[meKey];
      const px = r3(meT.x), py = r3(meT.y), pvx = r3(meT.vx || 0), pvy = r3(meT.vy || 0);
      const sig = px + '|' + py + '|' + pvx + '|' + pvy;
      if (sig !== L.pSig) {
        L.pSig = sig;
        netTen('games/live/p/' + myName, { x: px, y: py, vx: pvx, vy: pvy }, 66);
      }
    }
    tennisTrail();
    updateTennisFx(dt);
  }

  /* The guest's finger is sampled on the guest's phone and arrives here one
     network hop late. Extrapolating the last position by its velocity keeps
     the host's simulation from punishing the guest for that latency. */
  function tennisOppTarget() {
    const L = gamesLocal;
    const base = L.targets[L.opp];
    const ov = L.oppVel;
    if (!ov || !L.oppAt) return base;
    const age = Math.min(0.075, Math.max(0, (performance.now() - L.oppAt) / 1000));
    return {
      x: Math.max(0.05, Math.min(TT.W - 0.05, base.x + ov.vx * age)),
      y: Math.max(0.04, Math.min(TT.H - 0.04, base.y + ov.vy * age))
    };
  }

  function tennisGuestBall(dt) {
    const L = gamesLocal, b = L.ball;
    const nb = L.netBall;
    if (!b || !nb) return;
    const nv = L.netVel || { vx: 0, vy: 0, vz: 0 };
    const age = Math.min(0.14, Math.max(0, (performance.now() - (L.netAt || 0)) / 1000));
    const tx = nb.x + nv.vx * age;
    const ty = nb.y + nv.vy * age;
    const tz = Math.max(0, nb.z + nv.vz * age - 0.5 * TT.gz * age * age);
    const k = Math.min(1, dt * (L.status === 'serve' ? 26 : 17));
    const px = b.x, py = b.y, pz = b.z;
    b.x += (tx - b.x) * k;
    b.y += (ty - b.y) * k;
    b.z += (tz - b.z) * k;
    if (Math.abs(tx - b.x) + Math.abs(ty - b.y) > 0.5) {
      b.x = tx; b.y = ty; b.z = tz;
    }
    if (dt > 0) {
      b.vx = (b.x - px) / dt;
      b.vy = (b.y - py) / dt;
      b.vz = (b.z - pz) / dt;
    }
    b.cu = Number(nb.cu) || 0;
    b.to = Number(nb.to) || 0;
  }

  function tennisWire() {
    const L = gamesLocal, b = L.ball;
    return {
      x: r3(b.x), y: r3(b.y), z: r3(Math.max(0, b.z)),
      vx: r3(b.vx), vy: r3(b.vy), vz: r3(b.vz),
      cu: r3(b.cu || 0), to: r3(b.to || 0),
      st: L.status, rl: L.rally, lh: L.lastHitter
    };
  }

  function tennisKeyName(k) {
    const L = gamesLocal;
    if (!L) return '';
    return k === 'host' ? L.host : L.guest;
  }
  function tennisOpp(k) { return k === 'host' ? 'guest' : 'host'; }

  function tennisStep(h) {
    const L = gamesLocal, b = L.ball;
    if (L.status === 'serve') {
      const sp = L.pads[L.server];
      if (sp) {
        b.x = Math.max(0.12, Math.min(TT.W - 0.12, sp.x));
        /* The toss always starts behind the server's own baseline area so a
           serve can never spawn on the receiver's half. */
        b.y = L.server === 'host' ? TT.H - 0.40 : 0.40;
        b.z = TT.TOSS + Math.sin(performance.now() * 0.006) * 0.03;
      }
      b.vx = 0; b.vy = 0; b.vz = 0;
      if (b.lastHit !== L.server) {
        b.lastHit = L.server; b.bounces = 0; b.valid = false; b.bounceSide = '';
      }
      const early = !!L.serveEarly;
      if (!early && performance.now() < L.serveAt) return;
      /* Early swipe = a faster, spinnier serve; otherwise a calm toss. */
      L.serveEarly = false;
      L.status = 'rally';
      L.served = true;
      L.rally = 0;
      const fwd = L.server === 'host' ? -1 : 1;
      const px = sp ? sp.x : 0.5;
      const py = L.server === 'host' ? TT.H - 0.40 : 0.40;
      const pvx = sp ? (sp.vx || 0) : 0;
      const sign = Math.random() < 0.5 ? -1 : 1;
      b.x = Math.max(0.12, Math.min(TT.W - 0.12, px));
      b.y = py;
      b.vx = sign * (0.08 + Math.random() * 0.10) + pvx * 0.04;
      b.vy = fwd * (early ? 1.22 : 1.10);
      b.vz = early ? 1.06 : 1.02;
      b.cu = pvx * 0.035;
      b.to = 0.06;
      b.lastHit = L.server;
      b.bounces = 0; b.valid = false; b.bounceSide = '';
      L.lastHitter = L.server;
      tennisHint();
      gameSound(640, 0.04, 'triangle', 0.05);
      db.ref('games/live').update({ status: 'rally', rally: 0, lastHitter: L.server });
      return;
    }

    const prevY = b.y;
    b.x += b.vx * h;
    b.y += b.vy * h;
    b.z += b.vz * h;
    b.vz -= TT.gz * h;

    /* Side spin curves the flight, topspin livens the kick after a bounce. */
    if (b.cu) {
      b.vx += b.cu * (0.35 + Math.abs(b.vy)) * h;
      b.cu *= (1 - 0.22 * h);
    }
    if (b.to) b.to *= (1 - 0.16 * h);

    /* Net cord: kill the shot instead of reflecting the ball backwards. */
    const netY = TT.H / 2;
    if ((prevY - netY) * (b.y - netY) <= 0 && b.vy !== 0) {
      if (b.z < TT.netH + TT.r * 0.4) {
        b.y = netY + (prevY < netY ? -0.008 : 0.008);
        b.vy *= -0.07;
        b.vx *= 0.45;
        b.vz = Math.min(b.vz, 0.10);
        b.cu *= 0.25;
        b.to = 0;
        tennisRing(b.x, netY, Math.max(0, b.z), 'net');
        gameSound(230, 0.07, 'sine', 0.05);
      }
    }

    /* Returns are allowed once the ball is on your own half. Hitting after
       the bounce is the textbook shot; a slightly early volley is forgiven
       so touch controls stay fun instead of feeling unresponsive. */
    if (L.status === 'rally' && b.lastHit) {
      const key = b.y < TT.H / 2 ? 'guest' : 'host';
      if (b.lastHit !== key) {
        const p = L.pads[key];
        if (p) {
          const dx = b.x - p.x, dy = b.y - p.y;
          const d = Math.hypot(dx, dy);
          const reach = TT.pr + TT.r + 0.030;
          if (d < reach && b.z >= 0 && b.z < TT.pz + TT.r) {
            tennisHit(key, p, dx, dy, d);
            return;
          }
        }
      }
    }

    if (b.z <= 0) {
      b.z = 0;
      if (b.vz < 0) {
        tennisBounce();
        if (L.status !== 'rally') return;
      }
    }

    if (b.x < -0.06 || b.x > TT.W + 0.06 || b.y < -0.06 || b.y > TT.H + 0.06) tennisOut();
  }

  function tennisHit(key, p, dx, dy, d) {
    const L = gamesLocal, b = L.ball;
    const fwd = key === 'host' ? -1 : 1;
    const off = Math.max(-1, Math.min(1, dx / (TT.pr + TT.r)));
    const offz = Math.max(0, Math.min(1, b.z / TT.pz));
    const swing = Math.max(0, fwd * (p.vy || 0));
    const side = Math.max(-2.2, Math.min(2.2, p.vx || 0));
    let spd = 0.9 + Math.min(L.rally * 0.018, 0.22) + swing * 0.11;
    spd = Math.min(spd, TT.MAXV);
    const ox = off * 0.42 + side * 0.055 + (b.vx || 0) * 0.06;
    const oy = fwd * (1 - Math.abs(off) * 0.16);
    const hd = Math.hypot(ox, oy) || 1;
    b.vx = ox / hd * spd;
    b.vy = oy / hd * spd;
    b.vz = 0.92 + swing * 0.05 + (1 - offz) * 0.16;
    b.cu = Math.max(-0.22, Math.min(0.22, side * 0.06 + off * 0.04));
    b.to = Math.max(0, Math.min(0.6, swing * 0.075 + 0.1));
    b.lastHit = key;
    b.bounces = 0;
    b.valid = false;
    b.bounceSide = '';
    b.x = p.x + (d > 0.0001 ? dx / d : 0) * (TT.pr + TT.r + 0.004);
    b.y = p.y + (d > 0.0001 ? dy / d : fwd) * (TT.pr + TT.r + 0.004);
    b.z = Math.max(b.z, 0.07);
    L.rally++;
    L.lastHitter = key;
    const smash = spd > 1.3 && Math.abs(off) < 0.32;
    tennisHitFx(b.x, b.y, b.z, spd, smash);
    L.announce = smash
      ? { text: 'SMASH!', t: performance.now() + 750, big: true }
      : (L.rally >= 6 ? { text: 'RALLY ×' + L.rally, t: performance.now() + 650, big: false } : L.announce);
    gameSound(smash ? 940 : 780, smash ? 0.06 : 0.04, smash ? 'square' : 'triangle', smash ? 0.07 : 0.05);
    db.ref('games/live').update({
      hit: { x: r3(b.x), y: r3(b.y), z: r3(b.z), pw: r3(spd), sm: smash ? 1 : 0, by: key, at: Date.now() },
      rally: L.rally, lastHitter: key
    });
    tennisHint();
  }

  function tennisBounce() {
    const L = gamesLocal, b = L.ball;
    const inside = b.x > 0.004 && b.x < TT.W - 0.004 && b.y > 0.004 && b.y < TT.H - 0.004;
    if (!inside) { tennisOut(); return; }
    if (!b.lastHit) b.lastHit = L.server;
    const side = b.y < TT.H / 2 ? 'guest' : 'host';
    if (b.bounces === 0) {
      if (side !== tennisOpp(b.lastHit)) { point(tennisOpp(b.lastHit)); return; }
      b.valid = true;
      b.bounces = 1;
      b.bounceSide = side;
      gameSound(370, 0.03, 'sine', 0.045);
    } else {
      point(side === b.bounceSide ? b.lastHit : tennisOpp(b.lastHit));
      return;
    }
    b.vz = -b.vz * TT.REST;
    if (b.vz < 0.10) b.vz = 0;
    b.vx *= 0.985;
    b.vy *= 0.99;
    b.cu *= 0.72;
    b.to *= 0.5;
    tennisRing(b.x, b.y, 0, 'bounce');
  }

  function tennisOut() {
    const L = gamesLocal, b = L.ball;
    if (!L || L.status !== 'rally') return;
    const last = b.lastHit || L.server;
    point(b.valid ? last : tennisOpp(last));
  }

  function point(key) {
    const L = gamesLocal;
    if (!L || L.over) return;
    const name = tennisKeyName(key);
    L.sc[name] = (L.sc[name] || 0) + 1;
    L.rally = 0;
    L.lastHitter = key;
    L.served = false;
    L.status = 'serve';
    L.server = key;
    L.serveAt = performance.now() + 1050;
    L.serveEarly = false;
    L.trail = [];
    L.fx = [];
    L.rings = [];
    L.netBall = null;
    L.netVel = null;
    L.pSig = '';
    L.ball = {
      x: 0.5, y: key === 'host' ? TT.H - 0.4 : 0.4, z: TT.TOSS,
      vx: 0, vy: 0, vz: 0, cu: 0, to: 0,
      bounces: 0, bounceSide: '', valid: false, lastHit: key
    };
    L.targets.host.vx = 0; L.targets.host.vy = 0;
    L.targets.guest.vx = 0; L.targets.guest.vy = 0;
    L.oppVel.vx = 0; L.oppVel.vy = 0; L.oppAt = 0;
    L.tgAt = 0; L.ptrStart = null;
    L.pads.host.vx = 0; L.pads.host.vy = 0;
    L.pads.guest.vx = 0; L.pads.guest.vy = 0;
    updateScore();
    tennisHint();
    gameSound(290, 0.18, 'sine', 0.08);
    db.ref('games/live').update({
      sc: L.sc, server: L.server, status: 'serve', rally: 0,
      lastHitter: key, ball: tennisWire()
    });
    if (L.sc[name] >= TT.win) endGame(name);
  }

  function tennisRing(x, y, z, kind) {
    const L = gamesLocal;
    if (!L) return;
    if (!L.rings) L.rings = [];
    L.rings.push({ x: x, y: y, z: z, life: 0, max: kind === 'smash' ? 0.5 : 0.34, kind: kind });
    if (L.rings.length > 16) L.rings.shift();
  }

  function tennisHitFx(x, y, z, pw, smash) {
    const L = gamesLocal;
    if (!L) return;
    const n = smash ? 14 : 8;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 0.22 + Math.random() * 0.5;
      L.fx.push({
        x: x, y: y, z: Math.max(0.02, z),
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        vz: 0.15 + Math.random() * 0.6,
        life: 0, max: 0.28 + Math.random() * 0.22,
        col: smash ? '#ffd76a' : '#ffe9b0',
        sz: 1.4 + Math.random() * 2.2
      });
    }
    if (L.fx.length > 48) L.fx.splice(0, L.fx.length - 48);
    tennisRing(x, y, z, smash ? 'smash' : 'hit');
  }

  function updateTennisFx(dt) {
    const L = gamesLocal;
    if (!L) return;
    if (L.rings) {
      for (let i = L.rings.length - 1; i >= 0; i--) {
        const r = L.rings[i];
        r.life += dt;
        if (r.life >= r.max) L.rings.splice(i, 1);
      }
    }
    if (L.fx) {
      for (let i = L.fx.length - 1; i >= 0; i--) {
        const f = L.fx[i];
        f.life += dt;
        if (f.life >= f.max) { L.fx.splice(i, 1); continue; }
        f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
        f.vz -= TT.gz * 0.55 * dt;
        if (f.z < 0) { f.z = 0; f.vz *= -0.25; }
      }
    }
    if (L.announce && performance.now() > L.announce.t) L.announce = null;
  }

  function tennisTrail() {
    const L = gamesLocal;
    if (!L || !L.ball) return;
    const b = L.ball, now = performance.now();
    if (!L.trail) L.trail = [];
    const sp = Math.hypot(b.vx, b.vy) + Math.abs(b.vz) * 0.5;
    if (L.status !== 'rally' || sp < 0.32) {
      if (L.trail.length) L.trail.length = 0;
      return;
    }
    const last = L.trail[L.trail.length - 1];
    if (!last || now - last.t >= 15) {
      L.trail.push({ x: b.x, y: b.y, z: b.z, t: now });
      if (L.trail.length > 12) L.trail.shift();
    }
    while (L.trail.length && now - L.trail[0].t > 230) L.trail.shift();
  }

  function endGame(winner) {
    if (!gamesLocal || gamesLocal.over) return;
    db.ref('games/live').update({ state: 'ended', winner: winner, sc: gamesLocal.sc });
    showOver(winner);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawStage() {
    const c = $('gameCanvas');
    if (!c || !gamesLocal || !gamesLocal.cw) return;
    const ctx = c.getContext('2d');
    const dpr = gamesLocal.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, gamesLocal.cw, gamesLocal.ch);
    if (gamesLocal.game === 'tennis') drawTennis(ctx);
    else if (gamesLocal.game === 'puzzle') drawPuzzle(ctx);
    else drawPool(ctx);
  }

  const BALL_HEX = { 1: '#f5c518', 2: '#1f5fd0', 3: '#d62828', 4: '#6a2fa0', 5: '#ef7d1a', 6: '#0f8a3c', 7: '#7a1f2b', 8: '#181818' };
  function ballHex(n) { return BALL_HEX[n > 8 ? n - 8 : n] || '#999999'; }

  function drawPoolBall(ctx, b) {
    if (b.p) return;
    const r = PT.r, x = b.x, y = b.y;
    const stripe = b.n > 8;
    const col = b.n === 0 ? '#f7f4ea' : ballHex(b.n);
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.beginPath();
    ctx.ellipse(x + r * 0.18, y + r * 0.24, r * 1.02, r * 0.84, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = (b.n === 0 || stripe) ? '#f7f4ea' : col;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    if (stripe) { ctx.fillStyle = col; ctx.fillRect(x - r, y - r * 0.56, r * 2, r * 1.12); }
    ctx.restore();
    const sg = ctx.createRadialGradient(x - r * 0.34, y - r * 0.4, r * 0.05, x, y, r * 1.05);
    sg.addColorStop(0, 'rgba(255,255,255,0.55)');
    sg.addColorStop(0.35, 'rgba(255,255,255,0.04)');
    sg.addColorStop(0.78, 'rgba(0,0,0,0)');
    sg.addColorStop(1, 'rgba(0,0,0,0.38)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.arc(x - r * 0.33, y - r * 0.38, r * 0.17, 0, Math.PI * 2);
    ctx.fill();
    if (b.n > 0) {
      ctx.fillStyle = '#fbfbfb';
      ctx.beginPath();
      ctx.arc(x, y, r * 0.44, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#1a1a1a';
      ctx.font = '700 ' + (r * 0.86) + 'px system-ui, -apple-system, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(b.n), x, y + r * 0.02);
    }
  }

  function drawCueStick(ctx, cue, dir, power) {
    const L = gamesLocal;
    const pull = PT.r + 0.022 + power * 0.20 + (L && L.strikeAnim ? L.strikeAnim * 0.10 : 0);
    const len = 0.95;
    const tx = cue.x - dir.x * pull, ty = cue.y - dir.y * pull;
    const bx = tx - dir.x * len, by = ty - dir.y * len;
    const px = -dir.y, py = dir.x;
    const wTip = PT.r * 0.18, wButt = PT.r * 0.46;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tx + px * wTip, ty + py * wTip);
    ctx.lineTo(bx + px * wButt, by + py * wButt);
    ctx.lineTo(bx - px * wButt, by - py * wButt);
    ctx.lineTo(tx - px * wTip, ty - py * wTip);
    ctx.closePath();
    const g = ctx.createLinearGradient(tx, ty, bx, by);
    g.addColorStop(0, '#f5e7c8');
    g.addColorStop(0.18, '#e0bd83');
    g.addColorStop(0.62, '#b57a3c');
    g.addColorStop(1, '#4a2e14');
    ctx.fillStyle = g;
    ctx.fill();
    /* Wrap near the butt. */
    const wx = bx + dir.x * len * 0.24, wy = by + dir.y * len * 0.24;
    ctx.beginPath();
    ctx.moveTo(wx + px * wButt * 0.86, wy + py * wButt * 0.86);
    ctx.lineTo(bx + px * wButt, by + py * wButt);
    ctx.lineTo(bx - px * wButt, by - py * wButt);
    ctx.lineTo(wx - px * wButt * 0.86, wy - py * wButt * 0.86);
    ctx.closePath();
    ctx.fillStyle = '#2a2438';
    ctx.fill();
    /* Ferrule + tip. */
    const fx = tx + dir.x * 0.032, fy = ty + dir.y * 0.032;
    ctx.beginPath();
    ctx.moveTo(tx + px * wTip, ty + py * wTip);
    ctx.lineTo(fx + px * wTip * 0.92, fy + py * wTip * 0.92);
    ctx.lineTo(fx - px * wTip * 0.92, fy - py * wTip * 0.92);
    ctx.lineTo(tx - px * wTip, ty - py * wTip);
    ctx.closePath();
    ctx.fillStyle = '#f7f2e4';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(tx, ty, wTip * 1.02, 0, Math.PI * 2);
    ctx.fillStyle = '#2b6cb0';
    ctx.fill();
    ctx.restore();
  }

  function drawAimLines(ctx, cue, dir, power, mainCol, objCol) {
    const hit = rayHit(cue.x, cue.y, dir.x, dir.y);
    if (!hit || !isFinite(hit.t)) return;
    const gw = 0.0055 + power * 0.002;
    ctx.save();
    ctx.strokeStyle = mainCol;
    ctx.lineWidth = gw;
    ctx.setLineDash([0.032, 0.024]);
    ctx.beginPath();
    ctx.moveTo(cue.x + dir.x * PT.r, cue.y + dir.y * PT.r);
    ctx.lineTo(hit.pt.x, hit.pt.y);
    ctx.stroke();
    ctx.setLineDash([]);
    /* Ghost ball at the contact point. */
    ctx.strokeStyle = mainCol;
    ctx.lineWidth = gw * 0.9;
    ctx.beginPath();
    ctx.arc(hit.pt.x, hit.pt.y, PT.r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.beginPath();
    ctx.arc(hit.pt.x, hit.pt.y, PT.r, 0, Math.PI * 2);
    ctx.fill();
    if (hit.ball) {
      let nx = hit.ball.x - hit.pt.x, ny = hit.ball.y - hit.pt.y;
      const nd = Math.hypot(nx, ny) || 1;
      nx /= nd; ny /= nd;
      const len = 0.5;
      const ex = hit.ball.x + nx * len, ey = hit.ball.y + ny * len;
      ctx.strokeStyle = objCol;
      ctx.lineWidth = gw * 1.15;
      ctx.setLineDash([0.038, 0.026]);
      ctx.beginPath();
      ctx.moveTo(hit.ball.x + nx * PT.r, hit.ball.y + ny * PT.r);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = objCol;
      ctx.beginPath();
      ctx.arc(ex, ey, 0.014, 0, Math.PI * 2);
      ctx.fill();
      /* Cue-ball tangent after the hit (thin, helps thin cuts). */
      const tx = -ny, ty = nx;
      const side = (dir.x * tx + dir.y * ty) >= 0 ? 1 : -1;
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = gw * 0.7;
      ctx.beginPath();
      ctx.moveTo(hit.pt.x, hit.pt.y);
      ctx.lineTo(hit.pt.x + tx * side * 0.26, hit.pt.y + ty * side * 0.26);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawPoolAim(ctx) {
    const L = gamesLocal;
    const balls = L.balls || [];
    const cue = balls[0];
    if (!cue) return;
    const num = parseInt(L.mode, 10) || 8;
    const moving = (L.status === 'moving');

    /* Highlight the legal target ball (lowest in rotation, the 8 once the
       shooter's group is clear). */
    if (!L.over && !moving) {
      let target = null;
      if (num === 3 || num === 7 || num === 9 || num === 10) {
        const low = lowestBall();
        for (let i = 0; i < balls.length; i++) { if (!balls[i].p && balls[i].n === low) { target = balls[i]; break; } }
      } else if (num === 8) {
        const who = (L.turn === myName) ? myName : L.oppName;
        const g = (L.groups || {})[who] || '';
        if (g && groupLeft(g) === 0) {
          for (let i = 0; i < balls.length; i++) { if (!balls[i].p && balls[i].n === 8) { target = balls[i]; break; } }
        }
      }
      if (target) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,214,102,0.75)';
        ctx.lineWidth = 0.006;
        ctx.setLineDash([0.03, 0.022]);
        ctx.beginPath();
        ctx.arc(target.x, target.y, PT.r * 1.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (cue.p || L.over) return;

    /* After the button press the cue snaps back and springs forward for
       ~150 ms. The stick stays at the position the ball was struck from,
       so it does not follow the rolling cue ball. */
    const striking = (L.strikeAnim || 0) > 0.02 && L.strikeDir && L.strikeX != null;
    if (striking) {
      drawCueStick(ctx, { x: L.strikeX, y: L.strikeY }, L.strikeDir, L.power == null ? 0.5 : L.power);
      return;
    }
    if (moving) return;

    if (L.turn === myName && !L.placeMode) {
      const d = poolAimDir();
      const pw = (L.power == null ? 0.5 : L.power);
      drawAimLines(ctx, cue, d, pw, 'rgba(255,255,255,0.92)', 'rgba(255,214,102,0.95)');
      drawCueStick(ctx, cue, d, pw);
      return;
    }
    if (L.turn !== myName) {
      const oa = L.oppAim;
      if (oa) {
        /* The shooter publishes a point IN FRONT of the cue ball at
           reach = 0.22 + power * 0.55, so the shared direction and the
           decoded power match what they see on their own phone. */
        const dx = oa.x - cue.x, dy = oa.y - cue.y;
        const d = Math.hypot(dx, dy);
        if (d > 0.02) {
          const dir = { x: dx / d, y: dy / d };
          const pw = Math.max(0.04, Math.min(1, (d - 0.22) / 0.55));
          drawAimLines(ctx, cue, dir, pw, 'rgba(255,255,255,0.45)', 'rgba(255,214,102,0.45)');
          drawCueStick(ctx, cue, dir, pw);
        }
      }
      return;
    }
    /* Ball in hand: show a moving ring so placement is obvious. */
    ctx.save();
    ctx.strokeStyle = 'rgba(157,255,162,0.85)';
    ctx.lineWidth = 0.006;
    ctx.setLineDash([0.028, 0.02]);
    ctx.beginPath();
    ctx.arc(cue.x, cue.y, PT.r * 1.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  let poolBg = null, poolBgW = 0, poolBgH = 0, poolBgLand = false;
  function buildPoolBg(cw, ch, dpr) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(cw * dpr));
    c.height = Math.max(1, Math.round(ch * dpr));
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rail = PT.rail;
    const logW = PT.W + rail * 2, logH = PT.L + rail * 2;
    const m = poolMap(logW, logH);
    ctx.save();
    poolApplyMap(ctx, m, rail);
    /* Table shadow. */
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    roundRect(ctx, -rail + 0.02, -rail + 0.05, logW, logH, 0.12);
    ctx.fill();
    /* Wooden frame. */
    const fg = ctx.createLinearGradient(0, -rail, 0, PT.L + rail);
    fg.addColorStop(0, '#8a5a2c');
    fg.addColorStop(0.10, '#633c1b');
    fg.addColorStop(0.5, '#4a2a12');
    fg.addColorStop(0.90, '#633c1b');
    fg.addColorStop(1, '#8a5a2c');
    ctx.fillStyle = fg;
    roundRect(ctx, -rail, -rail, logW, logH, 0.10);
    ctx.fill();
    ctx.save();
    roundRect(ctx, -rail, -rail, logW, logH, 0.10);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,215,160,0.055)';
    ctx.lineWidth = 0.005;
    for (let i = 0; i < 54; i++) {
      const yy = -rail + i * (logH / 54) + 0.012;
      ctx.beginPath();
      ctx.moveTo(-rail, yy);
      ctx.lineTo(PT.W + rail, yy + (i % 2 ? 0.009 : -0.009));
      ctx.stroke();
    }
    ctx.restore();
    /* Cloth. */
    const fg2 = ctx.createRadialGradient(PT.W / 2, PT.L * 0.42, 0.06, PT.W / 2, PT.L / 2, PT.L * 0.74);
    fg2.addColorStop(0, '#1fa06a');
    fg2.addColorStop(0.55, '#137c4d');
    fg2.addColorStop(1, '#0a5233');
    ctx.fillStyle = fg2;
    roundRect(ctx, 0, 0, PT.W, PT.L, 0.016);
    ctx.fill();
    /* Cushion inner bevel. */
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 0.012;
    roundRect(ctx, 0.006, 0.006, PT.W - 0.012, PT.L - 0.012, 0.014);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 0.004;
    roundRect(ctx, 0.018, 0.018, PT.W - 0.036, PT.L - 0.036, 0.012);
    ctx.stroke();
    /* Cloth weave. */
    ctx.save();
    roundRect(ctx, 0, 0, PT.W, PT.L, 0.016);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.016)';
    ctx.lineWidth = 0.01;
    for (let i = -6; i < 26; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 0.09, 0);
      ctx.lineTo(i * 0.09 + PT.L, PT.L);
      ctx.stroke();
    }
    const vg = ctx.createRadialGradient(PT.W / 2, PT.L / 2, PT.L * 0.2, PT.W / 2, PT.L / 2, PT.L * 0.8);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.24)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, PT.W, PT.L);
    ctx.restore();
    /* Pockets: dark mouth + leather rim, centered on the cushion edge. */
    const pk = poolPockets();
    for (let i = 0; i < pk.length; i++) {
      const p = pk[i];
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, PT.pr * 1.5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, PT.pr * 1.12, 0, Math.PI * 2);
      ctx.fillStyle = '#08120c';
      ctx.fill();
      ctx.strokeStyle = 'rgba(214,178,120,0.30)';
      ctx.lineWidth = 0.008;
      ctx.stroke();
      const pg = ctx.createRadialGradient(p.x, p.y, PT.pr * 0.1, p.x, p.y, PT.pr * 1.1);
      pg.addColorStop(0, 'rgba(0,0,0,0.85)');
      pg.addColorStop(1, 'rgba(0,0,0,0.15)');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.arc(p.x, p.y, PT.pr * 1.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    /* Rail diamonds. */
    ctx.fillStyle = 'rgba(255,235,205,0.55)';
    const dn = (dx, dy) => { ctx.beginPath(); ctx.arc(dx, dy, 0.011, 0, Math.PI * 2); ctx.fill(); };
    for (let i = 1; i <= 7; i++) { if (i === 4) continue; const yy = PT.L * i / 8; dn(-rail / 2, yy); dn(PT.W + rail / 2, yy); }
    for (let i = 1; i <= 3; i++) { const xx = PT.W * i / 4; dn(xx, -rail / 2); dn(xx, PT.L + rail / 2); }
    /* Head string + spots. */
    ctx.strokeStyle = 'rgba(255,255,255,0.10)';
    ctx.lineWidth = 0.006;
    ctx.beginPath();
    ctx.moveTo(0, PT.L * 0.75);
    ctx.lineTo(PT.W, PT.L * 0.75);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.beginPath(); ctx.arc(PT.W / 2, PT.L * 0.26, 0.008, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(PT.W / 2, PT.L * 0.75, 0.008, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    return c;
  }

  function drawGroupDots(ctx, grp, x0, y0, r, dir, vert) {
    if (!grp) return;
    const L = gamesLocal;
    const nums = grp === 'solids' ? [1, 2, 3, 4, 5, 6, 7] : [9, 10, 11, 12, 13, 14, 15];
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let k = 0; k < nums.length; k++) {
      const n = nums[k];
      let on = false;
      for (let b = 0; b < L.balls.length; b++) { if (L.balls[b].n === n && !L.balls[b].p) { on = true; break; } }
      const off = k * r * 2.35;
      const x = vert ? x0 : x0 + dir * off;
      const y = vert ? y0 + dir * off : y0;
      ctx.globalAlpha = on ? 1 : 0.2;
      const stripe = n > 8;
      const col = ballHex(n);
      ctx.fillStyle = stripe ? '#f7f4ea' : col;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (stripe) {
        ctx.save();
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip();
        ctx.fillStyle = col; ctx.fillRect(x - r, y - r * 0.5, r * 2, r);
        ctx.restore();
      }
      ctx.fillStyle = '#fbfbfb';
      ctx.beginPath(); ctx.arc(x, y, r * 0.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#1a1a1a';
      ctx.font = '700 ' + (r * 0.88) + 'px system-ui, -apple-system, Arial, sans-serif';
      ctx.fillText(String(n), x, y + r * 0.04);
    }
    ctx.restore();
  }

  function drawBallsBar(ctx) {
    const L = gamesLocal;
    if (!L || L.game !== 'pool' || !L.balls) return;
    const grp = L.groups || {};
    const myG = grp[myName] || '', opG = grp[L.oppName] || '';
    if (!myG && !opG) return;
    const sw = L.cw || 0, sh = L.ch || 0;
    const r = Math.max(5, Math.min(10, sw * 0.015));
    const step = r * 2.35;
    ctx.save();
    ctx.fillStyle = 'rgba(6,18,12,0.55)';
    if (myG) {
      const n = myG.length, h = (n - 1) * step + r * 2 + 10;
      const y0 = sh / 2 - ((n - 1) * step) / 2;
      roundRect(ctx, 6, y0 - r - 5, r * 2 + 10, h, r + 2);
      ctx.fill();
      drawGroupDots(ctx, myG, 6 + r + 5, y0, r, 1, true);
    }
    if (opG) {
      const n = opG.length, h = (n - 1) * step + r * 2 + 10;
      const y0 = sh / 2 - ((n - 1) * step) / 2;
      const x = sw - (r * 2 + 10) - 6;
      roundRect(ctx, x, y0 - r - 5, r * 2 + 10, h, r + 2);
      ctx.fill();
      drawGroupDots(ctx, opG, x + r + 5, y0, r, 1, true);
    }
    ctx.restore();
  }

  function drawPool(ctx) {
    const L = gamesLocal;
    const cw = L.cw, ch = L.ch, dpr = L.dpr || 1;
    const rail = PT.rail;
    const logW = PT.W + rail * 2, logH = PT.L + rail * 2;
    const m = poolMap(logW, logH);
    if (!poolBg || poolBgW !== cw || poolBgH !== ch || poolBgLand !== m.land) {
      poolBg = buildPoolBg(cw, ch, dpr); poolBgW = cw; poolBgH = ch; poolBgLand = m.land;
    }
    ctx.drawImage(poolBg, 0, 0, cw, ch);
    ctx.save();
    poolApplyMap(ctx, m, rail);
    const balls = L.balls || [];
    for (let i = balls.length - 1; i >= 1; i--) drawPoolBall(ctx, balls[i]);
    if (balls[0]) drawPoolBall(ctx, balls[0]);
    drawPoolAim(ctx);
    ctx.restore();
    drawBallsBar(ctx);
  }

  let tennisBg = null, tennisBgKey = '';

  function twGeo() {
    const L = gamesLocal;
    const sw = (L && L.cw) || 1, sh = (L && L.ch) || 1;
    return {
      sw: sw, sh: sh, cx: sw / 2,
      topY: sh * 0.085, botY: sh * 0.955,
      farHalfW: sw * 0.235, nearHalfW: sw * 0.44
    };
  }

  function tennisProj(g, mirror) {
    return (x, y, z) => {
      const ty = mirror ? (TT.H - y) : y;
      const t = Math.max(0, Math.min(1, ty / TT.H));
      const hw = g.farHalfW + (g.nearHalfW - g.farHalfW) * t;
      const sy = g.topY + t * (g.botY - g.topY);
      const sx = g.cx + (x - 0.5) * 2 * hw;
      const zs = (0.55 + 0.45 * t) * g.sh * 0.30;
      return { x: sx, y: sy - (z || 0) * zs, w: hw, t: t };
    };
  }

  function buildTennisBg(cw, ch, dpr, mirror) {
    const key = cw + 'x' + ch + 'x' + dpr + (mirror ? 'm' : 'n');
    if (tennisBg && tennisBgKey === key) return;
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(cw * dpr));
    cv.height = Math.max(1, Math.round(ch * dpr));
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = twGeo();
    const proj = tennisProj(g, mirror);
    const sw = cw, sh = ch;
    /* Arena backdrop */
    const sky = ctx.createLinearGradient(0, 0, 0, sh);
    sky.addColorStop(0, '#060b15');
    sky.addColorStop(0.55, '#0a1526');
    sky.addColorStop(1, '#152238');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, sw, sh);
    const glow = ctx.createRadialGradient(sw * 0.5, sh * 0.16, sh * 0.02, sw * 0.5, sh * 0.16, sh * 0.8);
    glow.addColorStop(0, 'rgba(76,128,208,0.18)');
    glow.addColorStop(1, 'rgba(76,128,208,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, sw, sh);
    const floor = ctx.createLinearGradient(0, sh * 0.52, 0, sh);
    floor.addColorStop(0, 'rgba(8,14,24,0)');
    floor.addColorStop(1, 'rgba(3,7,14,0.88)');
    ctx.fillStyle = floor;
    ctx.fillRect(0, sh * 0.5, sw, sh * 0.5);
    const nL = proj(0, 0, 0), nR = proj(1, 0, 0);
    const fL = proj(0, TT.H, 0), fR = proj(1, TT.H, 0);
    /* Table drop shadow */
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath();
    ctx.moveTo(fL.x + sw * 0.012, fL.y + sh * 0.018);
    ctx.lineTo(fR.x + sw * 0.012, fR.y + sh * 0.018);
    ctx.lineTo(nR.x + sw * 0.03, nR.y + sh * 0.03);
    ctx.lineTo(nL.x + sw * 0.03, nL.y + sh * 0.03);
    ctx.closePath();
    ctx.fill();
    /* Side skirt so the top reads as a real 25 mm table */
    const skirt = sh * 0.016;
    ctx.fillStyle = '#082a52';
    ctx.beginPath();
    ctx.moveTo(nL.x, nL.y); ctx.lineTo(nR.x, nR.y);
    ctx.lineTo(nR.x, nR.y + skirt); ctx.lineTo(nL.x, nL.y + skirt);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#061f3d';
    ctx.beginPath();
    ctx.moveTo(nL.x, nL.y + skirt); ctx.lineTo(nR.x, nR.y + skirt);
    ctx.lineTo(nR.x, nR.y + skirt * 0.5); ctx.lineTo(nL.x, nL.y + skirt * 0.5);
    ctx.closePath(); ctx.fill();
    /* Playing surface */
    const surf = ctx.createLinearGradient(0, fL.y, 0, nL.y);
    surf.addColorStop(0, '#155d9c');
    surf.addColorStop(0.45, '#0f4d86');
    surf.addColorStop(1, '#0b3d70');
    ctx.fillStyle = surf;
    ctx.beginPath();
    ctx.moveTo(fL.x, fL.y); ctx.lineTo(fR.x, fR.y);
    ctx.lineTo(nR.x, nR.y); ctx.lineTo(nL.x, nL.y);
    ctx.closePath(); ctx.fill();
    /* Cached sheen */
    ctx.save();
    ctx.clip();
    const sheen = ctx.createLinearGradient(fL.x, fL.y, nR.x, nR.y);
    sheen.addColorStop(0, 'rgba(255,255,255,0.09)');
    sheen.addColorStop(0.45, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.14)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, fL.y, sw, Math.max(1, nL.y - fL.y));
    ctx.restore();
    /* White perimeter + centre line */
    ctx.strokeStyle = 'rgba(248,252,255,0.95)';
    ctx.lineWidth = Math.max(1.6, sw * 0.007);
    const b1 = proj(0.025, 0.02, 0), b2 = proj(0.975, 0.02, 0);
    const b3 = proj(0.975, TT.H - 0.02, 0), b4 = proj(0.025, TT.H - 0.02, 0);
    ctx.beginPath();
    ctx.moveTo(b1.x, b1.y); ctx.lineTo(b2.x, b2.y);
    ctx.lineTo(b3.x, b3.y); ctx.lineTo(b4.x, b4.y);
    ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = 'rgba(240,248,255,0.55)';
    ctx.lineWidth = Math.max(1, sw * 0.0035);
    const c1 = proj(0.5, 0.02, 0), c2 = proj(0.5, TT.H - 0.02, 0);
    ctx.beginPath(); ctx.moveTo(c1.x, c1.y); ctx.lineTo(c2.x, c2.y); ctx.stroke();
    /* Corner accents + watermark */
    ctx.strokeStyle = 'rgba(255,214,120,0.26)';
    ctx.lineWidth = Math.max(1, sw * 0.004);
    ctx.beginPath();
    ctx.moveTo(fL.x + sw * 0.055, fL.y + sh * 0.018);
    ctx.lineTo(fL.x + sw * 0.135, fL.y + sh * 0.018);
    ctx.moveTo(fR.x - sw * 0.055, fR.y + sh * 0.018);
    ctx.lineTo(fR.x - sw * 0.135, fR.y + sh * 0.018);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,226,158,0.15)';
    ctx.font = '800 ' + Math.max(10, Math.round(sw * 0.032)) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MARAMM', g.cx, g.topY + (g.botY - g.topY) * 0.84);
    drawTennisNet(ctx, proj, g, sh);
    tennisBg = cv;
    tennisBgKey = key;
  }

  function drawTennis(ctx) {
    const L = gamesLocal;
    const g = twGeo();
    const dpr = L.dpr || 1;
    buildTennisBg(g.sw, g.sh, dpr, L.mirror);
    const proj = tennisProj(g, L.mirror);
    const b = L.ball;
    ctx.save();
    if (tennisBg) ctx.drawImage(tennisBg, 0, 0, g.sw, g.sh);
    drawTennisRings(ctx, proj, L);
    drawTennisTrail(ctx, proj, L);
    /* Paddles sorted far → near so the near one overlaps the table edge. */
    const hp = L.pads.host, gp = L.pads.guest;
    const hpj = proj(hp.x, hp.y, 0), gpj = proj(gp.x, gp.y, 0);
    const list = [
      { p: hp, pj: hpj, c1: '#ea4d63', c2: '#8d2439', pad: hp },
      { p: gp, pj: gpj, c1: '#4b8fe6', c2: '#1e4a80', pad: gp }
    ];
    list.sort((a, z) => a.pj.t - z.pj.t);
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      drawPaddle3d(ctx, it.pj, it.pj.t > 0.5, it.c1, it.c2, it.pad);
    }
    /* Ball: shadow, motion streak, rubber ball, spin seam. */
    const bp = proj(b.x, b.y, 0);
    const rr = Math.max(2.4, bp.w * 0.030);
    const z = Math.max(0, b.z);
    const spd = Math.hypot(b.vx, b.vy);
    ctx.fillStyle = 'rgba(0,0,0,' + (0.30 / (1 + z * 4)).toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(bp.x, bp.y, rr * (1.5 + z * 0.6), rr * (0.85 + z * 0.3), 0, 0, Math.PI * 2);
    ctx.fill();
    if (spd > 1.12) {
      const back = proj(b.x - b.vx * 0.02, b.y - b.vy * 0.02, z);
      ctx.strokeStyle = 'rgba(255,220,140,0.30)';
      ctx.lineWidth = Math.max(1, rr * 0.55);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(back.x, back.y); ctx.lineTo(bp.x, bp.y); ctx.stroke();
    }
    const ball = proj(b.x, b.y, z);
    const br = rr * (1 + z * 0.55);
    ctx.fillStyle = 'rgba(255,183,72,0.20)';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, br * 1.9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#f7c95e';
    ctx.beginPath(); ctx.arc(ball.x, ball.y, br, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff4d2';
    ctx.beginPath(); ctx.arc(ball.x - br * 0.22, ball.y - br * 0.26, br * 0.62, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(150,90,24,0.5)';
    ctx.lineWidth = Math.max(1, br * 0.16);
    const rot = performance.now() * 0.004 + (b.cu || 0) * 4;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, br * 0.74, rot, rot + Math.PI * 1.1);
    ctx.stroke();
    if (L.status === 'serve') {
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.007);
      ctx.strokeStyle = 'rgba(255,222,140,' + (0.22 + pulse * 0.34).toFixed(3) + ')';
      ctx.lineWidth = Math.max(1.2, br * 0.3);
      ctx.beginPath(); ctx.arc(ball.x, ball.y, br * (1.6 + pulse * 0.7), 0, Math.PI * 2); ctx.stroke();
    }
    drawTennisFx(ctx, proj, L);
    if (L.announce) {
      const remain = Math.max(0, L.announce.t - performance.now());
      const a = Math.min(1, remain / 260);
      ctx.globalAlpha = a;
      ctx.textAlign = 'center';
      ctx.font = '800 ' + Math.round((L.announce.big ? 27 : 17) * Math.max(0.8, Math.min(1.3, g.sw / 380))) + 'px system-ui, sans-serif';
      ctx.fillStyle = L.announce.big ? '#ffd76a' : 'rgba(255,238,196,0.92)';
      ctx.strokeStyle = 'rgba(10,18,30,0.85)';
      ctx.lineWidth = 4;
      const ay = g.topY + (g.botY - g.topY) * 0.26;
      ctx.strokeText(L.announce.text, g.cx, ay);
      ctx.fillText(L.announce.text, g.cx, ay);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  function drawTennisTrail(ctx, proj, L) {
    const tr = L.trail;
    if (!tr || tr.length < 2) return;
    for (let i = 0; i < tr.length; i++) {
      const q = tr[i];
      const p = proj(q.x, q.y, q.z);
      const f = (i + 1) / tr.length;
      const r = Math.max(1.4, p.w * 0.009) * (0.5 + f * 1.5);
      ctx.fillStyle = 'rgba(255,' + Math.round(168 + f * 62) + ',92,' + (0.04 + f * 0.20).toFixed(3) + ')';
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawTennisRings(ctx, proj, L) {
    const rs = L.rings;
    if (!rs || !rs.length) return;
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      const k = Math.min(1, r.life / r.max);
      const p = proj(r.x, r.y, r.z);
      const rad = p.w * (0.030 + k * (r.kind === 'bounce' ? 0.065 : 0.09));
      ctx.globalAlpha = (1 - k) * (r.kind === 'smash' ? 0.8 : 0.55);
      ctx.strokeStyle = r.kind === 'net' ? 'rgba(180,220,255,0.85)'
        : (r.kind === 'smash' ? '#ffd76a' : 'rgba(255,246,220,0.9)');
      ctx.lineWidth = Math.max(1, p.w * 0.006 * (1 - k * 0.5));
      ctx.beginPath();
      if (r.kind === 'bounce') ctx.ellipse(p.x, p.y, rad * 1.5, rad * 0.55, 0, 0, Math.PI * 2);
      else ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawTennisFx(ctx, proj, L) {
    const fx = L.fx;
    if (!fx || !fx.length) return;
    for (let i = 0; i < fx.length; i++) {
      const f = fx[i];
      const p = proj(f.x, f.y, f.z);
      const k = Math.max(0, 1 - f.life / f.max);
      ctx.globalAlpha = k;
      ctx.fillStyle = f.col;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.7, f.sz * k), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawTennisNet(ctx, proj, g, sh) {
    const a = proj(0, TT.H / 2, 0), b = proj(1, TT.H / 2, 0);
    /* Net height must match the physics (TT.netH) in the same projection,
       otherwise balls visibly pass through a too-tall mesh. */
    const nh = Math.max(3, sh * 0.30 * 0.775 * TT.netH);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(b.x, b.y - nh);
    ctx.lineTo(a.x, a.y - nh);
    ctx.closePath();
    const ng = ctx.createLinearGradient(0, a.y, 0, a.y - nh);
    ng.addColorStop(0, 'rgba(235,240,255,0.30)');
    ng.addColorStop(1, 'rgba(235,240,255,0.14)');
    ctx.fillStyle = ng;
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 22; i++) {
      const x = a.x + (b.x - a.x) * i / 22;
      ctx.beginPath();
      ctx.moveTo(x, a.y);
      ctx.lineTo(x, a.y - nh);
      ctx.stroke();
      const y = a.y - nh * i / 10;
      ctx.beginPath();
      ctx.moveTo(a.x, y);
      ctx.lineTo(b.x, y);
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = '#f4f7ff';
    ctx.lineWidth = Math.max(2, sh * 0.006);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y - nh);
    ctx.lineTo(b.x, b.y - nh);
    ctx.stroke();
    ctx.fillStyle = '#c8d2e6';
    ctx.beginPath();
    ctx.arc(a.x, a.y - nh * 0.5, Math.max(2, sh * 0.006), 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(b.x, b.y - nh * 0.5, Math.max(2, sh * 0.006), 0, Math.PI * 2);
    ctx.fill();
  }

  function drawPaddle3d(ctx, p, near, c1, c2, pad) {
    const rx = p.w * 0.175, ry = p.w * 0.125;
    const dir = near ? 1 : -1;
    const L = gamesLocal;
    const tilt = pad ? Math.max(-0.5, Math.min(0.5, (pad.vx || 0) * 0.11)) : 0;
    const ball = L && L.ball;
    const ready = pad && ball && L.status === 'rally'
      && Math.hypot(pad.x - ball.x, (pad.y - ball.y) * 0.6) < 0.34;
    ctx.save();
    if (ready) {
      const pl = 0.5 + 0.5 * Math.sin(performance.now() * 0.009);
      ctx.strokeStyle = 'rgba(255,228,150,' + (0.16 + pl * 0.22).toFixed(3) + ')';
      ctx.lineWidth = Math.max(1, rx * 0.14);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, rx * 1.45, ry * 1.45, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.translate(p.x, p.y);
    ctx.rotate(tilt);
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.beginPath();
    ctx.ellipse(0, ry * 0.9, rx * 1.1, ry * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6b4620';
    ctx.lineWidth = Math.max(3, rx * 0.26);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, dir * ry * 0.55);
    ctx.lineTo(0, dir * ry * 2.05);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,224,170,0.30)';
    ctx.lineWidth = Math.max(1, rx * 0.07);
    ctx.beginPath();
    ctx.moveTo(-rx * 0.08, dir * ry * 0.8);
    ctx.lineTo(-rx * 0.08, dir * ry * 1.85);
    ctx.stroke();
    ctx.fillStyle = c2;
    ctx.beginPath(); ctx.ellipse(0, 0, rx * 1.07, ry * 1.07, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = c1;
    ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath(); ctx.ellipse(-rx * 0.22, -ry * 0.26, rx * 0.56, ry * 0.5, -0.4, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = Math.max(1, rx * 0.07);
    ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.arc(0, 0, Math.max(1.2, rx * 0.10), 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  const gcv = $('gameCanvas');
  function screenToPool(sx, sy) {
    const rail = PT.rail;
    const logW = PT.W + rail * 2, logH = PT.L + rail * 2;
    const m = poolMap(logW, logH);
    if (m.land) {
      const ux = m.logW / 2 - (sy - m.oy) / m.s;
      const uy = m.logH / 2 + (sx - m.ox) / m.s;
      return { x: ux - rail, y: uy - rail };
    }
    return { x: (sx - m.ox) / m.s - rail, y: (sy - m.oy) / m.s - rail };
  }
  function screenToPaddle(sx, sy) {
    const L = gamesLocal, g = twGeo();
    const t = Math.max(0, Math.min(1, (sy - g.topY) / (g.botY - g.topY)));
    const hw = g.farHalfW + (g.nearHalfW - g.farHalfW) * t;
    const x = (sx - g.cx) / (2 * hw) + 0.5;
    const y = (L && L.mirror) ? TT.H * (1 - t) : TT.H * t;
    return { x: x, y: y };
  }
  function evPos(e) {
    const r = gcv.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }
  function onGamePtr(e) {
    const L = gamesLocal;
    if (!L) return;
    const q = evPos(e);
    if (L.game === 'puzzle') {
      if (L.over) return;
      if (!L.pzDrag) pzDown(q.sx, q.sy);
      else pzMove(q.sx, q.sy);
      try { gcv.setPointerCapture(e.pointerId); } catch (err) {}
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (L.game === 'tennis') {
      if (L.over || !L.targets) return;
      const meKey = (myName === L.host) ? 'host' : 'guest';
      if (e.type === 'pointerdown') L.ptrStart = { x: q.sx, y: q.sy, t: performance.now() };
      const p = screenToPaddle(q.sx, q.sy);
      const t = L.targets[meKey];
      const nx = Math.max(0.05, Math.min(TT.W - 0.05, p.x));
      const ny = (meKey === 'host')
        ? Math.max(TT.H / 2 + 0.09, Math.min(TT.H - 0.05, p.y))
        : Math.max(0.05, Math.min(TT.H / 2 - 0.09, p.y));
      const now = performance.now();
      const gap = Math.max(0.001, (now - (L.tgAt || now)) / 1000);
      if (e.type !== 'pointerdown' && gap < 0.25) {
        t.vx = Math.max(-4, Math.min(4, (nx - t.x) / gap));
        t.vy = Math.max(-4, Math.min(4, (ny - t.y) / gap));
      } else {
        t.vx = 0; t.vy = 0;
      }
      t.x = nx; t.y = ny;
      L.tgAt = now;
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (L.over) return;
    const p = screenToPool(q.sx, q.sy);
    if (L.placeMode && L.turn === myName && L.balls && L.balls[0] && L.placing) {
      const c = L.balls[0];
      c.p = 0;
      c.x = Math.max(PT.r * 1.5, Math.min(PT.W - PT.r * 1.5, p.x));
      c.y = Math.max(PT.r * 1.5, Math.min(PT.L - PT.r * 1.5, p.y));
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (L.placeMode && L.turn === myName) {
      L.placing = true;
      const c = L.balls && L.balls[0];
      if (c) {
        c.p = 0;
        c.x = Math.max(PT.r * 1.5, Math.min(PT.W - PT.r * 1.5, p.x));
        c.y = Math.max(PT.r * 1.5, Math.min(PT.L - PT.r * 1.5, p.y));
      }
      try { gcv.setPointerCapture(e.pointerId); } catch (err) {}
      if (e.cancelable) e.preventDefault();
      return;
    }
    if (L.turn !== myName || L.status === 'moving') return;
    poolTapAt(p);
    L.aiming = true;
    try { gcv.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.cancelable) e.preventDefault();
  }
  function onGameUp(e) {
    const L = gamesLocal;
    if (!L || L.over) return;
    if (L.game === 'puzzle') {
      if (!L.pzDrag) return;
      const q = evPos(e);
      pzUp(q.sx, q.sy);
      return;
    }
    if (L.game === 'tennis') {
      const meKey = (myName === L.host) ? 'host' : 'guest';
      if (L.over || L.status !== 'serve' || L.server !== meKey) return;
      /* Only a deliberate forward (upward) swipe starts a serve early; just
         repositioning the paddle lets the automatic toss happen. */
      const q = evPos(e);
      const st = L.ptrStart;
      const dy = st ? q.sy - st.y : 0;
      if (dy > -16) return;
      if (L.authority) L.serveEarly = true;
      else db.ref('games/live/serve').set({ by: myName, at: Date.now() });
      return;
    }
    if (L.game !== 'pool') return;
    if (L.placeMode && L.turn === myName) {
      const wasPlacing = !!L.placing;
      L.placing = false;
      if (wasPlacing && L.balls[0]) {
        nudgeFree(L.balls[0]);
        poolPlaceCommit();
      }
      return;
    }
    L.aiming = false;
  }
  gcv.addEventListener('pointerdown', onGamePtr);
  gcv.addEventListener('pointermove', (e) => { if (gamesLocal && (gamesLocal.game === 'tennis' || gamesLocal.game === 'puzzle' || gamesLocal.aiming || gamesLocal.placeMode)) onGamePtr(e); });
  gcv.addEventListener('pointerup', onGameUp);
  gcv.addEventListener('pointercancel', onGameUp);

  (function poolBindControls() {
    const aim = $('pcAim'), pow = $('pcPow'), shoot = $('pcShoot');
    if (aim) {
      aim.addEventListener('pointerdown', poolAimDragStart);
      aim.addEventListener('pointermove', poolAimDragMove);
      aim.addEventListener('pointerup', poolAimDragEnd);
      aim.addEventListener('pointercancel', poolAimDragEnd);
      aim.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        poolNudgeAim(e.key === 'ArrowRight' ? 0.35 : -0.35);
      });
    }
    if (pow) {
      const rearm = () => { if (gamesLocal) gamesLocal.powArmed = 0; };
      pow.addEventListener('pointerdown', rearm);
      pow.addEventListener('pointerup', rearm);
      pow.addEventListener('pointercancel', rearm);
      pow.addEventListener('input', () => { poolSetPower(pow.value); });
    }
    if (shoot) shoot.addEventListener('click', (ev) => { ev.preventDefault(); poolShootFromControls(); });
    try {
      const mq = window.matchMedia('(orientation: landscape)');
      const relayout = () => { poolControlsLayout(); };
      if (mq.addEventListener) mq.addEventListener('change', relayout);
      else if (mq.addListener) mq.addListener(relayout);
      window.addEventListener('resize', relayout);
    } catch (err) {}
  })();

  function closeDrawScreen() {
    drawLocal = null;
    const s = $('drawScreen');
    if (s) s.classList.remove('open');
    syncGameChrome();
  }

  function openDrawScreen(g) {
    if (unoLocal) closeUnoScreen();
    let fresh = false;
    if (!drawLocal || drawLocal.sid !== g.sid) {
      drawLocal = {
        sid: g.sid, host: g.host, guest: g.guest,
        meName: myName, oppName: myName === g.host ? g.guest : g.host,
        drawer: g.drawer || g.host, round: g.round || 1,
        wordSet: 0, word: '', cat: '', solved: 0, solvedBy: '', score: {},
        strokes: {}, cur: null, guess: null,
        strokeKeys: {}, appliedRound: 0,
        color: '#20242e', width: 0.009, erasing: false, fill: false,
        drawing: false, pts: null, lastPush: 0, off: null, offCtx: null, mode: '', appliedMode: '', tpl: null, appliedTpl: undefined
      };
      fresh = true;
    }
    drawLocal.iAmDrawer = (drawLocal.drawer === myName);
    $('gamesModal').classList.remove('open');
    $('gameScreen').classList.remove('open');
    $('drawScreen').classList.add('open');
    syncGameChrome();
    dwResize();
    if (fresh) dwInitTools();
    dwApply(g);
  }

  const DW_COLORS = ['#20242e', '#4a4a55', '#9aa0aa', '#ffffff', '#8b1a1a', '#e53935', '#ff5252', '#ff8a65', '#ef7d1a', '#ffb300', '#ffe066', '#aeea00', '#7cb342', '#2e7d32', '#0f8a3c', '#26c6da', '#0ea5e9', '#1f5fd0', '#3949ab', '#5b21b6', '#8a2be2', '#d81b60', '#e91e63', '#f06292'];
  const DW_SIZES = [0.004, 0.009, 0.018];

  function dwInitTools() {
    const t = $('dwTools');
    if (t.dataset.init) return;
    t.dataset.init = '1';
    let html = '<div class="dw-row">';
    for (let i = 0; i < DW_COLORS.length; i++) html += '<button type="button" class="dw-sw' + (i === 0 ? ' on' : '') + '" data-c="' + DW_COLORS[i] + '" style="background:' + DW_COLORS[i] + '"></button>';
    html += '</div><div class="dw-row">';
    for (let i = 0; i < DW_SIZES.length; i++) html += '<button type="button" class="dw-sz' + (i === 1 ? ' on' : '') + '" data-w="' + DW_SIZES[i] + '"><i style="width:' + (5 + i * 5) + 'px;height:' + (5 + i * 5) + 'px"></i></button>';
    html += '<button type="button" class="dw-tool" id="dwErase">ممحاة</button>';
    html += '<button type="button" class="dw-tool" id="dwFill">دهان</button>';
    html += '<button type="button" class="dw-tool" id="dwClear">مسح الكل</button>';
    html += '<button type="button" class="dw-tool" id="dwArtBtn">الرسمة</button>';
    html += '</div>';
    t.innerHTML = html;
    Array.prototype.forEach.call(t.querySelectorAll('.dw-sw'), (b) => {
      b.addEventListener('click', () => {
        if (!drawLocal) return;
        drawLocal.color = b.dataset.c;
        drawLocal.erasing = false;
        drawLocal.fill = false;
        Array.prototype.forEach.call(t.querySelectorAll('.dw-sw'), (x) => x.classList.remove('on'));
        b.classList.add('on');
        ['dwErase', 'dwFill'].forEach((id) => { const e = $(id); if (e) e.classList.remove('on'); });
      });
    });
    Array.prototype.forEach.call(t.querySelectorAll('.dw-sz'), (b) => {
      b.addEventListener('click', () => {
        if (!drawLocal) return;
        drawLocal.width = Number(b.dataset.w) || 0.009;
        Array.prototype.forEach.call(t.querySelectorAll('.dw-sz'), (x) => x.classList.remove('on'));
        b.classList.add('on');
      });
    });
    $('dwErase').addEventListener('click', () => {
      if (!drawLocal) return;
      drawLocal.erasing = true;
      drawLocal.fill = false;
      $('dwErase').classList.add('on');
      const f = $('dwFill'); if (f) f.classList.remove('on');
      Array.prototype.forEach.call(t.querySelectorAll('.dw-sw'), (x) => x.classList.remove('on'));
    });
    $('dwFill').addEventListener('click', () => {
      if (!drawLocal) return;
      drawLocal.fill = true;
      drawLocal.erasing = false;
      $('dwFill').classList.add('on');
      const e = $('dwErase'); if (e) e.classList.remove('on');
    });
    $('dwClear').addEventListener('click', () => {
      if (!drawLocal) return;
      db.ref('games/live/strokes').remove();
      db.ref('games/live/cur').remove();
      drawLocal.strokeKeys = {};
      drawLocal.strokes = {};
      drawLocal.cur = null;
      dwClearOff();
      dwRenderAll();
    });
    $('dwArtBtn').addEventListener('click', () => { dwOpenArtPicker(); });
  }

  function dwHexRgb(hex) {
    const h = String(hex || '').replace('#', '');
    const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(v, 16);
    if (isNaN(n)) return { r: 0, g: 0, b: 0 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }

  function dwFloodFill(L, nx, ny, hex) {
    const ctx = L.offCtx, cvs = L.off;
    if (!ctx || !cvs) return;
    const W = cvs.width, H = cvs.height;
    const sx = Math.round(nx * W), sy = Math.round(ny * H);
    if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    const si = (sy * W + sx) * 4;
    const tr = d[si], tg = d[si + 1], tb = d[si + 2], ta = d[si + 3];
    const col = dwHexRgb(hex);
    if (ta === 255 && tr === col.r && tg === col.g && tb === col.b) return;
    const tol = 48, t2 = tol * tol * 4;
    const match = (i) => {
      const dr = d[i] - tr, dg = d[i + 1] - tg, db = d[i + 2] - tb, da = d[i + 3] - ta;
      return dr * dr + dg * dg + db * db + da * da <= t2;
    };
    const seen = new Uint8Array(W * H);
    const stack = [sx, sy];
    while (stack.length) {
      const y = stack.pop(), x = stack.pop();
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      let p = y * W + x;
      if (seen[p] || !match(p * 4)) continue;
      let x1 = x;
      while (x1 > 0 && !seen[y * W + x1 - 1] && match((y * W + x1 - 1) * 4)) x1--;
      let x2 = x;
      while (x2 < W - 1 && !seen[y * W + x2 + 1] && match((y * W + x2 + 1) * 4)) x2++;
      for (let xx = x1; xx <= x2; xx++) {
        p = y * W + xx;
        seen[p] = 1;
        const i2 = p * 4;
        d[i2] = col.r; d[i2 + 1] = col.g; d[i2 + 2] = col.b; d[i2 + 3] = 255;
        if (y > 0) { const up = (y - 1) * W + xx; if (!seen[up] && match(up * 4)) stack.push(xx, y - 1); }
        if (y < H - 1) { const dn = (y + 1) * W + xx; if (!seen[dn] && match(dn * 4)) stack.push(xx, y + 1); }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function dwApplyOp(L, s) {
    if (!L || !L.offCtx || !s) return;
    if (s.t === 'fill') { dwFloodFill(L, Number(s.x) || 0, Number(s.y) || 0, s.c); return; }
    dwDrawStroke(L.offCtx, s.c, Number(s.w) || 0.007, s.p, L.cw, L.ch);
  }

  function dwResize() {
    const c = $('drawCanvas');
    if (!c || !drawLocal) return;
    const st = c.parentElement;
    const avail = $('drawScreen').clientHeight || window.innerHeight;
    const w0 = st.clientWidth;
    if (w0 > 2) {
      let h0 = Math.round(w0 * 2 / 3);
      let maxH = avail - 240;
      if (maxH < 140) maxH = 140;
      if (h0 > maxH) h0 = maxH;
      st.style.height = h0 + 'px';
    }
    const w = st.clientWidth, h = st.clientHeight;
    if (w < 2 || h < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (drawLocal.cw === w && drawLocal.ch === h && drawLocal.dpr === dpr && drawLocal.off && drawLocal.offCtx) return;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    drawLocal.cw = w;
    drawLocal.ch = h;
    drawLocal.dpr = dpr;
    if (!drawLocal.off) drawLocal.off = document.createElement('canvas');
    drawLocal.off.width = c.width;
    drawLocal.off.height = c.height;
    drawLocal.offCtx = drawLocal.off.getContext('2d');
    dwRebuildOff();
  }

  function dwStrokePath(ctx, pts, w, h) {
    if (!pts || !pts.length) return;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0] * w, pts[0][1] * h, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0] * w, pts[i][1] * h);
    ctx.stroke();
  }

  function dwDrawStroke(ctx, color, width, pts, w, h) {
    if (!ctx || !pts || !pts.length) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(1, width * w);
    dwStrokePath(ctx, pts, w, h);
    ctx.restore();
  }

  const DW_ART = [
    ['بيت', [['poly',12,46,88,46,50,16],['rect',22,46,56,42],['rect',44,66,12,22],['rect',28,54,14,13],['line',6,88,94,88]]],
    ['شمس', [['circle',50,50,19],['line',76,50,91,50],['line',24,50,9,50],['line',50,24,50,9],['line',50,76,50,91],['line',68,32,79,21],['line',32,32,21,21],['line',68,68,79,79],['line',32,68,21,79],['circle',43,45,3],['circle',57,45,3],['path','M 42,56 Q 50,65 58,56']]],
    ['قمر', [['circle',50,50,25],['circle',40,41,6],['circle',60,56,8],['circle',47,66,4],['poly',12,18,14,23,19,25,14,27,12,32,10,27,5,25,10,23],['poly',88,58,89,62,93,63,89,64,88,68,87,64,83,63,87,62]]],
    ['نجمة', [['poly',50,10,60,38,90,39,66,57,75,86,50,69,25,86,34,57,10,39,40,38],['poly',14,8,16.5,14.6,23.5,14.9,18,19.3,19.9,26.1,14,22.2,8.1,26.1,10,19.3,4.5,14.9,11.5,14.6],['poly',84,71,86.2,76.9,92.6,77.2,87.6,81.2,89.3,87.3,84,83.8,78.7,87.3,80.4,81.2,75.4,77.2,81.8,76.9]]],
    ['سحابة', [['path','M 25,70 Q 8,70 10,56 Q 12,44 26,46 Q 30,30 46,32 Q 62,28 68,44 Q 86,42 88,56 Q 90,70 74,70 Z'],['ellipse',30,80,3,5],['ellipse',50,84,3,5],['ellipse',70,80,3,5]]],
    ['قوس قزح', [['path','M 8,78 Q 50,-14 92,78 L 80,78 Q 50,4 20,78 Z'],['path','M 20,78 Q 50,4 80,78 L 68,78 Q 50,22 32,78 Z'],['path','M 32,78 Q 50,22 68,78 L 56,78 Q 50,44 44,78 Z'],['line',6,80,94,80]]],
    ['وردة', [['circle',50,42,6],['circle',63,42,9],['circle',56,53,9],['circle',44,53,9],['circle',37,42,9],['circle',44,31,9],['circle',56,31,9],['line',50,54,50,88],['path','M 50,68 Q 32,60 28,72 Q 38,80 50,68 Z'],['path','M 50,78 Q 68,70 72,82 Q 62,90 50,78 Z']]],
    ['شجرة', [['path','M 22,58 Q 12,58 12,46 Q 12,34 26,34 Q 30,18 48,18 Q 68,18 72,34 Q 88,34 88,48 Q 88,58 76,58 Z'],['rect',45,58,10,26],['line',10,88,90,88],['circle',36,40,5],['circle',63,38,5],['circle',48,52,5]]],
    ['صبار', [['poly',28,76,72,76,67,92,33,92],['rect',44,30,12,46],['path','M 44,50 L 34,50 Q 29,50 29,45 L 29,38'],['path','M 56,42 L 66,42 Q 71,42 71,47 L 71,54'],['circle',50,26,5],['line',30,84,70,84]]],
    ['تفاحة', [['path','M 50,26 Q 62,16 72,24 Q 84,34 80,56 Q 76,80 60,84 Q 52,86 50,82 Q 48,86 40,84 Q 24,80 20,56 Q 16,34 28,24 Q 38,16 50,26 Z'],['line',50,26,50,14],['path','M 50,18 Q 60,8 70,12 Q 62,22 50,18 Z']]],
    ['موزة', [['path','M 16,30 Q 20,58 40,72 Q 60,86 84,80 Q 88,66 76,64 Q 56,62 42,46 Q 30,32 30,20 Q 20,16 16,30 Z'],['circle',28,42,3.5],['circle',45,60,3.5],['circle',62,70,3.5]]],
    ['بطيخة', [['path','M 10,78 Q 10,38 50,36 Q 90,38 90,78 Z'],['path','M 18,78 Q 18,46 50,44 Q 82,46 82,78'],['ellipse',38,60,3,4],['ellipse',50,68,3,4],['ellipse',62,60,3,4],['ellipse',44,72,3,4],['ellipse',56,72,3,4]]],
    ['برتقالة', [['circle',50,54,30],['line',50,54,50,24],['line',50,54,76,70],['line',50,54,24,70],['line',50,24,50,16],['path','M 50,20 Q 58,8 70,12 Q 62,24 50,20 Z']]],
    ['جزر', [['poly',38,28,62,28,50,88],['line',50,28,38,10],['line',50,28,50,6],['line',50,28,62,10],['line',44,46,54,46],['line',46,60,56,60],['line',48,72,56,72]]],
    ['آيس كريم', [['poly',34,56,66,56,50,92],['circle',50,48,15],['circle',38,34,11],['circle',62,34,11],['circle',50,20,5],['line',50,15,54,8]]],
    ['كيكة', [['line',10,88,90,88],['rect',22,64,56,24],['rect',22,54,56,10],['line',36,54,36,38],['ellipse',36,33,3,6],['line',50,54,50,34],['ellipse',50,29,3,6],['line',64,54,64,38],['ellipse',64,33,3,6]]],
    ['دونات', [['circle',50,50,34],['circle',50,50,26],['circle',50,50,13],['line',40,28,44,33],['line',66,30,62,35],['line',74,58,68,56],['line',34,68,40,64],['line',58,74,54,68],['line',26,46,32,46]]],
    ['بيتزا', [['poly',50,10,88,84,12,84],['circle',40,62,5],['circle',60,66,5],['circle',50,46,5],['circle',52,74,4],['line',22,74,78,74]]],
    ['كوب', [['poly',30,36,70,36,66,86,34,86],['line',28,36,72,36],['path','M 70,48 Q 86,50 84,64 Q 82,76 66,76'],['path','M 40,26 Q 36,18 42,12'],['path','M 54,26 Q 50,18 56,12'],['circle',50,58,9],['path','M 45,58 Q 50,64 55,58']]],
    ['كتاب', [['path','M 50,26 Q 34,18 18,24 L 18,78 Q 34,72 50,80 Z'],['path','M 50,26 Q 66,18 82,24 L 82,78 Q 66,72 50,80 Z'],['line',26,36,42,34],['line',26,48,42,46],['line',26,60,42,58],['poly',62,28,72,31,72,64,67,57,62,61]]],
    ['قلم', [['poly',26,74,62,20,74,28,38,82],['poly',26,74,38,82,22,86],['poly',62,20,70,12,78,18,74,28],['line',34,68,44,74]]],
    ['حقيبة', [['rect',24,46,52,40],['path','M 38,46 Q 38,28 50,28 Q 62,28 62,46'],['line',24,60,76,60],['rect',46,56,8,9]]],
    ['ساعة', [['circle',50,54,30],['circle',50,54,25],['line',50,54,50,36],['line',50,54,63,62],['circle',50,54,2.5],['circle',26,24,9],['circle',74,24,9],['line',31,30,36,36],['line',69,30,64,36]]],
    ['مصباح', [['poly',32,52,68,52,74,26,26,26],['circle',50,60,9],['line',50,52,50,58],['rect',40,84,20,6],['line',50,84,50,69],['line',30,14,34,20],['line',50,10,50,16],['line',70,14,66,20]]],
    ['مفتاح', [['circle',50,26,13],['circle',50,26,5],['line',50,39,50,84],['rect',50,64,13,7],['rect',50,76,11,7]]],
    ['تاج', [['poly',18,72,18,34,34,52,50,26,66,52,82,34,82,72],['line',18,58,82,58],['circle',18,30,4],['circle',50,22,4],['circle',82,30,4],['circle',34,64,3],['circle',50,64,3],['circle',66,64,3]]],
    ['هدية', [['rect',18,34,64,10],['rect',24,44,52,40],['line',50,34,50,84],['path','M 50,34 Q 34,16 26,26 Q 30,38 50,34 Z'],['path','M 50,34 Q 66,16 74,26 Q 70,38 50,34 Z']]],
    ['بالون', [['ellipse',50,38,24,28],['poly',46,66,54,66,50,73],['path','M 50,73 Q 44,82 50,92'],['path','M 38,28 Q 33,38 36,48'],['ellipse',24,58,14,16],['poly',21,74,27,74,24,78],['path','M 24,78 Q 20,86 24,94']]],
    ['طائرة ورقية', [['poly',50,4,82,38,50,80,18,38],['line',50,4,50,80],['line',18,38,82,38],['poly',44,82,56,82,50,92],['poly',44,94,56,94,50,100]]],
    ['مظلة', [['path','M 10,52 Q 10,14 50,14 Q 90,14 90,52 Z'],['line',50,14,10,52],['line',50,14,30,52],['line',50,14,70,52],['line',50,14,90,52],['line',50,52,50,84],['path','M 50,84 Q 50,94 40,94 Q 32,94 34,86']]],
    ['قبعة', [['path','M 26,70 Q 26,30 50,30 Q 74,30 74,70'],['ellipse',50,70,36,9],['line',26,58,74,58]]],
    ['نظارة', [['circle',28,52,16],['circle',72,52,16],['path','M 44,48 Q 50,44 56,48'],['line',12,46,4,42],['line',88,46,96,42]]],
    ['كرة قدم', [['circle',50,50,34],['poly',50,38,61,46,57,60,43,60,39,46],['line',50,38,50,16],['line',61,46,82,39.5],['line',57,60,70,77.5],['line',43,60,30,77.5],['line',39,46,18,39.5]]],
    ['جيتار', [['ellipse',50,66,24,22],['ellipse',50,42,19,16],['circle',50,64,7],['rect',46,12,8,26],['rect',42,4,16,9],['line',48,72,48,20],['line',52,72,52,20]]],
    ['كاميرا', [['rect',14,36,72,44],['circle',50,58,16],['circle',50,58,8],['rect',40,26,22,10],['rect',66,26,16,10],['rect',66,42,14,8]]],
    ['هاتف', [['rect',32,10,36,80],['rect',38,20,24,54],['circle',50,82,4],['line',44,15,56,15]]],
    ['سيارة', [['path','M 12,68 L 16,50 Q 20,44 30,44 L 70,44 Q 80,44 84,50 L 88,68 Z'],['path','M 30,44 L 38,30 L 62,30 L 70,44'],['line',50,30,50,44],['circle',28,72,10],['circle',72,72,10]]],
    ['حافلة', [['rect',12,32,76,48],['rect',18,38,16,16],['rect',40,38,16,16],['rect',62,38,14,16],['line',60,56,60,80],['circle',28,84,8],['circle',72,84,8],['line',8,88,92,88]]],
    ['قطار', [['rect',18,40,40,34],['rect',42,26,16,16],['rect',22,28,8,12],['circle',28,20,6],['circle',40,12,6],['circle',28,78,7],['circle',46,78,7],['rect',66,46,26,28],['circle',72,78,6],['circle',88,78,6],['line',6,88,96,88]]],
    ['طائرة', [['ellipse',50,50,10,38],['poly',50,44,12,62,12,68,50,58],['poly',50,44,88,62,88,68,50,58],['poly',50,80,34,90,34,96,50,88],['poly',50,80,66,90,66,96,50,88],['circle',50,14,5]]],
    ['صاروخ', [['path','M 50,6 Q 62,24 62,58 L 38,58 Q 38,24 50,6 Z'],['poly',38,44,22,68,38,62],['poly',62,44,78,68,62,62],['circle',50,32,7],['path','M 42,60 Q 50,88 58,60']]],
    ['باخرة', [['poly',14,60,86,60,76,80,24,80],['rect',30,48,40,12],['rect',42,32,12,16],['circle',38,54,3],['circle',50,54,3],['circle',62,54,3],['path','M 6,86 Q 16,80 26,86 Q 36,92 46,86 Q 56,80 66,86 Q 76,92 94,86']]],
    ['دراجة', [['circle',26,64,18],['circle',74,64,18],['line',26,64,50,38],['line',50,38,74,64],['line',26,64,50,64],['line',50,64,50,38],['line',50,38,42,30],['line',42,30,36,30],['poly',44,36,58,36,56,32,46,32],['circle',50,64,4]]],
    ['قطة', [['circle',50,52,26],['poly',30,38,22,12,46,28],['poly',70,38,78,12,54,28],['circle',41,48,4],['circle',59,48,4],['poly',46,58,54,58,50,63],['path','M 50,63 Q 44,69 40,63'],['path','M 50,63 Q 56,69 60,63'],['line',26,52,10,48],['line',26,57,10,59],['line',74,52,90,48],['line',74,57,90,59]]],
    ['كلب', [['circle',50,52,25],['path','M 30,32 Q 12,36 14,58 Q 24,64 32,52'],['path','M 70,32 Q 88,36 86,58 Q 76,64 68,52'],['circle',42,48,4],['circle',58,48,4],['ellipse',50,60,7,5],['path','M 44,70 Q 50,80 56,70'],['path','M 48,68 Q 50,78 52,68']]],
    ['أرنب', [['circle',50,58,22],['ellipse',41,26,7,20],['ellipse',59,26,7,20],['ellipse',41,26,3,13],['ellipse',59,26,3,13],['circle',43,54,3],['circle',57,54,3],['poly',46,62,54,62,50,67],['rect',46,68,8,8],['line',50,68,50,76]]],
    ['دب', [['circle',50,54,25],['circle',28,30,11],['circle',72,30,11],['circle',28,30,5],['circle',72,30,5],['circle',42,50,4],['circle',58,50,4],['ellipse',50,60,8,6],['line',50,66,50,70],['path','M 50,70 Q 44,76 40,70'],['path','M 50,70 Q 56,76 60,70']]],
    ['بومة', [['path','M 50,16 Q 82,22 82,56 Q 82,86 50,86 Q 18,86 18,56 Q 18,22 50,16 Z'],['poly',24,24,20,8,38,20],['poly',76,24,80,8,62,20],['circle',38,46,12],['circle',62,46,12],['circle',38,46,4],['circle',62,46,4],['poly',46,58,54,58,50,66],['path','M 30,72 Q 38,78 46,74'],['path','M 70,72 Q 62,78 54,74']]],
    ['فراشة', [['ellipse',50,50,4,26],['path','M 50,26 Q 44,14 38,10'],['path','M 50,26 Q 56,14 62,10'],['circle',37,8,3],['circle',63,8,3],['path','M 46,36 Q 24,6 12,28 Q 10,46 46,48 Z'],['path','M 54,36 Q 76,6 88,28 Q 90,46 54,48 Z'],['path','M 46,52 Q 22,56 18,72 Q 24,86 46,66 Z'],['path','M 54,52 Q 78,56 82,72 Q 76,86 54,66 Z']]],
    ['سمكة', [['path','M 18,50 Q 40,20 66,32 Q 82,40 88,50 Q 82,60 66,68 Q 40,80 18,50 Z'],['poly',18,50,2,32,2,68],['circle',68,44,4],['path','M 76,52 Q 80,56 76,58'],['path','M 46,42 Q 52,50 46,58'],['path','M 58,40 Q 64,50 58,60'],['circle',86,28,4],['circle',92,18,3]]]
  ];

  function dwArtPath(ctx, d) {
    const toks = String(d).match(/[a-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
    let i = 0, cmd = '', cx = 0, cy = 0, sx = 0, sy = 0;
    const N = () => parseFloat(toks[i++]);
    while (i < toks.length) {
      const t = toks[i];
      if (/[a-z]/i.test(t)) { cmd = t; i++; }
      const up = cmd.toUpperCase();
      const rel = cmd !== up;
      const ax = (v) => (rel ? cx + v : v);
      const ay = (v) => (rel ? cy + v : v);
      if (up === 'M') { const x = ax(N()), y = ay(N()); ctx.moveTo(x, y); cx = x; cy = y; sx = x; sy = y; cmd = rel ? 'l' : 'L'; }
      else if (up === 'L') { const x = ax(N()), y = ay(N()); ctx.lineTo(x, y); cx = x; cy = y; }
      else if (up === 'H') { const x = ax(N()); ctx.lineTo(x, cy); cx = x; }
      else if (up === 'V') { const y = ay(N()); ctx.lineTo(cx, y); cy = y; }
      else if (up === 'Q') { const x1 = ax(N()), y1 = ay(N()), x = ax(N()), y = ay(N()); ctx.quadraticCurveTo(x1, y1, x, y); cx = x; cy = y; }
      else if (up === 'C') { const x1 = ax(N()), y1 = ay(N()), x2 = ax(N()), y2 = ay(N()), x = ax(N()), y = ay(N()); ctx.bezierCurveTo(x1, y1, x2, y2, x, y); cx = x; cy = y; }
      else if (up === 'Z') { ctx.closePath(); cx = sx; cy = sy; }
      else { i++; }
    }
  }

  function dwArtShape(ctx, sh) {
    const t = sh[0];
    ctx.beginPath();
    if (t === 'circle') ctx.arc(sh[1], sh[2], sh[3], 0, Math.PI * 2);
    else if (t === 'ellipse') ctx.ellipse(sh[1], sh[2], sh[3], sh[4], 0, 0, Math.PI * 2);
    else if (t === 'rect') ctx.rect(sh[1], sh[2], sh[3], sh[4]);
    else if (t === 'poly') { ctx.moveTo(sh[1], sh[2]); for (let i = 3; i < sh.length - 1; i += 2) ctx.lineTo(sh[i], sh[i + 1]); ctx.closePath(); }
    else if (t === 'line') { ctx.moveTo(sh[1], sh[2]); for (let i = 3; i < sh.length - 1; i += 2) ctx.lineTo(sh[i], sh[i + 1]); }
    else if (t === 'path') { dwArtPath(ctx, sh[1]); }
    ctx.stroke();
  }

  function dwDrawArt(ctx, art, w, h) {
    if (!art || !art[1]) return;
    const s = Math.min(w, h) * 0.9 / 100;
    ctx.save();
    ctx.translate((w - 100 * s) / 2, (h - 100 * s) / 2);
    ctx.scale(s, s);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#2b2338';
    ctx.lineWidth = Math.max(2.3, Math.min(w, h) * 0.0075) / s;
    const list = art[1];
    for (let i = 0; i < list.length; i++) dwArtShape(ctx, list[i]);
    ctx.restore();
  }

  let dwArtPickCache = '';
  function dwArtPickerHtml() {
    if (!dwArtPickCache) {
      let s = '<div class="dw-art"><h4>اختر الرسمة يلي بدك تلونها</h4><p>اضغط على أي رسمة — بتظهر عند الطرفين</p><div class="dw-art-grid">';
      for (let i = 0; i < DW_ART.length; i++) {
        s += '<button type="button" class="dw-art-i" data-i="' + i + '"><canvas width="132" height="132" data-a="' + i + '"></canvas><span>' + escapeHtml(DW_ART[i][0]) + '</span></button>';
      }
      s += '</div></div>';
      dwArtPickCache = s;
    }
    return dwArtPickCache;
  }
  function dwArtPaintThumbs(root) {
    const cs = root.querySelectorAll('canvas[data-a]');
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      if (c.dataset.done) continue;
      c.dataset.done = '1';
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      dwDrawArt(ctx, DW_ART[Number(c.dataset.a)], c.width, c.height);
    }
  }
  function dwBindArtPicker(root) {
    const L = drawLocal;
    if (L && L.tpl !== null && L.tpl !== undefined) {
      const cur = root.querySelector('.dw-art-i[data-i="' + Number(L.tpl) + '"]');
      if (cur) cur.classList.add('on');
    }
    const bs = root.querySelectorAll('.dw-art-i');
    for (let i = 0; i < bs.length; i++) bs[i].addEventListener('click', () => dwChooseArt(Number(bs[i].dataset.i)));
  }
  function dwChooseArt(i) {
    gameSound(720, 0.08, 'triangle', 0.08);
    db.ref('games/live').update({ tpl: i, strokes: null, cur: null });
  }
  function dwHasArt(L) {
    return !!(L && L.tpl !== null && L.tpl !== undefined && DW_ART[Number(L.tpl)]);
  }
  function dwOpenArtPicker() {
    if (drawLocal && drawLocal.mode === 'color') db.ref('games/live').update({ tpl: null, strokes: null, cur: null });
  }

  function dwTemplate() {
    const L = drawLocal;
    if (!L || !L.offCtx || L.mode !== 'color') return;
    const o = L.offCtx, w = L.cw, h = L.ch;
    if (!w || !h) return;
    o.save();
    o.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    if (dwHasArt(L)) dwDrawArt(o, DW_ART[Number(L.tpl)], w, h);
    o.restore();
  }

  function dwClearOff() {
    const L = drawLocal;
    if (!L || !L.offCtx) return;
    const o = L.offCtx;
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.clearRect(0, 0, L.off.width, L.off.height);
    o.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    dwTemplate();
  }

  function dwRebuildOff() {
    const L = drawLocal;
    if (!L || !L.offCtx) return;
    const o = L.offCtx;
    o.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    o.clearRect(0, 0, L.cw, L.ch);
    dwTemplate();
    for (const k in L.strokes) {
      const s = L.strokes[k];
      if (s) dwApplyOp(L, s);
    }
  }

  function dwRenderAll() {
    const L = drawLocal, c = $('drawCanvas');
    if (!L || !c || !L.cw) return;
    const ctx = c.getContext('2d');
    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.clearRect(0, 0, L.cw, L.ch);
    if (L.off) ctx.drawImage(L.off, 0, 0, L.cw, L.ch);
    let cur = null;
    if (L.iAmDrawer || L.mode) {
      if (L.drawing && L.pts) cur = { c: L.erasing ? '#fbfbfd' : L.color, w: L.erasing ? L.width * 2.4 : L.width, p: L.pts };
    } else cur = L.cur;
    if (cur && cur.p && cur.p.length) dwDrawStroke(ctx, cur.c, Number(cur.w) || 0.007, cur.p, L.cw, L.ch);
  }

  function dwApply(g) {
    const L = drawLocal;
    if (!L) return;
    L.host = g.host;
    L.guest = g.guest;
    L.drawer = g.drawer || L.host;
    L.round = g.round || 1;
    L.wordSet = g.wordSet ? 1 : 0;
    L.word = g.word || '';
    L.cat = g.cat || '';
    L.solved = g.solved ? 1 : 0;
    L.solvedBy = g.solvedBy || '';
    L.score = g.score || {};
    L.guess = g.guess || null;
    L.mode = g.mode || '';
    L.chat = g.chat || {};
    L.tpl = (g.tpl === null || g.tpl === undefined) ? null : Number(g.tpl);
    L.iAmDrawer = (L.drawer === myName);
    if (L.mode !== L.appliedMode) {
      L.appliedMode = L.mode;
      L.appliedTpl = L.tpl;
      L.strokes = {};
      L.strokeKeys = {};
      L.cur = null;
      dwClearOff();
      if (L.mode === 'color') { L.fill = true; L.erasing = false; }
    }
    if (L.tpl !== L.appliedTpl) {
      L.appliedTpl = L.tpl;
      L.strokes = {};
      L.strokeKeys = {};
      L.cur = null;
      dwClearOff();
    }
    if (L.round !== L.appliedRound) {
      L.appliedRound = L.round;
      L.strokes = {};
      L.strokeKeys = {};
      L.cur = null;
      dwClearOff();
    }
    const strokes = g.strokes || {};
    if (!Object.keys(strokes).length && Object.keys(L.strokeKeys).length) {
      L.strokes = {};
      L.strokeKeys = {};
      dwClearOff();
    }
    for (const k in strokes) {
      if (L.strokeKeys[k]) continue;
      L.strokeKeys[k] = 1;
      const s = strokes[k];
      L.strokes[k] = s;
      dwApplyOp(L, s);
    }
    if (!L.iAmDrawer) L.cur = g.cur || null;
    dwRenderAll();
    dwChrome();
  }

  function dwChrome() {
    const L = drawLocal;
    if (!L) return;
    const sc = L.score || {};
    $('dwScore').textContent = (sc[myName] || 0) + ' : ' + (sc[L.oppName] || 0);
    const wordEl = $('dwWord'), tools = $('dwTools'), guess = $('dwGuess'), over = $('dwOver');
    const solved = !!L.solved;
    if (L.mode) {
      tools.style.display = 'flex';
      guess.hidden = false;
      const dInp = $('dwInput'), dSend = $('dwSend');
      if (dInp) dInp.placeholder = 'اكتب رسالتك للطرف الآخر...';
      if (dSend) dSend.textContent = 'إرسال';
      const fb = $('dwFill');
      if (L.mode === 'color' && fb && !fb.classList.contains('on')) { fb.classList.add('on'); const eb = $('dwErase'); if (eb) eb.classList.remove('on'); }
      if (L.mode === 'color' && !dwHasArt(L)) {
        wordEl.innerHTML = 'اختاروا الرسمة';
        if (!over.classList.contains('grow')) {
          over.className = 'dw-over show grow';
          over.innerHTML = dwArtPickerHtml();
          dwArtPaintThumbs(over);
          dwBindArtPicker(over);
        }
      } else {
        wordEl.innerHTML = L.mode === 'color' ? 'لوّنوا معاً — اختاروا لون واضغطوا على أي شكل' : 'ارسموا معاً — الكل يقدر يرسم';
        over.className = 'dw-over';
        over.innerHTML = '';
      }
    } else if (!L.wordSet) {
      wordEl.innerHTML = L.iAmDrawer ? 'اختر كلمة ثم ابدأ الرسم' : 'بانتظار أن يختار الراسم كلمة…';
      tools.style.display = 'none';
      guess.hidden = true;
      over.className = 'dw-over' + (L.iAmDrawer ? ' show' : '');
      over.innerHTML = L.iAmDrawer ? dwChooserHtml() : '';
      dwBindChooser();
    } else if (solved) {
      wordEl.innerHTML = 'انتهت الجولة';
      tools.style.display = 'none';
      guess.hidden = true;
      over.className = 'dw-over show';
      over.innerHTML = '<h4>' + (L.solvedBy === myName ? 'عرفت الكلمة!' : 'خمّنها ' + escapeHtml(L.solvedBy || 'الطرف الآخر')) + '</h4><p>الكلمة: ' + escapeHtml(L.word) + '</p><div class="gs-actions"><button type="button" id="dwNext">جولة جديدة</button><button type="button" class="ghost" id="dwExit2">خروج</button></div>';
      $('dwNext').onclick = () => dwNewRound();
      $('dwExit2').onclick = () => leaveGame();
    } else {
      wordEl.innerHTML = L.iAmDrawer
        ? 'ارسم: <b>' + escapeHtml(L.word) + '</b>' + (L.cat ? ' <span style="color:#9d8fb8;font-size:12px">' + escapeHtml(L.cat) + '</span>' : '')
        : 'خمّن الرسمة' + (L.word ? ' · ' + L.word.length + ' أحرف' : '');
      tools.style.display = L.iAmDrawer ? 'flex' : 'none';
      guess.hidden = L.iAmDrawer;
      const gi = $('dwInput'); if (gi) gi.placeholder = 'اكتب تخمينك...';
      over.className = 'dw-over';
      over.innerHTML = '';
    }
    const log = $('dwLog');
    if (L.guess && L.guess.text) {
      log.innerHTML = (L.guess.ok ? '<b>صح!</b> ' : '') + escapeHtml(L.guess.by || '') + ': ' + escapeHtml(L.guess.text);
    } else log.innerHTML = '';
    dwRenderChat(L);
  }

  function dwChooserHtml() {
    return '<div class="dw-pick"><h4>اكتب أو اختر كلمة</h4><p>والطرف الآخر يخمّن</p><button type="button" class="dw-big" id="dwRand">كلمة عشوائية</button><div class="dw-custom"><input type="text" id="dwCustom" placeholder="أو اكتب كلمتك..." maxlength="18" autocomplete="off" /><button type="button" id="dwCustomGo">ابدأ</button></div><div class="dw-co"><button type="button" class="dw-big alt" id="dwCo">رسم سوا</button><button type="button" class="dw-big alt" id="dwColor">تلوين سوا</button></div></div>';
  }
  function dwBindChooser() {
    const r = $('dwRand');
    if (r) r.onclick = () => { const w = DRAW_WORDS[Math.floor(Math.random() * DRAW_WORDS.length)]; if (w) dwStartWord(w[0], w[1]); };
    const go = $('dwCustomGo');
    if (go) go.onclick = () => { const el = $('dwCustom'); const v = el ? el.value.trim() : ''; if (v) dwStartWord(v, ''); };
    const inp = $('dwCustom');
    if (inp) inp.onkeydown = (e) => { if (e.key === 'Enter') { const v = inp.value.trim(); if (v) dwStartWord(v, ''); } };
    const co = $('dwCo'); if (co) co.onclick = () => dwStartCo('co');
    const cl = $('dwColor'); if (cl) cl.onclick = () => dwStartCo('color');
  }
  function dwStartCo(mode) {
    gameSound(700, 0.08, 'triangle', 0.08);
    db.ref('games/live').update({ mode: mode, wordSet: 1, word: '', cat: '', solved: 0, solvedBy: '', guess: null, cur: null, strokes: null, tpl: null, chat: null });
  }
  function dwStartWord(word, cat) {
    const w = String(word || '').trim();
    if (!w) return;
    db.ref('games/live').update({ mode: '', word: w, cat: cat || '', wordSet: 1, solved: 0, solvedBy: '', guess: null, cur: null, strokes: null, tpl: null });
    gameSound(700, 0.08, 'triangle', 0.08);
  }
  function dwNewRound() {
    const L = drawLocal;
    if (!L) return;
    const next = (L.drawer === L.host) ? L.guest : L.host;
    db.ref('games/live').update({ mode: '', round: (L.round || 1) + 1, drawer: next, word: '', cat: '', wordSet: 0, solved: 0, solvedBy: '', guess: null, cur: null, strokes: null, tpl: null });
    gameSound(520, 0.09, 'sine', 0.08);
  }
  function dwChatSend() {
    const inp = $('dwInput');
    if (!inp) return;
    const text = String(inp.value || '').trim();
    if (!text) return;
    inp.value = '';
    const ref = db.ref('games/live/chat');
    ref.push({ by: myName, t: text.slice(0, 200), ts: Date.now() });
    ref.once('value', (snap) => {
      const v = snap.val() || {};
      const keys = Object.keys(v).sort();
      if (keys.length > 40) {
        const upd = {};
        for (let i = 0; i < keys.length - 40; i++) upd[keys[i]] = null;
        ref.update(upd);
      }
    });
    gameSound(680, 0.05, 'triangle', 0.05);
  }
  function dwRenderChat(L) {
    const box = $('dwChat');
    if (!box) return;
    const on = (L.mode === 'co' || L.mode === 'color');
    box.classList.toggle('show', on);
    if (!on) { box.innerHTML = ''; return; }
    const chat = L.chat || {};
    const keys = Object.keys(chat).sort();
    let html = '';
    for (let i = 0; i < keys.length; i++) {
      const m = chat[keys[i]];
      if (!m || !m.t) continue;
      const mine = m.by === myName;
      html += '<div class="dw-msg' + (mine ? ' mine' : '') + '">' + (mine ? '' : '<b>' + escapeHtml(m.by || '') + '</b>') + escapeHtml(m.t) + '</div>';
    }
    box.innerHTML = html;
    box.scrollTop = box.scrollHeight;
  }

  function dwSendGuess() {
    const L = drawLocal;
    if (!L) return;
    if (L.mode === 'co' || L.mode === 'color') { dwChatSend(); return; }
    if (L.iAmDrawer || !L.wordSet || L.solved) return;
    const inp = $('dwInput');
    const text = String(inp.value || '').trim();
    if (!text) return;
    inp.value = '';
    const ok = guessOk(text, L.word);
    const upd = { guess: { by: myName, text: text, ok: ok ? 1 : 0 } };
    if (ok) {
      upd.solved = 1;
      upd.solvedBy = myName;
      const sc = {};
      for (const k in (L.score || {})) sc[k] = L.score[k];
      sc[myName] = (sc[myName] || 0) + 1;
      upd.score = sc;
    }
    db.ref('games/live').update(upd);
    gameSound(ok ? 900 : 260, ok ? 0.2 : 0.07, 'sine', 0.09);
  }

  function dwDown(e) {
    const L = drawLocal;
    if (!L || (!L.iAmDrawer && !L.mode) || (!L.wordSet && !L.mode) || L.solved) return;
    const c = $('drawCanvas');
    const r = c.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)));
    if (L.fill) {
      const op = { t: 'fill', x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, c: L.color };
      dwFloodFill(L, op.x, op.y, op.c);
      dwRenderAll();
      db.ref('games/live/strokes').push(op).then((ref) => {
        if (drawLocal && drawLocal.sid === L.sid && ref && ref.key) { drawLocal.strokes[ref.key] = op; drawLocal.strokeKeys[ref.key] = 1; }
      });
      if (e.cancelable) e.preventDefault();
      return;
    }
    L.drawing = true;
    L.pts = [[Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]];
    L.lastPush = 0;
    const ctx = c.getContext('2d');
    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.fillStyle = L.erasing ? '#fbfbfd' : L.color;
    ctx.beginPath();
    ctx.arc(x * L.cw, y * L.ch, Math.max(1, (L.erasing ? L.width * 2.4 : L.width) * L.cw) / 2, 0, Math.PI * 2);
    ctx.fill();
    try { c.setPointerCapture(e.pointerId); } catch (err) {}
    if (e.cancelable) e.preventDefault();
  }
  function dwMove(e) {
    const L = drawLocal;
    if (!L || !L.drawing || !L.pts) return;
    const c = $('drawCanvas');
    const r = c.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)));
    const pts = L.pts;
    const last = pts[pts.length - 1];
    if (last && Math.hypot(x - last[0], y - last[1]) < 0.004) return;
    pts.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
    const ctx = c.getContext('2d');
    ctx.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = L.erasing ? '#fbfbfd' : L.color;
    ctx.lineWidth = Math.max(1, (L.erasing ? L.width * 2.4 : L.width) * L.cw);
    ctx.beginPath();
    ctx.moveTo(last[0] * L.cw, last[1] * L.ch);
    ctx.lineTo(x * L.cw, y * L.ch);
    ctx.stroke();
    ctx.restore();
    const now = performance.now();
    if (now - L.lastPush > 110 && pts.length <= 400) {
      L.lastPush = now;
      db.ref('games/live/cur').set({ c: L.erasing ? '#fbfbfd' : L.color, w: L.erasing ? L.width * 2.4 : L.width, p: pts.slice(0) });
    }
    if (e.cancelable) e.preventDefault();
  }
  function dwUp() {
    const L = drawLocal;
    if (!L || !L.drawing) return;
    L.drawing = false;
    const pts = L.pts;
    L.pts = null;
    if (!pts || !pts.length) return;
    const col = L.erasing ? '#fbfbfd' : L.color;
    const wd = L.erasing ? L.width * 2.4 : L.width;
    if (L.offCtx) dwDrawStroke(L.offCtx, col, wd, pts, L.cw, L.ch);
    db.ref('games/live/cur').remove();
    db.ref('games/live/strokes').push({ c: col, w: wd, p: pts }).then((ref) => {
      if (drawLocal && drawLocal.sid === L.sid && ref && ref.key) {
        drawLocal.strokes[ref.key] = { c: col, w: wd, p: pts };
        drawLocal.strokeKeys[ref.key] = 1;
      }
    });
  }

  const dwInp = $('dwInput');
  dwInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); dwSendGuess(); } });
  $('dwSend').addEventListener('click', () => dwSendGuess());
  const dcv = $('drawCanvas');
  dcv.addEventListener('pointerdown', dwDown);
  dcv.addEventListener('pointermove', dwMove);
  dcv.addEventListener('pointerup', dwUp);
  dcv.addEventListener('pointercancel', dwUp);
  window.addEventListener('resize', () => { if (drawLocal && $('drawScreen').classList.contains('open')) dwResize(); });
  window.addEventListener('orientationchange', () => { if (drawLocal && $('drawScreen').classList.contains('open')) setTimeout(dwResize, 260); });
  (function () {
    const st = $('dwStage');
    if (!st) return;
    if (window.ResizeObserver) {
      let raf = 0;
      const ro = new ResizeObserver(() => {
        if (!drawLocal || !$('drawScreen').classList.contains('open')) return;
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; dwResize(); });
      });
      ro.observe(st);
    }
  })();

  /* Removed: a second keyboard scheduler used to fire 5 applyViewport() and
     2 syncReplyLayout() timers on every focus plus 4 more on blur, on top of
     the visualViewport module above. That duplicate layout storm was the small
     hang when the keyboard or the emoji panel opened. The viewport module
     already owns focus/blur; nothing else should schedule applyViewport. */


  const wake = () => {
    if (!msgListening) return;
    try { db.goOnline(); } catch (e) {}
    /* Reconnect first, then close any gap with one bounded read. If that read
       finds rows the listener missed, the listener is re-attached silently. */
    setTimeout(checkMessageHealth, 900);
  };
  ['online', 'pageshow', 'focus'].forEach((ev) => window.addEventListener(ev, wake));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  /* One health loop for everything: wake a dead socket, catch up newer keys,
     and re-attach a listener that stopped delivering. No full-node scans. */
  setInterval(checkMessageHealth, 8000);

  const AI_NAME = 'مساعد ذكي';
  const AI_TEXT_URL = 'https://text.pollinations.ai/';
  const AI_IMG_URL = 'https://image.pollinations.ai/prompt/';
  const AI_HORDE = 'https://aihorde.net/api/v2';
  const AI_SYS = 'أنت مساعد ذكي داخل شات خاص بين شخصين عرب. تفهم العربية الفصحى واللهجات (خصوصاً الشامية). أجب بالعربية العامية بإيجاز ووضوح، بجمل قصيرة ومفيدة. لا تكرر السؤال ولا تستخدم ماركداون. إذا سألك المستخدم عن شيء دار في المحادثة، اقرأ السياق المرفق بعناية واستخرج الجواب منه بدقة، وإذا المعلومة مش موجودة قول هيك بصراحة ولا تخترع.';
  let aiTxtBusy = false, aiImgBusy = false, aiThinkEl = null;

  function aiFetch(url, opts, ms) {
    return new Promise((res, rej) => {
      let done = false;
      let ctl = null;
      try { if (typeof AbortController !== 'undefined') ctl = new AbortController(); } catch (e) {}
      const tm = setTimeout(() => { if (done) return; done = true; try { if (ctl) ctl.abort(); } catch (e) {} rej(new Error('timeout')); }, ms || 30000);
      const o = Object.assign({}, opts || {});
      if (ctl) o.signal = ctl.signal;
      fetch(url, o).then((r) => {
        if (done) return;
        done = true;
        clearTimeout(tm);
        res(r);
      }, (e) => {
        if (done) return;
        done = true;
        clearTimeout(tm);
        rej(e);
      });
    });
  }

  function aiClean(t) {
    let s = String(t || '').trim();
    if (!s) return '';
    if (/^\{[\s\S]*"error"/.test(s)) return '';
    s = s.replace(/^```[^\n]*\n?/, '').replace(/```$/, '').trim();
    if (s.length > 1800) s = s.slice(0, 1800) + '…';
    return s;
  }

  /* Keep GET URLs short: Arabic percent-encodes to 6 chars per letter and the
     host rejects anything above ~9 KB, which is what used to look like a
     "connection error". */
  function aiCompact(t, max) {
    let s = String(t || '');
    if (s.length <= max) return s;
    s = s.slice(-max);
    const cut = s.indexOf('\n');
    if (cut > 0 && cut < 160) s = s.slice(cut + 1);
    return '…\n' + s;
  }

  async function aiGetText(prompt, ms) {
    const seed = Math.floor(Math.random() * 999999);
    const p = encodeURIComponent(aiCompact(prompt, 1280));
    const r = await aiFetch(AI_TEXT_URL + p + '?cache=false&seed=' + seed + '&model=openai-fast', { method: 'GET', cache: 'no-store' }, ms || 20000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const t = aiClean(await r.text());
    if (!t) throw new Error('empty');
    return t;
  }

  async function aiPostText(prompt, sys, ms) {
    const body = {
      model: 'openai-fast',
      messages: [
        { role: 'system', content: String(sys || AI_SYS) },
        { role: 'user', content: String(prompt || '') }
      ],
      private: true,
      seed: Math.floor(Math.random() * 999999)
    };
    const r = await aiFetch(AI_TEXT_URL + 'openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store'
    }, ms || 20000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const c = ((j.choices || [])[0] || {}).message;
    const t = aiClean(c ? c.content : (j.text || j.content || ''));
    if (!t) throw new Error('empty');
    return t;
  }

  async function aiText(prompt, sys, ms) {
    const full = String(prompt || '');
    const shortSys = 'أنت مساعد عربي ودود، جاوب بالعامية بجمل قصيرة بدون ماركداون.';
    const cap = Math.max(6000, Math.min(24000, ms || 20000));
    const tries = [
      () => aiGetText(shortSys + '\n\n' + full, cap),
      () => aiPostText(full, sys || AI_SYS, cap),
      () => aiGetText(shortSys + '\n\n' + aiCompact(full, 600), Math.min(cap, 15000))
    ];
    let last = null;
    for (let i = 0; i < tries.length; i++) {
      try {
        const t = await tries[i]();
        if (t) return t;
      } catch (e) { last = e; }
    }
    throw last || new Error('fail');
  }

  function aiThink(on, txt) {
    const list = document.getElementById('messagesList');
    if (!list) return;
    if (!on) {
      if (aiThinkEl && aiThinkEl.parentNode) aiThinkEl.parentNode.removeChild(aiThinkEl);
      aiThinkEl = null;
      return;
    }
    if (!aiThinkEl || !aiThinkEl.parentNode) {
      aiThinkEl = document.createElement('div');
      aiThinkEl.className = 'chat-row other ai-think';
      aiThinkEl.innerHTML = '<div class="chat-msg"><div class="typing-bubble"><i></i><i></i><i></i></div><div class="ai-think-t"></div></div>';
      list.appendChild(aiThinkEl);
    }
    const cap = aiThinkEl.querySelector('.ai-think-t');
    if (cap) cap.textContent = txt || 'المساعد يكتب…';
    try { list.scrollTop = list.scrollHeight; } catch (e) {}
  }

  function aiPostUser(text) {
    const s = String(text || '').trim();
    if (!s) return;
    try { db.ref('chat_messages').push(buildMsg('🤖 ' + s.slice(0, 700), { aiAsk: 1 })); } catch (e) {}
  }

  function aiPost(text, extra) {
    const s = aiClean(text);
    if (!s) return;
    try {
      const msg = buildMsg(s, Object.assign({ ai: 1 }, extra || {}));
      msg.user = AI_NAME;
      msg.dev = null;
      db.ref('chat_messages').push(msg);
    } catch (e) {}
  }

  function aiPostImage(data, w, h, caption) {
    try {
      const ref = db.ref('chat_media').push();
      trackUp(String(data).length);
      ref.set({ k: 'image', d: data, by: AI_NAME, t: firebase.database.ServerValue.TIMESTAMP });
      cacheMedia(ref.key, data);
      const msg = buildMsg(String(caption || 'صورة').slice(0, 240), { type: 'image', mid: ref.key, w: w, h: h, ai: 1 });
      msg.user = AI_NAME;
      msg.dev = null;
      db.ref('chat_messages').push(msg);
    } catch (e) { aiPost('⚠️ ما قدرت أرسل الصورة للشات'); }
  }

  async function aiImgData(blob) {
    let bmp = null;
    try { bmp = await createImageBitmap(blob); } catch (e) { bmp = null; }
    if (!bmp) return compressImage(blob);
    const sc = Math.min(1, 640 / Math.max(1, bmp.width, bmp.height));
    let cw = Math.max(1, Math.round(bmp.width * sc)), ch = Math.max(1, Math.round(bmp.height * sc));
    let q = 0.7, data = '';
    const cv = document.createElement('canvas'), cx = cv.getContext('2d');
    try {
      for (let i = 0; i < 5; i++) {
        cv.width = cw; cv.height = ch;
        cx.fillStyle = '#fff'; cx.fillRect(0, 0, cw, ch);
        cx.drawImage(bmp, 0, 0, cw, ch);
        data = cv.toDataURL('image/jpeg', q);
        if (data.length <= 110000) break;
        if (q > 0.5) q -= 0.12;
        else { cw = Math.max(1, Math.round(cw * 0.82)); ch = Math.max(1, Math.round(ch * 0.82)); }
      }
    } finally {
      try { bmp.close(); } catch (e) {}
      cv.width = cv.height = 0;
    }
    return { data: data, w: cw, h: ch };
  }

  function aiLastImage() {
    const ids = Object.keys(messages);
    for (let i = ids.length - 1; i >= 0; i--) {
      const m = messages[ids[i]];
      if (m && m.type === 'image' && m.mid) return m;
    }
    return null;
  }

  async function aiLoadMedia(mid) {
    if (mediaCache.has(mid)) return mediaCache.get(mid);
    const snap = await db.ref('chat_media/' + mid + '/d').once('value');
    const v = snap.val() || '';
    if (v) cacheMedia(mid, v);
    return v;
  }

  function aiHelp() {
    aiPost('🤖 اكتب بعد / أي شي:\n• /سؤالك — رد فوري\n• /صور وصف — أصنع صورة\n• /عدل وصف — أعدّل آخر صورة بالشات\nمثال: /صور قطة كيوت على البحر');
  }

  function aiLine(m) {
    if (!m || m.deleted) return '';
    let tx = '';
    if (m.type === 'image') tx = '[صورة]' + (m.text && m.text !== 'صورة' ? ' ' + m.text : '');
    else if (m.type === 'video') tx = '[فيديو]' + (m.text ? ' ' + m.text : '');
    else if (m.type === 'audio') tx = '[رسالة صوتية]';
    else if (m.type === 'music') tx = '[ميوزيك] ' + String(m.mt || '') + ' — ' + String(m.ma || '');
    else tx = String(m.text || '');
    tx = tx.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!tx) return '';
    const who = m.user === AI_NAME ? 'المساعد' : (isMyMsg(m) ? 'أنا' : 'الطرف التاني');
    const when = m.date ? ' [' + m.date + (m.time ? ' ' + m.time : '') + ']' : '';
    return who + when + ': ' + tx;
  }

  async function aiHistory(limit) {
    const n = Math.max(30, Math.min(240, limit || 160));
    const seen = new Set();
    const out = [];
    const add = (m) => {
      if (!m) return;
      const sig = String(m.user || '') + '|' + String(m.timestamp || 0) + '|' + String(m.text || '').slice(0, 40) + '|' + String(m.type || '');
      if (seen.has(sig)) return;
      seen.add(sig);
      out.push(m);
    };
    try {
      const snap = await db.ref('chat_messages').limitToLast(n).once('value');
      snap.forEach((ch) => add(ch.val()));
    } catch (e) {}
    const local = Object.keys(messages).map((k) => messages[k]).filter(Boolean);
    local.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    for (let i = local.length - 1; i >= 0 && out.length < n + 120; i--) add(local[i]);
    out.sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0));
    return out;
  }

  const AI_STOP = new Set(['شو', 'وشو', 'ايش', 'إيش', 'عن', 'من', 'على', 'في', 'هل', 'هو', 'هي', 'هم', 'كان', 'كانت', 'انا', 'أنا', 'انت', 'أنت', 'انتي', 'كيف', 'ليش', 'لماذا', 'متى', 'وين', 'اين', 'أين', 'اللي', 'هذا', 'هيدا', 'هاي', 'حكينا', 'حكي', 'رسالة', 'رسائل', 'المحادثة', 'محادثة', 'اخر', 'آخر', 'شي', 'قول', 'قلت', 'قال', 'قالت', 'بدي', 'بدك', 'ممكن', 'شكرا', 'شكرا', 'يعني', 'كتير', 'حلو', 'تمام', 'اي', 'إي', 'نعم', 'مش', 'او', 'أو', 'واحد', 'بعد', 'قبل', 'كل', 'بس']);

  function aiNorm(s) {
    return String(s || '')
      .replace(/[\u064B-\u0652\u0640]/g, '')
      .replace(/[\u0622\u0623\u0625]/g, '\u0627')
      .replace(/\u0649/g, '\u064A')
      .replace(/\u0629/g, '\u0647')
      .toLowerCase();
  }

  function aiKeys(q) {
    const out = [];
    const add = (w) => {
      if (w.length < 3 || AI_STOP.has(w)) return;
      if (out.indexOf(w) < 0) out.push(w);
      if (w.length >= 5 && w.slice(0, 2) === '\u0627\u0644') {
        const s = w.slice(2);
        if (s.length >= 3 && out.indexOf(s) < 0) out.push(s);
      }
    };
    aiNorm(q).split(/[^0-9a-z\u0621-\u064A]+/).forEach(add);
    return out.slice(0, 8);
  }

  function aiScoreLine(line, keys) {
    if (!keys.length) return 0;
    const n = aiNorm(line);
    let sc = 0;
    for (let i = 0; i < keys.length; i++) if (n.indexOf(keys[i]) >= 0) sc += keys[i].length > 4 ? 2 : 1;
    return sc;
  }

  function aiPick(hist, q, budget) {
    const lines = [];
    for (let i = 0; i < hist.length; i++) {
      const l = aiLine(hist[i]);
      if (l) lines.push(l.slice(0, 200));
    }
    if (!lines.length) return '';
    const keys = aiKeys(q);
    const tailN = Math.min(7, lines.length);
    const keep = new Set();
    let used = 0;
    for (let i = lines.length - tailN; i < lines.length; i++) { keep.add(i); used += lines[i].length + 1; }
    const ranked = [];
    for (let i = 0; i < lines.length; i++) {
      if (keep.has(i)) continue;
      const sc = aiScoreLine(lines[i], keys);
      if (sc > 0) ranked.push([sc, i]);
    }
    ranked.sort((a, b) => b[0] - a[0]);
    for (let r = 0; r < ranked.length; r++) {
      const i = ranked[r][1];
      const len = lines[i].length + 1;
      if (used + len > budget) continue;
      keep.add(i);
      used += len;
    }
    const idx = Array.from(keep).sort((a, b) => a - b);
    let out = '';
    for (let i = 0; i < idx.length; i++) out += lines[idx[i]] + '\n';
    return out;
  }

  function aiShortLine(l, max) {
    const s = String(l || '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  function aiLocalAnswer(q, hist) {
    const list = Array.isArray(hist) ? hist : [];
    const keys = aiKeys(q);
    const hits = [];
    for (let i = 0; i < list.length; i++) {
      const l = aiLine(list[i]);
      if (!l) continue;
      const sc = aiScoreLine(l, keys);
      if (sc > 0) hits.push([sc, i, l]);
    }
    if (hits.length) {
      hits.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]));
      const top = [];
      const seen = new Set();
      for (let i = 0; i < hits.length && top.length < 3; i++) {
        const t = aiShortLine(hits[i][2], 150);
        if (seen.has(t)) continue;
        seen.add(t);
        top.push(t);
      }
      return 'من المحادثة نفسها، هدول أقرب الرسائل لسؤالك:\n' + top.map((t) => '• ' + t).join('\n') + '\n\nإذا بدك تفاصيل أكتر حدد اسماً أو وقتاً أو موضوعاً أدق.';
    }
    const tail = [];
    for (let i = list.length - 1; i >= 0 && tail.length < 4; i--) {
      const l = aiLine(list[i]);
      if (l) tail.unshift(aiShortLine(l, 140));
    }
    if (tail.length) return 'آخر اللي بالشات:\n' + tail.map((t) => '• ' + t).join('\n') + '\n\nاسألني عن أي موضوع فيه وبفصّل لك.';
    return 'المحادثة لسا ما فيها رسائل كفاية. اكتب رسالة أول وبعدها اسألني عنها.';
  }

  async function aiChat(q) {
    if (aiTxtBusy) { try { chatToast('المساعد عم يرد — استنى ثانية'); } catch (e) {} return; }
    aiTxtBusy = true;
    let hist = [];
    try {
      aiThink(true, 'المساعد يقرأ المحادثة…');
      hist = await aiHistory(160);
      const ctx = aiPick(hist, q, 980);
      aiPostUser(q);
      aiThink(true, 'المساعد يكتب…');
      const prompt = (ctx
        ? 'هذه رسائل مختارة من محادثتنا الحقيقية، من الأقدم إلى الأحدث:\n' + ctx + '\n'
        : 'ما عندي رسائل سابقة محمّلة.\n') +
        'السؤال: ' + q + '\n' +
        'جاوب بالعامية بجمل قصيرة. إذا السؤال عن المحادثة استخرج الجواب من الرسائل أعلاه بدقة وبدون اختراع، وإذا السؤال عام جاوب مباشرة.';
      const ans = await aiText(prompt, AI_SYS, 22000);
      aiPost(ans);
    } catch (e) {
      aiPost(aiLocalAnswer(q, hist));
    } finally {
      aiTxtBusy = false;
      aiThink(false);
    }
  }

  async function aiGen(prompt) {
    if (!prompt) { aiPost('🤖 اكتب وصف الصورة بعد الأمر. مثال: /صور قطة على البحر'); return; }
    if (aiImgBusy) { try { chatToast('في صورة قيد الإنشاء — استنى شوي'); } catch (e) {} return; }
    aiImgBusy = true;
    try {
      aiPostUser('/صور ' + prompt);
      aiThink(true, 'عم بصنع الصورة…');
      let en = '';
      try { en = await aiText('Convert this request into one short English image-generation prompt. Reply with the prompt only, no quotes, no explanation. Request: ' + prompt, 'You are a prompt engineer. Output one concise English image prompt only.', 12000); } catch (e) { en = ''; }
      if (!en || en.length > 500 || en.indexOf('\n') >= 0) en = prompt;
      const seed = Math.floor(Math.random() * 99999999);
      const enc = encodeURIComponent(en);
      const urls = [
        AI_IMG_URL + enc + '?width=768&height=768&nologo=true&seed=' + seed + '&model=flux',
        AI_IMG_URL + enc + '?width=512&height=512&nologo=true&seed=' + seed,
        AI_IMG_URL + enc + '?width=512&height=512&nologo=true&seed=' + seed + '&model=turbo'
      ];
      let blob = null;
      for (let i = 0; i < urls.length && !blob; i++) {
        try {
          const r = await aiFetch(urls[i], { method: 'GET', cache: 'no-store' }, 70000);
          if (!r.ok) continue;
          if (!/^image\//i.test(String(r.headers.get('content-type') || ''))) continue;
          const b = await r.blob();
          if (b && b.size >= 1500) blob = b;
        } catch (e) {}
      }
      if (!blob) throw new Error('no-image');
      const img = await aiImgData(blob);
      if (!img || !img.data) throw new Error('encode');
      aiPostImage(img.data, img.w, img.h, '🎨 ' + prompt.slice(0, 110));
    } catch (e) {
      aiPost('⚠️ ما قدرت أصنع الصورة — جرّب وصف أبسط أو بعد شوي');
    } finally {
      aiImgBusy = false;
      aiThink(false);
    }
  }

  async function aiEdit(desc) {
    if (aiImgBusy) { try { chatToast('في صورة قيد الإنشاء — استنى شوي'); } catch (e) {} return; }
    let url = '';
    const mu = desc.match(/https?:\/\/[^\s]+/i);
    if (mu) { url = mu[0]; desc = desc.replace(url, '').trim(); }
    let data = '';
    if (!url) {
      const lm = aiLastImage();
      if (!lm) { aiPost('🤖 لازم تبعت صورة أول (أو الصق رابط صورة) وبعدها اكتب /عدل وصف التعديل'); return; }
      try { data = await aiLoadMedia(lm.mid); } catch (e) { data = ''; }
      if (!data) { aiPost('⚠️ ما قدرت أوصل للصورة الأخيرة — ابعت الصورة من جديد'); return; }
    }
    if (!desc) desc = 'حسّن الصورة وجودتها';
    aiImgBusy = true;
    let hordeId = '';
    try {
      aiPostUser('/عدل ' + desc);
      aiThink(true, 'عم بجهّز التعديل… (ممكن ياخد شوي)');
      let en = '';
      try { en = await aiText('Write a short English prompt describing the final image after this edit. Reply with the prompt only, no explanation. Edit: ' + desc, 'You are an image editing prompt engineer. Output one concise English prompt only.', 12000); } catch (e) { en = ''; }
      if (!en || en.length > 600 || en.indexOf('\n') >= 0) en = desc + ', high quality, detailed';
      const src = url ? url : String(data).replace(/^data:[^,]*,/, '');
      const payload = {
        prompt: en,
        params: { width: 512, height: 512, steps: 22, n: 1, sampler_name: 'k_euler', denoising_strength: 0.62, source_image: src, source_processing: 'img2img' },
        models: ['Dreamshaper'],
        r2: true
      };
      const r = await aiFetch(AI_HORDE + '/generate/async', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: '0000000000', 'Client-Agent': 'maramm-week-health:7.0' }, body: JSON.stringify(payload) }, 30000);
      const jt = await r.text();
      let j = null;
      try { j = JSON.parse(jt); } catch (e) {}
      if (!r.ok || !j || !j.id) throw new Error('horde ' + r.status);
      hordeId = j.id;
      let waited = 0, ready = false;
      while (waited < 210000) {
        await new Promise((res) => setTimeout(res, 4000));
        waited += 4000;
        try {
          const cr = await aiFetch(AI_HORDE + '/generate/check/' + hordeId, {}, 15000);
          const cj = JSON.parse(await cr.text());
          if (cj && cj.faulted) throw new Error('faulted');
          if (cj && cj.done) { ready = true; break; }
          if (cj && cj.queue_position) aiThink(true, 'بالطابور… (' + cj.queue_position + ')');
          else aiThink(true, 'عم يتعدّل… (' + Math.round(waited / 1000) + 'ث)');
        } catch (e2) { if (String(e2 && e2.message) === 'faulted') throw e2; }
      }
      if (!ready) throw new Error('timeout');
      const sr = await aiFetch(AI_HORDE + '/generate/status/' + hordeId, {}, 20000);
      const sj = JSON.parse(await sr.text());
      const imgUrl = (sj && sj.generations && sj.generations[0] && sj.generations[0].img) || '';
      if (!imgUrl) throw new Error('no-result');
      const prox = 'https://wsrv.nl/?url=' + encodeURIComponent(imgUrl) + '&w=512&h=512&fit=inside&output=jpg&q=72';
      const ir = await aiFetch(prox, {}, 45000);
      if (!ir.ok) throw new Error('proxy ' + ir.status);
      const blob = await ir.blob();
      if (!blob || blob.size < 1500) throw new Error('small');
      const img = await aiImgData(blob);
      if (!img || !img.data) throw new Error('encode');
      aiPostImage(img.data, img.w, img.h, '✏️ ' + desc.slice(0, 110));
    } catch (e) {
      try { if (hordeId) aiFetch(AI_HORDE + '/generate/status/' + hordeId, { method: 'DELETE', headers: { apikey: '0000000000', 'Client-Agent': 'maramm-week-health:7.0' } }, 8000).catch(() => {}); } catch (e3) {}
      aiPost('⚠️ ما قدرت أعدّل الصورة هلأ — جرّب /صور أو أعد المحاولة بعد شوي');
    } finally {
      aiImgBusy = false;
      aiThink(false);
    }
  }

  function aiHandle(raw) {
    const t = String(raw || '').trim();
    if (!t) { aiHelp(); return; }
    const low = t.toLowerCase();
    if (low === 'مساعدة' || low === 'help' || low === '؟' || low === '?') { aiHelp(); return; }
    const mEdit = t.match(/^(?:عدل|عدّل|عدلي|تعديل|edit)(?:\s+|$)([\s\S]*)$/i);
    if (mEdit) { aiEdit(mEdit[1].trim()); return; }
    const mGen = t.match(/^(?:صور|صورة|صوره|ارسم|ارسمي|رسم|تخيل|draw|image|img)(?:\s+|$)([\s\S]*)$/i);
    if (mGen) { aiGen(mGen[1].trim()); return; }
    if (/^(ارسم|اصنع|اعمل|سوّي|سوي|صمم)\b/.test(t) && /صورة|صوره|رسم/.test(t)) { aiGen(t); return; }
    aiChat(t);
  }

  /* ── r125 movie mode REBUILT from scratch (replaces the old MM engine) ──
     Old engine faults: 1s VideoFrame queue, MediaStreamTrackProcessor-only
     source (silent black canvas elsewhere), 45s dark startup gate, black
     boxes instead of blur, age+gender+NSFW on the main thread every cycle.
     New engine: one rAF loop draws the LATEST <video> frame only (works in
     every browser, no queue). Detection runs on its own cadence off the
     render loop: faces ~every 400ms on a 320px canvas, gender refreshed at
     low cadence and cached per tracked face (females only, user choice),
     NSFW scene check ~every 2.4s. Blur is real pixelation. No startup
     gate: video passes through until detectors are ready (panel shows
     loading). External surface kept: MM, mmStart, mmStop, mmLoadModels,
     mmPaintPanel, mmView* used by screen-share code. */
  const MM_FACE_SRC = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/dist/face-api.js';
  const MM_NSFW_SRC = 'https://cdn.jsdelivr.net/npm/nsfwjs@4.4.0/dist/browser/nsfwjs.min.js';
  const MM_FACE_PATH = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.15/model/';
  const MM_NSFW_MODEL = 'https://cdn.jsdelivr.net/gh/infinitered/nsfwjs@d55a54c51f14380670064cc129b2ea51029c5e46/models/mobilenet_v2/model.json';
  const MM = { on: false, out: null, outVt: null, raw: null, canvas: null, ctx: null, vid: null, det: null, dctx: null, scratch: null, sctx: null, raf: 0, detTimer: 0, lastEmit: 0, lastDet: 0, lastGender: 0, lastNsfw: 0, detBusy: false, frames: 0, prevN: 0, lastFrameAt: 0, fps: 0, fpsN: 0, fpsT: 0, inferMs: 0, detAvg: 0, tracks: [], manual: false, sceneUntil: 0, nsfwScore: 0, lowWarn: false, faceOk: false, genderOk: false, nsfwOk: false, ready: false, loading: false, loadTxt: 'بالانتظار…', W: 1280, H: 720, opts: { blurFaces: true, blockScenes: true, sens: 1.15 } };
  let mmStallShown = false; /* mmRestarting is declared with the share state above */

  function mmScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.async = true; s.onload = () => res(); s.onerror = () => rej(new Error('mm-load')); document.head.appendChild(s); });
  }

  async function mmLoadModels() {
    if (MM.ready || MM.loading) return;
    MM.loading = true; MM.loadTxt = 'تحميل الذكاء…'; mmPaintPanel();
    try { if (typeof nsfwjs === 'undefined') { MM.loadTxt = 'تحميل كاشف المشاهد…'; mmPaintPanel(); await mmScript(MM_NSFW_SRC); } } catch (e) { MM.nsfwOk = false; }
    try { if (typeof faceapi === 'undefined') { MM.loadTxt = 'تحميل كاشف الوجوه…'; mmPaintPanel(); await mmScript(MM_FACE_SRC); } } catch (e) { MM.faceOk = false; }
    MM.loadTxt = 'تحميل الموديلات…'; mmPaintPanel();
    try { if (typeof nsfwjs !== 'undefined' && nsfwjs.load) { MM.nsfw = await nsfwjs.load(MM_NSFW_MODEL); MM.nsfwOk = true; } } catch (e) { MM.nsfwOk = false; diagAdd('mm-nsfw-load', String(e && e.message || e).slice(0, 60)); }
    try { if (typeof faceapi !== 'undefined' && faceapi.nets) { await faceapi.nets.tinyFaceDetector.load(MM_FACE_PATH); MM.faceOk = true; } } catch (e) { MM.faceOk = false; diagAdd('mm-face-load', String(e && e.message || e).slice(0, 60)); }
    try { if (MM.faceOk) { await faceapi.nets.ageGenderNet.load(MM_FACE_PATH); MM.genderOk = true; } } catch (e) { MM.genderOk = false; }
    MM.ready = true;
    MM.loadTxt = (MM.nsfwOk || MM.faceOk) ? 'جاهز' : 'بدون ذكاء — تحقق من النت';
    MM.loading = false; mmPaintPanel();
  }

  function mmPanel(show) {
    const p = document.getElementById('mmPanel');
    if (!p) return;
    if (show) { p.classList.add('open'); p.classList.remove('min'); }
    else p.classList.remove('open');
  }

  function mmPaintPanel() {
    const dot = document.getElementById('mmDot'), load = document.getElementById('mmLoad'), stats = document.getElementById('mmStats'), cov = document.getElementById('mmCover');
    const sceneOn = performance.now() < MM.sceneUntil;
    if (dot) dot.className = 'mmp-dot ' + (!MM.ready ? 'wait' : (MM.manual || sceneOn ? 'hot' : 'ok'));
    if (load) load.textContent = MM.loadTxt;
    if (stats) {
      const parts = [];
      if (MM.fps) parts.push('بث ' + MM.fps + '/ث');
      if (MM.ready && MM.detAvg) parts.push('كشف ' + (1000 / MM.detAvg).toFixed(1) + '/ث');
      if (MM.faceOk) parts.push('وجوه ' + MM.tracks.length + (MM.genderOk ? ' · بنات ' + MM.tracks.filter((t) => t.p !== null && t.p >= 0.5).length : ''));
      if (MM.nsfwOk) parts.push('مشهد ' + Math.round((MM.nsfwScore || 0) * 100) + '%');
      if (MM.manual) parts.push('تغطية يدوية');
      if (sceneOn) parts.push('⛔ مشهد محجوب');
      if (MM.inferMs > 700) parts.push('الذكاء بطيء');
      if (MM.on && !document.hidden && MM.fps > 0 && MM.fps < 3 && MM.frames > 90 && !MM.lowWarn) {
        MM.lowWarn = true;
        parts.push('⚠️ بطيء — تأكد إن نافذة الفلم ظاهرة');
        try { chatToast('⚠️ البث بطيء — تأكد إن نافذة الفلم ظاهرة على الشاشة'); } catch (e) {}
      }
      stats.textContent = parts.join(' · ');
    }
    if (cov) cov.classList.toggle('on', !!MM.manual);
  }

  function mmPush() {
    try { if (MM.outVt && typeof MM.outVt.requestFrame === 'function') MM.outVt.requestFrame(); } catch (e) {}
  }

  function mmText(ctx, W, H, t1, t2) {
    const fs = Math.max(16, Math.round(W / 24));
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255,255,255,.96)';
    ctx.font = '700 ' + fs + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(t1, W / 2, H / 2 - fs * 0.45);
    ctx.fillStyle = 'rgba(255,255,255,.72)';
    ctx.font = '500 ' + Math.round(fs * 0.6) + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText(t2, W / 2, H / 2 + fs * 0.72);
  }

  function mmPreview() {
    MM.prevN++;
    if (MM.prevN % 10 !== 0) return;
    try { const pv = document.getElementById('mmPrev'); if (pv && MM.canvas) pv.getContext('2d').drawImage(MM.canvas, 0, 0, pv.width, pv.height); } catch (e) {}
  }

  /* Real pixelation (the old engine filled black boxes): shrink the region
     into the scratch canvas, then draw it back with smoothing off. */
  function mmPixelate(x, y, w, h, cell) {
    if (!MM.scratch || !MM.ctx) return;
    const sx = Math.max(2, Math.round(w / cell)), sy = Math.max(2, Math.round(h / cell));
    if (MM.scratch.width !== sx || MM.scratch.height !== sy) { MM.scratch.width = sx; MM.scratch.height = sy; }
    const sctx = MM.sctx;
    try { sctx.imageSmoothingEnabled = false; } catch (e) {}
    sctx.drawImage(MM.canvas, x, y, w, h, 0, 0, sx, sy);
    try { MM.ctx.imageSmoothingEnabled = false; } catch (e) {}
    MM.ctx.drawImage(MM.scratch, x, y, w, h);
    try { MM.ctx.imageSmoothingEnabled = true; } catch (e) {}
  }

  function mmCoverFull(t1, t2) {
    mmPixelate(0, 0, MM.W, MM.H, 24);
    MM.ctx.fillStyle = 'rgba(8,10,14,.62)';
    MM.ctx.fillRect(0, 0, MM.W, MM.H);
    mmText(MM.ctx, MM.W, MM.H, t1, t2);
  }

  function mmRenderFrame() {
    const ctx = MM.ctx, W = MM.W, H = MM.H, v = MM.vid;
    if (!ctx || !v || v.readyState < 2) return false;
    ctx.filter = 'none';
    try { ctx.drawImage(v, 0, 0, W, H); } catch (e) { return false; }
    const now = performance.now();
    if (MM.manual || (MM.opts.blockScenes && now < MM.sceneUntil)) {
      mmCoverFull('تم تخطي مشهد غير مناسب', 'وضع الفلم · البث محمي');
    } else if (MM.opts.blurFaces && MM.tracks.length) {
      const th = Math.max(0.35, Math.min(0.85, 0.52 / (MM.opts.sens || 1)));
      for (let j = 0; j < MM.tracks.length; j++) {
        const t = MM.tracks[j];
        if (!t || t.p === null || t.p === undefined || t.p < th) continue;
        if (now - t.ts > 2600) continue;
        const px = 0.45, py = 0.55;
        const x = Math.max(0, (t.x - t.w * px) * W);
        const y = Math.max(0, (t.y - t.h * py) * H);
        const ww = Math.min(W - x, t.w * (1 + px * 2) * W);
        const hh = Math.min(H - y, t.h * (1 + py * 2) * H);
        if (ww < 14 || hh < 14) continue;
        mmPixelate(x, y, ww, hh, Math.max(6, Math.round(ww / 14)));
      }
    }
    mmPreview();
    return true;
  }

  function mmLoop(ts) {
    if (!MM.on) return;
    MM.raf = requestAnimationFrame(mmLoop);
    if (ts - MM.lastEmit < 33) return;
    MM.lastEmit = ts;
    if (mmRenderFrame()) { MM.frames++; MM.lastFrameAt = ts; mmPush(); }
    MM.fpsN++;
    if (ts - MM.fpsT > 1000) { MM.fps = MM.fpsN; MM.fpsN = 0; MM.fpsT = ts; try { mmPaintPanel(); } catch (e) {} }
  }

  function mmIoU(a, b) {
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    const iw = Math.max(0, x2 - x1), ih = Math.max(0, y2 - y1);
    const inter = iw * ih, u = a.w * a.h + b.w * b.h - inter;
    return u > 0 ? inter / u : 0;
  }

  async function mmDetect() {
    if (!MM.on || MM.detBusy || !MM.ready || !MM.vid || MM.vid.readyState < 2 || document.hidden) return;
    const now0 = performance.now();
    if (now0 - MM.lastDet < 400) return;
    MM.lastDet = now0;
    MM.detBusy = true;
    const t0 = performance.now();
    try {
      const dw = MM.det.width, dh = MM.det.height;
      try { MM.dctx.drawImage(MM.vid, 0, 0, dw, dh); } catch (e) { return; }
      if (MM.faceOk && typeof faceapi !== 'undefined') {
        try {
          const opt = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.35 });
          const list = await faceapi.detectAllFaces(MM.det, opt);
          const now = performance.now();
          const seen = [];
          for (let i = 0; i < list.length; i++) {
            const d = list[i];
            const b = d.detection ? d.detection.box : d.box;
            if (!b) continue;
            seen.push({ x: b.x / dw, y: b.y / dh, w: b.width / dw, h: b.height / dh });
          }
          const used = new Set();
          seen.forEach((nb) => {
            let best = null, bestI = 0.32, bestIx = -1;
            MM.tracks.forEach((tr, ix) => { if (used.has(ix)) return; const v = mmIoU(nb, tr); if (v > bestI) { bestI = v; best = tr; bestIx = ix; } });
            if (best) {
              used.add(bestIx);
              best.x += (nb.x - best.x) * 0.55; best.y += (nb.y - best.y) * 0.55;
              best.w += (nb.w - best.w) * 0.55; best.h += (nb.h - best.h) * 0.55;
              best.ts = now;
            } else MM.tracks.push({ x: nb.x, y: nb.y, w: nb.w, h: nb.h, p: null, ts: now });
          });
          MM.tracks = MM.tracks.filter((tr) => now - tr.ts < 2600);
          if (MM.tracks.length > 6) MM.tracks = MM.tracks.slice(-6);
          const needGender = MM.tracks.some((tr) => tr.p === null);
          if (MM.genderOk && MM.opts.blurFaces && MM.tracks.length && ((now - MM.lastGender > 1700) || (needGender && now - MM.lastGender > 700))) {
            MM.lastGender = now;
            try {
              const gl = await faceapi.detectAllFaces(MM.det, opt).withAgeAndGender();
              gl.forEach((d) => {
                const b = d.detection ? d.detection.box : d.box;
                if (!b || !d.gender) return;
                const nb = { x: b.x / dw, y: b.y / dh, w: b.width / dw, h: b.height / dh };
                let best = null, bi = 0.25;
                MM.tracks.forEach((tr) => { const v = mmIoU(nb, tr); if (v > bi) { bi = v; best = tr; } });
                if (best) best.p = (d.gender === 'female') ? (d.genderProbability || 0) : 1 - (d.genderProbability || 0);
              });
            } catch (e) { diagAdd('mm-gender-err', String(e && e.message || e).slice(0, 40)); }
          }
        } catch (e) { diagAdd('mm-face-err', String(e && e.message || e).slice(0, 50)); }
      }
      if (MM.nsfwOk && MM.nsfw && MM.opts.blockScenes && performance.now() - MM.lastNsfw > 2400) {
        MM.lastNsfw = performance.now();
        try {
          const preds = await MM.nsfw.classify(MM.det);
          let score = 0;
          for (let i = 0; i < preds.length; i++) {
            const q = preds[i];
            if (q.className === 'Neutral' || q.className === 'Drawing') continue;
            let v = q.probability;
            if (q.className === 'Sexy') v *= 0.88;
            if (v > score) score = v;
          }
          MM.nsfwScore = score;
          const th = Math.max(0.45, Math.min(0.8, 0.62 / (MM.opts.sens || 1)));
          if (score > th) MM.sceneUntil = performance.now() + 1300;
        } catch (e) { diagAdd('mm-nsfw-err', String(e && e.message || e).slice(0, 50)); }
      }
    } finally {
      MM.inferMs = Math.round(performance.now() - t0);
      MM.detAvg = MM.detAvg ? Math.round(MM.detAvg * 0.7 + MM.inferMs * 0.3) : MM.inferMs;
      MM.detBusy = false;
    }
  }

  function mmStart(stream, kind) {
    try { if (MM.on) mmStop(); } catch (e) {}
    MM.on = true; MM.raw = stream;
    MM.tracks = []; MM.manual = false; MM.sceneUntil = 0; MM.frames = 0; MM.prevN = 0;
    MM.lastFrameAt = performance.now(); MM.lastDet = 0; MM.lastGender = 0; MM.lastNsfw = 0; MM.detBusy = false; MM.lowWarn = false;
    mmStallShown = false;
    const vtr = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
    let w = 1280, h = 720;
    try { const st = (vtr && vtr.getSettings) ? vtr.getSettings() : {}; if (st.width && st.height) { w = st.width; h = st.height; } } catch (e) {}
    if (w > 1280) { h = Math.round(h * 1280 / w); w = 1280; }
    if (h > 720) { w = Math.round(w * 720 / h); h = 720; }
    if (w < 320 || h < 180) { w = 1280; h = 720; }
    MM.W = w; MM.H = h;
    MM.canvas = document.createElement('canvas'); MM.canvas.width = w; MM.canvas.height = h;
    MM.ctx = MM.canvas.getContext('2d');
    MM.det = document.createElement('canvas'); MM.det.width = 320; MM.det.height = Math.max(90, Math.round(320 * h / w));
    MM.dctx = MM.det.getContext('2d');
    MM.scratch = document.createElement('canvas'); MM.scratch.width = 24; MM.scratch.height = 24;
    MM.sctx = MM.scratch.getContext('2d');
    MM.vid = document.createElement('video');
    MM.vid.muted = true; MM.vid.playsInline = true; MM.vid.autoplay = true;
    try { MM.vid.srcObject = stream; } catch (e) {}
    try { const vp = MM.vid.play && MM.vid.play(); if (vp && vp.catch) vp.catch(() => {}); } catch (e) {}
    MM.out = new MediaStream();
    try {
      let ocs = null, ot = null;
      try { ocs = MM.canvas.captureStream(0); } catch (e) { ocs = null; }
      ot = ocs ? ocs.getVideoTracks()[0] : null;
      if (ot && typeof ot.requestFrame !== 'function') { try { ot.stop(); } catch (e2) {} ot = null; ocs = null; }
      if (!ot) { ocs = MM.canvas.captureStream(30); ot = ocs.getVideoTracks()[0]; }
      MM.outVt = ot;
      try { MM.outVt.contentHint = 'motion'; } catch (e3) {}
      MM.out.addTrack(MM.outVt);
    } catch (e) { diagAdd('mm-cap', String(e && e.message || e).slice(0, 40)); }
    if (stream && stream.getAudioTracks) stream.getAudioTracks().forEach((t) => MM.out.addTrack(t));
    mmPanel(true); mmPaintPanel(); mmLoadModels();
    MM.lastEmit = 0;
    MM.raf = requestAnimationFrame(mmLoop);
    MM.detTimer = setInterval(() => { try { mmDetect(); } catch (e) {} }, 200);
  }

  function mmStop() {
    MM.on = false;
    if (MM.raf) cancelAnimationFrame(MM.raf);
    MM.raf = 0;
    if (MM.detTimer) { clearInterval(MM.detTimer); MM.detTimer = 0; }
    if (MM.vid) { try { MM.vid.pause(); } catch (e) {} try { MM.vid.srcObject = null; } catch (e) {} MM.vid = null; }
    if (MM.out) { MM.out.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} }); MM.out = null; }
    MM.outVt = null; MM.raw = null; MM.canvas = null; MM.ctx = null; MM.det = null; MM.dctx = null; MM.scratch = null; MM.sctx = null;
    MM.tracks = []; MM.manual = false; MM.sceneUntil = 0; MM.frames = 0; MM.detBusy = false; MM.lastFrameAt = 0;
    mmPanel(false); mmPaintPanel();
  }

  function mmStallCover() {
    try {
      if (!MM.canvas || !MM.ctx) return;
      MM.ctx.filter = 'none';
      MM.ctx.fillStyle = '#05070c';
      MM.ctx.fillRect(0, 0, MM.W, MM.H);
      mmText(MM.ctx, MM.W, MM.H, 'الصورة متوقفة مؤقتًا', 'لا تخفِ تاب البرنامج — خليه ظاهر');
      mmPush();
    } catch (e) {}
  }

  function mmEngineRestart() {
    if (mmRestarting || !MM.on || !MM.raw) return;
    mmRestarting = true;
    try {
      const raw = MM.raw;
      diagAdd('mm-re', 'start');
      try { mmStop(); } catch (e) {}
      try { mmStart(raw, 'capture'); } catch (e) { diagAdd('mm-re-err', String(e && e.message || e).slice(0, 40)); }
      const tr2 = (MM.out && MM.out.getVideoTracks) ? MM.out.getVideoTracks()[0] : null;
      const ids = Object.keys(sharerPeers);
      for (let i = 0; i < ids.length; i++) {
        const pc = sharerPeers[ids[i]];
        if (!pc || !pc.getSenders) continue;
        try {
          const senders = pc.getSenders();
          for (let j = 0; j < senders.length; j++) {
            const s = senders[j];
            if (s && s.track && s.track.kind === 'video' && tr2) s.replaceTrack(tr2).catch(() => {});
          }
        } catch (e) {}
      }
      try { syncWatchUI(); } catch (e) {}
      diagPush('mm-restart');
    } catch (e) {}
    setTimeout(() => { mmRestarting = false; }, 4000);
  }

  /* Lite watchdog: hidden tab -> stall cover once; visible but no frame for
     6s -> engine restart. (Old watchdog had queue/deep-restart machinery
     for the TrackProcessor reader that no longer exists.) */
  setInterval(() => {
    try {
      if (!MM.on) return;
      if (document.hidden) {
        if (!mmStallShown) { mmStallShown = true; diagAdd('mm-hid', 'stall'); try { mmStallCover(); } catch (e) {} }
        return;
      }
      mmStallShown = false;
      if (MM.frames > 20 && MM.lastFrameAt && performance.now() - MM.lastFrameAt > 6000) {
        diagAdd('mm-src', 'stall');
        mmEngineRestart();
      }
    } catch (e) {}
  }, 4000);

  document.addEventListener('visibilitychange', () => {
    try {
      if (!MM.on) return;
      diagAdd('mm-vis', document.hidden ? 'hidden' : 'visible');
      diagPush('mm-vis');
    } catch (e) {}
  });

  let mmViewT = 0;
  function mmViewClose() {
    const v = document.getElementById('mmView');
    if (v) v.classList.remove('open');
    if (mmViewT) { clearTimeout(mmViewT); mmViewT = 0; }
    const b = document.getElementById('mmWatch');
    if (b) b.classList.remove('on');
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
  }
  function mmViewTick() {
    mmViewT = 0;
    if (!MM.on || !MM.canvas) { mmViewClose(); return; }
    const v = document.getElementById('mmView');
    if (!v || !v.classList.contains('open')) return;
    const cv = document.getElementById('mmViewC');
    try {
      const cw = Math.max(240, window.innerWidth), ch = Math.max(180, window.innerHeight);
      if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
      const c = cv.getContext('2d');
      c.fillStyle = '#000'; c.fillRect(0, 0, cw, ch);
      const s = Math.min(cw / MM.W, ch / MM.H);
      const dw = Math.max(2, Math.round(MM.W * s)), dh = Math.max(2, Math.round(MM.H * s));
      c.drawImage(MM.canvas, Math.round((cw - dw) / 2), Math.round((ch - dh) / 2), dw, dh);
    } catch (e) {}
    mmViewT = setTimeout(mmViewTick, 33);
  }
  function mmViewOpen() {
    if (!MM.on || !MM.canvas) return;
    const v = document.getElementById('mmView');
    if (!v) return;
    v.classList.add('open');
    const note = document.getElementById('mmViewNote');
    if (note) {
      let surf = '';
      try {
        const t = (screenStream && screenStream.getVideoTracks) ? screenStream.getVideoTracks()[0] : null;
        const st = (t && t.getSettings) ? t.getSettings() : {};
        surf = st.displaySurface || '';
      } catch (e) {}
      note.hidden = surf !== 'monitor';
    }
    const b = document.getElementById('mmWatch');
    if (b) b.classList.add('on');
    if (mmViewT) clearTimeout(mmViewT);
    mmViewT = setTimeout(mmViewTick, 0);
  }

  (function mmBindUI() {
    const swf = document.getElementById('mmSwFaces');
    if (swf) swf.addEventListener('change', () => { MM.opts.blurFaces = !!swf.checked; mmPaintPanel(); });
    const sws = document.getElementById('mmSwScene');
    if (sws) sws.addEventListener('change', () => { MM.opts.blockScenes = !!sws.checked; mmPaintPanel(); });
    const sens = document.getElementById('mmSens');
    if (sens) sens.addEventListener('input', () => { MM.opts.sens = Math.max(0.7, Math.min(1.7, (parseInt(sens.value, 10) || 115) / 100)); mmPaintPanel(); });
    const dl = document.getElementById('mmDelay');
    if (dl) { const row = dl.closest ? dl.closest('.mmp-sl') : null; if (row) row.style.display = 'none'; }
    const cov = document.getElementById('mmCover');
    if (cov) cov.addEventListener('click', () => { MM.manual = !MM.manual; mmPaintPanel(); });
    const stp = document.getElementById('mmStop');
    if (stp) stp.addEventListener('click', () => { if (screenStream) stopScreenShare(); else mmStop(); });
    const msrc = document.getElementById('mmSrc');
    if (msrc) msrc.addEventListener('click', function () {
      try {
        let surf = '';
        try {
          const t = (screenStream && screenStream.getVideoTracks) ? screenStream.getVideoTracks()[0] : null;
          const st = (t && t.getSettings) ? t.getSettings() : {};
          surf = st.displaySurface || '';
        } catch (e) {}
        if (surf === 'browser') {
          try { chatToast('شارك نافذة الفلم/الشاشة كاملة وخلي الفلم ظاهر'); } catch (e) {}
        }
        try { mmEngineRestart(); } catch (e) {}
        try {
          if (screenStream && screenShare && screenShare.mode === 'movie') {
            stopScreenShare();
            setTimeout(function () { startScreenShare('movie'); }, 400);
          }
        } catch (e) {}
      } catch (e) {}
    });
    const mn = document.getElementById('mmMin');
    if (mn) mn.addEventListener('click', () => { const p = document.getElementById('mmPanel'); if (p) p.classList.toggle('min'); });
    const wb = document.getElementById('mmWatch');
    if (wb) wb.addEventListener('click', () => {
      const v = document.getElementById('mmView');
      if (v && v.classList.contains('open')) mmViewClose(); else mmViewOpen();
    });
    const vx = document.getElementById('mmViewX');
    if (vx) vx.addEventListener('click', () => mmViewClose());
    const vf = document.getElementById('mmViewFs');
    if (vf) vf.addEventListener('click', () => {
      const v = document.getElementById('mmView');
      if (!v) return;
      try { if (document.fullscreenElement) document.exitFullscreen(); else v.requestFullscreen(); } catch (e) {}
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || document.fullscreenElement) return;
      const v = document.getElementById('mmView');
      if (v && v.classList.contains('open')) mmViewClose();
    });
  })();

  /* r102 — delegated clicks replace every inline onclick (same handlers,
     same arguments, same entry/features). One document listener serves the
     static markup and all buttons generated into innerHTML strings. */
  document.addEventListener('click', function (e) {
    const t = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!t) return;
    const act = t.getAttribute('data-act');
    const a1 = t.getAttribute('data-arg1');
    const a2 = t.getAttribute('data-arg2');
    switch (act) {
      case 'unpinMsg': e.stopPropagation(); unpinMessage(); return;
      case 'closeIosHelp': { const h = document.getElementById('iosHelp'); if (h) h.classList.remove('open'); return; }
      case 'jumpToPinned': jumpToPinned(); return;
      case 'streakInfo': streakInfo(); return;
      case 'scrollChatBottom': scrollChatBottom(true); return;
      case 'refreshPlanStorage': refreshPlanStorage(true); return;
      case 'changeTaps': changeTaps(Number(a1)); return;
      case 'setDevState': setDevState(a1); return;
      case 'setDevSeen': setDevSeen(Number(a1)); return;
      case 'lgGhTap': lgGhTap(Number(a1)); return;
      case 'lgScPick': lgScPick(Number(a1)); return;
      case 'lgDgMove': lgDgMove(Number(a1), Number(a2)); return;
      case 'lgStMove': lgStMove(Number(a1), Number(a2)); return;
      case 'lgCnTap': lgCnTap(a1); return;
      case 'lgDmRemove': lgDmRemove(a1); return;
      case 'lgDmSave': lgDmSave(a1, Number(a2)); return;
      case 'lgDnAdd': lgDnAdd(a1); return;
      case 'lgVcOpen': lgVcOpen(a1); return;
      case 'lgVcTap': lgVcTap(a1, e); return;
      case 'lgStClaim': lgStClaim(a1); return;
    }
    const NOARG = {
      applyDevSeenCustom, avaPressCancel, bioRelink, cancelReply, chatCloseAction,
      cleanupOldMedia, cleanupOldMessages, closeAllMedia, closeAvaViewer,
      closeCinemaModal, closeDevPanel, closeDevSheet, closeGamesModal,
      closeImgViewer, closeLongGame, closeMenu, closeMusic, closePlayer,
      closePoolModes, closeUnoModes, closeRolePick, closeSettings, closeWatch, deleteMsg,
      devOff, dismissInstallBar, doInstall, fbCloseAction, forceAppUpdate,
      hideWatchChat, lgDmAdd, lgDnClear, lgDnServe, lgGhAll, lgGhWater,
      lgScNext, lgTpNew, lgTpSubmit, lgTreeWater, lgVcAdd, loadMoreMedia,
      markUnread, musGateTap, openAllMedia, openCinemaModal, openDevSheet,
      openGamesModal, openMyAva, pickAvatar, resetSettings, retryView,
      secretTap, showWatchChat, startReply, stopScreenShare, togglePin,
      toggleStreamFullscreen, toggleStreamMute, viewTapPlay
    };
    const fn = NOARG[act];
    if (fn) fn();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const t = e.target && e.target.closest ? e.target.closest('[data-act="jumpToPinned"]') : null;
    if (t) { e.preventDefault(); jumpToPinned(); }
  });
  ['pointerdown', 'touchstart'].forEach(function (ty) {
    document.addEventListener(ty, function (e) {
      const t = e.target && e.target.closest ? e.target.closest('[data-press="pfAva"]') : null;
      if (t) avaPressStart(t);
    }, { passive: true });
  });
  ['pointerup', 'pointercancel', 'touchend'].forEach(function (ty) {
    document.addEventListener(ty, function (e) {
      const t = e.target && e.target.closest ? e.target.closest('[data-press="pfAva"]') : null;
      if (t) avaPressEnd(t);
    }, { passive: true });
  });
