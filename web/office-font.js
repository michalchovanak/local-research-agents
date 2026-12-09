// A tiny 3x5 pixel font for the office. Used at world resolution inside the lit scene
// (unit 1) and at device resolution on the overlay (unit = a few device pixels).
// Upper case only; accents are stripped. Glyphs are proportional: empty columns are trimmed.

const RAW = {
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110',
  E: '111100110100111', F: '111100110100100', G: '011100101101011', H: '101101111101101',
  I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
  M: '101111111101101', N: '111101101101101', O: '010101101101010', P: '110101110100100',
  Q: '010101101111011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
  U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101',
  Y: '101101010010010', Z: '111001010100111',
  0: '111101101101111', 1: '010110010010111', 2: '110001010100111', 3: '110001010001110',
  4: '101101111001001', 5: '111100110001110', 6: '011100111101111', 7: '111001010010010',
  8: '111101111101111', 9: '111101111001110',
  '.': '000000000000010', ',': '000000000010100', ':': '000010000010000', ';': '000010000010100',
  '!': '010010010000010', '?': '110001010000010', '-': '000000111000000', _: '000000000000111',
  '+': '000010111010000', '/': '001001010100100', '(': '001010010010001', ')': '100010010010100',
  "'": '010010000000000', '"': '101101000000000', '%': '101001010100101', '#': '101111101111101',
  '&': '010101010101011', '@': '010101111100011', '*': '000101010101000', '=': '000111000111000',
  '<': '001010100010001', '>': '100010001010100', '[': '110100100100110', ']': '011001001001011',
  '|': '010010010010010', '~': '000011110000000', '•': '000010111010000',
};

const cache = new Map();
// combining marks -> one-pixel accent above (row -1) or a cedilla below (row 5)
const MARK = { '\u030c': [[1, -1]], '\u0302': [[1, -1]], '\u030a': [[1, -1]], '\u0303': [[1, -1]], '\u0301': [[2, -1]], '\u0300': [[0, -1]], '\u0308': [[0, -1], [2, -1]], '\u0327': [[1, 5]] };
function glyph(ch) {
  let g = cache.get(ch);
  if (g) return g;
  if (ch === ' ') g = { cols: [], w: 2 };
  else {
    const dec = ch.normalize('NFD');
    const base = dec[0];
    const raw = RAW[base] || RAW['?'];
    let x0 = 3, x1 = -1;
    for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (raw[r * 3 + c] === '1') { x0 = Math.min(x0, c); x1 = Math.max(x1, c); }
    const cols = [];
    for (let r = 0; r < 5; r++) for (let c = x0; c <= x1; c++) if (raw[r * 3 + c] === '1') cols.push([c - x0, r]);
    const w = x1 - x0 + 1;
    for (const m of dec.slice(1)) for (const [mc, mr] of MARK[m] || []) cols.push([Math.max(0, Math.min(w - 1, mc - x0)), mr]);
    g = { cols, w };
  }
  cache.set(ch, g);
  return g;
}

/** Upper-case ASCII only: accents are stripped, anything unknown becomes '?'. */
export function asciify(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/\u00df/g, 'ss').replace(/[\u0141\u0142]/g, 'L').replace(/[\u00d8\u00f8]/g, 'O').replace(/\s+/g, ' ');
  let out = '';
  for (const ch of s.normalize('NFC').toUpperCase()) {
    if (ch === ' ' || RAW[ch]) { out += ch; continue; }
    const dec = ch.normalize('NFD');
    const marks = dec.slice(1);
    out += RAW[dec[0]] && [...marks].every((m) => MARK[m]) ? ch : '?';
  }
  return out;
}

/** Width in font pixels (multiply by the unit). */
export function textW(text) {
  let w = 0;
  for (const ch of text) w += glyph(ch).w + 1;
  return Math.max(0, w - 1);
}

/** Cut `text` (already asciified) so it fits `maxW` font pixels, with "..." when cut. */
export function clipText(text, maxW) {
  if (textW(text) <= maxW) return text;
  let t = text;
  while (t.length > 1 && textW(t.trimEnd() + '...') > maxW) t = t.slice(0, -1);
  return t.trimEnd() + '...';
}

/** Draw with fillRect on any 2D context. x,y = top-left in the context's units; u = pixel size. */
export function drawText(c, text, x, y, u, color) {
  c.fillStyle = color;
  let cx = x;
  for (const ch of text) {
    const g = glyph(ch);
    for (const [gc, gr] of g.cols) c.fillRect(cx + gc * u, y + gr * u, u, u);
    cx += (g.w + 1) * u;
  }
  return cx - x - u;
}

export const FONT_H = 5;
