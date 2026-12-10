// The room of the isometric office: geometry, the static background (walls, floor, rug,
// wall fixtures), the furniture as depth-sortable objects, and the live wall details
// (round board, note counter, clock). Original pixel art, modelled loosely on a real studio:
// a white desk island under a ring pendant, a dark wooden desk for the person, a warm floor
// lamp in the back corner, shelving under a big dark picture, plenty of plants.
//
// Floor units: gx runs down-right along the right wall, gy runs down-left along the left wall.
//   right wall (gy=0): lamp corner | shelf A | shelf B (big picture above both) | filing cabinet | shelf C | sideboard + round board
//   left wall (gx=0):  lamp corner | tote bags | glazed double doors | black rack + clock | window (white desk, low black cart)
//   floor: the island in the middle (3 seats per long side), the person's dark desk front-left, a rug by the island,
//          the blue plant trolley front-left, a tall plant front-right.
import { Layer, makeCanvas, checkMap } from './iso-pix.js';
import { PAL, M } from './iso-palette.js';
import { drawText as fontText, textW } from './office-font.js';

export const LW = 448, LH = 280, OX = 216, OY = 99, GX = 11, GY = 10, WH = 78;
export const P = (gx, gy, z = 0) => [OX + (gx - gy) * 16, OY + (gx + gy) * 8 - z];
/** the part of the world canvas the room (and its labels) use: the canvas is cropped to it */
export const CROP = { x: 50, y: 2, w: 350, h: 274 };

const MON = ['bk1', 'bk2', 'bk3'];

export function box(L, x0, y0, z0, sx, sy, sz, t) {
  const x1 = x0 + sx, y1 = y0 + sy, z1 = z0 + sz;
  L.poly([P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], t[1]);
  L.poly([P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], t[2]);
  L.poly([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], t[0]);
}
export function faceSW(L, yf, xa, xb, za, zb, col) { L.poly([P(xa, yf, za), P(xb, yf, za), P(xb, yf, zb), P(xa, yf, zb)], col); }
export function faceSE(L, xf, ya, yb, za, zb, col) { L.poly([P(xf, ya, za), P(xf, yb, za), P(xf, yb, zb), P(xf, ya, zb)], col); }
function flat(L, x0, y0, x1, y1, z, col) { L.poly([P(x0, y0, z), P(x1, y0, z), P(x1, y1, z), P(x0, y1, z)], col); }

function paintSW(L, yf, xa, xb, za, zb, fn) {
  const T = new Layer(LW, LH); faceSW(T, yf, xa, xb, za, zb, 'ol');
  for (let Y = 0; Y < LH; Y++) for (let X = 0; X < LW; X++) {
    if (!T.d[Y * LW + X]) continue;
    const g = (X + 0.5 - OX) / 16 + yf, z = OY + (g + yf) * 8 - (Y + 0.5);
    const c = fn((g - xa) / (xb - xa), (z - za) / (zb - za), g, z, X, Y);
    if (c) L.set(X, Y, c);
  }
}
function paintSE(L, xf, ya, yb, za, zb, fn) {
  const T = new Layer(LW, LH); faceSE(T, xf, ya, yb, za, zb, 'ol');
  for (let Y = 0; Y < LH; Y++) for (let X = 0; X < LW; X++) {
    if (!T.d[Y * LW + X]) continue;
    const g = xf - (X + 0.5 - OX) / 16, z = OY + (xf + g) * 8 - (Y + 0.5);
    const c = fn((g - ya) / (yb - ya), (z - za) / (zb - za), g, z, X, Y);
    if (c) L.set(X, Y, c);
  }
}

function spriteFrom(fn, outline = true) {
  const L = new Layer(LW, LH);
  fn(L);
  return (outline ? L.outlined() : L).crop();
}
const blit = (ctx, s) => ctx.drawImage(s.canvas, s.x, s.y);

