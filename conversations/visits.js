// First-party visit counts for Conversations, read on /conversations/drafts.
// Sends page_view, then conversation_read once someone has spent 30 seconds on the page and
// scrolled to the sources. Same session id as the rest of the site; see api/track.js.
(function () {
  try { if (localStorage.getItem('ss_admin') === '1') return; } catch (e) {}
  var IDLE = 1800000, sid;
  try {
    var t = +localStorage.getItem('ss_sid_t') || 0;
    sid = localStorage.getItem('ss_sid');
    if (!sid || Date.now() - t > IDLE) {
      sid = Array.from(crypto.getRandomValues(new Uint8Array(12)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      localStorage.setItem('ss_sid', sid);
    }
    localStorage.setItem('ss_sid_t', String(Date.now()));
  } catch (e) { sid = String(Date.now()) + Math.random().toString(16).slice(2); }

  var coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  var device = coarse ? (Math.min(innerWidth, innerHeight) < 600 ? 'mobile' : 'tablet') : 'desktop';
  function send(event) {
    var body = JSON.stringify({ e: event, s: sid, p: location.pathname, d: device, w: navigator.webdriver ? 1 : 0,
      r: document.referrer ? document.referrer.slice(0, 200) : null });
    try { if (navigator.sendBeacon && navigator.sendBeacon('/api/track', new Blob([body], { type: 'application/json' }))) return; } catch (e) {}
    try { fetch('/api/track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {}); } catch (e) {}
  }
  send('page_view');

  var end = document.querySelector('.sources');
  if (!end || !window.IntersectionObserver) return;
  var seconds = 0, reached = false;
  var timer = setInterval(function () {
    if (document.visibilityState === 'visible') seconds++;
    if (reached && seconds >= 30) { clearInterval(timer); send('conversation_read'); }
  }, 1000);
  new IntersectionObserver(function (entries, io) {
    if (entries.some(function (x) { return x.isIntersecting; })) { reached = true; io.disconnect(); }
  }).observe(end);
})();
