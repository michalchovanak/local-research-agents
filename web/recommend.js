// "Recommended for this Mac": hardware, the catalogue pick, a confirmed download with progress, and the fit marks
// used by the model picker. The server does all the thinking (GET /api/hardware); this file only shows it.
import { h, btn, api, store, notify, subscribe, activeRun, refreshModel, refreshConfig, confirmDialog, announce, activeProvider, localServerId } from './core.js';

const SRC = 'LM Studio catalogue';
let timer = 0;
let busy = false; // our own POST in flight
let error = '';
let connecting = false;

export async function refreshHardware() {
  if (activeProvider() !== 'local' || localServerId() !== 'lmstudio') return; // a cloud provider or Splash is in use: nothing is asked of LM Studio
  try { store.hardware = await (await api('/hardware')).json(); } catch { /* the card simply stays hidden */ }
  notify();
}

async function pollDownload() {
  try {
    const d = await (await api('/models/download')).json();
    const was = store.hardware && store.hardware.download && store.hardware.download.state;
    if (store.hardware) store.hardware.download = d;
    if (d.state !== 'running') {
      clearInterval(timer); timer = 0;
      if (was === 'running' && d.state === 'done') { announce(d.name + ' is downloaded.'); await refreshModel(); await refreshHardware(); }
    }
    notify();
  } catch { /* offline: the next tick tries again */ }
}
function watch() { if (!timer) timer = setInterval(pollDownload, 1000); }

export function initRecommend() {
  refreshHardware().then(() => { const d = store.hardware && store.hardware.download; if (d && d.state === 'running') watch(); });
}

/** Fit of an installed model on this Mac: 'fits' | 'tight' | 'too-large' | null (unknown). */
export const fitOf = (key) => (store.hardware && store.hardware.installedFit && store.hardware.installedFit[key]) || null;
export const FIT_LABEL = { fits: 'fits this Mac', tight: 'tight on memory', 'too-large': 'too large for this Mac' };

const gb = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1)) + ' GB';
const speedText = (m) => (m.measured ? `${m.measured.tokensPerSec[0]}–${m.measured.tokensPerSec[1]} tokens/s on ${m.measured.hardware}` : 'not measured yet');

async function askDownload(m) {
  const body = `${m.name} · ${m.params} · ${gb(m.downloadGb)}. Source: the ${SRC} (${m.identifier}), downloaded by LM Studio onto this Mac. ` +
    `It needs about ${gb(m.memoryGb)} of memory when loaded. Speed: ${speedText(m)}. Nothing is downloaded until you confirm.`;
  const ok = await confirmDialog({ title: 'Download ' + m.name + '?', body, confirm: 'Download ' + gb(m.downloadGb) });
  if (!ok) return;
  busy = true; error = ''; notify();
  try {
    const d = await (await api('/models/download', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: m.id }) })).json();
    if (store.hardware) store.hardware.download = d;
    watch();
  } catch (e) { error = 'Could not start the download: ' + e.message; }
  busy = false; notify();
}

async function cancel() {
  try { const d = await (await api('/models/download/cancel', { method: 'POST' })).json(); if (store.hardware) store.hardware.download = d; }
  catch (e) { error = 'Could not cancel: ' + e.message; }
  notify();
}

async function connect(key) {
  if (connecting) return;
  connecting = true; error = ''; notify();
  try { store.modelState = await (await api('/model/load', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: key }) })).json(); }
  catch (e) { error = 'Could not connect the model: ' + e.message; }
  connecting = false;
  await refreshModel(); refreshConfig(); refreshHardware();
}

/** Show the card only when LM Studio is there but has no model at all (none installed, none loaded). */
export function needsModel() {
  if (activeProvider() !== 'local' || localServerId() !== 'lmstudio') return false;
  const m = store.modelState;
  return !!(m && m.lmsAvailable && !(m.loaded || []).length && !(m.available || []).length) || !!(store.hardware && ['running', 'done'].includes(store.hardware.download.state) && m && !(m.loaded || []).length);
}

function row(label, value) {
  const r = h('div', 'rec-row');
  r.append(h('dt', 'rec-k', label), h('dd', 'rec-v', value));
  return r;
}

/** Changes whenever the card would look different, so the view can leave the DOM (and focus) alone otherwise. */
export function cardKey() {
  const m = store.modelState;
  return JSON.stringify([store.hardware, busy, error, connecting, !!activeRun(), m && [m.busy, (m.loaded || []).length, (m.available || []).map((a) => a.key)]]);
}

