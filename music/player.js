/* Shared by /music and /music/beats: one audio player, the now-playing bar, visit counts.
   Audio is Apple's own 30-second preview, streamed from Apple and always shown next to an Apple Music link.
   Each preview has a small file of levels (music/levels/<id>.txt, 20 frequency bands, 15 times a second),
   so the pages can move with the music without touching the sound itself. */
(function () {
  var BASE = 'https://audio-ssl.itunes.apple.com/itunes-assets/', BANDS = 20, FPS = 15;
  var audio = new Audio(), cur = null, subs = [], cache = {}, state = 'idle', retried = false, silent = new Float32Array(BANDS);
  audio.preload = 'none';
  var $ = function (id) { return document.getElementById(id); };
  var calm = matchMedia('(prefers-reduced-motion: reduce)');

  /* ── Visit counts, same shape as the rest of the site (api/track.js) ── */
  function send(event, m) {
    var sid;
    try {
      if (localStorage.getItem('ss_admin') === '1') return;
      sid = localStorage.getItem('ss_sid');
      if (!sid || Date.now() - (+localStorage.getItem('ss_sid_t') || 0) > 1800000) {
        sid = Array.from(crypto.getRandomValues(new Uint8Array(12)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
        localStorage.setItem('ss_sid', sid);
      }
      localStorage.setItem('ss_sid_t', String(Date.now()));
    } catch (e) { sid = sid || String(Date.now()) + Math.random().toString(16).slice(2); }
    var coarse = matchMedia('(pointer: coarse)').matches;
    var body = JSON.stringify({ e: event, s: sid, p: location.pathname.replace(/\/+$/, ''), w: navigator.webdriver ? 1 : 0, m: m,
      d: coarse ? (Math.min(innerWidth, innerHeight) < 600 ? 'mobile' : 'tablet') : 'desktop',
      r: document.referrer ? document.referrer.slice(0, 200) : null });
    try { if (navigator.sendBeacon && navigator.sendBeacon('/api/track', new Blob([body], { type: 'application/json' }))) return; } catch (e) {}
    try { fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {}); } catch (e) {}
  }
  send('page_view');

  /* ── Levels ── */
  function load(id) {
    if (!cache[id]) {
      var entry = cache[id] = { v: null };
      entry.ready = fetch('/music/levels/' + id + '.txt').then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (s) {
        var v = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) v[i] = parseInt(s[i], 16);
        entry.v = v;
      }).catch(function () { delete cache[id]; });
    }
    return cache[id];
  }
  function bands(out) {
    out = out || new Float32Array(BANDS);
    var e = cur && cache[cur.id];
    if (state !== 'playing' || !e || !e.v) { out.set(silent); return out; }
    var f = audio.currentTime * FPS, i = Math.floor(f), k = f - i, last = e.v.length / BANDS - 1;
    var a = Math.max(0, Math.min(last, i)) * BANDS, b = Math.max(0, Math.min(last, i + 1)) * BANDS;
    for (var n = 0; n < BANDS; n++) out[n] = (e.v[a + n] * (1 - k) + e.v[b + n] * k) / 15;
    return out;
  }

  /* ── Player ── */
  function set(s) { state = s; paint(); subs.forEach(function (f) { f(s, cur); }); }
  function start() {
    var p = audio.play();
    if (p) p.catch(function (e) { if (e && e.name === 'NotAllowedError') set('paused'); });
  }
  function play(track) {
    if (cur && cur.id === track.id) { retried = false; if (state === 'error') { audio.src = BASE + track.u; } set('loading'); start(); return; }
    cur = track; retried = false;
    load(track.id);
    audio.src = BASE + track.u;
    set('loading'); start();
    send('music_play', { track: track.t, id: track.id });
    if ('mediaSession' in navigator) try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: track.t, artist: track.a,
        artwork: [{ src: '/music/covers/' + track.img + '.webp', sizes: '600x600', type: 'image/webp' }] });
    } catch (e) {}
  }
  function toggle(track) {
    if (track && (!cur || track.id !== cur.id)) return play(track);
    if (state === 'playing' || state === 'loading') audio.pause(); else if (cur) play(cur);
  }
  function step(d) { if (api.next && cur) { var t = api.next(cur, d); if (t) play(t); } }
  /* Apple replaces preview files now and then. If one is gone, ask Apple for the current address once. */
  function refresh() {
    var id = cur.id, cb = '__apple' + id, s = document.createElement('script');
    var done = function (url) {
      clearTimeout(timer); s.remove(); window[cb] = function () {};
      if (!cur || cur.id !== id) return;
      if (url) { audio.src = url; start(); } else set('error');
    };
    var timer = setTimeout(done, 6000);
    window[cb] = function (d) { done(((d.results || [])[0] || {}).previewUrl); };
    s.onerror = function () { done(); };
    s.src = 'https://itunes.apple.com/lookup?id=' + id + '&callback=' + cb;
    document.head.appendChild(s);
  }
  audio.addEventListener('playing', function () { set('playing'); });
  audio.addEventListener('pause', function () { if (!audio.ended && state !== 'error' && !(retried && state === 'loading')) set('paused'); });
  audio.addEventListener('waiting', function () { if (state === 'playing') set('loading'); });
  audio.addEventListener('error', function () { if (!cur) return; if (retried) return set('error'); retried = true; set('loading'); refresh(); });
  audio.addEventListener('ended', function () { var t = api.next && api.next(cur, 1); if (t) play(t); else set('paused'); });
  if ('mediaSession' in navigator) try {
    navigator.mediaSession.setActionHandler('previoustrack', function () { step(-1); });
    navigator.mediaSession.setActionHandler('nexttrack', function () { step(1); });
  } catch (e) {}

  /* ── Now-playing bar ── */
  function paint() {
    var np = $('np'); if (!np || !cur) return;
    np.hidden = false; document.body.classList.add('has-np');
    var on = state === 'playing' || state === 'loading';
    $('np-img').src = '/music/covers/' + cur.img + '-s.webp';
    $('np-t').textContent = cur.t;
    $('np-a').textContent = state === 'error' ? 'This preview will not load. Try Apple Music.' : cur.a;
    $('np-play').innerHTML = icon(on); $('np-play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  }
  function icon(on) {
    return on ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>'
              : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4L19.5 12z"/></svg>';
  }
  document.addEventListener('DOMContentLoaded', function () {
    if (!$('np')) return;
    $('np-play').onclick = function () { toggle(); };
    $('np-prev').onclick = function () { step(-1); };
    $('np-next').onclick = function () { step(1); };
    $('np-open').onclick = function () { if (api.reveal) api.reveal(cur); };
  });
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-out]');
    if (a) send('music_out', { to: a.dataset.out, track: a.dataset.track || null });
  });

  /* ── Waveform you can scrub: <canvas> inside a slider ── */
  function wave(el, track) {
    var c = el.querySelector('canvas'), x = c.getContext('2d'), w = 0, h = 0, bars = [], raf = 0, last = '';
    var mine = function () { return cur && cur.id === track.id; };
    var len = function () { return (mine() && isFinite(audio.duration) && audio.duration) || 30; };
    function size() {
      var r = el.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1);
      if (!r.width) return;
      w = r.width; h = r.height; c.width = w * d; c.height = h * d; x.setTransform(d, 0, 0, d, 0, 0);
      var n = Math.floor(w / 5), e = cache[track.id], v = e && e.v, f = v ? v.length / BANDS : 0;
      bars = [];
      for (var i = 0; i < n; i++) {
        if (!f) { bars.push(.12); continue; }
        var a = Math.floor(i / n * f), b = Math.max(a + 1, Math.floor((i + 1) / n * f)), m = 0;
        for (var q = a; q < b; q++) { var s = 0; for (var k = 0; k < BANDS; k++) s += v[q * BANDS + k]; m = Math.max(m, s / BANDS / 15); }
        bars.push(m);
      }
      var top = Math.max.apply(0, bars), low = Math.min.apply(0, bars);
      if (f) bars = bars.map(function (b) { return .14 + .86 * Math.pow((b - low) / (top - low || 1), 1.3); });
      last = ''; draw();
    }
    function draw() {
      if (!el.isConnected) return stop();
      var p = mine() ? audio.currentTime / len() : 0, key = p.toFixed(4);
      if (key !== last) {
        last = key; x.clearRect(0, 0, w, h); x.fillStyle = getComputedStyle(el).color;
        for (var i = 0; i < bars.length; i++) {
          x.globalAlpha = (i + .5) / bars.length <= p ? 1 : .28;
          var b = Math.max(2, bars[i] * h); x.fillRect(i * 5, (h - b) / 2, 3, b);
        }
        el.setAttribute('aria-valuenow', Math.round(p * len()));
        el.setAttribute('aria-valuetext', Math.round(p * len()) + ' of ' + Math.round(len()) + ' seconds');
      }
    }
    function loop() { draw(); raf = el.isConnected && mine() && state === 'playing' ? requestAnimationFrame(loop) : 0; }
    function sub() { if (!el.isConnected) return stop(); last = ''; draw(); if (!raf) loop(); }
    function stop() { cancelAnimationFrame(raf); raf = 0; ro.disconnect(); subs = subs.filter(function (f) { return f !== sub; }); }
    function seek(t) { t = Math.max(0, Math.min(len() - .2, t)); if (!mine()) play(track); if (audio.readyState) audio.currentTime = t; else audio.addEventListener('loadedmetadata', function () { audio.currentTime = t; }, { once: true }); last = ''; draw(); }
    var at = function (e) { var r = el.getBoundingClientRect(); seek((e.clientX - r.left) / r.width * len()); };
    el.setAttribute('role', 'slider'); el.tabIndex = 0; el.setAttribute('aria-label', 'Preview position'); el.setAttribute('aria-valuemin', 0); el.setAttribute('aria-valuemax', 30);
    el.onpointerdown = function (e) { el.setPointerCapture(e.pointerId); at(e); el.onpointermove = at; };
    el.onpointerup = el.onpointercancel = function () { el.onpointermove = null; };
    el.onkeydown = function (e) {
      var d = { ArrowRight: 2, ArrowUp: 2, ArrowLeft: -2, ArrowDown: -2 }[e.key];
      if (d) { e.preventDefault(); e.stopPropagation(); seek((mine() ? audio.currentTime : 0) + d); }
    };
    var ro = new ResizeObserver(size); ro.observe(el);
    subs.push(sub);
    load(track.id).ready.then(size);
  }

  var api = window.Music = {
    play: play, toggle: toggle, step: step, bands: bands, wave: wave, icon: icon, send: send, audio: audio, BANDS: BANDS, calm: calm,
    on: function (f) { subs.push(f); },
    get state() { return state; }, get track() { return cur; },
    is: function (id) { return !!cur && cur.id === id && (state === 'playing' || state === 'loading'); },
    next: null, reveal: null
  };
})();
