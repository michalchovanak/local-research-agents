// "Light is work": the time-of-day model and the WebGL2 light pass of the office.
//
// The 2D scene (320x200 art) and an emissive layer (screens, lamps, glowing papers) are
// uploaded as textures. Pass 1 lights the scene at world resolution into a 320x200
// framebuffer: daylight shafts through the glass doors whose colour/angle follow the hour,
// one screen + one desk lamp + one personal glow per agent, the pendant, the hallway.
// The light is quantised with an 8x8 Bayer matrix (the shading itself is pixel art),
// bloom comes only from the emissive layer, plus a faint paper grain. Pass 2 blits the
// framebuffer to the canvas with nearest sampling (integer scale, crisp).

export const W = 320;
export const H = 200;
export const MAX_LIGHTS = 32;

// ---- time of day ----
// [hour, ambient rgb, sun/moon rgb, sun intensity, shaft slope (x per y), shaft length]
const NIGHT = [[0.16, 0.19, 0.34], [0.5, 0.68, 1.0], 0.55, 0.14, 120];
const KEYS = [
  [0, ...NIGHT],
  [4.6, ...NIGHT],
  [5.9, [0.3, 0.27, 0.42], [1.0, 0.56, 0.46], 0.5, 1.05, 150],
  [7.6, [0.7, 0.76, 0.9], [0.88, 0.94, 1.0], 0.62, 0.85, 120],
  [10, [0.84, 0.88, 0.93], [1.0, 0.98, 0.92], 0.55, 0.42, 82],
  [13, [0.9, 0.9, 0.9], [1.0, 0.97, 0.88], 0.5, 0.0, 62],
  [16, [0.88, 0.84, 0.77], [1.0, 0.82, 0.54], 0.7, -0.38, 105],
  [18.2, [0.78, 0.63, 0.6], [1.0, 0.62, 0.32], 0.8, -0.62, 155],
  [19.7, [0.4, 0.29, 0.42], [0.95, 0.4, 0.3], 0.42, -0.85, 175],
  [21.2, [0.17, 0.19, 0.34], [0.5, 0.68, 1.0], 0.4, -0.3, 110],
  [24, ...NIGHT],
];
const mix = (a, b, t) => a + (b - a) * t;
const mixv = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const smooth = (t) => t * t * (3 - 2 * t);

/** Light of the room at `hour` (0..24, fractional). */
export function skyAt(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && h >= KEYS[i + 1][0]) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = smooth(Math.min(1, Math.max(0, (h - a[0]) / (b[0] - a[0]))));
  const amb = mixv(a[1], b[1], t);
  const lum = amb[0] * 0.3 + amb[1] * 0.55 + amb[2] * 0.15;
  return {
    hour: h,
    amb,
    sun: mixv(a[2], b[2], t),
    sunI: mix(a[3], b[3], t),
    slope: mix(a[4], b[4], t),
    len: mix(a[5], b[5], t),
    night: Math.min(1, Math.max(0, 1 - lum / 0.8)),
  };
}

// ---- shaders ----
const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS_LIGHT = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uScene;
uniform sampler2D uEmis;
uniform vec3 uAmb;
uniform vec3 uSun;
uniform float uSunI, uSlope, uLen, uNight, uBloom, uLampK;
uniform vec2 uSize;
uniform vec2 uOff;
uniform int uCount;
uniform vec4 uLP[${MAX_LIGHTS}];
uniform vec3 uLC[${MAX_LIGHTS}];
out vec4 o;