/** The card. Returns null when there is nothing to recommend (yet) or a model is already in use. */
export function recommendationCard() {
  const hw = store.hardware;
  if (!hw || !needsModel()) return null;
  const rec = hw.recommendation;
  const d = hw.download;
  const sec = h('section', 'rec-card');
  sec.setAttribute('aria-labelledby', 'rec-title');
  const title = h('h2', 'rec-title', 'Recommended for this Mac');
  title.id = 'rec-title';
  sec.append(title, h('p', 'rec-hw', hw.line));

  if (rec.tooSmall || !rec.recommended) {
    sec.append(h('p', 'rec-note', rec.reason));
    return sec;
  }
  const pick = rec.recommended;
  const m = pick.model;
  const head = h('p', 'rec-model');
  head.append(h('strong', '', m.name), h('span', 'rec-params', ' · ' + m.params + ' · ' + gb(m.downloadGb)));
  sec.append(head, h('p', 'rec-note', m.quality));
  const dl = h('dl', 'rec-facts');
  dl.append(row('Speed', speedText(m)), row('Memory needed', 'about ' + gb(m.memoryGb) + ' at 32768 context'));
  sec.append(dl, h('p', 'rec-note rec-reason', rec.reason));
  for (const w of rec.warnings) sec.append(h('p', 'rec-warn', w));

  const actions = h('div', 'rec-actions');
  const status = h('p', 'rec-status');
  status.setAttribute('role', 'status');
  const show = d.state !== 'idle' && d.id === m.id;
  if (show && d.state === 'running') {
    const bar = h('progress', 'rec-bar');
    bar.max = 100;
    if (d.percent != null) bar.value = d.percent;
    bar.setAttribute('aria-label', 'Download progress');
    status.textContent = d.percent != null ? `Downloading ${Math.round(d.percent)}%` : 'Downloading…';
    const c = btn('Cancel', '', cancel);
    sec.append(bar);
    actions.append(c, status);
  } else if (show && d.state === 'done' || pick.installed) {
    const key = pick.installedKey || (store.modelState.available[0] || {}).key;
    const b = btn(connecting ? 'Connecting…' : 'Connect', 'btn--primary', () => connect(key));
    b.disabled = connecting || !key || !!store.modelState.busy;
    status.textContent = 'Downloaded. Connect it to start researching.';
    actions.append(b, status);
  } else {
    const run = !!activeRun();
    const b = btn('Download (' + gb(m.downloadGb) + ')', 'btn--primary', () => askDownload(m));
    b.disabled = busy || run;
    if (run) b.title = 'A run is active.';
    status.textContent = show && d.state === 'failed' ? 'The download failed: ' + (d.error || 'unknown error') : show && d.state === 'cancelled' ? 'Download cancelled.' : '';
    actions.append(b, status);
    const alt = rec.alternative;
    if (alt && !alt.installed) {
      const a = btn('Lighter option: ' + alt.model.name + ' (' + gb(alt.model.downloadGb) + ')', 'btn--small rec-alt', () => askDownload(alt.model));
      a.disabled = busy || run;
      actions.append(a);
    }
  }
  sec.append(actions);
  if (error) { const e = h('p', 'rec-warn', error); e.setAttribute('role', 'alert'); sec.append(e); }
  return sec;
}

/** For the sidebar: a model is in use, but a clearly better-fitting one exists (the loaded model is too large for
 *  this Mac, or much smaller than what the Mac can run). Returns the catalogue pick or null. */
export function betterPick() {
  const hw = store.hardware;
  const m = store.modelState;
  if (activeProvider() !== 'local' || !hw || !m || !(m.loaded || []).length || hw.recommendation.tooSmall || !hw.recommendation.recommended) return null;
  const pick = hw.recommendation.recommended;
  const loaded = m.loaded[0];
  const tail = (k) => String(k).toLowerCase().split('/').pop();
  if (tail(loaded.key) === tail(pick.model.identifier) || pick.installed) return null;
  const tooBig = fitOf(loaded.key) === 'too-large';
  const much = loaded.sizeBytes > 0 && loaded.sizeBytes / 1024 ** 3 < pick.model.downloadGb * 0.4;
  return tooBig || much ? pick.model : null;
}
export function offerDownload(m) { return askDownload(m); }
export function downloadRunning() { return !!(store.hardware && store.hardware.download.state === 'running'); }
export function onRecommendChange(fn) { return subscribe(fn); }
