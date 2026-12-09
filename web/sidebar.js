// Sidebar: navigation and the system block (model, search, connect, quit).
import { $, h, api, store, subscribe, activeRun, refreshModel, refreshConfig, confirmDialog } from './core.js';
import { speedLine, SPEED_TITLE } from './state.js';
import { fitOf, FIT_LABEL, betterPick, offerDownload, downloadRunning } from './recommend.js';

let route = 'new';
let pending = null; // 'load' | 'unload' while our own request is in flight
let picked = '';
let optionsKey = '';
let sysError = '';

const GIB = 1024 ** 3;
const fmtSize = (n) => (Number.isFinite(n) && n > 0 ? (n / GIB).toFixed(1) + ' GB' : '');

function modelName(key) {
  const m = store.modelState;
  const a = m && (m.available || []).find((x) => x.key === key);
  return a && a.name ? a.name : String(key);
}

export function setRoute(name) {
  route = name;
  renderNav();
}

function renderNav() {
  const running = store.live.status === 'running' || !!activeRun();
  const live = $('nav-live');
  live.hidden = !(running || route === 'live');
  for (const [id, name] of [['nav-new', 'new'], ['nav-library', 'library'], ['nav-live', 'live']]) {
    const a = $(id);
    const on = route === name || (name === 'library' && route === 'report');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('nav-live-tag').hidden = !running;
  // open questions from the team: a count on the Live item, so they are seen from every view
  const open = running ? store.live.openCount || 0 : 0;
  const cnt = $('nav-live-count');
  cnt.hidden = !open;
  cnt.textContent = open ? String(open) : '';
  live.setAttribute('aria-label', open ? `Live, ${open} ${open === 1 ? 'question' : 'questions'} for you` : 'Live');
}

function setRow(prefix, tone, name, sub, subTitle) {
  $(prefix + '-sq').className = 'sq sq--' + tone;
  $(prefix + '-name').textContent = name;
  const s = $(prefix + '-sub');
  s.textContent = sub || '';
  s.title = subTitle || '';
  if (prefix === 'sys-model') $('sys-sum-dot').className = 'sq sum-dot sq--' + tone; // the icon rail shows only this dot
}

function renderRows() {
  const m = store.modelState;
  const sv = store.services;
  const cfg = store.config;
  const running = store.live.status === 'running';
  const busy = !!pending || !!(m && m.busy);
  const loaded = (m && m.loaded) || [];
  const speed = running && store.live.usage && store.live.usage.lastTps != null ? store.live.usage.lastTps.toFixed(1) + ' tokens/s' : '';
  const speedTitle = speed ? speedLine(store.live.usage) + '. ' + SPEED_TITLE : '';

  if (store.modelError && !m) setRow('sys-model', 'warn', 'Unknown', store.modelError);
  else if (!m) setRow('sys-model', 'none', cfg ? cfg.model || 'Unknown' : 'Checking…', cfg && cfg.llmReachable === false ? 'LLM not reachable' : '');
  else if (busy) setRow('sys-model', 'busy', pending === 'unload' ? 'Unloading…' : 'Loading model…', pending ? 'This can take a minute.' : 'Another load or unload is in progress.');
  else if (sv && sv.managed && sv.model && sv.model.state === 'starting') setRow('sys-model', 'busy', 'Starting…', sv.model.detail || '');
  else if (loaded.length) {
    const total = loaded.reduce((a, x) => a + (Number(x.sizeBytes) || 0), 0);
    const names = loaded.map((x) => modelName(x.key)).join(', ');
    const parts = ['Ready'];
    if (fmtSize(total)) parts.push(fmtSize(total));
    if (speed) parts.push(speed);
    const warn = m.serverRunning === false;
    setRow('sys-model', warn ? 'warn' : 'ok', names, warn ? 'LM Studio server is stopped' : parts.join(' · '), speedTitle);
  } else if (m.lmsAvailable === false) {
    const reach = cfg && cfg.llmReachable === false;
    setRow('sys-model', 'warn', (cfg && cfg.model) || m.selected || 'Unknown', 'LM Studio CLI not found' + (reach ? '. LLM not reachable.' : ''));
  } else setRow('sys-model', 'none', 'Not connected', 'Choose a model below.');

  if (store.offline) { setRow('sys-search', 'warn', 'Unknown', ''); $('quit').hidden = true; return; }
  const provider = sv ? sv.search.provider : (cfg && cfg.search) || 'ddg';
  if (sv && sv.managed && sv.search.state === 'starting') setRow('sys-search', 'busy', 'SearXNG', 'Starting…');
  else if (provider === 'searxng') setRow('sys-search', 'ok', 'SearXNG', 'Ready');
  else if (sv && sv.managed && sv.search.state === 'unavailable') setRow('sys-search', 'warn', 'DuckDuckGo', 'Fallback: ' + String(sv.search.detail || '').replace(/; using DuckDuckGo$/, ''));
  else setRow('sys-search', 'ok', 'DuckDuckGo', 'Ready');

  $('quit').hidden = !(sv && sv.managed);
}

function renderControls() {
  const box = $('sys-controls');
  const m = store.modelState;
  if (!m || !m.lmsAvailable) { box.hidden = true; return; }
  box.hidden = false;
  const running = store.live.status === 'running';
  const busy = !!pending || !!m.busy;
  const loaded = m.loaded || [];
  const avail = m.available || [];
  const sel = $('model-select');
  const key = avail.map((a) => a.key + '|' + a.name + '|' + a.sizeBytes + '|' + fitOf(a.key)).join(',');
  if (key !== optionsKey) {
    optionsKey = key;
    const frag = document.createDocumentFragment();
    if (!avail.length) { const o = h('option', '', 'No downloaded models'); o.value = ''; frag.append(o); }
    for (const a of avail) {
      const f = fitOf(a.key);
      const o = h('option', '', String(a.name || a.key) + (fmtSize(a.sizeBytes) ? ' · ' + fmtSize(a.sizeBytes) : '') + (f ? ' · ' + FIT_LABEL[f] : ''));
      o.value = a.key;
      frag.append(o);
    }
    sel.replaceChildren(frag);
    sel.value = avail.some((a) => a.key === picked) ? picked : '';
  }
  if (!sel.value) {
    const pref = [picked, m.selected, loaded[0] && loaded[0].key].find((k) => k && avail.some((a) => a.key === k));
    sel.value = pref || (avail[0] ? avail[0].key : '');
  }
  sel.disabled = busy || !avail.length;
  const same = loaded.length === 1 && loaded[0].key === sel.value;
  const connect = $('model-connect');
  connect.hidden = same;
  connect.disabled = busy || !sel.value || running;
  connect.title = running ? 'A run is active. Stop it before changing the model.' : '';
  const dis = $('model-disconnect');
  dis.hidden = !loaded.length;
  dis.disabled = busy || running;
  dis.title = running ? 'A run is active. Stop it before disconnecting the model.' : '';
  const hint = $('sys-hint');
  hint.textContent = running && loaded.length ? 'Stop the run to change the model.' : !avail.length && !busy ? 'No downloaded models found in LM Studio.' : '';
  hint.hidden = !hint.textContent;
  const rec = $('sys-rec');
  const better = !running && !busy ? betterPick() : null;
  rec.hidden = !better;
  if (better) {
    rec.replaceChildren(h('span', 'sys-sub', 'Recommended for this Mac: '));
    const b = h('button', 'textbtn', better.name + ' (' + better.downloadGb + ' GB)');
    b.type = 'button';
    b.disabled = downloadRunning();
    b.addEventListener('click', () => offerDownload(better));
    rec.append(b);
  }
  const err = $('sys-error');
  err.textContent = sysError;
  err.hidden = !sysError;
}

function render() {
  renderNav();
  renderRows();
  renderControls();
}

async function modelAction(kind) {
  if (pending) return;
  const body = kind === 'load' ? { model: $('model-select').value } : {};
  if (kind === 'load' && !body.model) return;
  pending = kind;
  sysError = '';
  render();
  try {
    const res = await api('/model/' + kind, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    store.modelState = await res.json();
  } catch (e) {
    sysError = (kind === 'load' ? 'Could not load the model: ' : 'Could not disconnect: ') + e.message;
  }
  pending = null;
  await refreshModel();
  refreshConfig();
  render();
}

// ----- quit -----

async function quitNow() {
  const box = $('stopped');
  $('stopped-title').textContent = 'Stopping Local Research Agents…';
  $('stopped-text').textContent = 'Finishing the current step and freeing memory.';
  box.hidden = false;
  try { await api('/shutdown', { method: 'POST' }); }
  catch (e) {
    box.hidden = true;
    sysError = 'Could not quit: ' + e.message;
    render();
    return;
  }
  for (;;) {
    await new Promise((r) => setTimeout(r, 1000));
    try { await fetch('/api/services', { cache: 'no-store' }); }
    catch {
      $('stopped-title').textContent = 'Local Research Agents is stopped';
      $('stopped-text').textContent = 'You can close this tab.';
      return;
    }
  }
}

async function askQuit() {
  const running = store.live.status === 'running' || (store.services && store.services.runActive);
  const ok = await confirmDialog({
    title: 'Quit Local Research Agents?',
    body: (running ? 'The research run that is active will be stopped. ' : '') +
      'The app will free the memory it started (the model, the LM Studio server and the search container, only the ones it started itself) and then close.',
    confirm: 'Quit',
    tone: 'danger',
  });
  if (ok) quitNow();
}

export function initSidebar() {
  $('model-select').addEventListener('change', (e) => { picked = e.target.value; render(); });
  $('model-connect').addEventListener('click', () => modelAction('load'));
  $('model-disconnect').addEventListener('click', () => modelAction('unload'));
  $('quit').addEventListener('click', askQuit);
  const sys = $('system');
  // below 1000px the sidebar is an icon rail and System opens as a card beside it: closed until asked for
  const mq = window.matchMedia('(max-width: 1000px)');
  const sync = () => { sys.open = !mq.matches; };
  mq.addEventListener('change', sync);
  sync();
  const closeCard = () => { if (mq.matches && sys.open) sys.open = false; };
  document.addEventListener('pointerdown', (e) => { if (!sys.contains(e.target)) closeCard(); });
  sys.addEventListener('keydown', (e) => { if (e.key === 'Escape' && mq.matches && sys.open) { sys.open = false; sys.querySelector('summary').focus(); } });
  subscribe(render);
  render();
}

export function servicesBusy() {
  const s = store.services;
  return !!(s && s.managed && (s.phase === 'starting' || s.phase === 'stopping'));
}

export function isModelPending() { return !!pending; }
