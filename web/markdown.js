// Tiny safe markdown renderer. Emits DOM nodes only (never innerHTML), and only
// allows http/https link targets. Input is treated as untrusted text.

export function safeUrl(u) {
  try {
    const url = new URL(String(u));
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export const INLINE =
  /`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|\*(?!\s)([^*\n]+?)\*|(?<![A-Za-z0-9])_([^_\n]+?)_(?![A-Za-z0-9])|\[([^\]\n]+)\]\(([^)\s]+)\)|\[([nNcC]\d{1,6}(?:\s*[,;]\s*[nNcC]\d{1,6})*)\]/g;

/** n1 -> n001 (a note), C12 -> c012 (something the requester said). */
export function canonicalId(x) {
  const t = String(x).trim();
  const d = t.slice(1).replace(/^0+(?=\d{3})/, '');
  return t[0].toLowerCase() + d.padStart(3, '0');
}

function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function inline(text, parent, opts, depth = 0) {
  const re = new RegExp(INLINE.source, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) {
      const c = el('code');
      c.textContent = m[1];
      parent.append(c);
    } else if (m[2] !== undefined || m[3] !== undefined) {
      const b = el('strong');
      depth < 3 ? inline(m[2] ?? m[3], b, opts, depth + 1) : (b.textContent = m[2] ?? m[3]);
      parent.append(b);
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const i = el('em');
      depth < 3 ? inline(m[4] ?? m[5], i, opts, depth + 1) : (i.textContent = m[4] ?? m[5]);
      parent.append(i);
    } else if (m[6] !== undefined) {
      const href = safeUrl(m[7]);
      if (href) {
        const a = el('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        inline(m[6], a, opts, depth + 1 > 3 ? 3 : depth + 1);
        parent.append(a);
      } else {
        parent.append(m[6]);
      }
    } else if (m[8] !== undefined) {
      // One button per id. Ids are normalised to the canonical form (n1 -> n001).
      // Capture the ids now: `m` is reused by the loop and is null by the time a click happens.
      const ids = m[8].split(/[,;]/).map((x) => canonicalId(x));
      if (opts && typeof opts.onNote === 'function') {
        ids.forEach((id, k) => {
          if (k) parent.append(' ');
          if (id[0] === 'c') {
            // [c001]: the requester's own fact, shown as a small "you" marker (never as a source)
            const you = el('button', 'cite cite--you');
            you.type = 'button';
            you.textContent = 'you';
            you.dataset.fact = id;
            const known = opts.facts && opts.facts[id];
            you.title = known ? 'From you: ' + known : 'From you (' + id + ')';
            you.setAttribute('aria-label', you.title);
            you.addEventListener('click', () => { if (typeof opts.onFact === 'function') opts.onFact(id, you); });
            parent.append(you);
            return;
          }
          const b = el('button', 'cite');
          b.type = 'button';
          b.textContent = id;
          b.title = 'Open note ' + id;
          b.addEventListener('click', () => opts.onNote(id, b));
          parent.append(b);
        });
      } else {
        parent.append('[' + ids.join(', ') + ']');
      }
    }
  }
  if (last < text.length) parent.append(text.slice(last));
}

export const RE_FENCE = /^\s*```/;
export const RE_HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
export const RE_HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
export const RE_LI = /^\s*([-*+]|\d{1,3}[.)])\s+(.*)$/;
export const RE_QUOTE = /^\s{0,3}>\s?(.*)$/;

export const RE_TROW = /^\s*\|.*\|\s*$/;
export const RE_TSEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** How many lines the table that starts at line i has (header, a row of dashes, rows), or 0. `at(k)` is the text of line k. */
export function tableLen(at, i) {
  if (!RE_TROW.test(at(i) ?? '') || !RE_TSEP.test(at(i + 1) ?? '')) return 0;
  let n = 2;
  while (RE_TROW.test(at(i + n) ?? '')) n++;
  return n;
}
export const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

export function startsBlock(line) {
  return RE_FENCE.test(line) || RE_HEAD.test(line) || RE_HR.test(line) || RE_LI.test(line) || RE_QUOTE.test(line);
}

export function renderMarkdown(src, opts = {}) {
  const frag = document.createDocumentFragment();
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (RE_FENCE.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !RE_FENCE.test(lines[i])) buf.push(lines[i++]);
      i++;
      const pre = el('pre');
      const code = el('code');
      code.textContent = buf.join('\n');
      pre.append(code);
      frag.append(pre);
      continue;
    }
    const tl = tableLen((k) => lines[k], i);
    if (tl) {
      const wrap = el('div', 'md-table');
      const table = el('table');
      const head = el('thead');
      const hr = el('tr');
      const cols = tableCells(lines[i]);
      for (const c of cols) { const th = el('th'); th.scope = 'col'; inline(c, th, opts); hr.append(th); }
      head.append(hr);
      const body = el('tbody');
      for (let k = i + 2; k < i + tl; k++) {
        const tr = el('tr');
        const cells = tableCells(lines[k]);
        for (let c = 0; c < cols.length; c++) { const td = el(c === 0 ? 'th' : 'td'); if (c === 0) td.scope = 'row'; inline(cells[c] ?? '', td, opts); tr.append(td); }
        body.append(tr);
      }
      table.append(head, body);
      wrap.append(table);
      frag.append(wrap);
      i += tl;
      continue;
    }
    let m = RE_HEAD.exec(line);
    if (m) {
      const h = el('h' + m[1].length);
      inline(m[2], h, opts);
      frag.append(h);
      i++;
      continue;
    }
    if (RE_HR.test(line)) {
      frag.append(el('hr'));
      i++;
      continue;
    }
    if (RE_QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) buf.push(RE_QUOTE.exec(lines[i++])[1]);
      const bq = el('blockquote');
      bq.append(renderMarkdown(buf.join('\n'), opts));
      frag.append(bq);
      continue;
    }
    m = RE_LI.exec(line);
    if (m) {
      const ordered = /\d/.test(m[1]);
      const list = el(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const lm = RE_LI.exec(lines[i]);
        if (!lm || /\d/.test(lm[1]) !== ordered) break;
        const li = el('li');
        inline(lm[2], li, opts);
        list.append(li);
        i++;
        // a blank line between two items of the same list does not end the list
        let j = i;
        while (j < lines.length && !lines[j].trim()) j++;
        const nm = j > i && j < lines.length ? RE_LI.exec(lines[j]) : null;
        if (nm && /\d/.test(nm[1]) === ordered) i = j;
      }
      frag.append(list);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && (buf.length === 0 || (!startsBlock(lines[i]) && !tableLen((k) => lines[k], i)))) buf.push(lines[i++].trim());
    const p = el('p');
    inline(buf.join(' '), p, opts);
    frag.append(p);
  }
  return frag;
}