function facePixels(kind, fixed, a, b, za, zb) {
  const L = new Layer(LW, LH);
  if (kind === 'SW') faceSW(L, fixed, a, b, za, zb, 'scr'); else faceSE(L, fixed, a, b, za, zb, 'scr');
  const out = [];
  for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
    if (!L.d[y * LW + x]) continue;
    let g, z, u;
    if (kind === 'SW') { g = (x + 0.5 - OX) / 16 + fixed; z = OY + (g + fixed) * 8 - (y + 0.5); u = (g - a) / (b - a); }
    else { g = fixed - (x + 0.5 - OX) / 16; z = OY + (fixed + g) * 8 - (y + 0.5); u = (b - g) / (b - a); }
    out.push({ x, y, u, r: Math.floor(zb - z) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layout
export const ISLAND = { x0: 4.4, y0: 4.75, len: 1.8, dep: 0.9, n: 3 };
export const FAR_Y = 4.3, NEAR_Y = 7.0, CORR = 1.3;
// the near side (monitors facing us) belongs to the people whose screens matter: both scouts and the editor
export const DESKS = [
  { id: 'scoutA', side: 'near', i: 0, prop: 'globe', plant: 'fern' },
  { id: 'editor', side: 'near', i: 1, prop: 'pencils' },
  { id: 'scoutB', side: 'near', i: 2, prop: 'cactus', jacket: true },
  { id: 'skeptic', side: 'far', i: 0, prop: 'folders' },
  { id: 'judge', side: 'far', i: 1, prop: 'hourglass', plant: 'leafBig' },
  { id: 'reader', side: 'far', i: 2, prop: 'books', plant: 'plantBush' },
];
for (const d of DESKS) {
  d.x0 = ISLAND.x0 + d.i * ISLAND.len;
  d.y0 = d.side === 'far' ? ISLAND.y0 : ISLAND.y0 + ISLAND.dep;
  // near side: the sitter sits a little left of the middle and the monitor stands a little right,
  // so the screen stays visible over the sitter's shoulder
  d.seat = { x: d.x0 + ISLAND.len / 2 - (d.side === 'near' ? 0.36 : 0), y: d.side === 'far' ? FAR_Y : NEAR_Y, dir: d.side === 'far' ? 'SW' : 'NE' };
  d.mx = d.x0 + ISLAND.len / 2 + (d.side === 'near' ? 0.32 : 0);
}
export const HUMAN = { x0: 2.0, y0: 6.6, sx: 1.1, sy: 2.4, seat: { x: 1.45, y: 7.95, dir: 'SE' } };
export const TRAY = { x: HUMAN.x0 + 0.85, y: HUMAN.y0 + 1.0 };
export const CAB = { x0: 4.65, sx: 1.2, sy: 0.6, h: 46 };
export const PLANT = { x: 10.45, y: 6.95 };
const LAMP = { x: 0.45, y: 0.45, z: 58 };
export const PENDANT = { x: 7.1, y: 5.6, z: 72 };
const SHELVES = [[1.3, 2.9], [2.95, 4.55], [5.95, 7.55]];
export const BOARD = [7.95, 10.95, 34, 64];
const PICTURE = [1.25, 4.65, 48, 76];
export const RUG = [4.0, 7.55, 6.3, 8.85];
const WIN = [5.0, 7.6, 24, 62];
const WDESK = { x0: 0.06, y0: 5.05, sx: 0.85, sy: 1.5 };
const CART = { x0: 0.1, y0: 6.72, sx: 0.72, sy: 0.75 };
const TROLLEY = { x0: 0.3, y0: 9.0, sx: 1.2, sy: 0.85 };
const SIDEBOARD = { x0: 8.3, sx: 1.2, sy: 0.55 };

/** Standing spots: [x, y, facing]. The places of the protocol map onto these. */
export const SPOTS = {
  // the round board (right wall, over the sideboard)
  board: [[9.0, 1.3, 'NE'], [10.15, 1.3, 'NE'], [8.2, 1.45, 'NE'], [10.4, 2.0, 'NW']],
  // the white filing cabinet (the drawer)
  drawer: [[5.25, 1.3, 'NE'], [5.95, 1.45, 'NE'], [4.55, 1.45, 'NE'], [5.25, 2.0, 'NE']],
  // the stand-up spot on the rug by the island, facing its middle
  // (spread so that nobody hides anybody: each spot has its own column on screen)
  // (a gentle arc in front of the island, about 26 px apart on screen, so nobody hides anybody)
  table: [[5.58, 8.83, 'SE'], [6.59, 8.21, 'SW'], [4.26, 9.14, 'SE'], [7.5, 7.5, 'SW'], [9.3, 7.6, 'SW']],
  // in front of the person's desk, handing over a question
  human: [[3.5, 7.75, 'NW'], [3.55, 8.5, 'NW']],
  // the tall plant (front right)
  plant: [[10.5, 7.75, 'NE']],
  // a stretch by the window
  stretch: [[3.2, 5.6, 'SW'], [9.95, 3.3, 'SW']],
  // the coffee machine on the sideboard
  coffee: [[8.95, 1.3, 'NE']],
};
/** where someone stands when visiting another person's desk (handing over a page, reading along) */
export function visitSpot(d, k = 0) {
  if (d.side === 'near') return [d.seat.x + (k % 2 ? -0.62 : 0.62), d.seat.y + 0.5, k % 2 ? 'NE' : 'NW'];
  return [d.seat.x + (k % 2 ? -0.62 : 0.62), d.seat.y - 0.45, k % 2 ? 'SE' : 'SW'];
}
/** a desk-top point for papers handed over */
export function deskPaperPoint(d) { return d.side === 'near' ? [d.x0 + 0.5, d.y0 + 0.28] : [d.x0 + 1.2, d.y0 + 0.3]; }

// ---------------------------------------------------------------------------
// small prop maps (outlined automatically)
const PROPS = {
  globe: { rows: ['..bbb..', '.bBBgB.', 'bBggBBc', 'BBgBBcc', '.BBBcc.', '..ccc..', '...m...', '..mmm..'], tok: { b: 'blu1', B: 'blu2', c: 'blu3', g: 'grn2', m: 'mt2' } },
  cactus: { rows: ['...g...', '.g.gG..', '.g.gG.g', '.ggGG.g', '..gGGgG', '...gG..', '.rrrrr.', '.rRRRr.', '..rrr..'], tok: { g: 'pl2', G: 'pl3', r: 'tc2', R: 'tc1' } },
  folders: { rows: ['......yy', '.rrrrryy', 'RRRRRRRr', 'ccccccc.', 'rrrrrrrr', 'RRRRRRRr', 'ccccccc.', 'rrrrrrrr'], tok: { r: 'red3', R: 'red2', c: 'cr1', y: 'amb1' } },
  pencils: { rows: ['.y..p.', '.y.bp.', '.yyb..', 'aaaaa.', 'aAAAq.', 'aAAAq.', 'aAAAq.', '.qqq..'], tok: { y: 'amb1', p: 'pnk2', b: 'blu2', a: 'amb2', A: 'amb1', q: 'amb3' } },
  books: { rows: ['.........', 'bbbbbb...', 'BBBBBBb..', 'pppppppcc', 'PPPPPPpcc', 'ccccccc..'], tok: { b: 'blu3', B: 'blu2', p: 'pnk3', P: 'pnk2', c: 'cr1' } },
  hourglass: { rows: ['vvvvv', '.aaa.', '..a..', '..s..', '.sss.', 'vvvvv'], tok: { v: 'vio3', a: 'amb2', s: 'amb1' } },
  bottle: { rows: ['.k.', 'bbb', 'bBb', 'bBb', 'bBb', 'bbb'], tok: { k: 'dk', b: 'vio2', B: 'vio1' } },
  plantTall: {
    rows: [
      '.......gG.......',
      '......gGGg......',
      '.....gGGgd..gg..',
      '......gGd..gGGg.',
      '..gg...d..gGGgd.',
      '.gGGg..d...gGgd.',
      'gGGGgd.d....d...',
      '.gGggd.d...d....',
      '..ddd..dd..d.gg.',
      '........d.d.gGGg',
      '..gGg...dd.gGGgd',
      '.gGGgg..d..d.dd.',
      '..gggdd.dd......',
      '....dd...d......',
      '.........d......',
    ], tok: { g: 'pl2', G: 'pl1', d: 'pl3' },
  },
  plantBush: {
    rows: ['....g..g....', '..gGgggGg...', '.gGGggGGgg..', 'gGGgdgGgdgg.', 'gGgdgGGgdgdg', '.gdgGgggdgd.', '.ddgggdgdd..', '..dddddd....'],
    tok: { g: 'pl2', G: 'pl1', d: 'pl3' },
  },
  monstera: {
    rows: [
      '.......gg.............',
      '.....gGGGg.....gg.....',
      '....gGG.GGg..gGGGg....',
      '...gGGg.gGGggGG.GGg...',
      '..gGGGGgdgGGgGg.gGGg..',
      '.gGg.GGgdgGgdgGGGGgg..',
      '.gGg.Ggd.dgd.dgG.GGgd.',
      '..gGGgd...d...dgGg.gd.',
      '...ggd..gg.d...dgGggd.',
      '.....d.gGGg.d...dggd..',
      '.gg..dgGG.Gg.d...dd...',
      'gGGg..dgGgGgd.d..gg...',
      'gG.Gg..dgggd..dgGGGg..',
      '.gGgGd..dd..d.gGG.Gg..',
      '..ggdd...d..dgGg.gd...',
      '....ddd..d.d..dggd....',
      '.......ddddd.dd.......',
      '.........ddd..........',
    ], tok: { g: 'pl2', G: 'pl1', d: 'pl3' },
  },
  // a tall leafy plant on a long stem, for the front-right corner
  treeTall: {
    rows: [
      '........gg..........',
      '......gGGGg..gg.....',
      '.....gGG.Gg.gGGg....',
      '..gg..gGgd.gGG.Gg...',
      '.gGGg...d..gGgGgd...',
      'gGG.Gg..d...ddd.....',
      '.gGgGd..d..d........',
      '..ggd.d.d.d...ggg...',
      '.......dddd..gGGGg..',
      '..ggg...dd..gGG.Gg..',
      '.gGGGg..d..d.gGgGd..',
      'gGG.GGd.d.d...ggd...',
      '.gGgGd..dd..........',
      '..ggd...d...gggg....',
      '........d..gGGGGg...',
      '...gg...d.gGG..Gg...',
      '..gGGg..dd.gGgGgd...',
      '.gG.Ggd.d...gddd....',
      '..gGgd..d..d........',
      '...dd...dd.d........',
      '........d...........',
      '........d...........',
      '........d...........',
      '........d...........',
    ], tok: { g: 'pl2', G: 'pl1', d: 'pl3' },
  },
  leafBig: {
    rows: ['....ggg....', '..gGGGGg...', '.gGGGGGGg..', 'gGGGdGGGGg.', 'gGGGdGGGgd.', '.gGGdGGgdd.', '..ggdggdd..', '....d......', '....d......', '...d.......'],
    tok: { g: 'pl2', G: 'pl1', d: 'pl3' },
  },
  fern: { rows: ['g...g...g', '.g.gGg.g.', 'gGgGgGgGg', '.gGgGgGg.', 'g.ggdgg.g', '...ddd...'], tok: { g: 'pl2', G: 'pl1', d: 'pl3' } },
  trail: { rows: ['gGg.', 'gdgG', '.dg.', '.g..', 'gGd.', '.d..', '.gG.', '..d.'], tok: { g: 'pl2', G: 'pl1', d: 'pl4' } },
};
for (const k in PROPS) checkMap('prop ' + k, PROPS[k].rows);
function stampAt(L, name, gx, gy, z) {
  const p = PROPS[name];
  const [X, Y] = P(gx, gy, z);
  const w = p.rows[0].length, h = p.rows.length;
  L.stamp(p.rows, Math.round(X - w / 2), Math.round(Y - h), p.tok, name);
}

// ---------------------------------------------------------------------------
// screens: what a monitor shows follows the owner's work
export function hash(n) { n = (n ^ 61) ^ (n >>> 16); n = n + (n << 3); n = n ^ (n >>> 4); n = Math.imul(n, 0x27d4eb2d); n = n ^ (n >>> 15); return (n >>> 0) / 4294967296; }
/** mode: off | idle | search | read | write | plan | review | judge */
export function drawScreen(ctx, px, mode, acc, t, seed) {
  const step = Math.floor(t * 2.2);
  for (const p of px) {
    let col = 'scr';
    const { u, r } = p;
    switch (mode) {
      case 'search': {
        // a search field with a blinking caret, then result lines with a moving highlight
        if (r === 1 && u > 0.08 && u < 0.86) col = u < 0.08 + 0.7 * (((step % 6) + 1) / 6) ? 'wht' : 'mt3';
        else if (r === 1 && u >= 0.86) col = acc[1];
        else if (r >= 4 && r % 2 === 0) {
          const li = (r - 4) / 2;
          const hot = li === step % 4;
          if (u > 0.06 && u < 0.16) col = hot ? acc[0] : acc[2];
          else if (u > 0.2 && u < 0.3 + 0.6 * hash(seed * 31 + li)) col = hot ? 'wht' : 'mt2';
        }
        break;
      }
      case 'read': {
        // a page scrolling past: a title strip, then text lines
        if (r === 0) col = acc[2];
        else if (r >= 2 && r % 2 === 0) {
          const li = (r - 2) / 2 + step;
          if (u > 0.08 && u < 0.2 + 0.72 * hash(seed * 17 + li)) col = li % 5 === 0 ? acc[0] : 'cr2';
        }
        break;
      }
      case 'write': {
        // lines being written, the last one grows, a caret blinks
        const lines = 5, cur = step % (lines * 3);
        const li = r >= 1 && (r - 1) % 2 === 0 ? (r - 1) / 2 : -1;
        if (li >= 0 && li < lines) {
          const full = 0.3 + 0.6 * hash(seed * 13 + li);
          const curLine = Math.floor(cur / 3);
          let len = li < curLine ? full : li === curLine ? full * ((cur % 3) + 1) / 3 : 0;
          if (u > 0.08 && u < 0.08 + len) col = li === 0 ? acc[0] : 'cr1';
          else if (li === curLine && u >= 0.08 + len && u < 0.14 + len && step % 2 === 0) col = acc[1];
        }
        break;
      }
      case 'plan': case 'review': case 'judge': {
        // a list with markers: questions, notes with verdicts, a score sheet
        if (r >= 1 && (r - 1) % 3 === 0) {
          const li = (r - 1) / 3;
          if (u > 0.08 && u < 0.18) col = mode === 'review' ? ['grn2', 'amb2', 'grn2', 'red2'][(li + step) % 4] : (li === step % 4 ? acc[0] : acc[1]);
          else if (u > 0.24 && u < 0.3 + 0.6 * hash(seed * 7 + li)) col = 'cr2';
        }
        break;
      }
      case 'idle': {
        if (r >= 1 && (r - 1) % 2 === 0) {
          const li = (r - 1) / 2;
          const len = 0.25 + 0.6 * hash(seed * 97 + li);
          if (u > 0.08 && u < len) col = li === 0 ? acc[0] : 'mt3';
        }
        break;
      }
      default:
        if (r === 1 && u < 0.18 && u > 0.05) col = 'mt3';
    }
    ctx.fillStyle = PAL[col];
    ctx.fillRect(p.x, p.y, 1, 1);
  }
}

// ---------------------------------------------------------------------------
// The warm wash of the corner floor lamp on the two walls (up to the ceiling line).
function washCol(d, X, Y, base) {
  const chk = (X + Y) % 2 === 0;
  if (d < 12) return 'amb1';
  if (d < 17) return chk ? 'amb1' : 'wa1';
  if (d < 30) return 'wa1';
  if (d < 36) return chk ? 'wa1' : 'wa2';
  if (d < 47) return 'wa2';
  if (d < 54) return chk ? 'wa2' : base;
  return null;
}
const washD = (u, z) => Math.hypot(u * 16, (z - 66) * 1.15);

function buildBackground(night, shadows) {
  const L = new Layer(LW, LH);
  box(L, -0.25, -0.25, -6, 0.25, GY + 0.25, WH + 6, ['cr1', 'cr3', 'cr2']);
  box(L, -0.25, -0.25, -6, GX + 0.25, 0.25, WH + 6, ['cr1', 'cr2', 'cr3']);
  box(L, 0, 0, -6, GX, GY, 6, ['cn1', 'cn2', 'cn3']);
  for (let X = 0; X < LW; X++) {
    const xc = X + 0.5;
    if (xc < OX && xc > OX - GY * 16) {
      const gy = (OX - xc) / 16, base = OY + gy * 8;
      for (let Y = Math.floor(base - WH); Y < base; Y++) {
        const z = base - (Y + 0.5);
        if (z <= 0 || z >= WH) continue;
        let col = 'wl2';
        if (z < 2.5) col = 'cr3';
        else if (z > WH - 1.5) col = washD(gy, z) < 40 ? 'wa1' : 'cr2';
        else col = washCol(washD(gy, z), X, Y, 'wl2') || 'wl2';
        L.set(X, Y, col);
      }
    }
    if (xc > OX && xc < OX + GX * 16) {
      const gx = (xc - OX) / 16, base = OY + gx * 8;
      for (let Y = Math.floor(base - WH); Y < base; Y++) {
        const z = base - (Y + 0.5);
        if (z <= 0 || z >= WH) continue;
        let col = 'wl1';
        if (z < 2.5) col = 'cr3';
        else if (z > WH - 1.5) col = washD(gx, z) < 40 ? 'wa1' : 'cr2';
        else col = washCol(washD(gx, z), X, Y, 'wl1') || 'wl1';
        if (gx < 0.06) col = 'wa1';
        L.set(X, Y, col);
      }
    }
  }
  // the warm light also reaches the ceiling: a glow on the top edge of both walls near the corner
  flat(L, -0.25, -0.25, 1.6, 0, WH, 'wa1'); flat(L, 1.6, -0.25, 2.8, 0, WH, 'wa2');
  flat(L, -0.25, 0, 0, 1.6, WH, 'wa1'); flat(L, -0.25, 1.6, 0, 2.8, WH, 'wa2');
  const inRect = (gx, gy, r, m = 0) => gx >= r[0] - m && gx <= r[2] + m && gy >= r[1] - m && gy <= r[3] + m;
  // invented rounded marks on the rug (not letters)
  const MARKS = [[0.16, 0.32, 'o'], [0.32, 0.32, 'n'], [0.48, 0.32, 'c'], [0.64, 0.32, 'n'], [0.8, 0.32, 'o'],
    [0.24, 0.68, 'c'], [0.4, 0.68, 'o'], [0.56, 0.68, 'n'], [0.72, 0.68, 'c']];
  const rw = RUG[2] - RUG[0], rh = RUG[3] - RUG[1];
  for (let Y = OY; Y < OY + (GX + GY) * 8; Y++) for (let X = OX - GY * 16; X < OX + GX * 16; X++) {
    const rx = X + 0.5 - OX, ry = Y + 0.5 - OY;
    const gx = (rx / 16 + ry / 8) / 2, gy = (ry / 8 - rx / 16) / 2;
    if (gx < 0 || gy < 0 || gx >= GX || gy >= GY) continue;
    let col = 'cn1';
    const n = hash(Math.floor(gx * 1.6) * 57 + Math.floor(gy * 1.6) * 131 + 7);
    if (n < 0.1 && (X + Y) % 4 === 0) col = 'cn2';
    if (hash(X * 31 + Y * 17) < 0.006) col = 'cn2';
    if (Math.abs(gx - 3.65) < 0.035 || Math.abs(gx - 7.3) < 0.035 || Math.abs(gy - 3.35) < 0.05 || Math.abs(gy - 6.7) < 0.05) col = 'cn2';
    let onRug = false;
    if (inRect(gx, gy, RUG)) {
      onRug = true;
      const e = Math.min(gx - RUG[0], RUG[2] - gx, gy - RUG[1], RUG[3] - gy);
      col = e < 0.09 ? 'rg3' : 'rg2';
      const u = (gx - RUG[0]) / rw, v = (gy - RUG[1]) / rh;
      for (const [mu, mv, k] of MARKS) {
        const du = (u - mu) * rw * 16, dv = (v - mv) * rh * 16;
        const r = Math.hypot(du * 0.9, dv);
        let hit = false;
        if (k === 'c') hit = r < 3.2;
        if (k === 'o') hit = r < 3.6 && r > 1.6;
        if (k === 'n') hit = (dv < 0 ? (r < 3.6 && r > 1.6) : (Math.abs(Math.abs(du) - 2.6) < 1.1 && dv < 3.4));
        if (hit) { col = (mv < 0.5) ? 'rg1' : 'cr1'; break; }
      }
    }
    if (gx < 0.12 || gy < 0.12) col = onRug ? 'rg3' : 'cn2';
    for (const s of shadows) if (inRect(gx, gy, s, 0.06)) { col = onRug ? 'rg3' : 'cn3'; break; }
    L.set(X, Y, col);
  }

  // --- left wall (gx = 0) ---
  // tote bags on a hook
  faceSE(L, 0, 1.68, 1.78, 46, 47.5, 'dk');
  L.line(...P(0, 1.52, 37), ...P(0, 1.7, 46), 'cr3'); L.line(...P(0, 1.9, 37), ...P(0, 1.74, 46), 'cr3');
  faceSE(L, 0, 1.45, 2.0, 22, 37.5, 'cr2');
  faceSE(L, 0, 1.5, 1.95, 23, 37, 'wht');
  L.line(...P(0, 1.88, 34), ...P(0, 1.76, 45), 'cr3'); L.line(...P(0, 2.28, 34), ...P(0, 1.8, 45), 'cr3');
  faceSE(L, 0, 1.85, 2.32, 19, 34.5, 'cr3');
  faceSE(L, 0, 1.88, 2.29, 20, 34, 'cr2');
  faceSE(L, 0, 2.0, 2.14, 25, 28, 'or1');
  // glazed double doors with a transom
  faceSE(L, 0, 2.42, 4.78, 0, 66, 'cr2');
  faceSE(L, 0, 2.48, 4.72, 0, 65, 'wht');
  for (const [a, b] of [[2.6, 3.55], [3.65, 4.6]]) {
    faceSE(L, 0, a, b, 52, 63, night ? 'scr' : 'blu1');
    if (!night) { const [x, y] = P(0, a + 0.15, 61); L.line(x, y, x - 4, y + 8, 'wht'); }
  }
  faceSE(L, 0, 3.72, 4.6, 16, 47, night ? 'scr' : 'blu1');
  faceSE(L, 0, 4.12, 4.18, 16, 47, 'wht');
  faceSE(L, 0, 3.72, 4.6, 30.5, 31.5, 'wht');
  faceSE(L, 0, 3.75, 4.57, 3, 13, 'cr1');
  if (!night) { const [x, y] = P(0, 3.85, 45); L.line(x, y, x - 6, y + 12, 'wht'); }
  faceSE(L, 0, 3.66, 3.7, 23, 28, 'mt3');
  // the open leaf: a corridor with a warm pink light and two bikes leaning on the wall
  paintSE(L, 0, 2.58, 3.54, 0, 49, (u, v, g, z) => {
    if (u > 0.86) return v > 0.04 ? (u > 0.93 ? 'cr2' : 'wht') : 'mt3';
    if (z < 7 - u * 2) return night ? 'dk' : 'mt2';
    const wheel = (cu, cz) => { const r = Math.hypot((u - cu) * 15, z - cz); return r < 4.6 && r > 3.4; };
    if (wheel(0.18, 6) || wheel(0.5, 6) || wheel(0.36, 5)) return 'ol';
    if (z > 7 && z < 11 && u > 0.2 && u < 0.5 && Math.abs((z - 7) - (u - 0.2) * 12) < 1) return 'ol';
    if (u > 0.3 && u < 0.62 && z < 30) return night ? 'ol' : 'dk';
    if (z > 40) return night ? 'tc3' : 'tc1';
    return night ? 'dk' : 'tc3';
  });
  // window with blinds
  faceSE(L, 0, WIN[0], WIN[1], WIN[2] - 1, WIN[3] + 1, 'cr2');
  faceSE(L, 0, WIN[0] + 0.06, WIN[1] - 0.06, WIN[2], WIN[3], 'wht');
  paintSE(L, 0, WIN[0] + 0.16, WIN[1] - 0.16, WIN[2] + 2, WIN[3] - 2, (u, v, g, z, X, Y) => {
    const slat = Math.floor(z) % 3;
    if (Math.abs(u - 0.5) < 0.012) return 'wht';
    if (night) {
      if (slat === 2) return hash(X * 7 + Y * 13) < 0.06 ? 'amb1' : 'scr';
      return slat === 0 ? 'mt3' : 'dk';
    }
    if (slat === 2) return hash(X * 7 + Y * 13) < 0.25 ? 'pl1' : 'blu1';
    return slat === 0 ? 'wht' : 'cr1';
  });
  faceSE(L, 0, WIN[0] + 0.06, WIN[1] - 0.06, WIN[3] - 1.5, WIN[3], 'cr2');
  // air-conditioning unit, high on the wall
  box(L, 0, 5.35, 65, 0.42, 1.8, 7.5, ['wht', 'cr1', 'cr2']);
  faceSE(L, 0.42, 5.45, 7.05, 66, 67, 'mt1');
  faceSE(L, 0.42, 6.9, 6.98, 70, 71, 'grn2');
  // a trailing plant hanging from the window frame
  for (let z = WIN[3]; z > WIN[3] - 16; z--) {
    const gy = WIN[0] + 0.3 + 0.08 * Math.sin(z / 3);
    const [x, y] = P(0, gy, z); L.set(x, y, 'pl3');
    if (z % 3 === 0) { L.rect(Math.round(x) - 1, Math.round(y), 2, 2, 'pl2'); L.set(Math.round(x), Math.round(y), 'pl1'); }
  }

  // --- right wall (gy = 0) ---
  // climbing plants up from the pots at the corner, leaves on both walls
  for (let z = 10; z < 70; z += 1) {
    const gx = 0.95 + 0.12 * Math.sin(z / 5);
    const [x, y] = P(gx, 0, z); L.set(x, y, 'pl3');
    if (z % 5 === 0) {
      const s = (z / 5) % 2 ? 1 : -1;
      const [lx, ly] = P(gx + s * 0.18, 0, z + 1);
      L.rect(Math.round(lx) - 1, Math.round(ly) - 1, 3, 2, 'pl2'); L.set(Math.round(lx) - s, Math.round(ly) - 1, 'pl1');
      L.set(Math.round(lx), Math.round(ly) + 1, 'pl3');
    }
  }
  for (let z = 22; z < 62; z += 1) {
    const gy = 0.75 + 0.1 * Math.sin(z / 4);
    const [x, y] = P(0, gy, z); L.set(x, y, 'pl3');
    if (z % 6 === 0) { const [lx, ly] = P(0, gy + 0.12, z); L.rect(Math.round(lx) - 1, Math.round(ly) - 1, 3, 2, 'pl2'); L.set(Math.round(lx) - 1, Math.round(ly) - 1, 'pl1'); }
  }
  // the big dark framed picture above the first shelving units (an invented still life: a bowl and a basket)
  paintSW(L, 0, PICTURE[0], PICTURE[1], PICTURE[2], PICTURE[3], (u, v, g, z, X, Y) => {
    if (u < 0.018 || u > 0.982 || v < 0.05 || v > 0.95) return 'ol';
    const du = (u - 0.6) * 54, dv = (v - 0.4) * 28;
    if (dv < 0 && dv > -8 && Math.abs(du) < 10) return Math.abs(du) % 3 < 1 ? 'amb3' : (du > 5 ? 'wd3' : 'wd2');
    if (dv >= 0 && Math.hypot(du, dv * 1.3) < 10) return du < -3.5 ? 'cr2' : (du > 4.5 ? 'wd1' : 'cr3');
    if (dv < -8 && dv > -10 && Math.abs(du) < 12) return 'ol';
    if (v < 0.22) return (X + Y) % 5 === 0 ? 'wd4' : 'bk2';
    return (X + Y) % 7 === 0 ? 'bk3' : 'bk2';
  });
  // counter plate above the filing cabinet
  faceSW(L, 0, CAB.x0 + 0.12, CAB.x0 + 1.08, 50, 61, 'mt3');
  faceSW(L, 0, CAB.x0 + 0.18, CAB.x0 + 1.02, 51.5, 59.5, 'scr');
  // the round board
  {
    const [a, b, za, zb] = BOARD;
    faceSW(L, 0, a, b, za, zb, 'mt2');
    faceSW(L, 0, a + 0.07, b - 0.07, za + 1.5, zb - 1.5, 'wht');
    faceSW(L, 0, a + 0.07, b - 0.07, za + 1.5, za + 3, 'cr1');
    faceSW(L, 0, a + 0.2, b - 0.2, za - 2, za + 0.5, 'mt1');
    faceSW(L, 0, a + 0.5, a + 0.75, za - 1.5, za, 'blu2');
    faceSW(L, 0, a + 0.85, a + 1.1, za - 1.5, za, 'red2');
  }
  return L.outlined().toCanvas();
}

// Night-only light sources baked into the background (stay bright after the dimming).
function buildNightEmissive() {
  const L = new Layer(LW, LH);
  paintSE(L, 0, WIN[0] + 0.16, WIN[1] - 0.16, WIN[2] + 2, WIN[3] - 2, (u, v, g, z, X, Y) => (Math.floor(z) % 3 === 2 && hash(X * 7 + Y * 13) < 0.06 ? 'amb1' : null));
  faceSE(L, 0.42, 6.9, 6.98, 70, 71, 'grn2');
  paintSE(L, 0, 2.58, 3.3, 42, 48, () => 'tc1');
  return L.toCanvas();
}

// ---------------------------------------------------------------------------
// Furniture. Each object: floor footprint (x0,y0,x1,y1) for the depth sort and the walk grid, plus draw(ctx, S, t)
const obj = (x0, y0, x1, y1, spr, extra = {}) => ({ x0, y0, x1, y1, sx: spr.x, sy: spr.y, w: spr.canvas.width, h: spr.canvas.height, draw(ctx) { blit(ctx, spr); }, ...extra });

function deskObject(d, ownerAcc) {
  const { x0, y0 } = d, sx = ISLAND.len, sy = ISLAND.dep, cx = x0 + sx / 2;
  const far = d.side === 'far';
  const spr = spriteFrom(L => {
    // white panel legs only at the two outer ends of the island: it reads as one long run
    if (d.i === 0) box(L, x0 + 0.04, y0 + (far ? 0.08 : 0.02), 0, 0.07, sy - 0.1, 11, M.white);
    if (d.i === ISLAND.n - 1) box(L, x0 + sx - 0.11, y0 + (far ? 0.08 : 0.02), 0, 0.07, sy - 0.1, 11, M.white);
    // a white drawer unit under each desk, at the end away from the chair
    const px0 = x0 + (far && d.i % 2 ? 0.14 : sx - 0.62);
    box(L, px0, y0 + 0.12, 0, 0.48, sy - 0.24, 10.5, M.white);
    if (!far) {
      const yf = y0 + sy - 0.12;
      for (const z of [3.5, 7]) faceSW(L, yf, px0 + 0.04, px0 + 0.44, z, z + 0.6, 'cr3');
      for (const z of [1.6, 5, 8.6]) faceSW(L, yf, px0 + 0.19, px0 + 0.29, z, z + 0.7, 'mt2');
    }
    box(L, x0 + 0.15, far ? y0 + 0.12 : y0 + sy - 0.16, 7, sx - 0.3, 0.04, 3, M.metal);
    box(L, x0, y0, 11, sx, sy, 2, M.white);
    if (far) {
      // laptop facing the far-side sitter: we see the lid back with the owner's sticker
      box(L, cx - 0.25, y0 + 0.1, 13, 0.5, 0.34, 0.8, M.metal);
      box(L, cx - 0.25, y0 + 0.42, 13.5, 0.5, 0.05, 8, ['mt1', 'mt2', 'mt3']);
      faceSW(L, y0 + 0.47, cx - 0.06, cx + 0.06, 17, 19, ownerAcc[1]);
      stampAt(L, d.prop, x0 + 0.3, y0 + 0.38, 13);
      if (d.id === 'judge') stampAt(L, 'bottle', x0 + 1.38, y0 + 0.3, 13);
    } else {
      // monitor on an arm, screen facing the near-side sitter (and us)
      const mx = d.mx, kx = d.seat.x;
      box(L, mx + 0.32, y0 + 0.06, 13, 0.1, 0.1, 1, M.dark);
      box(L, mx + 0.35, y0 + 0.09, 14, 0.05, 0.05, 8, M.dark);
      box(L, mx - 0.32, y0 + 0.1, 21.5, 0.67, 0.04, 1, M.dark);
      box(L, mx - 0.34, y0 + 0.12, 16.5, 0.68, 0.08, 13.5, MON);
      box(L, kx - 0.2, y0 + 0.5, 13, 0.5, 0.15, 0.8, ['mt1', 'mt2', 'mt3']);
      box(L, kx + 0.4, y0 + 0.54, 13, 0.08, 0.1, 0.8, ['mt1', 'mt2', 'mt3']);
      stampAt(L, d.prop, x0 + 0.16, y0 + 0.4, 13);
    }
    if (d.plant) {
      const [pxx, pyy] = far ? [x0 + 1.5, y0 + 0.22] : [x0 + 1.68, y0 + 0.7];
      box(L, pxx - 0.1, pyy - 0.1, 13, 0.2, 0.2, 3, M.cream);
      stampAt(L, d.plant, pxx, pyy, 15);
    }
  });
  const px = far ? null : facePixels('SW', y0 + 0.2, d.mx - 0.31, d.mx + 0.31, 18, 29.5);
  const seed = Math.round(d.x0 * 10 + d.y0);
  const screenCenter = px
    ? (() => { let X = 0, Y = 0; for (const p of px) { X += p.x; Y += p.y; } return [X / px.length, Y / px.length]; })()
    : P(cx, y0 + 0.25, 20);
  const [ppx, ppy] = deskPaperPoint(d);
  const paperAt = P(ppx, ppy, 13);
  return {
    x0, y0, x1: x0 + sx, y1: y0 + sy, sx: spr.x, sy: spr.y, w: spr.canvas.width, h: spr.canvas.height + 6, block: true,
    draw(ctx, S, t) {
      blit(ctx, spr);
      if (px) drawScreen(ctx, px, (S.screens && S.screens[d.id]) || 'off', ownerAcc, t, seed);
      const papers = S.papers && S.papers[d.id];
      if (papers && papers.length) drawPapers(ctx, paperAt, papers);
    },
    glow(ctx, S, t) { if (px) drawScreen(ctx, px, (S.screens && S.screens[d.id]) || 'off', ownerAcc, t, seed); },
    screenCenter, deskId: d.id, laptop: far,
  };
}

/** a small stack of pages on a desk; each entry is a palette key for the page's edge mark */
function drawPapers(ctx, at, list) {
  const n = Math.min(4, list.length);
  const x = Math.round(at[0]) - 4, y = Math.round(at[1]) - 3;
  for (let k = 0; k < n; k++) {
    const yy = y - k;
    ctx.fillStyle = PAL.ol; ctx.fillRect(x - 1, yy - 1, 10, 5);
    ctx.fillStyle = PAL[k % 2 ? 'cr1' : 'wht']; ctx.fillRect(x, yy, 8, 3);
    ctx.fillStyle = PAL[list[list.length - n + k] || 'cr3']; ctx.fillRect(x, yy + 2, 3, 1);
  }
}

// tall black office chairs; the back rest sits behind the sitter
function chairObject(cx, cy, dir, opts = {}) {
  const spr = spriteFrom(L => {
    box(L, cx - 0.2, cy - 0.03, 0, 0.4, 0.06, 1.5, M.black);
    box(L, cx - 0.03, cy - 0.2, 0, 0.06, 0.4, 1.5, M.black);
    box(L, cx - 0.03, cy - 0.03, 1.5, 0.06, 0.06, 4, M.black);
    box(L, cx - 0.22, cy - 0.22, 5.5, 0.44, 0.44, 2, M.black);
    if (dir === 'SW') {
      box(L, cx - 0.03, cy - 0.24, 7, 0.06, 0.05, 3, M.black);
      box(L, cx - 0.2, cy - 0.3, 9, 0.4, 0.08, 17, M.black);
      box(L, cx - 0.16, cy - 0.31, 24, 0.32, 0.08, 3, M.black);
      if (opts.jacket) {
        // a jacket thrown over the back: collar on top, one sleeve hanging down the side
        box(L, cx - 0.23, cy - 0.34, 23, 0.46, 0.14, 5, M.jacket);
        box(L, cx - 0.25, cy - 0.33, 12, 0.08, 0.11, 15, M.jacket);
        box(L, cx + 0.15, cy - 0.33, 18, 0.08, 0.11, 9, M.jacket);
      }
    }
    if (dir === 'NE') {
      box(L, cx - 0.03, cy + 0.18, 7, 0.06, 0.05, 2, M.black);
      box(L, cx - 0.19, cy + 0.18, 8, 0.38, 0.08, 15, M.black);
      if (opts.jacket) {
        // a jacket thrown over the back: shoulders over the top, body and a sleeve hanging down
        box(L, cx - 0.22, cy + 0.15, 20.5, 0.44, 0.15, 3, M.jacket);
        box(L, cx - 0.2, cy + 0.25, 9, 0.4, 0.04, 12, M.jacket);
        box(L, cx + 0.12, cy + 0.26, 4, 0.08, 0.05, 9, M.jacket);
      }
    }
    if (dir === 'SE') { box(L, cx - 0.24, cy - 0.03, 7, 0.05, 0.06, 3, M.black); box(L, cx - 0.3, cy - 0.2, 9, 0.08, 0.4, 19, M.black); }
  });
  let fp;
  if (dir === 'SW') fp = [cx - 0.22, cy - 0.34, cx + 0.22, cy - 0.15];
  else if (dir === 'NE') fp = [cx - 0.22, cy + 0.13, cx + 0.22, cy + 0.31];
  else fp = [cx - 0.3, cy - 0.22, cx - 0.15, cy + 0.22];
  return obj(fp[0], fp[1], fp[2], fp[3], spr, { chair: true, seat: [cx, cy] });
}

function cabinetObject() {
  const { x0, sx, sy, h } = CAB, x1 = x0 + sx;
  const dz = (d) => [3 + d * 10.6, 3 + d * 10.6 + 9.8];
  const TAB = ['blu2', 'amb2', 'grn2', 'red2'];
  const frontDetails = (L, yf, za, zb, d) => {
    const cm = (x0 + x1) / 2;
    faceSW(L, yf, x0 + 0.06, x1 - 0.06, za, zb, 'cr2');
    faceSW(L, yf, x0 + 0.1, x1 - 0.1, za + 0.8, zb - 0.6, 'wht');
    faceSW(L, yf, cm - 0.22, cm + 0.22, za + 2, za + 3.2, 'mt3');
    faceSW(L, yf, cm - 0.16, cm + 0.16, za + 5, za + 8, 'cr2');
    faceSW(L, yf, cm - 0.13, cm + 0.13, za + 5.6, za + 7.4, 'cr1');
    faceSW(L, yf, cm - 0.13, cm - 0.04, za + 5.6, za + 7.4, TAB[d]);
  };
  const spr = spriteFrom(L => {
    box(L, x0, 0, 0, sx, sy, h, M.white);
    faceSW(L, sy, x0, x1, 0, 2.5, 'mt2');
    for (let d = 0; d < 4; d++) { const [a, b] = dz(d); frontDetails(L, sy, a, b, d); }
    box(L, x0 + 0.12, 0.15, h, 0.45, 0.35, 4, M.cream);
    faceSW(L, 0.5, x0 + 0.17, x0 + 0.52, h + 3, h + 4, 'cr3');
    box(L, x0 + 0.78, 0.22, h, 0.22, 0.22, 4, ['cr1', 'cr2', 'cr3']);
    stampAt(L, 'trail', x0 + 0.89, 0.33, h + 2);
  });
  const STEPS = 6;
  const open = [];
  for (let d = 0; d < 4; d++) {
    open.push([]);
    const [a, b] = dz(d);
    for (let s = 1; s <= STEPS; s++) {
      const o = s / STEPS, yf = sy + 0.5 * o;
      open[d].push(spriteFrom(L => {
        faceSW(L, sy, x0 + 0.06, x1 - 0.06, a, b, 'dk');
        box(L, x0 + 0.09, sy - 0.1, a + 0.5, sx - 0.18, yf - sy + 0.1, b - a - 2, ['cr1', 'cr2', 'cr3']);
        for (let k = 0; k < 5; k++) {
          const gy = sy + 0.02 + k * 0.09; if (gy > yf - 0.05) break;
          const col = ['cr3', 'blu1', 'cr3', 'grn1', 'cr3'][k];
          L.poly([P(x0 + 0.12, gy, b - 1.5), P(x1 - 0.12, gy, b - 1.5), P(x1 - 0.12, gy + 0.02, b - 1.5), P(x0 + 0.12, gy + 0.02, b - 1.5)], col);
        }
        frontDetails(L, yf, a, b, d);
      }));
    }
  }
  return {
    x0, y0: 0, x1, y1: sy, sx: spr.x, sy: spr.y, w: spr.canvas.width, h: spr.canvas.height + 20, block: true,
    draw(ctx, S) {
      blit(ctx, spr);
      for (let d = 0; d < 4; d++) {
        const o = S.drawer[d];
        if (o > 0.02) blit(ctx, open[d][Math.min(STEPS, Math.max(1, Math.round(o * STEPS))) - 1]);
      }
    },
    sortY1(S) { return sy + 0.5 * Math.max(...S.drawer); },
  };
}

const BOOK = ['blu2', 'red2', 'cr1', 'grn3', 'amb2', 'pnk3', 'vio2', 'rug2', 'or1', 'grn2', 'red3', 'blu3', 'amb1', 'wht', 'dk', 'pnk2', 'rug1'];
function shelfObject(x0, x1, h, seed, top) {
  const sy = 0.55, sx = x1 - x0;
  const spr = spriteFrom(L => {
    box(L, x0, 0, 0, sx, sy, h, M.light);
    paintSW(L, sy, x0, x1, 0, h, (u, v, g, z) => {
      const e = Math.min(g - x0, x1 - g);
      if (e < 0.07) return e < 0.035 ? 'lw1' : 'wd1';
      if (z < 2 || z > h - 1.5) return 'wd1';
      const sh = Math.floor((z - 2) / 11), zz = (z - 2) - sh * 11;
      if (zz < 1.5) return zz < 0.7 ? 'lw1' : 'wd1';
      const bi = Math.floor((g - x0) * 8), s = seed * 101 + sh * 31 + bi;
      const run = Math.floor((g - x0) * 2.2), rs = hash(seed * 7 + sh * 13 + run);
      if (rs < 0.1) return zz < 8.5 ? ((g * 16) % 7 < 0.7 ? 'cr2' : 'wht') : 'cr2';
      if (rs < 0.17) return zz < 7 ? ((g * 16) % 6 < 0.7 ? 'wd2' : 'wd1') : 'cr2';
      // a small potted plant in some compartments
      if (rs < 0.24) { const pu = ((g - x0) * 2.2) % 1; if (zz < 4.5 && pu > 0.25 && pu < 0.75) return 'cr1'; if (zz >= 4.5 && pu > 0.1 && pu < 0.9) return pu < 0.5 ? 'pl2' : 'pl3'; return 'cr2'; }
      const bh = 6 + Math.floor(hash(s) * 3.5);
      if (hash(s * 7 + 1) > 0.08 && zz - 1.5 < bh) {
        let col = BOOK[Math.floor(hash(s * 3 + 2) * BOOK.length)];
        if (Math.floor(zz - 1.5) === bh - 2 && hash(s + 9) > 0.55) col = 'cr1';
        return col;
      }
      return 'cr2';
    });
    // trailing plants hanging over the front of a shelf board
    for (const [g0, z0] of [[x0 + sx * 0.3, h - 13], [x0 + sx * 0.72, h - 24]]) {
      const [X, Y] = P(g0, sy, z0);
      PROPS.trail.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] !== '.') L.set(Math.round(X) - 2 + i, Math.round(Y) + j, PROPS.trail.tok[row[i]]); });
    }
    if (top) top(L, x0, sx, sy, h);
  });
  return obj(x0, 0, x1, sy, spr, { block: true });
}

