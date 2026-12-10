import { PAL, RGB } from './iso-palette.js';

// Assert all rows of a pixel map have equal length.
export function checkMap(name, rows) {
  const n = rows[0].length;
  let ok = true;
  rows.forEach((r, i) => {
    if (r.length !== n) {
      console.error(`[pixmap] "${name}" row ${i} has length ${r.length}, expected ${n}: "${r}"`);
      ok = false;
    }
  });
  return ok;
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  return c;
}

// A grid of palette keys (or null). Everything is drawn into these first,
// then converted to canvases once.
export class Layer {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Array(w * h).fill(null); }
  inb(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }
  get(x, y) { x = Math.floor(x); y = Math.floor(y); return this.inb(x, y) ? this.d[y * this.w + x] : null; }
  set(x, y, c) {
    x = Math.floor(x); y = Math.floor(y);
    if (!this.inb(x, y)) return;
    if (c !== null && !(c in PAL)) { console.error('[palette] unknown colour key', c); return; }
    this.d[y * this.w + x] = c;
  }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  line(x0, y0, x1, y1, c) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x0, y0, c);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  // scanline polygon fill, sampling pixel centres (no anti-aliasing)
  poly(pts, c) {
    let minY = Infinity, maxY = -Infinity;
    for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      const yc = y + 0.5;
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) {
          xs.push(a[0] + (yc - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
        }
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.ceil(xs[k] - 0.5 - 1e-6); x + 0.5 <= xs[k + 1] + 1e-6; x++) this.set(x, y, c);
      }
    }
  }
  ellipse(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++)
      for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) {
        const nx = (x + 0.5 - cx) / rx, ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1) this.set(x, y, c);
      }
  }
  // blit a pixel map: rows of chars, '.' = transparent, tok maps char -> palette key
  stamp(rows, x, y, tok, name = 'map', flip = false) {
    checkMap(name, rows);
    const w = rows[0].length;
    for (let j = 0; j < rows.length; j++) {
      const r = rows[j];
      for (let i = 0; i < r.length; i++) {
        const ch = r[i];
        if (ch === '.' || ch === ' ') continue;
        const c = tok[ch] !== undefined ? tok[ch] : (ch in PAL ? ch : undefined);
        if (c === undefined) { console.error(`[pixmap] "${name}" unknown token "${ch}"`); continue; }
        this.set(x + (flip ? w - 1 - i : i), y + j, c);
      }
    }
  }
  clone() { const o = new Layer(this.w, this.h); o.d = this.d.slice(); return o; }
  // 1px outline around every opaque pixel (4-neighbour)
  outlined(col = 'ol') {
    const o = this.clone();
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.d[y * this.w + x] !== null) continue;
      if (this.get(x - 1, y) || this.get(x + 1, y) || this.get(x, y - 1) || this.get(x, y + 1)) o.d[y * this.w + x] = col;
    }
    return o;
  }
  over(o, dx = 0, dy = 0) {
    for (let y = 0; y < o.h; y++) for (let x = 0; x < o.w; x++) {
      const c = o.d[y * o.w + x];
      if (c !== null) this.set(x + dx, y + dy, c);
    }
    return this;
  }
  toCanvas(flip = false) {
    const c = makeCanvas(this.w, this.h);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(this.w, this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      const k = this.d[y * this.w + x];
      if (!k) continue;
      const rgb = RGB[k];
      const xx = flip ? this.w - 1 - x : x;
      const o = (y * this.w + xx) * 4;
      img.data[o] = rgb[0]; img.data[o + 1] = rgb[1]; img.data[o + 2] = rgb[2]; img.data[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  // crop to opaque bounds -> {canvas, x, y}
  crop() {
    let x0 = this.w, y0 = this.h, x1 = -1, y1 = -1;
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.d[y * this.w + x] !== null) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return { canvas: makeCanvas(1, 1), x: 0, y: 0, w: 1, h: 1 };
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const sub = new Layer(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sub.d[y * w + x] = this.d[(y + y0) * this.w + x + x0];
    return { canvas: sub.toCanvas(), x: x0, y: y0, w, h };
  }
}
