/* Motion styles for type: any font the page has loaded, any word.
   Used by /fonts (Motion row in the font window) and tools/og-motion (animated share previews).
     const m = SSMotion.layout(ctx, 'Word', {font: px => `800 ${px}px "Inter Tight"`, width: 1100, tracking: -0.075});
     SSMotion.draw(ctx, m, 'voices', p, {x, y, ink, accent, room});
   p runs 0 to 1. Every style starts and ends on the plain word, so styles can be played in any order and looped.
   x = left edge, y = middle of the capitals, room = tallest a letter may grow.
   glow = blur in pixels around solid letters and the ball (for dark backgrounds).
   To add a style, add an entry to STYLES: letter(c) returns what one letter does at p (see "letters" below for the
   values it can return), bands(p) slices the whole word, copies(p) adds outlines, ball(m, p) adds the bouncing ball.
   For a scene with several lines, work out each letter yourself and call SSMotion.letters (see tools/og-motion). */
(function (root) {
  const clamp = v => Math.max(0, Math.min(1, v));
  const inOut = t => (t = clamp(t), t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const out = t => 1 - Math.pow(1 - clamp(t), 4);
  /* overshoots, then settles exactly on 1 */
  const spring = t => (t = clamp(t), t === 1 ? 1 : 1 - Math.exp(-7 * t) * Math.cos(11 * t) * (1 - t));
  const bump = (u, at, wide) => Math.exp(-Math.pow((u - at) / wide, 2));
  const noise = (i, k) => { const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return s - Math.floor(s); };
  /* a letter's own time inside the style: later letters start later, all finish by p = 1 */
  const stagger = (p, i, n, spread) => clamp((p - spread * (n > 1 ? i / (n - 1) : 0)) / (1 - spread));

  /* where the ball hops: enters, lands on each letter in turn, leaves toward the viewer */
  const BALL = { empty: .16, enter: .2, first: .28, last: .82 };
  const landing = (i, n) => BALL.first + (BALL.last - BALL.first) * (n > 1 ? i / (n - 1) : 0);
  /* a path through points {t, x, y, r} with an arc of height h between them */
  function hop(points, t, h) {
    if (t <= points[0].t) return points[0];
    for (let k = 1; k < points.length; k++) if (t <= points[k].t) {
      const a = points[k - 1], b = points[k], q = (t - a.t) / (b.t - a.t), up = b.h == null ? h : b.h;
      return { x: a.x + (b.x - a.x) * q, y: a.y + (b.y - a.y) * q - up * 4 * q * (1 - q), r: a.r + (b.r - a.r) * q };
    }
    return points[points.length - 1];
  }

  /* c = {p, i, n, m: the layout, u: place in the word 0 to 1, max: tallest scale allowed, room} */
  const STYLES = {
    ball: {
      name: 'Ball', seconds: 4.4,
      about: 'Letters empty to outlines, then a ball bounces across and fills each one it lands on.',
      letter({ p, i, n }) {
        if (p <= 0 || p >= 1) return {};
        const on = landing(i, n);
        return { fill: p < .02 + BALL.empty * .8 * noise(i, 3) || p >= on ? 1 : 0, tint: p >= on ? 1 - clamp((p - on) / .06) : 0 };
      },
      ball(m, p) {
        if (p < BALL.enter || p >= 1) return null;
        const r = m.cap * .1, top = -m.cap / 2 - r, g = m.glyphs, end = m.width;
        return hop([{ t: BALL.enter, x: -m.cap, y: top - m.cap * .9, r: r * .6, h: 0 },
          ...g.map((o, i) => ({ t: landing(i, g.length), x: o.mid, y: top, r, h: i ? null : 0 })),
          { t: .87, x: end + m.cap * .5, y: 0, r, h: m.cap * .4 }, { t: 1, x: end + m.cap * 4, y: m.cap * 5, r: m.cap * 1.6, h: 0 }], p, m.cap * .45);
      },
    },
    widen: {
      name: 'Widen', seconds: 3,
      about: 'Letters take turns stretching wide and push the rest along.',
      letter({ p, i, m }) {
        const list = m.wideable, k = list.indexOf(i); if (k < 0) return {};
        const step = list.length > 1 ? .5 / (list.length - 1) : 0, t = (p - k * step) / .5;
        return { wide: m.cap * .85 * inOut(t / .35) * (1 - inOut((t - .6) / .4)) };
      },
      centered: true,
    },
    hop: {
      name: 'Hop', seconds: 2.6,
      about: 'The front of the word lifts to its own line, the rest slides under it, then they rejoin.',
      letter({ p, i, n, m, room }) {
        const cut = Math.max(1, Math.round(n * .4)); if (n < 2) return {};
        const lift = Math.min(m.cap * .62, Math.max(0, (room - m.cap) / 2));
        const up = inOut(p / .22) * (1 - inOut((p - .78) / .22)), over = inOut((p - .18) / .22) * (1 - inOut((p - .58) / .22));
        const gap = m.glyphs[cut].mid - m.glyphs[cut].w / 2 - (m.glyphs[0].mid - m.glyphs[0].w / 2);
        return i < cut ? { dy: -lift * up } : { dy: lift * up, dx: -gap * over };
      },
    },
    voices: {
      name: 'Voices', seconds: 4.4,
      about: 'Two people talking: one side of the word speaks, the other answers.',
      letter({ p, i, u, max }) {
        const talk = (at, k) => bump(u, at, .2) * (.5 + .5 * noise(i, k));
        const poses = [0, .95 * bump(u, .2, .17) + .8 * bump(u, .8, .15), talk(.2, 1), talk(.24, 2) * .8, talk(.78, 3), talk(.8, 4) * .8, talk(.2, 5) + talk(.8, 6), 0];
        const at = [0, .28, .46, .55, .64, .73, .82, .94];
        let v = 0;
        for (let k = 1; k < poses.length; k++) if (p >= at[k - 1]) {
          const move = k === poses.length - 1 ? .06 : .1;
          v = poses[k - 1] + (poses[k] - poses[k - 1]) * spring((p - at[k - 1]) / move);
        }
        return { sy: 1 + Math.max(-.3, v) * (max - 1) };
      },
    },
    stretch: {
      name: 'Stretch wave', seconds: 1.8,
      about: 'A tall wave runs through the word.',
      letter({ p, u, max }) { return { sy: 1 + (max - 1) * .9 * bump(u, -.45 + 1.9 * p, .16) * Math.sin(Math.PI * clamp(p)) }; },
    },
    roll: {
      name: 'Roll', seconds: 1.6,
      about: 'Letters turn over like a departure board and land in the second color, then turn back.',
      letter({ p, i, n }) {
        const a = inOut(stagger(clamp(p / .5), i, n, .45)), b = inOut(stagger(clamp((p - .5) / .5), i, n, .45));
        return { roll: p < .5 ? a : b, from: p < .5 ? 0 : 1 };
      },
    },
    slice: {
      name: 'Slice', seconds: 1.4,
      about: 'The word is cut into strips that slide apart and snap back.',
      bands(p) {
        const n = 5, open = out(p / .3) * (1 - inOut((p - .55) / .45));
        return Array.from({ length: n }, (_, k) => ({ from: k / n, to: (k + 1) / n, dx: (k % 2 ? -1 : 1) * (.35 + .65 * noise(k, 9)) * open }));
      },
    },
    drop: {
      name: 'Drop', seconds: 1.8,
      about: 'Letters jump, then land with weight, one after another.',
      letter({ p, i, n, m, room }) {
        const t = stagger(p, i, n, .5), air = clamp((t - .15) / .5), land = clamp((t - .65) / .35);
        const crouch = t < .15 ? Math.sin(Math.PI * t / .15) * .18 : 0;
        const squash = land > 0 && land < 1 ? Math.sin(Math.PI * land * 2) * (1 - land) * .3 : 0;
        return { dy: -4 * air * (1 - air) * .9 * Math.min(m.cap, (room - m.cap) / 2 + m.cap * .1), sy: 1 - crouch - squash, base: true };
      },
    },
    swing: {
      name: 'Swing', seconds: 1.8,
      about: 'Letters tip over and rock back upright.',
      letter({ p, i, n }) { const t = stagger(p, i, n, .4); return { turn: Math.sin(t * Math.PI * 4) * Math.pow(1 - t, 1.5) * .45, base: true }; },
    },
    echo: {
      name: 'Echo', seconds: 2,
      about: 'Outlined copies fan out above and below, then fold back in.',
      copies(p) { return { count: 2, gap: inOut(p / .35) * (1 - inOut((p - .6) / .4)) }; },
    },
  };

  function layout(ctx, text, { font, width, tracking = 0, maxSize = Infinity }) {
    const chars = [...text], probe = 200;
    ctx.save(); ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.font = font(probe);
    const place = px => chars.map((ch, i) => ctx.measureText(chars.slice(0, i + 1).join('')).width - ctx.measureText(ch).width + i * tracking * px);
    const ink = (xs, i) => { const m = ctx.measureText(chars[i]); return { l: xs[i] - m.actualBoundingBoxLeft, r: xs[i] + m.actualBoundingBoxRight, up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent }; };
    const seen = chars.map((c, i) => i).filter(i => chars[i].trim());
    const span = xs => { const b = seen.map(i => ink(xs, i)); return [Math.min(...b.map(o => o.l)), Math.max(...b.map(o => o.r))]; };
    let [l, r] = seen.length ? span(place(probe)) : [0, 1];
    const size = Math.min(maxSize, probe * width / (r - l));
    ctx.font = font(size);
    const xs = place(size); [l, r] = seen.length ? span(xs) : [0, 1];
    const boxes = chars.map((c, i) => ink(xs, i));
    const cap = ctx.measureText('H').actualBoundingBoxAscent || size * .7;
    const up = Math.max(cap, ...seen.map(i => boxes[i].up)), down = Math.max(0, ...seen.map(i => boxes[i].down));
    ctx.restore();
    const glyphs = seen.map((i, k) => ({ ch: chars[i], i: k, x: xs[i] - l, w: boxes[i].r - boxes[i].l, mid: (boxes[i].l + boxes[i].r) / 2 - l, seam: seam(font, chars[i]) }));
    /* up to four letters that stretch well, spread along the word (any letter if the font has none) */
    const good = glyphs.filter(g => g.seam).map(g => g.i), from = good.length ? good : glyphs.map(g => g.i), k = Math.min(4, from.length);
    const wideable = Array.from({ length: k }, (_, j) => from[k > 1 ? Math.round(j * (from.length - 1) / (k - 1)) : 0]);
    return { font: font(size), size, cap, up, down, width: r - l, n: seen.length, glyphs, wideable };
  }

  /* Where a letter can stretch without fattening its stems: the widest run of columns, away from the edges, that only
     cross level strokes (the bars of an E, the top and bottom of a C). Diagonal letters have none. Fractions of the letter. */
  const seams = new Map();
  let pad = null;
  function seam(font, ch) {
    const px = 120, key = font(px) + '|' + ch;
    if (seams.has(key)) return seams.get(key);
    pad = pad || Object.assign(document.createElement('canvas'), { width: 360, height: 300 }).getContext('2d', { willReadFrequently: true });
    pad.clearRect(0, 0, 360, 300); pad.font = font(px); pad.textBaseline = 'alphabetic'; pad.fillStyle = '#000'; pad.fillText(ch, 80, 190);
    const b = pad.measureText(ch), x0 = Math.round(80 - b.actualBoundingBoxLeft), x1 = Math.round(80 + b.actualBoundingBoxRight), w = x1 - x0;
    let best = null;
    if (w > 8 && x0 >= 0 && x1 <= 360) {
      const d = pad.getImageData(x0, 0, w, 300).data, on = (x, y) => d[(y * w + x) * 4 + 3] > 127;
      const inked = x => { let c = 0; for (let y = 0; y < 300; y++) c += on(x, y); return c; };
      const tall = b.actualBoundingBoxAscent + b.actualBoundingBoxDescent;
      const shift = (x, z) => { let c = 0; for (let y = 0; y < 300; y++) c += on(x, y) !== on(z, y); return c; };
      for (let x = Math.ceil(w * .2), start = x; x < w * .82; x++) {
        const c = inked(x);
        if (!c || c > tall * .7 || shift(x, start) > tall * .05) { start = x + 1; continue; }
        /* the run has to reach the middle, or a T would only grow one arm */
        if (start < w * .6 && x > w * .4 && (!best || x - start > best[1] - best[0])) best = [start, x];
      }
      best = best && best[1] - best[0] >= Math.max(4, w * .1) ? [best[0] / w, best[1] / w] : null;
    }
    seams.set(key, best);
    return best;
  }

  /* Draws one line, letter by letter. moves[i] may hold: dx, dy (pixels), sy (height), turn (radians), base (scale and turn
     from the baseline, not the middle), wide (extra width in pixels, pushes later letters), fill (0 = outline only),
     tint (0 to 1 toward accent), roll + from (departure board). x = left edge, y = middle of the capitals. */
  function letters(ctx, m, moves, opts) {
    const empty = m.glyphs.filter(g => (moves[g.i] || {}).fill === 0).length;
    if (empty) {
      /* Outlines go on their own layer: thick strokes, then the letter shapes cut out. Only the outer edge is left, so
         fonts built from overlapping pieces don't show their inner lines. */
      const c = ctx.canvas; layer = layer || document.createElement('canvas').getContext('2d');
      if (layer.canvas.width !== c.width || layer.canvas.height !== c.height) { layer.canvas.width = c.width; layer.canvas.height = c.height; }
      layer.setTransform(1, 0, 0, 1, 0, 0); layer.clearRect(0, 0, c.width, c.height); layer.setTransform(ctx.getTransform());
      pass(layer, m, moves, opts, 'stroke');
      layer.globalCompositeOperation = 'destination-out'; pass(layer, m, moves, opts, 'cut'); layer.globalCompositeOperation = 'source-over';
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(layer.canvas, 0, 0); ctx.restore();
    }
    if (empty < m.glyphs.length) pass(ctx, m, moves, opts, 'solid');
  }
  let layer = null;
  function pass(ctx, m, moves, { x, y, ink, accent = ink, glow = 0, line = Math.max(.7, m.size * .012) }, kind) {
    const base = m.cap / 2, top = -m.up + base, tall = m.up + m.down;
    let push = 0;
    ctx.save(); ctx.translate(x, y); ctx.font = m.font; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left'; ctx.lineWidth = line * 2; ctx.lineJoin = 'round';
    for (const g of m.glyphs) {
      const a = moves[g.i] || {}, wide = a.wide || 0, left = g.mid - g.w / 2;
      ctx.save(); ctx.translate(push + (a.dx || 0), a.dy || 0); push += wide;
      if ((a.fill === 0) !== (kind !== 'solid')) { ctx.restore(); continue; }
      if (a.roll != null) {
        const gap = m.cap * .06, d = tall + gap * 2, colors = a.from ? [accent, ink] : [ink, accent];
        ctx.beginPath(); ctx.rect(left - 2, top - gap, g.w + 4, d); ctx.clip();
        ctx.fillStyle = colors[0]; if (a.roll < 1) ctx.fillText(g.ch, g.x, base - a.roll * d);
        ctx.fillStyle = colors[1]; if (a.roll > 0) ctx.fillText(g.ch, g.x, base + (1 - a.roll) * d);
      } else {
        const py = a.base ? base : 0;
        if (a.turn || a.sy != null) { ctx.translate(g.mid, py); if (a.turn) ctx.rotate(a.turn); ctx.scale(1, a.sy == null ? 1 : a.sy); ctx.translate(-g.mid, -py); }
        const paint = () => {
          if (kind === 'stroke') { ctx.strokeStyle = ink; ctx.strokeText(g.ch, g.x, base); return; }
          if (kind === 'cut') { ctx.fillStyle = '#000'; ctx.fillText(g.ch, g.x, base); return; }
          ctx.shadowBlur = glow; ctx.shadowColor = ink;
          ctx.fillStyle = ink; ctx.fillText(g.ch, g.x, base);
          if (a.tint) { ctx.globalAlpha *= a.tint; ctx.fillStyle = accent; ctx.fillText(g.ch, g.x, base); ctx.globalAlpha /= a.tint; }
        };
        if (wide < .5) paint();
        else if (!g.seam) { ctx.translate(left, 0); ctx.scale(1 + wide / g.w, 1); ctx.translate(-left, 0); paint(); }
        else {
          const s0 = left + g.w * g.seam[0], s1 = left + g.w * g.seam[1], far = 1e4;
          const part = (from, to, go) => { ctx.save(); ctx.beginPath(); ctx.rect(from, -far / 2, to - from, far); ctx.clip(); go(); paint(); ctx.restore(); };
          part(left - far, s0 + .4, () => {});
          part(s0, s1 + wide, () => { ctx.translate(s0, 0); ctx.scale(1 + wide / (s1 - s0), 1); ctx.translate(-s0, 0); });
          part(s1 + wide - .4, left + far, () => ctx.translate(wide, 0));
        }
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function drawBall(ctx, b, { x, y, accent, glow = 0 }) {
    ctx.save(); ctx.shadowBlur = glow; ctx.shadowColor = accent; ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(x + b.x, y + b.y, Math.max(0, b.r), 0, 7); ctx.fill(); ctx.restore();
  }

  function draw(ctx, m, id, p, { x, y, ink, accent = ink, room = m.cap * 3, glow = 0 }) {
    const s = STYLES[id]; if (!s) throw new Error('No motion style called ' + id);
    p = clamp(p);
    const base = m.cap / 2, reach = Math.max(m.up - base, m.down + base), max = Math.max(1, room / 2 / reach), top = -m.up + base, tall = m.up + m.down;
    const opts = { x, y, ink, accent, glow }, word = o => letters(ctx, m, [], Object.assign({}, opts, o));
    if (s.bands) {
      const cut = s.bands(p);
      if (cut.every(b => Math.abs(b.dx) < 1e-6)) word();
      else for (const b of cut) {
        ctx.save(); ctx.beginPath(); ctx.rect(x - m.width, y + top - 2 + (tall + 4) * b.from, m.width * 3, (tall + 4) * (b.to - b.from) + (b.to < 1 ? .5 : 0)); ctx.clip();
        word({ x: x + b.dx * m.cap * .38 }); ctx.restore();
      }
    } else if (s.copies) {
      const c = s.copies(p), step = Math.min(m.cap * 1.12, Math.max(0, (room - m.cap) / 2 / c.count)) * c.gap;
      ctx.save(); ctx.globalAlpha *= c.gap;
      if (step > .5) for (let k = c.count; k; k--) for (const d of [-1, 1]) letters(ctx, m, m.glyphs.map(() => ({ fill: 0 })), { x, y: y + d * k * step, ink: accent });
      ctx.restore(); word();
    } else {
      const moves = m.glyphs.map(g => s.letter({ p, i: g.i, n: m.n, m, u: m.n > 1 ? g.i / (m.n - 1) : .5, max, room }));
      const extra = s.centered ? moves.reduce((t, a) => t + (a.wide || 0), 0) / 2 : 0;
      letters(ctx, m, moves, Object.assign({}, opts, { x: x - extra }));
      const b = s.ball && s.ball(m, p); if (b) drawBall(ctx, b, opts);
    }
  }
  root.SSMotion = { STYLES, layout, draw, letters, drawBall, hop, ease: { inOut, out, spring }, noise, clamp };
})(typeof window === 'undefined' ? globalThis : window);