function sideboardObject() {
  const { x0, sx, sy } = SIDEBOARD, h = 15;
  const spr = spriteFrom(L => {
    box(L, x0, 0, 0, sx, sy, h, M.white);
    faceSW(L, sy, x0 + 0.06, x0 + 0.57, 2, h - 2, 'cr2'); faceSW(L, sy, x0 + 0.1, x0 + 0.53, 3, h - 3, 'wht');
    faceSW(L, sy, x0 + 0.63, x0 + 1.14, 2, h - 2, 'cr2'); faceSW(L, sy, x0 + 0.67, x0 + 1.1, 3, h - 3, 'wht');
    faceSW(L, sy, x0 + 0.47, x0 + 0.52, 7, 9, 'mt3'); faceSW(L, sy, x0 + 0.68, x0 + 0.73, 7, 9, 'mt3');
    box(L, x0 + 0.12, 0.06, h, 0.52, 0.42, 17, ['mt2', 'mt3', 'dk']);
    box(L, x0 + 0.12, 0.06, h + 17, 0.52, 0.42, 1, ['mt1', 'mt2', 'mt3']);
    faceSW(L, 0.48, x0 + 0.2, x0 + 0.56, h + 2, h + 11, 'dk');
    faceSW(L, 0.48, x0 + 0.24, x0 + 0.52, h + 1, h + 2, 'mt1');
    box(L, x0 + 0.3, 0.38, h + 1.5, 0.16, 0.14, 4, ['cr1', 'cr2', 'cr3']);
    faceSW(L, 0.48, x0 + 0.24, x0 + 0.32, h + 13, h + 15, 'red2');
    faceSW(L, 0.48, x0 + 0.38, x0 + 0.54, h + 13, h + 14.5, 'grn2');
    box(L, x0 + 0.78, 0.22, h, 0.16, 0.16, 4, ['cr1', 'cr2', 'cr3']);
    box(L, x0 + 0.78, 0.22, h + 4, 0.16, 0.16, 3, ['cr1', 'cr2', 'cr3']);
    box(L, x0 + 0.98, 0.3, h, 0.14, 0.14, 4, ['blu1', 'blu2', 'blu3']);
  });
  const steam = P(x0 + 0.38, 0.45, h + 7);
  return {
    x0, y0: 0, x1: x0 + sx, y1: sy, sx: spr.x, sy: spr.y, w: spr.canvas.width, h: spr.canvas.height, block: true,
    draw(ctx, S, t) {
      blit(ctx, spr);
      if (!S.steam) return;
      const k = Math.floor(t * 3) % 3;
      ctx.fillStyle = PAL.wht;
      const sx0 = Math.round(steam[0]), sy0 = Math.round(steam[1]);
      for (let i = 0; i < 3; i++) ctx.fillRect(sx0 + ((i + k) % 2), sy0 - 3 - i * 3 - k, 1, 1);
    },
  };
}

