/* The listening room behind /music/beats, drawn with WebGL2 and no library.
   One unit is one CSS pixel on the wall (z = 0), y is up, the eye sits D in front of it. The wall, the ceiling
   and the carpet are one full-screen pass that follows each ray to the plane it lands on, graded and grained like
   film; the CDs are 152 copies of one clear jewel case, laid over it ungraded. The page (index.html) decides where every CD goes and calls draw() with the numbers. */
window.Room = function (canvas, count, colors) {
  var gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: false, powerPreference: 'high-performance' });
  if (!gl) return null;

  var LIGHT = `
    uniform vec2 uView; uniform vec3 uEye; uniform float uTop, uFloor, uOn, uTime; uniform vec2 uStutter;
    const float LAMP = .29;                                                        /* half a lamp, in cells */
    float cell() { return uView.y * .125; }
    float hum(float x) { float h = 1. + .02 * sin(uTime * 7. + x * 2.4) * sin(uTime * 23. + x); return x == uStutter.x ? h * (1. - uStutter.y) : h; }
  `;
  var PANEL = `
    /* the ceiling as a shiny thing sees it: one square of white light in every coffer */
    float panel(vec2 p) {
      p = p / cell() + vec2(.5, 0.); vec2 q = abs(fract(p) - .5), w = fwidth(p); float b = clamp(max(w.x, w.y) * 1.6, .07, .5);
      return p.y < 0. ? 0. : mix(smoothstep(LAMP + b, LAMP - b, max(q.x, q.y)) * hum(floor(p.x)), .3, smoothstep(.3, .5, b));
    }
  `;
  var SPACE = `
    uniform vec2 uScroll; uniform float uD;
    vec4 place(vec3 w) {
      float d = uD - w.z, n = uD * .04, f = uD * 1.2;
      vec2 s = (w.xy - uEye.xy) * uD + (uEye.xy - uScroll) * d;
      return vec4(s * 2. / uView, d * (f + n) / (f - n) - 2. * f * n / (f - n), d);
    }
  `;
  function program(vs, fs) {
    var p = gl.createProgram();
    [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(function (s) {
      var o = gl.createShader(s[0]); gl.shaderSource(o, '#version 300 es\nprecision highp float;precision highp sampler2DArray;\n' + s[1]); gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(o));
      gl.attachShader(p, o);
    });
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    var u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (var i = 0; i < n; i++) { var name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
    return { p: p, u: u };
  }

  /* ── The room: a coffered ceiling, a wall of white panels, a carpet. All of the grade and the film grain is in
     here, so the CDs, drawn afterwards, stay clean. ── */
  var walls = program(`
    out vec2 vP; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); vP = p; gl_Position = vec4(p, 0, 1); }`, `
    in vec2 vP; out vec4 o; uniform vec2 uScroll; uniform float uD, uGrain, uDpr, uSeam; uniform vec3 uTint, uRug; ` + LIGHT + `
    float hash(vec2 p) { vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
    vec3 ceiling(vec2 h, vec3 d) {                                                  /* each coffer is a pyramid with its top cut off by the lamp */
      float s = cell(), deep = .17; vec2 p = h / s + vec2(.5, 0.), id = floor(p), q = fract(p) - .5, v = d.xz / d.y;
      vec2 a = (.485 - q) / (v + (.485 - LAMP) / deep), b = (.485 + q) / (-v + (.485 - LAMP) / deep);
      float far = 1e3; vec2 n = vec2(0.);
      if (a.x > 0. && a.x < far) { far = a.x; n = vec2(-1, 0); } if (b.x > 0. && b.x < far) { far = b.x; n = vec2(1, 0); }
      if (a.y > 0. && a.y < far) { far = a.y; n = vec2(0, -1); } if (b.y > 0. && b.y < far) { far = b.y; n = vec2(0, 1); }
      vec2 fw = fwidth(p); float w = max(fw.x, fw.y), rib = smoothstep(.485 + w, .485 - w, max(abs(q.x), abs(q.y))), on = hum(id.x);
      vec3 side = vec3(.315, .338, .322) * (.50 + .75 * smoothstep(0., deep, far)) * (n.y < 0. ? 1.12 : n.y > 0. ? .62 : .84) * on;
      vec2 at = abs(q + v * deep); float lamp = smoothstep(LAMP + w * .7, LAMP - w * .7, max(at.x, at.y));
      side = mix(side, vec3(1.02, 1.08, 1.05) * on, lamp * step(deep * .98, far));
      return mix(vec3(.185, .202, .19), side, rib);
    }
    void main() {
      vec3 P = vec3(vP * uView * .5 + uScroll, 0.), c, d = normalize(P - uEye);
      float vh = uView.y;
      if (P.y > uTop) {
        float t = (uTop - uEye.y) / (P.y - uEye.y); vec2 h = vec2(mix(uEye.x, P.x, t), uD * (1. - t));
        c = ceiling(h, d) * (.80 + .20 * smoothstep(0., vh * .12, h.y));
      } else if (P.y < uFloor) {
        float t = (uFloor - uEye.y) / (P.y - uEye.y); vec2 h = vec2(mix(uEye.x, P.x, t), uD * (1. - t));
        vec2 w = fwidth(h);
        float pile = (hash(floor(h / 2.2)) - .5) * exp(-w.y * .22) + (noise(h / vec2(5., 7.)) - .5) * .9 * exp(-w.y * .1) + (noise(h / vec2(46., 30.) + 7.) - .5) * .5;
        float near = h.y / (vh * .3), pool = .5 + .5 * cos(6.2832 * h.x / (cell() * 4.)) * exp(-near);
        c = uRug * (1. + pile * .13) * (.80 + .30 * smoothstep(0., .35, near) * (.8 + .4 * pool)) * (1. - .50 * smoothstep(.45, 1.9, near));
        c *= .55 + .45 * smoothstep(0., vh * .035, h.y);
      } else {
        float down = (uTop - P.y) / (uTop - uFloor), wide = max(vh * .46, 330.), sx = P.x - uSeam, q = abs(fract(sx / wide) - .5) * wide, seam = wide * .5 - q;
        c = vec3(.735, .75, .735) * (.66 + .52 * exp(-down * 2.3)) * (.985 + .03 * hash(vec2(floor(sx / wide), 3.)));
        c *= .985 + .03 * noise(P.xy / 2.2) * noise(P.xy / 190.) * 2.;
        c *= 1. - .42 * smoothstep(1.7, .5, seam) - .10 * smoothstep(9., 0., seam); c += .035 * smoothstep(1., 0., abs(seam - 2.4));
        c = mix(c, c * uTint, .10);
        float rail = vh * .012, up = uTop - P.y;                                    /* a dark rail under the ceiling, a dark skirting board */
        c *= .70 + .30 * smoothstep(rail, rail + vh * .035, up); if (up < rail) c = vec3(.20, .235, .215) * (.8 + .4 * up / rail);
        float skirt = vh * .022, s = P.y - uFloor;
        if (s < skirt) c = vec3(.13, .155, .145) * (s > skirt - 1.5 ? 1.5 : .8 + .3 * s / skirt); else c *= .88 + .12 * smoothstep(0., 10., s - skirt);
        c += uRug * .16 * exp(-(s) / (vh * .09));
      }
      c += vec3(.86, 1., .94) * .085 * exp(-abs(P.y - uTop - vh * .05) / (vh * .085));   /* halation: the lamps bleed into the air around them */
      c *= uOn;
      /* the grade: colour held back, a cool green cast, blacks lifted off zero, a soft shoulder, dark corners */
      float g = dot(c, vec3(.3, .59, .11)); c = mix(vec3(g), c, .80) * vec3(.965, 1.005, .98);
      c = c * c * (3. - 2. * min(c, 1.)) * .45 + c * .55; c = min(c, 1.) * .965 + vec3(.012, .019, .017);
      vec2 v = vP * vec2(.95, .82); c *= 1. - .30 * dot(v, v) * smoothstep(0., 1.6, length(v));
      /* film grain, a new frame of it 24 times a second, heaviest in the middle greys */
      vec2 f = gl_FragCoord.xy / uDpr; vec2 jump = vec2(hash(vec2(uGrain, 1.7)), hash(vec2(uGrain, 9.2))) * 311.;
      float speck = hash(floor(f * 1.5) + floor(jump)) * .75 + noise(f / 1.25 + jump.yx + 40.) * 1.1 - .925; g = dot(c, vec3(.3, .59, .11));
      c += speck * (.022 + .10 * g * (1. - g));
      o = vec4(c, 1.);
    }`);

  /* ── Shadows on the wall: a faint one for the clear case, a darker one for the disc in it ── */
  var shade = program(`
    layout(location=0) in vec2 aQ; layout(location=3) in vec4 iPos; layout(location=4) in vec3 iRot;
    uniform vec3 uSize; out vec2 vQ; flat out vec4 vB; ` + LIGHT + SPACE + `
    void main() {
      float z = max(0., iPos.z), blur = 4. + z * .32; vec2 h = uSize.xy * .5 * min(1.15, iPos.w);
      h.x *= max(.2, abs(cos(iRot.y)));
      vec2 c = iPos.xy + vec2(0., -(uSize.x * .055 + z * .34));
      vQ = aQ * (h + blur * 2.); vB = vec4(h, blur, iPos.w < .02 ? 0. : smoothstep(0., .3, iPos.w) / (1. + z * .012));
      gl_Position = place(vec3(c + vQ, .5));
    }`, `
    in vec2 vQ; flat in vec4 vB; out vec4 o; uniform float uOn;
    void main() {
      vec2 e = smoothstep(vec2(vB.z), vec2(-vB.z), abs(vQ) - vB.xy); float r = length((vQ - vec2(vB.x * .08, 0.)) / vec2(vB.x * .84, vB.y * .97)), k = vB.z / vB.y;
      o = vec4(.02, .035, .03, (e.x * e.y * .26 + .30 * smoothstep(1. + k, 1. - k, r)) * vB.w * min(1., uOn + .2));
    }`);

  /* ── The CD: a clear case with a printed disc in it ──
     The box is only a window. Every pixel follows its ray through the case and stacks what it meets on the way:
     lid, disc, tray, back, and the walls it goes in and out of. So it is see-through, it has real depth when it
     turns, and every line is drawn at the sharpness of the screen. One unit is the width of the case. */
  function cd(big) {
    return program((big ? '#define BIG\n' : '') + `
    layout(location=0) in vec3 aPos; layout(location=3) in vec4 iPos; layout(location=4) in vec3 iRot; layout(location=5) in vec4 iVel; layout(location=6) in vec4 iCol; ` + LIGHT + SPACE + `
    uniform vec3 uSize; uniform mat3 uRot; out vec3 vW, vP; flat out vec3 vE, vCol; flat out vec2 vFx; flat out mat3 vR;
    mat3 turn(vec3 r) {
      vec3 s = sin(r), c = cos(r);
      return mat3(c.y, 0, -s.y, 0, 1, 0, s.y, 0, c.y) * mat3(1, 0, 0, 0, c.x, s.x, 0, -s.x, c.x) * mat3(c.z, s.z, 0, -s.z, c.z, 0, 0, 0, 1);
    }
    void main() {
      #ifdef BIG
      mat3 R = uRot;
      #else
      mat3 R = turn(iRot);
      #endif
      float k = uSize.x * iPos.w; vec3 l = aPos * uSize / uSize.x, w = R * l * k + iPos.xyz;
      vW = w; vP = l; vE = transpose(R) * (uEye - iPos.xyz) / k; vR = R; vCol = iCol.rgb; vFx = iVel.zw;
      gl_Position = place(w);
    }`, (big ? '#define BIG\n' : '') + `
    in vec3 vW, vP; flat in vec3 vE, vCol; flat in vec2 vFx; flat in mat3 vR; out vec4 o;
    uniform sampler2DArray uCovers; uniform sampler2D uFace, uPaper; uniform vec3 uSize; uniform float uSpin; ` + LIGHT + PANEL + `
    const vec2 MID = vec2(.041, 0.); const float DISC = .409, WELL = .431, HINGE = -.404;
    float px, tall; vec4 all;                                                       /* a pixel, half the height, and what the ray has gathered */
    void put(vec4 c) { all += c * (1. - all.a); }
    void glint(float light, float smoke) { put(vec4(vec3(.97, .99, 1.) * light, clamp(light * .80 + smoke, 0., 1.))); }
    float line(float d, float w) { float m = max(w, px * .55); return smoothstep(m + px * .5, m - px * .5, abs(d)) * mix(1., w / m, .55); }
    float into(float d) { return smoothstep(-px * .6, px * .6, d); }
    float strip(float d, float w) { float b = into(d) * into(w - d), t = clamp(d / w, 0., 1.); return line(d, .0008) * .85 + line(d - w, .0006) * .55 + b * (.10 + .42 * t * t * (1. - t) * 3.) + .10 * exp(-abs(d - w * .5) / (w * 1.1)); }     /* a ridge of plastic: two bright edges, a soft body, a little glow */
    float shimmer(vec2 p) {                                                         /* light never runs evenly along moulded plastic */
      float a = sin(p.x * 8. + p.y * 5. + vE.x * 1.7), b = cos(p.y * 11. - p.x * 4. - vE.y * 1.9 + 1.), c = sin(p.x * 31. - p.y * 23. + vE.x * 2.3 + b * 2.);
      return clamp(.52 + .34 * a * b + .22 * a + .16 * c, .08, 1.25);
    }
    float edges(vec2 p) { return min(.5 - abs(p.x), tall - abs(p.y)); }

    void lid(vec2 p) {
      float e = edges(p), top = tall - abs(p.y), s = shimmer(p);
      float l = strip(e, .0075) * (.30 + .85 * s) + strip(p.x - HINGE, .010) * .55 * s;
      for (int i = 0; i < 2; i++) {                                                 /* the half-moon tabs that hold a booklet */
        float r = length(vec2(p.x - (i == 0 ? -.243 : .334), top + .006));
        l += (strip(.047 - r, .007) + line(r - .033, .0007) * .45 + .07 * into(.047 - r) * (.5 + 9. * top) + line(r - .019, .0007) * .3) * into(top - .007) * (.35 + .8 * s);
      }
      #ifdef BIG
      l += .5 * line(e - .0125, .0005) * s;
      #endif
      l += .9 * exp(-length(vec2(.5 - abs(p.x), top)) * 46.) * s;
      glint(l, .012);
    }
    void tray(vec2 p) {
      vec2 q = p - MID; float r = length(q), top = tall - abs(p.y), s = shimmer(p + .3), body = into(p.x - HINGE - .012), l = 0., k = .035;
      l += strip(r - WELL, .0095) * body * (.28 + .95 * s);                          /* the round well */
      l += line(r - WELL + .010, .0005) * body * .25 * s;
      float corner = into(r - WELL - .009) * body; k += corner * .05; l += corner * .025 * (1. + s);
      float run = max(into(-.112 - p.x) * body, into(p.x - .20));                    /* the thick rails by the corners */
      l += run * strip(top - .009, .010) * (.7 + .5 * s);
      l += (strip(p.x + .342, .0045) + strip(p.x - .396, .0045)) * into(top - .012) * into(.052 - top) * (.4 + .6 * s);
      l += line(length(p - vec2(-.378, 0.)) - .0055, .0016) * .8;
      float side = .5 - p.x; vec2 t = vec2(side, abs(abs(p.y) - .105) - .105);
      l += line(t.y, .0016) * into(.024 - side) * .8;
      /* the hinge */
      float bar = p.x + .5, hin = into(HINGE - p.x);
      l += hin * (strip(bar - .008, .006) * .5 + strip(.078 - bar, .005) * .8 + .05 * smoothstep(.02, .06, bar) * s + line(top - .020, .0010) * .6 + line(bar - .040, .0005) * .22); k += hin * .055;
      /* the rosette that grips the disc */
      if (r < .118) {
        float a = atan(q.y, q.x), s2 = .5 + .5 * sin(a * 2. + vE.x * 2. + 1.), n = abs(fract(a * 12. / 6.2832) - .5) / 12. * 6.2832 * r, m = abs(fract(a * 12. / 6.2832 + .5) - .5) / 12. * 6.2832 * r, in1 = into(r - .034) * into(.079 - r);
        k += .30 * into(.110 - r); l += (strip(.110 - r, .008) * .9 + line(r - .096, .0006) * .5 + strip(.086 - r, .007)) * (.35 + .75 * s2) + .10 * into(.110 - r) * into(r - .084) * (1. + s);
        l += in1 * (strip(n + .0016, .0032 + r * .018) * (.45 + .6 * smoothstep(.034, .079, r)) * (.55 + .7 * s2) + .06) + line(r - .034, .0010) * .6;
        l += in1 * line(length(vec2(m, r - .062)) - .0050, .0008) * .5 * s2;
      }
      #ifdef BIG
      /* two moulded marks */
      for (int i = 0; i < 2; i++) {
        vec2 c = i == 0 ? vec2(.420, tall - .083) : vec2(-.340, -tall + .083), b = p - c, h = vec2(.048, .030), z = h - abs(b);
        if (min(z.x, z.y) > -.004) {
          vec2 g = b / vec2(.0074, .0088); vec2 id = floor(g), f = abs(fract(g) - .5); float bit = fract(sin(dot(id, vec2(12.99, 78.23))) * 43758.5);
          l += line(min(z.x, z.y), .0008) * .55 + .05 * into(min(z.x, z.y)) + into(min(z.x, z.y) - .006) * step(.42, bit) * smoothstep(.48, .20, max(f.x, f.y)) * .22;
        }
      }
      #endif
      glint(l, k);
    }
    void back(vec2 p) { float e = edges(p), s = shimmer(p + .7); glint(strip(e, .006) * (.35 + .4 * s) + strip(p.x - HINGE, .010) * .4, .02); }
    void wall(vec3 p, vec3 a, float deep, float k) {                                /* the narrow sides; u runs from back to lid */
      float u = p.z / deep + .5, along = a.x > .5 ? p.y : p.x, end = (a.x > .5 ? tall : .5) - abs(along), s = shimmer(vec2(along * 2., p.z * 8.));
      float hold = px; px = max(fwidth(p.z), 1e-5);
      float l = strip(p.z + deep * .5, .0045) + strip(deep * .5 - p.z, .0045) + line(p.z - deep * .17, .0010) * .8 + line(p.z - deep * .08, .0007) * .45;
      px = hold; l += line(end, .003) * .8 + line(abs(along) - .20, .0014) * .35;
      glint((l * (.55 + .5 * s) + .055 + .05 * s) * k, .05 * k);
    }
    vec3 art(vec2 u) {
      #ifdef BIG
      return texture(uFace, u).rgb;
      #else
      return texture(uCovers, vec3(u, vFx.x)).rgb;
      #endif
    }
    void disc(vec2 p, vec3 d, bool front) {
      vec2 q = (p - MID) / DISC; float r = length(q), e = px / DISC; if (r > 1.01 || r < .10) return;
      float c = cos(uSpin), s = sin(uSpin); vec2 t = mat2(c, -s, s, c) * q; float a = atan(q.y, q.x);
      /* light split by the grooves: two fans that swing round as the disc or the eye turns */
      vec2 tilt = d.xy / max(.2, abs(d.z)); float aim = atan(tilt.y + .35, tilt.x + .02);
      float f1 = pow(abs(cos(a - aim)), 22.), f2 = pow(abs(cos(a - aim - 1.1 - tilt.x)), 46.) * .6, fan = (f1 + f2) * smoothstep(.2, .5, r);
      vec3 rain = .5 + .5 * cos(6.2832 * (r * 1.25 + tilt.x * .9 + tilt.y * .5 + abs(cos(a - aim)) * 1.2 + vec3(0., .33, .67)));
      float print = into((r - .305) * DISC) * into((.972 - r) * DISC), rim = into((1. - r) * DISC) * into((r - .972) * DISC), hub = into((r - .175) * DISC) * into((.305 - r) * DISC);
      vec3 col;
      if (front) col = art(vec2(t.x, -t.y) * .5 + .5) * (.97 + .10 * f1) + (rain * .5 + .5) * fan * .10;
      else col = vec3(.83, .79, .84) * (.70 + .16 * r) + (rain - .45) * (.08 + .40 * fan) + fan * .26;
      col = max(col, 0.); col *= 1. - .14 * smoothstep(.05, 0., .972 - r) - .2 * smoothstep(.03, 0., r - .305);
      vec4 m = vec4(col, 1.) * print;
      float ring = line((r - .996) * DISC, .0013) * .85 + line((r - .974) * DISC, .0008) * .5 + .12 * rim;
      ring += line((r - .305) * DISC, .0014) * .55 + line((r - .262) * DISC, .0008) * .35 + line((r - .175) * DISC, .0010) * .5;
      vec3 clear = vec3(.05, .055, .065) + rain * fan * .3;
      put(vec4(vec3(.96, .98, 1.) * ring, min(1., ring * .8))); put(m); put(vec4(clear, 1.) * (hub * .74 + rim * .22) * (1. - print));
    }
    #ifdef BIG
    void sticker(vec2 p, bool front) {
      vec2 u = (p - vec2(.236, -.128)) / .256; if (min(u.x, u.y) < -.01 || max(u.x, u.y) > 1.01) return;
      vec4 t = texture(uPaper, vec2(u.x, 1. - u.y)); float in1 = into(min(min(u.x, 1. - u.x), min(u.y, 1. - u.y)) * .256);
      put(front ? vec4(t.rgb * t.a, t.a) * in1 : vec4(vec3(.74), 1.) * .80 * in1);
    }
    #endif
    vec3 seen(vec3 p, vec3 d) {                                                     /* what the plastic mirrors: the lamps, and a pale room */
      vec3 c = vec3(.05, .055, .055) * (1. + d.y); if (d.y < .02) return c;
      float t = (uTop - p.y) / d.y; vec3 h = p + d * t; return c + vec3(.96, 1., .98) * panel(vec2(h.x, abs(h.z))) * exp(-t / (uView.y * 4.));
    }
    void main() {
      vec3 d = normalize(vP - vE), half_ = vec3(.5, uSize.y / uSize.x * .5, uSize.z / uSize.x * .5); tall = half_.y; float deep = half_.z * 2.; all = vec4(0.);
      vec3 far = (sign(d) * half_ - vE) / (d + vec3(1e-7)), away = abs(half_ - abs(vP)); float out1 = min(far.x, min(far.y, far.z)); vec3 q = vE + d * out1, n;
      bool front = d.z < 0.;
      if (away.z < min(away.x, away.y)) n = vec3(0, 0, sign(vP.z)); else if (away.x < away.y) n = vec3(sign(vP.x), 0, 0); else n = vec3(0, sign(vP.y), 0);
      /* the mirror on the outside of the plastic */
      vec3 N = vR * n, V = normalize(uEye - vW); float cosA = max(0., dot(N, V)), F = .045 + .55 * pow(1. - cosA, 5.);
      vec3 bounce = n.z == 0. ? vec3(.30, .32, .32) * F * (1. + .6 * N.y) : seen(vW, reflect(-V, N)) * F * 1.5; float shine = dot(vP.xy, vec2(.8, .6)) + vE.x * .20 - vE.y * .1;
      bounce += vec3(.9, .95, 1.) * (.045 * smoothstep(.20, 0., abs(shine + .18)) + .03 * smoothstep(.04, 0., abs(shine - .10))) * abs(n.z);
      put(vec4(bounce, min(.9, dot(bounce, vec3(.4)))));
      px = length(fwidth(vP)) * .75; if (n.z == 0.) wall(vP, abs(n), deep, 1.);
      for (int i = 0; i < 4; i++) {
        int k = front ? i : 3 - i; float z = (k == 0 ? .5 : k == 1 ? .10 : k == 2 ? -.12 : -.5) * deep; vec2 p = (vE + d * ((z - vE.z) / d.z)).xy;
        vec2 fw = fwidth(p); px = clamp(max(fw.x, fw.y), 1e-5, .05); if (abs(p.x) > .5 + px || abs(p.y) > tall + px) continue;
        if (k == 0) {
          #ifdef BIG
          if (front) sticker(p, true); lid(p); if (!front) sticker(p, false);
          #else
          lid(p);
          #endif
        } else if (k == 1) disc(p, d, front); else if (k == 2) tray(p); else back(p);
      }
      vec3 near = half_ - abs(q); if (near.z > min(near.x, near.y)) { px = length(fwidth(q)) * .75; wall(q, near.x < near.y ? vec3(1, 0, 0) : vec3(0, 1, 0), deep, .6); }
      #ifndef BIG
      float g = dot(all.rgb, vec3(.3, .59, .11)); all.rgb = mix(all.rgb, vec3(g) * .28, vFx.y) * uOn;
      #endif
      o = min(all, 1.);
    }`);
  }
  var cases = cd(false), hero = cd(true);

  /* ── Shapes ── */
  var verts = [], h = .5;
  [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].forEach(function (n) {
    var k = n.findIndex(Boolean), s = n[k], P = function (a, b) { var p = []; p[k] = s * h; p[(k + 1) % 3] = a * h * s; p[(k + 2) % 3] = b * h; return p; };
    [P(-1, -1), P(1, -1), P(1, 1), P(-1, -1), P(1, 1), P(-1, 1)].forEach(function (p) { verts.push(p[0], p[1], p[2]); });
  });
  var total = verts.length / 3, STRIDE = 15, data = new Float32Array(count * STRIDE), sorted = new Float32Array(count * STRIDE), order = Array.from({ length: count }, function (_, i) { return i; }), one = new Float32Array(STRIDE);
  function buffer(d, use) { var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, use || gl.STATIC_DRAW); return b; }
  var box = buffer(new Float32Array(verts)), flat = buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1])), many = buffer(data, gl.DYNAMIC_DRAW), single = buffer(one, gl.DYNAMIC_DRAW);
  function vao(shape, inst) {
    var v = gl.createVertexArray(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, shape);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, shape === box ? 3 : 2, gl.FLOAT, false, 0, 0);
    if (inst) {
      gl.bindBuffer(gl.ARRAY_BUFFER, inst);
      [[3, 4, 0], [4, 3, 16], [5, 4, 28], [6, 4, 44]].forEach(function (a) { gl.enableVertexAttribArray(a[0]); gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, STRIDE * 4, a[2]); gl.vertexAttribDivisor(a[0], 1); });
    }
    gl.bindVertexArray(null); return v;
  }
  var vCases = vao(box, many), vShade = vao(flat, many), vOne = vao(box, single), vNone = gl.createVertexArray();

  /* ── Covers ── */
  var SIZE = 256, aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  var covers = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 9, gl.RGBA8, SIZE, SIZE, count);
  function soften(t) { gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(t, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(t, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); if (aniso) gl.texParameterf(t, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8); }
  soften(gl.TEXTURE_2D_ARRAY);
  (function () {                                                                    // plain color until each cover arrives
    var c = document.createElement('canvas'); c.width = c.height = SIZE; var x = c.getContext('2d');
    for (var i = 0; i < count; i++) { x.fillStyle = '#' + colors[i]; x.fillRect(0, 0, SIZE, SIZE); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SIZE, SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, c); }
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  })();
  function picture() { var t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([40, 38, 36, 255])); gl.generateMipmap(gl.TEXTURE_2D); soften(gl.TEXTURE_2D); return t; }
  function fill(t, img) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); }
  var face = picture(), paper = picture(), stale = false;

  var W = 1, H = 1, DPR = 1, RUG = [.335, .375, .235];
  function common(p, s) {
    gl.useProgram(p.p); var u = p.u;
    gl.uniform2f(u.uView, W, H); gl.uniform2f(u.uScroll, s.x, 0); gl.uniform1f(u.uD, s.D); gl.uniform3f(u.uEye, s.x + s.ex, s.ey, s.D);
    gl.uniform1f(u.uTop, s.top); gl.uniform1f(u.uFloor, s.floor); gl.uniform1f(u.uOn, s.on); gl.uniform1f(u.uTime, s.time % 1000);
    gl.uniform2f(u.uStutter, s.stutter[0], s.stutter[1]);
    if (u.uSize) gl.uniform3fv(u.uSize, s.size);
    if (u.uCovers) gl.uniform1i(u.uCovers, 0);
    if (u.uFace) { gl.uniform1i(u.uFace, 1); gl.uniform1i(u.uPaper, 2); }
    return u;
  }
  return {
    gl: gl, data: data, STRIDE: STRIDE,
    resize: function (w, h, dpr) { W = w; H = h; DPR = dpr; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); gl.viewport(0, 0, canvas.width, canvas.height); },
    cover: function (i, img) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SIZE, SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, img); stale = true; },
    settle: function () { if (stale) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); stale = false; } },
    face: function (img) { fill(face, img); }, paper: function (c) { fill(paper, c); },
    draw: function (s) {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, paper); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, face);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      var u = common(walls, s); gl.uniform3fv(u.uTint, s.tint); gl.uniform3fv(u.uRug, s.rug || RUG); gl.uniform1f(u.uGrain, s.grain || 0); gl.uniform1f(u.uDpr, DPR); gl.uniform1f(u.uSeam, s.seam || 0);
      gl.bindVertexArray(vNone); gl.drawArrays(gl.TRIANGLES, 0, 3);
      /* clear things have to be drawn from the back to the front */
      order.sort(function (a, b) { return data[a * STRIDE + 2] - data[b * STRIDE + 2]; });
      for (var i = 0; i < count; i++) for (var k = 0, a = order[i] * STRIDE; k < STRIDE; k++) sorted[i * STRIDE + k] = data[a + k];
      gl.bindBuffer(gl.ARRAY_BUFFER, many); gl.bufferSubData(gl.ARRAY_BUFFER, 0, sorted);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      common(shade, s); gl.bindVertexArray(vShade); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.enable(gl.CULL_FACE);
      u = common(cases, s); gl.uniform1f(u.uSpin, 0); gl.bindVertexArray(vCases); gl.drawArraysInstanced(gl.TRIANGLES, 0, total, count);
      if (s.big) {
        var b = s.big; s = Object.assign({}, s, b.eye);                               // its own camera, so it is never stretched by standing off to the side
        one.set([b.x, b.y, b.z, 1, 0, 0, 0, 0, 0, 0, 0], 0); one.set(b.color, 11); one[14] = 1;
        gl.bindBuffer(gl.ARRAY_BUFFER, single); gl.bufferSubData(gl.ARRAY_BUFFER, 0, one);
        u = common(hero, s); gl.uniform3fv(u.uSize, b.size); gl.uniform1f(u.uSpin, b.spin); gl.uniformMatrix3fv(u.uRot, false, b.rot);
        gl.bindVertexArray(vOne); gl.drawArraysInstanced(gl.TRIANGLES, 0, total, 1);
      }
      gl.disable(gl.CULL_FACE); gl.bindVertexArray(null);
    }
  };
};
