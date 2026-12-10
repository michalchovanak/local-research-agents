import { Layer, checkMap } from './iso-pix.js';

// Sprite frame: 28 x 48, feet on row FY, centre line between x=13 and x=14.
export const CW = 28, CH = 48, FY = 44, CX = 14;

const SKIN = {
  L: ['sk1', 'sk2', 'sk3'],
  M: ['sk2', 'sk3', 'sk4'],
  D: ['sk3', 'sk4', 'sk5'],
};

// ---------------------------------------------------------------------------
// Hair maps: 22 wide, placed at x=3, y = headCY - 11.5. Tokens:
// H/h/j hair light/mid/shadow, A/a/q accent light/mid/shadow (hats),
// P pencil, T pencil tip, E eraser, '.' transparent.
// Front = facing south-west (face turned to the viewer's left).
// Back  = facing north-east.
// ---------------------------------------------------------------------------
const HAIR = {
  scoutA: {
    f: [
      '......................',
      '.........h..h.........',
      '.......h.hh.hh.h......',
      '.....hhHHhhHhhhhh.....',
      '....hHHHHHHhhhhhhh....',
      '...hHHHHHHHhhhhhhhj...',
      '...HHHHHHhhhhhhhhhjj..',
      '..hHHHhhhhhhhhhhhhjj..',
      '..hHh.hh.hhh.hhhhhjj..',
      '..hh...h...h..hhhjjj..',
      '..h...........hhjjj...',
      '...............hjj....',
      '................j.....',
    ],
    b: [
      '......................',
      '.........h..h.h.......',
      '......h.hhhhhhh.h.....',
      '.....hHHHHhhhhhhhh....',
      '....hHHHHHHhhhhhhhh...',
      '...hHHHHHHhhhhhhhhhj..',
      '...HHHHHhhhhhhhhhhhjj.',
      '...HHHhhhhhhhhhhhhhjj.',
      '...HHhhhhhhhhhhhhhjjj.',
      '...hhhhhhhhhhhhhhhjjj.',
      '...hhhhhhhhhhhhhhjjjj.',
      '......hhhhhhhhhhjjjj..',
      '......jhhhhhhhhjjjj...',
      '.......jjhjhjhjjj.....',
    ],
  },
  scoutB: {
    f: [
      '......................',
      '........aaaa..........',
      '......aAAAaaaaa.......',
      '.....aAAAAaaaaaaq.....',
      '....aAAAAaaaaaaaaqq...',
      '...aAAAaaaaaaaaaaqqq..',
      '...aAaaaaaaaaaaaaqqqq.',
      '...AaAaAaAaAaAaAaAaqq.',
      '...aqaqaqaqaqaqaqaqq..',
      '...hh..........hhjj...',
      '...h...........hjj....',
      '................j.....',
    ],
    b: [
      '......................',
      '........aaaa..........',
      '......aAAAaaaaa.......',
      '.....aAAAAaaaaaaq.....',
      '....aAAAAaaaaaaaaq....',
      '...aAAAaaaaaaaaaaqq...',
      '...aAaaaaaaaaaaaaaqq..',
      '...AaAaAaAaAaAaAaAaq..',
      '...aqaqaqaqaqaqaqaqq..',
      '...hhhhhhhhhhhhhhhjj..',
      '...hhhhhhhhhhhhhhjjj..',
      '......hhhhhhhhhhjjj...',
      '.......jhhhhhhhjjj....',
    ],
  },
  skeptic: {
    f: [
      '......................',
      '......................',
      '........hhhhhh........',
      '......hHHHHhhhhhh.....',
      '.....hHHHHHHhhhhhhj...',
      '....hHHHHHhhhhhhhhjj..',
      '...hHHHHhhhhhhhhhhhjj.',
      '...hHHhhhhhhhhhhhhhjj.',
      '..hhhh.........hhhhjjj',
      '..hhh...........hhhjjj',
      '..hhh...........hhhjjj',
      '..hhh...........hhhjjj',
      '..hhh...........hhhjjj',
      '..hhj...........hhjjjj',
      '..hjj...........hhjjj.',
      '..jj............jjjj..',
      '..j...................',
    ],
    b: [
      '......................',
      '......................',
      '........hhhhhh........',
      '......hHHHHhhhhhh.....',
      '.....hHHHHHHhhhhhhh...',
      '....hHHHHHhhhhhhhhhj..',
      '...hHHHHhhhhhhhhhhhjj.',
      '...hHHhhhhhhhhhhhhhjj.',
      '..hhHhhhhhhhhhhhhhhjjj',
      '..hhhhhhhhhhhhhhhhhjjj',
      '..hhhhhhhhhhhhhhhhjjjj',
      '..hhhhhhhhhhhhhhhhjjjj',
      '..hhhhhhhhhhhhhhhjjjjj',
      '..hhhhhhhhhhhhhhhjjjjj',
      '..jhhhhhhhhhhhhjjjjjj.',
      '..jjjjjjjjjjjjjjjjjj..',
    ],
  },
  editor: {
    f: [
      '...............hhh....',
      '..............hHHhj...',
      '.............hHHhhjj..',
      '........hhhhhhhhhjjj..',
      '......hHHHHHhhhhhjj...',
      '....hHHHHHHHhhhhhhj...',
      '...hHHHHHHHhhhhhhhjj..',
      '...HHHHHhhhhhhhhhhjj..',
      '...HHhhh....hhhhhhjj..',
      '...hh.........hhhhj...',
      '...h...........hhj....',
      '................j.....',
    ],
    b: [
      '.........hhhh.........',
      '........hHHHhj........',
      '........hHHhhj........',
      '.....hhhhhhhhjhhh.....',
      '....hHHHHhhhhjhhhh....',
      '...hHHHHHhhhhjhhhhj...',
      '...HHHHHhhhhhjhhhhjj..',
      '...HHHHhhhhhhjhhhhjj..',
      '...HHhhhhhhhhjhhhhjjj.',
      '...hhhhhhhhhhjhhhhjjj.',
      '...hhhhhhhhhhhhhhjjjj.',
      '......hhhhhhhhhhjjjj..',
      '.......jjhhhhhhjjj....',
    ],
  },
  reader: {
    f: [
      '......h.hh..hh........',
      '....hhHhHHhhHHhh.h....',
      '...hHHhHHhHHhhHhhhh...',
      '..hHhHHhhHhhHhhhhhhj..',
      '.hHHhhHhhhhHhhhhhhhjj.',
      '.hHhhHhhhhhhhhhhhhhhjj',
      'hHhhhHhhhhhhhhhhhhhhjj',
      'hhhHhhhHhhhhhhhhhhhjjj',
      'hhHh.hh.hh.hhhhhhhhjjj',
      'hhh...h...h..hhhhhhjjj',
      'hhh..........hhhhhjjj.',
      '.hh..........hhhhhjjj.',
      '.hj...........hhhjjjj.',
      '..j...........hhhjjj..',
      '...............hjjj...',
      '................jj....',
    ],
    b: [
      '......h.hh..hh........',
      '....hhHhHHhhHHhh.h....',
      '...hHHhHHhHHhhHhhhh...',
      '..hHhHHhhHhhHhhhhhhj..',
      '.hHHhhHhhhhHhhhhhhhjj.',
      '.hHhhHhhhhhhhhhhhhhhjj',
      'hHhhhHhhhhhhHhhhhhhhjj',
      'hhhHhhhHhhhhhhhhHhhjjj',
      'hhHhhhhhhhHhhhhhhhhjjj',
      'hhhhhHhhhhhhhhhHhhhjjj',
      'hhhhhhhhhHhhhhhhhhjjj.',
      '.hhhhhhhhhhhhhhhhhjjj.',
      '.jhhhhhhhhhhhhhhhjjjj.',
      '..jjhhjhhhjhhhjhjjj...',
      '....jj.jjj.jjj.jj.....',
    ],
  },
  judge: {
    f: [
      '......................',
      '......................',
      '........hhhhh.........',
      '......hHHHHhhhh.......',
      '.....hHHHHHhhhhhj.....',
      '....hHHHHhhhhhhhhj....',
      '...hHHHhhhhhhhhhhjj...',
      '...HHh......hhhhhjj...',
      '...Hh.........hhhjjj..',
      '...h..........hhhjjj..',
      '...h...........hhjj...',
      '................hj....',
      '......................',
      '....h.........hh......',
      '....hh.......hhh......',
      '....hhhh..hhhhhj......',
      '.....hhhhhhhhhj.......',
      '......jhhhhhjj........',
    ],
    b: [
      '......................',
      '......................',
      '........hhhhh.........',
      '......hHHHHhhhh.......',
      '.....hHHHHHhhhhhj.....',
      '....hHHHHhhhhhhhhj....',
      '...hHHHhhhhhhhhhhjj...',
      '...HHhhhhhhhhhhhhjj...',
      '...Hhhhhhhhhhhhhhjjj..',
      '...hhhhhhhhhhhhhhjjj..',
      '...hhhhhhhhhhhhhhjjj..',
      '......hhhhhhhhhhhjj...',
      '.......jjjhhhhjjj.....',
    ],
  },
  you: {
    f: [
      '......................',
      '......................',
      '........hhhhhh........',
      '......hHHHHHhhhh......',
      '.....hHHHHHHhhhhhj....',
      '....hHHHHHhhhhhhhhj...',
      '...hHHHHhhhhhhhhhhjj..',
      '...HHHhhhhhhhhhhhhjj..',
      '...HHhhhhhhh.hhhhhjj..',
      '...hh..hh.....hhhjjj..',
      '...h...........hhjj...',
      '................hj....',
    ],
    b: [
      '......................',
      '......................',
      '........hhhhhh........',
      '......hHHHHHhhhh......',
      '.....hHHHHHHhhhhhj....',
      '....hHHHHHhhhhhhhhj...',
      '...hHHHHhhhhhhhhhhjj..',
      '...HHHhhhhhhhhhhhhjj..',
      '...HHhhhhhhhhhhhhhjjj.',
      '...hhhhhhhhhhhhhhhjjj.',
      '...hhhhhhhhhhhhhhjjjj.',
      '......hhhhhhhhhhhjj...',
      '.......jjjhhhhjjj.....',
    ],
  },
};
for (const k in HAIR) { checkMap(k + ' hair f', HAIR[k].f); checkMap(k + ' hair b', HAIR[k].b); }

