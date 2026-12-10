// Walking in the office: a small grid over the floor (furniture and chairs are blocked), A* with
// eight neighbours, then the path is pulled tight with line-of-sight checks so figures walk in
// straight runs instead of zig-zagging from cell to cell. Pure: no DOM, testable in node.

/**
 * @param {Array<[number, number, number, number]>} rects floor rectangles [x0, y0, x1, y1] that are blocked
 * @param {{ gx: number, gy: number, cell?: number, margin?: number, wall?: number }} o
 */
export function createWalkGrid(rects, o) {
  const cell = o.cell || 0.125;
  const margin = o.margin == null ? 0.13 : o.margin;
  const wall = o.wall == null ? 0.3 : o.wall;
  const W = Math.ceil(o.gx / cell), H = Math.ceil(o.gy / cell);
  const blocked = new Uint8Array(W * H);
  const cx = (i) => (i + 0.5) * cell, cy = (j) => (j + 0.5) * cell;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const x = cx(i), y = cy(j);
    let b = x < wall || y < wall || x > o.gx - 0.15 || y > o.gy - 0.15;
    if (!b) for (const r of rects) if (x > r[0] - margin && x < r[2] + margin && y > r[1] - margin && y < r[3] + margin) { b = true; break; }
    blocked[j * W + i] = b ? 1 : 0;
  }
  const idx = (x, y) => {
    const i = Math.max(0, Math.min(W - 1, Math.floor(x / cell))), j = Math.max(0, Math.min(H - 1, Math.floor(y / cell)));
    return j * W + i;
  };
  const freeAt = (x, y) => x >= 0 && y >= 0 && x < o.gx && y < o.gy && !blocked[idx(x, y)];

  /** nearest free cell to a point (breadth-first over rings), or -1 */
  function nearestFree(x, y) {
    const k0 = idx(x, y);
    if (!blocked[k0]) return k0;
    const i0 = k0 % W, j0 = (k0 - i0) / W;
    let best = -1, bd = Infinity;
    for (let r = 1; r < Math.max(W, H); r++) {
      for (let j = j0 - r; j <= j0 + r; j++) for (let i = i0 - r; i <= i0 + r; i++) {
        if (i < 0 || j < 0 || i >= W || j >= H) continue;
        if (Math.max(Math.abs(i - i0), Math.abs(j - j0)) !== r) continue;
        if (blocked[j * W + i]) continue;
        const d = (cx(i) - x) ** 2 + (cy(j) - y) ** 2;
        if (d < bd) { bd = d; best = j * W + i; }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  function lineFree(x0, y0, x1, y1) {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (cell * 0.4));
    for (let s = 1; s < n; s++) { const t = s / n; if (!freeAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return false; }
    return true;
  }

  /** [[x, y], ...] from `from` to `to` (both included); straight when no route exists */
  function findPath(from, to) {
    const [fx, fy] = from, [tx, ty] = to;
    if (Math.hypot(tx - fx, ty - fy) < 1e-3) return [[fx, fy], [tx, ty]];
    if (freeAt(fx, fy) && freeAt(tx, ty) && lineFree(fx, fy, tx, ty)) return [[fx, fy], [tx, ty]];
    const s = nearestFree(fx, fy), g = nearestFree(tx, ty);
    if (s < 0 || g < 0) return [[fx, fy], [tx, ty]];
    const gi = g % W, gj = (g - gi) / W;
    const hgt = (k) => { const i = k % W, j = (k - i) / W, dx = Math.abs(i - gi), dy = Math.abs(j - gj); return (dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy)); };
    const gs = new Float64Array(W * H).fill(Infinity);
    const came = new Int32Array(W * H).fill(-1);
    const closed = new Uint8Array(W * H);
    // binary heap of [f, k]
    const heap = [];
    const push = (f, k) => { heap.push([f, k]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    gs[s] = 0; push(hgt(s), s);
    let found = false;
    while (heap.length) {
      const [, k] = pop();
      if (closed[k]) continue;
      closed[k] = 1;
      if (k === g) { found = true; break; }
      const i = k % W, j = (k - i) / W;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = nj * W + ni;
        if (blocked[nk] || closed[nk]) continue;
        if (di && dj && (blocked[j * W + ni] || blocked[nj * W + i])) continue; // no corner cutting
        const ng = gs[k] + (di && dj ? Math.SQRT2 : 1);
        if (ng < gs[nk]) { gs[nk] = ng; came[nk] = k; push(ng + hgt(nk), nk); }
      }
    }
    if (!found) return [[fx, fy], [tx, ty]];
    const cells = [];
    for (let k = g; k !== -1; k = came[k]) { const i = k % W, j = (k - i) / W; cells.push([cx(i), cy(j)]); if (k === s) break; }
    cells.reverse();
    // pull the path tight
    const pts = [[fx, fy], ...cells, [tx, ty]];
    const out = [pts[0]];
    let a = 1;
    // the first and last legs may start/end inside a chair: keep the first free cell and the last free cell
    out.push(pts[1]);
    let cur = 1;
    while (cur < pts.length - 2) {
      let far = cur + 1;
      for (let k = pts.length - 2; k > cur + 1; k--) if (lineFree(pts[cur][0], pts[cur][1], pts[k][0], pts[k][1])) { far = k; break; }
      out.push(pts[far]);
      cur = far;
      a++;
      if (a > 400) break;
    }
    if (out[out.length - 1] !== pts[pts.length - 2] && pts.length > 2) out.push(pts[pts.length - 2]);
    out.push(pts[pts.length - 1]);
    // drop repeated points
    return out.filter((p, i) => i === 0 || Math.hypot(p[0] - out[i - 1][0], p[1] - out[i - 1][1]) > 1e-6);
  }

  return { findPath, freeAt, cell, W, H, blocked };
}

/** total length of a path */
export function pathLength(pts) {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return d;
}
