// The model: where it runs, which one, and what state it is in. Shared by the sidebar (status, one-click Connect)
// and the Settings page (the full controls). One place for the requests, so both always agree.
import { api, store, notify, refreshModel, refreshConfig, refreshProviders, activeProvider, activeModel, providerInfo, providerLabel, isCloud, localServerId, localServerLabel, localServerName, LOCAL_SERVERS } from './core.js';
import { speedLine, SPEED_TITLE } from './state.js';

const GIB = 1024 ** 3;
export const fmtSize = (n) => (Number.isFinite(n) && n > 0 ? (n / GIB).toFixed(1) + ' GB' : '');

export const ui = {
  pending: null, // 'load' | 'unload' while our own request is in flight
  picked: '', // the local model chosen in the picker, not yet loaded
  error: '',
  source: null, // a cloud provider chosen in the picker whose model has not been chosen yet
};

export const effectiveSource = () => ui.source || activeProvider();
export const isModelPending = () => !!ui.pending;
export const runIsActive = () => store.live.status === 'running' || !!(store.runs || []).find((r) => r.status === 'running') || !!(store.settings && store.settings.runActive);

export function modelName(key) {
  const m = store.modelState;
  const a = m && (m.available || []).find((x) => x.key === key);
  return a && a.name ? a.name : String(key);
}

/** The local model that Connect would load: the picker's choice, else the selected one, else the loaded one, else the first. */
export function defaultPick() {
  const m = store.modelState;
  const avail = (m && m.available) || [];
  const loaded = (m && m.loaded) || [];
  return [ui.picked, m && m.selected, loaded[0] && loaded[0].key].find((k) => k && avail.some((a) => a.key === k)) || (avail[0] ? avail[0].key : '');
}

/** What the sidebar and the Settings page say about the model: { tone, name, sub, title, action } (action: 'connect' | 'add-key' | 'choose' | null). */
export function modelStatus() {
  const m = store.modelState;
  const sv = store.services;
  const cfg = store.config;
  const running = store.live.status === 'running';
  const busy = !!ui.pending || !!(m && m.busy);
  const loaded = (m && m.loaded) || [];
  const speed = running && store.live.usage && store.live.usage.lastTps != null ? store.live.usage.lastTps.toFixed(1) + ' tokens/s' : '';
  const speedTitle = speed ? speedLine(store.live.usage) + '. ' + SPEED_TITLE : '';
  const ap = activeProvider();
  if (isCloud(ap)) {
    const model = activeModel();
    const p = providerInfo(ap);
    if (p && !p.configured) return { tone: 'warn', name: providerLabel(ap), sub: 'No API key', action: 'add-key' };
    if (!model) return { tone: 'warn', name: providerLabel(ap), sub: 'No model chosen', action: 'choose' };
    return { tone: 'ok', name: providerLabel(ap) + ' · ' + model, sub: 'In the cloud, billed to your key', title: 'Your task, the pages the team reads and its notes are sent to ' + providerLabel(ap) + '.' };
  }
  if (store.modelError && !m) return { tone: 'warn', name: 'Unknown', sub: store.modelError };
  if (!m) return { tone: 'none', name: cfg ? cfg.model || 'Unknown' : 'Checking…', sub: cfg && cfg.llmReachable === false ? (cfg.localServer === 'splash' ? 'Splash is not running' : 'Not reachable') : '' };
  if (m.server !== 'splash' && LOCAL_SERVERS[m.server] && !LOCAL_SERVERS[m.server].managed) {
    // a connected server (Ollama, llama.cpp, another address): the person starts it; the app only reports what it answers
    const label = localServerLabel(m.server);
    const cmd = LOCAL_SERVERS[m.server].command;
    if (!m.serverRunning) return { tone: 'warn', name: label, sub: 'Not answering', title: cmd ? 'Start it in a terminal with: ' + cmd : 'Start it, or check its address in Settings' };
    if (!m.selected) return { tone: 'warn', name: label, sub: (m.available || []).length ? 'Choose a model' : 'Running, but no model listed', action: 'choose' };
    return { tone: 'ok', name: m.selected, sub: ['Running on ' + localServerName(m.server), speed].filter(Boolean).join(' · '), title: speedTitle };
  }
  if (m.server === 'splash') {
    // Splash is started by the person in Terminal; the app only reports what it answers
    if (!m.serverRunning) return { tone: 'warn', name: 'Splash', sub: 'Not running', title: 'Start it in Terminal with: splash serve --model <model>' };
    if (!m.selected) return { tone: 'warn', name: 'Splash', sub: 'Running, but no model reported' };
    return { tone: 'ok', name: m.selected, sub: ['Running on Splash', speed].filter(Boolean).join(' · '), title: speedTitle };
  }
  if (busy) return { tone: 'busy', name: ui.pending === 'unload' ? 'Unloading…' : 'Loading…', sub: ui.pending ? 'This can take a minute' : 'Another load or unload is in progress' };
  if (sv && sv.managed && sv.model && sv.model.state === 'starting') return { tone: 'busy', name: 'Starting…', sub: sv.model.detail || '' };
  if (loaded.length) {
    const total = loaded.reduce((a, x) => a + (Number(x.sizeBytes) || 0), 0);
    const parts = ['Ready'];
    if (fmtSize(total)) parts.push(fmtSize(total));
    if (speed) parts.push(speed);
    const warn = m.serverRunning === false;
    return { tone: warn ? 'warn' : 'ok', name: loaded.map((x) => modelName(x.key)).join(', '), sub: warn ? 'LM Studio server is stopped' : parts.join(' · '), title: speedTitle };
  }
  if (m.lmsAvailable === false) return { tone: 'warn', name: (cfg && cfg.model) || m.selected || 'Unknown', sub: 'LM Studio not found' + (cfg && cfg.llmReachable === false ? ', not reachable' : '') };
  if (!(m.available || []).length) return { tone: 'none', name: 'No model', sub: 'None downloaded yet' };
  return { tone: 'none', name: 'Not connected', sub: 'No model loaded', action: 'connect' };
}