// ---------------------------------------------------------------------------
function tone(x, x0, w, t) {
  const r = x - x0, e = Math.max(2, Math.round(w * 0.25));
  return r < e ? t[0] : (r >= w - e ? t[2] : t[1]);
}

// small outlined sub-layer helper
function part(out, fn) { const L = new Layer(CW, CH); fn(L); out.over(L.outlined()); }

function drawLeg(L, x0, w, g, off, c) {
  const [dx, dy] = off;
  const p = c.pants, s = c.shoes;
  const bottom = FY - 3 + dy;
  for (let y = g.legTop; y <= bottom; y++) {
    const sh = y >= g.legTop + 3 ? dx : 0;
    for (let i = 0; i < w; i++) L.set(x0 + sh + i, y, i === 0 ? p[0] : (i === w - 1 ? p[2] : p[1]));
  }
  const sx = x0 + dx + (g.F ? -1 : 0), sw = w + 1;
  for (let r = 0; r < 3; r++) {
    const y = FY - 2 + dy + r;
    for (let i = 0; i < sw; i++) {
      if (r === 0 && (g.F ? i === 0 : i === sw - 1)) continue;
      L.set(sx + i, y, r === 0 ? s[0] : (r === 1 ? s[1] : s[2]));
    }
  }
}

function drawTorso(T, c, g) {
  const { tx0, tw, tTop, torsoH } = g;
  const t = c.top;
  for (let y = tTop; y < tTop + torsoH; y++) {
    const fl = c.flare && y >= tTop + torsoH - 5 ? 1 : 0;
    for (let x = tx0 - fl; x < tx0 + tw + fl; x++) {
      if (y === tTop && (x === tx0 || x === tx0 + tw - 1)) continue;
      let col = tone(x, tx0 - fl, tw + 2 * fl, t);
      if (y === tTop + torsoH - 1) col = t[2];
      T.set(x, y, col);
    }
  }
}

