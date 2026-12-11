// Shared helpers and the tiny store every view reads from. No framework: views are
// plain functions that build DOM nodes. Run content is untrusted, so text is only
// ever set through textContent / createTextNode, never through innerHTML.

export const $ = (id) => document.getElementById(id);

export function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Line icon from the sprite in index.html (stroke icons, currentColor). Decorative: never the only label. */
export function icon(name, cls) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

export function btn(label, cls, onClick, ico) {
  const b = h('button', 'btn ' + (cls || ''));
  b.type = 'button';
  if (ico) b.append(icon(ico));
  b.append(h('span', 'btn-label', label));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function link(label, href, cls, ico, trailing) {
  const a = h('a', cls || '');
  if (ico && !trailing) a.append(icon(ico));
  a.append(h('span', 'btn-label', label));
  if (ico && trailing) a.append(icon(ico));
  a.href = href;
  return a;
}

/** Icon-only control. The label is the accessible name and the tooltip (shown on hover and keyboard focus). */
export function iconBtn(name, label, onClick) {
  const b = h('button', 'iconbtn');
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.dataset.tip = label.split(': ')[0];
  b.append(icon(name));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function iconLink(name, label, href) {
  const a = h('a', 'iconbtn');
  a.href = href;
  a.setAttribute('aria-label', label);
  a.dataset.tip = label.split(': ')[0];
  a.append(icon(name));
  return a;
}

// ---------- api ----------

export const OFFLINE = 'Cannot reach Local Research Agents. Is the app running?';

export async function api(path, opts) {
  let res;
  try {
    res = await fetch('/api' + path, opts);
  } catch {
    const e = new Error(OFFLINE);
    e.network = true;
    throw e;
  }
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { const j = await res.json(); if (j && j.error) msg = String(j.error); } catch { /* keep status text */ }
    const e = new Error(msg);
    e.status = res.status;
    throw e;
  }
  return res;
}

// ---------- store ----------

export const store = {
  runs: [],
  runsLoaded: false,
  offline: false,
  runsError: '',
  config: null,
  modelState: null,
  services: null,
  providers: null, // GET /api/providers: { active: { provider, model }, providers: [...] }
  providerModels: {}, // id -> { models: [{id}], loading, error }
  queue: [], // GET /api/queue: runs waiting for their turn, in order
  search: null, // GET /api/search: { chosen, order, fallback, brave: { configured, source, hint, envVar, keyUrl } }
  settings: null, // GET /api/settings: { file, agents, limits, settings: { KEY: { value, default, apply, locked, ... } }, runActive }
  // set by the live view so the sidebar can show speed and enable/disable controls
  live: { runId: null, status: 'idle', usage: null },
};

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
let notifyQueued = false;
export function notify() {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => { notifyQueued = false; for (const fn of listeners) fn(); });
}

export const activeRun = () => store.runs.find((r) => r.status === 'running') || null;

export async function refreshRuns() {
  try {
    const list = await (await api('/runs')).json();
    store.runs = Array.isArray(list) ? list : [];
    store.runsError = '';
    store.offline = false;
  } catch (e) {
    if (e.network) store.offline = true;
    store.runsError = e.network ? e.message : 'Could not load the runs: ' + e.message;
  }
  store.runsLoaded = true;
  notify();
}

export async function refreshConfig() {
  try { store.config = await (await api('/config')).json(); } catch { store.config = null; }
  notify();
}

export async function refreshProviders() {
  try { store.providers = await (await api('/providers')).json(); } catch { /* keep the last answer */ }
  notify();
}

export async function refreshQueue() {
  try {
    const j = await (await api('/queue')).json();
    const items = Array.isArray(j.items) ? j.items : [];
    if (JSON.stringify(items) !== JSON.stringify(store.queue)) { store.queue = items; notify(); }
  } catch { /* an older server, or offline: keep what we have */ }
}

export async function refreshSearch() {
  try { store.search = await (await api('/search')).json(); } catch { /* keeps what it had */ }
  notify();
}

export async function refreshSettings() {
  try { store.settings = await (await api('/settings')).json(); } catch { /* keep the last answer */ }
  notify();
}

