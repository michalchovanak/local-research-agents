// What is on an agent's screen (or handheld) for each phase. Drawn into the emissive layer,
// so it glows. Pure drawing: `c` is a 2D context in world pixels, nothing is read from state.

const hash = (i) => { let x = (Math.imul(i + 1, 2654435761) ^ Math.imul(i + 7, 1597334677)) >>> 0; x ^= x >>> 15; return (Math.imul(x, 2246822519) >>> 0) / 4294967296; };

const tintCache = new Map();
/** f in -1..1: toward black (<0) or white (>0). */
export function tint(hex, f) {
  const key = hex + f;
  let v = tintCache.get(key);
  if (!v) {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => Math.max(0, Math.min(255, Math.round(f < 0 ? x * (1 + f) : x + (255 - x) * f))));
    v = `rgb(${ch[0]},${ch[1]},${ch[2]})`;
    tintCache.set(key, v);
  }
  return v;
}

const VERDICT = { keep: '#4ade80', weak: '#fbbf24', reject: '#f87171' };

/**
 * o: { color, t (ms, 0 when reduced motion), seed, power 0..1.2, score (0..10|null), marks: ['keep'|'weak'|'reject'...] }
 */
export function drawContent(c, x, y, w, h, phase, o) {
  const { color, t, seed } = o;
  const bright = tint(color, 0.55);
  const mid = color;
  const dim = tint(color, -0.45);
  c.globalAlpha = Math.min(1, o.power);
  const R = (rx, ry, rw, rh, col) => { c.fillStyle = col; c.fillRect(Math.round(rx), Math.round(ry), Math.max(1, Math.round(rw)), Math.max(1, Math.round(rh))); };
  const iw = w - 2; // inner width
  const rows = Math.floor((h - 1) / 2);
  const lineLen = (i, lo = 0.35) => Math.max(2, Math.round(iw * (lo + (1 - lo) * hash(seed * 31 + i))));
  // panel
  R(x, y, w, h, tint(color, -0.86));

  switch (phase) {
    case 'searching': {
      // a search field, then result rows flicking by
      R(x + 1, y, iw, 1, dim);
      const cur = Math.floor(t / 420) % 2 ? 1 : 0;
      R(x + 1 + Math.min(iw - 1, 2 + (Math.floor(t / 140) % 4)), y, 1, 1, cur ? bright : mid);
      const pitch = h >= 9 ? 3 : 2;
      const shift = Math.floor(t / 150) % pitch;
      const base = Math.floor(t / 150 / pitch);
      const hot = Math.floor(t / 520) % Math.max(1, Math.floor((h - 2) / pitch));
      for (let k = -1; k < Math.ceil(h / pitch) + 1; k++) {
        const ry = y + 2 + k * pitch + (pitch - shift) - pitch;
        if (ry < y + 1 || ry > y + h - 1) continue;
        const id = base + k;
        R(x + 1, ry, lineLen(id, 0.5), 1, k === hot ? bright : mid);
        if (pitch === 3 && ry + 1 < y + h) R(x + 1, ry + 1, lineLen(id + 99, 0.3), 1, dim);
      }
      break;
    }
    case 'reading': {
      // a page of text scrolling by, a reading marker and a scrollbar
      const scroll = Math.floor(t / 260);
      for (let r = 0; r < rows + 1; r++) {
        const id = scroll + r;
        const ry = y + h - 2 - r * 2 + 0;
        if (ry < y || ry > y + h - 2) continue;
        const para = hash(id * 7 + seed) > 0.8;
        if (para) continue;
        R(x + 1, ry, Math.max(2, iw - 2 - (hash(id + seed) > 0.6 ? 2 : 0)), 1, r === Math.floor(rows / 2) ? bright : dim);
      }
      const frac = (t / 6500) % 1;
      R(x + w - 2, y + 1 + Math.round(frac * (h - 4)), 1, 2, bright);
      break;
    }
    case 'writing': {
      // text lines grow, the cursor blinks, the page restarts when it is full
      const cps = 11; // characters per second
      const chars = Math.floor((t / 1000) * cps);
      const perLine = Math.max(4, iw * 2);
      const maxLines = Math.max(1, rows);
      const total = chars % (perLine * (maxLines + 1));
      const lineNow = Math.floor(total / perLine);
      for (let i = 0; i <= Math.min(lineNow, maxLines - 1); i++) {
        const full = i < lineNow;
        const len = full ? lineLen(i + seed, 0.55) : Math.max(1, Math.round(((total % perLine) / perLine) * iw));
        R(x + 1, y + 1 + i * 2, len, 1, full ? mid : bright);
        if (!full && Math.floor(t / 300) % 2) R(x + 1 + len, y + 1 + i * 2, 1, 1, '#ffffff');
      }
      break;
    }
    case 'reviewing': {
      // a checklist; verdict squares appear one after another
      const n = Math.max(1, rows);
      const step = Math.floor(t / 520) % (n + 2);
      for (let i = 0; i < n; i++) {
        const ry = y + 1 + i * 2;
        R(x + 3, ry, Math.max(2, iw - 3 - (i % 2)), 1, dim);
        if (i < step) {
          const v = o.marks && o.marks.length ? o.marks[(i + seed) % o.marks.length] : ['keep', 'weak', 'keep', 'reject'][(i + seed) % 4];
          R(x + 1, ry, 1, 1, VERDICT[v] || mid);
        } else R(x + 1, ry, 1, 1, dim);
      }
      break;
    }
    case 'judging': {
      // rubric bars sweeping to the score
      const n = Math.max(2, Math.min(4, rows));
      const target = o.score != null ? o.score / 10 : null;
      for (let i = 0; i < n; i++) {
        const ry = y + 1 + i * 2;
        R(x + 1, ry, iw, 1, tint(color, -0.7));
        const sweep = 0.5 + 0.5 * Math.sin(t / 380 + i * 1.7);
        const f = target != null ? Math.max(0.1, Math.min(1, target + (hash(i + seed) - 0.5) * 0.18)) : sweep;
        R(x + 1, ry, Math.max(1, Math.round(iw * f)), 1, i % 2 ? mid : bright);
      }
      break;
    }
    case 'planning': {
      // a list of bullets being written, one after another
      const n = Math.max(1, rows);
      const shown = (Math.floor(t / 650) % (n + 2));
      for (let i = 0; i < Math.min(shown, n); i++) {
        const ry = y + 1 + i * 2;
        R(x + 1, ry, 1, 1, bright);
        R(x + 3, ry, lineLen(i + seed * 3, 0.4) - 2, 1, mid);
      }
      break;
    }
    case 'game': {
      // a tiny game on the screen: snake, pong or falling blocks
      const g = o.game || 'snake';
      const tick = Math.floor(t / 160);
      if (g === 'snake') {
        const per = 2 * (iw + h - 3);
        const pos = (n) => { const k = ((n % per) + per) % per; return k < iw - 1 ? [k, 0] : k < iw + h - 3 ? [iw - 2, k - (iw - 2)] : k < 2 * iw + h - 5 ? [iw - 2 - (k - (iw + h - 4)), h - 2] : [0, h - 2 - (k - (2 * iw + h - 5))]; };
        for (let i = 0; i < 4; i++) { const [px, py] = pos(tick - i); R(x + 1 + px, y + 1 + Math.min(h - 3, py), 1, 1, i ? mid : bright); }
        if (Math.floor(t / 400) % 2) R(x + 1 + (seed % Math.max(1, iw - 2)), y + 1 + ((seed * 3) % Math.max(1, h - 3)), 1, 1, '#ffffff');
      } else if (g === 'pong') {
        const tri = (n, m) => { const k = n % (2 * m); return k < m ? k : 2 * m - k; };
        const bx = tri(tick, Math.max(1, iw - 3)), by = tri(Math.floor(tick * 0.7), Math.max(1, h - 3));
        R(x + 1 + bx, y + 1 + by, 1, 1, '#ffffff');
        R(x + 1, y + 1 + Math.min(h - 4, tri(tick + 1, Math.max(1, h - 4))), 1, 2, bright);
        R(x + w - 2, y + 1 + Math.min(h - 4, by), 1, 2, mid);
      } else {
        const cols = Math.max(2, iw >> 1);
        const fall = tick % (h + 2);
        const col = Math.floor(tick / (h + 2)) % cols;
        R(x + 1 + col * 2, y + Math.min(h - 2, fall), 2, 1, bright);
        for (let c2 = 0; c2 < cols; c2++) R(x + 1 + c2 * 2, y + h - 2, 2, 1, c2 === col && fall > h - 3 ? bright : dim);
        R(x + 1, y + h - 3, 2, 1, mid); R(x + 5 > x + w - 2 ? x + 1 : x + 5, y + h - 3, 2, 1, mid);
      }
      break;
    }
    case 'waiting': {
      // quiet screen, three dots breathing
      const k = Math.floor(t / 380) % 4;
      for (let i = 0; i < 3; i++) R(x + 1 + i * 2, y + h - 2, 1, 1, i < k ? bright : dim);
      R(x + 1, y + 1, Math.max(2, iw >> 1), 1, dim);
      break;
    }
    case 'done': {
      // a calm tick
      const cx = x + (w >> 1) - 1, cy = y + (h >> 1);
      R(cx - 1, cy, 1, 1, dim); R(cx, cy + 1, 1, 1, dim); R(cx + 1, cy, 1, 1, dim); R(cx + 2, cy - 1, 1, 1, dim);
      break;
    }
    default: {
      // idle: a sleeping screen
      R(x + 1, y + 1, Math.max(2, iw >> 1), 1, tint(color, -0.7));
    }
  }
  c.globalAlpha = 1;
}
