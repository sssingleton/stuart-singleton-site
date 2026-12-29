/* PRIVATE PREVIEW ONLY (2026-12-26): the buy window as "pick a product, then its type and size",
   with Printify satin posters and postcards added.
   Does nothing on stuartsingleton.com. On a preview address it shows the proposed sizes, prices
   and Printify mockups, and turns every checkout off.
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
  checkoutCart = function () { off('cart-error'); };

  // Printify Choice, satin poster (blueprint 1697), read 2026-12-26: cost to make, US shipping.
  // 8x12 $6.87+$6.99 · 12x18 $7.69+$6.99 · 16x24 $8.67+$6.99 · 24x36 $16.06+$13.19
  // Prices keep 50% of what the buyer pays, after shipping and Stripe's 2.9% + 30c.
  var PRICES = { 'GLOBAL-BLP-8X12': 2300, 'GLOBAL-BLP-12X18': 2500, 'GLOBAL-BLP-16X24': 2700, 'GLOBAL-BLP-24X36': 4900,
    'PF-POSTCARD-10': 3200, 'PF-POSTCARD-30': 4200, 'PF-POSTCARD-50': 5600 };
  // Printify shipping, used in the cart only. [first item, each extra] in cents. null = no rate listed.
  var SMALL = { US: [699, 99], CA: [1209, 299], ROW: [1219, 299] };
  var LARGE = { US: [1319, 99], CA: null, ROW: [1319, 499] };
  // Postcards (blueprint 1073, 4.25x5.5, one photo per pack): $10.73+$6.99, $14.27+$10.09, $19.23+$12.79.
  // US only. A second pack is charged as a full one until Printify's extra-pack rate is checked.
  var CARDS = { 'PF-POSTCARD-10': 699, 'PF-POSTCARD-30': 1009, 'PF-POSTCARD-50': 1279 };
  var MOCKUPS = { '347': 1, '370': 1, '425': 1, '554': 1 };

  function isPoster(sku) { return String(sku || '').indexOf('GLOBAL-BLP') === 0; }
  function isPrintify(sku) { return isPoster(sku) || !!CARDS[sku]; }
  // Postcards are not paper prints, so they never count toward the paper discount.
  var materialOf = skuMaterial;
  skuMaterial = function (sku) { return CARDS[sku] ? 'postcard' : materialOf(sku); };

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

  // No country question and no shipping amount in here (Stuart, 2026-12-28). Shipping belongs to checkout.
  // The cart keeps its country choice, for anyone sending a print to another country.
  var shipLine = renderShipStatus;
  renderShipStatus = function (id) { if (id !== 'print-ship-status') return shipLine.apply(null, arguments); var el = document.getElementById(id); if (el) { el.innerHTML = ''; el.style.display = 'none'; } };
  shipPrintTotal = updatePrintTotal = function () {
    if (!_printSku) return;
    var n = parseInt(document.getElementById('print-copies').value || 1, 10) || 1;
    document.getElementById('print-total-row').innerHTML = 'Total: <strong>' + cartMoney(_printPriceCents * n) + '</strong> &middot; shipping added at checkout';
  };

  // Cart shipping: Printify items from the rates above, everything else from the live quote.
  var liveFetch = setShipFetch;
  setShipFetch = function (cc, items, done) {
    var mine = items.filter(function (it) { return isPrintify(it.sku); });
    var rest = items.filter(function (it) { return !isPrintify(it.sku); });
    if (!mine.length) return liveFetch(cc, items, done);
    var first = 0, extra = 0, sub = 0, noRate = SHIP_PAPER.indexOf(cc) === -1, key = setShipKey(cc, items);
    mine.forEach(function (it) {
      sub += PRICES[it.sku] * it.copies;
      if (CARDS[it.sku]) { if (cc !== 'US') noRate = true; extra += CARDS[it.sku] * it.copies; return; }
      var r = (it.sku === 'GLOBAL-BLP-24X36' ? LARGE : SMALL)[cc === 'US' || cc === 'CA' ? cc : 'ROW'];
      if (!r) { noRate = true; return; }
      first = Math.max(first, r[0] - r[1]);
      extra += r[1] * it.copies;
    });
    var ship = Math.ceil((first + extra) / 100) * 100;
    function finish(q) {
      SET_SHIP[key] = noRate ? { state: 'blocked', msg: '' } : q.state !== 'ok' ? q
        : { state: 'ok', cents: q.cents + ship, total: q.total + sub + ship, subtotal: q.subtotal + sub };
      if (done) done(SET_SHIP[key]);
    }
    SET_SHIP[key] = { state: 'loading' };
    // Later, like the real quote, so the panel is not redrawn from inside its own drawing.
    if (noRate || !rest.length) { setTimeout(function () { finish({ state: 'ok', cents: 0, total: 0, subtotal: 0 }); }, 0); return; }
    var restKey = setShipKey(cc, rest);
    if (SET_SHIP[restKey] && SET_SHIP[restKey].state === 'loading') delete SET_SHIP[restKey];
    liveFetch(cc, rest, finish);
  };

  // Say what each cart line really is; the live cart calls everything without a frame "fine-art paper".
  var drawCart = renderCart, KINDS = { poster: 'satin poster', postcard: 'postcards, 4.25×5.5"', canvas: 'canvas, no frame' };
  renderCart = function () {
    drawCart();
    var metas = document.querySelectorAll('#cart-lines .cart-line-meta');
    CART.forEach(function (it, i) { var k = KINDS[skuMaterial(it.sku)]; if (k && metas[i]) metas[i].textContent = k; });
    var note = document.querySelector('#cart-foot .print-note');
    if (note && CART.some(function (it) { return isPrintify(it.sku); })) {
      note.innerHTML = note.innerHTML.replace('via Prodigi', CART.every(function (it) { return isPrintify(it.sku); }) ? 'via Printify' : 'via Prodigi and Printify');
    }
  };

  // ?cart=1 on a preview with an empty cart: start with two things in it, so the cart can be reviewed.
  if (/[?&]cart=1/.test(location.search)) { try {
    if (!JSON.parse(localStorage.getItem(CART_KEY) || '[]').length) {
      var src = 'https://zbcdeglxwrappriwpxwt.supabase.co/storage/v1/object/public/photos/photo_1784144295478.jpg';
      localStorage.setItem(CART_KEY, JSON.stringify([
        { photoId: 370, sku: 'GLOBAL-BLP-12X18', frameColor: null, variant: 'print-master', copies: 1, priceCents: 2500, sizeLabel: '12×18" Poster', thumb: src },
        { photoId: 370, sku: 'PF-POSTCARD-10', frameColor: null, variant: 'print-master', copies: 2, priceCents: 3200, sizeLabel: 'Pack of 10', thumb: src }]));
    }
  } catch (e) {} }

  // The cart's country menu, drawn in the site's own style instead of the browser's.
  // The shop redraws this line whenever a quote arrives, so each redraw is dressed again.
  var shipBox = document.getElementById('cart-ship-status'), menuOpen = false, refocus = false;
  function dressShipMenu() {
    var sel = shipBox.querySelector('select.ship-pick');
    if (!sel) return;
    var opts = [].slice.call(sel.options).filter(function (o) { return o.value; });
    var at = Math.max(0, opts.findIndex(function (o) { return o.value === sel.value; })), typed = '', typedAt = 0;
    var rest = document.createElement('div'); rest.className = 'pf-ship-note';
    while (sel.nextSibling) rest.appendChild(sel.nextSibling);
    if (rest.firstChild && rest.firstChild.nodeType === 3) rest.firstChild.nodeValue = rest.firstChild.nodeValue.replace(/^\s*·\s*/, '');
    var wrap = document.createElement('div'); wrap.className = 'pf-ship';
    wrap.innerHTML = '<span class="pf-ship-label" id="pf-ship-label">Ship to</span><div class="pf-ship-field">'
      + '<button type="button" class="pf-ship-btn" id="pf-ship-btn" role="combobox" aria-haspopup="listbox" aria-controls="pf-ship-list" aria-labelledby="pf-ship-label pf-ship-now"><span id="pf-ship-now"></span><i aria-hidden="true"></i></button>'
      + '<ul class="pf-ship-list" id="pf-ship-list" role="listbox" aria-labelledby="pf-ship-label"></ul></div>';
    var btn = wrap.querySelector('button'), list = wrap.querySelector('ul');
    wrap.querySelector('#pf-ship-now').textContent = sel.value ? sel.options[sel.selectedIndex].text : 'Choose a country';
    opts.forEach(function (o, i) {
      var li = document.createElement('li');
      li.id = 'pf-ship-' + i; li.textContent = o.text; li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(!!sel.value && o.value === sel.value));
      if (o.value === '__other') li.className = 'other';
      li.addEventListener('click', function () { pick(i); });
      li.addEventListener('mousemove', function () { if (at !== i) mark(i, true); });
      list.appendChild(li);
    });
    function mark(i, still) {
      if (list.children[at]) list.children[at].classList.remove('at');
      at = Math.max(0, Math.min(opts.length - 1, i));
      var li = list.children[at]; li.classList.add('at');
      btn.setAttribute('aria-activedescendant', li.id);
      if (still) return;
      if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
      else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
    }
    function show(on) {
      menuOpen = on;
      wrap.classList.toggle('open', on);
      btn.setAttribute('aria-expanded', String(on));
      if (!on) { btn.removeAttribute('aria-activedescendant'); return; }
      var r = btn.getBoundingClientRect(), up = r.top - 12, down = innerHeight - r.bottom - 12;
      wrap.classList.toggle('down', down > up);
      list.style.maxHeight = Math.min(286, Math.max(up, down)) + 'px';
      mark(at);
      list.scrollTop = list.children[at].offsetTop - (list.clientHeight - list.children[at].offsetHeight) / 2;
    }
    function pick(i) { show(false); refocus = opts[i].value !== '__other'; pickShipDest(opts[i].value); }
    btn.addEventListener('click', function () { show(!menuOpen); });
    btn.addEventListener('focus', function () { refocus = true; }); // a redraw must not drop the keyboard's place
    btn.addEventListener('blur', function () { setTimeout(function () { if (menuOpen && btn.isConnected && document.activeElement !== btn) show(false); }, 0); });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    btn.addEventListener('keydown', function (e) {
      var k = e.key;
      if (!menuOpen) { if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); show(true); } return; }
      if (k === 'Escape') { e.stopPropagation(); show(false); }
      else if (k === 'Enter' || k === ' ') { e.preventDefault(); pick(at); }
      else if (k === 'ArrowDown') { e.preventDefault(); mark(at + 1); }
      else if (k === 'ArrowUp') { e.preventDefault(); mark(at - 1); }
      else if (k === 'Home') { e.preventDefault(); mark(0); }
      else if (k === 'End') { e.preventDefault(); mark(opts.length - 1); }
      else if (k.length === 1 && !e.metaKey && !e.ctrlKey) {
        typed = (Date.now() - typedAt < 900 ? typed : '') + k.toLowerCase(); typedAt = Date.now();
        var hit = opts.findIndex(function (o) { return o.text.toLowerCase().indexOf(typed) === 0; });
        if (hit !== -1) mark(hit);
      }
    });
    var hadFocus = refocus || menuOpen;
    shipBox.textContent = '';
    shipBox.appendChild(wrap);
    if (rest.textContent.trim()) shipBox.appendChild(rest);
    if (hadFocus) btn.focus({ preventScroll: true });
    show(menuOpen);
    try { addHover('#cart-ship-status button, #cart-ship-status li'); } catch (e) {}
  }
  new MutationObserver(dressShipMenu).observe(shipBox, { childList: true });
  document.addEventListener('focusin', function (e) { if (e.target.id !== 'pf-ship-btn') refocus = false; });
  // iPhones do not focus a tapped button, so a tap elsewhere has to close the menu too.
  document.addEventListener('pointerdown', function (e) {
    if (e.target.closest && e.target.closest('.pf-ship-field')) return;
    refocus = false;
    if (menuOpen) {
      menuOpen = false;
      var w = shipBox.querySelector('.pf-ship'); if (w) { w.classList.remove('open'); w.querySelector('button').setAttribute('aria-expanded', 'false'); }
    }
  });

  // Poster picked on a photo that has a Printify mockup: show the mockup.
  var drawPreview = renderPrintPreview, noteHtml = '';
  renderPrintPreview = function () {
    drawPreview();
    var frame = document.getElementById('print-preview-frame');
    // Sideways photos: size by width, or a phone squeezes them into a square crop.
    if (frame && !_printPhotoIsPortrait) { frame.style.height = 'auto'; frame.style.width = frame.style.maxWidth = '78%'; }
    var on = isPoster(_printSku) && MOCKUPS[String(_printPhotoId)];
    var note = document.querySelector('#print-modal .print-note');
    if (note) {
      noteHtml = noteHtml || note.innerHTML;
      note.innerHTML = !isPrintify(_printSku) ? noteHtml : isPoster(_printSku) ? noteHtml.replace('via Prodigi', 'via Printify')
        : 'Printed on demand via Printify · Ships within the US only · Secure checkout via Stripe';
    }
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
    + '#cart-ship-status{margin:0}.pf-ship-label{display:block;font-size:9px;letter-spacing:.18em;text-transform:uppercase;color:#6a655c;margin-bottom:8px}'
    + '.pf-ship-field{position:relative}'
    + '#cart-ship-status .pf-ship-btn{display:flex;align-items:center;justify-content:space-between;width:100%;min-height:46px;padding:0 14px;border:1px solid #d8d5cd;background:#fff;color:#1a1a1a;font-size:12px;letter-spacing:.06em;text-align:left;transition:border-color .2s}'
    + '#cart-ship-status .pf-ship-btn::after{content:none}#cart-ship-status .pf-ship-btn:hover{border-color:#b3aea3}'
    + '#cart-ship-status .pf-ship.open .pf-ship-btn,#cart-ship-status .pf-ship-btn:focus-visible{border-color:#1a1a1a;outline:none;box-shadow:inset 0 0 0 1px #1a1a1a}'
    + '.pf-ship-btn i{width:7px;height:7px;border:solid #1a1a1a;border-width:0 1px 1px 0;transform:translateY(-2px) rotate(45deg);flex:0 0 auto;margin:0 3px 0 12px}'
    + '.pf-ship.open .pf-ship-btn i{transform:translateY(2px) rotate(225deg)}'
    + '.pf-ship-list{display:none;position:absolute;left:0;right:0;bottom:calc(100% + 4px);z-index:5;margin:0;padding:0;list-style:none;overflow-y:auto;overscroll-behavior:contain;background:#fff;border:1px solid #1a1a1a;box-shadow:0 12px 34px rgba(20,18,15,.16);scrollbar-width:thin;scrollbar-color:#c9c4ba transparent}'
    + '.pf-ship.open .pf-ship-list{display:block}.pf-ship.down .pf-ship-list{bottom:auto;top:calc(100% + 4px)}'
    + '.pf-ship-list li{display:flex;align-items:center;justify-content:space-between;min-height:44px;padding:0 14px;font-size:12px;letter-spacing:.06em;line-height:1.3;color:#3a362f;border-bottom:1px solid #f0eee8;cursor:none}'
    + '.pf-ship-list li:last-child{border-bottom:none}.pf-ship-list li.at{background:#f6f5f2;color:#1a1a1a}'
    + '.pf-ship-list li[aria-selected=true]{color:#1a1a1a}.pf-ship-list li[aria-selected=true]::after{content:"✓"}'
    + '.pf-ship-list li.other{color:#6a655c}'
    + '.pf-ship-note{margin-top:9px;font-size:11px;letter-spacing:.04em;line-height:1.6}#cart-ship-status .pf-ship-note button,#cart-ship-status .pf-ship-note a{font-size:11px;letter-spacing:.04em}'
    + '.pf-mockup{max-width:100%!important;max-height:100%!important;box-shadow:none}'
    + '#pf-badge{position:fixed;left:12px;bottom:12px;z-index:990;background:#1a1a1a;color:#fff;font-family:var(--mono);font-size:10px;letter-spacing:.08em;padding:8px 12px;pointer-events:none}'
    + '@media(max-width:700px){#pf-badge{display:none}#print-material-section .print-mat-row{grid-template-columns:repeat(3,1fr)}}';
  document.head.appendChild(st);
  var badge = document.createElement('div');
  badge.id = 'pf-badge'; badge.textContent = 'Private preview · checkout is off';
  document.body.appendChild(badge);
  document.querySelector('#print-modal .print-modal-header span').textContent = '// preview · checkout off';
})();
