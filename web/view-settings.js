// SETTINGS: one page for everything that is not decided per run. Four sections with anchors (#/settings/model, /search, /team, /steps).
// Layout like System Settings: grouped inset lists, label (and one line of explanation) on the left, the control on the right.
// Settings are saved as they change (PUT /api/settings). An API key is write-only: it goes to the server once and is never shown again.
import { h, api, store, subscribe, notify, announce, icon, btn, refreshProviders, refreshConfig, refreshModel, refreshServices, refreshSettings, refreshSearch, activeProvider, activeModel, providerInfo, providerLabel, isCloud, localServerId, localServerLabel, localServerName, isThisComputer, LOCAL_SERVERS, SPLASH_COMMAND } from './core.js';
import { ui, effectiveSource, changeSource, setActive, modelAction, loadCloudModels, modelStatus, searchStatus, SEARCH_NAMES, modelName, fmtSize, defaultPick, runIsActive } from './model.js';
import { fitOf, FIT_LABEL, betterPick, offerDownload, downloadRunning, refreshHardware, needsModel, recommendationCard, cardKey } from './recommend.js';

const SECTIONS = [
  ['model', 'Model'],
  ['search', 'Search'],
  ['team', 'Team'],
  ['steps', 'Research steps'],
];
const WHO = { openai: 'OpenAI', gemini: 'Gemini (Google)', anthropic: 'Claude (Anthropic)' };
const who = (id) => WHO[id] || providerLabel(id);
const ROLE = {
  'scout-a': ['Scout A', 'Searches the web, reads pages and files notes.'],
  'scout-b': ['Scout B', 'Does the same for the other half of the questions.'],
  skeptic: ['Skeptic', 'Checks every note and looks for good notes the report left out.'],
  editor: ['Editor', 'Splits your task into questions and writes the report.'],
  reader: ['Reader', 'Explains the terms a newcomer would not know.'],
  judge: ['Judge', 'Scores the report and says what is missing.'],
};
const WAITS = [[0, 'Not at all'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']];

let root = null;
let section = 'model';
let sig = '';
let uid = 0;
const notes = {}; // setting key or provider id -> { tone: 'ok' | 'error', text }
const saving = {}; // setting key -> true while the request is in flight
const keyBusy = { id: '' }; // provider id with a key request in flight
const timers = {};

export function initSettings(el) {
  root = el;
  subscribe(() => { if (!root.hidden) update(); });
}

export function showSettings(sec) {
  section = SECTIONS.some((s) => s[0] === sec) ? sec : section;
  sig = '';
  update();
  refreshSettings();
  refreshProviders();
  refreshServices();
  refreshSearch();
  refreshModel();
  refreshHardware();
  wantScroll = sec ? section : '';
  scrollToWanted();
}

let wantScroll = ''; // a section the address asked for; reached as soon as it exists (the rest of the page loads after the first paint)
function scrollToWanted() {
  const el = wantScroll && document.getElementById('set-' + wantScroll);
  if (!el) return false;
  wantScroll = '';
  el.scrollIntoView({ block: 'start' });
  const t = el.querySelector('h2');
  if (t) t.focus({ preventScroll: true });
  return true;
}

// ---------- small pieces ----------

const nextId = (p) => p + '-' + ++uid;

/** One row: the label (and a line of explanation) on the left, the controls on the right. `make(labelId, descId)` builds the controls. */
function row(label, desc, make, extra) {
  const r = h('div', 'row' + (extra && extra.cls ? ' ' + extra.cls : ''));
  const text = h('div', 'row-text');
  const lid = nextId('rl');
  const lab = h('span', 'row-label', label);
  lab.id = lid;
  text.append(lab);
  if (extra && extra.tag) text.append(h('span', 'row-tag', extra.tag));
  let did = '';
  if (desc) {
    did = nextId('rd');
    const d = h('p', 'row-desc');
    d.id = did;
    if (Array.isArray(desc)) d.append(...desc); else d.append(desc);
    text.append(d);
  }
  if (extra && extra.note) text.append(extra.note);
  const ctl = h('div', 'row-ctl');
  const c = make ? make(lid, did) : null;
  if (c) ctl.append(...[].concat(c));
  r.append(text, ctl);
  return r;
}

function group(id, title, rows, foot) {
  const sec = h('section', 'set-section');
  sec.id = 'set-' + id;
  sec.setAttribute('aria-labelledby', 'set-h-' + id);
  const t = h('h2', 'group-title', title);
  t.id = 'set-h-' + id;
  t.tabIndex = -1;
  const list = h('div', 'group');
  list.append(...rows.filter(Boolean));
  sec.append(t, list);
  if (foot) sec.append(h('p', 'group-foot', foot));
  return sec;
}

function popup(options, value, onChange, o = {}) {
  const sel = h('select', 'popup');
  sel.dataset.fid = o.fid || '';
  if (o.labelId) sel.setAttribute('aria-labelledby', o.labelId);
  if (o.descId) sel.setAttribute('aria-describedby', o.descId);
  for (const [v, label] of options) { const op = h('option', '', label); op.value = String(v); sel.append(op); }
  sel.value = String(value);
  sel.disabled = !!o.disabled;
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function segmented(options, value, onChange, o = {}) {
  const box = h('div', 'segmented');
  box.setAttribute('role', 'radiogroup');
  if (o.labelId) box.setAttribute('aria-labelledby', o.labelId);
  if (o.descId) box.setAttribute('aria-describedby', o.descId);
  const btns = options.map(([v, label]) => {
    const b = h('button', 'seg', label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(String(v) === String(value)));
    b.tabIndex = String(v) === String(value) ? 0 : -1;
    b.dataset.fid = (o.fid || '') + ':' + v;
    b.disabled = !!o.disabled;
    b.addEventListener('click', () => { if (String(v) !== String(value)) onChange(v); });
    return b;
  });
  box.addEventListener('keydown', (e) => {
    const i = btns.indexOf(document.activeElement);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (i < 0 || !step) return;
    e.preventDefault();
    const n = btns[(i + step + btns.length) % btns.length];
    n.focus();
    if (!n.disabled) n.click();
  });
  box.append(...btns);
  return box;
}

function toggle(on, onChange, o = {}) {
  const b = h('button', 'switch');
  b.type = 'button';
  b.setAttribute('role', 'switch');
  b.setAttribute('aria-checked', String(!!on));
  if (o.labelId) b.setAttribute('aria-labelledby', o.labelId);
  if (o.descId) b.setAttribute('aria-describedby', o.descId);
  b.dataset.fid = o.fid || '';
  b.disabled = !!o.disabled;
  b.append(h('span', 'switch-knob'));
  b.addEventListener('click', () => onChange(!on));
  return b;
}

function textField(value, placeholder, max, onCommit, o = {}) {
  const i = h('input', 'field-in');
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder || '';
  i.maxLength = max;
  i.autocomplete = 'off';
  i.spellcheck = false;
  i.dataset.fid = o.fid || '';
  i.dataset.keep = '1';
  i.dataset.rendered = value; // what the page put there, to tell it from what the person typed (which may be nothing)
  if (o.labelId) i.setAttribute('aria-labelledby', o.labelId);
  if (o.descId) i.setAttribute('aria-describedby', o.descId);
  i.disabled = !!o.disabled;
  i.addEventListener('change', () => onCommit(i.value.trim()));
  i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
  return i;
}

/** The small line under a row's text: a saved or failed message, or why the control is locked. */
function noteFor(key, st) {
  const n = notes[key];
  if (st && st.locked) {
    const p = h('p', 'row-note row-note--lock');
    p.append(icon('lock'), h('span', '', st.lockedReason));
    return p;
  }
  if (n) { const p = h('p', 'row-note row-note--' + n.tone, n.text); p.setAttribute('role', n.tone === 'error' ? 'alert' : 'status'); return p; }
  if (st && st.pendingRestart) return h('p', 'row-note row-note--warn', 'Saved. This takes effect after you restart the app.');
  return null;
}

// ---------- saving ----------

const LOCAL_KEYS = ['LRA_LOCAL_SERVER', 'LRA_LLM_URL', 'LRA_LOCAL_MODEL'];

/** Choosing another server also puts the address and the model choice back to that server's own (unless the environment sets them). */
function saveServer(v) {
  const all = (store.settings && store.settings.settings) || {};
  const extra = {};
  for (const k of ['LRA_LLM_URL', 'LRA_LOCAL_MODEL']) if (all[k] && !all[k].locked && all[k].source === 'file') extra[k] = null;
  return save('LRA_LOCAL_SERVER', v, extra);
}

async function save(key, value, extra) {
  saving[key] = true;
  delete notes[key];
  clearTimeout(timers[key]);
  notify();
  try {
    store.settings = await (await api('/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { ...(extra || {}), [key]: value } }) })).json();
    const st = store.settings.settings[key];
    if (!st.pendingRestart) {
      notes[key] = { tone: 'ok', text: 'Saved' };
      timers[key] = setTimeout(() => { if (notes[key] && notes[key].tone === 'ok') { delete notes[key]; notify(); } }, 2500);
    }
    announce('Saved');
    if (key === 'LRA_SEARCH' || key === 'LRA_SEARCH_FALLBACK') await Promise.all([refreshSearch(), refreshConfig(), refreshServices()]);
    if (LOCAL_KEYS.includes(key)) { await Promise.all([refreshModel(), refreshConfig(), refreshServices()]); refreshHardware(); }
  } catch (e) {
    notes[key] = { tone: 'error', text: 'Not saved: ' + e.message };
    await refreshSettings();
  }
  delete saving[key];
  notify();
}

// ---------- sections ----------

function stateRow(label, st, extra) {
  return row(label, null, () => {
    const v = h('span', 'state-val');
    const dot = h('i', 'dot dot--' + st.tone);
    dot.setAttribute('aria-hidden', 'true');
    const words = h('span', 'state-words');
    words.append(h('span', 'state-name', st.name));
    if (st.sub) words.append(h('span', 'state-sub', st.sub));
    v.append(dot, words);
    if (st.title) v.title = st.title;
    return v;
  }, extra);
}

/** The local server's address points away from this computer (a machine on the network, say). */
const localAway = () => localServerId() !== 'lmstudio' && !!(store.config && store.config.llmUrl) && !isThisComputer(store.config.llmUrl);

/** A number typed into a text field: empty puts the setting back to "not set"; anything that is not a number in range is refused here. */
function saveNumber(key, text, { min, max, whole, what }) {
  if (text === '') return save(key, null);
  const n = Number(text.replace(',', '.'));
  if (!/^\d+([.,]\d+)?$/.test(text) || n < min || n > max || (whole && !Number.isInteger(n))) {
    notes[key] = { tone: 'error', text: `Not saved: ${what} must be a ${whole ? 'whole number' : 'number'} from ${min} to ${max}, or empty.` };
    notify();
    return null;
  }
  return save(key, n);
}

/** Temperature and the longest reply: both empty by default, both for every model call, local or cloud. */
function inferenceRows(off, rows) {
  const S = store.settings && store.settings.settings;
  if (!S || !S.LRA_TEMPERATURE || !S.LRA_MAX_REPLY) return;
  const lim = store.settings.limits;
  const t = S.LRA_TEMPERATURE;
  rows.push(row('Temperature', 'Leave empty to let the team use its own: low for checking and planning, a little higher for writing. Set a number only if your model recommends one; it then replaces the team\u2019s everywhere.',
    (l, d) => { const i = textField(t.value == null ? '' : String(t.value), 'Team default', 6, (v) => saveNumber('LRA_TEMPERATURE', v, { min: 0, max: lim.temperatureMax, what: 'the temperature' }), { labelId: l, descId: d, fid: 'temperature', disabled: off || t.locked }); i.inputMode = 'decimal'; i.classList.add('field-in--num'); return i; },
    { note: noteFor('LRA_TEMPERATURE', t) }));
  const m = S.LRA_MAX_REPLY;
  rows.push(row('Longest reply', 'The most tokens the model may write in one reply. Leave empty for no limit of your own. A low number cuts replies short, and a model that thinks before it answers spends part of it on thinking.',
    (l, d) => { const i = textField(m.value == null ? '' : String(m.value), 'No limit', 7, (v) => saveNumber('LRA_MAX_REPLY', v, { min: lim.maxTokensMin, max: lim.maxTokensMax, whole: true, what: 'the longest reply' }), { labelId: l, descId: d, fid: 'max-tokens', disabled: off || m.locked }); i.inputMode = 'numeric'; i.classList.add('field-in--num'); return i; },
    { note: noteFor('LRA_MAX_REPLY', m) }));
}

function modelSection(off) {
  const src = effectiveSource();
  const list = (store.providers && store.providers.providers) || [];
  const rows = [];
  const options = (list.length ? list : [{ id: 'local', label: 'On this computer' }]).map((p) => [p.id, p.id === 'local' ? 'This computer' : p.label]);
  rows.push(row('Run the model on', isCloud(src) ? 'Your research is sent to ' + who(src) + '.' : localAway() ? 'The model server is at another address, not on this computer.' : 'Nothing leaves this computer.', (l, d) => segmented(options, src, (v) => changeSource(v), { labelId: l, descId: d, fid: 'src', disabled: off || !store.providers })));
  if (isCloud(src)) cloudRows(src, off, rows);
  else localRows(off, rows);
  inferenceRows(off, rows);
  const err = ui.error ? h('p', 'group-error', ui.error) : null;
  if (err) err.setAttribute('role', 'alert');
  const sec = group('model', 'Model', rows);
  if (err) sec.append(err);
  if (!isCloud(src) && needsModel()) {
    const card = recommendationCard();
    if (card) { const slot = h('div', 'rec-slot'); slot.append(card); sec.append(slot); }
  }
  return sec;
}

const SERVER_OPTIONS = Object.keys(LOCAL_SERVERS).map((id) => [id, LOCAL_SERVERS[id].label]);

/** The command the person runs in Terminal: selectable text with a Copy button. */
function commandBox(text) {
  const wrap = h('div', 'cmd-box');
  wrap.append(h('code', 'cmd', text));
  const b = btn('Copy', '', null, 'copy');
  b.dataset.fid = 'copy-cmd';
  b.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { /* the text is selectable: copy it by hand */ }
    b.querySelector('.btn-label').textContent = ok ? 'Copied' : 'Select and copy';
    announce(ok ? 'Command copied' : 'Could not copy. Select the command and copy it by hand.');
    setTimeout(() => { b.querySelector('.btn-label').textContent = 'Copy'; }, 3000);
  });
  wrap.append(b);
  return wrap;
}

function splashRows(off, rows) {
  const m = store.modelState;
  const url = (store.config && store.config.llmUrl) || 'http://localhost:8000/v1';
  rows.push(stateRow('Status', modelStatus()));
  if (!m || !m.serverRunning) {
    rows.push(row('Start Splash', 'Splash runs in a Terminal window, not in this app. Start it with this command, put the model you want in place of <model>, and leave the window open. The app only talks to it.', () => commandBox(SPLASH_COMMAND)));
  } else {
    rows.push(row('Model', 'Splash serves one model. To use another, stop Splash with Ctrl+C in its Terminal window and start it again with a different model.', null));
  }
  rows.push(row('Address', 'The app talks to Splash at ' + url + '. Set SPLASH_PORT if Splash uses another port.', null));
}

/** Ollama, llama.cpp or any other OpenAI-compatible server: the person starts it; the page sets its address and picks one of the models it lists. */
function connectedRows(server, off, rows) {
  const m = store.modelState && store.modelState.server === server ? store.modelState : null;
  const def = LOCAL_SERVERS[server];
  const all = (store.settings && store.settings.settings) || {};
  const us = all.LRA_LLM_URL;
  const ms = all.LRA_LOCAL_MODEL;
  const url = (us && us.value) || '';
  const inUse = url || def.url;
  const running = runIsActive();
  rows.push(stateRow('Status', modelStatus()));
  const away = inUse && !isThisComputer(inUse);
  const addrDesc = server === 'custom'
    ? 'The address of any server that speaks the OpenAI-compatible API (vLLM, Jan, KoboldCpp, LocalAI, a machine on your network). It usually ends in /v1.'
    : 'Where ' + def.label + ' listens. Leave it empty for the usual address, ' + def.url + '.';
  rows.push(row('Address', addrDesc + (away ? ' This address is not this computer: your task, the pages the team reads and its notes are sent there.' : ''),
    (l, d) => textField(url, def.url || 'http://localhost:8000/v1', 300, (v) => { if (v !== url) save('LRA_LLM_URL', v); }, { labelId: l, descId: d, fid: 'llm-url', disabled: off || !us || us.locked || !!saving.LRA_LLM_URL }),
    { note: noteFor('LRA_LLM_URL', us), cls: 'row--wide' }));
  if (!m || !m.serverRunning) {
    if (def.command) rows.push(row('Start ' + def.label, def.label + ' runs on its own, not in this app. Start it with this command and leave it running. The app only talks to it.', () => commandBox(def.command)));
    else if (m) rows.push(row('Not answering', 'Nothing answers at ' + (inUse || 'this address') + '/models. Start the server, or correct the address.', null));
  } else {
    const avail = m.available || [];
    if (!avail.length) rows.push(row('Model', localServerLabel(server) + ' is running but lists no model. Download or load one in ' + localServerName(server) + ' first.', null));
    else {
      const opts = (m.selected ? [] : [['', 'Choose…']]).concat(avail.map((a) => [a.key, a.key]));
      rows.push(row('Model', avail.length === 1 ? 'The one model ' + localServerName(server) + ' lists.' : 'The models ' + localServerName(server) + ' lists. The team uses the one you choose.',
        (l, d) => popup(opts, m.selected || '', (v) => { if (v) save('LRA_LOCAL_MODEL', v); }, { labelId: l, descId: d, fid: 'local-model', disabled: off || running || avail.length === 1 || !ms || ms.locked || !!saving.LRA_LOCAL_MODEL }),
        { note: running ? h('p', 'row-note', 'Stop the run to change the model.') : noteFor('LRA_LOCAL_MODEL', ms) }));
    }
    rows.push(row('Context window', 'The team needs about 32,000 tokens of context and sends up to ' + ((store.config && store.config.parallel) || 2) + ' requests at once. This app cannot set that on ' + localServerName(server) + ': set it where you start the server. A smaller window cuts long pages and notes short.', null));
  }
}

function localRows(off, rows) {
  const m = store.modelState;
  const running = runIsActive();
  const busy = !!ui.pending || !!(m && m.busy);
  const ss = store.settings && store.settings.settings && store.settings.settings.LRA_LOCAL_SERVER;
  const server = localServerId();
  rows.push(row('Local model server', 'The program that runs the model. LM Studio is started and loaded by this app; the others you start yourself and the app talks to them. A change applies from the next run.', (l, d) => popup(SERVER_OPTIONS, server, (v) => saveServer(v), { labelId: l, descId: d, fid: 'server', disabled: off || !ss || ss.locked }), { note: noteFor('LRA_LOCAL_SERVER', ss) }));
  if (server === 'splash') { splashRows(off, rows); return; }
  if (!LOCAL_SERVERS[server].managed) { connectedRows(server, off, rows); return; }
  rows.push(stateRow('Status', modelStatus()));
  if (!m || !m.lmsAvailable) {
    if (m) rows.push(row('LM Studio', 'The LM Studio command line tool (lms) was not found, so models cannot be loaded from here. Install LM Studio, or set LRA_LMS_BIN.'));
    return;
  }
  const loaded = m.loaded || [];
  const avail = m.available || [];
  const pick = ui.picked && avail.some((a) => a.key === ui.picked) ? ui.picked : defaultPick();
  const same = loaded.length === 1 && loaded[0].key === pick;
  rows.push(row('Model to load', avail.length ? 'Models downloaded in LM Studio. Loading one takes a minute or so.' : 'No downloaded models found in LM Studio.', (l, d) => {
    const out = [];
    const opts = avail.length ? avail.map((a) => { const f = fitOf(a.key); return [a.key, String(a.name || a.key) + (fmtSize(a.sizeBytes) ? ' · ' + fmtSize(a.sizeBytes) : '') + (f ? ' · ' + FIT_LABEL[f] : '')]; }) : [['', 'None']];
    out.push(popup(opts, pick, (v) => { ui.picked = v; notify(); }, { labelId: l, descId: d, fid: 'model', disabled: off || busy || !avail.length }));
    if (!same) {
      const c = btn(ui.pending === 'load' ? 'Connecting…' : 'Connect', 'btn--primary', () => modelAction('load', pick));
      c.disabled = off || busy || !pick || running;
      c.dataset.fid = 'connect';
      out.push(c);
    }
    if (loaded.length) {
      const dc = btn(ui.pending === 'unload' ? 'Disconnecting…' : 'Disconnect', '', () => modelAction('unload'));
      dc.disabled = off || busy || running;
      dc.dataset.fid = 'disconnect';
      out.push(dc);
    }
    return out;
  }, { note: running ? h('p', 'row-note', 'Stop the run to change the model.') : null }));
  const better = !running && !busy ? betterPick() : null;
  if (better) {
    rows.push(row('Recommended for this Mac', better.name + ' · ' + better.downloadGb + ' GB. It fits this Mac better than the model that is loaded.', () => {
      const b = btn('Download', '', () => offerDownload(better));
      b.disabled = downloadRunning();
      b.dataset.fid = 'download';
      return b;
    }));
  }
}

function keyStatus(p) {
  if (!p.configured) return 'No key yet.';
  if (p.source === 'env') return 'Set in the environment' + (p.envVar ? ' (' + p.envVar + ')' : '') + '.';
  return 'Set' + (p.hint ? ', ends in ••••' + p.hint.replace(/^…/, '') : '') + '. It cannot be shown again.';
}

function cloudRows(id, off, rows) {
  const p = providerInfo(id);
  if (!p) return;
  const label = p.label;
  const running = runIsActive();
  // the key
  const desc = [keyStatus(p)];
  if (p.source === 'env') desc.push(' To change or remove it, change it where it is set (for example your shell profile) and restart the app.');
  else if (!p.configured && p.keyUrl) {
    const a = h('a', 'textlink', p.keyUrl.replace(/^https:\/\//, ''));
    a.href = p.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    desc.push(' Create one at ', a, '.');
  } else desc.push(' Paste a new key to replace it.');
  const kn = notes[id];
  const note = kn ? Object.assign(h('p', 'row-note row-note--' + kn.tone, kn.text), {}) : keyBusy.id === id ? h('p', 'row-note', 'Checking with ' + label + '…') : null;
  if (note) note.setAttribute('role', kn && kn.tone === 'error' ? 'alert' : 'status');
  rows.push(row('API key', desc, (l, d) => {
    if (p.source === 'env') return null;
    const f = h('form', 'keyform');
    f.noValidate = true;
    const input = h('input', 'field-in');
    input.type = 'password';
    input.dataset.fid = 'key-' + id;
    input.dataset.keep = '1';
    input.setAttribute('aria-labelledby', l);
    input.setAttribute('aria-describedby', d);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.placeholder = p.configured ? 'New key' : 'Paste your key';
    input.maxLength = 600;
    input.disabled = !!keyBusy.id || off;
    const save1 = h('button', 'btn btn--primary', p.configured ? 'Replace' : 'Add key');
    save1.type = 'submit';
    save1.disabled = !!keyBusy.id || off;
    f.append(input, save1);
    if (p.configured) {
      const rm = h('button', 'btn', 'Remove');
      rm.type = 'button';
      rm.disabled = !!keyBusy.id || off;
      rm.addEventListener('click', () => removeKey(p));
      f.append(rm);
    }
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const key = input.value.trim();
      input.value = ''; // never kept in the page
      if (key) saveKey(p, key);
    });
    return f;
  }, { note }));
  // the model
  if (p.configured) {
    if (!store.providerModels[id]) loadCloudModels(id);
    const c = store.providerModels[id];
    const cur = activeProvider() === id ? activeModel() : '';
    rows.push(row('Model', c && c.error ? c.error : c && !c.loading && !c.models.length ? label + ' lists no models for this key.' : 'The models ' + label + ' offers for your key.', (l, d) => {
      const opts = [];
      if (!c || c.loading) opts.push(['', 'Loading…']);
      else if (c.error) opts.push(['', 'Could not load']);
      else {
        if (!cur) opts.push(['', 'Choose a model']);
        const ids = c.models.map((m) => m.id);
        if (cur && !ids.includes(cur)) opts.push([cur, cur]);
        for (const m of c.models) opts.push([m.id, m.name && m.name !== m.id ? m.name + ' (' + m.id + ')' : m.id]);
      }
      const out = [popup(opts, cur, (v) => { if (v) setActive(id, v); }, { labelId: l, descId: d, fid: 'cloud-model', disabled: off || running || !c || !!c.loading || !!c.error })];
      if (c && c.error) { const r = btn('Try again', '', () => loadCloudModels(id, true)); r.dataset.fid = 'retry'; out.push(r); }
      return out;
    }, { note: running ? h('p', 'row-note', 'Stop the run to change the model.') : null }));
  }
  // where the research goes: always said plainly
  rows.push(row('Your research', 'Your task, the pages the team reads and its notes are sent to ' + who(id) + ', and usage is billed to your key. A key is kept in the macOS Keychain (or a private file outside this project) and never goes into a report or a log.', null, { cls: 'row--notice' }));
}

async function saveKey(p, key) {
  keyBusy.id = p.id;
  delete notes[p.id];
  notify();
  try {
    await api('/providers/' + p.id + '/key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
    notes[p.id] = { tone: 'ok', text: 'Saved. The key was checked and stored; it will not be shown again.' };
    delete store.providerModels[p.id];
    announce('Key saved');
  } catch (e) {
    notes[p.id] = { tone: 'error', text: e.message };
  }
  keyBusy.id = '';
  await refreshProviders();
  notify();
}

async function removeKey(p) {
  keyBusy.id = p.id;
  delete notes[p.id];
  notify();
  try {
    await api('/providers/' + p.id + '/key', { method: 'DELETE' });
    notes[p.id] = { tone: 'ok', text: 'Key removed.' };
    delete store.providerModels[p.id];
    announce('Key removed');
  } catch (e) {
    notes[p.id] = { tone: 'error', text: e.message };
  }
  keyBusy.id = '';
  await Promise.all([refreshProviders(), refreshConfig()]);
  refreshModel();
  notify();
}

/** The Brave Search key: checked with one search, stored like the cloud keys, never shown again. */
function braveRow(off) {
  const b = store.search && store.search.brave;
  if (!b) return null;
  const desc = [keyStatus(b)];
  if (b.source === 'env') desc.push(' To change or remove it, change it where it is set and restart the app.');
  else if (!b.configured) {
    const a = h('a', 'textlink', b.keyUrl.replace(/^https:\/\//, ''));
    a.href = b.keyUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    desc.push(' Brave Search is an official search API with your own key. Create one at ', a, '. With a key, your search words go to Brave and count against that key’s plan.');
  } else desc.push(' Paste a new key to replace it.');
  const kn = notes.brave;
  const note = kn ? h('p', 'row-note row-note--' + kn.tone, kn.text) : keyBusy.id === 'brave' ? h('p', 'row-note', 'Checking with Brave Search…') : null;
  if (note) note.setAttribute('role', kn && kn.tone === 'error' ? 'alert' : 'status');
  return row('Brave Search key', desc, (l, d) => {
    if (b.source === 'env') return null;
    const f = h('form', 'keyform');
    f.noValidate = true;
    const input = h('input', 'field-in');
    input.type = 'password';
    input.dataset.fid = 'key-brave';
    input.dataset.keep = '1';
    input.setAttribute('aria-labelledby', l);
    input.setAttribute('aria-describedby', d);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.placeholder = b.configured ? 'New key' : 'Paste your key';
    input.maxLength = 600;
    input.disabled = !!keyBusy.id || off;
    const add = h('button', 'btn btn--primary', b.configured ? 'Replace' : 'Add key');
    add.type = 'submit';
    add.disabled = !!keyBusy.id || off;
    f.append(input, add);
    if (b.configured) {
      const rm = h('button', 'btn', 'Remove');
      rm.type = 'button';
      rm.disabled = !!keyBusy.id || off;
      rm.addEventListener('click', () => braveKeyRequest('DELETE'));
      f.append(rm);
    }
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const key = input.value.trim();
      input.value = ''; // never kept in the page
      if (key) braveKeyRequest('PUT', key);
    });
    return f;
  }, { note });
}

async function braveKeyRequest(method, key) {
  keyBusy.id = 'brave';
  delete notes.brave;
  notify();
  try {
    store.search = await (await api('/search/brave/key', method === 'PUT' ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) } : { method })).json();
    notes.brave = { tone: 'ok', text: method === 'PUT' ? 'Saved. The key was checked and stored; it will not be shown again.' : 'Key removed.' };
    announce(method === 'PUT' ? 'Key saved' : 'Key removed');
  } catch (e) {
    notes.brave = { tone: 'error', text: e.message };
  }
  keyBusy.id = '';
  await Promise.all([refreshSearch(), refreshConfig(), refreshServices()]);
  notify();
}

function searchSection(S, off) {
  const rows = [];
  rows.push(stateRow('Status', searchStatus()));
  const eng = S.LRA_SEARCH;
  rows.push(row('Search engine', 'DuckDuckGo needs nothing set up. SearXNG is steadier for long research: it runs in a local container (Docker or OrbStack) that you create once with the command npm run searxng. Brave Search is an official API and needs your own key, below.', (l, d) => segmented([['searxng', 'SearXNG'], ['brave', 'Brave Search'], ['ddg', 'DuckDuckGo']], eng.value, (v) => save('LRA_SEARCH', v), { labelId: l, descId: d, fid: 'search', disabled: off || eng.locked }), { tag: 'Applies after restart', note: noteFor('LRA_SEARCH', eng) }));
  rows.push(braveRow(off));
  const fb = S.LRA_SEARCH_FALLBACK;
  if (fb) {
    const order = (store.search && store.search.order) || [];
    const others = order.slice(1).map((e) => SEARCH_NAMES[e]);
    const now = fb.value ? (others.length ? 'Now: ' + SEARCH_NAMES[order[0]] + ', then ' + others.join(', then ') + '. ' : '') : '';
    rows.push(row('Use another engine when one fails', now + 'When the engine is blocked, rate-limited or down, the search goes to the next one you have set up, and DuckDuckGo last, so a long run does not stop on one engine. Off asks only the chosen engine.', (l, d) => toggle(fb.value, (v) => save('LRA_SEARCH_FALLBACK', v), { labelId: l, descId: d, fid: 'fallback', disabled: off || fb.locked }), { note: noteFor('LRA_SEARCH_FALLBACK', fb) }));
  }
  const ex = S.LRA_EXTRA_SOURCES;
  const names = { arxiv: 'arXiv', openalex: 'OpenAlex', hn: 'Hacker News' };
  const on = ex.value.length > 0;
  const partial = on && ex.value.length < 3;
  rows.push(row('Extra sources', (partial ? 'On for ' + ex.value.map((x) => names[x]).join(' and ') + ' only (set in lra.config). ' : '') + 'Also look in arXiv, OpenAlex and Hacker News for the scouts’ questions. Only the search words leave this computer.', (l, d) => toggle(on, (v) => save('LRA_EXTRA_SOURCES', v), { labelId: l, descId: d, fid: 'sources', disabled: off || ex.locked }), { note: noteFor('LRA_EXTRA_SOURCES', ex) }));
  return group('search', 'Search', rows);
}

function teamSection(S, f, off) {
  const rows = [];
  const names = S.LRA_AGENT_NAMES;
  for (const a of f.agents) {
    const [role, what] = ROLE[a.id] || [a.role, ''];
    const cur = (names.value && names.value[a.id]) || a.defaultName;
    rows.push(row(role, what, (l, d) => textField(cur, a.defaultName, f.limits.agentName, (v) => save('LRA_AGENT_NAMES', { [a.id]: v }), { labelId: l, descId: d, fid: 'name-' + a.id, disabled: off || names.locked })));
  }
  if (names.locked) rows.push(row('Names', null, null, { note: noteFor('LRA_AGENT_NAMES', names) }));
  else if (notes.LRA_AGENT_NAMES) rows.push(row('Names', null, null, { note: noteFor('LRA_AGENT_NAMES', names) }));
  const hn = S.LRA_HUMAN_NAME;
  rows.push(row('Your name', 'How the team and the feed call you.', (l, d) => textField(hn.value === 'You' ? '' : hn.value, 'You', f.limits.humanName, (v) => save('LRA_HUMAN_NAME', v), { labelId: l, descId: d, fid: 'human', disabled: off || hn.locked }), { note: noteFor('LRA_HUMAN_NAME', hn) }));
  const w = S.LRA_INTAKE_WAIT;
  const opts = WAITS.some((x) => x[0] === w.value) ? WAITS : [...WAITS, [w.value, w.value + ' seconds']].sort((a, b) => a[0] - b[0]);
  rows.push(row('Wait for your answers', 'How long the team waits for your answers to its first questions before it starts. You can change this for one run under Advanced on the new research form.', (l, d) => popup(opts, w.value, (v) => save('LRA_INTAKE_WAIT', Number(v)), { labelId: l, descId: d, fid: 'wait', disabled: off || w.locked }), { note: noteFor('LRA_INTAKE_WAIT', w) }));
  return group('team', 'Team', rows, 'Names and the wait apply from the next run. Leave a name empty to use the default.');
}

function stepsSection(S, off) {
  const rows = [];
  const fu = S.LRA_FOLLOWUPS;
  rows.push(row('Follow-up questions', 'After its questions, each scout may ask this many new questions about something one of its notes revealed. Each one is another search round with a few page reads, so the run takes longer. 0 is fastest.', (l, d) => segmented([[0, '0'], [1, '1'], [2, '2']], fu.value, (v) => save('LRA_FOLLOWUPS', Number(v)), { labelId: l, descId: d, fid: 'followups', disabled: off || fu.locked }), { note: noteFor('LRA_FOLLOWUPS', fu) }));
  const mo = S.LRA_MODERATOR;
  rows.push(row('Look for unused findings', 'Before the report is read, the skeptic looks for good notes the draft does not cite and the editor works up to three of them in. It adds one model call and up to three section rewrites near the end.', (l, d) => toggle(mo.value, (v) => save('LRA_MODERATOR', v), { labelId: l, descId: d, fid: 'moderator', disabled: off || mo.locked }), { note: noteFor('LRA_MODERATOR', mo) }));
  const pa = S.LRA_PARALLEL;
  rows.push(row('Scouts work in parallel', 'The two scouts research at the same time, and review batches and report sections go to the model together. This is faster; each single request is slower. Off runs everything one after the other.', (l, d) => toggle(pa.value > 1, (v) => { if (v !== pa.value > 1) save('LRA_PARALLEL', v ? 2 : 1); }, { labelId: l, descId: d, fid: 'parallel', disabled: off || pa.locked }), { note: noteFor('LRA_PARALLEL', pa) }));
  return group('steps', 'Research steps', rows, 'These apply from the next run.');
}

// ---------- page ----------

function signature() {
  return JSON.stringify([
    store.settings, store.providers, store.search, store.config && [store.config.llmUrl, store.config.localServer], modelStatus(), searchStatus(), store.modelState && [store.modelState.server, store.modelState.serverRunning, store.modelState.lmsAvailable, store.modelState.available, store.modelState.loaded, store.modelState.selected],
    store.providerModels, ui, notes, saving, keyBusy, section, runIsActive(), cardKey(), betterPick() && betterPick().id, downloadRunning(),
  ]);
}

function update() {
  if (!root) return;
  const s = signature();
  if (s === sig && root.firstChild) return;
  sig = s;
  // keep what the person is typing, and where the cursor is
  const typed = {};
  for (const el of root.querySelectorAll('input[data-keep]')) if (el.value !== (el.dataset.rendered ?? '')) typed[el.dataset.fid] = el.value;
  const ae = document.activeElement && root.contains(document.activeElement) ? document.activeElement : null;
  const fid = ae && ae.dataset ? ae.dataset.fid : '';
  const aid = ae && ae.id ? ae.id : '';
  const caret = ae && ae.selectionStart != null ? [ae.selectionStart, ae.selectionEnd] : null;

  const wrap = h('div', 'page page--settings');
  const h1 = h('h1', 'ptitle', 'Settings');
  h1.id = 'set-title';
  h1.tabIndex = -1;
  wrap.append(h1);
  const S = store.settings;
  const file = S ? S.file : null;
  const lead = h('p', 'perex');
  lead.append(file ? (file.read ? 'Changes are saved as you make them, in ' + file.name + '. ' : 'Changes are saved as you make them, in ' + file.name + ', and apply now. This server was started without the app, so it does not read that file when it starts. ') : 'Loading…');
  if (file) lead.append('They apply from the next run unless a row says otherwise.');
  wrap.append(lead);

  const bar = h('nav', 'toolbar');
  bar.setAttribute('aria-label', 'Settings sections');
  const seg = h('div', 'segmented');
  for (const [id, label] of SECTIONS) {
    const a = h('a', 'seg', label);
    a.href = '#/settings/' + id;
    if (id === section) a.setAttribute('aria-current', 'true');
    seg.append(a);
  }
  bar.append(seg);
  wrap.append(bar);

  const off = runIsActive();
  if (off) {
    const c = h('p', 'callout', 'A run is active. You can change settings when it finishes.');
    c.setAttribute('role', 'status');
    wrap.append(c);
  }
  wrap.append(modelSection(off));
  if (S) {
    wrap.append(searchSection(S.settings, off), teamSection(S.settings, S, off), stepsSection(S.settings, off));
  } else {
    wrap.append(h('p', 'muted', 'Loading settings…'));
  }
  root.replaceChildren(wrap);

  for (const el of root.querySelectorAll('input[data-keep]')) if (typed[el.dataset.fid] !== undefined) el.value = typed[el.dataset.fid];
  const scrolled = scrollToWanted();
  if (aid && !fid && !scrolled) { const t = document.getElementById(aid); if (t) t.focus({ preventScroll: true }); }
  if (fid) {
    const t = [...root.querySelectorAll('[data-fid]')].find((e) => e.dataset.fid === fid);
    if (t && !t.disabled) { t.focus({ preventScroll: true }); if (caret && t.setSelectionRange && t.type !== 'password') { try { t.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ } } }
  }
}
