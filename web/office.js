// The pixel office. "Light is work": the world is drawn at 320x200 on offscreen canvases
// (art + an emissive layer), lit and dithered by a WebGL2 pass (office-light.js), and all
// text lives on an overlay canvas on top so it is never dithered or blurred. Without WebGL2
// (or after a lost context) the same scene is composed with plain 2D drawing.
//
// Debug hooks: ?hour=22 (fractional ok), ?scheme=light|dark, ?gl=0 (force the 2D fallback);
// the returned object has setHour(h|null), setScheme(s|null), setActivity(id, {...}|null),
// info(), destroy(). With any of those query parameters it is also exposed as window.__office.

import { W, H, MAX_LIGHTS, skyAt, createGL } from './office-light.js';
import { asciify, textW, clipText, drawText } from './office-font.js';
import { getActivity, plateText, waitTarget, fmtElapsed, totalsLine, isBusy } from './office-activity.js';
import { drawContent, tint } from './office-screens.js';

const C = {
  wall: '#f2e9da',
  wallD: '#e3d7c1',
  base: '#d6cab4',
  floorA: '#8f8c87',
  floorB: '#85827d',
  floorC: '#999690',
  white: '#f5f2ea',
  whiteD: '#d9d4c8',
  whiteDD: '#b5afa2',
  wood: '#d3a96d',
  woodL: '#e4c18c',
  woodD: '#a77b45',
  walnut: '#7a4a2c',
  walnutL: '#8d5936',
  walnutD: '#4f2c19',
  chair: '#1d1d22',
  chairL: '#32323a',
  cobalt: '#2c50b8',
  cobaltD: '#213f96',
  cobaltL: '#3d63cc',
  pink: '#f26aa9',
  ink: '#0d1117',
  paper: '#e6edf3',
  dim: '#8b949e',
  skin: '#f1c9a0',
  green: '#2f7a45',
  greenL: '#4fa064',
  greenD: '#1f5a33',
  pot: '#c8744a',
  potW: '#efece4',
};
const SPINES = ['#d94f3d', '#e8b43a', '#2f6fb3', '#3e9a6a', '#f06aa8', '#f4efe4', '#7b4ab0', '#2a2a30', '#e57f3a', '#4cb3c7'];
const hash = (i) => { let x = (Math.imul(i + 1, 2654435761) ^ Math.imul(i + 7, 1597334677)) >>> 0; x ^= x >>> 15; return (Math.imul(x, 2246822519) >>> 0) / 4294967296; };

const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function hex2rgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shade(h, f) {
  const [r, g, b] = hex2rgb(h);
  const k = (v) => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f)));
  return `rgb(${k(r)},${k(g)},${k(b)})`;
}

function deskX(i, n) {
  const count = Math.max(5, n);
  return Math.round(36 + i * (248 / (count - 1)));
}
const DESK_Y = 161; // feet line for the agent sitting behind a desk

const SPOTS = {
  internet: [[30, 76], [54, 76], [42, 94], [16, 94], [68, 94]],
  drawer: [[284, 80], [262, 80], [304, 80], [272, 97], [294, 97]],
  table: [[128, 92], [192, 92], [160, 92], [122, 140], [198, 140]],
  board: [[172, 64], [140, 64], [204, 64], [116, 64], [232, 64]],
};
// scene geometry (world px)
const FLOOR_Y = 53;
const BOARD = { x: 112, y: 5, w: 120, h: 40 };
const SHELF = { x: 250, y: 14, w: 68, h: 39 };

function targetsFor(state) {
  const groups = new Map();
  for (const a of state.agents) {
    const p = (state.agentStates[a.id] && state.agentStates[a.id].place) || 'desk:' + a.id;
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(a.id);
  }
  const n = state.agents.length;
  const out = {};
  for (const [place, ids] of groups) {
    if (place.startsWith('desk:')) {
      const owner = place.slice(5);
      const oi = state.agents.findIndex((a) => a.id === owner);
      const dx = deskX(oi < 0 ? 0 : oi, n);
      const ordered = ids.slice().sort((a, b) => (a === owner ? -1 : b === owner ? 1 : 0));
      ordered.forEach((id, r) => {
        const off = r === 0 ? 8 : 8 + (r % 2 ? 16 : -26) * Math.ceil(r / 2);
        out[id] = { x: dx + off, y: DESK_Y };
      });
    } else {
      const list = SPOTS[place] || SPOTS.table;
      ids.forEach((id, r) => {
        const s = list[r % list.length];
        out[id] = { x: s[0] + (r >= list.length ? 6 : 0), y: s[1] };
      });
    }
  }
  return out;
}

