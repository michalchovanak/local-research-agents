// Sidebar: navigation, a compact status block (model, search) and Quit. Status only: everything that can be
// changed lives on the Settings page, which a click on a status row opens.
import { $, api, store, subscribe, activeRun, confirmDialog, go, localServerId } from './core.js';
import { modelStatus, searchStatus, defaultPick, modelAction, isModelPending, ui } from './model.js';

let route = 'new';

export function setRoute(name) {
  route = name;
  renderNav();
}

function renderNav() {
  const running = store.live.status === 'running' || !!activeRun();
  const live = $('nav-live');
  live.hidden = !(running || route === 'live');
  for (const [id, name] of [['nav-new', 'new'], ['nav-library', 'library'], ['nav-live', 'live'], ['nav-settings', 'settings']]) {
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

const TONE_WORD = { ok: 'ready', warn: 'needs attention', busy: 'working', none: 'not ready' };

/** One status row: a dot, the name and one short line. The row opens the matching Settings section. */
function setRow(kind, st) {
  const row = $('st-' + kind);
  row.className = 'status-row status-row--' + st.tone;
  $('st-' + kind + '-name').textContent = st.name;
  const sub = $('st-' + kind + '-sub');
  sub.textContent = st.sub || '';
  const main = $('st-' + kind + '-link');
  main.title = [st.name + (st.sub ? ' · ' + st.sub : ''), st.title, 'Open settings'].filter(Boolean).join('. ');
  main.setAttribute('aria-label', `${kind === 'model' ? 'Model' : 'Search'}: ${st.name}, ${TONE_WORD[st.tone]}${st.sub ? '. ' + st.sub : ''}`);
}

function renderStatus() {
  const m = modelStatus();
  setRow('model', m);
  setRow('search', searchStatus());
  // an action only when something needs doing
  const act = $('st-model-act');
  const local = m.action === 'connect' && !!defaultPick();
  const label = local ? (ui.pending === 'load' ? 'Connecting…' : 'Connect') : m.action === 'add-key' ? 'Add key' : m.action === 'choose' ? 'Choose model' : m.action === 'connect' ? 'Choose model' : '';
  act.hidden = !label;
  act.textContent = label;
  act.disabled = local && (isModelPending() || store.live.status === 'running');
  act.dataset.act = local ? 'connect' : label ? 'open' : '';
  const sv = store.services;
  $('quit').hidden = store.offline || !(sv && sv.managed);
}

function render() {
  renderNav();
  renderStatus();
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
    const err = $('st-error');
    err.textContent = 'Could not quit: ' + e.message;
    err.hidden = false;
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
  $('st-error').hidden = true;
  const ok = await confirmDialog({
    title: 'Quit Local Research Agents?',
    body: (running ? 'The research run that is active will be paused; you can resume it from the library next time. ' : '') +
      (localServerId() === 'splash'
        ? 'The app will stop the search container and Docker if it started them, and then close. Splash keeps running in Terminal; the app never starts or stops it.'
        : localServerId() !== 'lmstudio'
          ? 'The app will stop the search container and Docker if it started them, and then close. Your model server keeps running; the app never starts or stops it.'
          : 'The app will stop what it started itself (the model, the LM Studio server, the search container and Docker) and then close. Anything you started yourself keeps running.'),
    confirm: 'Quit',
    tone: 'danger',
  });
  if (ok) quitNow();
}

export function initSidebar() {
  $('st-model-act').addEventListener('click', (e) => {
    if (e.currentTarget.dataset.act === 'connect') modelAction('load', defaultPick());
    else go('#/settings/model');
  });
  $('quit').addEventListener('click', askQuit);
  subscribe(render);
  render();
}

export function servicesBusy() {
  const s = store.services;
  return !!(s && s.managed && (s.phase === 'starting' || s.phase === 'stopping'));
}
export { isModelPending };
