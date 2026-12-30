// Compares two small copies of a photo: the one on the site and the file that prints. Plain arithmetic, no AI.
// Both are shrunk to a 48x48 grid, so size and JPEG quality don't matter; shape is compared separately.

export type Picture = { width: number; height: number; data: Uint8Array }; // RGBA
export type Result = 'match' | 'color' | 'crop' | 'close' | 'sideways' | 'picture';

const N = 48;
type Box = { x: number; y: number; w: number; h: number };

function grid(p: Picture, b: Box): Float64Array {
  const out = new Float64Array(N * N * 3);
  for (let gy = 0; gy < N; gy++) {
    const y0 = Math.floor(b.y + gy * b.h / N), y1 = Math.max(y0 + 1, Math.floor(b.y + (gy + 1) * b.h / N));
    for (let gx = 0; gx < N; gx++) {
      const x0 = Math.floor(b.x + gx * b.w / N), x1 = Math.max(x0 + 1, Math.floor(b.x + (gx + 1) * b.w / N));
      let r = 0, g = 0, bl = 0, n = 0;
      for (let y = y0; y < y1 && y < p.height; y++) for (let x = x0; x < x1 && x < p.width; x++) {
        const i = (y * p.width + x) * 4;
        r += p.data[i]; g += p.data[i + 1]; bl += p.data[i + 2]; n++;
      }
      const o = (gy * N + gx) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = bl / n;
    }
  }
  return out;
}

const turned = (g: Float64Array) => { // a quarter turn clockwise
  const o = new Float64Array(g.length);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) for (let c = 0; c < 3; c++) o[(x * N + (N - 1 - y)) * 3 + c] = g[(y * N + x) * 3 + c];
  return o;
};

// How alike the light and dark areas are: 1 = the same picture, 0 = unrelated.
function likeness(a: Float64Array, b: Float64Array): number {
  const L = (g: Float64Array, i: number) => g[i * 3] * 0.299 + g[i * 3 + 1] * 0.587 + g[i * 3 + 2] * 0.114;
  let ma = 0, mb = 0;
  const n = N * N;
  for (let i = 0; i < n; i++) { ma += L(a, i); mb += L(b, i); }
  ma /= n; mb /= n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const x = L(a, i) - ma, y = L(b, i) - mb; ab += x * y; aa += x * x; bb += y * y; }
  if (aa < n && bb < n) return 1; // both almost one flat tone: only the color check can tell them apart
  return ab / Math.sqrt(aa * bb || 1);
}

// How alike the outlines are. A new edit of the same shot keeps its outlines; the next frame of a burst doesn't.
function outlines(a: Float64Array, b: Float64Array): number {
  const L = (g: Float64Array, x: number, y: number) => { const i = (y * N + x) * 3; return g[i] * 0.299 + g[i + 1] * 0.587 + g[i + 2] * 0.114; };
  let ab = 0, aa = 0, bb = 0;
  const add = (p: number, q: number) => { ab += p * q; aa += p * p; bb += q * q; };
  for (let y = 0; y < N - 1; y++) for (let x = 0; x < N - 1; x++) {
    add(L(a, x + 1, y) - L(a, x, y), L(b, x + 1, y) - L(b, x, y));
    add(L(a, x, y + 1) - L(a, x, y), L(b, x, y + 1) - L(b, x, y));
  }
  return ab / Math.sqrt(aa * bb || 1);
}

function colorGap(a: Float64Array, b: Float64Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d / a.length;
}

const whole = (p: Picture): Box => ({ x: 0, y: 0, w: p.width, h: p.height });

// A bordered print is the photo on white paper. Every one has been made the same way: 4% of the photo added on each side.
function insideBorder(p: Picture): Box {
  const x = Math.ceil(p.width * 0.04 / 1.08), y = Math.ceil(p.height * 0.04 / 1.08);
  const white = (px: number, py: number) => { const i = (Math.floor(py) * p.width + Math.floor(px)) * 4; return Math.min(p.data[i], p.data[i + 1], p.data[i + 2]) > 235; };
  let n = 0;
  for (let k = 0; k < 40; k++) {
    const t = (k + 0.5) / 40;
    n += +white(t * p.width, y / 2) + +white(t * p.width, p.height - y / 2) + +white(x / 2, t * p.height) + +white(p.width - x / 2, t * p.height);
  }
  return n > 150 ? { x, y, w: p.width - 2 * x, h: p.height - 2 * y } : whole(p);
}

