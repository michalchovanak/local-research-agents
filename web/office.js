// The office: an isometric pixel-art room where the team works, driven by the run's events.
//
// The room is drawn at world resolution (iso-room.js, 448x280) and shown cropped to the room
// with integer scaling. Where everybody is comes from the run state (iso-plan.js), so a replay
// or a run joined mid-way shows everyone in place at once; live events add short errands on top
// (a scout files a note in the cabinet, the editor brings a question to your desk or the draft
// to the judge), which always end in the place the state says. One animation loop, paused while
// hidden, slow when nothing moves; with reduced motion nobody walks (figures change place by a
// cut) and nothing bobs.
//
// Debug: ?hour=22 sets the time of day; with ?hour or ?officedebug the returned object is also
// window.__office (setHour, setReducedMotion, info, snapshot, bench).
import { h } from './core.js';
import { LW, LH, P, CROP, GX, GY, DESKS, HUMAN, TRAY, CAB, SPOTS, PENDANT, buildRoom, drawWallDynamic, wallZones, obstacles, visitSpot } from './iso-room.js';
import { CHARS, sprite } from './iso-chars.js';
import { PAL } from './iso-palette.js';
import { Layer, makeCanvas } from './iso-pix.js';
import { createWalkGrid, pathLength } from './iso-path.js';
import { assignDesigns, deskOf, newFold, foldOffice, planTargets, humanLine, pickBubbles } from './iso-plan.js';
import { getActivity, plateText, waitTarget, fmtElapsed, totalsLine, isBusy } from './office-activity.js';
import { asciify, textW, clipText, drawText } from './office-font.js';
import { nightAt } from './iso-sky.js';

const CHAR = Object.fromEntries(CHARS.map((c) => [c.id, c]));
const CX = 14, FY = 44; // sprite anchor (iso-chars.js)
const HUMAN_COLOR = '#30b0c7';
const ROLE_WORD = { scout: 'scout', skeptic: 'skeptic', editor: 'editor', reader: 'reader', judge: 'judge' };
const WALK = 1.6;          // floor units per second
const WALK_MAX_S = 4;      // a walk never takes longer than this: long or late walks speed up
const ERRAND_CAP_S = 14;   // an errand that has not finished by then is cut short
const nowS = () => performance.now() / 1000;