function plantObject(cx, cy, map, potH, r = 0.17, tones = ['cr1', 'cr2', 'cr3']) {
  const spr = spriteFrom(L => {
    box(L, cx - r, cy - r, 0, 2 * r, 2 * r, potH, tones);
    flat(L, cx - r + 0.04, cy - r + 0.04, cx + r - 0.04, cy + r - 0.04, potH, 'wd4');
    stampAt(L, map, cx, cy, potH + 2);
  });
  return obj(cx - r - 0.03, cy - r - 0.03, cx + r + 0.03, cy + r + 0.03, spr, { block: true });
}

// the black floor lamp in the corner, its head aimed at the wall and the ceiling
function lampObject() {
  const { x, y, z } = LAMP;
  const spr = spriteFrom(L => {
    box(L, x - 0.16, y - 0.16, 0, 0.32, 0.32, 1.5, M.black);
    L.line(...P(x, y, 1.5), ...P(x, y, z - 3), 'bk3');
    L.line(...P(x + 0.04, y, 1.5), ...P(x + 0.04, y, z - 3), 'bk2');
    box(L, x - 0.12, y - 0.12, z - 3, 0.24, 0.24, 6, M.black);
    box(L, x - 0.17, y - 0.17, z + 3, 0.2, 0.2, 2, ['amb1', 'amb2', 'amb3']);
  });
  const bulb = P(x - 0.07, y - 0.07, z + 5);
  return {
    ...obj(x - 0.2, y - 0.2, x + 0.2, y + 0.2, spr, { block: true }),
    lampPos: bulb,
    draw(ctx, S) { blit(ctx, spr); ctx.fillStyle = PAL[S.night > 0.5 ? 'wht' : 'amb1']; ctx.fillRect(Math.round(bulb[0]) - 1, Math.round(bulb[1]), 3, 1); },
    glow(ctx) { ctx.fillStyle = PAL.amb1; ctx.fillRect(Math.round(bulb[0]) - 2, Math.round(bulb[1]) - 1, 5, 2); ctx.fillStyle = PAL.wht; ctx.fillRect(Math.round(bulb[0]) - 1, Math.round(bulb[1]), 3, 1); },
  };
}