float bayer8(ivec2 p) {
  int x = p.x & 7, y = p.y & 7, a = x ^ y;
  int v = ((y & 1) << 5) | ((a & 1) << 4) | ((y & 2) << 2) | ((a & 2) << 1) | ((y & 4) >> 1) | ((a & 4) >> 2);
  return (float(v) + 0.5) / 64.0;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

// sunlight through the glass doors (x 14..68 on the wall line y=53), slatted blinds left and right
float shaft(vec2 p) {
  float d = p.y - 53.0;
  if (d < 0.0) return 0.0;
  float u = p.x - d * uSlope;
  float win = smoothstep(13.0, 15.0, u) * (1.0 - smoothstep(67.0, 69.0, u));
  float mull = 1.0 - step(29.0, u) * (1.0 - step(32.0, u)) - step(54.0, u) * (1.0 - step(55.5, u));
  float slat = (u < 29.0 || u >= 54.0) ? 0.5 + 0.5 * step(0.5, fract(d * 0.25)) : 1.0;
  float fade = clamp(1.0 - d / uLen, 0.0, 1.0);
  return win * max(mull, 0.0) * slat * pow(fade, 0.85);
}

void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec2 wp = vec2(ip) + 0.5;
  float b = bayer8(ip);

  vec3 L = uAmb;
  // glow from the glass wall
  vec2 rp = wp - uOff; // room coordinates (the world can be larger than the room)
  float gd = length((rp - vec2(41.0, 36.0)) * vec2(0.8, 1.0));
  L += (uAmb * 0.22 + uSun * uSunI * 0.14) * exp(-gd / 62.0);
  // sun / moon shaft
  L += uSun * uSunI * shaft(rp);

  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uCount) break;
    vec4 lp = uLP[i];
    vec2 d = (wp - lp.xy) * vec2(1.0, 1.25);
    float f = 1.0 - length(d) / lp.z;
    if (f > 0.0) L += uLC[i] * (lp.w * f * f * uLampK);
  }
  L = min(L, vec3(1.7));

  // pixel-art light: one ordered dither on the strength of the added light, hue kept coherent
  float STEP = mix(0.15, 0.2, uNight); // a few deliberate light levels
  vec3 dl = L - uAmb;
  float m = max(dl.r, max(dl.g, dl.b));
  float qm = floor(m / STEP + b) * STEP;
  vec3 Lq = uAmb + (m > 0.0001 ? dl * (qm / m) : vec3(0.0));

  vec3 alb = texelFetch(uScene, ip, 0).rgb;
  vec3 col = alb * Lq;

  // glow: a dithered halo of whole pixels around emitters, no blur
  vec3 e = texelFetch(uEmis, ip, 0).rgb;
  vec3 hl = vec3(0.0);
  ivec2 isz = ivec2(uSize);
  for (int dy = -3; dy <= 3; dy++) {
    for (int dx = -3; dx <= 3; dx++) {
      int d = max(abs(dx), abs(dy));
      if (d == 0) continue;
      ivec2 q = ip + ivec2(dx, dy);
      if (q.x < 0 || q.y < 0 || q.x >= isz.x || q.y >= isz.y) continue;
      hl = max(hl, texelFetch(uEmis, q, 0).rgb * (1.0 - float(d) / 4.0));
    }
  }
  vec3 hq = floor(hl * uBloom * 4.0 + b) / 4.0;
  col += hq * 0.55 + e;

  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

const FS_BLIT = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec4 uVP;
uniform vec2 uSz;
out vec4 o;
void main() {
  vec2 t = (gl_FragCoord.xy - uVP.xy) / uVP.zw;
  ivec2 p = ivec2(floor(vec2(t.x, 1.0 - t.y) * uSz));
  o = vec4(texelFetch(uTex, p, 0).rgb, 1.0); // integer scale, nearest: hard square pixels
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error('shader: ' + log);
  }
  return s;
}
function program(gl, fs) {
  const p = gl.createProgram();
  const v = compile(gl, gl.VERTEX_SHADER, VS);
  const f = compile(gl, gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  gl.deleteShader(v);
  gl.deleteShader(f);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error('link: ' + log);
  }
  return p;
}

/**
 * Creates the GL renderer on `canvas`. Returns null when WebGL2 is not available.
 * hooks: { onLost(), onRestored() }
 */