function drawHead(H, c, g) {
  const sk = c.skin, cy = g.headCY, rx = 8, ry = 6.5;
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
    for (let x = CX - 9; x <= CX + 9; x++) {
      const nx = (x + 0.5 - CX) / rx, ny = (y + 0.5 - cy) / ry;
      if (nx * nx + ny * ny > 1) continue;
      let col = sk[0];
      if (g.F ? (nx > 0.5 || ny > 0.75) : (nx > 0.3 || ny > 0.6)) col = sk[1];
      if (!g.F) {
        // back of the head is hair, except a small nape at the bottom centre
        const nape = y >= cy + 4 && x >= CX - 3 && x <= CX + 2;
        col = nape ? sk[1] : (nx > 0.4 || ny > 0.2 ? c.hair[2] : c.hair[1]);
      }
      H.set(x, y, col);
    }
  const hb = Math.floor(cy + ry - 0.5);
  for (let y = hb + 1; y < g.tTop + 1; y++) for (let x = CX - 2; x <= CX + 1; x++) H.set(x, y, x === CX + 1 ? sk[2] : sk[1]);
  const eyeY = Math.round(cy - 0.5);
  if (g.F) {
    H.set(CX + 6, eyeY, sk[1]); H.set(CX + 7, eyeY, sk[1]);
    H.set(CX + 6, eyeY + 1, sk[2]); H.set(CX + 7, eyeY + 1, sk[1]); H.set(CX + 8, eyeY + 1, sk[1]);
    H.set(CX + 6, eyeY + 2, sk[1]); H.set(CX + 7, eyeY + 2, sk[1]);
  } else {
    H.set(CX - 8, eyeY, sk[0]); H.set(CX - 7, eyeY, sk[1]);
    H.set(CX - 9, eyeY + 1, sk[0]); H.set(CX - 8, eyeY + 1, sk[1]); H.set(CX - 7, eyeY + 1, sk[2]);
    H.set(CX - 8, eyeY + 2, sk[1]); H.set(CX - 7, eyeY + 2, sk[1]);
  }
  H.stamp(g.F ? c.hairF : c.hairB, 3, Math.round(cy - 11.5), c.tok, c.id + (g.F ? ' hair f' : ' hair b'));
  if (g.F) {
    const ey = eyeY + (g.look === 'up' ? -1 : 0) + (g.look === 'down' ? 1 : 0);
    const eh = (c.eyeH === 1 || g.look === 'down') ? 1 : 2;
    for (let k = 0; k < eh; k++) { H.set(CX - 4, ey + k, 'ol'); H.set(CX, ey + k, 'ol'); }
    H.set(CX - 2, eyeY + 2, sk[1]);
    if (g.look === 'up') { H.set(CX - 3, eyeY + 4, 'ol'); H.set(CX - 2, eyeY + 4, 'ol'); }
    else { H.set(CX - 3, eyeY + 4, c.mouth || sk[2]); H.set(CX - 2, eyeY + 4, c.mouth || sk[2]); }
    if (c.blush) { H.set(CX - 6, eyeY + 2, c.blush); H.set(CX + 2, eyeY + 2, c.blush); }
    if (c.face) c.face(H, g, eyeY);
  } else if (c.faceBack) c.faceBack(H, g, eyeY);
}

// ---------------------------------------------------------------------------
// Arms. Far arm = screen-left, near arm = screen-right (in both facings).
function armCol(L, x, y0, len, dx, c, near, opts = {}) {
  const sl = c.sleeve, sk = c.skin;
  const ts = near ? [sl[1], sl[1], sl[2]] : [sl[0], sl[1], sl[2]];
  const tk = near ? [sk[1], sk[1], sk[2]] : [sk[0], sk[1], sk[2]];
  for (let r = 0; r < len; r++) {
    const sh = r >= 3 ? dx : 0;
    const t = c.shortSleeve && r >= 3 ? tk : ts;
    L.set(x + sh, y0 + r, t[0]); L.set(x + sh + 1, y0 + r, t[1]); L.set(x + sh + 2, y0 + r, t[2]);
  }
  if (opts.noHand) return;
  const hx = x + dx, hy = y0 + len;
  if (c.longSleeve) { L.set(hx, hy, sl[1]); L.set(hx + 1, hy, sl[1]); L.set(hx + 2, hy, sl[2]); L.set(hx, hy + 1, sk[0]); L.set(hx + 1, hy + 1, sk[1]); return; }
  L.set(hx, hy, sk[0]); L.set(hx + 1, hy, sk[0]); L.set(hx + 2, hy, sk[1]);
  L.set(hx, hy + 1, sk[1]); L.set(hx + 1, hy + 1, sk[1]);
}
function hand(L, x, y, c) { const sk = c.skin; L.set(x, y, sk[0]); L.set(x + 1, y, sk[1]); L.set(x, y + 1, sk[1]); L.set(x + 1, y + 1, sk[2]); }
function band(L, x0, x1, y, c, rows = 2) {
  const sl = c.sleeve;
  for (let r = 0; r < rows; r++) for (let x = x0; x <= x1; x++) L.set(x, y + r, sl[r === 0 ? 0 : (r === rows - 1 ? 2 : 1)]);
}
// diagonal 3-wide arm from (xa,ya) to (xb,yb)
function diagArm(L, xa, ya, xb, yb, c, near) {
  const sl = c.sleeve; const n = Math.max(Math.abs(xb - xa), Math.abs(yb - ya));
  for (let i = 0; i <= n; i++) {
    const x = Math.round(xa + (xb - xa) * i / n), y = Math.round(ya + (yb - ya) * i / n);
    L.set(x, y, near ? sl[1] : sl[0]); L.set(x + 1, y, sl[1]); L.set(x + 2, y, sl[2]);
  }
}