// the second white desk under the window, with a monitor turned to the room and two plants
function windowDeskObject() {
  const { x0, y0, sx, sy } = WDESK;
  const spr = spriteFrom(L => {
    for (const gy of [y0 + 0.05, y0 + sy - 0.12]) box(L, x0 + 0.05, gy, 0, sx - 0.1, 0.07, 11, M.white);
    box(L, x0 + 0.1, y0 + 0.55, 0, 0.6, 0.45, 10, M.white);
    faceSE(L, x0 + 0.7, y0 + 0.6, y0 + 0.95, 6, 6.6, 'cr3');
    box(L, x0, y0, 11, sx, sy, 2, M.white);
    // monitor, screen facing south-east (towards the room)
    box(L, x0 + 0.2, y0 + 0.75, 13, 0.18, 0.2, 1, M.dark);
    box(L, x0 + 0.25, y0 + 0.82, 14, 0.06, 0.06, 4, M.dark);
    box(L, x0 + 0.24, y0 + 0.35, 17, 0.08, 0.95, 12, MON);
    box(L, x0 + 0.5, y0 + 0.6, 13, 0.18, 0.5, 0.8, ['mt1', 'mt2', 'mt3']);
    // plants: a fern and a trailing pothos falling over the edge
    box(L, x0 + 0.18, y0 + 0.08, 13, 0.18, 0.18, 3, M.cream);
    stampAt(L, 'fern', x0 + 0.27, y0 + 0.17, 15);
    box(L, x0 + 0.2, y0 + 1.3, 13, 0.16, 0.16, 3, M.terra);
    stampAt(L, 'leafBig', x0 + 0.28, y0 + 1.38, 15);
    const [X, Y] = P(x0 + sx, y0 + 1.2, 12);
    PROPS.trail.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] !== '.') L.set(Math.round(X) - 2 + i, Math.round(Y) + j, PROPS.trail.tok[row[i]]); });
  });
  const px = facePixels('SE', x0 + 0.32, y0 + 0.4, y0 + 1.25, 18, 28);
  return {
    ...obj(x0, y0, x0 + sx, y0 + sy, spr, { block: true }),
    draw(ctx, S, t) { blit(ctx, spr); drawScreen(ctx, px, S.night > 0.5 ? 'off' : 'off', ['blu1', 'blu2', 'blu3'], t, 3); },
  };
}

