/* The listening room behind /music/beats, drawn with WebGL2 and no library.
   One unit is one CSS pixel on the wall (z = 0), y is up, the eye sits D in front of it. The wall, the ceiling
   and the carpet are one full-screen pass that follows each ray to the plane it lands on; the CDs are 152 copies
   of one jewel case. The page (index.html) decides where every CD goes and calls draw() with the numbers. */
window.Room = function (canvas, count, colors) {
  var gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;

  var LIGHT = `
    uniform vec2 uView; uniform vec3 uEye; uniform float uTop, uFloor, uOn, uTime; uniform vec2 uStutter;
    /* the fluorescent panels: a run of diffusers along the ceiling, three tubes behind each */
    float panel(vec2 p) {
      vec2 size = vec2(uView.y * .66, uView.y * .33), gap = vec2(uView.y * .035, uView.y * .5);
      p.y -= uView.y * .045;
      vec2 cell = floor(p / (size + gap)), q = p - cell * (size + gap);
      if (p.y < 0.) return 0.;
      vec2 e = min(q, size - q);
      float soft = uView.y * .004, inside = smoothstep(0., soft, e.x) * smoothstep(0., soft, e.y);
      float z = q.y / size.y, tubes = 0.;
      for (float i = 0.; i < 3.; i++) { float d = (z - (.18 + .32 * i)) * 6.; tubes += exp(-d * d); }
      float ends = smoothstep(0., .1, q.x / size.x) * smoothstep(0., .1, 1. - q.x / size.x);
      float hum = 1. + .02 * sin(uTime * 7. + cell.x * 2.4) * sin(uTime * 23. + cell.x);
      if (cell.x == uStutter.x) hum *= 1. - uStutter.y;
      return inside * (.93 + .16 * tubes * (.55 + .45 * ends)) * hum;
    }
    float lit(float y) { return .80 + .42 * exp(-max(0., uTop - y) / (uView.y * .34)); }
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

  /* ── Wall, ceiling, carpet ── */
  var walls = program(`
    out vec2 vP; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.); vP = p; gl_Position = vec4(p, 0, 1); }`, `
    in vec2 vP; out vec4 o; uniform vec2 uScroll; uniform float uD, uGlow; uniform vec3 uTint; ` + LIGHT + `
    float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
    void main() {
      vec3 P = vec3(vP * uView * .5 + uScroll, 0.), c;
      if (P.y > uTop) {
        float t = (uTop - uEye.y) / (P.y - uEye.y); vec2 h = vec2(mix(uEye.x, P.x, t), uD * (1. - t));
        float l = panel(h), glow = smoothstep(0., uView.y * .08, h.y);
        c = vec3(.86, .83, .76) * (.74 + .26 * glow) * (1. - min(1., l * 1.1)) + vec3(.985, 1., .975) * l;
        c = min(c, 1.);
      } else if (P.y < uFloor) {
        float t = (uFloor - uEye.y) / (P.y - uEye.y); vec2 h = vec2(mix(uEye.x, P.x, t), uD * (1. - t));
        vec2 w = fwidth(h); float near = h.y / (uView.y * .3);
        float pile = (hash(floor(h / 2.2)) - .5) * exp(-w.y * .22) + (noise(h / vec2(5., 7.)) - .5) * .9 * exp(-w.y * .1) + (noise(h / vec2(46., 30.) + 7.) - .5) * .5;
        c = vec3(.60, .055, .075) * (.98 + pile * .34);
        c += vec3(.12, .03, .03) * (noise(h / vec2(120., 60.)) - .5);
        c *= .62 + .55 * smoothstep(0., .55, near) - .25 * smoothstep(.8, 2.4, near);
        c *= .72 + .28 * smoothstep(0., uView.y * .03, h.y);
      } else {
        float l = lit(P.y), grain = noise(P.xy / 3.1) * .5 + noise(P.xy / 1.3) * .5;
        c = vec3(.845, .795, .715) * l * (.985 + .03 * grain) * (.985 + .03 * noise(P.xy / 170.));
        c = mix(c, c * uTint, .16);
        c *= .86 + .14 * smoothstep(0., uView.y * .03, uTop - P.y);
        float skirt = uView.y * .02, s = P.y - uFloor;
        if (s < skirt) c = vec3(.90, .87, .81) * (s > skirt - 1.5 ? 1.02 : .78 + .1 * s / skirt);
        else c *= .93 + .07 * smoothstep(0., 7., s - skirt);
        c += vec3(.10, .012, .012) * exp(-s / (uView.y * .07));
      }
      vec2 v = vP * vec2(.92, .8); c *= 1. - .16 * dot(v, v);
      o = vec4(c * uOn, 1.);
    }`);

  /* ── Shadows the cases throw on the wall ── */
  var BOX = `layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in vec3 aUv;
    layout(location=3) in vec4 iPos; layout(location=4) in vec3 iRot; layout(location=5) in vec4 iVel; layout(location=6) in vec4 iCol;`;
  var shade = program(`
    layout(location=0) in vec2 aQ; layout(location=3) in vec4 iPos; layout(location=4) in vec3 iRot;
    uniform vec3 uSize; out vec2 vQ; flat out vec4 vB; ` + LIGHT + SPACE + `
    void main() {
      float z = max(0., iPos.z), blur = 5. + z * .32; vec2 h = uSize.xy * .5 * min(1.15, iPos.w);
      h.x *= max(.2, abs(cos(iRot.y)));
      vec2 c = iPos.xy + vec2(0., -(uSize.x * .05 + z * .34));
      vQ = aQ * (h + blur * 2.); vB = vec4(h, blur, iPos.w < .02 ? 0. : .5 * smoothstep(0., .3, iPos.w) / (1. + z * .012));
      gl_Position = place(vec3(c + vQ, .5));
    }`, `
    in vec2 vQ; flat in vec4 vB; out vec4 o; uniform float uOn;
    void main() { vec2 e = smoothstep(vec2(vB.z), vec2(-vB.z), abs(vQ) - vB.xy); o = vec4(.10, .055, .03, e.x * e.y * vB.w * min(1., uOn + .2)); }`);

  /* ── The jewel case ── */
  var cases = program(BOX + LIGHT + SPACE + `
    uniform vec3 uSize; uniform float uBig; uniform mat3 uRot;
    out vec3 vW, vN, vUv, vL; flat out vec4 vCol; flat out vec3 vFx;
    mat3 turn(vec3 r) {
      vec3 s = sin(r), c = cos(r);
      return mat3(c.y, 0, -s.y, 0, 1, 0, s.y, 0, c.y) * mat3(1, 0, 0, 0, c.x, s.x, 0, -s.x, c.x) * mat3(c.z, s.z, 0, -s.z, c.z, 0, 0, 0, 1);
    }
    void main() {
      mat3 R = uBig > .5 ? uRot : turn(iRot);
      vec3 l = aPos * uSize * iPos.w; float v = length(iVel.xy);
      if (v > .5) l.xy += iVel.xy * (.55 * sin(aPos.y * 7. + iVel.z) + dot(aPos.xy, iVel.xy / v));   /* speed smears the cover */
      vec3 w = R * l + iPos.xyz;
      vW = w; vN = R * aNor; vUv = aUv; vL = transpose(R) * (uEye - w); vCol = iCol; vFx = vec3(iVel.zw, 0.);
      gl_Position = place(w);
    }`, `
    in vec3 vW, vN, vUv, vL; flat in vec4 vCol; flat in vec3 vFx; out vec4 o;
    uniform sampler2DArray uCovers; uniform sampler2D uFace, uPaper; uniform float uBig, uCard; uniform vec3 uSize; ` + LIGHT + `
    vec3 seen(vec3 p, vec3 d) {                                                     /* what the plastic reflects */
      if (d.y > .02) { float t = (uTop - p.y) / d.y; vec3 h = p + d * t; return vec3(.985, 1., .975) * panel(h.xz) * exp(-t / (uView.y * 5.)) * step(0., h.z); }
      if (d.y < -.02) return vec3(.26, .03, .035) * smoothstep(-.02, -.5, d.y);
      return vec3(0.);
    }
    vec3 cover(vec2 u) { return uBig > .5 ? texture(uFace, u).rgb : texture(uCovers, vec3(u, vFx.x)).rgb; }
    void main() {
      vec3 N = normalize(vN), V = normalize(uEye - vW), c; int face = int(vUv.z + .5);
      float px = 1. / uSize.x, light = lit(vW.y), shine = .16;
      if (uBig > .5) light = 1.;
      if (face == 0) {
        vec2 p = vUv.xy * uSize.xy; float m = uSize.y * .02, s = uSize.y - 2. * m, x0 = uSize.x - m - s;
        vec2 in2 = normalize(vL).xy * -uSize.z * .16;                               /* the booklet sits a little under the lid */
        vec2 u = vec2(p.x - x0, p.y - m) / s + in2 / s;
        vec2 e = min(u, 1. - u) * s; float on = smoothstep(-.6, .6, min(e.x, e.y));
        vec3 tray = mix(vCol.rgb, vec3(.78, .78, .76), uBig > .5 ? .45 : .66);
        float rib = p.x / uSize.x * (uBig > .5 ? 430. : 150.); tray *= .78 + .13 * sin(rib) * step(p.x, x0 - m) + .12 * smoothstep(0., x0, p.x);
        c = mix(tray, cover(vec2(u.x, 1. - u.y)), on);
        c *= 1. - .35 * (1. - on) * smoothstep(x0 - m * 1.5, x0, p.x) * step(p.x, x0 + m);
        c *= light * .97;
        float b = min(min(p.x, uSize.x - p.x), min(p.y, uSize.y - p.y)), line = max(1., uSize.x * .008);
        c += (.26 * smoothstep(line, 0., b) + .10 * smoothstep(line, 0., abs(p.x - x0 + m * 1.5) - .2)) * light;
        c += .10 * smoothstep(line * 2., 0., uSize.y - p.y);
        shine = .30;
      } else if (face == 1) {
        vec2 u = vUv.xy; c = uCard > .5 ? texture(uPaper, vec2(1. - u.x, (1. - u.y) * .859375)).rgb : vCol.rgb; c *= .94; shine = .30;
        vec2 e = min(u, 1. - u) * uSize.xy; c += .22 * smoothstep(uSize.x * .008, 0., min(e.x, e.y));
      } else {
        float d = vUv.y, side = face < 4 ? 1. : 0.;                                 /* d runs from the lid to the back */
        c = vec3(.74, .76, .75) * (.80 + .20 * smoothstep(0., .14, d) * smoothstep(1., .86, d));
        c = mix(c, vec3(.95, .93, .88), smoothstep(.02, 0., abs(d - .19) - .035));  /* the edge of the booklet */
        vec3 spine = side > .5 && uCard > .5 ? texture(uPaper, vec2(face == 2 ? vUv.x : 1. - vUv.x, .875 + .117 * (face == 2 ? 1. - d : d))).rgb : vCol.rgb;
        c = mix(c, spine * .92, (side > .5 ? .95 : .30) * smoothstep(.27, .30, d) * smoothstep(.93, .90, d));
        c *= 1. - .30 * smoothstep(.03, 0., abs(d - .285) - .008);
        float up = N.y; c *= light * (.70 + .34 * up + .12 * abs(N.x));
        c += .34 * smoothstep(.10, 0., min(d, 1. - d)) * (.6 + .4 * up);
        shine = .5;
      }
      float f = shine * (.22 + .78 * pow(1. - max(0., dot(N, V)), 3.));
      c += seen(vW, reflect(-V, N)) * f;
      float gloss = dot(vUv.xy, vec2(.8, .6)) + (uEye.x - vW.x) / uView.x * .5 + N.x * 1.6 - N.y * .8;
      if (face < 2) c += .055 * smoothstep(.16, 0., abs(gloss - .82)) + .035 * smoothstep(.05, 0., abs(gloss - 1.08));
      float g = dot(c, vec3(.3, .59, .11)); c = mix(c, vec3(g) * .30, vFx.y);
      o = vec4(c * (uBig > .5 ? 1. : uOn), 1.);
    }`);

  /* ── The disc ── */
  var discs = program(`layout(location=0) in vec2 aQ; ` + LIGHT + SPACE + `
    uniform mat3 uRot; uniform vec3 uAt, uDisc; out vec2 vQ; out vec3 vW, vN;
    void main() { vQ = aQ; vec3 w = uRot * vec3(aQ * uDisc.x + vec2(uDisc.y, 0.), 0.) + uAt; vW = w; vN = uRot * vec3(0, 0, 1); gl_Position = place(w); }`, `
    in vec2 vQ; in vec3 vW, vN; out vec4 o; uniform vec3 uDisc; uniform sampler2D uFace; ` + LIGHT + `
    void main() {
      float r = length(vQ), e = fwidth(r); if (r > 1. || r < .125) discard;
      vec3 V = normalize(uEye - vW); float a = atan(vQ.y, vQ.x), k = uDisc.z;
      vec2 t = mat2(cos(k), -sin(k), sin(k), cos(k)) * vQ;
      vec3 art = texture(uFace, vec2(t.x, -t.y) * .5 + .5).rgb;
      float fan = pow(abs(sin(a + V.x * 2.4 + vN.x * 3.)), 14.) + .6 * pow(abs(cos(a * 1. - .7 + V.y * 2. + vN.y * 3.)), 26.);
      vec3 rain = .5 + .5 * cos(6.283 * (r * 1.7 + V.x * .8 + vN.x + vec3(0., .33, .67)));
      vec3 metal = vec3(.70, .72, .75) * (.72 + .28 * r) + (rain * .6 + .3) * fan * .75;
      float ring = smoothstep(.36 - e, .36 + e, r) * smoothstep(1., 1. - e * 2., r);
      vec3 c = mix(metal, art * 1.02 + fan * .16, smoothstep(.40 - e, .40 + e, r) * smoothstep(.975, .975 - e, r));
      c *= .82 + .18 * ring; c = mix(c, vec3(.86), smoothstep(.02, 0., abs(r - .22) - .004) * .7);
      o = vec4(c, 1.);
    }`);

  /* ── Shapes: a front that can bend, five flat sides ── */
  var verts = [], N = 8;
  function quad(a, b, c, d, n, f) { [a, b, c, a, c, d].forEach(function (v) { verts.push(v[0], v[1], v[2], n[0], n[1], n[2], v[3], v[4], f); }); }
  for (var i = 0; i < N; i++) for (var j = 0; j < N; j++) {
    var u0 = i / N, u1 = (i + 1) / N, v0 = j / N, v1 = (j + 1) / N, P = function (u, v) { return [u - .5, v - .5, .5, u, v]; };
    quad(P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), [0, 0, 1], 0);
  }
  var h = .5;
  quad([h, -h, -h, 1, 0], [-h, -h, -h, 0, 0], [-h, h, -h, 0, 1], [h, h, -h, 1, 1], [0, 0, -1], 1);
  quad([-h, -h, -h, 0, 1], [-h, -h, h, 0, 0], [-h, h, h, 1, 0], [-h, h, -h, 1, 1], [-1, 0, 0], 2);
  quad([h, -h, h, 0, 0], [h, -h, -h, 0, 1], [h, h, -h, 1, 1], [h, h, h, 1, 0], [1, 0, 0], 3);
  quad([-h, h, h, 0, 0], [h, h, h, 1, 0], [h, h, -h, 1, 1], [-h, h, -h, 0, 1], [0, 1, 0], 4);
  quad([-h, -h, -h, 0, 1], [h, -h, -h, 1, 1], [h, -h, h, 1, 0], [-h, -h, h, 0, 0], [0, -1, 0], 5);
  var total = verts.length / 9, STRIDE = 15, data = new Float32Array(count * STRIDE), one = new Float32Array(STRIDE);
  function buffer(d, use) { var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, use || gl.STATIC_DRAW); return b; }
  var box = buffer(new Float32Array(verts)), flat = buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1])), many = buffer(data, gl.DYNAMIC_DRAW), single = buffer(one, gl.DYNAMIC_DRAW);
  function vao(shape, inst) {
    var v = gl.createVertexArray(); gl.bindVertexArray(v); gl.bindBuffer(gl.ARRAY_BUFFER, shape);
    if (shape === box) [[0, 3, 0], [1, 3, 12], [2, 3, 24]].forEach(function (a) { gl.enableVertexAttribArray(a[0]); gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, 36, a[2]); });
    else { gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0); }
    if (inst) {
      gl.bindBuffer(gl.ARRAY_BUFFER, inst);
      [[3, 4, 0], [4, 3, 16], [5, 4, 28], [6, 4, 44]].forEach(function (a) { gl.enableVertexAttribArray(a[0]); gl.vertexAttribPointer(a[0], a[1], gl.FLOAT, false, STRIDE * 4, a[2]); gl.vertexAttribDivisor(a[0], 1); });
    }
    gl.bindVertexArray(null); return v;
  }
  var vCases = vao(box, many), vShade = vao(flat, many), vOne = vao(box, single), vDisc = vao(flat), vNone = gl.createVertexArray();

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

  var W = 1, H = 1;
  function common(p, s) {
    gl.useProgram(p.p); var u = p.u;
    gl.uniform2f(u.uView, W, H); gl.uniform2f(u.uScroll, s.x, 0); gl.uniform1f(u.uD, s.D); gl.uniform3f(u.uEye, s.x + s.ex, s.ey, s.D);
    gl.uniform1f(u.uTop, s.top); gl.uniform1f(u.uFloor, s.floor); gl.uniform1f(u.uOn, s.on); gl.uniform1f(u.uTime, s.time % 1000);
    gl.uniform2f(u.uStutter, s.stutter[0], s.stutter[1]);
    if (u.uSize) gl.uniform3fv(u.uSize, s.size);
    if (u.uCovers) { gl.uniform1i(u.uCovers, 0); gl.uniform1i(u.uPaper, 2); }
    if (u.uFace) gl.uniform1i(u.uFace, 1);
    return u;
  }
  return {
    gl: gl, data: data, STRIDE: STRIDE,
    resize: function (w, h, dpr) { W = w; H = h; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); gl.viewport(0, 0, canvas.width, canvas.height); },
    cover: function (i, img) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SIZE, SIZE, 1, gl.RGBA, gl.UNSIGNED_BYTE, img); stale = true; },
    settle: function () { if (stale) { gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); stale = false; } },
    face: function (img) { fill(face, img); }, paper: function (c) { fill(paper, c); },
    draw: function (s) {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, paper); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, face);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, covers);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.clear(gl.DEPTH_BUFFER_BIT);
      var u = common(walls, s); gl.uniform3fv(u.uTint, s.tint); gl.bindVertexArray(vNone); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindBuffer(gl.ARRAY_BUFFER, many); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      common(shade, s); gl.bindVertexArray(vShade); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE);
      u = common(cases, s); gl.uniform1f(u.uBig, 0); gl.uniform1f(u.uCard, 0); gl.bindVertexArray(vCases); gl.drawArraysInstanced(gl.TRIANGLES, 0, total, count);
      if (s.big) {
        var b = s.big; gl.clear(gl.DEPTH_BUFFER_BIT); s = Object.assign({}, s, b.eye);        // its own camera, so it is never stretched by standing off to the side
        one.set([b.x, b.y, b.z, 1, 0, 0, 0, 0, 0, 0, 0], 0); one.set(b.color, 11); one[14] = 1;
        gl.bindBuffer(gl.ARRAY_BUFFER, single); gl.bufferSubData(gl.ARRAY_BUFFER, 0, one);
        if (b.slide > .001) {
          gl.disable(gl.CULL_FACE); u = common(discs, s); gl.uniformMatrix3fv(u.uRot, false, b.rot); gl.uniform3f(u.uAt, b.x, b.y, b.z);
          gl.uniform3f(u.uDisc, b.size[1] * .468, b.slide * b.size[0] * .38 + b.size[0] * .05, b.spin); gl.bindVertexArray(vDisc); gl.drawArrays(gl.TRIANGLES, 0, 6); gl.enable(gl.CULL_FACE);
        }
        u = common(cases, s); gl.uniform3fv(u.uSize, b.size); gl.uniform1f(u.uBig, 1); gl.uniform1f(u.uCard, b.card ? 1 : 0); gl.uniformMatrix3fv(u.uRot, false, b.rot);
        gl.bindVertexArray(vOne); gl.drawArraysInstanced(gl.TRIANGLES, 0, total, 1);
      }
      gl.disable(gl.CULL_FACE); gl.bindVertexArray(null);
    }
  };
};