function drawArms(out, c, g) {
  const { tx0, tw, tTop, F, f } = g;
  const mode = g.P.arms;
  const xl = tx0 - 3, xr = tx0 + tw;
  const y0 = tTop + 1;
  const far = (fn) => part(out, fn), near = (fn) => part(out, fn);
  switch (mode) {
    case 'down': case 'swing': {
      let dl = 0, dr = 0;
      if (mode === 'swing') { if (f === 0) { dl = -1; dr = 1; } else if (f === 2) { dl = 1; dr = -1; } }
      far(L => armCol(L, xl, y0, 7, dl, c, false));
      if (c.underArm) part(out, L => c.underArm(L, g));
      near(L => armCol(L, xr, y0, 7, dr, c, true));
      break;
    }
    case 'carry': case 'book': {
      if (F) {
        far(L => { armCol(L, xl, y0, 4, 0, c, false, { noHand: true }); band(L, xl, CX - 4, tTop + 5, c); hand(L, CX - 4, tTop + 5, c); });
        near(L => { armCol(L, xr, y0, 4, 0, c, true, { noHand: true }); band(L, CX + 1, xr + 2, tTop + 5, c); hand(L, CX, tTop + 5, c); });
      } else {
        far(L => armCol(L, xl, y0, 5, 0, c, false, { noHand: true }));
        near(L => armCol(L, xr, y0, 5, 0, c, true, { noHand: true }));
      }
      break;
    }
    case 'cross': {
      if (F) {
        far(L => armCol(L, xl, y0, 4, 0, c, false, { noHand: true }));
        near(L => armCol(L, xr, y0, 4, 0, c, true, { noHand: true }));
        part(out, L => { band(L, xl + 1, xr + 1, tTop + 4, c, 3); hand(L, xr - 2, tTop + 3, c); });
      } else {
        far(L => armCol(L, xl - 1, y0, 6, 1, c, false, { noHand: true }));
        near(L => armCol(L, xr + 1, y0, 6, -1, c, true, { noHand: true }));
      }
      break;
    }
    case 'up': {
      const lift = f ? 1 : 0;
      far(L => { diagArm(L, xl + 1, y0 + 1, xl - 1, tTop - 13 - lift, c, false); hand(L, xl, tTop - 15 - lift, c); });
      near(L => { diagArm(L, xr - 1, y0 + 1, xr + 1, tTop - 13 - lift, c, true); hand(L, xr + 1, tTop - 15 - lift, c); });
      break;
    }
    case 'type': {
      if (F) {
        far(L => { armCol(L, xl, y0, 4, 0, c, false, { noHand: true }); band(L, xl, CX - 5, tTop + 6, c); hand(L, CX - 5, tTop + 6 - (f === 0 ? 1 : 0), c); });
        near(L => { armCol(L, xr, y0, 4, 0, c, true, { noHand: true }); band(L, CX + 1, xr + 2, tTop + 6, c); hand(L, CX + 1, tTop + 6 - (f === 1 ? 1 : 0), c); });
      } else {
        far(L => armCol(L, xl, y0 - (f === 0 ? 1 : 0), 6, 0, c, false, { noHand: true }));
        near(L => armCol(L, xr, y0 - (f === 1 ? 1 : 0), 6, 0, c, true, { noHand: true }));
      }
      break;
    }
    case 'rest': {
      far(L => armCol(L, xl, y0, 6, 0, c, false, { noHand: true }));
      near(L => armCol(L, xr, y0, 6, 0, c, true, { noHand: true }));
      break;
    }
    case 'inspect': {
      const s = f ? 1 : 0;
      if (F) {
        far(L => { diagArm(L, xl, y0, xl - 3, tTop - 1, c, false); hand(L, xl - 3, tTop - 2 - s, c); });
        near(L => armCol(L, xr, y0, 7, 0, c, true));
      } else {
        far(L => armCol(L, xl, y0, 7, 0, c, false));
        near(L => { diagArm(L, xr, y0, xr + 2, tTop - 1, c, true); hand(L, xr + 2, tTop - 2 - s, c); });
      }
      break;
    }
    case 'stamp': {
      far(L => armCol(L, xl, y0, 6, 0, c, false, { noHand: true }));
      if (f === 0) near(L => { diagArm(L, xr, y0, xr + 1, tTop - 4, c, true); hand(L, xr + 1, tTop - 6, c); });
      else near(L => { armCol(L, xr, y0, 5, 0, c, true); });
      break;
    }
    case 'talk': {
      // one hand up, explaining something to the others
      far(L => armCol(L, xl, y0, 7, 0, c, false));
      if (f) near(L => { diagArm(L, xr, y0, xr + 2, tTop - 2, c, true); hand(L, xr + 2, tTop - 4, c); });
      else near(L => { diagArm(L, xr, y0, xr + 2, tTop + 3, c, true); hand(L, xr + 2, tTop + 3, c); });
      break;
    }
    case 'page': {
      // both hands hold a page in front of the chest
      far(L => { armCol(L, xl, y0, 4, 0, c, false, { noHand: true }); band(L, xl, CX - 4, tTop + 6, c); });
      near(L => { armCol(L, xr, y0, 4, 0, c, true, { noHand: true }); band(L, CX + 1, xr + 2, tTop + 6, c); });
      break;
    }
    case 'water': {
      far(L => armCol(L, xl, y0, 7, 0, c, false));
      near(L => { diagArm(L, xr, y0, xr + 1, tTop + 4, c, true); hand(L, xr + 1, tTop + 5, c); });
      break;
    }
    case 'reach': {
      if (F) {
        far(L => armCol(L, xl, y0, 7, 0, c, false));
        near(L => armCol(L, xr, y0, 7, -1, c, true));
      } else {
        far(L => armCol(L, xl, y0, 6, 1, c, false, { noHand: true }));
        near(L => { diagArm(L, xr, y0, xr + 2, tTop + 6, c, true); hand(L, xr + 2, tTop + 8, c); });
      }
      break;
    }
    case 'mug': {
      if (f === 0) far(L => { armCol(L, xl, y0, 4, 0, c, false, { noHand: true }); band(L, xl, tx0 + 2, tTop + 5, c); hand(L, tx0 + 2, tTop + 5, c); });
      else far(L => { diagArm(L, xl, y0 + 2, CX - 7, tTop - 1, c, false); hand(L, CX - 6, tTop - 3, c); });
      near(L => { armCol(L, xr, y0, 4, 0, c, true, { noHand: true }); band(L, CX + 1, xr + 2, tTop + 6, c); hand(L, CX + 1, tTop + 6, c); });
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Props (drawn last, outlined separately)
function note(L, x, y, acc) {
  L.rect(x, y, 6, 5, 'cr1');
  L.rect(x, y, 6, 1, acc);
  L.set(x + 1, y + 2, 'cr3'); L.set(x + 2, y + 2, 'cr3'); L.set(x + 3, y + 2, 'cr3');
  L.set(x + 1, y + 3, 'cr3'); L.set(x + 2, y + 3, 'cr3');
  L.set(x + 5, y + 4, 'cr2');
}
function envelope(L, x, y) {
  L.rect(x, y, 7, 5, 'cr1');
  L.set(x, y, 'cr2'); L.set(x + 6, y, 'cr2'); L.set(x + 1, y + 1, 'cr3'); L.set(x + 5, y + 1, 'cr3');
  L.set(x + 2, y + 2, 'cr3'); L.set(x + 4, y + 2, 'cr3'); L.set(x + 3, y + 3, 'red2');
  for (let i = 0; i < 7; i++) L.set(x + i, y + 4, 'cr2');
}
function magnifier(L, x, y) {
  // ring 6x6 with lens
  const ring = ['.kkkk.', 'kbbwbk', 'kbbbbk', 'kbbbbk', 'kbbbbk', '.kkkk.'];
  L.stamp(ring, x, y, { k: 'mt3', b: 'blu1', w: 'wht' }, 'magnifier');
}

const STAMP = [
  '.kKk.',
  '.kkk.',
  '..hH.',
  '..hH.',
  'bbbbB',
  'BBBBB',
];
const BINOC = [
  'ama.ama',
  'mmmkmmm',
  'mmd.mmd',
  'mmd.mmd',
  'bbd.bbd',
];
checkMap('stamp', STAMP); checkMap('binoculars', BINOC);

function drawProps(out, c, g) {
  const { tx0, tw, tTop, F, f, P } = g;
  const xl = tx0 - 3, xr = tx0 + tw;
  const hold = P.hold;
  if (P.arms === 'carry') {
    part(out, L => {
      if (hold === 'env') { if (F) envelope(L, CX - 4, tTop + 1); else envelope(L, xr - 1, tTop - 2); }
      else { if (F) note(L, CX - 3, tTop + 1, c.acc[1]); else note(L, xr - 1, tTop - 3, c.acc[1]); }
    });
  }
  if (P.arms === 'book') {
    part(out, L => {
      if (!F) return;
      const bx = CX - 6, by = tTop + 2;
      L.rect(bx, by + 1, 11, 5, 'pnk3');
      L.rect(bx + 1, by, 4, 5, 'cr1'); L.rect(bx + 6, by, 4, 5, 'cr2'); L.rect(bx + 5, by + 1, 1, 5, 'cr3');
      for (let k = 0; k < 3; k++) { L.set(bx + 2, by + 1 + k, 'cr3'); L.set(bx + 3, by + 1 + k, 'cr3'); L.set(bx + 7, by + 1 + k, 'cr3'); L.set(bx + 8, by + 1 + k, 'cr3'); }
      hand(L, bx - 1, by + 4, c); hand(L, bx + 10, by + 4, c);
    });
  }
  if (P.arms === 'inspect') {
    part(out, L => {
      const s = f ? 1 : 0;
      if (F) { magnifier(L, xl - 8, tTop - 8 - s); L.line(xl - 4, tTop - 3 - s, xl - 3, tTop - 2 - s, 'wd3'); }
      else { magnifier(L, xr + 1, tTop - 9 - s); L.set(xr + 3, tTop - 3 - s, 'wd3'); }
    });
  }
  if (P.arms === 'stamp' || (c.id === 'judge' && (P.arms === 'down' || P.arms === 'swing'))) {
    // a chunky rubber stamp: violet knob, wooden handle, violet base
    part(out, L => {
      let x, y;
      if (P.arms === 'stamp') { x = f === 0 ? xr - 1 : xr - 2; y = f === 0 ? tTop - 8 : tTop + 4; }
      else { x = xr - 2 + (P.arms === 'swing' ? (f === 0 ? 1 : f === 2 ? -1 : 0) : 0); y = tTop + 6; }
      L.stamp(STAMP, x, y, { k: 'vio2', K: 'vio1', h: 'wd2', H: 'wd3', b: 'vio2', B: 'vio3' }, 'stamp');
    });
    if (P.arms === 'stamp' && f === 1) {
      // fresh ink on the page
      out.set(xr - 3, tTop + 11, 'vio1'); out.set(xr + 3, tTop + 11, 'vio1'); out.set(xr - 3, tTop + 9, 'vio1'); out.set(xr + 3, tTop + 9, 'vio1');
    }
  }
  if (P.arms === 'page') {
    part(out, L => {
      if (!F) return;
      const x = CX - 5, y = tTop + 1 - (f ? 1 : 0);
      L.rect(x, y, 9, 7, 'wht'); L.rect(x, y, 9, 1, 'cr2');
      for (let k = 0; k < 3; k++) for (let i = 1; i < 7 - (k === 2 ? 2 : 0); i++) L.set(x + i, y + 2 + k * 2, 'cr3');
      hand(L, x - 1, y + 5, c); hand(L, x + 8, y + 5, c);
    });
  }
  if (P.arms === 'water') {
    part(out, L => {
      const x = xr, y = tTop + 3;
      L.rect(x, y, 5, 4, 'grn2'); L.rect(x, y, 5, 1, 'grn1'); L.rect(x + 4, y + 1, 1, 3, 'grn3');
      L.set(x + 5, y, 'grn3'); L.set(x + 6, y - 1, 'grn3');
      L.set(x - 1, y + 1, 'grn3'); L.set(x - 1, y + 2, 'grn3');
    });
    // drops are drawn without outline
    const d = f ? 2 : 0;
    out.set(xr + 6, tTop + 1 + d, 'blu1'); out.set(xr + 6, tTop + 4 + d, 'blu2');
  }
  if (P.arms === 'reach' && hold === 'env' && f === 0) {
    part(out, L => { if (F) envelope(L, xr - 2, tTop + 8); else envelope(L, xr + 1, tTop + 8); });
  }
  if (P.arms === 'reach' && hold === 'note' && f === 0) {
    part(out, L => { if (F) note(L, xr - 2, tTop + 7, c.acc[1]); else note(L, xr + 1, tTop + 6, c.acc[1]); });
  }
  if (P.arms === 'mug') {
    part(out, L => {
      const x = f === 0 ? tx0 : CX - 8, y = f === 0 ? tTop + 2 : tTop - 6;
      L.rect(x, y, 4, 4, 'red2'); L.rect(x, y, 4, 1, 'red1'); L.rect(x + 3, y + 1, 1, 3, 'red3');
      L.set(x - 1, y + 1, 'red3'); L.set(x - 1, y + 2, 'red3');
    });
  }
  if (c.front) part(out, L => c.front(L, g));
}

// ---------------------------------------------------------------------------
function poseParams(c, name) {
  const m = name.match(/^([a-zA-Z]+)(\d?)$/);
  const k = m[1], f = +(m[2] || 0);
  const walkBob = (f % 2) ? -1 : 0;
  switch (k) {
    case 'stand': return { legs: 'stand', arms: c.idleArms || 'down', f: 0, bob: 0 };
    case 'idle': return { legs: 'stand', arms: c.idleArms || 'down', f: 0, bob: f };
    case 'walk': return { legs: 'walk', arms: c.walkArms || 'swing', f, bob: walkBob };
    case 'carry': return { legs: 'walk', arms: 'carry', f, bob: walkBob, hold: 'note' };
    case 'carryEnv': return { legs: 'walk', arms: 'carry', f, bob: walkBob, hold: 'env' };
    case 'hold': return { legs: 'stand', arms: 'carry', f: 0, bob: 0, hold: 'note' };
    case 'sit': return { legs: 'none', arms: 'type', f, drop: 4 };
    case 'sitIdle': return { legs: 'none', arms: 'rest', f: 0, drop: 4 + f };
    case 'sitStretch': return { legs: 'none', arms: 'up', f, drop: 4 };
    case 'stretch': return { legs: 'stand', arms: 'up', f, bob: f ? -1 : 0 };
    case 'inspect': return { legs: 'stand', arms: 'inspect', f };
    case 'stamp': return { legs: 'none', arms: 'stamp', f, drop: 4 };
    case 'water': return { legs: 'stand', arms: 'water', f };
    case 'talk': return { legs: 'stand', arms: 'talk', f };
    case 'page': return { legs: 'stand', arms: 'page', f };
    case 'sitPage': return { legs: 'none', arms: 'page', f, drop: 4 };
    case 'mug': return { legs: 'none', arms: 'mug', f, drop: 4 };
    case 'look': return { legs: 'none', arms: 'mug', f: 0, drop: 4, look: 'up' };
    case 'file': return { legs: 'stand', arms: 'reach', f, hold: 'note' };
    case 'drop': return { legs: 'stand', arms: 'reach', f, hold: 'env' };
  }
  console.error('[pose] unknown pose', name);
  return { legs: 'stand', arms: 'down', f: 0 };
}

export function buildFrame(c, facing, poseName) {
  const P = poseParams(c, poseName);
  const F = facing === 'f';
  const tall = c.tall || 0, w = c.wide || 0;
  const legTop = FY - 2 - (7 + tall);
  const torsoH = 11 + (c.torsoLong || 0);
  const bob = P.bob || 0;
  const tTop = legTop - 11 + (P.drop || 0) + bob;
  const g = { F, f: P.f || 0, P, c, legTop, torsoH, tTop, tx0: CX - 6 - w, tw: 12 + 2 * w, headCY: tTop - 7.5, look: P.look };
  const out = new Layer(CW, CH);

  if (c.behind) part(out, L => c.behind(L, g));
  if (P.legs !== 'none') {
    let far = [0, 0], near = [0, 0];
    if (P.legs === 'walk') {
      const s = F ? 1 : -1;
      if (g.f === 0) { far = [-s, s]; near = [s, -s]; } else if (g.f === 2) { far = [s, -s]; near = [-s, s]; }
    }
    part(out, L => drawLeg(L, CX - 5, 4, g, far, c));
    part(out, L => drawLeg(L, CX, 4, g, near, c));
  }
  part(out, L => { drawTorso(L, c, g); if (c.torso) c.torso(L, g); });
  if (c.neck) part(out, L => c.neck(L, g));
  if (c.underArm && P.arms !== 'down' && P.arms !== 'swing' && P.arms !== 'carry') { /* papers only while arms hang */ }
  part(out, L => drawHead(L, c, g));
  if (c.over) part(out, L => c.over(L, g));
  drawArms(out, c, g);
  drawProps(out, c, g);
  if (c.overArms) part(out, L => c.overArms(L, g));
  return out;
}

// ---------------------------------------------------------------------------
// The seven figures
function tokFor(c) {
  return { H: c.hair[0], h: c.hair[1], j: c.hair[2], A: c.acc[0], a: c.acc[1], q: c.acc[2], K: 'ol' };
}

export const CHARS = [
  {
    id: 'scoutA', name: 'SCOUT A', accent: '#5cc8ff', acc: ['blu1', 'blu2', 'blu3'],
    skin: SKIN.L, hair: ['wd2', 'wd3', 'wd4'],
    top: ['blu1', 'blu2', 'blu3'], sleeve: ['cr1', 'cr2', 'cr3'], shortSleeve: true,
    pants: ['rug2', 'rug3', 'dk'], shoes: ['wd3', 'wd4', 'dk'],
    blush: 'red1',
    torso(L, g) {
      const { tTop, tx0, tw, F } = g;
      if (F) {
        for (let y = tTop; y < tTop + 9; y++) { L.set(CX - 1, y, 'cr1'); L.set(CX, y, 'cr2'); }
        L.set(CX - 2, tTop, 'cr1'); L.set(CX + 1, tTop, 'cr2');
        // pockets
        for (const px of [tx0 + 1, tx0 + tw - 4]) { L.rect(px, tTop + 6, 3, 3, 'blu3'); L.rect(px, tTop + 6, 3, 1, 'blu1'); }
        // satchel strap: near shoulder to far hip
        L.line(tx0 + tw - 3, tTop, tx0 + 1, tTop + 9, 'wd3');
        // binocular neck strap (the binoculars themselves are drawn as a prop)
        L.set(CX - 4, tTop, 'dk'); L.set(CX - 4, tTop + 1, 'dk'); L.set(CX + 2, tTop, 'dk'); L.set(CX + 2, tTop + 1, 'dk');
      } else {
        L.line(tx0 + 2, tTop, tx0 + tw - 2, tTop + 9, 'wd3');
        for (let y = tTop + 2; y < tTop + 10; y++) L.set(CX, y, 'blu3');
      }
    },
    front(L, g) {
      const { tTop, tx0, tw, F } = g;
      if (F && g.P.arms !== 'carry') L.stamp(BINOC, CX - 4, tTop + 2, { a: 'mt1', m: 'mt2', d: 'mt3', k: 'dk', b: 'blu1' }, 'binoculars');
      const x = F ? tx0 - 4 : tx0 + tw - 2, y = tTop + 7;
      L.rect(x, y, 6, 5, 'wd2'); L.rect(x, y, 6, 2, 'wd1'); L.rect(x + 5, y, 1, 5, 'wd3');
      L.rect(x, y + 4, 6, 1, 'wd3'); L.set(x + 2, y + 2, 'amb2'); L.set(x + 3, y + 2, 'amb2');
    },
    workStatus: 'READING 3 PAGES',
  },
  {
    id: 'scoutB', name: 'SCOUT B', accent: '#7ee787', acc: ['grn1', 'grn2', 'grn3'],
    skin: SKIN.D, hair: ['dk', 'ol', 'ol'], tall: 2,
    top: ['grn1', 'grn2', 'grn3'], sleeve: ['grn1', 'grn2', 'grn3'],
    pants: ['mt2', 'mt3', 'dk'], shoes: ['wd3', 'wd4', 'dk'],
    mouth: 'sk5',
    torso(L, g) {
      const { tTop, tx0, tw, F } = g;
      if (F) {
        for (let y = tTop + 1; y < tTop + 10; y++) L.set(CX - 1, y, 'grn3');
        L.set(CX - 2, tTop, 'grn3'); L.set(CX, tTop, 'grn3');
        for (let y = tTop; y < tTop + 7; y++) { L.set(tx0 + 2, y, 'wd3'); L.set(tx0 + tw - 3, y, 'wd4'); }
        L.set(tx0 + 2, tTop + 4, 'amb2'); L.set(tx0 + tw - 3, tTop + 4, 'amb3');
      }
    },
    behind(L, g) {
      if (!g.F) return;
      const { tTop, tx0, tw } = g;
      const x0 = tx0 + tw - 4;
      // rolled map sticking out up and right (behind the pack)
      for (let i = 0; i < 10; i++) {
        const x = x0 + 4 + Math.round(i * 0.4), y = tTop - 5 - i;
        L.set(x, y, 'cr1'); L.set(x + 1, y, 'cr1'); L.set(x + 2, y, 'cr2'); L.set(x + 3, y, 'cr3');
      }
      L.set(x0 + 8, tTop - 15, 'cr3'); L.set(x0 + 9, tTop - 15, 'cr2'); L.set(x0 + 10, tTop - 15, 'cr3');
      L.set(x0 + 9, tTop - 14, 'wd3');
      for (let k = 0; k < 4; k++) L.set(x0 + 6 + k, tTop - 10, 'red3');
      for (let y = tTop - 6; y < tTop + 9; y++) for (let x = x0; x < x0 + 10; x++) {
        if (y === tTop - 6 && (x === x0 || x >= x0 + 8)) continue;
        if (y === tTop - 5 && x === x0 + 9) continue;
        L.set(x, y, x > x0 + 7 ? (y < tTop - 1 ? 'grn3' : 'wd3') : (y < tTop - 1 ? 'grn2' : 'wd2'));
      }
      for (let x = x0; x < x0 + 10; x++) L.set(x, tTop - 1, 'grn3');
      L.set(x0 + 5, tTop, 'amb2');
    },
    over(L, g) {
      if (g.F) return;
      const { tTop, tx0, tw } = g;
      // big rucksack on the back
      const x0 = tx0 - 1, x1 = tx0 + tw;
      for (let y = tTop - 3; y < tTop + 10; y++) for (let x = x0; x <= x1; x++) {
        if ((y === tTop - 3) && (x === x0 || x === x1)) continue;
        L.set(x, y, tone(x, x0, x1 - x0 + 1, ['wd1', 'wd2', 'wd3']));
      }
      for (let y = tTop - 3; y < tTop + 2; y++) for (let x = x0; x <= x1; x++) {
        if ((y === tTop - 3) && (x === x0 || x === x1)) continue;
        L.set(x, y, tone(x, x0, x1 - x0 + 1, ['grn1', 'grn2', 'grn3']));
      }
      for (let x = x0; x <= x1; x++) L.set(x, tTop + 2, 'grn3');
      L.rect(x0 + 3, tTop + 5, x1 - x0 - 5, 4, 'wd3'); L.rect(x0 + 3, tTop + 5, x1 - x0 - 5, 1, 'wd2');
      L.set(x0 + 3, tTop + 2, 'amb2'); L.set(x1 - 3, tTop + 2, 'amb2');
      L.set(x0 + 3, tTop + 3, 'wd4'); L.set(x1 - 3, tTop + 3, 'wd4');
      for (let i = 0; i < 11; i++) {
        const x = x0 + 1 - Math.round(i * 0.4), y = tTop - 3 - i;
        L.set(x, y, 'cr1'); L.set(x + 1, y, 'cr1'); L.set(x + 2, y, 'cr2'); L.set(x + 3, y, 'cr3');
      }
      L.set(x0 - 3, tTop - 14, 'cr3'); L.set(x0 - 2, tTop - 14, 'cr2'); L.set(x0 - 1, tTop - 14, 'cr3');
      L.set(x0 - 2, tTop - 13, 'wd3');
      for (let k = 0; k < 4; k++) L.set(x0 - 1 + k, tTop - 8, 'red3');
    },
    workStatus: 'READING 2 PAGES',
  },
  {
    id: 'skeptic', name: 'SKEPTIC', accent: '#ff7b72', acc: ['red1', 'red2', 'red3'],
    skin: SKIN.L, hair: ['dk', 'ol', 'ol'],
    top: ['red1', 'red2', 'red3'], sleeve: ['red1', 'red2', 'red3'],
    pants: ['rug2', 'rug3', 'dk'], shoes: ['mt3', 'dk', 'ol'],
    idleArms: 'cross',
    mouth: 'sk3',
    neck(L, g) {
      const { tTop } = g;
      for (let x = CX - 3; x <= CX + 2; x++) { L.set(x, tTop - 2, 'red1'); L.set(x, tTop - 1, x > CX ? 'red3' : 'red2'); L.set(x, tTop, 'red3'); }
    },
    torso(L, g) {
      const { tTop, tx0, tw, torsoH } = g;
      for (let x = tx0; x < tx0 + tw; x += 2) L.set(x, tTop + torsoH - 1, 'red2');
    },
    face(H, g, ey) {
      // round glasses with 1px highlight
      const fr = 'red3';
      const lens = (x) => {
        H.set(x + 1, ey - 1, fr); H.set(x + 2, ey - 1, fr);
        H.set(x, ey, fr); H.set(x + 3, ey, fr); H.set(x, ey + 1, fr); H.set(x + 3, ey + 1, fr);
        H.set(x + 1, ey + 2, fr); H.set(x + 2, ey + 2, fr);
        H.set(x + 1, ey, 'wht'); H.set(x + 1, ey + 1, 'sk1');
        H.set(x + 2, ey, 'ol'); H.set(x + 2, ey + 1, 'ol');
      };
      lens(CX - 6); lens(CX - 1); H.set(CX - 2, ey, fr);
      // flat, unimpressed brows
      H.set(CX - 6, ey - 3, 'ol'); H.set(CX - 5, ey - 3, 'ol'); H.set(CX - 4, ey - 3, 'ol');
      H.set(CX, ey - 3, 'ol'); H.set(CX + 1, ey - 3, 'ol');
      // flat mouth
      H.set(CX - 4, ey + 4, 'sk3');
    },
    faceShift: 1,
    workStatus: 'CHECKING SOURCES',
  },
  {
    id: 'editor', name: 'EDITOR', accent: '#e3b341', acc: ['amb1', 'amb2', 'amb3'],
    skin: SKIN.M, hair: ['wd1', 'wd2', 'wd3'], wide: 1,
    top: ['amb1', 'amb2', 'amb3'], sleeve: ['amb1', 'amb2', 'amb3'],
    pants: ['rug1', 'rug2', 'rug3'], shoes: ['wd3', 'wd4', 'dk'],
    mouth: 'sk4',
    torso(L, g) {
      const { tTop, tx0, tw, F } = g;
      if (F) {
        for (let y = tTop; y < tTop + 9; y++) for (let x = CX - 2; x <= CX + 1; x++) L.set(x, y, x === CX + 1 ? 'cr2' : 'cr1');
        L.set(CX - 3, tTop, 'cr1'); L.set(CX + 2, tTop, 'cr2');
        L.set(CX + 2, tTop + 3, 'amb3'); L.set(CX + 2, tTop + 6, 'amb3');
        L.rect(tx0 + 1, tTop + 6, 3, 2, 'amb3');
      }
      for (let x = tx0; x < tx0 + tw; x += 2) L.set(x, tTop + g.torsoH - 1, 'amb2');
    },
    underArm(L, g) {
      const { tTop, tx0, tw, F } = g;
      const x = F ? tx0 + tw - 2 : tx0 - 4, y = tTop + 3;
      L.rect(x, y, 6, 6, 'cr1'); L.rect(x, y + 5, 6, 1, 'cr3');
      L.rect(x + 1, y + 1, 4, 1, 'cr2'); L.rect(x + 1, y + 3, 3, 1, 'cr2');
      L.set(x, y + 2, 'cr2'); L.set(x + 5, y + 4, 'cr3');
    },
    over(L, g) {
      // pencil through the bun
      const hy = Math.round(g.headCY - 11.5);
      if (g.F) {
        for (let i = 0; i < 7; i++) L.set(3 + 13 + i, hy + 3 - Math.floor(i / 2), i === 0 ? 'dk' : (i === 6 ? 'pnk2' : 'amb2'));
      } else {
        for (let i = 0; i < 9; i++) L.set(3 + 6 + i, hy + 2 - Math.floor(i / 3), i === 0 ? 'dk' : (i === 8 ? 'pnk2' : 'amb2'));
      }
    },
    workStatus: 'WRITING SECTION 2',
  },
  {
    id: 'reader', name: 'READER', accent: '#f778ba', acc: ['pnk1', 'pnk2', 'pnk3'],
    skin: SKIN.M, hair: ['wd3', 'wd4', 'dk'], wide: 1, torsoLong: 2, longSleeve: true,
    top: ['pnk1', 'pnk2', 'pnk3'], sleeve: ['pnk1', 'pnk2', 'pnk3'],
    pants: ['mt2', 'mt3', 'dk'], shoes: ['cr1', 'cr2', 'cr3'],
    idleArms: 'book', walkArms: 'book',
    blush: 'red1',
    torso(L, g) {
      const { tTop, tx0, tw, torsoH } = g;
      for (let x = tx0; x < tx0 + tw; x += 2) { L.set(x, tTop + torsoH - 1, 'pnk2'); L.set(x + 1, tTop + torsoH - 2, 'pnk3'); }
      for (let y = tTop + 2; y < tTop + torsoH - 3; y += 2) L.set(CX - 1, y, 'pnk1');
    },
    neck(L, g) {
      const { tTop, F } = g;
      for (let x = CX - 5; x <= CX + 4; x++) L.set(x, tTop - 1, 'dk');
      L.rect(CX - 7, tTop - 3, 3, 4, 'mt3'); L.set(CX - 7, tTop - 3, 'mt2'); L.set(CX - 6, tTop - 2, 'pnk2');
      L.rect(CX + 4, tTop - 3, 3, 4, 'mt3'); L.set(CX + 4, tTop - 3, 'mt2'); L.set(CX + 5, tTop - 2, 'pnk2');
    },
    workStatus: 'READING 4 PAGES',
  },
  {
    id: 'judge', name: 'JUDGE', accent: '#d2a8ff', acc: ['vio1', 'vio2', 'vio3'],
    skin: SKIN.D, hair: ['mt1', 'mt2', 'mt3'], wide: 1, torsoLong: 5, flare: true,
    top: ['vio2', 'vio3', 'dk'], sleeve: ['vio2', 'vio3', 'dk'],
    pants: ['dk', 'ol', 'ol'], shoes: ['mt3', 'dk', 'ol'],
    eyeH: 1, mouth: 'sk5',
    torso(L, g) {
      const { tTop, torsoH, F } = g;
      if (F) {
        for (let y = tTop + 1; y < tTop + torsoH - 1; y++) { L.set(CX - 4, y, 'vio1'); L.set(CX + 2, y, 'vio1'); }
        L.set(CX - 3, tTop, 'cr1'); L.set(CX - 2, tTop, 'cr1'); L.set(CX + 1, tTop, 'cr2'); L.set(CX, tTop, 'cr2');
        L.set(CX - 2, tTop + 1, 'cr1'); L.set(CX, tTop + 1, 'cr2'); L.set(CX - 1, tTop + 2, 'cr2'); L.set(CX - 1, tTop + 1, 'cr1');
      } else {
        for (let y = tTop + 2; y < tTop + torsoH - 1; y++) L.set(CX - 1, y, 'dk');
        for (let x = CX - 4; x <= CX + 3; x++) L.set(x, tTop, 'vio1');
      }
    },
    face(H, g, ey) {
      // bushy grey brows and a crease
      H.set(CX - 5, ey - 1, 'mt1'); H.set(CX - 4, ey - 1, 'mt1'); H.set(CX - 3, ey - 1, 'mt2');
      H.set(CX - 1, ey - 1, 'mt2'); H.set(CX, ey - 1, 'mt1'); H.set(CX + 1, ey - 1, 'mt1');
      H.set(CX - 5, ey + 2, 'sk4');
    },
    workStatus: 'READING DRAFT',
  },
  {
    id: 'you', name: 'YOU', accent: '#fffbf0', acc: ['wht', 'cr1', 'cr2'],
    skin: SKIN.M, hair: ['wd4', 'dk', 'ol'],
    top: ['mt1', 'mt2', 'mt3'], sleeve: ['mt1', 'mt2', 'mt3'],
    pants: ['rug1', 'rug2', 'rug3'], shoes: ['wht', 'cr2', 'cr3'],
    mouth: 'sk4',
    behind(L, g) {
      if (!g.F) return;
      const { tTop, tx0, tw } = g;
      for (let y = tTop - 3; y < tTop + 1; y++) for (let x = tx0 + 1; x < tx0 + tw - 1; x++) L.set(x, y, x > CX + 2 ? 'mt3' : 'mt2');
    },
    torso(L, g) {
      const { tTop, tx0, tw, F } = g;
      if (F) {
        for (let y = tTop + 1; y < tTop + 4; y++) { L.set(CX - 3, y, 'wht'); L.set(CX + 1, y, 'wht'); }
        for (let x = tx0 + 2; x < tx0 + tw - 2; x++) L.set(x, tTop + 6, 'mt3');
        L.set(tx0 + 2, tTop + 7, 'mt3'); L.set(tx0 + tw - 3, tTop + 7, 'mt3');
      }
      for (let x = tx0; x < tx0 + tw; x++) L.set(x, tTop + g.torsoH - 2, 'mt3');
    },
    over(L, g) {
      if (g.F) return;
      const { tTop, tx0, tw } = g;
      for (let y = tTop - 1; y < tTop + 5; y++) for (let x = tx0 + 2; x < tx0 + tw - 2; x++) {
        if (y === tTop + 4 && (x === tx0 + 2 || x === tx0 + tw - 3)) continue;
        L.set(x, y, y === tTop - 1 ? 'mt3' : tone(x, tx0 + 2, tw - 4, ['mt1', 'mt2', 'mt3']));
      }
    },
    workStatus: '',
  },
];
for (const c of CHARS) {
  c.hairF = HAIR[c.id].f; c.hairB = HAIR[c.id].b;
  c.tok = tokFor(c);
}

// ---------------------------------------------------------------------------
// frame cache: canvases for facing 'f'/'b' and mirrored
const cache = new Map();
export function frame(c, facing, pose) {
  const key = c.id + '|' + facing + '|' + pose;
  let e = cache.get(key);
  if (!e) {
    const L = buildFrame(c, facing, pose);
    e = { n: L.toCanvas(false), m: L.toCanvas(true) };
    cache.set(key, e);
  }
  return e;
}
// direction -> {facing, mirror}
export function dirInfo(dir) {
  switch (dir) {
    case 'SW': return { facing: 'f', mirror: false };
    case 'SE': return { facing: 'f', mirror: true };
    case 'NE': return { facing: 'b', mirror: false };
    case 'NW': return { facing: 'b', mirror: true };
  }
  return { facing: 'f', mirror: false };
}
export function sprite(c, dir, pose) {
  const d = dirInfo(dir);
  const e = frame(c, d.facing, pose);
  return d.mirror ? e.m : e.n;
}