// a low black cart on castors near the window desk
function cartObject() {
  const { x0, y0, sx, sy } = CART;
  const spr = spriteFrom(L => {
    for (const [gx, gy] of [[x0 + 0.05, y0 + 0.05], [x0 + sx - 0.11, y0 + 0.05], [x0 + 0.05, y0 + sy - 0.11], [x0 + sx - 0.11, y0 + sy - 0.11]]) box(L, gx, gy, 0, 0.06, 0.06, 1.5, M.dark);
    box(L, x0, y0, 1.5, sx, sy, 1.2, M.black);
    box(L, x0, y0, 6.5, sx, sy, 1.2, M.black);
    for (const [gx, gy] of [[x0, y0], [x0 + sx - 0.05, y0], [x0, y0 + sy - 0.05], [x0 + sx - 0.05, y0 + sy - 0.05]]) box(L, gx, gy, 2.7, 0.05, 0.05, 3.8, M.black);
    box(L, x0 + 0.08, y0 + 0.1, 7.7, 0.5, 0.3, 2.5, ['cr1', 'cr2', 'cr3']);
    box(L, x0 + 0.1, y0 + 0.45, 7.7, 0.45, 0.25, 1.2, ['mt1', 'mt2', 'mt3']);
    box(L, x0 + 0.1, y0 + 0.1, 2.7, 0.45, 0.55, 3, ['bk1', 'bk2', 'bk3']);
  });
  return obj(x0, y0, x0 + sx, y0 + sy, spr, { block: true });
}

// blue plant trolley in the front-left corner
function trolleyObject() {
  const { x0, y0, sx, sy } = TROLLEY;
  const spr = spriteFrom(L => {
    for (const [gx, gy] of [[x0 + 0.04, y0 + 0.04], [x0 + sx - 0.1, y0 + 0.04], [x0 + 0.04, y0 + sy - 0.1], [x0 + sx - 0.1, y0 + sy - 0.1]]) {
      box(L, gx, gy, 0, 0.06, 0.06, 1.5, M.dark);
      box(L, gx, gy, 1.5, 0.06, 0.06, 11, M.rugRoom);
    }
    box(L, x0, y0, 3, sx, sy, 1.5, M.rugRoom);
    box(L, x0, y0, 12.5, sx, sy, 2, M.rugRoom);
    faceSW(L, y0 + sy, x0, x0 + sx, 14.5, 15.5, 'rg3');
    flat(L, x0 + 0.62, y0 + 0.5, x0 + 1.08, y0 + 0.78, 14.6, 'wht');
    flat(L, x0 + 0.66, y0 + 0.56, x0 + 1.04, y0 + 0.62, 14.6, 'rg2');
    box(L, x0 + 0.1, y0 + 0.6, 14.5, 0.14, 0.14, 1.5, M.amb);
    box(L, x0 + 0.12, y0 + 0.12, 14.5, 0.3, 0.3, 4, ['cr1', 'cr2', 'cr3']);
    stampAt(L, 'plantBush', x0 + 0.27, y0 + 0.27, 20);
    box(L, x0 + 0.72, y0 + 0.12, 14.5, 0.26, 0.26, 5, M.cream);
    stampAt(L, 'leafBig', x0 + 0.85, y0 + 0.25, 21);
    box(L, x0 + 0.38, y0 + 0.48, 14.5, 0.24, 0.24, 3.5, M.terra);
    stampAt(L, 'fern', x0 + 0.5, y0 + 0.6, 19);
  });
  return obj(x0, y0, x0 + sx, y0 + sy, spr, { block: true });
}