export function createGL(canvas, hooks = {}) {
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power', preserveDrawingBuffer: false });
  } catch { gl = null; }
  if (!gl) return null;

  let res = null; // programs, textures, fbo
  let lost = false;
  let destroyed = false;
  let tw = W, th = H; // world texture size

  function build() {
    const light = program(gl, FS_LIGHT);
    const blit = program(gl, FS_BLIT);
    const u = (p, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(p, n)]));
    const L = u(light, ['uScene', 'uEmis', 'uAmb', 'uSun', 'uSunI', 'uSlope', 'uLen', 'uNight', 'uBloom', 'uLampK', 'uSize', 'uOff', 'uCount', 'uLP', 'uLC']);
    const B = u(blit, ['uTex', 'uVP', 'uSz']);
    const tex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      return t;
    };
    const scene = tex();
    const emis = tex();
    const lit = tex();
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lit, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer incomplete');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const vao = gl.createVertexArray();
    res = { light, blit, L, B, scene, emis, lit, fbo, vao };
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  function free() {
    if (!res) return;
    try {
      gl.deleteProgram(res.light);
      gl.deleteProgram(res.blit);
      gl.deleteTexture(res.scene);
      gl.deleteTexture(res.emis);
      gl.deleteTexture(res.lit);
      gl.deleteFramebuffer(res.fbo);
      gl.deleteVertexArray(res.vao);
    } catch { /* context already gone */ }
    res = null;
  }

  try { build(); } catch (e) {
    console.warn('office: WebGL2 unavailable, using plain rendering', e);
    free();
    return null;
  }

  const onLost = (e) => { e.preventDefault(); lost = true; res = null; if (hooks.onLost) hooks.onLost(); };
  const onRestored = () => {
    try { build(); lost = false; if (hooks.onRestored) hooks.onRestored(); } catch (e) { console.warn('office: could not restore WebGL', e); }
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  function upload(texture, src) {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  /**
   * p: { amb, sun, sunI, slope, len, night, bloom, grain, lampK, count, lp: Float32Array, lc: Float32Array }
   * vp: { x, y (from bottom), w, h, cw, ch, linear }
   */
  function render(sceneCanvas, emisCanvas, p, vp) {
    if (lost || destroyed || !res || gl.isContextLost()) return false;
    upload(res.scene, sceneCanvas);
    upload(res.emis, emisCanvas);
    // pass 1: light the world into the 320x200 framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, res.fbo);
    gl.viewport(0, 0, tw, th);
    gl.disable(gl.BLEND);
    gl.useProgram(res.light);
    gl.bindVertexArray(res.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, res.scene);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, res.emis);
    const L = res.L;
    gl.uniform1i(L.uScene, 0);
    gl.uniform1i(L.uEmis, 1);
    gl.uniform3fv(L.uAmb, p.amb);
    gl.uniform3fv(L.uSun, p.sun);
    gl.uniform1f(L.uSunI, p.sunI);
    gl.uniform1f(L.uSlope, p.slope);
    gl.uniform1f(L.uLen, p.len);
    gl.uniform1f(L.uNight, p.night);
    gl.uniform1f(L.uBloom, p.bloom);
    gl.uniform2f(L.uSize, tw, th);
    gl.uniform2f(L.uOff, p.offX, p.offY);
    gl.uniform1f(L.uLampK, p.lampK);
    gl.uniform1i(L.uCount, p.count);
    gl.uniform4fv(L.uLP, p.lp);
    gl.uniform3fv(L.uLC, p.lc);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // pass 2: nearest-neighbour blit, integer scaled
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, vp.cw, vp.ch);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(vp.x, vp.y, vp.w, vp.h);
    gl.useProgram(res.blit);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, res.lit);
    gl.uniform1i(res.B.uTex, 0);
    gl.uniform4f(res.B.uVP, vp.x, vp.y, vp.w, vp.h);
    gl.uniform2f(res.B.uSz, tw, th);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  function setSize(w, h) {
    if (lost || destroyed || !res || (w === tw && h === th)) return;
    tw = w; th = h;
    for (const t of [res.scene, res.emis, res.lit]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    free();
    try { const ext = gl.getExtension('WEBGL_lose_context'); if (ext) ext.loseContext(); } catch { /* ignore */ }
  }

  return { render, setSize, destroy, get lost() { return lost || destroyed; } };
}
