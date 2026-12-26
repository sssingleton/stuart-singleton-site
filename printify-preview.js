/* PRIVATE PREVIEW ONLY (2026-12-26): the buy window as "pick a product, then its type and size",
   with Printify satin posters and postcards added.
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
  var PRICES = { 'GLOBAL-BLP-8X12': 2300, 'GLOBAL-BLP-12X18': 2500, 'GLOBAL-BLP-16X24': 2700, 'GLOBAL-BLP-24X36': 4900,
    'PF-POSTCARD-10': 3200, 'PF-POSTCARD-30': 4200, 'PF-POSTCARD-50': 5600 };
  // [first item, each extra] in cents: US, Canada, everywhere else. null = no rate listed.
  var SMALL = { US: [699, 99], CA: [1209, 299], ROW: [1219, 299] };
  var LARGE = { US: [1319, 99], CA: null, ROW: [1319, 499] };
  // Postcards (blueprint 1073, 4.25x5.5, one photo per pack): $10.73+$6.99 · $14.27+$10.09 · $19.23+$12.79.
  // US only. A second pack is charged as a full one until Printify's extra-pack rate is checked.
  var CARDS = { 'PF-POSTCARD-10': 699, 'PF-POSTCARD-30': 1009, 'PF-POSTCARD-50': 1279 };
  var MOCKUPS = { '347': 1, '370': 1, '425': 1, '554': 1 };

  function isPoster(sku) { return String(sku || '').indexOf('GLOBAL-BLP') === 0; }
  function isPrintify(sku) { return isPoster(sku) || !!CARDS[sku]; }

  PRINT_SIZES.push({ sku: 'GLOBAL-BLP-24X36', label: '24×36" Poster', price: 4900, framed: false, material: 'poster', shortIn: 24, longIn: 36, ratio: 1.5, minDpi: 150 });
  var cards = [10, 30, 50].map(function (n) {
    return { sku: 'PF-POSTCARD-' + n, label: 'Pack of ' + n, price: PRICES['PF-POSTCARD-' + n], framed: false, material: 'postcard', shortIn: 4.25, longIn: 5.5, ratio: 5.5 / 4.25, minDpi: 150 };
  });
  cards.forEach(function (c) { PRINT_SIZES.push(c); });
  // Cards are trimmed to fit, so every printable photo gets them whatever its proportions.
  var fitSizes = sizesForPhoto;
  sizesForPhoto = function (px, ratio) {
    var fit = fitSizes(px, ratio).filter(function (s) { return s.material !== 'postcard'; });
    return fit.length ? fit.concat(cards) : fit;
  };
  Object.keys(PRICES).forEach(function (k) { SET_PRICES[k] = PRICES[k]; });
  PRINT_SIZES.forEach(function (s) { if (PRICES[s.sku]) s.price = PRICES[s.sku]; });
  PRINT_MATERIALS.push({ id: 'postcard', name: 'Postcards', desc: '' });

  // The products a buyer picks from. `types` are the materials inside each one.
  var PRODUCTS = [
    { name: 'Art print', desc: 'Matte fine-art paper, unframed. The best quality for a frame of your own.', types: [['paper', '']] },
    { name: 'Framed print', desc: 'Framed in wood with a white mat. Arrives ready to hang.', types: [['framed', '']] },
    { name: 'Canvas', desc: 'Stretched on a 1.5" deep wood bar. Arrives ready to hang.', types: [['canvas', 'No frame'], ['float', 'Thin wood frame']] },
    { name: 'Poster', desc: 'Lighter satin paper with a soft sheen, unframed. The cheapest way to go big.', types: [['poster', '']] },
    { name: 'Postcards', desc: '4.25×5.5" cards, all with this photo. The photo is trimmed a little to fit.', types: [['postcard', '']] }
  ];
  function productOf(mat) { return PRODUCTS.find(function (p) { return p.types.some(function (t) { return t[0] === mat; }); }); }

  // Redraw the material row as products, with the type choice (if there is one) under it.
  var sizeLabel = document.getElementById('print-size-grid').previousElementSibling;
  document.querySelector('#print-material-section .print-label').textContent = 'Choose a product';
  var types = document.createElement('div'); types.id = 'pf-types';
  document.getElementById('print-material-desc').insertAdjacentElement('afterend', types);
  var drawSizes = renderMaterialSizes;
  renderMaterialSizes = function () {
    function from(mats) { return Math.min.apply(null, _printFeasible.filter(function (s) { return mats.indexOf(sizeMaterial(s)) !== -1; }).map(function (s) { return s.price; })); }
    var now = productOf(_printMaterial);
    document.getElementById('print-material-row').innerHTML = PRODUCTS.map(function (p) {
      var have = p.types.map(function (t) { return t[0]; }).filter(function (m) { return _printFeasible.some(function (s) { return sizeMaterial(s) === m; }); });
      if (!have.length) return '';
      return '<button type="button" class="print-mat-btn' + (p === now ? ' selected' : '') + '" aria-pressed="' + (p === now) + '" onclick="selectMaterial(\'' + (p === now ? _printMaterial : have[0]) + '\')"><b>' + p.name + '</b><span>from $' + from(have) / 100 + '</span></button>';
    }).join('');
    document.getElementById('print-material-desc').textContent = now.desc;
    var avail = now.types.filter(function (t) { return _printFeasible.some(function (s) { return sizeMaterial(s) === t[0]; }); });
    types.innerHTML = avail.length < 2 ? '' : '<span class="print-label">Type</span><div>' + avail.map(function (t) {
      return '<button type="button" class="pf-type' + (t[0] === _printMaterial ? ' selected' : '') + '" onclick="selectMaterial(\'' + t[0] + '\')">' + t[1] + '</button>';
    }).join('') + '</div>';
    var card = _printMaterial === 'postcard';
    sizeLabel.textContent = card ? 'How many' : 'Size';
    if (card) _printSizeNote = '';
    drawSizes();
  };
  _printMaterial = 'poster';

  // Poster shipping comes from Printify's list; every other print still asks the live quote.
  var liveFetch = setShipFetch;
  setShipFetch = function (cc, items, done) {
    if (!items.length || !items.every(function (it) { return isPrintify(it.sku); })) return liveFetch(cc, items, done);
    var first = 0, extra = 0, sub = 0, noRate = SHIP_PAPER.indexOf(cc) === -1;
    items.forEach(function (it) {
      if (CARDS[it.sku]) {
        if (cc !== 'US') { noRate = true; return; }
        extra += CARDS[it.sku] * it.copies; sub += PRICES[it.sku] * it.copies; return;
      }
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

  // Poster picked on a photo that has a Printify mockup: show the mockup.
  var drawPreview = renderPrintPreview;
  renderPrintPreview = function () {
    drawPreview();
    var frame = document.getElementById('print-preview-frame');
    // Sideways photos: size by width, or a phone squeezes them into a square crop.
    if (frame && !_printPhotoIsPortrait) { frame.style.height = 'auto'; frame.style.width = frame.style.maxWidth = '78%'; }
    var on = isPoster(_printSku) && MOCKUPS[String(_printPhotoId)];
    var note = document.querySelector('#print-modal .print-note');
    if (note) note.innerHTML = note.innerHTML.replace(/via (Prodigi|Printify)/, isPrintify(_printSku) ? 'via Printify' : 'via Prodigi');
    var cap = document.getElementById('print-preview-caption');
    var size = PRINT_SIZES.find(function (s) { return s.sku === _printSku; });
    if (size && size.material === 'postcard') cap.textContent = 'postcard · ' + size.label + ' · all this photo';
    else if (size && isPoster(size.sku)) cap.textContent = size.label.toLowerCase();
    else if (size && size.material === 'float') cap.textContent = size.label.replace('Float Canvas', 'canvas') + ' · thin ' + _printFrameColor + ' frame';
    document.getElementById('print-frame-label').textContent = 'Frame color';
    if (!on) return;
    var title = (PHOTOS.find(function (p) { return String(p.id) === String(_printPhotoId); }) || {}).title || 'Photo';
    var img = document.createElement('img');
    img.className = 'pv-mockup-img pf-mockup';
    img.alt = title + ', satin poster';
    img.src = '/mockups/printify/poster-' + _printPhotoId + '-front.jpg';
    var stage = document.getElementById('print-preview-stage');
    // Hidden, not removed: openPrintModal needs the frame for the next photo.
    document.getElementById('print-preview-frame').style.display = 'none';
    stage.appendChild(img);
    cap.textContent = size.label.toLowerCase() + ' · clips not included';
  };

  var openPanel = openPrintModal;
  openPrintModal = function (id) {
    var old = document.querySelector('.pf-mockup'); if (old) old.remove();
    document.getElementById('print-preview-frame').style.display = '';
    return openPanel(id);
  };

  var st = document.createElement('style');
  st.textContent = '#print-material-section .print-mat-row{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}'
    + '#print-material-section .print-mat-btn{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:58px;padding:8px 4px;letter-spacing:.02em;color:#3a362f}'
    + '#print-material-section .print-mat-btn b{font-size:12px;font-weight:500}'
    + '#print-material-section .print-mat-btn span{font-size:10px;color:#6a655c}'
    + '#print-material-section .print-mat-btn.selected,.pf-type.selected{border-color:#1a1a1a;box-shadow:inset 0 0 0 1px #1a1a1a;color:#1a1a1a;background:#f6f5f2}'
    + '#print-material-section .print-mat-desc{font-size:11px;color:#6a655c;letter-spacing:0}'
    + '#print-material-section .print-label,#print-size-grid .print-size-note{color:#6a655c}'
    + '#pf-types:not(:empty){margin-top:18px}#pf-types div{display:flex;gap:6px}'
    + '.pf-type{font-family:var(--mono);font-size:11px;min-height:44px;padding:0 16px;border:1px solid #d8d5cd;background:#fff;color:#3a362f;cursor:none}'
    + '#print-size-grid span.ps-size{font-size:12px}#print-size-grid span.ps-price{font-size:11px;color:#6a655c}'
    + '.pv-frame.postcard{border:1px solid #e2dfd7;background:#fff}'
    + '.pf-mockup{max-width:100%!important;max-height:100%!important;box-shadow:none}'
    + '#pf-badge{position:fixed;left:12px;bottom:12px;z-index:990;background:#1a1a1a;color:#fff;font-family:var(--mono);font-size:10px;letter-spacing:.08em;padding:8px 12px;pointer-events:none}'
    + '@media(max-width:700px){#pf-badge{display:none}#print-material-section .print-mat-row{grid-template-columns:repeat(3,1fr)}}';
  document.head.appendChild(st);
  var badge = document.createElement('div');
  badge.id = 'pf-badge'; badge.textContent = 'Private preview · checkout is off';
  document.body.appendChild(badge);
  document.querySelector('#print-modal .print-modal-header span').textContent = '// preview · checkout off';
})();