export function createOffice(canvas, { getState, onAgentClick }) {
  const parent = canvas.parentElement;
  const mq = (q) => (window.matchMedia ? window.matchMedia(q) : null);
  const mqReduce = mq('(prefers-reduced-motion: reduce)');
  const mqLight = mq('(prefers-color-scheme: light)');
  const qp = new URLSearchParams(window.location.search);
  let reduceMotion = !!(mqReduce && mqReduce.matches);
  let schemeOverride = qp.get('scheme') === 'light' ? true : qp.get('scheme') === 'dark' ? false : null;
  let lightScheme = schemeOverride != null ? schemeOverride : !!(mqLight && mqLight.matches);
  let debugHour = qp.has('hour') && Number.isFinite(parseFloat(qp.get('hour'))) ? parseFloat(qp.get('hour')) : null;
  const forceFallback = qp.get('gl') === '0';
  const debugAct = {};
  let debugGen; // undefined = use state.generating

  const sprites = new Map();
  const snapNext = new Set();
  const bubbles = new Map();
  const floats = [];
  const flights = []; // papers in the air: notes to the drawer, pages to the board
  const pops = [];
  const hiddenNotes = new Set();
  const hiddenPages = new Set();
  let sections = []; // report sections pinned on the board: { heading, cached }
  let sectionsRound = null;
  let verdict = null; // { score, done, round, stale }
  let lastStamp = { verdict: null, at: 0 };
  let filter = null;
  let hover = null;
  let hoverPt = null;
  let S = 2, ox = 0, oy = 0, dpr = 1, cssW = 0, cssH = 0, ow = 1, oh = 1, U = 2;
  let last = performance.now();
  let destroyed = false;
  let visible = true;
  let timer = null;
  let raf = null;
  let quiet = 0; // frames since something moved
  let lastAnimating = true;
  let ready = false;
  let WW = W, WH = H, rx = 0, ry = 0, wox = 0, woy = 0; // world size, room offset, canvas offset of the world

  // ---- canvases ----
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const scene = mk();
  const sg = scene.getContext('2d', { alpha: false });
  const emis = mk();
  const eg = emis.getContext('2d', { alpha: false });
  const bg = mk();
  const bgx = bg.getContext('2d');
  const overlay = document.createElement('canvas');
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;image-rendering:pixelated;';
  parent.appendChild(overlay);
  const octx = overlay.getContext('2d');

  let gl = forceFallback ? null : createGL(canvas, { onLost: () => wake(), onRestored: () => wake() });
  const useGL = () => !!gl && !gl.lost;

  function resize() {
    if (destroyed) return;
    const r = parent.getBoundingClientRect();
    dpr = Math.min(3, window.devicePixelRatio || 1);
    cssW = Math.max(1, r.width);
    cssH = Math.max(1, r.height);
    ow = Math.max(1, Math.round(cssW * dpr));
    oh = Math.max(1, Math.round(cssH * dpr));
    for (const c of [canvas, overlay]) { if (c.width !== ow) c.width = ow; if (c.height !== oh) c.height = oh; }
    // integer scale only; a larger frame shows more room (the wall and floor continue), never a border
    S = Math.max(1, Math.floor(Math.min(ow / W, oh / H)));
    const nw = Math.max(W, Math.ceil(ow / S)), nh = Math.max(H, Math.ceil(oh / S));
    const rx0 = Math.floor((nw - W) / 2), ry0 = Math.floor((nh - H) / 2);
    const ox0 = -Math.floor((nw * S - ow) / 2), oy0 = -Math.floor((nh * S - oh) / 2);
    const changed = nw !== WW || nh !== WH || rx0 !== rx || ry0 !== ry;
    WW = nw; WH = nh; rx = rx0; ry = ry0; wox = ox0; woy = oy0;
    ox = ox0 + rx * S;
    oy = oy0 + ry * S;
    if (changed) {
      for (const c of [scene, emis, bg]) { c.width = WW; c.height = WH; }
      if (gl) gl.setSize(WW, WH);
      buildStatic();
    }
    // overlay text: one font pixel = one world pixel, so it sits on the same grid
    U = S;
    if (ready) renderNow();
    wake();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(parent);
  window.addEventListener('resize', resize);

  // ---- drawing helpers (world transform) ----
  let g = sg; // current rect target (scene, or the static background while it is built)
  const R = (x, y, w, h, c) => {
    g.fillStyle = c;
    g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  const E = (x, y, w, h, c, a = 1) => {
    eg.globalAlpha = a;
    eg.fillStyle = c;
    eg.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
    eg.globalAlpha = 1;
  };
  const T = (text, x, y, col, u = 1) => drawText(g, asciify(text), Math.round(x), Math.round(y), u, col);
  const wx = (x) => ox + x * S;
  const wy = (y) => oy + y * S;
  const agentOfId = (state, id) => state.agents.find((a) => a.id === id);

  function fs(logical, min = 9) { return Math.max(min, Math.round(logical * S)); }
  function px(v) { return v * S; }
  function rrect(x, y, w, h, r) {
    octx.beginPath();
    if (octx.roundRect) octx.roundRect(x, y, w, h, r);
    else octx.rect(x, y, w, h);
  }
  function wrap(text, maxW) {
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (let w of words) {
      while (octx.measureText(w).width > maxW && w.length > 1) {
        let k = w.length;
        while (k > 1 && octx.measureText(w.slice(0, k)).width > maxW) k--;
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(w.slice(0, k));
        w = w.slice(k);
      }
      const test = cur ? cur + ' ' + w : w;
      if (octx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test;
    }
    if (cur) lines.push(cur);
    return lines;
  }

  // ---- scene pieces (all drawn through R() into `g`) ----
  const leaf = (x, y, w, h, c, l) => {
    R(x + 1, y, w - 2, h, c); R(x, y + 1, w, h - 2, c);
    R(x + 1, y + 1, Math.max(1, w >> 1), 1, l);
  };
  function pot(x, y, w, h, c) {
    R(x - w / 2, y - h, w, h, c);
    R(x - w / 2, y - h, w, 1, 'rgba(255,255,255,0.28)');
    R(x - w / 2, y - 1, w, 1, 'rgba(0,0,0,0.25)');
  }
  function monstera(x, y, s = 1, pc = C.pot) {
    const k = (v) => Math.round(v * s);
    pot(x, y, k(9), k(7), pc);
    R(x, y - k(16), 1, k(10), C.greenD);
    R(x - k(4), y - k(13), 1, k(6), C.greenD);
    R(x + k(4), y - k(14), 1, k(7), C.greenD);
    leaf(x - k(9), y - k(19), k(8), k(7), C.green, C.greenL);
    leaf(x + k(1), y - k(23), k(9), k(8), C.greenD, C.green);
    leaf(x - k(5), y - k(28), k(7), k(7), C.green, C.greenL);
    leaf(x + k(3), y - k(16), k(8), k(6), C.green, C.greenL);
    leaf(x - k(8), y - k(11), k(6), k(5), C.greenD, C.green);
    R(x - k(6), y - k(16), 1, 2, C.greenD); R(x + k(5), y - k(20), 1, 2, C.greenD);
  }
  function fern(x, y, pc = C.potW) {
    pot(x, y, 7, 5, pc);
    for (let k = -3; k <= 3; k++) {
      const hgt = 4 + (3 - Math.abs(k)) * 1.4;
      R(x + k * 1.4 - 1, y - 5 - hgt, 2, hgt, k % 2 ? C.greenL : C.green);
    }
  }
  function snake(x, y, pc = '#3a4a6a') {
    pot(x, y, 9, 6, pc);
    R(x - 3, y - 18, 2, 12, C.green); R(x - 1, y - 24, 2, 18, C.greenD);
    R(x + 1, y - 19, 2, 13, C.green); R(x + 3, y - 14, 2, 8, C.greenL);
    R(x - 1, y - 24, 1, 18, '#c8c050');
  }
  function pothos(x, y, len, dir = 1) {
    for (let i = 0; i < len; i++) {
      R(x, y + i * 3, 1, 3, C.greenD);
      leaf(x + (i % 2 ? 1 : -3) * dir, y + i * 3, 3, 3, i % 3 ? C.green : C.greenL, C.greenL);
    }
  }
  function bush(x, y, pc = C.pot) {
    pot(x, y, 8, 6, pc);
    leaf(x - 6, y - 12, 12, 8, C.green, C.greenL);
    leaf(x - 4, y - 16, 8, 6, C.greenD, C.green);
    leaf(x + 2, y - 12, 6, 6, C.greenL, '#7ac28a');
  }
  function ring8(x, y, c) {
    R(x + 2, y, 4, 1, c); R(x + 2, y + 7, 4, 1, c);
    R(x, y + 2, 1, 4, c); R(x + 7, y + 2, 1, 4, c);
    R(x + 1, y + 1, 1, 1, c); R(x + 6, y + 1, 1, 1, c); R(x + 1, y + 6, 1, 1, c); R(x + 6, y + 6, 1, 1, c);
  }
  function blinds(x, y, w, h) {
    R(x, y, w, h, '#b3bfc6');
    for (let yy = y + 1; yy < y + h; yy += 2) R(x, yy, w, 1, '#8e9ba3');
    R(x, y, w, 1, '#d5dde1');
  }

  // the human's desk: warm wood, an empty chair turned a little toward the room, a lamp, a mug, a bin
  function humanDeskStatic() {
    R(1, 135, 33, 2, 'rgba(0,0,0,0.2)');
    R(3, 137, 6, 7, '#4b5563'); R(3, 137, 6, 1, '#6b7280'); R(4, 138, 4, 1, '#1f2937'); R(3, 143, 6, 1, '#374151');
    R(1, 117, 33, 5, C.walnutL); R(1, 117, 33, 1, '#c79a63');
    R(1, 122, 33, 7, C.walnut); R(1, 128, 33, 2, C.walnutD);
    R(22, 123, 10, 5, C.walnutD); R(23, 124, 8, 3, C.walnut); R(26, 125, 2, 1, '#d6b36a');
    R(2, 130, 2, 5, C.walnutD); R(30, 130, 2, 5, C.walnutD);
    // chair, pulled out, back turned a touch to the left
    const CH = '#343a48', CHL = '#566075';
    R(9, 126, 14, 10, CH); R(10, 127, 11, 1, CHL); R(9, 126, 1, 10, CHL); R(11, 130, 10, 4, '#3d4556');
    R(9, 136, 17, 4, CH); R(9, 136, 17, 1, CHL);
    R(8, 132, 2, 5, CH); R(25, 132, 2, 5, CH);
    R(16, 140, 2, 3, C.chair); R(11, 143, 13, 1, C.chair);
    R(11, 144, 2, 1, '#222'); R(22, 144, 2, 1, '#222'); R(16, 144, 2, 1, '#222');
    // lamp (brass hood), mug
    R(3, 119, 5, 2, '#2b2f36'); R(5, 112, 1, 7, '#2b2f36'); R(3, 110, 6, 2, '#c8893a'); R(3, 110, 6, 1, '#e3a95a');
    R(11, 118, 3, 3, '#f5f2ea'); R(14, 119, 1, 1, '#f5f2ea'); R(11, 118, 3, 1, '#6b3f1f');
  }

  function buildStatic() {
    g = bgx;
    bgx.setTransform(1, 0, 0, 1, 0, 0);
    bgx.clearRect(0, 0, bg.width, bg.height);
    bgx.setTransform(1, 0, 0, 1, rx, ry);
    // the room continues sideways and up/down: wall, skirting, floor and the window rhythm
    if (rx > 0 || ry > 0) {
      R(-rx, -ry, WW, FLOOR_Y + ry, C.wall);
      R(-rx, -ry, WW, 3, C.wallD);
      for (let i = 0; i < 160; i++) R(-rx + hash(i + 40) * WW, -ry + hash(i + 340) * (FLOOR_Y + ry - 5), 2 + hash(i + 45) * 6, 1, 'rgba(120,90,50,0.05)');
      R(-rx, 50, WW, 3, C.base); R(-rx, 50, WW, 1, '#e9dfcc');
      R(-rx, FLOOR_Y, WW, H - FLOOR_Y + ry + 2, C.floorA);
      for (let i = 0; i < 900; i++) {
        const x = -rx + hash(i + 77) * WW, y = FLOOR_Y + hash(i + 1999) * (H - FLOOR_Y + ry);
        R(x, y, 4 + hash(i + 3) * 14, 2 + hash(i + 8) * 4, hash(i + 11) > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)');
      }
      R(-rx, FLOOR_Y, WW, 1, 'rgba(0,0,0,0.18)');
      const win = (x0) => {
        R(x0, 5, 58, 48, C.white); R(x0 + 57, 5, 1, 48, C.whiteD);
        for (const [dx, w] of [[3, 16], [22, 16], [41, 14]]) { R(x0 + dx, 7, w, 6, '#c9d3d8'); R(x0 + dx, 7, w, 1, '#e5ecef'); }
        blinds(x0 + 3, 15, 16, 36); blinds(x0 + 22, 15, 16, 36); blinds(x0 + 41, 15, 14, 36);
        R(x0, 13, 58, 2, C.white); R(x0, 51, 58, 2, C.whiteD);
      };
      for (let k = 1; 12 - 70 * k + 58 > -rx; k++) win(12 - 70 * k);
      for (let k = 0; 332 + 70 * k < 320 + rx; k++) win(332 + 70 * k);
      monstera(-22, 138, 1.2); snake(344, 142);
    }
    // wall
    R(0, 0, W, FLOOR_Y, C.wall);
    R(0, 0, W, 3, C.wallD);
    for (let i = 0; i < 90; i++) R(hash(i) * W, hash(i + 300) * 48, 2 + hash(i + 5) * 6, 1, 'rgba(120,90,50,0.05)');
    R(0, 50, W, 3, C.base);
    R(0, 50, W, 1, '#e9dfcc');
    // floor: smooth concrete, faint mottling
    R(0, FLOOR_Y, W, H - FLOOR_Y, C.floorA);
    for (let i = 0; i < 520; i++) {
      const x = hash(i) * W, y = FLOOR_Y + hash(i + 999) * (H - FLOOR_Y);
      R(x, y, 4 + hash(i + 3) * 14, 2 + hash(i + 8) * 4, hash(i + 11) > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.05)');
    }
    R(0, FLOOR_Y, W, 1, 'rgba(0,0,0,0.18)');
    // ---- glass doors to the hallway (the internet) ----
    R(12, 5, 58, 48, C.white);
    R(69, 5, 1, 48, C.whiteD);
    for (const [x, w] of [[15, 14], [32, 19], [54, 13]]) { R(x, 7, w, 6, '#c9d3d8'); R(x, 7, w, 1, '#e5ecef'); }
    blinds(15, 15, 14, 36);
    blinds(54, 15, 13, 36);
    // hallway
    const hg = g.createLinearGradient(0, 15, 0, 53);
    hg.addColorStop(0, '#ea5aa2'); hg.addColorStop(1, '#8d2c63');
    g.fillStyle = hg; g.fillRect(33, 15, 17, 38);
    R(33, 45, 17, 8, '#4b2240');
    R(33, 44, 17, 1, '#c24882');
    // bikes in the hallway
    ring8(34, 44, '#1b0f1b'); ring8(44, 44, '#1b0f1b');
    R(38, 41, 7, 1, '#1b0f1b'); R(38, 41, 1, 7, '#1b0f1b'); R(41, 38, 1, 6, '#1b0f1b'); R(40, 37, 3, 1, '#1b0f1b'); R(45, 40, 1, 8, '#1b0f1b'); R(44, 39, 4, 1, '#1b0f1b');
    ring8(41, 46, '#33182c');
    // open door leaf
    R(50, 15, 4, 38, C.white); R(51, 17, 2, 14, '#c9d3d8'); R(51, 33, 2, 14, '#c9d3d8'); R(51, 31, 1, 2, C.whiteDD);
    R(12, 13, 58, 2, C.white); R(29, 13, 3, 40, C.white); R(54, 13, 1, 40, C.white);
    R(12, 51, 58, 2, C.whiteD);
    const sp = g.createLinearGradient(0, 53, 0, 66);
    sp.addColorStop(0, 'rgba(242,106,169,0.40)'); sp.addColorStop(1, 'rgba(242,106,169,0)');
    g.fillStyle = sp; g.fillRect(31, 53, 22, 13);
    R(22, 54, 38, 3, 'rgba(0,0,0,0.10)');
    // ---- bookshelf wall (the drawer) ----
    const { x: sx, y: sy, w: sw } = SHELF;
    R(sx + 2, sy, sw - 4, 39, '#a9814f');
    for (let row = 0; row < 4; row++) {
      const ry = sy + 2 + row * 9; // interior 8px tall
      if (row > 0) {
        let x = sx + 3;
        let i = row * 100;
        while (x < sx + sw - 5) {
          const w = 2 + (hash(i) > 0.55 ? 1 : 0);
          const hgt = 5 + Math.floor(hash(i + 1) * 4);
          const c = hash(i + 2) > 0.25 ? SPINES[Math.floor(hash(i + 3) * SPINES.length)] : '#e9e2d2';
          R(x, ry + 8 - hgt, w, hgt, c);
          if (hash(i + 4) > 0.6) R(x, ry + 8 - hgt + 1, w, 1, 'rgba(255,255,255,0.45)');
          x += w + (hash(i + 5) > 0.93 ? 2 : 0);
          i++;
        }
      }
      R(sx + 2, ry + 8, sw - 4, 1, C.woodD);
    }
    R(sx, sy, 3, 39, C.wood); R(sx + sw - 3, sy, 3, 39, C.woodD);
    R(sx, sy, sw, 2, C.woodL);
    R(sx, sy + 36, sw, 3, C.wood);
    // low cabinet under the shelf
    // pouches on top
    for (let k = 0; k < 5; k++) {
      R(258 + k * 6, 8, 5, 6, '#efe2c4'); R(258 + k * 6, 10, 5, 2, k % 2 ? '#d94f3d' : '#e8a23a'); R(259 + k * 6, 7, 3, 1, '#efe2c4');
    }
    R(292, 9, 7, 5, '#2a2a30'); R(293, 10, 5, 1, '#e8b43a');
    monstera(306, 14, 0.7, C.potW);
    // AC unit, high on the wall
    R(236, 3, 22, 8, C.white); R(236, 9, 22, 2, C.whiteD); R(238, 8, 18, 1, C.whiteDD); R(254, 4, 2, 1, '#6ac28a');
    R(236, 11, 22, 1, 'rgba(0,0,0,0.12)');
    // shadows on the wall from the shelf
    R(sx - 2, sy, 2, 39, 'rgba(90,60,20,0.14)');
    // ---- floor plants ----
    humanDeskStatic(); fern(61, 124); bush(86, 131, '#3a4a6a'); snake(246, 101, C.potW);
    monstera(308, 138, 1.4);
    // ---- rug + meeting desks ----
    R(99, 92, 124, 56, 'rgba(0,0,0,0.12)');
    R(98, 90, 124, 56, C.cobalt);
    R(100, 92, 120, 52, C.cobaltD);
    R(102, 94, 116, 48, C.cobalt);
    R(98, 90, 124, 1, C.cobaltL); R(98, 145, 124, 1, C.cobaltD);
    const L = { w: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'], o: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], a: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'] };
    [['w', 142], ['o', 154], ['a', 166]].forEach(([ch, lx]) => {
      L[ch].forEach((row, ry) => { for (let cx = 0; cx < 5; cx++) if (row[cx] === '1') { R(lx + cx * 2 + 1, 127 + ry * 2 + 1, 2, 2, '#9b2f68'); R(lx + cx * 2, 127 + ry * 2, 2, 2, C.pink); } });
    });
    // two white desks pushed together
    R(116, 121, 90, 5, 'rgba(0,0,0,0.22)');
    R(118, 98, 42, 24, C.white); R(160, 98, 42, 24, C.white);
    R(118, 98, 84, 1, '#fff'); R(159, 98, 1, 20, C.whiteD);
    R(118, 118, 84, 4, C.whiteD); R(118, 121, 84, 1, C.whiteDD);
    R(121, 122, 2, 4, C.whiteDD); R(197, 122, 2, 4, C.whiteDD);
    // things on the meeting desks
    R(124, 101, 9, 5, '#15181d'); R(125, 102, 7, 3, '#2a3446'); R(138, 104, 9, 4, '#aeb3ba'); R(139, 105, 7, 2, '#c8ccd2');
    R(172, 100, 10, 7, '#15181d'); R(173, 101, 8, 5, '#1d2736'); R(176, 107, 2, 1, '#555');
    R(186, 101, 2, 5, '#4b6bd6'); R(186, 100, 2, 1, '#222');
    R(190, 108, 3, 3, C.white); R(190, 108, 3, 1, '#222'); R(124, 110, 3, 3, C.white); R(124, 110, 3, 1, '#222');
    fern(196, 106, C.potW);
    g = sg;
    bgx.setTransform(1, 0, 0, 1, 0, 0);
  }
  buildStatic();

  // ---- time, light helpers ----
  const hourNow = () => {
    if (debugHour != null) return debugHour;
    const d = new Date();
    return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
  };
  const rgbOf = (hex) => { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
  const VERD = { keep: '#4ade80', weak: '#fbbf24', reject: '#f87171' };
  const tAnim = (now) => (reduceMotion ? 0 : now);

  // geometry of the physical work: spines in the drawer, pages on the board
  const spineGeom = (n) => { const pitch = n <= 20 ? 3 : n <= 30 ? 2 : 1; return { pitch, w: pitch === 1 ? 1 : pitch - 1 }; };
  const spineX = (k, n) => SHELF.x + 3 + k * spineGeom(n).pitch;
  const pageGeom = (n) => Math.max(3, Math.min(9, Math.floor(70 / Math.max(1, n))));
  const pageX = (j, n) => 117 + j * pageGeom(n);

  // ---- the wall: pendant lamp, board, calendar, drawer ----
  function drawBoard(state, now) {
    const b = BOARD;
    R(b.x + 3, b.y + 3, b.w, b.h, 'rgba(60,35,10,0.28)');
    R(b.x, b.y, b.w, b.h, '#15110e');
    R(b.x + 1, b.y + 1, b.w - 2, b.h - 2, '#2d2722');
    R(b.x + 1, b.y + b.h - 6, b.w - 2, 6, '#3a3029');
    R(b.x + 6, b.y + b.h - 3, 8, 1, C.pink); R(b.x + 16, b.y + b.h - 3, 8, 1, '#e8a23a'); R(b.x + 26, b.y + b.h - 3, 8, 1, '#4cb3c7');
    const head = state.round ? `ROUND ${state.round}${state.maxRounds ? '/' + state.maxRounds : ''}` : 'BOARD';
    T(head, 117, 8, '#e8c98a');
    eg.globalAlpha = 0.45; drawText(eg, asciify(head), 117, 8, 1, '#e8c98a'); eg.globalAlpha = 1;
    const np = sections.length;
    if (np) { const s = np + (np === 1 ? ' PAGE' : ' PAGES'); T(s, 189 - textW(s), 8, '#b9ab93'); }
    // one index card per question of the round
    const qn = Math.min(8, state.questions.length);
    for (let i = 0; i < qn; i++) {
      const x = 117 + i * 9;
      R(x, 15, 8, 8, '#efe6d2'); R(x, 15, 8, 1, '#c9b896');
      T(String(i + 1), x + 3, 17, '#3a3029');
    }
    if (!qn) T('NO QUESTIONS YET', 117, 17, '#6f6558');
    // the report, section by section
    const n = sections.length;
    const pp = pageGeom(n);
    const ed = state.agents.find((q) => q.role === 'editor');
    const edSp = ed && sprites.get(ed.id);
    const writing = !!(edSp && edSp.act && edSp.act.phase === 'writing');
    for (let j = 0; j < n; j++) {
      if (hiddenPages.has(j)) continue;
      const x = 117 + j * pp, y = 27 + (j % 2);
      const s = sections[j];
      R(x + 1, y + 1, 8, 10, 'rgba(0,0,0,0.25)');
      R(x, y, 8, 10, s.cached ? '#cfd7e6' : '#f5f2ea');
      R(x, y, 8, 1, '#ffffff');
      const open = writing && j === n - 1;
      const grow = open && !reduceMotion ? 1 + (Math.floor(now / 220) % 4) : 4;
      for (let l = 0; l < 3; l++) R(x + 1, y + 3 + l * 2, Math.min(6, l === 2 ? Math.min(grow, 3) : 2 + ((j + l) % 3) + (open ? Math.min(grow, 2) : 2)), 1, s.cached ? '#8d9ab3' : '#b8b2a4');
      R(x + 3, y - 1, 2, 2, '#d94f3d'); R(x + 3, y - 1, 1, 1, '#ff9a8c');
      if (open) E(x, y, 8, 10, '#ffd27a', 0.18 + (reduceMotion ? 0 : 0.1 * Math.sin(now / 240)));
    }
    // the judge's verdict, stamped on the board
    const bx = 193, by = 15, bw = 36, bh = 25;
    R(bx, by, bw, bh, '#1d1a17');
    if (verdict) {
      const ok = verdict.done;
      const col = verdict.stale ? '#8c857a' : ok ? '#4ade80' : '#fbbf24';
      R(bx, by, bw, 1, col); R(bx, by + bh - 1, bw, 1, col); R(bx, by, 1, bh, col); R(bx + bw - 1, by, 1, bh, col);
      const sc = verdict.score == null ? '?' : String(verdict.score);
      const label = sc + '/10';
      const lx = bx + Math.round((bw - textW(label) * 2) / 2);
      drawText(g, label, lx, by + 3, 2, col);
      const lines = ok ? ['ACCEPTED'] : state.status === 'finished' ? ['FINAL'] : ['ANOTHER', 'ROUND'];
      lines.forEach((ln, i) => T(ln, bx + Math.round((bw - textW(ln)) / 2), by + 14 + i * 6, col));
      if (!verdict.stale) {
        // the stamp is ink and light at once: it stays readable in the dark
        eg.globalAlpha = 0.7;
        drawText(eg, label, lx, by + 3, 2, col);
        lines.forEach((ln, i) => drawText(eg, ln, bx + Math.round((bw - textW(ln)) / 2), by + 14 + i * 6, 1, col));
        eg.globalAlpha = 1;
      }
    } else {
      R(bx, by, bw, 1, '#3a342d'); R(bx, by + bh - 1, bw, 1, '#3a342d'); R(bx, by, 1, bh, '#3a342d'); R(bx + bw - 1, by, 1, bh, '#3a342d');
      T('JUDGE', bx + Math.round((bw - textW('JUDGE')) / 2), by + 6, '#6f6558');
      T('?', bx + Math.round((bw - 3) / 2), by + 14, '#6f6558');
    }
  }

  function drawCalendar(state) {
    const x = 236, y = 15;
    R(x + 1, y + 1, 13, 22, 'rgba(60,35,10,0.22)');
    R(x, y, 13, 22, '#f6f1e4'); R(x, y, 13, 4, '#d94f3d'); R(x, y, 13, 1, '#b83a2c');
    R(x + 3, y - 1, 1, 3, '#333'); R(x + 9, y - 1, 1, 3, '#333');
    const r = String(state.round || 0);
    const u = r.length > 1 ? 1 : 2;
    drawText(g, r, x + Math.round((13 - textW(r) * u) / 2), y + (u === 1 ? 9 : 6), u, '#2b2724');
    if (state.maxRounds) {
      const m = '/' + state.maxRounds;
      drawText(g, asciify(m), x + Math.round((13 - textW(asciify(m))) / 2), y + 17, 1, '#7a7266');
    }
  }

  function drawDrawer(state) {
    const n = Math.min(state.noteOrder.length, 60);
    const { pitch, w } = spineGeom(n);
    for (let k = 0; k < n; k++) {
      if (hiddenNotes.has(k)) continue;
      const note = state.notes[state.noteOrder[k]];
      const by = note && agentOfId(state, note.by);
      const col = by ? by.color : '#b9ab93';
      const v = note ? note.verdict : null;
      const hgt = 5 + ((k * 7) % 3);
      const x = SHELF.x + 3 + k * pitch;
      const yb = SHELF.y + 10;
      if (v === 'reject') {
        // a rejected note slumps: leaning, darker, red cap
        R(x + 1, yb - hgt + 1, w, 2, '#3b3b44'); R(x, yb - hgt + 3, w, hgt - 3, '#3b3b44'); R(x + 1, yb - hgt + 1, w, 1, VERD.reject);
      } else {
        R(x, yb - hgt, w, hgt, v === 'weak' ? tint(col, -0.35) : col);
        R(x, yb - hgt, w, 1, v ? VERD[v] : '#efe2c4');
        if (pitch > 1) R(x, yb - hgt + 1, 1, hgt - 1, 'rgba(255,255,255,0.3)');
      }
    }
  }

  function drawWallStuff(state, now) {
    g = sg;
    R(86, 0, 1, 19, '#8a8a86'); R(101, 0, 1, 20, '#8a8a86');
    R(89, 15, 6, 3, '#26262b'); R(97, 17, 6, 3, '#26262b');
    R(83, 20, 20, 1, '#f8f5ee'); R(80, 21, 26, 1, '#eeebe3'); R(79, 22, 28, 3, '#e4e0d6'); R(80, 25, 26, 1, '#bdb8ab'); R(83, 26, 20, 1, '#a39e91');
    R(84, 22, 18, 2, '#ffd27a');
    pothos(81, 26, 4, -1); pothos(104, 26, 3, 1);
    E(84, 22, 18, 2, '#ffd27a', 0.95);
    E(82, 24, 22, 2, '#ffb55a', 0.25);
    // a small coffee corner
    R(215, 61, 26, 3, '#a77b45'); R(215, 61, 26, 1, '#c99a62'); R(216, 64, 2, 6, '#7a5a34'); R(238, 64, 2, 6, '#7a5a34');
    R(222, 51, 10, 10, '#2a2a30'); R(222, 51, 10, 2, '#9a9fa8'); R(224, 55, 6, 2, '#15171c'); R(235, 58, 3, 3, '#f5f2ea');
    E(228, 54, 1, 1, '#ff6a4a', 0.9);
    drawBoard(state, now);
    drawCalendar(state);
    drawDrawer(state);
  }

  // ---- desks ----
  function reviewMarks(state) {
    const out = [];
    for (const id of state.noteOrder) { const nn = state.notes[id]; if (nn && nn.verdict) out.push(nn.verdict); }
    return out.slice(-8);
  }

  function drawDesks(state, now) {
    const n = state.agents.length;
    const marks = reviewMarks(state);
    state.agents.forEach((a, i) => {
      const dx = deskX(i, n);
      const sp = sprites.get(a.id);
      const here = !!(sp && sp.atDesk);
      const judge = a.role === 'judge';
      R(dx - 23, 175, 46, 5, 'rgba(0,0,0,0.22)');
      // black high-back chair behind the seated owner
      const cx = dx + 8;
      R(cx - 7, 139, 14, 20, C.chair); R(cx - 6, 140, 12, 2, C.chairL);
      R(cx - 4, 135, 8, 5, C.chair); R(cx - 3, 136, 6, 1, C.chairL);
      R(cx - 9, 151, 2, 7, C.chair); R(cx + 7, 151, 2, 7, C.chair);
      let sc;
      if (!judge) {
        R(dx - 20, 162, 40, 9, C.white);
        R(dx - 20, 162, 40, 1, '#fff');
        R(dx - 20, 171, 40, 6, C.whiteD);
        R(dx - 20, 171, 40, 1, C.whiteDD);
        R(dx - 19, 177, 2, 2, C.whiteDD); R(dx + 17, 177, 2, 2, C.whiteDD);
        R(dx - 15, 151, 13, 10, '#1a1d22');
        sc = [dx - 14, 152, 11, 7];
        R(dx - 9, 161, 3, 1, '#2b3038'); R(dx - 12, 162, 9, 1, '#2b3038');
        R(dx - 14, 165, 10, 3, '#2b2f36'); R(dx - 13, 166, 8, 1, '#464b55');
        R(dx + 9, 167, 3, 3, '#f5f2ea'); R(dx + 9, 167, 3, 1, '#222');
      } else {
        R(dx - 22, 162, 44, 9, C.walnut);
        R(dx - 22, 162, 44, 1, C.walnutL);
        for (let k = 0; k < 5; k++) R(dx - 20 + k * 9, 165 + (k % 2) * 2, 6, 1, C.walnutL);
        R(dx - 22, 171, 44, 6, C.walnutD);
        R(dx - 21, 177, 3, 2, C.walnutD); R(dx + 18, 177, 3, 2, C.walnutD);
        R(dx - 21, 148, 19, 13, '#14161a');
        sc = [dx - 20, 149, 17, 10];
        R(dx - 13, 160, 4, 2, '#8d9096');
        R(dx - 21, 162, 20, 2, C.wood); R(dx - 22, 163, 1, 1, C.woodD); R(dx - 1, 163, 1, 1, C.woodD);
        R(dx - 18, 165, 13, 3, '#24272d'); R(dx - 17, 166, 11, 1, '#43474f');
        R(dx - 4, 165, 6, 5, '#f4efe0'); R(dx - 1, 165, 1, 5, '#d94f3d');
        R(dx + 6, 168, 3, 3, '#f5f2ea'); R(dx + 6, 168, 3, 1, '#222');
      }
      R(sc[0], sc[1], sc[2], sc[3], tint(a.color, -0.88));
      R(dx - 13, 172, 26, 4, a.color);
      const dpl = deskPapers.get(a.id);
      if (dpl && dpl.length) drawPaperStack(dx + 2, 160, dpl, now);
      // desk lamp (gooseneck, hood leaning over the desk)
      R(dx + 15, 169, 5, 2, '#2b2f36'); R(dx + 17, 160, 1, 9, '#2b2f36'); R(dx + 14, 158, 4, 1, '#2b2f36');
      R(dx + 11, 159, 6, 2, '#3a3f48'); R(dx + 11, 159, 6, 1, '#5a606c');
      // light: the screen shows the owner's phase while the owner sits there, sleeps otherwise
      const pw = here ? sp.lightPower : 0.08;
      const gk = here && sp.idle && sp.idle.arrived && IDLE_KIND[sp.idle.kind] === 'game' ? sp.idle.kind : null;
      const phase = gk ? 'game' : here && sp.act ? sp.act.phase : 'idle';
      drawContent(eg, sc[0], sc[1], sc[2], sc[3], phase, { color: a.color, game: gk, t: tAnim(now), seed: i, power: Math.min(1.1, 0.25 + pw * 0.85), score: verdict && !verdict.stale ? verdict.score : null, marks });
      const lampP = here ? Math.min(1, 0.2 + sp.lightPower * 0.8) : 0.12;
      E(dx + 11, 161, 6, 1, '#ffe2a8', lampP);
      E(dx + 9, 162, 9, 2, '#ffcf80', lampP * 0.2);
      E(dx - 13, 172, 26, 4, a.color, 0.18 * Math.min(1, pw + 0.2));
    });
  }

  // ---- the human's desk, live parts: tray, lamp glow, countdown ring ----
  function lampLevel(now) {
    if (!hv) return 0.25;
    const T0 = reduceMotion ? 0 : tAnim(now);
    let l = 0.25;
    if (hv.open > 0) l = 0.6 + (reduceMotion ? 0 : 0.2 * Math.sin(T0 / 900));
    if (hv.reading || hv.wait) l = Math.max(l, 0.75);
    return l;
  }
  function drawPaperStack(x, y, list, now) {
    list.slice(-4).forEach((q, k) => {
      R(x, y - k, 7, 2, k % 2 ? '#efe6d2' : '#ded3b8'); R(x, y - k, 7, 1, '#fffaf0'); R(x, y + 1 - k, 2, 1, q.color);
    });
    E(x - 1, y - list.length, 9, 4, list[list.length - 1].color, 0.2);
  }
  function drawHumanDesk(now) {
    const v = hv;
    if (!v) return;
    const T0 = reduceMotion ? 0 : tAnim(now);
    R(14, 122, 11, 2, '#2a2a30'); R(14, 119, 1, 4, '#2a2a30'); R(24, 119, 1, 4, '#2a2a30');
    const n = Math.min(6, v.count);
    for (let k = 0; k < n; k++) { R(15, 120 - k, 9, 2, k % 2 ? '#efe6d2' : '#ded3b8'); R(15, 120 - k, 9, 1, '#fffaf0'); }
    if (n) { R(15, 121 - (n - 1), 2, 1, AMBER); E(13, 115 - n, 12, 9, AMBER, 0.14 + 0.1 * lampLevel(now)); }
    const l = lampLevel(now);
    E(3, 111, 6, 1, '#ffe2a8', Math.min(1, l + 0.2));
    E(2, 112, 8, 4, '#ffcf80', l * 0.28);
    if (!reduceMotion) E(12, 116 - ((T0 / 420) % 3 | 0), 1, 1, '#ffffff', 0.3);
    if (v.wait) {
      const cx = 29, cy = 112, fill = Math.ceil(v.wait.frac * 12);
      R(26, 118, 7, 1, '#2a2a30');
      for (let i = 0; i < 12; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 6;
        const x = cx + Math.round(Math.cos(a) * 4), y = cy + Math.round(Math.sin(a) * 4);
        if (i < fill) { R(x, y, 1, 1, '#ffcf6b'); E(x, y, 1, 1, '#ffcf6b', 0.9); } else R(x, y, 1, 1, '#5a4528');
      }
      if (reduceMotion || Math.floor(T0 / 500) % 2) E(cx, cy, 1, 1, '#ffe9a8', 0.8);
    } else { R(27, 118, 5, 3, '#f0e8d4'); R(31, 118, 1, 3, '#e0b040'); }
  }

  // ---- the meeting table: the skeptic's trays ----
  const stampK = (now) => (tAnim(now) % 1700) / 1700;
  function drawTrays(state, now) {
    const a = state.agents.find((q) => q.role === 'skeptic');
    const sp = a && sprites.get(a.id);
    if (!sp || sp.moving) return;
    const st = state.agentStates[a.id] || {};
    if (st.place !== 'table') return;
    const x = Math.round(sp.x);
    let pending = 0;
    const done = [];
    for (const id of state.noteOrder) { const nn = state.notes[id]; if (!nn) continue; if (nn.verdict) done.push(nn.verdict); else pending++; }
    const ty = 104;
    R(x - 22, ty + 3, 13, 2, '#2a2a30'); R(x - 22, ty, 1, 4, '#2a2a30'); R(x - 10, ty, 1, 4, '#2a2a30');
    for (let s = 0; s < Math.min(5, pending); s++) { R(x - 21, ty + 1 - s * 2, 11, 2, s % 2 ? '#efe6d2' : '#ded3b8'); R(x - 21, ty + 1 - s * 2, 11, 1, '#fffaf0'); }
    R(x + 9, ty + 3, 13, 2, '#2a2a30'); R(x + 9, ty, 1, 4, '#2a2a30'); R(x + 21, ty, 1, 4, '#2a2a30');
    done.slice(-5).forEach((v, s) => { R(x + 10, ty + 1 - s * 2, 11, 2, '#efe6d2'); R(x + 16, ty + 1 - s * 2, 5, 2, VERD[v]); });
    if (sp.act && sp.act.phase === 'reviewing') {
      const k = stampK(now);
      const lx = x - 17 + (x + 15 - (x - 17)) * Math.min(1, k * 1.05);
      R(lx, ty - 4, 7, 5, '#f4efe4'); R(lx, ty - 4, 7, 1, '#ffffff');
      for (let l = 0; l < 2; l++) R(lx + 1, ty - 3 + l * 2, 4, 1, '#b8b2a4');
      if (k >= 0.52) {
        const mv = lastStamp.verdict || 'weak';
        R(lx + 3, ty - 3, 3, 3, VERD[mv]);
        E(lx + 3, ty - 3, 3, 3, VERD[mv], 0.85);
      }
    }
  }

  // ---- characters ----
  const KIND = { searching: 'type', planning: 'type', writing: 'type', reading: 'read', reviewing: 'stamp', judging: 'card', waiting: 'lean', done: 'relax', idle: 'idle' };

  function drawCharacter(sp, a, state, now) {
    const act = sp.act || { phase: 'idle', label: '', detail: '' };
    const x = Math.round(sp.x);
    const y = Math.round(sp.y);
    const T0 = tAnim(now);
    const moving = sp.moving;
    let kind = moving ? 'walk' : KIND[act.phase] || 'idle';
    if (kind === 'stamp' && a.role !== 'skeptic') kind = 'read';
    const li = sp.idle && sp.idle.arrived && !moving ? sp.idle : null;
    if (li) kind = IDLE_KIND[li.kind];
    else if (sp.errand && sp.errand.stage === 'file' && !moving && sp.errand.kind !== 'ask') kind = 'reach';
    else if (sp.readUntil > now && sp.atDesk) kind = 'read';
    if (kind === 'pushups') { drawPushups(sp, a, now); return; }
    const away = !sp.atDesk;
    const seed = sp.seed;
    const col = a.color;
    const dark = shade(col, -0.45);
    const mid = shade(col, -0.2);
    const bob = moving && sp.frame ? -1 : 0;
    let hDy = 0, eye = sp.face, arms = 'down', mouth = false;
    const calm = !reduceMotion;
    let blink = calm && ((now + seed * 913) % 4300) < 130;
    switch (kind) {
      case 'idle':
        hDy = calm && Math.floor((now + seed * 531) / 1300) % 2 ? 1 : 0;
        if (calm && Math.floor(now / 2700 + seed) % 4 === 0) eye = Math.floor(now / 900) % 2 ? 1 : -1;
        break;
      case 'relax':
        hDy = calm && Math.floor((now + seed * 531) / 1500) % 2 ? 1 : 0;
        mouth = true;
        break;
      case 'type':
        arms = away ? 'tablet' : 'type';
        if (act.phase === 'writing' && Math.floor(T0 / 1700) % 3 === 0) hDy = 1;
        eye = away ? sp.face : Math.sin(T0 / 900 + seed) > 0.6 ? 0 : -1;
        break;
      case 'read':
        arms = away ? 'tablet' : 'type';
        eye = Math.round(Math.sin(T0 / 430 + seed));
        hDy = Math.floor(T0 / 2100) % 2 ? 1 : 0;
        break;
      case 'lean':
        arms = 'behind';
        hDy = -1;
        eye = sp.waitDir || sp.face;
        break;
      case 'card': arms = 'card'; eye = 0; break;
      case 'game': arms = 'type'; hDy = 1; eye = -1; break;
      case 'doze': arms = 'down'; hDy = 2; blink = true; break;
      case 'plane': arms = 'fold'; hDy = 1; eye = 0; break;
      case 'stretch': arms = 'up'; hDy = -1; eye = 0; break;
      case 'coffee': arms = 'cup'; break;
      case 'plant': arms = 'can'; eye = 1; break;
      case 'reach': arms = 'reach'; eye = 0; hDy = -1; break;
      case 'chat': arms = 'gest'; break;
      case 'stamp': arms = 'stamp'; eye = 1; hDy = 1; break;
      default: break;
    }
    const hy = bob + hDy;
    R(x - 6, y - 1, 12, 2, 'rgba(0,0,0,0.28)');
    // dark outline so the characters read against the busy room
    R(x - 4, y - 16 + hy, 8, 8, '#1a1410');
    R(x - 6, y - 10 + bob, 12, 7, '#1a1410');
    if (arms === 'up') { R(x - 7, y - 21 + hy, 3, 12, '#1a1410'); R(x + 4, y - 21 + hy, 3, 12, '#1a1410'); }
    if (arms === 'reach') R(x + 3, y - 23, 4, 14, '#1a1410');
    if (arms === 'behind') { R(x - 7, y - 17 + hy, 3, 9, '#1a1410'); R(x + 4, y - 17 + hy, 3, 9, '#1a1410'); }
    if (arms === 'card' || arms === 'stamp') R(x + 3, y - 20, 4, 11, '#1a1410');
    const lUp = moving && sp.frame === 0 ? 1 : 0;
    const rUp = moving && sp.frame === 1 ? 1 : 0;
    R(x - 3, y - 4 + lUp, 2, 4 - lUp, '#222a38');
    R(x + 1, y - 4 + rUp, 2, 4 - rUp, '#222a38');
    if (a.role === 'scout') R(x + 3, y - 9 + bob, 2, 5, dark);
    R(x - 4, y - 9 + bob, 8, 5, col);
    R(x - 4, y - 5 + bob, 8, 1, dark);
    // arms
    const sleeve = (ax, top, len) => R(ax, top, 1, len, mid);
    switch (arms) {
      case 'type': {
        const alt = calm ? Math.floor(T0 / 120) % 2 : 0;
        sleeve(x - 5, y - 9 + bob, 7); sleeve(x + 4, y - 9 + bob, 7);
        R(x - 6, y - 2 + alt, 2, 2, C.skin); R(x + 4, y - 1 - alt, 2, 2, C.skin);
        break;
      }
      case 'up': {
        const w2 = calm && Math.floor(T0 / 420) % 2 ? 1 : 0;
        sleeve(x - 5, y - 19 + hy, 10); sleeve(x + 4, y - 19 + hy + w2, 10 - w2);
        R(x - 6, y - 21 + hy, 2, 2, C.skin); R(x + 4, y - 21 + hy + w2, 2, 2, C.skin);
        break;
      }
      case 'reach':
        sleeve(x - 5, y - 9 + bob, 4);
        sleeve(x + 4, y - 20, 11);
        R(x + 4, y - 22, 2, 2, C.skin);
        R(x + 6, y - 21, 2, 3, '#efe2c4');
        break;
      case 'cup': {
        sleeve(x - 5, y - 9 + bob, 4);
        const sip = calm && (T0 % 3600) < 1100;
        sleeve(x + 4, y - 9 + bob, 3);
        R(x + (sip ? 2 : 5), y - (sip ? 11 : 9), 3, 3, '#f5f2ea');
        R(x + (sip ? 2 : 5), y - (sip ? 11 : 9), 3, 1, '#6b3f1f');
        R(x + (sip ? 4 : 7), y - (sip ? 10 : 8), 1, 1, C.skin);
        if (!sip && calm && Math.floor(T0 / 300) % 2) E(x + 6, y - 11, 1, 1, '#ffffff', 0.6);
        break;
      }
      case 'can': {
        sleeve(x - 5, y - 9 + bob, 4);
        R(x + 4, y - 8, 6, 2, mid);
        R(x + 10, y - 10, 4, 3, '#6a7fa0'); R(x + 14, y - 11, 3, 1, '#8aa0c0');
        const d = calm ? Math.floor(T0 / 110) % 5 : 2;
        E(x + 16, y - 10 + d, 1, 1, '#8fd0ff', 0.9);
        break;
      }
      case 'gest': {
        sleeve(x - 5, y - 9 + bob, 4);
        if (calm && Math.floor(T0 / 700) % 2) { sleeve(x + 4, y - 14, 6); R(x + 4, y - 15, 2, 2, C.skin); } else sleeve(x + 4, y - 9 + bob, 4);
        break;
      }
      case 'fold': {
        const thrown = sp.idle && sp.idle.thrown;
        sleeve(x - 5, y - 9 + bob, 4);
        if (thrown) { sleeve(x + 4, y - 14, 6); R(x + 4, y - 15, 2, 2, C.skin); }
        else { sleeve(x + 4, y - 9 + bob, 4); R(x - 1, y - 8, 3, 2, C.skin); R(x - 2, y - 10, 5, 3, '#fff7e0'); }
        break;
      }
      case 'tablet':
        sleeve(x - 5, y - 9 + bob, 5); sleeve(x + 4, y - 9 + bob, 5);
        break;
      case 'behind':
        sleeve(x - 5, y - 13 + hy, 5); sleeve(x + 4, y - 13 + hy, 5);
        R(x - 6, y - 15 + hy, 2, 2, C.skin); R(x + 4, y - 15 + hy, 2, 2, C.skin);
        break;
      case 'card':
        sleeve(x - 5, y - 9 + bob, 4);
        sleeve(x + 4, y - 18, 10);
        R(x + 4, y - 20, 2, 2, C.skin);
        break;
      case 'stamp': {
        sleeve(x - 5, y - 9 + bob, 4);
        const k = stampK(now);
        const hyp = k < 0.4 ? y - 13 : k < 0.5 ? y - 8 : k < 0.62 ? y - 1 : k < 0.72 ? y - 8 : y - 13;
        sp.impact = k >= 0.5 && k < 0.62;
        const top = Math.min(hyp, y - 9);
        sleeve(x + 4, top, Math.abs(hyp - (y - 9)) + 1);
        R(x + 4, hyp - 1, 3, 2, C.skin);
        R(x + 5, hyp + 1, 3, 2, '#6b4a2a'); R(x + 5, hyp + 3, 3, 1, '#a77b45');
        break;
      }
      default:
        R(x - 5, y - 9 + bob, 1, 4, mid);
        R(x + 4, y - 9 + bob, 1, 4, mid);
    }
    // head
    R(x - 3, y - 14 + hy, 6, 5, C.skin);
    const hair = a.role === 'judge' ? '#e6e9f2' : '#2a2320';
    R(x - 3, y - 15 + hy, 6, 2, hair);
    if (a.role === 'judge') { R(x - 4, y - 14 + hy, 1, 3, hair); R(x + 3, y - 14 + hy, 1, 3, hair); }
    if (blink) {
      R(x - 2 + eye, y - 12 + hy, 1, 1, '#c9986c'); R(x + 1 + eye, y - 12 + hy, 1, 1, '#c9986c');
    } else {
      R(x - 2 + eye, y - 12 + hy, 1, 1, C.ink);
      R(x + 1 + eye, y - 12 + hy, 1, 1, C.ink);
    }
    if (mouth) R(x - 1, y - 10 + hy, 2, 1, '#b3523f');
    if (a.role === 'skeptic') R(x - 3, y - 13 + hy, 6, 1, '#cfd8e3');
    if (a.role === 'editor') { R(x - 3, y - 15 + hy, 6, 1, '#3fb950'); R(x + 3, y - 14 + hy, 2, 1, '#e3b341'); }
    if (a.role === 'scout') R(x - 3, y - 15 + hy, 6, 1, dark);
    if (a.role === 'reader') {
      R(x - 3, y - 13 + hy, 2, 2, '#cfd8e3'); R(x + 1, y - 13 + hy, 2, 2, '#cfd8e3');
      if (!blink) { R(x - 2 + eye, y - 12 + hy, 1, 1, C.ink); R(x + 1 + eye, y - 12 + hy, 1, 1, C.ink); }
      R(x + 4, y - 7 + bob, 3, 4, '#f0e6c8');
    }
    // a note or a page carried to the wall
    if (sp.errand && sp.errand.stage !== 'back' && sp.errand.items.length) {
      const e = sp.errand, side = sp.face < 0 ? -1 : 1;
      const lift = e.stage === 'file' && e.kind !== 'ask' ? 12 : 0;
      const px0 = side > 0 ? x + 4 : x - 8;
      const n = Math.min(3, e.items.length);
      for (let k = 0; k < n; k++) { R(px0, y - 10 - lift - k, 5, 6, k % 2 ? '#efe2c4' : '#fff7e0'); }
      R(px0, y - 10 - lift - (n - 1), 5, 1, e.items[0].color);
      E(px0 - 1, y - 11 - lift - n, 7, 8, e.kind === 'note' || e.kind === 'ask' ? e.items[0].color : '#ffe9a8', 0.4);
      E(px0, y - 10 - lift - (n - 1), 5, 6, '#fff3c4', 0.8);
    }
    // a handheld screen when away from the desk and busy
    if (arms === 'tablet' && !sp.errand) {
      const tx = x + (sp.face < 0 ? -9 : 3);
      const ty = y - 12 + bob;
      R(tx, ty, 6, 8, '#14161a'); R(tx, ty, 6, 1, '#2a2e36');
      R(tx + 1, ty + 1, 4, 6, tint(col, -0.88));
      drawContent(eg, tx + 1, ty + 1, 4, 6, act.phase, { color: col, t: T0, seed: sp.seed + 3, power: Math.min(1.1, 0.4 + sp.lightPower * 0.7), score: null, marks: null });
      R(tx, ty + 6, 1, 2, C.skin); R(tx + 5, ty + 6, 1, 2, C.skin);
    }
  }

  // ---- papers in flight, wait lines ----
  function flightPos(f, now) {
    const e = Math.min(1, Math.max(0, (now - f.t0) / f.dur));
    const k = e * e * (3 - 2 * e);
    return { e, x: f.from.x + (f.to.x - f.from.x) * k, y: f.from.y + (f.to.y - f.from.y) * k - Math.sin(Math.PI * e) * f.arc };
  }
  function drawPushups(sp, a, now) {
    const x = Math.round(sp.x), y = Math.round(sp.y);
    const T0 = tAnim(now);
    const up = Math.floor(T0 / 520) % 2;
    const d = sp.face < 0 ? -1 : 1;
    const X = (dx, w) => (d > 0 ? x + dx : x - dx - w + 1);
    const col = a.color, dark = shade(col, -0.45);
    R(x - 10, y - 1, 20, 2, 'rgba(0,0,0,0.28)');
    const by = y - 5 - up * 2;
    R(X(-8, 4), y - 2, 4, 2, '#222a38');                 // feet on the floor
    R(X(-7, 9), by - 1, 9, 5, '#1a1410');               // outline
    R(X(-6, 8), by, 8, 3, col); R(X(-6, 8), by + 2, 8, 1, dark);
    R(X(-8, 3), by + (up ? 1 : 2), 3, 2, '#222a38');
    R(X(2, 5), by - 2, 5, 5, '#1a1410'); R(X(3, 4), by - 1, 4, 4, C.skin);
    R(X(3, 4), by - 1, 4, 1, '#2a2320'); R(X(6, 1), by + 1, 1, 1, C.ink);
    R(X(0, 2), by + 3, 2, y - by - 3, C.skin);          // straight arm to the floor
  }

  function drawFlights(now) {
    for (const q of planes) {
      const k = (now - q.t0) / q.dur;
      const px0 = q.x + q.dir * (k * 46), py0 = q.y - Math.sin(Math.min(1, k * 1.2) * Math.PI) * 9 + k * k * 22;
      R(px0, py0, 4, 1, '#ffffff'); R(px0 + (q.dir > 0 ? 3 : 0), py0 - 1, 1, 1, '#ffffff'); R(px0 + 1, py0 + 1, 2, 1, '#c8ccd2');
      E(px0, py0, 4, 1, '#ffffff', 0.4);
    }
    for (const f of flights) {
      const p = flightPos(f, now);
      for (let s = 3; s >= 1; s--) {
        const q = flightPos({ ...f }, now - s * 38);
        if (q.e > 0) E(q.x - 1, q.y - 1, 2, 2, f.color, 0.5 - s * 0.12);
      }
      const w = f.kind === 'note' ? 3 : 5, h = f.kind === 'note' ? 4 : 6;
      R(p.x - 1, p.y - 2, w, h, '#fff7e0'); R(p.x - 1, p.y - 2, w, 1, f.color);
      E(p.x - 2, p.y - 3, w + 2, h + 2, f.color, 0.55);
      E(p.x - 1, p.y - 2, w, h, '#fff3c4', 1);
    }
    for (const c of couriers) {
      const p = flightPos(c, now);
      for (let s = 3; s >= 1; s--) { const q = flightPos(c, now - s * 45); if (q.e > 0) E(q.x - 1, q.y - 1, 2, 2, c.color, 0.5 - s * 0.12); }
      R(p.x - 1, p.y - 2, 4, 3, '#fff7e0'); R(p.x - 1, p.y - 2, 4, 1, c.color);
      E(p.x - 2, p.y - 3, 6, 5, c.color, 0.5); E(p.x - 1, p.y - 2, 4, 3, '#fff3c4', 0.9);
    }
    for (const q of pops) {
      const k = (now - q.t0) / 420;
      const r = 2 + Math.round(k * 5);
      eg.globalAlpha = 1 - k;
      eg.fillStyle = q.color;
      for (const [ax, ay] of [[-r, 0], [r, 0], [0, -r], [0, r], [-r + 1, -r + 1], [r - 1, -r + 1], [-r + 1, r - 1], [r - 1, r - 1]]) eg.fillRect(Math.round(q.x + ax), Math.round(q.y + ay), 1, 1);
      eg.globalAlpha = 1;
    }
  }
  function drawLinks(state, now) {
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      if (!sp || sp.moving || !sp.act || sp.act.phase !== 'waiting' || !sp.waitTo) continue;
      const tsp = sprites.get(sp.waitTo);
      const ta = agentOfId(state, sp.waitTo);
      if (!tsp || !ta) continue;
      const x0 = sp.x, y0 = sp.y - 16, x1 = tsp.x, y1 = tsp.y - 16;
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len < 6) continue;
      const march = reduceMotion ? 0 : (now / 70) % 5;
      for (let d = 6 + march; d < len - 5; d += 5) {
        const f = d / len;
        E(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, 1, 1, f < 0.5 ? a.color : ta.color, 0.8);
      }
    }
  }

  // ---- the lights: every agent has a screen, a desk lamp and a personal glow ----
  const LP = new Float32Array(MAX_LIGHTS * 4);
  const LC = new Float32Array(MAX_LIGHTS * 3);
  let nLights = 0;
  function addLight(x, y, r, I, c) {
    if (nLights >= MAX_LIGHTS || I <= 0.001) return;
    LP[nLights * 4] = x + rx; LP[nLights * 4 + 1] = y + ry; LP[nLights * 4 + 2] = r; LP[nLights * 4 + 3] = I;
    LC[nLights * 3] = c[0]; LC[nLights * 3 + 1] = c[1]; LC[nLights * 3 + 2] = c[2];
    nLights++;
  }
  const WARM = [1.0, 0.76, 0.46];
  function buildParams(state, now, sky) {
    nLights = 0;
    const n = state.agents.length;
    const night = sky.night;
    for (let i = 0; i < Math.min(8, n); i++) {
      const a = state.agents[i];
      const sp = sprites.get(a.id);
      const dx = deskX(i, n);
      const here = !!(sp && sp.atDesk);
      const p = sp ? sp.lightPower : 0.2;
      const c = rgbOf(a.color);
      addLight(dx - 8, 160, 62, 0.16 + 1.0 * (here ? p : 0.12), c);
      const lp = here ? 0.25 + 0.75 * p : 0.16;
      addLight(dx + 14, 165, 40, 0.75 * lp, [WARM[0] * 0.7 + c[0] * 0.3, WARM[1] * 0.7 + c[1] * 0.3, WARM[2] * 0.7 + c[2] * 0.3]);
      if (sp) addLight(sp.x, sp.y - 8, 24, 0.12 + 0.34 * p, c);
    }
    {
      const l = lampLevel(now);
      addLight(8, 114, 46, (0.14 + 0.5 * night) * (0.5 + l), [1.0, 0.74, 0.42]);
      if (hv && hv.count > 0) addLight(19, 116, 18, 0.28, [1.0, 0.8, 0.45]);
      for (const c of couriers.slice(0, 2)) { const q = flightPos(c, now); addLight(q.x, q.y, 18, 0.5, [1.0, 0.85, 0.55]); }
    }
    addLight(93, 26, 95, 0.3 + 0.65 * night, WARM);
    addLight(41, 36, 36, 0.22 + 0.3 * night, [0.95, 0.38, 0.7]);
    addLight(172, 30, 70, 0.1 + 0.2 * night, [1.0, 0.85, 0.6]);
    addLight(284, 28, 46, 0.08 + 0.3 * night, [1.0, 0.8, 0.5]);
    for (const f of flights.slice(0, 3)) { const q = flightPos(f, now); addLight(q.x, q.y, 20, 0.6, [1.0, 0.9, 0.62]); }
    let amb = sky.amb.slice();
    if (lightScheme) amb = amb.map((v) => v + (1 - v) * 0.075 * (0.4 + night));
    return {
      amb, sun: sky.sun, sunI: sky.sunI, slope: sky.slope, len: sky.len, night,
      bloom: (0.3 + 1.0 * night) * (lightScheme ? 0.85 : 1),
      offX: rx, offY: ry,
      lampK: 0.5 + 0.5 * night,
      count: nLights, lp: LP, lc: LC,
    };
  }

  function composeFallback(sky) {
    const c = octx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#14161c';
    c.fillRect(0, 0, ow, oh);
    c.imageSmoothingEnabled = false;
    const vw = WW * S, vh = WH * S;
    c.drawImage(scene, wox, woy, vw, vh);
    c.globalCompositeOperation = 'multiply';
    const m = sky.amb.map((v) => Math.round(255 * Math.min(1, 0.5 + v * 0.58)));
    c.fillStyle = `rgb(${m[0]},${m[1]},${m[2]})`;
    c.fillRect(wox, woy, vw, vh);
    c.globalCompositeOperation = 'lighter';
    c.drawImage(emis, wox, woy, vw, vh);
    c.globalCompositeOperation = 'source-over';
  }

  // ---- the overlay: text and cards, device resolution, after the light pass ----
  const PX = (c, x, y, w, h, col) => { c.fillStyle = col; c.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
  function label(cx, y, text, color, bgA = 0.6) {
    const u = U;
    const t = asciify(text);
    const w = textW(t) * u + 4 * u, h = 9 * u;
    const x = Math.round(wx(cx) - w / 2), yy = Math.round(wy(y));
    PX(octx, x, yy, w, h, `rgba(10,12,20,${bgA})`);
    drawText(octx, t, x + 2 * u, yy + 2 * u, u, color);
    return { x, y: yy, w, h };
  }

  function drawerLabel(state) {
    const u = U;
    let kp = 0, wk = 0, rj = 0, pd = 0;
    state.noteOrder.forEach((id, k) => {
      if (hiddenNotes.has(k)) return;
      const nn = state.notes[id];
      const v = nn ? nn.verdict : null;
      if (v === 'keep') kp++; else if (v === 'weak') wk++; else if (v === 'reject') rj++; else pd++;
    });
    const total = kp + wk + rj + pd;
    const title = asciify('DRAWER ' + total);
    const parts = [[kp, VERD.keep], [wk, VERD.weak], [rj, VERD.reject], [pd, '#efe2c4']];
    let w2 = 0;
    for (const [v] of parts) w2 += 3 * u + textW(String(v)) * u + 2 * u;
    const w = Math.max(textW(title) * u, w2) + 4 * u, h = 17 * u;
    const x = Math.round(wx(284) - w / 2), yy = Math.round(wy(54.5));
    PX(octx, x, yy, w, h, 'rgba(10,12,20,0.68)');
    drawText(octx, title, x + 2 * u, yy + 2 * u, u, '#f6e3c8');
    let cx = x + 2 * u;
    for (const [v, col] of parts) {
      PX(octx, cx, yy + 10 * u, 2 * u, 5 * u, col);
      cx += 3 * u;
      cx += drawText(octx, String(v), cx, yy + 10 * u, u, '#c9d1d9') + 3 * u;
    }
    return { x, y: yy, w, h };
  }

  const rectsHit = (a, b, gap) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

  function resultLine(state, a, act) {
    const t = act.totals || {};
    let notes = 0, reviewed = 0;
    for (const id of state.noteOrder) { const nn = state.notes[id]; if (!nn) continue; if (nn.by === a.id) notes++; if (nn.verdict) reviewed++; }
    if (a.role === 'scout') return (Math.max(t.notes || 0, notes)) + ' notes';
    if (a.role === 'skeptic') return (Math.max(t.reviewed || 0, reviewed)) + ' reviewed';
    if (a.role === 'editor') return (Math.max(t.sections || 0, sections.length)) + ' sections';
    if (a.role === 'judge') return state.score != null ? state.score + '/10' : 'done';
    if (a.role === 'reader') return state.review ? state.review.terms.length + ' terms' : 'done';
    return 'done';
  }

  const HUMAN_A = () => ({ id: 'human', name: hv ? hv.name : 'YOU', color: AMBER, role: 'you' });
  function layoutPlates(state, props) {
    const u = U;
    const placed = props.slice();
    // never cover anybody's head or body, nor the lettering on the rug
    for (const sp of sprites.values()) placed.push({ x: wx(sp.x - 7), y: wy(sp.y - 15), w: 14 * S, h: 17 * S });
    placed.push({ x: wx(140), y: wy(125), w: 38 * S, h: 18 * S });
    const out = new Map();
    const fin = state.status === 'finished';
    const maxDev = Math.min(74 * S, ow * 0.38);
    const maxFont = Math.max(8, Math.floor((maxDev - 5 * u) / u));
    const list = state.agents.map((a) => ({ a, sp: sprites.get(a.id) })).filter((o) => o.sp).sort((p, q) => q.sp.y - p.sp.y || p.sp.x - q.sp.x);
    if (hv) list.push({ a: HUMAN_A(), sp: { x: 17, y: 114, act: { phase: hv.open > 0 || hv.reading ? 'writing' : 'idle' }, idle: null } });
    for (const { a, sp } of list) {
      const act = sp.act || { phase: 'idle', label: '', detail: '' };
      const name = clipText(asciify(a.id === 'human' ? hv.name : a.name), a.id === 'human' ? 110 : maxFont);
      const line = clipText(asciify(a.id === 'human' ? humLine(hv) : fin ? resultLine(state, a, act) : sp.readUntil > performance.now() ? 'reading your note' : sp.idle ? IDLE_LABEL[sp.idle.kind] : plateText(act)), a.id === 'human' ? 110 : maxFont);
      const w = Math.round(Math.max(textW(name), textW(line)) * u + 5 * u);
      const h = 13 * u;
      const cx = wx(sp.x);
      const below = (sp.y - 17) * S - h < 47 * S;
      const baseTop = below ? wy(sp.y + 3) : wy(sp.y - 17) - h;
      let best = null;
      const maxTier = below ? 1 : 3;
      const cand = [[0, 0], [1, 0], [0, 0.3], [0, -0.3], [1, 0.3], [1, -0.3], [2, 0], [0, 0.6], [0, -0.6], [2, 0.3], [2, -0.3], [3, 0], [1, 0.6], [1, -0.6], [0, 1.1], [0, -1.1]];
      for (const [tier, k] of cand) {
        if (tier > maxTier) continue;
        let x = Math.round(cx - w / 2 + k * w);
        x = Math.max(2, Math.min(ow - w - 2, x));
        x = ox + Math.round((x - ox) / S) * S;
        let yy = Math.round(baseTop + (below ? 1 : -1) * tier * (h + u));
        yy = Math.max(2, Math.min(oh - h - 2, yy));
        yy = oy + Math.round((yy - oy) / S) * S;
        const r = { x, y: yy, w, h };
        if (!placed.some((q) => rectsHit(r, q, u))) { best = r; break; }
      }
      if (!best) best = { x: Math.max(2, Math.min(ow - w - 2, Math.round(cx - w / 2))), y: Math.max(2, Math.round(baseTop)), w, h };
      placed.push(best);
      out.set(a.id, { rect: best, name, line, below, anchor: { x: cx, y: below ? wy(sp.y) : wy(sp.y - 16) } });
    }
    return out;
  }

  function paintPlate(a, sp, P, strong) {
    const u = U;
    const { x, y, w, h } = P.rect;
    const ax = P.anchor.x, ay = P.anchor.y;
    const gapY = P.below ? y - ay : ay - (y + h);
    if (gapY > 3 * u || ax < x - u || ax > x + w + u) {
      // a dotted leader from the plate to the agent it belongs to
      const sx = Math.min(Math.max(ax, x + u), x + w - u);
      const sy = P.below ? y : y + h;
      const dist = Math.hypot(ax - sx, ay - sy);
      const steps = Math.floor(dist / (2 * u));
      octx.globalAlpha = 0.8;
      octx.fillStyle = a.color;
      for (let i = 1; i < steps; i += 2) octx.fillRect(Math.round(sx + ((ax - sx) * i) / steps), Math.round(sy + ((ay - sy) * i) / steps), u, u);
      octx.globalAlpha = 1;
    }
    PX(octx, x, y, w, h, 'rgba(9,11,18,0.88)');
    PX(octx, x, y, u, h, a.color);
    if (strong) { PX(octx, x, y, w, Math.max(1, Math.round(u / 2)), a.color); PX(octx, x, y + h - Math.max(1, Math.round(u / 2)), w, Math.max(1, Math.round(u / 2)), a.color); }
    drawText(octx, P.name, x + 3 * u, y + 2 * u, u, tint(a.color, 0.28));
    const busy = sp.act && isBusy(sp.act.phase) && !sp.idle;
    drawText(octx, P.line, x + 3 * u, y + 8 * u, u, busy ? '#e6edf3' : '#9aa4b0');
  }

  function drawHoverCard(state, now, P) {
    const a = agentOfId(state, hover);
    const sp = a && sprites.get(hover);
    if (!sp) return;
    const u = U;
    const act = sp.act || { phase: 'idle', label: '', detail: '', totals: {} };
    const since = act.since != null ? act.since : sp.sinceLocal;
    const el = fmtElapsed(since != null ? Date.now() - since : null);
    const lines = [
      [asciify(a.name + '  ' + a.role), tint(a.color, 0.28)],
      [asciify(act.phase + (el ? '  ' + el : '')), '#ffffff'],
    ];
    const what = asciify(sp.idle ? IDLE_LABEL[sp.idle.kind] : plateText(act));
    if (what && what.toLowerCase() !== act.phase) lines.push([clipText(what, 150), '#c9d1d9']);
    if (sp.waitTo && !sp.idle && act.phase === 'waiting') {
      const t = agentOfId(state, sp.waitTo);
      if (t && !what.includes(asciify(t.name))) lines.push([asciify('waiting for ' + t.name), tint(t.color, 0.2)]);
    }
    const tl = asciify(totalsLine(a.role, act.totals || {}));
    if (tl) lines.push([clipText(tl, 150), '#8b949e']);
    let wf = 0;
    for (const [t] of lines) wf = Math.max(wf, textW(t));
    const w = wf * u + 6 * u, h = lines.length * 7 * u + 3 * u;
    const pr = P && P.get(hover);
    let x = Math.round(wx(sp.x) + 9 * S);
    if (x + w > ow - 2) x = Math.round(wx(sp.x) - 9 * S - w);
    x = Math.max(2, Math.min(ow - w - 2, x));
    let y = Math.round(wy(sp.y - 8) - h / 2);
    y = Math.max(2, Math.min(oh - h - 2, y));
    PX(octx, x - u, y - u, w + 2 * u, h + 2 * u, a.color);
    PX(octx, x, y, w, h, 'rgba(9,11,18,0.96)');
    lines.forEach(([t, c], i) => drawText(octx, t, x + 3 * u, y + 2 * u + i * 7 * u, u, c));
  }

  function drawBubble(sp, a, b, alpha, topLimit) {
    octx.globalAlpha = alpha;
    const size = fs(3.9, 10);
    octx.font = `${size}px ${FONT}`;
    octx.textAlign = 'left';
    octx.textBaseline = 'top';
    const lines = wrap(b.text, 118 * S);
    const lh = Math.round(size * 1.25);
    const padX = px(2.2);
    const padY = px(1.8);
    const tw = Math.max(...lines.map((l) => octx.measureText(l).width));
    const bw = tw + padX * 2;
    const bh = lines.length * lh + padY * 2;
    const cx = wx(sp.x);
    const bx = Math.min(Math.max(cx - bw / 2, 2), ow - bw - 2);
    let by = topLimit - bh - px(2);
    by = Math.max(by, oy + 2);
    octx.fillStyle = '#f0f6fc';
    rrect(bx, by, bw, bh, px(2));
    octx.fill();
    octx.strokeStyle = a.color;
    octx.lineWidth = Math.max(1, Math.round(S * 0.7));
    octx.stroke();
    const tx = Math.min(Math.max(cx, bx + px(4)), bx + bw - px(4));
    octx.fillStyle = '#f0f6fc';
    octx.beginPath();
    octx.moveTo(tx - px(1.6), by + bh - 1);
    octx.lineTo(tx + px(1.6), by + bh - 1);
    octx.lineTo(tx, by + bh + px(2));
    octx.closePath();
    octx.fill();
    octx.fillStyle = C.ink;
    lines.forEach((l, i) => octx.fillText(l, bx + padX, by + padY + i * lh));
    octx.globalAlpha = 1;
  }

  let plateRects = null;
  function paintOverlay(state, now) {
    const c = octx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.imageSmoothingEnabled = false;
    const u = U;
    // floor signs
    // things next to heads that plates must avoid: the signs, the judge's score card, the "..." bubble
    const props = [];
    props.push(label(41, 52, 'INTERNET', '#8fdcff'));
    props.push(label(160, 111, 'TABLE', '#f6e3c8'));
    props.push(drawerLabel(state));
    if (hv && hv.count > 0) props.push(label(19, 106, String(hv.count), AMBER, 0.85));
    const head = [];
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      if (!sp || sp.moving || !sp.act) continue;
      if (sp.act.phase === 'judging') {
        const r = { x: Math.round(wx(sp.x + 5)), y: Math.round(wy(sp.y - 31)), w: Math.round(11 * S), h: Math.round(11 * S) };
        props.push(r);
        head.push({ kind: 'card', a, sp, r });
      } else if (sp.idle && sp.idle.arrived && (sp.idle.kind === 'doze' || sp.idle.kind === 'chat')) {
        const r = { x: Math.round(wx(sp.x + 6)), y: Math.round(wy(sp.y - 24)), w: Math.round(8 * S), h: Math.round(8 * S) };
        props.push(r);
        head.push({ kind: 'tick', a, sp, r });
      }
    }
    const plates = layoutPlates(state, props);
    plateRects = plates;
    for (const a of state.agents) {
      const P = plates.get(a.id);
      const sp = sprites.get(a.id);
      if (!P || !sp) continue;
      paintPlate(a, sp, P, filter === a.id || hover === a.id);
    }
    for (const p of head) {
      const { r, a, sp } = p;
      if (p.kind === 'card') {
        const bobS = reduceMotion ? 0 : Math.floor(now / 420) % 2 ? S : 0;
        const y = r.y - bobS;
        PX(c, r.x, y, r.w, r.h, '#1a1410');
        PX(c, r.x + S, y + S, r.w - 2 * S, r.h - 2 * S, '#f5f2ea');
        const done = verdict && !verdict.stale && verdict.score != null;
        const txt = done ? String(verdict.score) : '?';
        const tw = textW(txt) * S;
        drawText(c, txt, r.x + Math.round((r.w - tw) / 2), y + Math.round((r.h - 5 * S) / 2), S, done ? '#6e3fc2' : '#8b7fb0');
        // little hand
        PX(c, r.x - S, r.y + r.h - S, 2 * S, 2 * S, C.skin);
      } else if (p.kind === 'tick') {
        const doze = sp.idle.kind === 'doze';
        const slot = Math.floor(now / 1700);
        const speaking = doze || slot % 2 === sp.seed % 2;
        if (speaking) {
          const rise = doze ? Math.floor(((now / 700) % 3)) : 0;
          const txt = doze ? ['Z', 'ZZ', 'ZZZ'][rise] : ['!', '?', '...'][(slot >> 1) % 3];
          const tw = textW(txt) * S;
          PX(c, r.x, r.y - (doze ? rise * S : 0), Math.max(r.w, tw + 2 * S), r.h - 2 * S, 'rgba(9,11,18,0.9)');
          PX(c, r.x, r.y - (doze ? rise * S : 0), Math.max(r.w, tw + 2 * S), S, a.color);
          drawText(c, txt, r.x + S, r.y + S - (doze ? rise * S : 0) + S, S, '#e6edf3');
        }
      }
    }
    // the connection to whoever an agent waits for: only while it is hovered
    if (hover) {
      const hs = sprites.get(hover), ha = agentOfId(state, hover);
      const ts = hs && hs.waitTo && sprites.get(hs.waitTo);
      if (ts && ha) {
        const x0 = wx(hs.x), y0 = wy(hs.y - 16), x1 = wx(ts.x), y1 = wy(ts.y - 16);
        const n = Math.floor(Math.hypot(x1 - x0, y1 - y0) / (2 * u));
        c.fillStyle = ha.color;
        for (let i = 1; i < n; i += 2) c.fillRect(Math.round((x0 + ((x1 - x0) * i) / n) / u) * u, Math.round((y0 + ((y1 - y0) * i) / n) / u) * u, u, u);
      }
    }
    // speech bubbles above the plates
    for (const a of state.agents) {
      const b = bubbles.get(a.id);
      const sp = sprites.get(a.id);
      if (!b || !sp) continue;
      const age = now - b.born;
      if (age > b.life) { bubbles.delete(a.id); continue; }
      const P = plates.get(a.id);
      const top = P && !P.below ? P.rect.y : wy(sp.y - 17);
      drawBubble(sp, a, b, Math.min(1, (b.life - age) / 700), top - 2);
    }
    // floating words
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i];
      const k = (now - f.born) / 1800;
      if (k >= 1) { floats.splice(i, 1); continue; }
      const t = asciify(f.text);
      const w = textW(t) * u;
      c.globalAlpha = 1 - k * k;
      PX(c, wx(f.x) - w / 2 - u, wy(f.y - (reduceMotion ? 0 : k * 12)) - u, w + 2 * u, 7 * u, 'rgba(9,11,18,0.7)');
      drawText(c, t, Math.round(wx(f.x) - w / 2), Math.round(wy(f.y - (reduceMotion ? 0 : k * 12))), u, f.color);
      c.globalAlpha = 1;
    }
    { const P = plates.get('human'); if (P) paintPlate(HUMAN_A(), { act: { phase: hv.open > 0 || hv.reading ? 'writing' : 'idle' }, idle: null }, P, hover === 'human' || hv.open > 0); }
    if (hover === 'human') drawHumanCard(state, now);
    else if (hover) drawHoverCard(state, now, plates);
  }
  function drawHumanCard(state, now) {
    const u = U, v = hv;
    if (!v) return;
    const lines = [[asciify(v.name.toLowerCase() === 'you' ? 'YOUR DESK' : v.name + '  your desk'), tint(AMBER, 0.2)]];
    if (v.reading) lines.push(['reading your note', '#ffffff']);
    if (v.open) {
      lines.push([v.open + (v.open === 1 ? ' question for you' : ' questions for you'), '#ffffff']);
      for (const q of v.openQs.slice(0, 3)) lines.push([clipText(asciify((q.by ? ((agentOfId(state, q.by) || {}).name || q.by) + ': ' : '') + String(q.question || '')), 150), '#c9d1d9']);
      if (v.openQs.length > 3) lines.push(['+' + (v.openQs.length - 3) + ' more', '#8b949e']);
    }
    if (v.queued) lines.push([v.queued + (v.queued === 1 ? ' note queued for the editor' : ' notes queued for the editor'), '#c9d1d9']);
    if (v.wait) lines.push(['team waits ' + fmtMs(v.wait.rem), tint(AMBER, 0.2)]);
    if (lines.length === 1) lines.push(['nothing needs you right now', '#8b949e']);
    for (const l of lines) l[0] = asciify(l[0]);
    let wf = 0;
    for (const [t] of lines) wf = Math.max(wf, textW(t));
    const w = wf * u + 6 * u, h = lines.length * 7 * u + 3 * u;
    let x = Math.round(wx(38)), y = Math.round(wy(112));
    x = Math.max(2, Math.min(ow - w - 2, x)); y = Math.max(2, Math.min(oh - h - 2, y));
    PX(octx, x - u, y - u, w + 2 * u, h + 2 * u, AMBER);
    PX(octx, x, y, w, h, 'rgba(9,11,18,0.96)');
    lines.forEach(([t, c], i) => drawText(octx, t, x + 3 * u, y + 2 * u + i * 7 * u, u, c));
  }

  // ---- update + frame ----
  const POWER = { idle: 0.28, done: 0.3, waiting: 0.55, planning: 0.8, searching: 0.88, reading: 0.8, writing: 0.92, reviewing: 0.86, judging: 0.86 };
  let anyMoving = false;
  let settling = false;

  // ---- little lives: what an agent does after waiting for a while ----
  const IDLE_LABEL = { snake: 'playing snake', pong: 'playing pong', blocks: 'falling blocks', pushups: 'push-ups', stretch: 'stretching', coffee: 'coffee', plant: 'watering a plant', books: 'browsing books', chat: 'chatting', plane: 'paper plane', doze: 'dozing', glance: 'a look at your desk' };
  const IDLE_KIND = { snake: 'game', pong: 'game', blocks: 'game', pushups: 'pushups', stretch: 'stretch', coffee: 'coffee', plant: 'plant', books: 'reach', chat: 'chat', plane: 'plane', doze: 'doze', glance: 'idle' };
  const IDLE_AWAY = new Set(['pushups', 'stretch', 'coffee', 'plant', 'books', 'chat', 'glance']);
  const IDLE_DESK = ['snake', 'pong', 'blocks', 'plane', 'doze'];
  const IDLE_AWAY_LIST = ['pushups', 'stretch', 'coffee', 'plant', 'books', 'chat'];
  const IDLE_DUR = { snake: [14, 26], pong: [14, 24], blocks: [14, 26], pushups: [9, 14], stretch: [7, 10], coffee: [14, 20], plant: [11, 15], books: [14, 20], chat: [20, 30], plane: [13, 14], doze: [18, 30], glance: [4, 7] };
  const planes = [];
  // ---- the human: a seventh place in the room ----
  const AMBER = '#ffc46b';
  const HUM_DROP = { x: 37, y: 130 }, HUM_BIN = { x: 6, y: 138 };
  const hiddenAsks = new Set();      // question papers still in somebody's hands
  const couriers = [];               // papers sliding between desks
  const deskPapers = new Map();      // agent id -> [{ color, until, tag }] small stacks on a desk
  const timeline = [];               // { at, fn } things that happen after a pause
  const humIn = { readUntil: 0, suppressUntil: 0, reader: null };
  const debugHum = { on: false, h: null };
  let humWait = null;
  let hv = null;
  let askSeq = 0;
  const rnd = (sp) => { sp.rc = (sp.rc || 0) + 1; return hash(sp.seed * 131 + sp.rc * 17 + 3); };

  function idlePos(state, a, kind, sp) {
    const i = state.agents.indexOf(a), n = state.agents.length, dx = deskX(i < 0 ? 0 : i, n);
    switch (kind) {
      case 'pushups': return { x: dx + 4, y: 189 };
      case 'stretch': return { x: dx + 14, y: 187 };
      case 'coffee': return { x: 228, y: 73 };
      case 'plant': return sp.seed % 2 ? { x: 72, y: 131 } : { x: 258, y: 107 };
      case 'books': return { x: 268, y: 62 };
      case 'glance': return { x: 38, y: 128 };
      default: return null;
    }
  }
  function startIdle(state, a, sp, kind, forced, partner) {
    sp.idle = { kind, forced: !!forced, pos: idlePos(state, a, kind, sp), arrived: false, until: Infinity, t0: 0, partner: partner || null, thrown: false };
    if (kind === 'chat') sp.idle.pos = partner ? { x: 146, y: 92 } : { x: 174, y: 92 };
  }
  function endIdle(sp, now) {
    sp.idle = null;
    sp.nextIdle = now + 35000 + rnd(sp) * 55000;
  }
  function idleTick(state, now) {
    const running = state.status === 'running';
    let away = 0;
    for (const sp of sprites.values()) if (sp.idle && IDLE_AWAY.has(sp.idle.kind)) away++;
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      if (!sp || !sp.act) continue;
      if (sp.idle) {
        const I = sp.idle;
        const busy = isBusy(sp.act.phase);
        const partnerGone = I.partner && !(sprites.get(I.partner) && sprites.get(I.partner).idle);
        if (reduceMotion || sp.errand || (!I.forced && (!running || busy)) || partnerGone) { sp.idle = null; sp.brisk = true; sp.nextIdle = now + 20000; continue; }
        if (!I.arrived) {
          const ok = I.pos ? !sp.moving && Math.hypot(sp.x - I.pos.x, sp.y - I.pos.y) < 1 : sp.atDesk;
          if (ok) {
            I.arrived = true; I.t0 = now;
            const d = IDLE_DUR[I.kind] || [10, 15];
            I.until = now + (d[0] + rnd(sp) * (d[1] - d[0])) * 1000;
          }
        } else if (now > I.until) { if (I.forced && !running) { I.until = now + 8000; } else endIdle(sp, now); }
        continue;
      }
      if (!running || reduceMotion || sp.errand || sp.moving) continue;
      const ph = sp.act.phase;
      if (ph !== 'waiting' && ph !== 'idle') continue;
      const since = sp.act.since != null ? sp.act.since : sp.sinceLocal;
      if (Date.now() - since < 20000 + ((sp.seed * 3700) % 20000)) continue;
      if (sp.nextIdle == null) sp.nextIdle = now + rnd(sp) * 15000;
      if (now < sp.nextIdle) continue;
      if (!sp.atDesk) continue;
      const r = rnd(sp);
      if (r < 0.45 && away < 2) {
        let kind = IDLE_AWAY_LIST[Math.floor(rnd(sp) * IDLE_AWAY_LIST.length)];
        if (hv && hv.open > 0 && rnd(sp) < 0.3) kind = 'glance';
        if (kind === 'chat') {
          const other = state.agents.find((o) => { const q = sprites.get(o.id); return o.id !== a.id && q && !q.idle && !q.errand && q.atDesk && q.act && (q.act.phase === 'waiting' || q.act.phase === 'idle'); });
          if (other && away === 0) {
            startIdle(state, a, sp, 'chat', false, other.id);
            startIdle(state, other, sprites.get(other.id), 'chat', false, a.id);
            sprites.get(other.id).idle.partner = a.id; sp.idle.partner = other.id;
            away += 2;
            continue;
          }
          kind = 'coffee';
        }
        startIdle(state, a, sp, kind, false);
        away++;
      } else {
        startIdle(state, a, sp, IDLE_DESK[Math.floor(rnd(sp) * IDLE_DESK.length)], false);
      }
    }
  }

  function startErrand(who, kind, idx, color) {
    const sp = sprites.get(who);
    if (!sp || reduceMotion) return false;
    let e = sp.errand;
    if (e && e.kind !== kind) return false;
    if (!e) {
      sp.idle = null;
      e = sp.errand = { kind, items: [], stage: 'to', dest: kind === 'ask' ? HUM_DROP : kind === 'note' ? { x: 290, y: 62 } : { x: 172, y: 66 }, t: 0, born: performance.now() };
    } else if (e.stage === 'back') { e.stage = 'to'; e.born = performance.now(); }
    e.items.push({ idx, color });
    if (e.stage === 'file') e.t = performance.now();
    (kind === 'ask' ? hiddenAsks : kind === 'note' ? hiddenNotes : hiddenPages).add(idx);
    return true;
  }
  function finishErrand(e, state, now) {
    const set = e.kind === 'ask' ? hiddenAsks : e.kind === 'note' ? hiddenNotes : hiddenPages;
    for (const it of e.items) {
      set.delete(it.idx);
      if (e.kind === 'ask') pops.push({ x: 19, y: 117, t0: now, color: AMBER });
      else if (e.kind === 'note') pops.push({ x: spineX(it.idx, Math.min(60, state.noteOrder.length)) + 1, y: SHELF.y + 7, t0: now, color: it.color });
      else pops.push({ x: pageX(it.idx, sections.length) + 4, y: 33, t0: now, color: '#f5f2ea' });
    }
    e.items = [];
  }

  // ---- the human: state in, little physical consequences out ----
  const fmtMs = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  function computeHum(state) {
    const h = (debugHum.on ? debugHum.h : state.human) || {};
    const qs = Array.isArray(h.questions) ? h.questions.filter(Boolean) : [];
    const openQs = qs.filter((q) => q.status === 'open');
    const open = Number.isFinite(h.openCount) ? h.openCount : openQs.length;
    let hid = 0;
    for (const id of hiddenAsks) if (!qs.length || openQs.some((q) => String(q.id) === id)) hid++;
    const inputs = Array.isArray(h.inputs) ? h.inputs.filter(Boolean) : [];
    const queued = Number.isFinite(h.queuedCount) ? h.queuedCount : inputs.filter((i) => i.status === 'queued').length;
    let wait = null;
    const until = h.waiting && h.waiting.until ? Date.parse(h.waiting.until) : NaN;
    if (Number.isFinite(until) && until > Date.now()) {
      if (!humWait || humWait.until !== until) humWait = { until, start: Date.now() };
      wait = { rem: until - Date.now(), frac: Math.min(1, (until - Date.now()) / Math.max(1000, until - humWait.start)) };
    } else humWait = null;
    return { name: String(h.name || 'YOU'), open, openQs, count: Math.max(0, open - hid), queued, inputs, wait, reading: performance.now() < humIn.readUntil };
  }
  const humLine = (v) => v.reading ? 'READING YOUR NOTE' : v.open > 0 ? v.open + (v.open === 1 ? ' QUESTION' : ' QUESTIONS') + ' FOR YOU' : v.wait ? 'TEAM WAITS ' + fmtMs(v.wait.rem) : 'YOUR DESK';
  const editorOf = (state) => state.agents.find((a) => a.role === 'editor') || state.agents[state.agents.length - 1];
  const deskSpot = (state, a) => ({ x: deskX(Math.max(0, state.agents.indexOf(a)), state.agents.length) + 5, y: 161 });
  function sendCourier(from, to, color, now, then) {
    if (reduceMotion) { if (then) then(); return; }
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    couriers.push({ from, to, color, t0: now, dur: 900 + dist * 5, arc: 6 + dist * 0.1, then });
  }
  function humanLive(ev, state) {
    const now = performance.now();
    const d = ev.data || {};
    const t = String(ev.type).slice(6);
    const id = d.id != null ? String(d.id) : d.questionId != null ? String(d.questionId) : null;
    if (t === 'asked') {
      const by = agentOfId(state, ev.agent || d.by) || editorOf(state);
      if (by) startErrand(by.id, 'ask', id != null ? id : 'q' + (++askSeq), AMBER);
    } else if (t === 'skipped') {
      pops.push({ x: 19, y: 117, t0: now, color: '#8b949e' });
    } else if (t === 'answered' || t === 'commented' || t === 'context') {
      const ed = editorOf(state);
      if (!ed) return;
      pops.push({ x: 19, y: 117, t0: now, color: AMBER });
      sendCourier({ x: 19, y: 116 }, deskSpot(state, ed), AMBER, now, () => {
        const l = deskPapers.get(ed.id) || [];
        l.push({ color: AMBER, until: Infinity, tag: 'in' });
        deskPapers.set(ed.id, l);
        pops.push({ x: deskSpot(state, ed).x + 3, y: 160, t0: performance.now(), color: AMBER });
      });
    } else if (t === 'resolved') {
      const ed = editorOf(state);
      if (!ed) return;
      const l = (deskPapers.get(ed.id) || []).slice();
      for (let k = l.length - 1; k >= 0; k--) if (l[k].tag === 'in') { l.splice(k, 1); break; }
      if (l.length) deskPapers.set(ed.id, l); else deskPapers.delete(ed.id);
      humIn.readUntil = now + 4200;
      humIn.suppressUntil = now + 8000;
      humIn.reader = ed.id;
      let action = d.action;
      if (!action) { const h = (debugHum.on ? debugHum.h : state.human) || {}; const inp = (h.inputs || []).find((q) => q && String(q.id) === id); action = inp && inp.action; }
      action = String(action || '').toLowerCase();
      timeline.push({ at: now + 4200, fn: () => {
        const from = deskSpot(state, ed);
        if (action === 'verify' || action === 'question') {
          const scouts = state.agents.filter((a) => a.role === 'scout');
          const sc = scouts.length ? scouts[Math.floor(hash(askSeq++ + 5) * scouts.length)] : null;
          if (sc) sendCourier(from, deskSpot(state, sc), '#9be7a2', performance.now(), () => {
            const q = deskPapers.get(sc.id) || [];
            q.push({ color: '#9be7a2', until: performance.now() + 14000, tag: 'out' });
            deskPapers.set(sc.id, q);
            pops.push({ x: deskSpot(state, sc).x + 3, y: 160, t0: performance.now(), color: '#9be7a2' });
          });
        } else if (action === 'declined' || action === 'decline') {
          sendCourier(from, HUM_BIN, '#8b949e', performance.now(), () => pops.push({ x: HUM_BIN.x, y: HUM_BIN.y - 1, t0: performance.now(), color: '#8b949e' }));
        }
      } });
    }
  }
  function humanTick(state, now) {
    for (let i = couriers.length - 1; i >= 0; i--) {
      const c = couriers[i];
      if (now - c.t0 >= c.dur) { couriers.splice(i, 1); if (c.then) c.then(); }
    }
    for (let i = timeline.length - 1; i >= 0; i--) if (now >= timeline[i].at) { const f = timeline.splice(i, 1)[0]; f.fn(); }
    for (const [id, l] of deskPapers) { const k = l.filter((q) => q.until > now); if (k.length !== l.length) { if (k.length) deskPapers.set(id, k); else deskPapers.delete(id); } }
    hv = computeHum(state);
    // what the state says is waiting for the editor, when we have not seen it arrive
    const ed = editorOf(state);
    if (ed && !couriers.length && now > humIn.suppressUntil) {
      const l = deskPapers.get(ed.id) || [];
      const have = l.filter((q) => q.tag === 'in').length;
      if (have < hv.queued) { const rest = l.filter((q) => q.tag !== 'in'); for (let k = 0; k < Math.min(4, hv.queued); k++) rest.push({ color: AMBER, until: Infinity, tag: 'in' }); deskPapers.set(ed.id, rest); }
      else if (have > hv.queued) { const keep = l.filter((q) => q.tag !== 'in'); for (let k = 0; k < hv.queued; k++) keep.push({ color: AMBER, until: Infinity, tag: 'in' }); if (keep.length) deskPapers.set(ed.id, keep); else deskPapers.delete(ed.id); }
    }
    const rd = humIn.reader && sprites.get(humIn.reader);
    if (rd) rd.readUntil = humIn.readUntil;
  }

  function update(dt, state, now) {
    const targets = targetsFor(state);
    anyMoving = false;
    settling = false;
    const gens = debugGen !== undefined ? [].concat(debugGen || []) : state.generatingIds && state.generatingIds.length ? state.generatingIds : state.generating ? [state.generating] : [];
    state.agents.forEach((a, i) => {
      const tg = targets[a.id];
      if (!tg) return;
      let sp = sprites.get(a.id);
      if (!sp) {
        sp = { x: tg.x, y: tg.y, tx: tg.x, ty: tg.y, moving: false, frame: 0, ft: 0, face: 0, seed: i, power: 0.28, lightPower: 0.28, act: null, key: '', sinceLocal: Date.now(), atDesk: false, gen: false, idle: null, errand: null };
        sprites.set(a.id, sp);
      }
      const act = getActivity(state, a, debugAct);
      sp.act = act;
      const key = act.phase + '|' + act.label + '|' + act.detail;
      if (key !== sp.key) { sp.key = key; sp.sinceLocal = Date.now(); }
      // where to: errands first, then a little life, then the place the work says
      let gx = tg.x, gy = tg.y, speed = sp.brisk ? 70 : 46;
      const e = sp.errand;
      if (e && e.stage !== 'back') { gx = e.dest.x; gy = e.dest.y; speed = 64; }
      else if (sp.idle && sp.idle.pos && !e) { gx = sp.idle.pos.x; gy = sp.idle.pos.y; }
      sp.tx = gx;
      sp.ty = gy;
      if (snapNext.has(a.id) || reduceMotion) {
        sp.x = gx; sp.y = gy; sp.moving = false;
        snapNext.delete(a.id);
      }
      const dx = sp.tx - sp.x, dy = sp.ty - sp.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.5) {
        sp.x = sp.tx; sp.y = sp.ty; sp.moving = false; sp.frame = 0; sp.brisk = false;
      } else {
        const step = speed * dt;
        if (dist <= step) { sp.x = sp.tx; sp.y = sp.ty; } else { sp.x += (dx / dist) * step; sp.y += (dy / dist) * step; }
        sp.moving = true;
        anyMoving = true;
        if (Math.abs(dx) > 0.5) sp.face = dx > 0 ? 1 : -1;
        sp.ft += dt;
        if (sp.ft > 0.14) { sp.ft = 0; sp.frame ^= 1; }
      }
      if (e) {
        if (e.stage === 'to' && !sp.moving) { e.stage = 'file'; e.t = now; }
        else if (e.stage === 'file' && now - e.t > 700) { finishErrand(e, state, now); e.stage = 'back'; }
        else if (e.stage === 'back' && !sp.moving) sp.errand = null;
        else if (now - e.born > 60000) { finishErrand(e, state, now); sp.errand = null; }
      }
      const st = state.agentStates[a.id] || {};
      sp.atDesk = !sp.moving && !sp.errand && (st.place || 'desk:' + a.id) === 'desk:' + a.id && !(sp.idle && sp.idle.pos);
      sp.gen = gens.includes(a.id);
      sp.target = state.status === 'finished' ? 0.42 : POWER[act.phase] != null ? POWER[act.phase] : 0.3;
      if (reduceMotion) sp.power = sp.target;
      else {
        sp.power += (sp.target - sp.power) * Math.min(1, dt * 3);
        if (Math.abs(sp.power - sp.target) > 0.01) settling = true;
      }
      // the model is working for this agent: the light breathes
      let lp = sp.power;
      if (sp.gen) lp = reduceMotion ? Math.max(lp, 0.95) : Math.max(lp, 0.9) * (1 + 0.2 * Math.sin(now / 380)) + 0.05;
      sp.lightPower = lp;
      sp.waitTo = act.phase === 'waiting' ? waitTarget(state, a, act) : null;
      if (sp.idle && sp.idle.arrived && sp.idle.partner) {
        const q = sprites.get(sp.idle.partner);
        if (q) sp.face = q.x > sp.x ? 1 : -1;
      }
      if (sp.idle && sp.idle.arrived && sp.idle.kind === 'glance') sp.face = -1;
    });
    humanTick(state, now);
    idleTick(state, now);
    // paper planes in the air
    for (let i = planes.length - 1; i >= 0; i--) if (now - planes[i].t0 > planes[i].dur) planes.splice(i, 1);
    for (let i = pops.length - 1; i >= 0; i--) if (now - pops[i].t0 > 420) pops.splice(i, 1);
    for (const sp of sprites.values()) if (sp.idle && sp.idle.kind === 'plane' && sp.idle.arrived && !sp.idle.thrown && now - sp.idle.t0 > 6500) {
      sp.idle.thrown = true;
      const dir = sp.face < 0 ? -1 : 1;
      planes.push({ x: sp.x, y: sp.y - 12, dir, t0: now, dur: 1900 });
    }
  }

  function drawScene(state, now) {
    g = sg;
    sg.setTransform(1, 0, 0, 1, 0, 0);
    sg.imageSmoothingEnabled = false;
    sg.drawImage(bg, 0, 0);
    eg.setTransform(1, 0, 0, 1, 0, 0);
    eg.globalAlpha = 1;
    eg.fillStyle = '#000';
    eg.fillRect(0, 0, WW, WH);
    sg.setTransform(1, 0, 0, 1, rx, ry);
    eg.setTransform(1, 0, 0, 1, rx, ry);
    drawWallStuff(state, now);
    drawDesks(state, now);
    drawHumanDesk(now);
    drawTrays(state, now);
    const list = state.agents
      .map((a) => ({ a, sp: sprites.get(a.id) }))
      .filter((o) => o.sp)
      .sort((p, q) => p.sp.y - q.sp.y);
    for (const { a, sp } of list) drawCharacter(sp, a, state, now);
    drawFlights(now);
  }

  function present(state, now) {
    const sky = skyAt(hourNow());
    const params = buildParams(state, now, sky);
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, ow, oh);
    let ok = false;
    if (useGL()) {
      const vw = WW * S, vh = WH * S;
      ok = gl.render(scene, emis, params, { x: wox, y: oh - woy - vh, w: vw, h: vh, cw: ow, ch: oh });
    }
    if (!ok) composeFallback(sky);
    paintOverlay(state, now);
  }

  // one synchronous frame: first paint and resize never show an empty canvas
  function renderNow() {
    if (destroyed) return;
    try {
      const state = getState();
      const now = performance.now();
      update(0.016, state, now);
      drawScene(state, now);
      present(state, now);
    } catch (e) { console.warn('office: first frame failed', e); }
  }

  function isAnimating(state) {
    if (reduceMotion) return false;
    if (anyMoving || settling || flights.length || couriers.length || timeline.length || pops.length || bubbles.size || floats.length) return true;
    for (const sp of sprites.values()) {
      if (sp.gen) return true;
      const ph = sp.act && sp.act.phase;
      if (ph && (isBusy(ph) || ph === 'waiting')) return true;
    }
    return false;
  }

  const canRun = () => !destroyed && visible && !document.hidden;
  function schedule(delay) {
    if (timer != null) { clearTimeout(timer); timer = null; }
    if (raf != null) { cancelAnimationFrame(raf); raf = null; }
    if (!canRun()) return;
    timer = setTimeout(() => { timer = null; raf = requestAnimationFrame(frame); }, delay);
  }
  function wake() { schedule(0); }

  function frame(now) {
    raf = null;
    if (destroyed) return;
    const t0 = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const state = getState();
    update(dt, state, now);
    drawScene(state, now);
    present(state, now);
    // 30 fps while something moves or a model is generating, a few fps when the room is calm
    schedule(isAnimating(state) ? Math.max(0, 30 - (performance.now() - t0)) : 330);
  }

  // ---- interaction ----
  function agentAt(ev) {
    const r = canvas.getBoundingClientRect();
    const lx = ((ev.clientX - r.left) * (ow / r.width) - ox) / S;
    const ly = ((ev.clientY - r.top) * (oh / r.height) - oy) / S;
    let best = null, bd = 1e9;
    for (const [id, sp] of sprites) {
      if (lx > sp.x - 9 && lx < sp.x + 9 && ly > sp.y - 18 && ly < sp.y + 12) {
        const d = Math.abs(lx - sp.x) + Math.abs(ly - (sp.y - 6));
        if (d < bd) { bd = d; best = id; }
      }
    }
    if (!best && lx > -2 && lx < 36 && ly > 107 && ly < 146) best = 'human';
    // a name plate counts as part of the agent
    if (!best && plateRects) {
      const dx = ev.clientX - r.left, dy = ev.clientY - r.top;
      for (const [id, P] of plateRects) {
        const q = P.rect;
        const sx = ow / r.width, sy = oh / r.height;
        if (dx * sx >= q.x && dx * sx <= q.x + q.w && dy * sy >= q.y && dy * sy <= q.y + q.h) { best = id; break; }
      }
    }
    return best;
  }
  const onClick = (ev) => { const id = agentAt(ev); if (id) onAgentClick(id); };
  const onMove = (ev) => {
    const h = agentAt(ev);
    if (h !== hover) { hover = h; wake(); }
    canvas.style.cursor = hover ? 'pointer' : 'default';
  };
  const onLeave = () => { if (hover) { hover = null; wake(); } };
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);

  const onVis = () => { if (document.hidden) schedule(0); else wake(); };
  document.addEventListener('visibilitychange', onVis);
  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; wake(); }, { threshold: 0 })
    : null;
  if (io) io.observe(canvas);
  const onReduce = () => { reduceMotion = !!(mqReduce && mqReduce.matches); wake(); };
  const onScheme = () => { if (schemeOverride == null) { lightScheme = !!(mqLight && mqLight.matches); wake(); } };
  if (mqReduce && mqReduce.addEventListener) mqReduce.addEventListener('change', onReduce);
  if (mqLight && mqLight.addEventListener) mqLight.addEventListener('change', onScheme);

  // ---- events: transient effects and the physical work ----
  function trackWork(ev) {
    const d = ev.data || {};
    if (ev.type === 'run.started') { sections = []; sectionsRound = null; verdict = null; flights.length = 0; hiddenNotes.clear(); hiddenPages.clear(); lastStamp = { verdict: null, at: 0 }; }
    else if (ev.type === 'round.started') { if (verdict) verdict.stale = true; }
    else if (ev.type === 'report.section' && typeof d.heading === 'string') {
      if (sectionsRound !== d.round) { sections = []; hiddenPages.clear(); sectionsRound = d.round; }
      if (!sections.some((s) => s.heading === d.heading)) sections.push({ heading: d.heading, cached: d.cached === true });
    } else if (ev.type === 'judge.verdict') {
      verdict = { score: typeof d.score === 'number' ? d.score : null, done: d.done === true, round: d.round, stale: false };
    }
  }
  function launch(kind, idx, from, to, color) {
    if (reduceMotion || !from) return;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    flights.push({ kind, idx, from, to, color, t0: performance.now(), dur: 850 + dist * 4.2, arc: 10 + dist * 0.14 });
    (kind === 'note' ? hiddenNotes : hiddenPages).add(idx);
  }

  const api = {
    /** A freshly arrived (non-backlog) event: trigger transient effects. */
    live(ev, state) {
      if (typeof ev.type === 'string' && ev.type.startsWith('human.')) { humanLive(ev, state); wake(); return; }
      const who = ev.agent;
      if (who) snapNext.delete(who);
      const d = ev.data || {};
      trackWork(ev);
      const now = performance.now();
      if (ev.type === 'agent.said' && who && typeof d.text === 'string') {
        let text = d.text.replace(/\s+/g, ' ').trim();
        if (text.length > 140) text = text.slice(0, 139).trimEnd() + '…';
        const to = typeof d.to === 'string' && d.to !== 'all' ? state.agents.find((x) => x.id === d.to) : null;
        if (to) text = '@' + to.name + ' ' + text;
        bubbles.set(who, { text, born: now, life: Math.min(9000, 3800 + text.length * 35) });
      } else if (ev.type === 'note.saved') {
        const sp = who && sprites.get(who);
        const k = state.noteOrder.indexOf(d.noteId);
        const by = who && agentOfId(state, who);
        if (sp && k >= 0 && k < 60 && startErrand(who, 'note', k, by ? by.color : '#ffd27a')) { /* carried to the drawer */ }
        else floats.push({ text: '+1 note', x: 284, y: 52, color: '#7ee787', born: now });
      } else if (ev.type === 'report.section' && typeof d.heading === 'string') {
        const sp = who && sprites.get(who);
        const j = sections.findIndex((s) => s.heading === d.heading);
        if (sp && j >= 0) startErrand(who, 'page', j, '#f5f2ea');
      } else if (ev.type === 'judge.verdict') {
        floats.push({ text: d.done ? `${d.score}/10 accepted` : `${d.score}/10 again`, x: 172, y: 50, color: d.done ? '#7ee787' : '#e3b341', born: now });
      } else if (ev.type === 'note.reviewed' && who) {
        const sp = sprites.get(who);
        const c = VERD[d.verdict] || '#e3b341';
        lastStamp = { verdict: d.verdict, at: now };
        if (sp) floats.push({ text: String(d.verdict), x: sp.x, y: sp.y - 22, color: c, born: now });
      }
      wake();
    },
    /** A backlog event: state changed, do not animate it. */
    backlog(ev) {
      if (ev.agent) snapNext.add(ev.agent);
      trackWork(ev);
    },
    reset() {
      sprites.clear();
      snapNext.clear();
      bubbles.clear();
      floats.length = 0;
      flights.length = 0;
      planes.length = 0;
      pops.length = 0;
      hiddenNotes.clear();
      hiddenPages.clear();
      hiddenAsks.clear(); couriers.length = 0; deskPapers.clear(); timeline.length = 0; humIn.readUntil = 0; humIn.suppressUntil = 0; humIn.reader = null;
      sections = [];
      sectionsRound = null;
      verdict = null;
      lastStamp = { verdict: null, at: 0 };
      wake();
    },
    snapAll() {
      for (const a of getState().agents) snapNext.add(a.id);
      wake();
    },
    setFilter(id) { filter = id; wake(); },
    // ---- debug / test hooks ----
    setHour(h) { debugHour = h == null ? null : Number(h); wake(); },
    setScheme(s) { schemeOverride = s === 'light' ? true : s === 'dark' ? false : null; lightScheme = schemeOverride != null ? schemeOverride : !!(mqLight && mqLight.matches); wake(); },
    setActivity(id, act) { if (act) debugAct[id] = act; else delete debugAct[id]; wake(); },
    setGenerating(id) { debugGen = id === undefined ? undefined : id; wake(); }, // an id, an array of ids, null or undefined
    /** Force a little life for an agent (debug): snake, pong, blocks, plane, doze, pushups, stretch, coffee, plant, books, chat. null cancels. */
    setIdle(id, kind) {
      const state = getState();
      const a = agentOfId(state, id), sp = sprites.get(id);
      if (!a || !sp) return;
      if (!kind) { sp.idle = null; sp.brisk = true; wake(); return; }
      let partner = null;
      if (kind === 'chat') { const o = state.agents.find((q) => q.id !== id && sprites.get(q.id)); if (o) { partner = o.id; startIdle(state, o, sprites.get(o.id), 'chat', true, id); } }
      startIdle(state, a, sp, kind, true, partner);
      sp.idle.forced = true;
      if (partner) sprites.get(partner).idle.pos = { x: 174, y: 92 };
      if (kind === 'chat') sp.idle.pos = { x: 146, y: 92 };
      wake();
    },
    setReducedMotion(v) { reduceMotion = !!v; wake(); },
    /** Override state.human (debug); null goes back to the real state. */
    setHuman(h) { debugHum.on = !!h; debugHum.h = h || null; wake(); },
    /** Simulate a human event on a debug human state: asked, answered, skipped, commented, context, resolved. */
    humanEvent(type, data = {}) {
      const state = getState();
      if (!debugHum.on) { const b = state.human || {}; debugHum.on = true; debugHum.h = { name: 'YOU', questions: [], openCount: 0, inputs: [], queuedCount: 0, waiting: null, lastEvent: null, ...JSON.parse(JSON.stringify(b)) }; }
      const h = debugHum.h;
      const d = { ...data };
      h.questions = h.questions || []; h.inputs = h.inputs || [];
      if (type === 'asked') {
        d.id = d.id != null ? d.id : 'dq' + (++askSeq);
        h.questions.push({ id: d.id, by: d.by || (editorOf(state) || {}).id, question: d.question || 'Which angle matters most to you?', status: 'open' });
      } else if (type === 'answered' || type === 'skipped') {
        const q = h.questions.find((x) => x.status === 'open' && (d.id == null || String(x.id) === String(d.id)));
        if (q) { q.status = type; d.id = q.id; }
        if (type === 'answered') h.inputs.push({ id: 'in' + (++askSeq), status: 'queued' });
      } else if (type === 'commented' || type === 'context') h.inputs.push({ id: 'in' + (++askSeq), status: 'queued' });
      else if (type === 'resolved') {
        const i = h.inputs.find((x) => x.status === 'queued');
        if (i) { i.status = 'resolved'; i.action = d.action; d.id = i.id; }
      }
      h.openCount = h.questions.filter((q) => q.status === 'open').length;
      h.queuedCount = h.inputs.filter((q) => q.status === 'queued').length;
      h.lastEvent = { type: 'human.' + type, at: new Date().toISOString() };
      humanLive({ type: 'human.' + type, agent: d.by, data: d }, state);
      wake();
    },
    /** Simulate the intake wait: seconds from now, or null. */
    setHumanWaiting(secs) {
      if (!debugHum.on) debugHum.on = true, debugHum.h = { name: 'YOU', questions: [], openCount: 0, inputs: [], queuedCount: 0, waiting: null, lastEvent: null };
      debugHum.h.waiting = secs ? { until: new Date(Date.now() + secs * 1000).toISOString() } : null;
      wake();
    },
    /** Average ms of n synchronous frames (CPU side), for the performance check. */
    bench(n = 30) {
      const state = getState();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { const now = performance.now(); update(0.033, state, now); drawScene(state, now); present(state, now); }
      return (performance.now() - t0) / n;
    },
    /** Renders one frame now and returns a PNG data URL of the canvas plus the overlay (debug). */
    snapshot() {
      const state = getState();
      const now = performance.now();
      update(0.016, state, now);
      drawScene(state, now);
      present(state, now);
      const c = document.createElement('canvas');
      c.width = ow; c.height = oh;
      const x = c.getContext('2d');
      x.drawImage(canvas, 0, 0);
      x.drawImage(overlay, 0, 0);
      return c.toDataURL('image/png');
    },
    info() { return { gl: useGL(), scale: S, unit: U, hour: hourNow(), lights: nLights, reduceMotion, lightScheme, sections: sections.length, flights: flights.length, human: hv && { open: hv.open, tray: hv.count, queued: hv.queued, couriers: couriers.length, inbox: Object.fromEntries([...deskPapers].map(([k, v]) => [k, v.length])) }, sprites: Object.fromEntries([...sprites].map(([k, v]) => [k, { x: Math.round(v.x), y: Math.round(v.y), phase: v.act && v.act.phase }])) }; },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (timer != null) clearTimeout(timer);
      if (raf != null) cancelAnimationFrame(raf);
      timer = raf = null;
      ro.disconnect();
      if (io) io.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('click', onClick);
      canvas.removeEventListener('mousemove', onMove);
      canvas.removeEventListener('mouseleave', onLeave);
      if (mqReduce && mqReduce.removeEventListener) mqReduce.removeEventListener('change', onReduce);
      if (mqLight && mqLight.removeEventListener) mqLight.removeEventListener('change', onScheme);
      if (gl) { gl.destroy(); gl = null; }
      overlay.remove();
    },
  };
  if (qp.has('hour') || qp.has('scheme') || qp.has('gl') || qp.has('officedebug')) window.__office = api;
  ready = true;
  resize();
  wake();
  return api;
}