export const activeProvider = () => (store.providers && store.providers.active && store.providers.active.provider) || 'local';
export const activeModel = () => (store.providers && store.providers.active && store.providers.active.model) || '';
export const providerInfo = (id) => (store.providers && store.providers.providers.find((p) => p.id === id)) || null;
export const providerLabel = (id) => { const p = providerInfo(id); return p ? p.label : id === 'openai' ? 'OpenAI' : id === 'gemini' ? 'Gemini' : id === 'anthropic' ? 'Claude' : String(id); };
/**
 * The local model servers. LM Studio is managed (the app loads and unloads its models); the others are connected: the person
 * starts them and the app only talks to them. Keep in step with LOCAL_SERVER_DEFS in src/engine/local-server.ts.
 */
export const LOCAL_SERVERS = {
  lmstudio: { label: 'LM Studio', managed: true, url: 'http://localhost:1234/v1', command: '' },
  ollama: { label: 'Ollama', managed: false, url: 'http://localhost:11434/v1', command: 'ollama serve' },
  llamacpp: { label: 'llama.cpp', managed: false, url: 'http://localhost:8080/v1', command: 'llama-server -m <model.gguf> -c 32768' },
  splash: { label: 'Splash', managed: false, url: 'http://localhost:8000/v1', command: 'splash serve --model <model>' },
  custom: { label: 'Other server', managed: false, url: '', command: '' },
};
/** The local model server in use. The Settings value first, then what the server reports. */
export const localServerId = () => {
  const s = store.settings && store.settings.settings && store.settings.settings.LRA_LOCAL_SERVER;
  const v = (s && s.value) || (store.modelState && store.modelState.server) || (store.config && store.config.localServer);
  return Object.hasOwn(LOCAL_SERVERS, v) ? v : 'lmstudio';
};
export const localServerLabel = (id) => LOCAL_SERVERS[Object.hasOwn(LOCAL_SERVERS, id) ? id : localServerId()].label;
/** A name for a sentence: "the model server" instead of "Other server". */
export const localServerName = (id) => (id === 'custom' ? 'the model server' : localServerLabel(id));
/** True when the address is this computer, so nothing leaves it. */
export const isThisComputer = (url) => {
  try {
    const hn = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return hn === 'localhost' || hn.endsWith('.localhost') || hn === '::1' || /^127\./.test(hn);
  } catch { return true; }
};
export const SPLASH_COMMAND = 'splash serve --model <model>';
export const isCloud = (id) => id === 'openai' || id === 'gemini' || id === 'anthropic';

/** The one sentence that says where the research goes. Shown whenever a cloud provider is in use. */
export function cloudNotice(id, model) {
  const l = providerLabel(id);
  return `Using ${l}${model ? ' · ' + model : ''}. Your task, the pages the team reads and its notes are sent to ${l}, and usage is billed to your key.`;
}