// The piece of one picture that looks most like the whole of the other.
function bestCut(full: Picture, fb: Box, small: Float64Array, ratio: number): { like: number; lines: number } {
  let best = -1, piece = small;
  for (const size of [1, 0.94, 0.88, 0.82, 0.76]) {
    let w = fb.w, h = w / ratio;
    if (h > fb.h) { h = fb.h; w = h * ratio; }
    w *= size; h *= size;
    for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
      if ((i && fb.w - w < 1) || (j && fb.h - h < 1)) continue;
      const g = grid(full, { x: fb.x + (fb.w - w) * i / 8, y: fb.y + (fb.h - h) * j / 8, w, h }), l = likeness(small, g);
      if (l > best) { best = l; piece = g; }
    }
  }
  return { like: best, lines: outlines(small, piece) };
}

export function compare(site: Picture, print: Picture, variant = 'print-master'): { result: Result; numbers: Record<string, number> } {
  const pb = variant === 'bordered' ? insideBorder(print) : whole(print);
  const a = grid(site, whole(site)), b = grid(print, pb);
  const rs = site.width / site.height, rp = pb.w / pb.h;
  const shape = Math.max(rs / rp, rp / rs) - 1;
  const turns = [b]; for (let i = 0; i < 3; i++) turns.push(turned(turns[i]));
  const like = turns.map((t) => likeness(a, t));
  const best = like.indexOf(Math.max(...like));
  const color = colorGap(a, b);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const numbers: Record<string, number> = { like: round(like[0]), color: round(color), shape: round(shape), lines: round(outlines(a, b)) };
  if (best && like[best] >= 0.9 && like[best] > like[0] + 0.02) return { result: 'sideways', numbers: { ...numbers, turn: best * 90, turned_like: round(like[best]) } };
  const lines = numbers.lines, sameShape = shape <= (variant === 'bordered' ? 0.03 : 0.02);
  if (like[0] >= 0.97 && lines >= 0.9 && color < 7 && sameShape) return { result: 'match', numbers };
  if (like[0] >= 0.85 && lines >= 0.85 && sameShape) return { result: 'color', numbers };
  const cuts = [bestCut(print, pb, a, rs), bestCut(site, whole(site), b, rp)].sort((x, y) => y.like - x.like)[0];
  numbers.cut = round(cuts.like); numbers.cut_lines = round(cuts.lines);
  if (cuts.like >= 0.93 && cuts.lines >= 0.7 && !sameShape) return { result: 'crop', numbers };
  // Same scene, but the outlines don't line up: a straightened version, or the next frame. Only a person can say.
  return { result: Math.max(cuts.like, like[0]) >= 0.9 ? 'close' : 'picture', numbers };
}

// What a JPEG says about itself in its first bytes: which way up it is, and the small preview Lightroom puts inside.
export function exif(b: Uint8Array): { orientation: number; thumb: Uint8Array | null } {
  const none = { orientation: 1, thumb: null };
  if (b[0] !== 0xff || b[1] !== 0xd8) return none;
  let i = 2;
  while (i + 10 < b.length && b[i] === 0xff) {
    const size = (b[i + 2] << 8) | b[i + 3];
    if (b[i + 1] === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) {
      const t = i + 10, v = new DataView(b.buffer, b.byteOffset + t, Math.min(size - 8, b.length - t));
      try {
        const le = v.getUint16(0) === 0x4949;
        const tags = (at: number) => {
          const n = v.getUint16(at, le), m = new Map<number, number>();
          for (let k = 0; k < n; k++) { const e = at + 2 + k * 12; m.set(v.getUint16(e, le), v.getUint16(e + 2, le) === 3 ? v.getUint16(e + 8, le) : v.getUint32(e + 8, le)); }
          return { m, next: v.getUint32(at + 2 + n * 12, le) };
        };
        const first = tags(v.getUint32(4, le));
        const orientation = first.m.get(0x112) || 1;
        let thumb: Uint8Array | null = null;
        try {
          const second = first.next ? tags(first.next).m : new Map<number, number>();
          const at = second.get(0x201), len = second.get(0x202);
          if (at && len && t + at + len <= b.length) thumb = b.slice(t + at, t + at + len);
        } catch { /* no preview inside */ }
        return { orientation, thumb };
      } catch { return none; }
    }
    if (b[i + 1] === 0xda) break;
    i += 2 + size;
  }
  return none;
}
