// woa web client: hash router, boot and polling. Views live in view-*.js.
import { $, scroller, store, refreshRuns, refreshConfig, refreshSearch, refreshQueue, refreshModel, refreshProviders, refreshServices, activeRun, go, runTitle } from './core.js';
import { initSidebar, setRoute, servicesBusy, isModelPending } from './sidebar.js';
import { initNew, showNew } from './view-new.js';
import { initRecommend, refreshHardware } from './recommend.js';
import { initLibrary, showLibrary } from './view-library.js';
import { initReport, showReport, hideReport, forgetReport, reportTitle } from './view-report.js';
import { initLive, attachRun, liveRunId, liveState, showLive } from './view-live.js';
import { initSettings, showSettings } from './view-settings.js';

const views = { new: $('view-new'), library: $('view-library'), report: $('view-report'), live: $('view-live'), settings: $('view-settings') };
let current = null;
let knownActive = null;
let routed = false;

function parse(hash) {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const name = parts[0];
  if (!['new', 'library', 'report', 'live', 'settings'].includes(name)) return null;
  if (name === 'report' && !parts[1]) return { name: 'library' };
  return { name, id: parts[1] || null, sec: parts[2] || null };
}

function focusHeading() {
  const v = views[current];
  const h1 = v && v.querySelector('h1');
  if (h1) h1.focus({ preventScroll: true });
}

function onRoute() {
  const r = parse(location.hash);
  if (!r) {
    location.replace(activeRun() ? '#/live' : '#/new');
    return;
  }
  if (current === 'report' && r.name !== 'report') { hideReport(); forgetReport(); }
  let name = r.name;
  let liveId = null;
  if (name === 'live') {
    liveId = r.id || liveRunId() || (activeRun() && activeRun().id);
    if (!liveId) { location.replace('#/new'); return; }
  }
  const changed = current !== name;
  current = name;
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  setRoute(name);
  document.documentElement.dataset.navigated = routed ? '1' : '';
  if (changed && name !== 'report') scroller().scrollTo(0, 0);
  if (name === 'new') { document.title = 'New research · Local Research Agents'; showNew(r.id); refreshRuns(); refreshModel(); }
  else if (name === 'library') { document.title = 'Library · Local Research Agents'; showLibrary(); refreshRuns(); }
  else if (name === 'settings') { document.title = 'Settings · Local Research Agents'; showSettings(r.id); }
  else if (name === 'report') { document.title = (reportTitle() || 'Report') + ' · Local Research Agents'; showReport(r.id, r.sec); }
  else {
    attachRun(liveId);
    const meta = store.runs.find((x) => x.id === liveId);
    document.title = (meta ? runTitle(meta) + ' · ' : 'Live · ') + 'Local Research Agents';
    showLive();
  }
  if (routed && changed && name !== 'report') focusHeading();
  routed = true;
}

window.addEventListener('hashchange', onRoute);

document.querySelector('[data-skip]').addEventListener('click', (e) => { e.preventDefault(); $('main').focus(); });

async function boot() {
  initSidebar();
  initNew(views.new, { started: (id) => { knownActive = id; attachRun(id); go('#/live'); } });
  initLibrary(views.library);
  initReport(views.report);
  initSettings(views.settings);
  initLive({ goTo: go });
  await refreshProviders(); // first: it decides whether LM Studio is asked about at all
  await Promise.all([refreshConfig(), refreshRuns(), refreshModel(), refreshServices(), refreshSearch(), refreshQueue()]);
  initRecommend();
  const act = activeRun();
  knownActive = act ? act.id : null;
  onRoute();
  $('main').focus({ preventScroll: true }); // so the arrow and page keys scroll the content pane right away

  setInterval(async () => {
    await Promise.all([refreshRuns(), refreshQueue()]);
    const a = activeRun();
    if (a && a.id !== knownActive && liveState().status !== 'running') {
      knownActive = a.id;
      attachRun(a.id);
      if (current === 'new') go('#/live');
    } else if (!a) knownActive = null;
  }, 6000);
  setInterval(refreshConfig, 20000);
  setInterval(() => { if (!document.hidden) refreshProviders(); }, 30000);
  let tick = 0;
  setInterval(() => { if (!document.hidden && (servicesBusy() || ++tick % 7 === 0)) { refreshServices().then(() => { if (servicesBusy() && !isModelPending()) refreshModel(); }); } }, 2000);
  setInterval(() => { if (!document.hidden && !isModelPending()) { refreshModel(); refreshHardware(); } }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !isModelPending()) refreshModel(); });
}
boot();