export const SEARCH_NAMES = { ddg: 'DuckDuckGo', searxng: 'SearXNG', brave: 'Brave Search' };

/** { tone, name, sub } for the search engine. */
export function searchStatus() {
  const sv = store.services;
  const cfg = store.config;
  if (store.offline) return { tone: 'warn', name: 'Unknown', sub: 'Cannot reach the app' };
  const provider = sv ? sv.search.provider : (cfg && cfg.search) || 'ddg';
  const name = SEARCH_NAMES[provider] || 'DuckDuckGo';
  if (sv && sv.managed && sv.search.state === 'starting') return { tone: 'busy', name: 'SearXNG', sub: 'Starting…' };
  if (sv && sv.managed && sv.search.state === 'unavailable') return { tone: 'warn', name, sub: 'Fallback: ' + String(sv.search.detail || '').replace(/; using DuckDuckGo$/, '') };
  const chosen = store.search && store.search.chosen;
  if (chosen === 'brave' && provider !== 'brave') return { tone: 'warn', name, sub: 'Fallback: Brave Search has no API key' };
  const rest = store.search && store.search.order ? store.search.order.slice(1).map((e) => SEARCH_NAMES[e]) : [];
  return { tone: 'ok', name, sub: rest.length ? 'Ready · then ' + rest.join(', ') : 'Ready' };
}

export async function loadCloudModels(id, force) {
  const c = store.providerModels[id];
  if (c && (c.loading || (!force && !c.error))) return;
  store.providerModels[id] = { loading: true };
  notify();
  try {
    const j = await (await api('/providers/' + id + '/models')).json();
    store.providerModels[id] = { models: Array.isArray(j.models) ? j.models : [] };
  } catch (e) {
    store.providerModels[id] = { error: e.message };
  }
  notify();
}

export async function setActive(provider, model) {
  ui.error = '';
  try {
    await api('/providers/active', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(provider === 'local' ? { provider } : { provider, model }) });
    ui.source = null;
  } catch (e) {
    ui.error = 'Could not change the model: ' + e.message;
  }
  await refreshProviders();
  await Promise.all([refreshConfig(), refreshModel()]);
  notify();
}

/** The "where does the model run" choice. A cloud provider becomes active once a model is chosen for it. */
export function changeSource(id) {
  ui.error = '';
  if (id === 'local') { ui.source = null; if (activeProvider() !== 'local') setActive('local'); else notify(); return; }
  ui.source = id;
  delete store.providerModels[id]; // look again: the list may have changed since the key was added
  notify();
}

export async function modelAction(kind, key) {
  if (ui.pending) return;
  const body = kind === 'load' ? { model: key || defaultPick() } : {};
  if (kind === 'load' && !body.model) return;
  ui.pending = kind;
  ui.error = '';
  notify();
  try {
    const res = await api('/model/' + kind, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    store.modelState = await res.json();
  } catch (e) {
    ui.error = (kind === 'load' ? 'Could not load the model: ' : 'Could not disconnect: ') + e.message;
  }
  ui.pending = null;
  await refreshModel();
  refreshConfig();
  notify();
}