/** "12.3k in · 4.5k out · 23 calls", or '' when nothing was counted. */
export function usageText(u) {
  if (!u) return '';
  const inT = Number(u.inputTokens ?? u.promptTokens) || 0;
  const outT = Number(u.outputTokens ?? u.completionTokens) || 0;
  const calls = Number(u.calls) || 0;
  if (!calls && !inT && !outT) return '';
  const k = (n) => (n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
  return `${k(inT)} in · ${k(outT)} out · ${calls} ${calls === 1 ? 'call' : 'calls'}`;
}

export async function refreshModel() {
  if (activeProvider() !== 'local') return; // a cloud provider is active: the local server is left alone
  try { store.modelState = await (await api('/model')).json(); store.modelError = ''; store.offline = false; }
  catch (e) {
    if (e.network) { store.offline = true; store.modelState = null; store.modelError = e.message; }
    else if (!store.modelState) store.modelError = 'Could not read model state: ' + e.message;
  }
  notify();
}

export async function refreshServices() {
  try { store.services = await (await api('/services')).json(); } catch { return; }
  notify();
}

// ---------- formatting ----------

const NB = ' ';

export function fmtDate(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '–' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtClock(ts) {
  const d = new Date(ts);
  return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

/** 95 minutes -> "1 h 35 min". Non-breaking spaces keep a number with its unit. */
export function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '–';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + NB + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + NB + 'min';
  const hr = Math.floor(m / 60);
  const rm = m % 60;
  return hr + NB + 'h' + (rm ? ' ' + rm + NB + 'min' : '');
}

export const fmtNum = (n) => (Number.isFinite(n) ? n.toLocaleString() : '–');

/** "report.pdf, part 2" for a note that comes from the requester's own documents (doc://local/...), else ''. */
export function docLabel(url) {
  const u = String(url ?? '');
  if (!u.startsWith('doc://local/')) return '';
  const [path, frag = ''] = u.slice(12).split('#');
  let rel = path;
  try { rel = decodeURIComponent(path); } catch { /* keep it as it is */ }
  const m = /^part-(\d+)$/.exec(frag);
  return m ? `${rel}, part ${m[1]}` : rel;
}

export function hostOf(url) {
  if (String(url ?? '').startsWith('doc://local/')) return docLabel(url);
  try { return new URL(String(url)).host.replace(/^www\./, ''); } catch { return ''; }
}

/** Titles and headings are shown as written. Kept as one place to normalise them. */
export function headline(text) {
  return String(text ?? '');
}

export function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'section';
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const LENS_LABELS = {
  practice: 'Practice',
  research: 'Research',
  technology: 'Technology',
  forecast: 'Forecast',
  economics: 'Economics',
  risks: 'Risks',
};
export const lensLabel = (l) => (l ? LENS_LABELS[l] || cap(String(l)) : '');

// Research focus: plain-language lens names (the short labels above are too terse for a person choosing what to read about).
export const FOCUS_LENSES = [
  ['practice', 'What others do'],
  ['research', 'Studies and reports'],
  ['technology', 'New tools and technology'],
  ['forecast', 'Where it is heading'],
  ['economics', 'Costs and prices'],
  ['risks', 'Legal and risks'],
];
/** { lens: 'more' | 'less' } with only valid entries, or null */
export function cleanFocus(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  const out = {};
  for (const [id] of FOCUS_LENSES) if (f[id] === 'more' || f[id] === 'less') out[id] = f[id];
  return Object.keys(out).length ? out : null;
}
/** One short line for the live view, for example "Going deeper on new tools and technology. Keeping costs and prices brief." Empty without a focus. */
export function focusSummary(f) {
  const focus = cleanFocus(f);
  if (!focus) return '';
  const names = (mode) => FOCUS_LENSES.filter(([id]) => focus[id] === mode).map(([, n]) => n.toLowerCase());
  const more = names('more');
  const less = names('less');
  const join = (xs) => (xs.length > 1 ? xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1] : xs[0]);
  return [more.length ? `Going deeper on ${join(more)}.` : '', less.length ? `Keeping ${join(less)} brief.` : ''].filter(Boolean).join(' ');
}

export const DEPTHS = {
  quick: { label: 'Quick', rounds: 2, time: 'about 45 min', note: 'A first look at the main sources.' },
  standard: { label: 'Standard', rounds: 4, time: 'about 2.5 h', note: 'A balanced report with checked sources.' },
  overnight: { label: 'Overnight', rounds: 8, time: 'up to 8 h', note: 'The deepest pass. Leave it running.' },
};

// ---------- runs ----------

export const runTitle = (r) => (r && (r.title || r.task)) || 'Untitled research';

export function runDuration(r) {
  const a = Date.parse(r.startedAt);
  const b = Date.parse(r.finishedAt);
  return Number.isFinite(a) && Number.isFinite(b) ? b - a : null;
}

export function hasReport(r) {
  if (typeof r.reportChars === 'number') return r.reportChars > 0;
  return r.status === 'finished' && r.reason !== 'error';
}

export function depthParts(r) {
  const d = r.depth && DEPTHS[r.depth];
  if (d) return { main: d.label, sub: (r.maxRounds || d.rounds) + ' rounds' };
  return { main: r.maxRounds ? r.maxRounds + ' rounds' : '–', sub: '' };
}

/** Status badge for a run or live state: blue running, green done, orange needs attention (the reason is the label), red error. */
export function statusTag(status, reason) {
  if (status === 'running') return { label: 'Running', tone: 'blue' };
  if (status === 'paused') return { label: 'Paused', tone: 'orange' };
  if (status !== 'finished') return null;
  switch (reason) {
    case 'done': return { label: 'Done', tone: 'green' };
    case 'max_rounds': return { label: 'Round limit', tone: 'orange' };
    case 'max_time': return { label: 'Time limit', tone: 'orange' };
    case 'stopped': return { label: 'Stopped', tone: 'gray' };
    case 'error': return { label: 'Error', tone: 'red' };
    default: return { label: reason || 'Finished', tone: 'orange' };
  }
}

/** Why a run is paused, in a sentence. */
export function pauseText(reason, message) {
  switch (reason) {
    case 'interrupted': return 'The app was closed or restarted while the team was working. Nothing it had saved is lost.';
    case 'shutdown': return 'The app was closed while the team was working. Nothing it had saved is lost.';
    case 'model': return (message || 'The model stopped answering') + '. Start the model again, then resume.';
    default: return 'You paused the run. The team keeps its notes and goes on from the same step when you resume.';
  }
}

export function reasonText(reason, message) {
  switch (reason) {
    case 'done': return 'The judge accepted the report.';
    case 'max_rounds': return 'The team used all its rounds before the judge accepted the report. The report shows the best draft so far.';
    case 'max_time': return 'The time limit ran out before the judge accepted the report. The report shows the best draft so far.';
    case 'stopped': return 'You stopped the run. The report shows what the team had by then.';
    case 'error': return 'The run ended with an error' + (message ? ': ' + message : '.');
    default: return message || 'The run has finished.';
  }
}

/** Small rounded badge: a dot plus a sentence-case label, so colour never carries the meaning alone. */
export function tag(label, tone, title) {
  const t = h('span', 'badge badge--' + (tone || 'gray'));
  const dot = h('i', 'dot');
  dot.setAttribute('aria-hidden', 'true');
  t.append(dot, label);
  if (title) t.title = title;
  return t;
}

export function runStatusTag(r) {
  const s = statusTag(r.status, r.reason);
  return s ? tag(s.label, s.tone) : tag('Unknown', 'gray');
}

export function verdictTag(v) {
  if (v === 'keep') return tag('Kept', 'green');
  if (v === 'weak') return tag('Weak', 'orange');
  if (v === 'reject') return tag('Rejected', 'red');
  return tag('Not reviewed', 'gray');
}

export function vendorTag() {
  return tag('Vendor claim', 'purple', 'The publisher sells the product these facts praise; treat the numbers as its own claim.');
}

// ---------- announce, confirm ----------

export function announce(text) {
  const el = $('announce');
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 30);
}