export function createOffice(canvas, { getState, onAgentClick }) {
  const parent = canvas.parentElement;
  parent.classList.add('office-frame');
  canvas.classList.add('office-canvas');
  const desc = h('div', 'office-sr');
  desc.id = 'office-desc';
  parent.appendChild(desc);
  canvas.setAttribute('aria-describedby', desc.id);

  const mq = (q) => (window.matchMedia ? window.matchMedia(q) : null);
  const mqReduce = mq('(prefers-reduced-motion: reduce)');
  const qp = new URLSearchParams(window.location.search);
  let reduceMotion = !!(mqReduce && mqReduce.matches);
  let debugHour = qp.has('hour') && Number.isFinite(parseFloat(qp.get('hour'))) ? parseFloat(qp.get('hour')) : null;

  // ---- world canvases ----
  const world = makeCanvas(LW, LH), wctx = world.getContext('2d');
  const maskC = makeCanvas(LW, LH), mctx = maskC.getContext('2d');
  const lightC = makeCanvas(LW, LH), lctx = lightC.getContext('2d');
  const lmapC = makeCanvas(LW, LH), lmctx = lmapC.getContext('2d');
  const dctx = canvas.getContext('2d');
  let room = null, grid = null, lightStatic = null, ZONES = [];

  // ---- state of the picture ----
  const sprites = new Map();      // agent id -> figure
  let fold = newFold();
  let designs = {};
  let agentsRef = null;
  const said = new Map();         // agent id -> { text, t0, life }
  let pops = [];                  // { kind, x, y, t0, dur, text, col, fill, owner }
  const drawer = [0, 0, 0, 0], drawerT = [0, 0, 0, 0];
  let counterFlash = 0;
  let carrying = 0;               // notes in a scout's hands, not in the cabinet yet
  let asksInFlight = 0;           // questions on their way to your desk
  const papers = new Map();       // design id -> [{ col, until }]
  const humanFx = { lookUntil: 0, typeUntil: 0, replyUntil: 0, skipUntil: 0 };
  const timeline = [];            // { at, fn }
  let nextLoopAt = nowS() + 12;
  let filter = null, hover = null;
  let lastUI = null;              // plates and bubbles of the last frame, for hit tests
  let lastT = nowS();
  let destroyed = false, visible = true, timer = null, raf = null;
  let k = 1, ox = 0, oy = 0, dpr = 1, devW = 1, devH = 1, lastCssW = -1;
  let descText = '', descAt = 0;
  let wasHidden = false;

  // ---------------------------------------------------------------------------
  function build() {
    if (room || destroyed) return;
    room = buildRoom(CHAR);
    grid = createWalkGrid(obstacles(room.objects), { gx: GX, gy: GY });
    ZONES = wallZones();
    lightStatic = buildLightStatic();
  }
  const shadowC = (() => { const L = new Layer(18, 6); L.ellipse(9, 3, 8, 2.6, 'ol'); return L.toCanvas(); })();

  // ---- the night: a light map multiplied over the scene, then the lamps and screens on top ----
  const haloCache = new Map();
  function pool(c, x, y, rx, ry, col, a) {
    const key = rx + ',' + ry + col;
    let hl = haloCache.get(key);
    if (!hl) { const L = new Layer(rx * 2 + 2, ry * 2 + 2); L.ellipse(rx + 1, ry + 1, rx, ry, col); hl = L.toCanvas(); haloCache.set(key, hl); }
    c.globalAlpha = a; c.drawImage(hl, Math.round(x) - rx - 1, Math.round(y) - ry - 1); c.globalAlpha = 1;
  }
  function buildLightStatic() {
    const c = makeCanvas(LW, LH), x = c.getContext('2d');
    x.fillStyle = '#323946'; x.fillRect(0, 0, LW, LH);
    x.globalCompositeOperation = 'lighter';
    // the orange corner: a stepped wash over both walls (up to the ceiling) and the floor round the lamp
    const [wx, wy] = P(0, 0, 60);
    pool(x, wx, wy + 6, 132, 84, 'or1', 0.13);
    pool(x, wx, wy + 4, 100, 64, 'or1', 0.15);
    pool(x, wx, wy + 2, 70, 46, 'or1', 0.17);
    pool(x, wx, wy, 44, 30, 'amb1', 0.2);
    pool(x, wx, wy - 2, 22, 15, 'amb1', 0.24);
    const [fx, fy] = P(1.0, 1.0, 0);
    pool(x, fx, fy, 64, 30, 'or1', 0.14);
    pool(x, fx, fy - 2, 36, 17, 'or1', 0.16);
    // the ring pendant over the island: a warm pool on the desks and the floor around them
    const [ix, iy] = P(PENDANT.x, PENDANT.y, 13);
    pool(x, ix, iy, 96, 44, 'amb1', 0.08);
    pool(x, ix, iy, 66, 30, 'amb1', 0.1);
    pool(x, ix, iy, 40, 18, 'amb1', 0.12);
    const [rx, ry] = room.pendant.pos;
    pool(x, rx, ry + 2, 30, 11, 'amb1', 0.22);
    // a little pink spill from the corridor
    const [cx, cy] = P(0, 3.05, 22);
    pool(x, cx, cy, 16, 24, 'or1', 0.08);
    return c;
  }

  // ---------------------------------------------------------------------------
  // sizing: crop to the room, integer scale, device pixels
  function resize() {
    if (destroyed) return;
    const r = parent.getBoundingClientRect();
    dpr = Math.min(4, window.devicePixelRatio || 1);
    const cssW = Math.max(1, r.width);
    const maxH = Math.max(160, (window.innerHeight || 800) * 0.68);
    const kW = Math.floor((cssW * dpr) / CROP.w);
    const kH = Math.floor((maxH * dpr) / CROP.h);
    k = Math.max(1, Math.min(kW, kH));
    // whole-pixel scaling keeps the pixels even; only when that would mean one device pixel per
    // room pixel in a panel much wider than the room (a phone, a 1x screen) fill the width instead
    const kFit = Math.min((cssW * dpr) / CROP.w, (maxH * dpr) / CROP.h);
    if (k < 2 && k * CROP.w < 0.8 * cssW * dpr && kFit > k) k = kFit;
    if (Math.abs(cssW - lastCssW) > 0.5) {
      lastCssW = cssW;
      // the frame is exactly as tall as the room at this scale
      parent.style.setProperty('--office-h', Math.ceil((CROP.h * k) / dpr) + 'px');
    }
    const cssH = Math.max(1, parent.getBoundingClientRect().height);
    devW = Math.max(1, Math.round(cssW * dpr));
    devH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== devW) canvas.width = devW;
    if (canvas.height !== devH) canvas.height = devH;
    ox = Math.floor((devW - CROP.w * k) / 2);
    oy = Math.floor((devH - CROP.h * k) / 2);
    lastUI = null;
    wake();
  }
  const ro = new ResizeObserver(() => resize());
  ro.observe(parent);
  window.addEventListener('resize', resize);

  // ---------------------------------------------------------------------------
  // figures
  function figure(id, design) {
    let sp = sprites.get(id);
    if (!sp) {
      sp = { id, design, x: 0, y: 0, dir: 'SW', seated: false, walking: false, path: null, goalKey: '', speed: WALK, dist: 0, errand: null, snap: true, body: null, carry: null };
      sprites.set(id, sp);
    }
    sp.design = design;
    return sp;
  }
  const charOf = (sp) => CHAR[sp.design] || CHAR.scoutA;

  function moveTo(sp, goal, dt, fast) {
    const key = goal.x.toFixed(2) + ',' + goal.y.toFixed(2);
    if (sp.snap || reduceMotion || !grid) {
      sp.x = goal.x; sp.y = goal.y; sp.dir = goal.dir; sp.path = null; sp.walking = false; sp.snap = false; sp.goalKey = key;
      return true;
    }
    if (key !== sp.goalKey) {
      sp.goalKey = key;
      if (Math.hypot(goal.x - sp.x, goal.y - sp.y) < 0.01) sp.path = [];
      else {
        sp.path = grid.findPath([sp.x, sp.y], [goal.x, goal.y]).slice(1);
        const len = pathLength([[sp.x, sp.y], ...sp.path]);
        sp.speed = Math.min(6, Math.max(fast ? WALK * 1.3 : WALK, len / (fast ? WALK_MAX_S * 0.8 : WALK_MAX_S)));
      }
    }
    if (sp.path && sp.path.length) {
      sp.walking = true; sp.seated = false;
      let move = sp.speed * dt;
      while (move > 0 && sp.path.length) {
        const [tx, ty] = sp.path[0];
        const dx = tx - sp.x, dy = ty - sp.y, len = Math.hypot(dx, dy);
        if (len < 1e-4) { sp.path.shift(); continue; }
        // facing follows the larger screen-axis component, with a little hysteresis
        const ax = Math.abs(dx), ay = Math.abs(dy);
        if (ax > ay * 1.15) sp.dir = dx > 0 ? 'SE' : 'NW';
        else if (ay > ax * 1.15) sp.dir = dy > 0 ? 'SW' : 'NE';
        const m = Math.min(move, len);
        sp.x += (dx / len) * m; sp.y += (dy / len) * m; sp.dist += m; move -= m;
        if (m >= len) sp.path.shift();
      }
      if (sp.path.length) return false;
    }
    sp.x = goal.x; sp.y = goal.y; sp.dir = goal.dir; sp.walking = false; sp.path = null;
    return true;
  }

  // ---- errands: short trips on top of the state (live events only) ----
  function startErrand(id, kind, steps, opts = {}) {
    const sp = sprites.get(id);
    if (!sp || reduceMotion || !room) return null;
    sp.errand = { kind, steps, i: 0, t: 0, arrived: false, born: nowS(), cosmetic: !!opts.cosmetic, carry: opts.carry || null, count: opts.count || 1 };
    sp.goalKey = '';
    return sp.errand;
  }
  function finishErrand(sp) {
    const e = sp.errand;
    if (!e) return;
    for (let i = e.i; i < e.steps.length; i++) { const s = e.steps[i]; if (s.done && !s.fired) { s.fired = true; s.done(e); } }
    sp.errand = null;
    sp.goalKey = '';
  }

  // ---------------------------------------------------------------------------
  function update(dt) {
    if (!room) return;
    const state = getState();
    const t = nowS();
    if (state.agents !== agentsRef) {
      agentsRef = state.agents;
      designs = assignDesigns(state.agents);
      for (const id of [...sprites.keys()]) if (!state.agents.some((a) => a.id === id)) sprites.delete(id);
    }
    const speaking = new Set();
    for (const [id, s] of said) { if (t - s.t0 > s.life) said.delete(id); else if (t - s.t0 < 5) speaking.add(id); }
    const targets = planTargets(state, fold, designs, { speaking });
    for (const a of state.agents) {
      const tg = targets[a.id];
      if (!tg) continue;
      const sp = figure(a.id, tg.design || 'scoutA');
      sp.target = tg;
      // a figure that goes somewhere else has finished what it was saying: its old bubble goes
      if (sp.lastPlace !== undefined && sp.lastPlace !== tg.place) { said.delete(a.id); sp.placeAt = Date.now(); }
      sp.lastPlace = tg.place;
      let e = sp.errand;
      if (e && (t - e.born > ERRAND_CAP_S || (e.cosmetic && tg.place !== 'desk:' + a.id) || reduceMotion)) { finishErrand(sp); e = null; }
      if (e) {
        const st = e.steps[e.i];
        if (!e.arrived) {
          const arrived = st.to ? moveTo(sp, { x: st.to[0], y: st.to[1], dir: st.to[2] }, dt, true) : true;
          if (arrived) { e.arrived = true; e.t = 0; if (st.start) st.start(e); }
        } else {
          e.t += dt;
          for (const [at, fn, key] of st.at || []) if (e.t >= at && !e['f' + key]) { e['f' + key] = true; fn(e); }
          if (e.t >= st.dur) {
            if (st.done && !st.fired) { st.fired = true; st.done(e); }
            e.i++; e.arrived = false; e.t = 0;
            if (e.i >= e.steps.length) { sp.errand = null; sp.goalKey = ''; }
          }
        }
      }
      if (!sp.errand) {
        const arrived = moveTo(sp, tg, dt, false);
        sp.seated = arrived && tg.seated;
      } else sp.seated = false;
    }
    for (let d = 0; d < 4; d++) { const q = drawerT[d] - drawer[d]; drawer[d] += Math.sign(q) * Math.min(Math.abs(q), reduceMotion ? 1 : dt * 3); }
    counterFlash = Math.max(0, counterFlash - dt);
    pops = pops.filter((p) => t - p.t0 < p.dur && t >= p.t0);
    for (let i = timeline.length - 1; i >= 0; i--) if (t >= timeline[i].at) { const f = timeline.splice(i, 1)[0]; f.fn(); }
    for (const [dId, list] of papers) { const keep = list.filter((p) => p.until > t); if (keep.length) papers.set(dId, keep); else papers.delete(dId); }
    littleLives(state, t);
  }

  // ---- little lives: a calm room still has people in it ----
  function littleLives(state, t) {
    if (reduceMotion || t < nextLoopAt) return;
    nextLoopAt = t + 16 + Math.random() * 20;
    for (const sp of sprites.values()) if (sp.errand) return;
    const running = state.status === 'running';
    const cands = state.agents.filter((a) => {
      const sp = sprites.get(a.id);
      if (!sp || !sp.seated || !sp.target || sp.target.place !== 'desk:' + a.id) return false;
      if (!running) return true;
      const act = getActivity(state, a);
      const since = act.since != null ? act.since : 0;
      return (act.phase === 'idle' || act.phase === 'waiting') && since && Date.now() - since > 40000;
    });
    if (!cands.length) return;
    const reader = cands.find((a) => sprites.get(a.id).design === 'reader');
    const a = reader && Math.random() < 0.5 ? reader : cands[Math.floor(Math.random() * cands.length)];
    const sp = sprites.get(a.id);
    const r = Math.random();
    if (sp.design === 'reader' || r < 0.3) startErrand(a.id, 'water', [{ to: SPOTS.plant[0], pose: 'water', dur: 3.2, status: 'watering the plant' }], { cosmetic: true });
    else if (r < 0.65) startErrand(a.id, 'coffee', [{ to: SPOTS.coffee[0], pose: 'stand', dur: 4, status: 'getting a coffee' }], { cosmetic: true });
    else startErrand(a.id, 'stretch', [{ to: SPOTS.stretch[sp.design === 'skeptic' || sp.design === 'scoutA' ? 0 : 1], pose: 'stretch', dur: 3, status: 'stretching' }], { cosmetic: true });
  }

  // ---------------------------------------------------------------------------
  // poses
  function poseOf(sp, t) {
    const still = reduceMotion;
    const e = sp.errand;
    if (sp.walking) {
      const base = e && e.carry === 'env' ? 'carryEnv' : e && e.carry ? 'carry' : 'walk';
      return base + (still ? 1 : Math.floor(sp.dist / 0.15) % 4);
    }
    if (e && e.arrived) {
      const st = e.steps[e.i];
      if (st.pose === 'file' || st.pose === 'drop') return st.pose + (e.t > st.dur * 0.5 ? 1 : 0);
      if (st.pose === 'stand') return 'stand';
      return st.pose + (still ? 0 : Math.floor(e.t * 2.5) % 2);
    }
    const tg = sp.target;
    if (!tg) return 'stand';
    const seed = sp.id.length;
    switch (tg.pose) {
      case 'sit': return 'sit' + (still ? 0 : Math.floor(t * 5 + seed) % 2);
      case 'sitIdle': return 'sitIdle' + (still ? 0 : Math.floor(t * 0.9 + seed) % 2);
      case 'file': return still ? 'file0' : Math.floor(t / 1.3 + seed) % 2 ? 'file0' : 'stand';
      case 'inspect': return 'inspect' + (still ? 0 : Math.floor(t * 2 + seed) % 2);
      case 'talk': return 'talk' + (still ? 0 : Math.floor(t * 1.6 + seed) % 2);
      case 'page': return 'page' + (still ? 0 : Math.floor(t * 0.5 + seed) % 2);
      case 'stand': return 'stand';
      default: return 'idle' + (still ? 0 : Math.floor(t * 0.8 + seed) % 2);
    }
  }
  function humanPose(state, t) {
    if (t < humanFx.typeUntil) return 'sit' + (reduceMotion ? 0 : Math.floor(t * 8) % 2);
    if (t < humanFx.lookUntil || t < humanFx.replyUntil || (state.human && state.human.openCount > 0)) return 'look';
    if (!reduceMotion && Math.floor(t) % 24 < 2) return 'mug1';
    return 'sit' + (reduceMotion ? 0 : Math.floor(t * 1.2) % 2);
  }

  // footprint of a figure for the depth sort, and its drawable
  const boundsCache = new WeakMap();
  function opaqueBounds(img) {
    let b = boundsCache.get(img);
    if (b) return b;
    const d = img.getContext('2d').getImageData(0, 0, img.width, img.height).data;
    let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (d[(y * img.width + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    b = x1 < 0 ? { x: 0, y: 0, w: 0, h: 0 } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    boundsCache.set(img, b);
    return b;
  }
  function itemFor(fig, c, pose) {
    let fp;
    const { x, y } = fig;
    if (fig.seated && fig.dir === 'NE') fp = [x - 0.1, y - 0.25, x + 0.1, y - 0.02];
    else if (fig.seated && fig.dir === 'NW') fp = [x - 0.25, y - 0.1, x - 0.02, y + 0.1];
    else if (fig.seated && fig.dir === 'SE') fp = [x - 0.02, y - 0.1, x + 0.2, y + 0.1];
    else if (fig.seated && fig.dir === 'SW') fp = [x - 0.1, y - 0.02, x + 0.1, y + 0.25];
    else fp = [x - 0.12, y - 0.12, x + 0.12, y + 0.12];
    const [X, Y] = P(x, y);
    const img = sprite(c, fig.dir, pose);
    const sx = Math.round(X) - CX, sy = Math.round(Y) - FY;
    const b = opaqueBounds(img);
    fig.body = { x: sx + b.x, y: sy + b.y, w: b.w, h: b.h };
    return { x0: fp[0], y0: fp[1], x1: fp[2], y1: fp[3], sx, sy, w: img.width, h: img.height, img, draw(ctx) { ctx.drawImage(img, sx, sy); } };
  }
  const humanFig = { id: 'human', x: HUMAN.seat.x, y: HUMAN.seat.y, dir: HUMAN.seat.dir, seated: true, body: null };

  function depthSort(items) {
    const n = items.length;
    const behind = (a, b) => a.x1 <= b.x0 + 1e-6 || a.y1 <= b.y0 + 1e-6;
    const overlap = (a, b) => a.sx < b.sx + b.w && b.sx < a.sx + a.w && a.sy < b.sy + b.h && b.sy < a.sy + a.h;
    const deps = items.map(() => []);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = items[i], b = items[j];
      if (!overlap(a, b)) continue;
      const ab = behind(a, b), ba = behind(b, a);
      if (ab && !ba) deps[j].push(i);
      else if (ba && !ab) deps[i].push(j);
      else if (!ab && !ba) { if (a.x0 + a.x1 + a.y0 + a.y1 < b.x0 + b.x1 + b.y0 + b.y1) deps[j].push(i); else deps[i].push(j); }
    }
    const out = [], mark = new Array(n).fill(0);
    const visit = (i) => { if (mark[i]) return; mark[i] = 1; for (const d of deps[i]) visit(d); mark[i] = 2; out.push(items[i]); };
    const order = items.map((_, i) => i).sort((i, j) => (items[i].x0 + items[i].y0) - (items[j].x0 + items[j].y0));
    for (const i of order) visit(i);
    return out;
  }

  // ---------------------------------------------------------------------------
  // what the room shows right now (a plain object the furniture reads)
  function sceneState(state, t) {
    const S = { drawer, night: 0, screens: {}, papers: {}, inbox: 0, humanHoldsMug: false, steam: false };
    for (const sp of sprites.values()) {
      if (sp.target && sp.target.seated && sp.seated) S.screens[sp.design] = sp.target.screen;
      if (sp.errand && sp.errand.kind === 'coffee' && sp.errand.arrived) S.steam = true;
    }
    const hum = state.human || {};
    S.inbox = state.status === 'running' ? Math.max(0, (hum.openCount || 0) - asksInFlight) : 0;
    for (const [dId, list] of papers) S.papers[dId] = list.map((p) => p.col);
    // what you sent and the editor has not read yet waits on the editor's desk
    const queued = Math.min(4, hum.queuedCount || 0);
    if (queued) {
      const ed = state.agents.find((a) => designs[a.id] === 'editor');
      if (ed) S.papers.editor = (S.papers.editor || []).concat(new Array(queued).fill('amb2'));
    }
    return S;
  }
  function wallState(state, t) {
    return {
      round: state.round, maxRounds: state.maxRounds, running: state.status === 'running',
      phase: state.status === 'finished' ? 5 : fold.phase, blink: !reduceMotion && Math.floor(t * 2) % 2 === 0,
      score: fold.verdict || (state.score != null ? { score: state.score, done: state.status === 'finished' && state.reason === 'done', stale: false } : null),
      questions: (state.questions || []).length, followups: (state.followups || []).length,
      notes: Math.max(0, state.noteOrder.length - carrying), counterFlash,
      clock: new Date(),
    };
  }

  function renderWorld(state, t) {
    const night = nightAt(debugHour != null ? debugHour : new Date().getHours() + new Date().getMinutes() / 60);
    const S = sceneState(state, t);
    S.night = night;
    const W = wallState(state, t);
    const anim = reduceMotion ? 0 : t;
    const ctx = wctx;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, LW, LH);
    ctx.drawImage(night > 0.5 ? room.bgNight : room.bgDay, 0, 0);
    drawWallDynamic(ctx, W);
    // figures
    const items = room.objects.slice();
    const figs = [];
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      if (!sp) continue;
      const it = itemFor(sp, charOf(sp), poseOf(sp, t));
      items.push(it); figs.push(sp);
    }
    const hp = humanPose(state, t);
    S.humanHoldsMug = hp.startsWith('mug') || hp === 'look';
    items.push(itemFor(humanFig, CHAR.you, hp));
    ctx.globalAlpha = 0.28;
    for (const f of figs.concat(humanFig)) { const [X, Y] = P(f.x, f.y); ctx.drawImage(shadowC, Math.round(X) - 9, Math.round(Y) - 3); }
    ctx.globalAlpha = 1;
    room.cab.y1 = room.cab.sortY1(S);
    const sorted = depthSort(items);
    const dark = night > 0.02;
    if (dark) {
      lctx.globalCompositeOperation = 'source-over'; lctx.clearRect(0, 0, LW, LH);
      lctx.drawImage(room.nightEmissive, 0, 0);
      drawWallDynamic(lctx, W, 'counter');
    }
    for (const it of sorted) {
      it.draw(ctx, S, anim);
      if (dark) {
        lctx.globalCompositeOperation = 'destination-out'; it.draw(lctx, S, anim);
        lctx.globalCompositeOperation = 'source-over'; if (it.glow) it.glow(lctx, S, anim);
      }
    }
    room.pendant.draw(ctx);
    if (dark) {
      lctx.globalCompositeOperation = 'destination-out'; room.pendant.draw(lctx);
      lctx.globalCompositeOperation = 'source-over'; room.pendant.glow(lctx);
      lmctx.globalCompositeOperation = 'source-over';
      lmctx.fillStyle = '#ffffff'; lmctx.fillRect(0, 0, LW, LH);
      lmctx.globalAlpha = night;
      lmctx.drawImage(lightStatic, 0, 0);
      lmctx.globalCompositeOperation = 'lighter';
      for (const o of room.objects) {
        if (!o.screenCenter) continue;
        const mode = S.screens[o.deskId];
        if (!mode || mode === 'off') continue;
        const [x, y] = o.screenCenter;
        if (o.laptop) { pool(lmctx, x + 6, y - 6, 16, 10, 'blu1', 0.13 * night); continue; }
        pool(lmctx, x, y + 2, 22, 12, 'blu1', 0.12 * night);
        pool(lmctx, x, y, 11, 7, 'blu1', 0.14 * night);
      }
      const [hx, hy] = room.humanDesk.screenPos;
      pool(lmctx, hx, hy, 20, 12, 'blu1', 0.13 * night);
      lmctx.globalAlpha = 1;
      lmctx.globalCompositeOperation = 'source-over';
      mctx.clearRect(0, 0, LW, LH); mctx.drawImage(world, 0, 0);
      ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(lmapC, 0, 0);
      ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(maskC, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = Math.min(1, night * 1.2);
      ctx.drawImage(lightC, 0, 0);
      ctx.globalAlpha = 1;
    }
    drawUI(ctx, state, t);
  }

  // ---------------------------------------------------------------------------
  // labels: name plates, a few status bubbles, pops, the inbox badge, the hover card
  function pill(c, x, y, w, hh, fill, edge) {
    c.fillStyle = PAL[edge] || edge; c.fillRect(x + 1, y, w - 2, hh); c.fillRect(x, y + 1, w, hh - 2);
    c.fillStyle = PAL[fill] || fill; c.fillRect(x + 1, y + 1, w - 2, hh - 2);
  }
  const rectsHit = (a, b) => a.x < b.x + b.w + 1 && b.x < a.x + a.w + 1 && a.y < b.y + b.h + 1 && b.y < a.y + a.h + 1;
  function offsets(wx, wUp, wDown, R = 44, V = 30) {
    const o = [];
    for (let dy = -V; dy <= V; dy++) for (let dx = -R; dx <= R; dx++) o.push([dx, dy, Math.abs(dx) * wx + (dy < 0 ? -dy * wUp : dy * wDown)]);
    return o.sort((p, q) => p[2] - q[2]);
  }
  const OFF_BELOW = offsets(1, 3, 1.4);
  const OFF_ABOVE = offsets(1, 1.4, 3);
  const PLATE_BELOW = offsets(1, 3, 1.4, 26, 16);
  const PLATE_ABOVE = offsets(1, 1.4, 3, 26, 16);
  const OFF_WIDE = offsets(1, 1.2, 1.2, 110, 70).filter(([dx, dy]) => (dx % 2 === 0 && dy % 2 === 0) && (Math.abs(dx) > 44 || Math.abs(dy) > 30));
  const lastOff = new Map();
  function placeRect(key, r, cands, blocked, wide = true) {
    const ok = (q) => q.x >= CROP.x + 1 && q.y >= CROP.y + 1 && q.x + q.w <= CROP.x + CROP.w - 1 && q.y + q.h <= CROP.y + CROP.h - 1 && !blocked.some((b) => rectsHit(q, b));
    if (ok(r)) { lastOff.set(key, [0, 0]); return r; }
    const prev = lastOff.get(key);
    if (prev) { const q = { ...r, x: r.x + prev[0], y: r.y + prev[1] }; if (ok(q)) return q; }
    for (const list of wide ? [cands, OFF_WIDE] : [cands]) for (const [dx, dy] of list) {
      const q = { ...r, x: r.x + dx, y: r.y + dy };
      if (ok(q)) { lastOff.set(key, [dx, dy]); return q; }
    }
    return { ...r, x: Math.max(CROP.x + 1, Math.min(CROP.x + CROP.w - r.w - 1, r.x)), y: Math.max(CROP.y + 1, Math.min(CROP.y + CROP.h - r.h - 1, r.y)) };
  }

  const nameOfAgent = (state, id) => { if (id === 'human') return (state.human && state.human.name) || 'You'; const a = state.agents.find((q) => q.id === id); return a ? a.name : id; };
  const colorOfAgent = (state, id) => { if (id === 'human') return HUMAN_COLOR; const a = state.agents.find((q) => q.id === id); return a ? a.color : '#8b949e'; };

  function bubbleCandidates(state, t) {
    const out = [];
    const running = state.status === 'running';
    const hl = humanLine(state.human);
    if (running && hl) out.push({ id: 'human', text: hl, pri: 6, at: 0 });
    if (t < humanFx.replyUntil) out.push({ id: 'human', text: 'reading the reply', pri: 5, at: humanFx.replyUntil });
    else if (t < humanFx.typeUntil) out.push({ id: 'human', text: 'sent', pri: 5, at: humanFx.typeUntil });
    for (const [id, s] of said) out.push({ id, text: s.text, pri: 4, at: s.t0, said: true });
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      if (!sp) continue;
      if (sp.errand) { const st = sp.errand.steps[sp.errand.i]; if (st && st.status) out.push({ id: a.id, text: st.status, pri: sp.errand.cosmetic ? 1 : 3, at: sp.errand.born }); }
      const act = getActivity(state, a);
      const text = state.status === 'finished' ? resultLine(state, a, act) : plateText(act);
      // what the figure was doing before it changed place is old news until the activity moves on too
      const stale = sp.placeAt && (act.since == null || act.since < sp.placeAt);
      if (a.id === filter || a.id === hover) out.push({ id: a.id, text, pri: 3.5, at: t });
      else if (running && isBusy(act.phase) && !stale) out.push({ id: a.id, text, pri: sp.walking ? 2.5 : 2, at: act.since || 0 });
    }
    return out;
  }
  function resultLine(state, a, act) {
    const tt = act.totals || {};
    let notes = 0, reviewed = 0;
    for (const id of state.noteOrder) { const n = state.notes[id]; if (!n) continue; if (n.by === a.id) notes++; if (n.verdict) reviewed++; }
    if (a.role === 'scout') return Math.max(tt.notes || 0, notes) + ' notes';
    if (a.role === 'skeptic') return Math.max(tt.reviewed || 0, reviewed) + ' reviewed';
    if (a.role === 'editor') return (tt.sections || 0) + ' sections';
    if (a.role === 'judge') return state.score != null ? 'scored ' + state.score + '/10' : 'done';
    if (a.role === 'reader') return state.review ? state.review.terms.length + ' terms explained' : 'done';
    return act.label || 'done';
  }

  function drawUI(c, state, t) {
    const figs = [...sprites.values()].filter((s) => s.body);
    const all = figs.concat(humanFig);
    const bodies = all.map((s) => s.body).filter(Boolean);
    // name plates stay close to their person: they only avoid each other and the wall displays
    const pblocked = ZONES.concat([room.pendant.rect]);
    const plates = [], bubbles = [];
    const order = all.slice().sort((p, q) => (q.seated - p.seated));
    for (const f of order) {
      const id = f.id;
      const [X, Y] = P(f.x, f.y);
      const name = clipText(asciify(nameOfAgent(state, id)), 56);
      const w = textW(name) + 7;
      const above = f.seated && f.dir === 'SW';
      const r = { x: Math.round(X - w / 2), y: Math.round(above ? f.body.y - 11 : Y + 3), w, h: 9 };
      const p = placeRect('p' + id, r, above ? PLATE_ABOVE : PLATE_BELOW, pblocked, false);
      Object.assign(p, { f, id, name, above });
      plates.push(p); pblocked.push(p);
    }
    const blocked = bodies.concat(pblocked);
    const picks = pickBubbles(bubbleCandidates(state, t), 3);
    for (const b0 of picks) {
      const plate = plates.find((p) => p.id === b0.id);
      if (!plate) continue;
      const f = plate.f;
      const [X] = P(f.x, f.y);
      const text = clipText(asciify(b0.text), b0.said ? 120 : 96);
      const bw = textW(text) + 7;
      const under = f.seated && f.dir === 'NE';
      const top = plate.above ? plate.y - 11 : (under ? plate.y + plate.h + 2 : f.body.y - 12);
      const r = { x: Math.round(X - bw / 2), y: top, w: bw, h: 9 };
      let b = placeRect('b' + b0.id, r, under ? OFF_BELOW : OFF_ABOVE, blocked);
      // a bubble stays with its person: rather than climbing over a wall display, it may cover it for a moment
      if (Math.abs(b.y - r.y) > 14 || Math.abs(b.x - r.x) > 40) {
        const near = bodies.concat(plates, bubbles);
        b = placeRect('n' + b0.id, r, under ? OFF_BELOW : OFF_ABOVE, near, false);
        if (Math.abs(b.y - r.y) > 14) b = { ...r, x: Math.max(CROP.x + 1, Math.min(CROP.x + CROP.w - r.w - 1, r.x)), y: Math.max(CROP.y + 1, r.y) };
      }
      Object.assign(b, { id: b0.id, text, X: Math.round(X), under, said: b0.said });
      b.anchor = under ? plate.y + plate.h : (plate.above ? plate.y : f.body.y);
      bubbles.push(b); blocked.push(b);
    }
    // text pops keep clear too
    for (const p of pops) {
      if (p.kind !== 'text') continue;
      const w = textW(p.text) + 6;
      let r = { x: Math.round(p.x) - Math.floor(w / 2), y: Math.round(p.y) - 4, w, h: 9 };
      const own = p.owner && plates.find((q) => q.id === p.owner);
      if (own) {
        const side = [{ ...r, x: own.x + own.w + 2, y: own.y }, { ...r, x: own.x - w - 2, y: own.y }, { ...r, y: own.y - 11 }];
        r = side.find((q) => q.x >= CROP.x + 1 && q.x + q.w <= CROP.x + CROP.w - 1 && !blocked.some((b) => rectsHit(q, b))) || side[2];
      }
      const q = placeRect('pop' + p.t0, r, OFF_ABOVE, blocked);
      p.dx = q.x - (Math.round(p.x) - Math.floor(w / 2)); p.dy = q.y - (Math.round(p.y) - 4); blocked.push(q);
    }
    // plates
    for (const p of plates) {
      const strong = p.id === filter || p.id === hover;
      const col = colorOfAgent(state, p.id);
      pill(c, p.x, p.y, p.w, p.h, 'ol', strong ? col : 'ol');
      c.fillStyle = col; c.fillRect(p.x + 2, p.y + 2, 1, 5);
      drawText(c, p.name, p.x + 4, p.y + 2, 1, PAL.cr1);
    }
    // bubbles
    for (const b of bubbles) {
      pill(c, b.x, b.y, b.w, b.h, b.said ? 'wht' : 'cr1', 'ol');
      const tx = Math.max(b.x + 3, Math.min(b.x + b.w - 4, b.X));
      if (b.under) {
        c.fillStyle = PAL.ol; c.fillRect(tx - 1, b.y - 1, 3, 1); c.fillRect(tx, b.y - 2, 1, 1);
        c.fillStyle = PAL.cr1; c.fillRect(tx, b.y, 1, 1);
        const gap = b.y - b.anchor;
        if (gap > 5) { c.fillStyle = PAL.ol; c.fillRect(tx, b.anchor + 1, 1, gap - 3); }
      } else {
        const gap = b.anchor - (b.y + b.h);
        c.fillStyle = PAL.ol; c.fillRect(tx - 2, b.y + b.h - 1, 5, 1); c.fillRect(tx - 1, b.y + b.h, 3, 1); c.fillRect(tx, b.y + b.h + 1, 1, 1);
        c.fillStyle = PAL[b.said ? 'wht' : 'cr1']; c.fillRect(tx - 1, b.y + b.h - 1, 3, 1); c.fillRect(tx, b.y + b.h, 1, 1);
        if (gap > 4) { c.fillStyle = PAL.ol; c.fillRect(tx, b.y + b.h + 2, 1, gap - 3); }
      }
      c.fillStyle = colorOfAgent(state, b.id); c.fillRect(b.x + 2, b.y + 2, 1, 5);
      drawText(c, b.text, b.x + 4, b.y + 2, 1, PAL.dk);
    }
    // thinking dots over whoever waits on the model and has no bubble
    const gen = state.generatingIds && state.generatingIds.length ? state.generatingIds : state.generating ? [state.generating] : [];
    for (const id of gen) {
      const f = sprites.get(id);
      if (!f || !f.body || bubbles.some((b) => b.id === id)) continue;
      const x = f.body.x + f.body.w - 2, y = f.body.y - 3;
      pill(c, x, y - 2, 11, 5, 'cr1', 'ol');
      for (let i = 0; i < 3; i++) { c.fillStyle = PAL[!reduceMotion && Math.floor(t * 3) % 3 === i ? 'dk' : 'cr3']; c.fillRect(x + 2 + i * 3, y, 1, 1); }
    }
    // the badge over your in-tray: questions waiting for you
    const inbox = state.status === 'running' ? Math.max(0, ((state.human && state.human.openCount) || 0) - asksInFlight) : 0;
    if (inbox > 0) {
      const [bx, by] = P(TRAY.x, TRAY.y, 34);
      const bob = reduceMotion ? 0 : (Math.floor(t * 2) % 2);
      const x = Math.round(bx) - 4, y = Math.round(by) - 4 - bob;
      const m = ['..kkkkk..', '.krrrrrk.', 'krrrrrrrk', 'krrrrrrrk', 'krrrrrrrk', 'krrrrrrrk', 'krrrrrrrk', '.krrrrrk.', '..kkkkk..'];
      for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) { const ch = m[j][i]; if (ch === '.') continue; c.fillStyle = PAL[ch === 'k' ? 'ol' : (j < 3 ? 'red2' : 'red3')]; c.fillRect(x + i, y + j, 1, 1); }
      const s = inbox > 9 ? '9' : String(inbox);
      drawText(c, s, x + Math.round((9 - textW(s)) / 2), y + 2, 1, PAL.wht);
      c.fillStyle = PAL.ol; c.fillRect(x + 4, y + 9, 1, 2);
    }
    // pops
    for (const p of pops) {
      const age = t - p.t0;
      const rise = reduceMotion ? 0 : Math.min(4, Math.floor(age * 12));
      const x = Math.round(p.x) + (p.dx || 0), y = Math.round(p.y) - rise + (p.dy || 0);
      if (p.kind === 'text') {
        const w = textW(p.text) + 6;
        pill(c, x - Math.floor(w / 2), y - 4, w, 9, p.fill || 'ol', 'ol');
        drawText(c, p.text, x - Math.floor(w / 2) + 3, y - 2, 1, PAL[p.col || 'cr1']);
      } else {
        const fill = { tick: 'grn2', ask: 'amb2', bang: 'wht', weak: 'amb2', cross: 'red2', env: 'cr1' }[p.kind] || 'wht';
        const ring = ['..kkkkk..', '.kfffffk.', 'kfffffffk', 'kfffffffk', 'kfffffffk', 'kfffffffk', 'kfffffffk', '.kfffffk.', '..kkkkk..'];
        for (let j = 0; j < 9; j++) for (let i = 0; i < 9; i++) { const ch = ring[j][i]; if (ch === '.') continue; c.fillStyle = PAL[ch === 'k' ? 'ol' : fill]; c.fillRect(x - 4 + i, y - 4 + j, 1, 1); }
        c.fillStyle = PAL.ol; c.fillRect(x, y + 5, 1, 2);
        if (p.kind === 'tick') { c.fillStyle = PAL.wht; for (const [i, j] of [[-2, 0], [-1, 1], [0, 2], [1, 1], [2, 0], [3, -1], [-2, 1], [0, 1]]) c.fillRect(x + i, y + j, 1, 1); }
        else if (p.kind === 'cross') { c.fillStyle = PAL.wht; for (let i = -2; i <= 2; i++) { c.fillRect(x + i, y + i, 1, 1); c.fillRect(x + i, y - i, 1, 1); } }
        else if (p.kind === 'env') { c.fillStyle = PAL.cr3; c.fillRect(x - 3, y - 2, 7, 1); c.fillRect(x - 2, y - 1, 1, 1); c.fillRect(x + 2, y - 1, 1, 1); c.fillRect(x - 1, y, 3, 1); c.fillStyle = PAL.red2; c.fillRect(x, y + 1, 1, 1); }
        else drawText(c, p.kind === 'ask' ? '?' : '!', x - 1, y - 2, 1, PAL[p.kind === 'bang' ? 'red3' : 'ol']);
      }
    }
    lastUI = { plates, bubbles };
    if (hover) drawHoverCard(c, state, t, plates);
  }

  function drawHoverCard(c, state, t, plates) {
    const lines = [];
    let col;
    if (hover === 'human') {
      const hum = state.human || {};
      col = HUMAN_COLOR;
      const nm = hum.name || 'You';
      lines.push([nm.toLowerCase() === 'you' ? 'your desk' : nm + ', your desk', PAL.cr1]);
      if (t < humanFx.replyUntil) lines.push(['reading the reply', PAL.wht]);
      const open = (hum.questions || []).filter((q) => q.status === 'open');
      if (hum.openCount) {
        lines.push([hum.openCount + (hum.openCount === 1 ? ' question for you' : ' questions for you'), PAL.wht]);
        for (const q of open.slice(0, 3)) lines.push([(q.by ? nameOfAgent(state, q.by) + ': ' : '') + String(q.question || ''), PAL.cr2]);
        if (open.length > 3) lines.push(['+' + (open.length - 3) + ' more', PAL.mt1]);
      }
      if (hum.queuedCount) lines.push([hum.queuedCount + (hum.queuedCount === 1 ? ' comment waits for the editor' : ' comments wait for the editor'), PAL.cr2]);
      const wl = humanLine({ waiting: hum.waiting });
      if (wl) lines.push([wl, PAL.amb1]);
      if (lines.length === 1) lines.push(['nothing needs you right now', PAL.mt1]);
    } else {
      const a = state.agents.find((q) => q.id === hover);
      if (!a) return;
      col = a.color;
      const act = getActivity(state, a);
      const el = fmtElapsed(act.since != null ? Date.now() - act.since : null);
      lines.push([a.name + '  ' + (ROLE_WORD[a.role] || a.role || ''), PAL.cr1]);
      lines.push([act.phase + (el ? '  ' + el : ''), PAL.wht]);
      const what = plateText(act);
      if (what && what.toLowerCase() !== act.phase) lines.push([what, PAL.cr2]);
      if (act.phase === 'waiting') { const w = waitTarget(state, a, act); if (w) lines.push(['waiting for ' + nameOfAgent(state, w), PAL.cr2]); }
      const tl = totalsLine(a.role, act.totals || {});
      if (tl) lines.push([tl, PAL.mt1]);
    }
    const L = lines.map(([s, cc]) => [clipText(asciify(s), 150), cc]);
    let wf = 0;
    for (const [s] of L) wf = Math.max(wf, textW(s));
    const w = wf + 8, hh = L.length * 7 + 4;
    const f = hover === 'human' ? humanFig : sprites.get(hover);
    if (!f || !f.body) return;
    let x = f.body.x + f.body.w + 4;
    if (x + w > CROP.x + CROP.w - 2) x = f.body.x - w - 4;
    x = Math.max(CROP.x + 2, Math.min(CROP.x + CROP.w - w - 2, x));
    let y = Math.round(f.body.y + f.body.h / 2 - hh / 2);
    y = Math.max(CROP.y + 2, Math.min(CROP.y + CROP.h - hh - 2, y));
    c.fillStyle = col; c.fillRect(x - 1, y - 1, w + 2, hh + 2);
    c.fillStyle = PAL.ol; c.fillRect(x, y, w, hh);
    L.forEach(([s, cc], i) => drawText(c, s, x + 4, y + 3 + i * 7, 1, cc));
  }

  // ---------------------------------------------------------------------------
  // accessible text: who is where, doing what
  function describe(state) {
    const parts = [];
    const where = { internet: 'at the computer', drawer: 'at the filing cabinet', table: 'at the stand-up spot with the team', board: 'at the round board' };
    if (state.status === 'running') parts.push(state.round ? `Round ${state.round}${state.maxRounds ? ' of ' + state.maxRounds : ''}.` : 'The team is getting ready.');
    else if (state.status === 'finished') parts.push('The research has finished; the team is back at their desks.');
    else parts.push('No research is running; the team is at their desks.');
    for (const a of state.agents) {
      const sp = sprites.get(a.id);
      const tg = sp && sp.target;
      let w = 'at the desk';
      if (tg) {
        if (tg.place.startsWith('desk:') && tg.place !== 'desk:' + a.id) w = 'at the desk of ' + nameOfAgent(state, tg.place.slice(5));
        else if (tg.place === 'desk:' + a.id) w = state.status === 'running' && (state.agentStates[a.id] || {}).place === 'internet' ? where.internet : 'at the desk';
        else w = where[tg.place] || 'at the desk';
        if (sp.errand) { const st = sp.errand.steps[sp.errand.i]; if (st && st.status) w = st.status; }
      }
      const act = getActivity(state, a);
      const doing = state.status === 'finished' ? resultLine(state, a, act) : state.status === 'running' ? plateText(act) : '';
      parts.push(`${a.name} (${ROLE_WORD[a.role] || a.role}): ${w}${doing ? ', ' + doing : ''}.`);
    }
    const hl = humanLine(state.human);
    parts.push(`${(state.human && state.human.name) || 'You'}: ${hl || 'at your desk'}.`);
    parts.push(`Filing cabinet: ${state.noteOrder.length} note${state.noteOrder.length === 1 ? '' : 's'}.`);
    if (state.score != null) parts.push(`Score on the board: ${state.score} of 10.`);
    return parts.join(' ');
  }
  function updateDesc(state, t) {
    if (t - descAt < 1) return;
    descAt = t;
    const s = describe(state);
    if (s !== descText) { descText = s; desc.textContent = s; }
  }

  // ---------------------------------------------------------------------------
  // the loop
  // The backdrop behind the room: a field in the panel's own grey that brightens around the room and a soft shadow on the
  // "table" under the floor slab, so the room sits in the panel instead of floating on a flat colour.
  // Drawn in room pixels with ordered dithering (the usual pixel-art way to make a gradient), cached per size.
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  // neutral greys of the app's own surfaces, so the picture belongs to the panel in light and in dark
  const BACK = {
    dark: { ramp: ['#1c1c1f', '#222225', '#28282c', '#2f2f34', '#37373c', '#404046'], shadow: '#111114' },
    light: { ramp: ['#e3e5eb', '#e9eaef', '#eff0f4', '#f5f5f8', '#fafafb', '#ffffff'], shadow: '#c6c9d2' },
  };
  const darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  let backCv = null, backKey = '';
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  function backdrop() {
    const kk = Math.max(1, k);
    const padX = Math.ceil(ox / kk), padY = Math.ceil(oy / kk);
    const w = CROP.w + 2 * padX + 1, hh = CROP.h + 2 * padY + 1;
    const mode = !darkMq || darkMq.matches ? 'dark' : 'light';
    const key = [w, hh, mode].join('|');
    if (key !== backKey) {
      backKey = key;
      backCv = makeCanvas(w, hh);
      const g = backCv.getContext('2d');
      const img = g.createImageData(w, hh);
      const ramp = BACK[mode].ramp.map(rgb), sh = rgb(BACK[mode].shadow);
      const [fx, fy] = P(GX / 2, GY / 2);                      // middle of the floor
      const cx = fx - CROP.x + padX, cy = fy - CROP.y + padY;
      const a = (GX + GY) * 8, b = (GX + GY) * 4;              // half-diagonals of the floor diamond
      for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) {
        const th = (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
        // glow: brightest behind the room, falling off towards the corners of the panel
        const dx = (x - cx) / (a * 1.45), dy = (y - (cy - 26)) / (b * 2.5);
        const v = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy)) * (ramp.length - 1);
        let c = ramp[Math.min(ramp.length - 1, Math.floor(v + th))];
        // shadow: the floor diamond, a little larger and lower, with a dithered edge
        const m = Math.abs(x - cx) / (a + 16) + Math.abs(y - (cy + 15)) / (b + 8);
        if ((1 - m) / 0.16 > th) c = sh;
        const i = (y * w + x) * 4;
        img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
    return { cv: backCv, x: ox - padX * kk, y: oy - padY * kk, kk };
  }
  function present() {
    dctx.setTransform(1, 0, 0, 1, 0, 0);
    dctx.imageSmoothingEnabled = false;
    dctx.clearRect(0, 0, devW, devH);
    const bk = backdrop();
    dctx.drawImage(bk.cv, 0, 0, bk.cv.width, bk.cv.height, bk.x, bk.y, bk.cv.width * bk.kk, bk.cv.height * bk.kk);
    dctx.drawImage(world, CROP.x, CROP.y, CROP.w, CROP.h, ox, oy, CROP.w * k, CROP.h * k);
  }
  function frameOnce(dt) {
    if (!room) return;
    const state = getState();
    const t = nowS();
    update(dt);
    renderWorld(state, t);
    present();
    updateDesc(state, t);
  }
  /** how soon the next frame is needed (ms), or -1 for "only when something happens" */
  function nextDelay(state) {
    let moving = false, busy = false;
    for (const sp of sprites.values()) {
      if (sp.walking || sp.errand) moving = true;
      if (sp.target && sp.target.pose && sp.target.pose !== 'sitIdle' && sp.target.pose !== 'stand') busy = true;
    }
    const waiting = state.human && state.human.waiting;
    if (reduceMotion) return waiting || pops.length || said.size ? 1000 : 30000;
    if (moving || pops.length || timeline.length || drawer.some((v, i) => v !== drawerT[i]) || hover) return 33;
    if (busy || said.size) return 100;
    return 400;
  }
  const canRun = () => !destroyed && visible && !document.hidden;
  function schedule(delay) {
    if (timer != null) { clearTimeout(timer); timer = null; }
    if (raf != null) { cancelAnimationFrame(raf); raf = null; }
    if (!canRun()) { wasHidden = true; return; }
    timer = setTimeout(() => { timer = null; raf = requestAnimationFrame(frame); }, Math.max(0, delay));
  }
  function wake() { schedule(0); }
  function frame() {
    raf = null;
    if (destroyed) return;
    if (!room) { build(); lastT = nowS(); }
    const t = nowS();
    let dt = Math.min(0.1, Math.max(0, t - lastT));
    lastT = t;
    if (wasHidden) { wasHidden = false; for (const sp of sprites.values()) { finishErrand(sp); sp.snap = true; } dt = 0; }
    try { frameOnce(dt); } catch (e) { console.warn('office: frame failed', e); }
    schedule(nextDelay(getState()));
  }

  // ---------------------------------------------------------------------------
  // pointer: who is under it
  function worldPoint(ev) {
    const r = canvas.getBoundingClientRect();
    const px = (ev.clientX - r.left) * (devW / r.width), py = (ev.clientY - r.top) * (devH / r.height);
    return [(px - ox) / k + CROP.x, (py - oy) / k + CROP.y];
  }
  function whoAt(ev) {
    const [x, y] = worldPoint(ev);
    const inR = (b, m = 1) => b && x >= b.x - m && x <= b.x + b.w + m && y >= b.y - m && y <= b.y + b.h + m;
    if (lastUI) for (const p of lastUI.plates) if (inR(p, 0)) return p.id;
    let best = null, bd = Infinity;
    for (const f of [...sprites.values(), humanFig]) {
      if (!inR(f.body)) continue;
      const d = Math.abs(x - (f.body.x + f.body.w / 2)) + Math.abs(y - (f.body.y + f.body.h / 2));
      if (d < bd) { bd = d; best = f.id; }
    }
    if (!best && room) {
      const hd = room.humanDesk;
      if (x >= hd.sx && x <= hd.sx + hd.w && y >= hd.sy && y <= hd.sy + hd.h) best = 'human';
    }
    return best;
  }
  const onClick = (ev) => { const id = whoAt(ev); if (id) onAgentClick(id); };
  const onMove = (ev) => {
    const id = whoAt(ev);
    if (id !== hover) { hover = id; wake(); }
    canvas.style.cursor = hover ? 'pointer' : 'default';
  };
  const onLeave = () => { if (hover) { hover = null; wake(); } };
  canvas.addEventListener('click', onClick);
  canvas.addEventListener('mousemove', onMove);
  canvas.addEventListener('mouseleave', onLeave);
  const onVis = () => { if (document.hidden) schedule(0); else wake(); };
  document.addEventListener('visibilitychange', onVis);
  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((es) => { const v = es[es.length - 1].isIntersecting; if (v !== visible) { visible = v; wake(); } }, { threshold: 0 })
    : null;
  if (io) io.observe(canvas);
  const onReduce = () => { reduceMotion = !!(mqReduce && mqReduce.matches); for (const sp of sprites.values()) { finishErrand(sp); sp.snap = true; } wake(); };
  if (mqReduce && mqReduce.addEventListener) mqReduce.addEventListener('change', onReduce);

  // ---------------------------------------------------------------------------
  // events
  const pop = (kind, x, y, dur, extra = {}) => pops.push({ kind, x, y, t0: nowS(), dur, ...extra, ...(extra.text ? { text: clipText(asciify(extra.text), 90) } : {}) });
  const headOf = (id) => {
    const f = id === 'human' ? humanFig : sprites.get(id);
    if (f && f.body) return [f.body.x + f.body.w / 2, f.body.y - 6];
    if (f) { const [X, Y] = P(f.x, f.y); return [X, Y - 40]; }
    return null;
  };
  const cabTop = () => P(CAB.x0 + CAB.sx / 2, CAB.sy / 2, CAB.h + 15);
  const designOf = (id) => designs[id] || null;
  const agentByDesign = (state, d) => state.agents.find((a) => designs[a.id] === d) || null;

  function fileNote(id, state) {
    const sp = sprites.get(id);
    if (!sp || reduceMotion || !room) { counterFlash = 0.6; return; }
    if (sp.errand && sp.errand.kind === 'file' && !sp.errand.steps[0].fired) { sp.errand.count++; carrying++; return; }
    if (sp.errand) finishErrand(sp);
    const n = state.noteOrder.length;
    const spot = SPOTS.drawer[[...sprites.values()].filter((q) => q.errand && q.errand.kind === 'file').length % 2];
    const d = n % 4;
    carrying++;
    startErrand(id, 'file', [{
      to: spot, pose: 'file', dur: 1.5, status: 'filing a note',
      start: () => { drawerT[d] = 1; },
      at: [[1.3, () => { drawerT[d] = 0; }, 'c']],
      done: (e) => { carrying = Math.max(0, carrying - e.count); counterFlash = 0.6; drawerT[d] = 0; const [x, y] = cabTop(); pop('text', x, y - 4, 1.3, { text: '+' + e.count, col: 'amb1' }); },
    }], { carry: 'note' });
  }
  function bringToHuman(id, n) {
    const sp = sprites.get(id);
    if (!sp || reduceMotion || !room) { humanFx.lookUntil = nowS() + 3; return; }
    if (sp.errand && sp.errand.kind === 'ask' && !sp.errand.steps[0].fired) { sp.errand.count += n; asksInFlight += n; return; }
    if (sp.errand) finishErrand(sp);
    asksInFlight += n;
    startErrand(id, 'ask', [{
      to: SPOTS.human[0], pose: 'drop', dur: 1.4, status: 'asking you',
      done: (e) => { asksInFlight = Math.max(0, asksInFlight - e.count); humanFx.lookUntil = nowS() + 4; const hp = headOf('human'); if (hp) pop('bang', hp[0], hp[1] - 4, 2.2); },
    }], { carry: 'env', count: n });
  }
  function deliverDraft(state, toDesign) {
    const ed = agentByDesign(state, 'editor');
    const sp = ed && sprites.get(ed.id);
    const d = deskOf(toDesign);
    if (!sp || !d || reduceMotion || !room) { if (d) papers.set(toDesign, [{ col: 'amb2', until: nowS() + 25 }]); return; }
    if (sp.errand && !sp.errand.cosmetic) return;
    if (sp.errand) finishErrand(sp);
    const to = visitSpot(d, 0);
    startErrand(ed.id, 'deliver', [{
      to, pose: 'file', dur: 1.1, status: toDesign === 'judge' ? 'bringing the draft to the judge' : 'bringing the draft',
      done: () => { const l = (papers.get(toDesign) || []).concat({ col: 'amb2', until: nowS() + 25 }); papers.set(toDesign, l.slice(-3)); },
    }], { carry: 'note' });
  }

  const api = {
    /** A freshly arrived event: fold it, then show it. */
    live(ev, state) {
      foldOffice(fold, ev);
      const d = ev && ev.data && typeof ev.data === 'object' ? ev.data : {};
      const who = typeof ev.agent === 'string' ? ev.agent : null;
      const t = nowS();
      if (state.agents !== agentsRef) { agentsRef = state.agents; designs = assignDesigns(state.agents); }
      switch (ev.type) {
        case 'agent.said': {
          if (!who || typeof d.text !== 'string') break;
          let text = d.text.replace(/\s+/g, ' ').trim();
          const to = typeof d.to === 'string' && d.to !== 'all' ? nameOfAgent(state, d.to) : '';
          if (to) text = '@' + to + ' ' + text;
          said.set(who, { text, t0: t, life: Math.min(8, 3.5 + text.length * 0.03) });
          break;
        }
        case 'note.saved': if (who) fileNote(who, state); break;
        case 'note.reviewed': {
          const hp = headOf(who || agentByDesign(state, 'skeptic')?.id);
          if (hp) pop(d.verdict === 'keep' ? 'tick' : d.verdict === 'reject' ? 'cross' : 'weak', hp[0], hp[1], 1.6);
          break;
        }
        case 'notes.unused': {
          const [x, y] = cabTop();
          const picked = Array.isArray(d.picked) ? d.picked.length : 0;
          pop(picked ? 'tick' : 'ask', x, y - 6, 2.4);
          if (picked) pop('text', x, y - 16, 2.4, { text: picked + ' picked', col: 'cr1' });
          drawerT[1] = 1; timeline.push({ at: t + 1.2, fn: () => { drawerT[1] = 0; } });
          break;
        }
        case 'followup.asked': { const hp = headOf(who); if (hp) pop('ask', hp[0], hp[1], 2.2); break; }
        case 'judge.verdict': {
          const id = who || agentByDesign(state, 'judge')?.id;
          const f = sprites.get(id);
          if (f) { const [X, Y] = P(f.x, f.y); pop('text', X, Y - 46, 3.6, { text: (typeof d.score === 'number' ? d.score : '?') + '/10', col: 'wht', fill: d.done ? 'grn3' : 'amb3', owner: id }); }
          break;
        }
        case 'report.updated': {
          if (who && designOf(who) !== 'editor') break;
          // the reader comes over to read it, or gets it brought to their desk
          timeline.push({ at: t + 0.8, fn: () => {
            const s = getState();
            const rd = agentByDesign(s, 'reader');
            const rt = rd && sprites.get(rd.id) && sprites.get(rd.id).target;
            if (rt && rt.place === 'desk:' + rd.id && s.status === 'running') deliverDraft(s, 'reader');
          } });
          break;
        }
        case 'agent.status': {
          if (who && designOf(who) === 'judge' && /^judging/i.test(String(d.text || ''))) deliverDraft(state, 'judge');
          break;
        }
        case 'human.asked': {
          const by = typeof d.by === 'string' ? d.by : who;
          const asker = (by && sprites.get(by)) ? by : (agentByDesign(state, 'editor') || {}).id;
          if (asker) bringToHuman(asker, 1); else humanFx.lookUntil = t + 3;
          break;
        }
        case 'human.answered': case 'human.commented': case 'human.context': {
          humanFx.typeUntil = t + 2.2;
          const hp = headOf('human'); if (hp) pop('tick', hp[0], hp[1] - 4, 1.8);
          break;
        }
        case 'human.skipped': { const hp = headOf('human'); if (hp) pop('text', hp[0], hp[1] - 4, 1.6, { text: 'SKIPPED', col: 'cr2' }); break; }
        case 'human.resolved': {
          humanFx.replyUntil = t + 4.5;
          const hp = headOf('human'); if (hp) pop('env', hp[0], hp[1] - 4, 2.4);
          break;
        }
        default: break;
      }
      wake();
    },
    /** An event from the history (replay, catching up): fold it, no animation. */
    backlog(ev) {
      foldOffice(fold, ev);
      if (ev && typeof ev.agent === 'string') { const sp = sprites.get(ev.agent); if (sp) { if (sp.errand) finishErrand(sp); sp.snap = true; } }
      wake();
    },
    reset() {
      for (const sp of sprites.values()) sp.errand = null;
      sprites.clear();
      fold = newFold();
      said.clear(); pops = []; timeline.length = 0; papers.clear();
      carrying = 0; asksInFlight = 0; counterFlash = 0;
      drawer.fill(0); drawerT.fill(0);
      humanFx.lookUntil = humanFx.typeUntil = humanFx.replyUntil = 0;
      agentsRef = null; lastOff.clear(); descAt = 0;
      wake();
    },
    snapAll() { for (const sp of sprites.values()) { finishErrand(sp); sp.snap = true; } wake(); },
    setFilter(id) { filter = id; wake(); },
    // ---- debug / test hooks ----
    setHour(hr) { debugHour = hr == null ? null : Number(hr); wake(); },
    setReducedMotion(v) { reduceMotion = !!v; for (const sp of sprites.values()) { finishErrand(sp); sp.snap = true; } wake(); },
    info() {
      return {
        scale: k, dpr, crop: CROP, night: nightAt(debugHour != null ? debugHour : new Date().getHours() + new Date().getMinutes() / 60), reduceMotion,
        phase: fold.phase, verdict: fold.verdict, carrying, asksInFlight,
        sprites: Object.fromEntries([...sprites].map(([id, s]) => [id, { x: +s.x.toFixed(2), y: +s.y.toFixed(2), dir: s.dir, seated: s.seated, walking: s.walking, place: s.target && s.target.place, errand: s.errand && s.errand.kind }])),
        desc: descText,
      };
    },
    /** renders one frame now and returns a PNG data URL of the canvas */
    snapshot() { build(); resize(); frameOnce(0); return canvas.toDataURL('image/png'); },
    /** feeds an event as if it had just arrived (uses the current state) */
    poke(ev) { build(); api.live(ev, getState()); },
    /** average ms per frame over n synchronous frames */
    bench(n = 30) { build(); const t0 = performance.now(); for (let i = 0; i < n; i++) frameOnce(0.033); return (performance.now() - t0) / n; },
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
      desc.remove();
    },
  };
  if (qp.has('hour') || qp.has('officedebug')) window.__office = api;
  resize();
  // build the room after the first paint of the page, then draw
  setTimeout(() => { build(); wake(); }, 0);
  return api;
}
