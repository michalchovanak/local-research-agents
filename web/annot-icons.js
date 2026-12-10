// Icons for highlights and notes. The sprite in index.html is not touched: these symbols are added to the page once.
const NS = 'http://www.w3.org/2000/svg';
const SYMBOLS = {
  highlight: '<path d="M13.6 4.6l5.8 5.8-7 7-5.8-5.8z"/><path d="M6.6 11.6l-1.9 5.6 5.6-1.9"/><path d="M4 20.2h8"/>',
  note: '<path d="M6.5 4.5h11A1.5 1.5 0 0 1 19 6v8.5L14.5 19h-8A1.5 1.5 0 0 1 5 17.5V6a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M14.5 19v-3a1.5 1.5 0 0 1 1.5-1.5h3"/><path d="M8.5 9h7M8.5 12.2h4"/>',
  pencil: '<path d="M15.5 5.2l3.3 3.3L9 18.3l-4 .8.8-4z"/><path d="M13.5 7.2l3.3 3.3"/>',
};

if (typeof document !== 'undefined' && !document.getElementById('annot-sprite')) {
  const svg = document.createElementNS(NS, 'svg');
  svg.id = 'annot-sprite';
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.position = 'absolute';
  const defs = document.createElementNS(NS, 'defs');
  for (const [name, body] of Object.entries(SYMBOLS)) {
    const sym = document.createElementNS(NS, 'symbol');
    sym.id = 'i-' + name;
    sym.setAttribute('viewBox', '0 0 24 24');
    // fixed markup of our own (no page or report text), so parsing it as SVG is safe
    const tmp = new DOMParser().parseFromString(`<svg xmlns="${NS}">${body}</svg>`, 'image/svg+xml');
    for (const n of Array.from(tmp.documentElement.childNodes)) sym.append(document.importNode(n, true));
    defs.append(sym);
  }
  svg.append(defs);
  document.body.prepend(svg);
}