function humanDeskObject() {
  const { x0, y0, sx, sy } = HUMAN;
  const T = 14.5;
  const spr = spriteFrom(L => {
    for (const [gx, gy] of [[x0 + 0.05, y0 + 0.05], [x0 + sx - 0.15, y0 + 0.05], [x0 + 0.05, y0 + sy - 0.15], [x0 + sx - 0.15, y0 + sy - 0.15]]) box(L, gx, gy, 0, 0.1, 0.1, 12, M.mahog);
    box(L, x0 + 0.08, y0 + 0.08, 9, sx - 0.16, sy - 0.16, 3, M.mahog);
    box(L, x0, y0, 12, sx, sy, 2.5, M.mahog);
    // curved wooden riser with the monitor (seen from the back)
    box(L, x0 + 0.45, y0 + 0.08, T, 0.48, 0.07, 2.5, M.light);
    box(L, x0 + 0.45, y0 + 0.98, T, 0.48, 0.07, 2.5, M.light);
    box(L, x0 + 0.45, y0 + 0.08, T + 2.5, 0.48, 0.97, 1.2, M.light);
    box(L, x0 + 0.66, y0 + 0.5, T + 3.7, 0.08, 0.1, 3.5, M.metal);
    box(L, x0 + 0.6, y0 + 0.12, T + 6, 0.08, 0.86, 15, ['mt1', 'mt2', 'mt3']);
    // keyboard + mouse pad + mouse
    box(L, x0 + 0.12, y0 + 1.05, T, 0.22, 0.72, 0.8, ['mt3', 'dk', 'ol']);
    flat(L, x0 + 0.1, y0 + 1.86, x0 + 0.5, y0 + 2.26, T + 0.2, 'dk');
    box(L, x0 + 0.2, y0 + 2.0, T, 0.1, 0.08, 1, ['mt3', 'dk', 'ol']);
    // notebook with a red pen
    flat(L, x0 + 0.42, y0 + 1.05, x0 + 0.78, y0 + 1.45, T + 0.2, 'wht');
    for (let k = 0; k < 3; k++) { const a = P(x0 + 0.5, y0 + 1.12 + k * 0.1, T + 0.2), b = P(x0 + 0.7, y0 + 1.12 + k * 0.1, T + 0.2); L.line(a[0], a[1], b[0], b[1], 'cr2'); }
    { const a = P(x0 + 0.48, y0 + 1.4, T + 0.6), b = P(x0 + 0.74, y0 + 1.36, T + 0.6); L.line(a[0], a[1], b[0], b[1], 'red2'); }
    // closed dark laptop
    box(L, x0 + 0.56, y0 + 1.55, T, 0.42, 0.55, 0.9, ['mt2', 'mt3', 'dk']);
    // in-tray
    box(L, TRAY.x - 0.17, TRAY.y - 0.2, T, 0.34, 0.4, 2.5, M.metal);
    flat(L, TRAY.x - 0.13, TRAY.y - 0.16, TRAY.x + 0.13, TRAY.y + 0.16, T + 2.5, 'mt3');
    // two takeaway cups and a black cap
    for (const [gx, gy] of [[x0 + 0.22, y0 + 0.22], [x0 + 0.2, y0 + 2.2]]) {
      box(L, gx - 0.07, gy - 0.07, T, 0.14, 0.14, 5, ['wht', 'cr1', 'cr2']);
      box(L, gx - 0.07, gy - 0.07, T + 1.5, 0.14, 0.14, 2, ['wd1', 'wd2', 'wd3']);
      box(L, gx - 0.08, gy - 0.08, T + 5, 0.16, 0.16, 1, MON);
    }
    { const [cx, cy] = P(x0 + 0.72, y0 + 2.2, T); L.stamp(['..kkkk..', '.kKKkkk.', 'kKkkkkkk', 'kkkkkkkk', '....kkkk'], Math.round(cx) - 4, Math.round(cy) - 5, { k: 'dk', K: 'mt3' }, 'cap'); }
    // a big-leaf plant at the back corner of the desk
    box(L, x0 + 0.86, y0 + 0.1, T, 0.18, 0.18, 4, M.cream);
    stampAt(L, 'leafBig', x0 + 0.95, y0 + 0.19, T + 6);
  });
  const mugPos = P(x0 + 0.3, y0 + 0.62, T);
  return {
    x0, y0, x1: x0 + sx, y1: y0 + sy, sx: spr.x, sy: spr.y, w: spr.canvas.width, h: spr.canvas.height, block: true,
    screenPos: P(x0 + 0.3, y0 + 0.9, 24),
    draw(ctx, S, t) {
      blit(ctx, spr);
      if (!S.humanHoldsMug) {
        const mx = Math.round(mugPos[0]) - 2, my = Math.round(mugPos[1]) - 5;
        ctx.fillStyle = PAL.ol; ctx.fillRect(mx - 1, my - 1, 6, 7); ctx.fillRect(mx - 2, my + 1, 1, 3);
        ctx.fillStyle = PAL.red2; ctx.fillRect(mx, my, 4, 5);
        ctx.fillStyle = PAL.red1; ctx.fillRect(mx, my, 4, 1);
        ctx.fillStyle = PAL.red3; ctx.fillRect(mx + 3, my + 1, 1, 4); ctx.fillRect(mx - 1, my + 2, 1, 1);
        ctx.fillStyle = PAL.wd4; ctx.fillRect(mx + 1, my, 2, 1);
        ctx.fillStyle = PAL.cr1;
        if (Math.floor(t * 2) % 2 === 0) { ctx.fillRect(mx + 1, my - 3, 1, 1); ctx.fillRect(mx + 2, my - 5, 1, 1); }
        else { ctx.fillRect(mx + 2, my - 3, 1, 1); ctx.fillRect(mx + 1, my - 5, 1, 1); }
      }
      // envelopes in the tray: one per open question
      const [tx, ty] = P(TRAY.x, TRAY.y, T + 2.5);
      for (let i = 0; i < Math.min(5, S.inbox); i++) {
        const ex = Math.round(tx) - 4 + i, ey = Math.round(ty) - 4 - i * 2;
        ctx.fillStyle = PAL.ol; ctx.fillRect(ex - 1, ey - 1, 9, 6);
        ctx.fillStyle = PAL.cr1; ctx.fillRect(ex, ey, 7, 4);
        ctx.fillStyle = PAL.cr3; ctx.fillRect(ex + 1, ey + 1, 1, 1); ctx.fillRect(ex + 5, ey + 1, 1, 1); ctx.fillRect(ex + 2, ey + 2, 3, 1);
        ctx.fillStyle = PAL.red2; ctx.fillRect(ex + 3, ey + 2, 1, 1);
      }
    },
  };
}

// the ring pendant hanging over the middle of the island (drawn above everything but the labels)
function pendantObject() {
  const { x, y, z } = PENDANT;
  const [cx, cy] = P(x, y, z);
  const L = new Layer(LW, LH);
  L.ellipse(cx, cy, 26, 9, 'mt1');
  L.ellipse(cx, cy + 1.5, 26, 8, 'cr2');
  L.ellipse(cx, cy - 0.6, 22, 6.2, 'mt3');
  L.ellipse(cx, cy - 0.2, 22, 5.8, null);
  L.rect(Math.round(cx) - 18, Math.round(cy) - 7, 4, 3, 'dk'); L.rect(Math.round(cx) + 13, Math.round(cy) - 6, 4, 3, 'dk');
  // a few leaves of a plant hanging inside the ring
  for (const [dx, dy] of [[-8, 3], [-4, 4], [2, 3], [7, 4]]) { L.set(Math.round(cx) + dx, Math.round(cy) + dy, 'pl2'); L.set(Math.round(cx) + dx + 1, Math.round(cy) + dy, 'pl3'); }
  const s = L.outlined().crop();
  const G = new Layer(LW, LH);
  G.ellipse(cx, cy + 1.5, 26, 8, 'amb1'); G.ellipse(cx, cy + 0.3, 22.5, 6.2, null);
  const g = G.crop();
  const cables = [[Math.round(cx) - 16, Math.round(cy) - 6], [Math.round(cx) + 15, Math.round(cy) - 5]];
  return {
    pos: [cx, cy],
    rect: { x: s.x, y: s.y, w: s.w, h: s.h },
    draw(ctx) {
      ctx.fillStyle = PAL.bk2;
      for (const [X, Y] of cables) ctx.fillRect(X, CROP.y, 1, Y - CROP.y);
      blit(ctx, s);
    },
    glow(ctx) { blit(ctx, g); },
  };
}