/** Resolves true when the user confirms. Uses the one shared <dialog>. */
export function confirmDialog({ title, body, confirm, tone = 'primary', cancel = 'Cancel' }) {
  const dlg = $('confirm');
  $('confirm-title').textContent = headline(title);
  $('confirm-text').textContent = body;
  const ok = $('confirm-ok');
  ok.textContent = confirm;
  ok.className = 'btn ' + (tone === 'danger' ? 'btn--danger' : 'btn--primary');
  $('confirm-cancel').textContent = cancel;
  return new Promise((resolve) => {
    const done = () => { dlg.removeEventListener('close', done); resolve(dlg.returnValue === 'ok'); dlg.returnValue = ''; };
    dlg.addEventListener('close', done);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else { dlg.removeEventListener('close', done); resolve(window.confirm(title + '\n\n' + body)); }
  });
}

// ---------- state boxes ----------

export function stateBox(kind, text, action) {
  const box = h('div', 'state state--' + kind);
  if (kind === 'error') box.setAttribute('role', 'alert');
  box.append(h('p', 'state-text', text));
  if (action) box.append(btn(action.label, 'btn--small', action.onClick));
  return box;
}

/** The element that scrolls the page content (the main pane; the whole page in print). */
export const scroller = () => document.getElementById('main');

export function go(hash) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}
