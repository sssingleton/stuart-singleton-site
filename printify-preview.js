/* PRIVATE PREVIEW ONLY (2026-12-26): Printify satin posters inside the shop's existing Poster choice.
   Does nothing on stuartsingleton.com. On a preview address it shows the proposed sizes, prices,
   shipping and Printify mockups, and turns every checkout off.
   Going live for real means changing print_products, create-checkout-session and the order webhook,
   not loading this file. */
(function () {
  if (/(^|\.)stuartsingleton\.com$/.test(location.hostname)) return;

  // First, so nothing below can leave a checkout on: block every order request and all stats.
  // Price and shipping quotes (quoteOnly) still go through.
  function blocked(url, body) {
    url = String((url && url.url) || url);
    return url.indexOf('/api/track') !== -1 || (/checkout/.test(url) && !/"quoteOnly":true/.test(String(body || '')));
  }
  var realFetch = window.fetch, realBeacon = navigator.sendBeacon;
  window.fetch = function (url, opt) {
    return blocked(url, opt && opt.body) ? Promise.reject(new Error('This is a preview, so checkout is off.')) : realFetch.apply(window, arguments);
  };
  if (realBeacon) navigator.sendBeacon = function (url, data) { return blocked(url, '') ? true : realBeacon.call(navigator, url, data); };
  function off(id) { document.getElementById(id).textContent = 'This is a preview, so checkout is off.'; }
  submitPrintOrder = function () { off('print-error'); };
  addToCart = function () { off('print-error'); };
  checkoutCart = function () { off('cart-error'); };

  // Printify Choice, satin poster (blueprint 1697), read 2026-12-26: cost to make, US shipping.
  // 8x12 $6.87+$6.99 · 12x18 $7.69+$6.99 · 16x24 $8.67+$6.99 · 24x36 $16.06+$13.19
  // Prices keep 50% of what the buyer pays, after shipping and Stripe's 2.9% + 30c.
  var PRICES = { 'GLOBAL-BLP-8X12': 2300, 'GLOBAL-BLP-12X18': 2500, 'GLOBAL-BLP-16X24': 2700, 'GLOBAL-BLP-24X36': 4900 };
  // [first item, each extra] in cents: US, Canada, everywhere else. null = no rate listed.
  var SMALL = { US: [699, 99], CA: [1209, 299], ROW: [1219, 299] };
  var LARGE = { US: [1319, 99], CA: null, ROW: [1319, 499] };
  var MOCKUPS = { '347': 1, '370': 1, '425': 1, '554': 1 };

  function isPoster(sku) { return String(sku || '').indexOf('GLOBAL-BLP') === 0; }

  PRINT_SIZES.push({ sku: 'GLOBAL-BLP-24X36', label: '24×36" Poster', price: 4900, framed: false, material: 'poster', shortIn: 24, longIn: 36, ratio: 1.5, minDpi: 150 });
  Object.keys(PRICES).forEach(function (k) { SET_PRICES[k] = PRICES[k]; });
  PRINT_SIZES.forEach(function (s) { if (PRICES[s.sku]) s.price = PRICES[s.sku]; });
  PRINT_MATERIALS.forEach(function (m) {
    if (m.id === 'poster') m.desc = 'Satin poster paper with a soft sheen, unframed, no hanging hardware. The budget option. For heirloom quality, pick Paper.';
  });
  _printMaterial = 'poster';

  // Poster shipping comes from Printify's list; every other print still asks the live quote.
  var liveFetch = setShipFetch;
  setShipFetch = function (cc, items, done) {
    if (!items.length || !items.every(function (it) { return isPoster(it.sku); })) return liveFetch(cc, items, done);
    var first = 0, extra = 0, sub = 0, noRate = SHIP_PAPER.indexOf(cc) === -1;
    items.forEach(function (it) {
      var r = (it.sku === 'GLOBAL-BLP-24X36' ? LARGE : SMALL)[cc === 'US' || cc === 'CA' ? cc : 'ROW'];
      if (!r) { noRate = true; return; }
      first = Math.max(first, r[0] - r[1]);
      extra += r[1] * it.copies;
      sub += PRICES[it.sku] * it.copies;
    });
    var ship = Math.ceil((first + extra) / 100) * 100;
    SET_SHIP[setShipKey(cc, items)] = noRate ? { state: 'blocked', msg: '' } : { state: 'ok', cents: ship, total: sub + ship, subtotal: sub };
    // Later, like the real quote, so the panel is not redrawn from inside its own drawing.
    if (done) setTimeout(function () { done(SET_SHIP[setShipKey(cc, items)]); }, 0);
  };

  // Poster picked on a photo that has mockups: show Printify's mockup, with a way back to the photo.
  var view = 'front';
  var drawPreview = renderPrintPreview;
  var bar = document.createElement('div');
  bar.id = 'pf-views';
  bar.innerHTML = '<button type="button" data-v="front">The poster</button><button type="button" data-v="photo">Just the photo</button>';
  document.getElementById('print-preview-caption').insertAdjacentElement('afterend', bar);
  bar.addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    view = b.dataset.v; renderPrintPreview();
  });
  renderPrintPreview = function () {
    drawPreview();
    var frame = document.getElementById('print-preview-frame');
    // Sideways photos: size by width, or a phone squeezes them into a square crop.
    if (frame && !_printPhotoIsPortrait) { frame.style.height = 'auto'; frame.style.width = frame.style.maxWidth = '78%'; }
    var on = isPoster(_printSku) && MOCKUPS[String(_printPhotoId)];
    bar.style.display = on ? 'flex' : 'none';
    var note = document.querySelector('#print-modal .print-note');
    if (note) note.innerHTML = note.innerHTML.replace(/via (Prodigi|Printify)/, isPoster(_printSku) ? 'via Printify' : 'via Prodigi');
    if (!on) return;
    [].forEach.call(bar.children, function (b) { b.classList.toggle('selected', b.dataset.v === view); });
    if (view === 'photo') return;
    var title = (PHOTOS.find(function (p) { return String(p.id) === String(_printPhotoId); }) || {}).title || 'Photo';
    var img = document.createElement('img');
    img.className = 'pv-mockup-img pf-mockup';
    img.alt = title + ', satin poster';
    img.src = '/mockups/printify/poster-' + _printPhotoId + '-front.jpg';
    var stage = document.getElementById('print-preview-stage');
    // Hidden, not removed: openPrintModal needs the frame for the next photo.
    document.getElementById('print-preview-frame').style.display = 'none';
    stage.appendChild(img);
    document.getElementById('print-preview-caption').textContent = 'satin poster · shown at 16×24" · clips not included';
  };

  var openPanel = openPrintModal;
  openPrintModal = function (id) {
    var old = document.querySelector('.pf-mockup'); if (old) old.remove();
    document.getElementById('print-preview-frame').style.display = '';
    return openPanel(id);
  };

  var st = document.createElement('style');
  st.textContent = '#pf-views{display:none;gap:6px;justify-content:center;flex-wrap:wrap;padding:14px 16px 6px}'
    + '#pf-views button{font-family:var(--mono);font-size:10px;letter-spacing:.08em;min-height:40px;padding:0 14px;border:1px solid #d8d5cd;background:#fff;color:#6a655c}'
    + '#pf-views button.selected{border-color:#1a1a1a;color:#1a1a1a;background:#f6f5f2}'
    + '.pf-mockup{max-width:100%!important;max-height:100%!important;box-shadow:none}'
    + '#pf-badge{position:fixed;left:12px;bottom:12px;z-index:990;background:#1a1a1a;color:#fff;font-family:var(--mono);font-size:10px;letter-spacing:.08em;padding:8px 12px;pointer-events:none}'
    + '@media(max-width:700px){#pf-badge{display:none}}';
  document.head.appendChild(st);
  var badge = document.createElement('div');
  badge.id = 'pf-badge'; badge.textContent = 'Private preview · checkout is off';
  document.body.appendChild(badge);
  document.querySelector('#print-modal .print-modal-header span').textContent = '// preview · checkout off';
})();