// ---------------------------------------------------------------------------
/** chars: { [designId]: character } (iso-chars.js CHARS by id) */
export function buildRoom(chars) {
  const acc = (id) => (chars[id] || chars.scoutA).acc;
  const objects = [];
  const shadows = [];
  const add = (o, sh = true) => { objects.push(o); if (sh) shadows.push(Array.isArray(sh) ? sh : [o.x0, o.y0, o.x1, o.y1]); return o; };
  for (const d of DESKS) {
    add(deskObject(d, acc(d.id)));
    add(chairObject(d.seat.x, d.seat.y, d.seat.dir, { jacket: d.jacket }), false);
  }
  const hd = add(humanDeskObject());
  add(chairObject(HUMAN.seat.x, HUMAN.seat.y, 'SE'), false);
  const cab = add(cabinetObject(), [CAB.x0, 0, CAB.x0 + CAB.sx, 0.7]);
  const tops = [
    (L, x0, sx, sy, h) => { box(L, x0 + 0.15, 0.08, h, 0.5, 0.4, 6, ['cr1', 'cr2', 'cr3']); box(L, x0 + 1.05, 0.15, h, 0.26, 0.26, 5, M.terra); stampAt(L, 'plantBush', x0 + 1.18, 0.28, h + 7); },
    (L, x0, sx, sy, h) => { box(L, x0 + 0.12, 0.1, h, 0.42, 0.36, 3, ['wht', 'cr1', 'cr2']); box(L, x0 + 0.9, 0.12, h, 0.34, 0.34, 6, ['cr1', 'cr2', 'cr3']); stampAt(L, 'monstera', x0 + 1.07, 0.29, h + 8); },
    (L, x0, sx, sy, h) => { box(L, x0 + 0.12, 0.1, h, 0.5, 0.4, 4, ['wd1', 'wd2', 'wd3']); box(L, x0 + 0.15, 0.12, h + 4, 0.42, 0.34, 3, ['cr1', 'cr2', 'cr3']); box(L, x0 + 1.05, 0.15, h, 0.26, 0.26, 4, ['cr1', 'cr2', 'cr3']); stampAt(L, 'plantTall', x0 + 1.18, 0.28, h + 6); },
  ];
  SHELVES.forEach(([a, b], i) => add(shelfObject(a, b, 46, i + 3, tops[i]), [a, 0, b, 0.65]));
  add(sideboardObject(), [SIDEBOARD.x0, 0, SIDEBOARD.x0 + SIDEBOARD.sx, 0.6]);
  const lamp = add(lampObject(), [0.25, 0.25, 0.65, 0.65]);
  add(plantObject(1.02, 0.34, 'plantBush', 9, 0.2), [0.8, 0.12, 1.24, 0.56]);
  add(plantObject(0.34, 1.02, 'leafBig', 8, 0.18));
  add(plantObject(0.95, 1.0, 'fern', 6, 0.15, M.terra));
  add(plantObject(0.34, 8.1, 'monstera', 8, 0.2, M.cream));
  add(plantObject(0.3, 4.92, 'plantBush', 7, 0.17, M.cream));
  add(windowDeskObject());
  add(cartObject());
  add(trolleyObject());
  add(plantObject(PLANT.x, PLANT.y, 'treeTall', 11, 0.26, M.cream));
  add(plantObject(10.6, 3.2, 'monstera', 9, 0.22, ['cr1', 'cr2', 'cr3']));
  const bgDay = buildBackground(false, shadows);
  const bgNight = buildBackground(true, shadows);
  const nightEmissive = buildNightEmissive();
  return { objects, bgDay, bgNight, nightEmissive, cab, humanDesk: hd, lamp, pendant: pendantObject() };
}

/** floor rectangles nobody walks through: furniture footprints (chairs included) */
export function obstacles(objects) {
  const out = objects.filter((o) => o.block || o.chair).map((o) => [o.x0, o.y0, o.x1, o.y1]);
  // whoever sits in a chair is in the way too
  for (const o of objects) if (o.seat) out.push([o.seat[0] - 0.24, o.seat[1] - 0.24, o.seat[0] + 0.24, o.seat[1] + 0.24]);
  return out;
}

/** screen rects of wall props that labels should not cover */
export function wallZones() {
  const [a, b, za, zb] = BOARD;
  const r = (p0, p1) => ({ x: Math.min(p0[0], p1[0]), y: Math.min(p0[1], p1[1]), w: Math.abs(p1[0] - p0[0]), h: Math.abs(p1[1] - p0[1]) });
  return [r(P(a, 0, zb), P(b, 0, za)), r(P(CAB.x0 + 0.12, 0, 61), P(CAB.x0 + 1.08, 0, 50))];
}

// ---------------------------------------------------------------------------
// Live wall details. W: { round, maxRounds, phase (0..4 or -1), score: {score, done, stale} | null,
//   questions, followups, notes, counterFlash, clock: Date }
const wallPx = (ctx, X0, Y0, u, v, col) => { ctx.fillStyle = PAL[col] || col; ctx.fillRect(Math.round(X0) + u, Math.round(Y0) + v + Math.floor(u * 0.5), 1, 1); };
/** text on the right wall: whole glyphs step down along the wall slope */
function wallText(ctx, text, X0, Y0, col) {
  let u = 0;
  for (const ch of text) {
    fontText(ctx, ch, Math.round(X0) + u, Math.round(Y0) + Math.floor(u * 0.5), 1, PAL[col] || col);
    u += textW(ch) + 1 + (ch === ' ' ? 0 : 0);
  }
  return u;
}
export function drawWallDynamic(ctx, W, part) {
  if (part !== 'counter') { drawBoard(ctx, W); drawClock(ctx, W); }
  drawCounter(ctx, W);
}
function drawBoard(ctx, W) {
  const [a, b, , zb] = BOARD;
  const [X0, Y0] = P(a + 0.15, 0, zb - 4);
  const head = W.round ? 'ROUND ' + W.round + (W.maxRounds ? '/' + W.maxRounds : '') : W.running ? 'STARTING' : 'NO RUN';
  wallText(ctx, head, X0, Y0, 'blu3');
  // the five steps of a round: plan, search, review, write, judge
  const [X1, Y1] = P(a + 0.2, 0, zb - 12);
  for (let k = 0; k < 5; k++) {
    const u0 = k * 8;
    const cur = k === W.phase, done = W.phase >= 0 && k < W.phase;
    const pat = cur ? ['.gg.', 'gGGg', 'gGGg', '.gg.'] : (done ? ['.dd.', 'dddd', 'dddd', '.dd.'] : ['.cc.', 'c..c', 'c..c', '.cc.']);
    const tok = { g: 'grn3', G: W.blink ? 'grn1' : 'grn2', d: 'grn3', c: 'cr3' };
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const ch = pat[j][i]; if (ch !== '.') wallPx(ctx, X1, Y1, u0 + i, j, tok[ch]); }
  }
  // one card per question of the round, follow-up questions as amber cards
  const [X2, Y2] = P(a + 0.2, 0, zb - 19);
  const nq = Math.min(7, W.questions || 0), nf = Math.min(5, W.followups || 0);
  for (let k = 0; k < nq + nf; k++) {
    const u0 = k * 4, col = k < nq ? 'cr2' : 'amb1';
    for (let j = 0; j < 4; j++) for (let i = 0; i < 3; i++) wallPx(ctx, X2, Y2, u0 + i, j, j === 0 ? (k < nq ? 'cr3' : 'amb2') : col);
  }
  // the judge's score chip
  if (W.score) {
    const s = W.score;
    const col = s.stale ? 'mt2' : s.done ? 'grn3' : 'amb3';
    const txt = (s.score == null ? '?' : String(s.score)) + '/10';
    const [X3, Y3] = P(b - 0.2 - (textW(txt) + 4) / 16, 0, zb - 18);
    const w = textW(txt) + 4;
    for (let u = 0; u < w; u++) for (let v = 0; v < 9; v++) wallPx(ctx, X3, Y3, u, v, (v === 0 || v === 8 || u === 0 || u === w - 1) ? 'ol' : col);
    wallText(ctx, txt, X3 + 2, Y3 + 2 + 1, 'wht');
  }
}
function drawClock(ctx, W) {
  const [cx, cy] = P(0, 8.6, 50);
  for (let v = -7; v <= 7; v++) for (let u = -7; u <= 7; u++) {
    const r = Math.hypot(u, v);
    if (r > 5.6) continue;
    ctx.fillStyle = PAL[r > 4.4 ? 'dk' : 'wht'];
    ctx.fillRect(Math.round(cx) + u, Math.round(cy) + v + Math.floor(-u * 0.5), 1, 1);
  }
  const hand = (ang, len, col) => {
    ctx.fillStyle = PAL[col];
    for (let r = 0; r <= len; r += 0.5) {
      const u = Math.round(Math.sin(ang) * r), v = Math.round(-Math.cos(ang) * r);
      ctx.fillRect(Math.round(cx) + u, Math.round(cy) + v + Math.floor(-u * 0.5), 1, 1);
    }
  };
  const d = W.clock || new Date();
  const mins = d.getHours() * 60 + d.getMinutes();
  hand((mins % 60) / 60 * Math.PI * 2, 3.6, 'mt3');
  hand((mins % 720) / 720 * Math.PI * 2, 2.4, 'ol');
  ctx.fillStyle = PAL.red2; ctx.fillRect(Math.round(cx), Math.round(cy), 1, 1);
}
function drawCounter(ctx, W) {
  const [px0, py0] = P(CAB.x0 + 0.26, 0, 58.5);
  const ox = Math.round(px0), oy = Math.round(py0);
  const sh = (u) => Math.floor(u * 0.5);
  const icon = ['ccc.', 'cc.c', 'cccc', 'cccc', 'cccc'];
  for (let j = 0; j < 5; j++) for (let i = 0; i < 4; i++) if (icon[j][i] === 'c') { ctx.fillStyle = PAL[j === 0 ? 'cr1' : 'cr2']; ctx.fillRect(ox + i, oy + j + sh(i), 1, 1); }
  const s = String(Math.min(999, W.notes || 0));
  let u = 6;
  for (const ch of s) { fontText(ctx, ch, ox + u, oy + sh(u), 1, PAL[W.counterFlash > 0 ? 'wht' : 'amb1']); u += textW(ch) + 1; }
}
