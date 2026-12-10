#!/usr/bin/env node
// Dev helper: serves web/ and a fake implementation of the woa HTTP/SSE contract
// (docs/PROTOCOL.md) with a scripted 2-round run. Zero dependencies.
//   node web/dev-fixture.js      -> http://127.0.0.1:4399
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { NOTES, LONG_REPORT, SHORT_REPORT } from './dev-fixture-data.js';
// the real notes code (validation, files, Markdown exports) on a scratch folder: nothing is written under runs/
import { AnnotationError, annotationCount, buildNotesMd, buildReportWithNotes, readDoc, saveDoc } from '../src/engine/annotations.ts';
const ANNOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'woa-fixture-annot-'));
const annotDir = (id) => path.join(ANNOT_DIR, id);
process.on('exit', () => { try { fs.rmSync(ANNOT_DIR, { recursive: true, force: true }); } catch { /* temp folder */ } });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));

const PORT = Number(process.env.PORT) || 4399;
const HOST = '127.0.0.1';
const STEP_MS = Number(process.env.STEP_MS) || 400;
const ROOT = path.dirname(fileURLToPath(import.meta.url));

const AGENTS = [
  { id: 'scout-a', name: 'Ada', role: 'scout', color: '#5cc8ff' },
  { id: 'scout-b', name: 'Bruno', role: 'scout', color: '#7ee787' },
  { id: 'skeptic', name: 'Sol', role: 'skeptic', color: '#ff7b72' },
  { id: 'editor', name: 'Edith', role: 'editor', color: '#e3b341' },
  { id: 'reader', name: 'Nora', role: 'reader', color: '#f778ba' },
  { id: 'judge', name: 'Jude', role: 'judge', color: '#d2a8ff' },
];

const MODELS = process.env.FIXTURE_NO_MODELS ? [] : [
  { key: 'qwen3.6-35b-a3b', name: 'Qwen3.6 35B A3B UD', sizeBytes: 22663387424 },
  { key: 'llama-3.1-8b-instruct', name: 'Llama 3.1 8B Instruct', sizeBytes: 4920000000 },
  { key: 'gemma-3-27b', name: 'Gemma 3 27B', sizeBytes: 16500000000 },
];
const LMS = !process.env.FIXTURE_NO_LMS;
let dlState = { state: 'idle', id: null, percent: null, line: '', error: null };
let dlTimer = 0;
const LOAD_MS = Number(process.env.LOAD_MS) || 2000;
const model = { busy: false, selected: LMS && MODELS[0] ? MODELS[0].key : null, loaded: LMS && MODELS[0] && !process.env.FIXTURE_UNLOADED ? [MODELS[0].key] : [] };
// WOA_LOCAL_SERVER=splash (set by the real settings code when the Settings page saves it): a fake Splash. FIXTURE_SPLASH_DOWN=1 = not running.
const SPLASH_MODEL = 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M';
const isSplash = () => process.env.WOA_LOCAL_SERVER === 'splash';
const SPLASH_NO_CONTROL = 'Splash loads its model when you start it: splash serve --model <model>';
const modelState = () => isSplash() ? ({
  server: 'splash', lmsAvailable: false, serverRunning: !process.env.FIXTURE_SPLASH_DOWN, busy: false,
  selected: process.env.FIXTURE_SPLASH_DOWN ? null : SPLASH_MODEL, loaded: process.env.FIXTURE_SPLASH_DOWN ? [] : [{ key: SPLASH_MODEL, sizeBytes: 0 }], available: [],
}) : ({
  server: 'lmstudio',
  lmsAvailable: LMS, serverRunning: LMS && model.loaded.length > 0, busy: model.busy, selected: model.selected,
  loaded: model.loaded.map((k) => ({ key: k, sizeBytes: MODELS.find((m) => m.key === k).sizeBytes })),
  available: LMS ? MODELS : [],
});

// ---- cloud providers (fake: nothing here talks to a provider; "keys" are only remembered for this process) ----
const CLOUD = {
  local: { label: 'On this computer', cloud: false, keyUrl: '' },
  openai: { label: 'OpenAI', cloud: true, keyUrl: 'https://platform.openai.com/api-keys', env: 'OPENAI_API_KEY', models: ['fixture-openai-large', 'fixture-openai-small'] },
  gemini: { label: 'Gemini', cloud: true, keyUrl: 'https://aistudio.google.com/apikey', env: 'GEMINI_API_KEY', models: ['fixture-gemini-pro', 'fixture-gemini-flash'] },
  anthropic: { label: 'Claude', cloud: true, keyUrl: 'https://console.anthropic.com/settings/keys', env: 'ANTHROPIC_API_KEY', models: ['fixture-claude-a', 'fixture-claude-b'] },
};
// FIXTURE_ENV_KEY=openai pretends OPENAI_API_KEY is set in the environment; FIXTURE_KEYS=gemini,anthropic pretends keys were saved
const provKeys = {};
for (const id of (process.env.FIXTURE_KEYS || '').split(',').filter(Boolean)) if (CLOUD[id]) provKeys[id] = { source: 'store', last4: 'wxyz' };
if (CLOUD[process.env.FIXTURE_ENV_KEY]) provKeys[process.env.FIXTURE_ENV_KEY] = { source: 'env', last4: 'abcd' };
const provAck = new Set();
const provActive = { provider: process.env.FIXTURE_PROVIDER && CLOUD[process.env.FIXTURE_PROVIDER] ? process.env.FIXTURE_PROVIDER : 'local', model: process.env.FIXTURE_PROVIDER ? CLOUD[process.env.FIXTURE_PROVIDER].models[0] : null };
const provStatus = (id) => {
  const d = CLOUD[id]; const k = provKeys[id];
  if (!d.cloud) return { id, label: d.label, cloud: false, configured: true, source: null, hint: '', envVar: null, keyUrl: '', acknowledged: true };
  return { id, label: d.label, cloud: true, configured: !!k, source: k ? k.source : null, hint: k ? '…' + k.last4 : '', envVar: k && k.source === 'env' ? d.env : null, keyUrl: d.keyUrl, acknowledged: provAck.has(id) };
};
// ---- settings: the real src/engine/settings.ts, on the file WOA_CONFIG names (use a scratch copy, never the real woa.config).
// FIXTURE_LOCK=WOA_FOLLOWUPS,... pretends those variables are set in the environment (so those settings show as locked).
async function settingsApi(req, res) {
  if (!process.env.WOA_CONFIG) return json(res, 503, { error: 'the settings fixture needs WOA_CONFIG=<scratch file>' });
  const st = await import('../src/engine/settings.ts');
  const runActive = runs.some((r) => r.meta.status === 'running');
  if (req.method === 'GET') return json(res, 200, { ...st.readSettings(st.defaultCtx(), true), runActive });
  if (req.method !== 'PUT') return json(res, 405, { error: 'method not allowed' });
  if (runActive) return json(res, 409, { error: 'a run is active; wait for it to finish before changing settings' });
  const b = await readBody(req);
  try { return json(res, 200, { ...st.writeSettings(b.settings, st.defaultCtx(), true).snapshot, runActive }); }
  catch (e) { return json(res, e.status || 500, { error: e.message }); }
}
for (const k of (process.env.FIXTURE_LOCK || '').split(',').filter(Boolean)) process.env[k] ||= k === 'WOA_FOLLOWUPS' ? '1' : '2';

async function providersApi(req, res, parts) {
  if (parts.length === 0 && req.method === 'GET') return json(res, 200, { active: provActive, providers: Object.keys(CLOUD).map(provStatus) });
  if (parts[0] === 'active' && req.method === 'POST') {
    const b = await readBody(req);
    if (!CLOUD[b.provider]) return json(res, 400, { error: 'unknown provider' });
    if (runs.some((r) => r.meta.status === 'running')) return json(res, 409, { error: 'a run is active; wait for it to finish before changing the provider' });
    if (b.provider !== 'local' && !provKeys[b.provider]) return json(res, 409, { error: 'No API key for ' + CLOUD[b.provider].label + '. Add one first.' });
    provActive.provider = b.provider; provActive.model = b.provider === 'local' ? null : String(b.model || '');
    return json(res, 200, { active: provActive });
  }
  const id = parts[0];
  if (!CLOUD[id]) return json(res, 404, { error: 'unknown provider' });
  if (parts[1] === 'key' && req.method === 'PUT') {
    const b = await readBody(req);
    if (provKeys[id] && provKeys[id].source === 'env') return json(res, 409, { error: 'The key for ' + CLOUD[id].label + ' comes from the environment variable ' + CLOUD[id].env + '. Change or remove it where it is set; this page cannot.' });
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    if (!/^[A-Za-z0-9_.~+/=:-]{8,512}$/.test(key)) return json(res, 400, { error: 'That does not look like an API key (letters, digits and - _ . only, no spaces).' });
    await new Promise((r) => setTimeout(r, 500));
    if (/^bad/i.test(key)) return json(res, 422, { error: CLOUD[id].label + ' did not accept this key. Check that you copied all of it. It was not saved.' });
    provKeys[id] = { source: 'store', last4: key.slice(-4) };
    return json(res, 200, provStatus(id));
  }
  if (parts[1] === 'key' && req.method === 'DELETE') {
    if (provKeys[id] && provKeys[id].source === 'env') return json(res, 409, { error: 'The key for ' + CLOUD[id].label + ' comes from the environment variable ' + CLOUD[id].env + '. Remove it where it is set; this page cannot.' });
    delete provKeys[id];
    if (provActive.provider === id) { provActive.provider = 'local'; provActive.model = null; }
    return json(res, 200, { ...provStatus(id), active: provActive });
  }
  if (parts[1] === 'models' && req.method === 'GET') {
    if (!provKeys[id]) return json(res, 409, { error: 'No API key for ' + CLOUD[id].label + '. Add one under Providers.' });
    await new Promise((r) => setTimeout(r, 300));
    return json(res, 200, { provider: id, models: (CLOUD[id].models || []).map((m) => ({ id: m })), cached: false });
  }
  return json(res, 404, { error: 'not found' });
}

const runs = []; // newest first: { meta, events, notes, report, subs:Set, timer, script, idx }

function pad(n) { return String(n).padStart(2, '0'); }
function newId() {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(16).slice(2, 6)}`;
}

// ---- the person ----
function factsOf(context) {
  const parts = String(context || '').split(/[.\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, 6);
  return parts.map((text, i) => ({ id: 'c' + String(i + 1).padStart(3, '0'), text }));
}
/** What the real editor appends after Sources when the person gave context: "From you" and "Assumptions". */
function humanTail(facts) {
  if (!facts.length) return '';
  return '\n## Sources\n\n- [n001] State of the art overview: https://example.org/state-of-the-art\n- [n003] Context length degrades accuracy: https://example.net/context-study\n\n### From you\n\n' + facts.map((f) => '- [' + f.id + '] ' + f.text).join('\n') + '\n\n### Assumptions\n\n- Hosted tools are fine as long as client files are not uploaded.\n- A small studio budget, under 100 euros a month.\n';
}

// ---- the script: array of steps (event or side-effect) ----
function buildScript(task, o) {
  const s = [];
  const ev = (type, agent, data) => s.push({ type, agent, data });
  const LENSES = ['practice', 'research', 'technology', 'risks'];
  let noteIdx = 0;
  const note = (id, agent, round, title, url, summary, body, followupOf) => {
    const lens = LENSES[noteIdx++ % LENSES.length];
    const published = '2026-0' + (1 + (noteIdx % 9)) + '-1' + (noteIdx % 9);
    s.push({ fx: (r) => { r.notes[id] = { noteId: id, title, url, by: agent, round, lens, sourceType: 'publication', published, verdict: null, reason: null, quote: 'A short quote from the page.', quoteVerified: true, body, ...(followupOf ? { followupOf } : {}) }; } });
    ev('note.saved', agent, { noteId: id, title, url, summary, lens, sourceType: 'publication', published, vendorClaim: id === 'n002', quoteVerified: true, ...(followupOf ? { followupOf } : {}) });
  };
  const review = (id, agent, verdict, reason) => {
    s.push({ fx: (r) => { r.notes[id].verdict = verdict; r.notes[id].reason = reason; if (verdict === 'weak') r.notes[id].weakReasons = ['Marketing claims without evidence', 'No independent data']; } });
    ev('note.reviewed', agent, { noteId: id, verdict, reason });
  };
  const report = (v, text) => {
    s.push({ fx: (r) => { r.report = text; } });
    ev('report.updated', 'editor', { version: v, chars: text.length });
  };

  ev('run.started', null, { task, maxRounds: o.maxRounds, maxMinutes: o.maxMinutes, mock: o.mock, model: o.prov ? o.prov.model : 'fixture-model-7b', provider: o.prov ? o.prov.provider : o.mock ? 'mock' : 'local', agents: AGENTS, human: { id: 'human', name: 'You' }, ...(o.focus ? { focus: o.focus } : {}) });

  // ---- the person: context at the start, questions before the team starts (it waits a little, then goes on by itself) ----
  const facts = factsOf(o.context);
  if (facts.length) ev('human.context', null, { facts });
  const intake = o.intakeWaitSec > 0 || o.instant;
  if (intake) {
    ev('human.asked', 'editor', { id: 'q001', by: 'editor', round: 1, question: 'Roughly what budget do you have for tools?', why: 'A tool at 50 euros a month and one that needs a 5,000 euro setup lead to different recommendations.', assumption: 'A small studio budget, under 100 euros a month.', options: ['Under 100 euros a month', '100 to 500 euros a month', 'More than 500 euros a month'] });
    ev('human.asked', 'editor', { id: 'q002', by: 'editor', round: 1, question: 'Does everything have to stay on your own computers?', why: 'That rules hosted tools in or out before the scouts spend time on them.', assumption: 'No. Hosted tools are fine as long as client files are not uploaded.', options: ['Yes, everything local', 'Hosted is fine', 'Only client files stay local'] });
    if (o.instant) {
      ev('human.waiting', null, { until: new Date(o.instantBase + 90_000).toISOString(), reason: 'intake' });
      ev('human.answered', null, { questionId: 'q001', answer: 'Under 100 euros a month' });
      ev('human.skipped', null, { questionId: 'q002' });
      ev('human.resumed', null, { reason: 'answered' });
    } else s.push({ intake: true });
  }

  // ---- helpers that write the same event patterns as the engine (docs/PROTOCOL.md, "Round structure") ----
  const status = (agent, text) => ev('agent.status', agent, { text });
  const search = (agent, query, n) => { ev('tool.called', agent, { tool: 'web_search', summary: query }); ev('tool.result', agent, { tool: 'web_search', ok: true, summary: n + ' results' }); };
  const fetchOk = (agent, url, title) => {
    status(agent, 'Reading ' + url.replace(/^https?:\/\//, ''));
    ev('tool.called', agent, { tool: 'fetch_page', summary: url });
    ev('tool.result', agent, { tool: 'fetch_page', ok: true, summary: title + ' (' + (2000 + url.length * 37) + ' chars)' });
    status(agent, 'Reading the page for facts');
  };
  const fetchFail = (agent, url, why, next) => {
    status(agent, 'Reading ' + url.replace(/^https?:\/\//, ''));
    ev('tool.called', agent, { tool: 'fetch_page', summary: url });
    ev('tool.result', agent, { tool: 'fetch_page', ok: false, summary: why });
    if (next) ev('tool.result', agent, { tool: 'fetch_page', ok: true, summary: 'taking the next candidate instead: ' + next + ' (replacement 1 of 2)' });
  };
  const noNote = (agent, host, why) => { ev('tool.called', agent, { tool: 'save_note', summary: 'nothing' }); ev('tool.result', agent, { tool: 'save_note', ok: false, summary: 'no note: page has nothing on the question (' + why + ') (' + host + ')' }); status(agent, 'No note from ' + host); };
  const ask = (agent, lens, queries, picked, cands) => {
    status(agent, 'Planning searches for a ' + lens + ' question');
    queries.forEach(([q, n]) => search(agent, q, n));
    status(agent, 'Choosing pages from ' + cands + ' candidates');
    ev('agent.said', agent, { text: 'Reading ' + picked + ' of ' + cands + ' candidates for the ' + lens + ' question:\n1. A page (example.org)', to: 'all' });
  };
  const sections = (round, list) => {
    status('editor', 'Writing the report');
    status('editor', 'Outlining the report');
    list.forEach(([heading, ids, cached]) => { ev('report.section', 'editor', { round, heading, noteIds: ids, cached: !!cached }); if (!cached && ids.length) status('editor', 'Writing: ' + heading); });
    ev('report.section', 'editor', { round, heading: 'Recommendation', noteIds: [], cached: false });
    status('editor', 'Writing the recommendation');
  };

  // ---- round 1 ----
  ev('agent.moved', 'editor', { to: 'board' });
  status('editor', 'Splitting the task into questions');
  ev('agent.said', 'editor', { text: 'Questions for round 1:\n1. [practice] What is the current state of the art?', to: 'all' });
  ev('round.started', null, { round: 1, questions: ['What is the current state of the art?', 'Who are the main players and what do they claim?', 'What are the known limitations and risks?'], lenses: ['practice', 'research', 'risks'] });
  ev('llm.usage', 'editor', { model: o.prov ? o.prov.model : 'fixture-model-7b', promptTokens: 2400, completionTokens: 320, ms: 5200, tokensPerSec: 61.5 });
  ev('llm.usage', 'scout-a', { model: o.prov ? o.prov.model : 'fixture-model-7b', promptTokens: 5100, completionTokens: 410, ms: 6100, tokensPerSec: 67.2 });
  ev('agent.moved', 'editor', { to: 'desk:editor' });
  ev('agent.moved', 'scout-a', { to: 'internet' });
  status('scout-a', 'Researching 2 question(s)');
  ask('scout-a', 'practice', [['state of the art local LLM agents', 8], ['local agents small studio interview 2026', 6]], 2, 12);
  fetchOk('scout-a', 'https://example.org/state-of-the-art', 'State of the art overview');
  note('n001', 'scout-a', 1, 'State of the art overview', 'https://example.org/state-of-the-art', 'Survey of current agent systems.',
    'Agent systems built on **local models** are now practical.\n\n- Tool use works with 7B+ models\n- Context length is the main constraint\n\nSee also `fetch_page` limits and [the source](https://example.org/state-of-the-art).');
  fetchFail('scout-a', 'https://example.com/players', 'HTTP 403', 'studio-notes.example.org');
  fetchOk('scout-a', 'https://studio-notes.example.org/local-agents', 'How a ten-person studio runs agents');
  noNote('scout-a', 'studio-notes.example.org', 'Only a newsletter sign-up form');
  status('scout-a', 'Summing up what I found');
  ev('agent.moved', 'scout-b', { to: 'internet' });
  status('scout-b', 'Researching 1 question(s)');
  ask('scout-b', 'research', [['main players local agents claims', 6], ['arXiv: main players local agents', 3]], 2, 9);
  fetchFail('scout-b', 'https://example.net/report.pdf', 'unsupported content type: application/pdf');
  fetchOk('scout-b', 'https://vendor.example.com/agents', 'Players <img src=x onerror=alert(1)> and claims');
  note('n002', 'scout-b', 1, 'Players <img src=x onerror=alert(1)> and claims', 'javascript:alert(1)', 'Vendor claims, mostly marketing.',
    '# Heading\n\nThis note tries to be nasty: <script>alert(2)</script> and [bad link](javascript:alert(3)).\n\n1. First claim\n2. Second claim\n\n```\ncode block <b>not bold</b>\n```');
  status('scout-b', 'Summing up what I found');
  ev('agent.moved', 'scout-a', { to: 'table' });
  ev('agent.moved', 'scout-b', { to: 'table' });
  status('scout-a', 'Telling the team what I found');
  ev('agent.said', 'scout-a', { text: 'I found a decent overview. The main constraint seems to be context length on local models, which matters for long research tasks. A newsletter page had nothing usable, so I moved on.', to: 'all' });
  status('scout-b', 'Telling the team what I found');
  ev('agent.said', 'scout-b', { text: 'My PDF could not be read, so what I have is mostly vendor marketing. Treat it carefully.', to: 'all' });
  ev('agent.moved', 'skeptic', { to: 'table' });
  status('skeptic', 'Reviewing 2 note(s)');
  review('n001', 'skeptic', 'keep', 'Well sourced and specific.');
  review('n002', 'skeptic', 'weak', 'weak (vendor claim): marketing claims without evidence.');
  ev('agent.said', 'skeptic', { text: 'n001 keep: Well sourced and specific.\nn002 weak: weak (vendor claim): marketing claims', to: 'all' });
  ev('agent.moved', 'editor', { to: 'desk:editor' });
  sections(1, [['What is practical today', ['n001', 'n002']], ['Known limits', ['n001']]]);
  report(1, '# Report\n\n## Overview\n\nLocal agent systems are practical today [n001]. Vendor claims remain weakly supported [n002].\n\n## Open questions\n\n- Limitations and risks\n');
  ev('agent.said', 'editor', { text: 'Report version 1 is ready (120 characters).', to: 'all' });
  status('reader', 'Reading the report as a newcomer');
  ev('report.reviewed', 'reader', { round: 1, terms: [{ term: 'Open-weight model', explanation: 'A model whose trained weights can be downloaded and run on your own computer.' }, { term: 'Context length', explanation: 'How much text a model can take in at once.' }], unclear: ['Vendor claims remain weakly supported'] });
  ev('agent.said', 'reader', { text: '2 term(s) to explain, 1 unclear passage(s).\n- Vendor claims remain weakly supported', to: 'editor' });
  status('editor', 'Revising the unclear sections');
  status('editor', 'Revising: What is practical today');
  ev('agent.said', 'editor', { text: 'Revised 1 section(s): What is practical today.', to: 'all' });
  report(2, '# Report\n\n## Overview\n\nLocal agent systems are practical today [n001]. Claims by vendors have little support so far [n002].\n\n## Open questions\n\n- Limitations and risks\n');
  ev('agent.moved', 'judge', { to: 'desk:editor' });
  status('judge', 'Judging the report');
  status('judge', 'Report needs more work');
  ev('agent.said', 'judge', { text: 'Score 5/10. Still missing:\n- Known limitations with numbers', to: 'all' });
  ev('judge.verdict', 'judge', { round: 1, score: 5, done: false, missing: ['Known limitations with numbers', 'Independent benchmarks'], lensesCovered: ['practice', 'research'] });
  ev('agent.moved', 'judge', { to: 'desk:judge' });

  // ---- round 2 ----
  ev('agent.moved', 'judge', { to: 'board' });
  status('editor', 'Planning the next questions');
  // a question that does not hold anyone up: the team goes on with its assumption unless the person answers
  ev('human.asked', 'editor', { id: 'q003', by: 'editor', round: 2, question: 'Do you count tools that send emails on your behalf as research agents?', why: 'The risks are very different for tools that only read and draft.', assumption: 'No. Only tools that research and draft are covered.', options: ['Yes, include them', 'No, only research and drafting'] });
  ev('agent.said', 'editor', { text: 'Questions for round 2:\n1. [research] Known limitations with numbers', to: 'all' });
  ev('round.started', null, { round: 2, questions: ['Known limitations with numbers', 'Independent benchmarks'], lenses: ['research', 'technology'] });
  ev('llm.usage', 'judge', { model: o.prov ? o.prov.model : 'fixture-model-7b', promptTokens: 9800, completionTokens: 260, ms: 4100, tokensPerSec: 63.4 });
  ev('agent.moved', 'judge', { to: 'desk:judge' });
  ev('agent.moved', 'scout-a', { to: 'internet' });
  status('scout-a', 'Researching 1 question(s)');
  ask('scout-a', 'research', [['local LLM limitations context length benchmark', 10]], 1, 10);
  fetchOk('scout-a', 'https://example.net/context-study', 'Context length degrades accuracy');
  note('n003', 'scout-a', 2, 'Context length degrades accuracy', 'https://example.net/context-study', 'Accuracy drops past 8k tokens.',
    'A study reports accuracy drops of **12%** beyond 8k tokens [n001, n002]. Missing: [n099]. Related [n4].\n\nSource: [study](https://example.net/context-study).');
  status('scout-a', 'Following up a lead: Context study authors');
  search('scout-a', 'Context study authors', 4);
  fetchFail('scout-a', 'https://example.edu/authors', 'timeout after 15 s');
  status('scout-a', 'Summing up what I found');
  ev('agent.moved', 'scout-b', { to: 'internet' });
  status('scout-b', 'Researching 1 question(s)');
  ask('scout-b', 'technology', [['independent benchmark local agents', 7]], 1, 7);
  fetchOk('scout-b', 'https://example.net/bench', 'Independent benchmark results');
  note('n004', 'scout-b', 2, 'Independent benchmark results', 'https://example.net/bench', 'Third-party numbers.',
    'Independent benchmark shows a *wide spread* between models.');
  // a follow-up: the benchmark page names a method paper that no planned question covers (Provider.followups, one call per scout and round)
  status('scout-b', 'Looking for follow-up questions');
  ev('followup.asked', 'scout-b', { round: 2, question: 'Which method paper does the independent benchmark use for its scoring, and who reviewed it?', lens: 'technology', fromNoteId: 'n004' });
  ask('scout-b', 'technology', [['benchmark scoring method paper local agents', 5]], 1, 6);
  fetchOk('scout-b', 'https://example.net/bench-method', 'Benchmark scoring method');
  note('n005', 'scout-b', 2, 'Benchmark scoring method', 'https://example.net/bench-method', 'How the benchmark scores agents.',
    'The benchmark scores each agent on 40 tasks and publishes the rubric. Two outside reviewers checked it.', 'n004');
  status('scout-b', 'Summing up what I found');
  ev('agent.moved', 'scout-a', { to: 'table' });
  ev('agent.moved', 'scout-b', { to: 'table' });
  status('scout-a', 'Telling the team what I found');
  ev('agent.said', 'scout-a', { text: 'Got hard numbers this time: roughly 12% accuracy loss past 8k tokens.', to: 'all' });
  status('skeptic', 'Reviewing 3 note(s)');
  review('n003', 'skeptic', 'keep', 'Quantified, links to a study.');
  review('n004', 'skeptic', 'reject', 'Benchmark is run by a vendor, not independent.');
  review('n005', 'skeptic', 'keep', 'Names the rubric and the reviewers.');
  ev('agent.said', 'skeptic', { text: 'n003 keep: Quantified, links to a study.\nn004 reject: Benchmark is run by a vendor\nn005 keep: Names the rubric and the reviewers.', to: 'editor' });
  ev('agent.moved', 'editor', { to: 'desk:editor' });
  sections(2, [['What is practical today', ['n001', 'n002'], true], ['Known limits', ['n001', 'n003']]]);
  // the moderator: n005 is usable but the first draft did not cite it; the editor adds it to "Known limits"
  status('skeptic', 'Checking the drawer for unused notes');
  ev('agent.said', 'skeptic', { text: 'We left 1 usable note in the drawer. 1 would add to the report:\n- n005 adds a new fact (Known limits): It names the rubric and the outside reviewers that no section mentions.', to: 'editor' });
  ev('report.section', 'editor', { round: 2, heading: 'Known limits', noteIds: ['n001', 'n003', 'n005'], cached: false, moderator: true });
  status('editor', 'Adding notes from the drawer');
  ev('report.section.done', 'editor', { round: 2, heading: 'Known limits', ok: true });
  ev('report.deduped', 'editor', { round: 2, stage: 'draft', removed: 1, sections: [{ heading: 'Section 2', removed: 1 }] });
  ev('notes.unused', 'skeptic', { round: 2, uncited: 1, picked: [{ noteId: 'n005', section: 'Known limits', isNew: false, kind: 'fact', reason: 'It names the rubric and the outside reviewers that no section mentions.', placed: true }], placed: 1, later: [] });
  report(3, '# Report\n\n## Overview\n\nLocal agent systems are practical today [n001]. Vendor claims remain weakly supported [n002].' + (facts.length ? ' For a studio of your size [c001] the main question is budget, not capability.' : '') + '\n\n## Limitations\n\nAccuracy drops by about **12%** beyond 8k tokens [n003].\n\n- Context length is the main constraint [n001, n003]\n- Adjacent forms [n001][n003] and a short id [n1] and a spaced list [n003 , n4]\n- A citation to a note that does not exist [n099]\n\n## Section 1\n\nFiller paragraph 1 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## Section 2\n\nFiller paragraph 2 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## Section 3\n\nFiller paragraph 3 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## Section 4\n\nFiller paragraph 4 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## Section 5\n\nFiller paragraph 5 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## Section 6\n\nFiller paragraph 6 so the report scrolls. Local agents need long context and careful tooling, and every claim should point at a note.\n\n## End\n\nMore at [example](https://example.net) and `inline code`. Last cite [n004]. The benchmark scores 40 tasks with a published rubric [n005].\n' + humanTail(facts));
  status('reader', 'Reading the report as a newcomer');
  ev('report.reviewed', 'reader', { round: 2, terms: [{ term: 'Token', explanation: 'A small piece of text, roughly three quarters of a word.' }], unclear: [] });
  status('judge', 'Judging the report');
  ev('agent.said', 'judge', { text: 'Score 8/10. The report is accepted.', to: 'all' });
  ev('judge.verdict', 'judge', { round: 2, score: 8, done: true, missing: [], lensesCovered: ['practice', 'research', 'technology'] });
  ev('run.finished', null, { reason: 'done' });
  return s;
}

// ---- runs ----
function publish(run, e) {
  const seq = run.events.length + 1;
  const ts = run.instant ? new Date(run.instantBase + seq * 700).toISOString() : new Date().toISOString();
  const event = { seq, ts, runId: run.meta.id, type: e.type, ...(e.agent ? { agent: e.agent } : {}), data: e.data };
  run.events.push(event);
  const m = run.meta;
  m.eventCount = run.events.length;
  if (e.type === 'llm.usage') { m.usage.inputTokens += e.data.promptTokens || 0; m.usage.outputTokens += e.data.completionTokens || 0; m.usage.calls++; }
  if (e.type === 'round.started') m.round = e.data.round;
  if (e.type === 'judge.verdict') m.lastScore = e.data.score;
  if (e.type === 'tool.called' && e.data.tool === 'fetch_page') m.pagesRead = (m.pagesRead || 0) + 1;
  m.noteCount = Object.keys(run.notes).length;
  m.usableNoteCount = Object.values(run.notes).filter((n) => n.verdict === 'keep' || n.verdict === 'weak').length;
  m.reportChars = run.report.length;
  if (e.type === 'run.finished') {
    m.status = 'finished';
    m.reason = e.data.reason;
    m.finishedAt = ts;
    if (!m.title && m.reportChars) m.title = m.task.length > 70 ? m.task.slice(0, 69) + '…' : m.task;
  }
  const payload = `id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const res of run.subs) res.write(payload);
  mirror(run, e);
  // the editor reads what the person wrote at its checkpoints: after a round starts, a draft, a verdict
  if (m.status === 'running' && (e.type === 'round.started' || e.type === 'report.updated' || e.type === 'judge.verdict')) checkpoint(run);
}

// ---- the person: what the run remembers (GET /api/runs/:id), and the editor's replies ----
function mirror(run, e) {
  const d = e.data || {};
  const H = run.human;
  if (e.type === 'human.context') H.facts.push(...d.facts);
  else if (e.type === 'human.asked') H.questions.push({ id: d.id, by: d.by, round: d.round, question: d.question, why: d.why, assumption: d.assumption, options: d.options || [], status: 'open' });
  else if (e.type === 'human.answered') { const q = H.questions.find((x) => x.id === d.questionId); if (q) { q.status = 'answered'; q.answer = d.answer; } }
  else if (e.type === 'human.skipped') { const q = H.questions.find((x) => x.id === d.questionId); if (q) q.status = 'skipped'; }
  else if (e.type === 'human.waiting') H.waiting = { until: d.until, reason: d.reason };
  else if (e.type === 'human.resumed' || e.type === 'run.finished') H.waiting = null;
  else if (e.type === 'human.commented') H.inputs.push({ id: d.id, target: d.target, tag: d.tag || null, text: d.text || '', round: d.round, status: 'queued' });
  else if (e.type === 'human.resolved') { const x = H.inputs.find((i) => i.id === d.inputId); if (x) { x.status = 'resolved'; x.resolution = { action: d.action, by: d.by, reply: d.reply, effects: d.effects }; } }
}

function releaseHold(run, reason) {
  if (!run.hold) return;
  clearTimeout(run.hold.timer);
  run.hold = null;
  publish(run, { type: 'human.resumed', data: { reason } });
}

function resolveOne(run, x) {
  const t = x.target;
  const base = { inputId: x.id, by: 'editor' };
  if (t.type === 'run' && !x.tag) {
    const fid = 'c' + String(run.human.facts.length + 1).padStart(3, '0');
    publish(run, { type: 'human.context', data: { facts: [{ id: fid, text: x.text }] } });
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'context', reply: 'Thanks. I will keep that in mind from the next round on.', effects: { factId: fid } } });
  } else if (t.type === 'note' && x.tag === 'weak-source') {
    const n = run.notes[t.id];
    if (n) { n.verdict = 'weak'; n.weakReasons = (n.weakReasons || []).concat('flagged by the requester'); }
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'verify', reply: 'Ada will look for a second source on ' + t.id + ' before it is used again.', effects: { noteId: t.id } } });
  } else if (t.type === 'note' && x.tag === 'important') {
    if (run.notes[t.id]) run.notes[t.id].pinned = true;
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'noted', reply: 'Pinned. ' + t.id + ' stays in view for the report.', effects: { noteId: t.id } } });
  } else if (x.tag === 'dig-deeper') {
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'question', reply: 'Good point. I turned it into a question for the scouts.', effects: { question: 'What more is known about ' + (t.type === 'note' ? t.id : t.type === 'section' ? t.heading : 'this') + '?' } } });
  } else if (x.tag === 'disagree' || t.type === 'section') {
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'revise', reply: 'I will rewrite that part with your view in mind.', effects: t.type === 'section' ? { section: t.heading } : t.type === 'note' ? { noteId: t.id } : {} } });
  } else {
    publish(run, { type: 'human.resolved', agent: 'editor', data: { ...base, action: 'declined', reply: 'The scouts cannot act on that, so I left it out.', effects: {} } });
  }
}

function checkpoint(run) {
  for (const x of run.human.inputs.filter((i) => i.status === 'queued')) resolveOne(run, x);
}

function step(run) {
  if (run.hold) return true;
  while (run.idx < run.script.length) {
    const s = run.script[run.idx++];
    if (s.fx) { s.fx(run); continue; }
    if (s.intake) {
      // the pause at the start: it ends when every question is answered or skipped, when the person says go, or when time is up
      const secs = Number(process.env.FIXTURE_INTAKE_SEC) || Math.min(run.o.intakeWaitSec, 90);
      const until = new Date(Date.now() + secs * 1000).toISOString();
      publish(run, { type: 'human.waiting', data: { until, reason: 'intake' } });
      run.hold = { timer: setTimeout(() => releaseHold(run, 'timeout'), secs * 1000) };
      return true;
    }
    publish(run, s);
    return true;
  }
  return false;
}

/** { lens: 'more' | 'less' } with valid entries only, else null (the real server answers 400 for a bad one) */
function focusOf(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
  const out = {};
  for (const k of ['practice', 'research', 'technology', 'forecast', 'economics', 'risks']) if (f[k] === 'more' || f[k] === 'less') out[k] = f[k];
  return Object.keys(out).length ? out : null;
}

function createRun(task, o) {
  const id = newId();
  const run = {
    meta: { id, task, ...(o.focus ? { focus: o.focus } : {}), status: 'running', reason: null, startedAt: new Date().toISOString(), finishedAt: null, maxRounds: o.maxRounds, maxMinutes: o.maxMinutes, mock: o.mock, model: o.prov ? o.prov.model : 'fixture-model-7b', provider: o.prov ? o.prov.provider : o.mock ? 'mock' : 'local', usage: { inputTokens: 0, outputTokens: 0, calls: 0 }, round: 0, lastScore: null, eventCount: 0, title: null, depth: o.depth, noteCount: 0, usableNoteCount: 0, pagesRead: 0, reportChars: 0 },
    events: [], notes: {}, report: '', subs: new Set(), timer: null, script: buildScript(task, o), idx: 0, instant: !!o.instant, instantBase: o.instantBase || 0,
    o, hold: null, human: { facts: [], questions: [], inputs: [], waiting: null, context: o.context || '', commentSeq: 0 },
  };
  runs.unshift(run);
  if (o.instant) {
    run.meta.startedAt = new Date(o.instantBase).toISOString();
    while (step(run));
  } else {
    run.timer = setInterval(() => { if (!step(run)) { clearInterval(run.timer); run.timer = null; } }, STEP_MS);
  }
  return run;
}

function stopRun(run) {
  if (run.meta.status !== 'running') return;
  if (run.timer) { clearInterval(run.timer); run.timer = null; }
  if (run.hold) { clearTimeout(run.hold.timer); run.hold = null; }
  publish(run, { type: 'run.finished', data: { reason: 'stopped', message: 'stopped by user' } });
}

const noteList = (run) => Object.values(run.notes).map(({ body, ...rest }) => rest);

// ---- http ----
function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep) || path.basename(file).startsWith('.')) { res.writeHead(403).end('forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const p = url.pathname;
  if (!p.startsWith('/api/')) return serveStatic(req, res, p);

  const parts = p.slice(5).split('/').filter(Boolean); // after /api/
  if (parts[0] === 'config' && req.method === 'GET') {
    if (provActive.provider !== 'local') return json(res, 200, { llmUrl: 'http://localhost:1234/v1', model: provActive.model, provider: provActive.provider, search: 'ddg', mockForced: false, llmReachable: null, parallel: 2 });
    if (isSplash()) return json(res, 200, { llmUrl: 'http://localhost:8000/v1', localServer: 'splash', model: modelState().selected, provider: 'local', search: 'ddg', mockForced: false, llmReachable: !process.env.FIXTURE_SPLASH_DOWN });
    return json(res, 200, { llmUrl: 'http://localhost:1234/v1', localServer: 'lmstudio', model: model.selected, provider: 'local', search: 'ddg', mockForced: false, llmReachable: process.env.FIXTURE_LLM_DOWN ? false : true });
  }
  if (parts[0] === 'providers') return providersApi(req, res, parts.slice(1));
  if (parts[0] === 'settings' && parts.length === 1) return settingsApi(req, res); // the real settings code on a scratch WOA_CONFIG (see settingsApi)
  if (parts[0] === 'services' && req.method === 'GET') {
    const managed = !!process.env.FIXTURE_MANAGED;
    return json(res, 200, { managed, phase: 'ready', runActive: runs.some((r) => r.meta.status === 'running'), model: { state: 'ready', detail: '' }, search: { provider: 'ddg', state: managed ? 'unavailable' : 'ready', detail: managed ? 'SearXNG container not running; using DuckDuckGo' : '' } });
  }
  if (parts[0] === 'hardware' && req.method === 'GET') {
    const small = process.env.FIXTURE_HW_SMALL;
    const m = { id: 'qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B', identifier: 'qwen/qwen3.6-35b-a3b', params: '35B (3B active)', kind: 'moe', format: 'MLX', downloadGb: 22.7, memoryGb: 25.2, quality: 'Fast for its size and produces accepted reports in this tool. Still check the sources it cites.', measured: { tokensPerSec: [70, 77], hardware: 'Apple M5 Pro, 64 GB', note: '' } };
    const m2 = { id: 'qwen3.5-9b', name: 'Qwen3.5 9B', identifier: 'qwen/qwen3.5-9b', params: '9B', kind: 'dense', format: 'MLX', downloadGb: 7, memoryGb: 9.5, quality: 'A sensible small model. Expect usable but simpler reports than the larger ones.', measured: null };
    const hw = { chip: 'Apple M5 Pro', totalMemGb: small ? 4 : 64, appleSilicon: true, memoryKind: 'unified', gpu: null };
    const rec = small ? { recommended: null, alternative: null, tooSmall: true, warnings: [], reason: 'This machine has 4 GB of memory. That is too small to run a local model that gives useful research results (the smallest we recommend needs 8 GB). Use a bigger machine, or a hosted model.' }
      : { recommended: { model: m, installed: dlState.state === 'done', installedKey: dlState.state === 'done' ? MODELS[0].key : null }, alternative: { model: m2, installed: false, installedKey: null }, tooSmall: false, warnings: [], reason: 'Best fit for 64 GB: it needs about 25.2 GB with the 32768-token context, which leaves the Mac usable for other work.' };
    const installedFit = {}; for (const k of MODELS) installedFit[k.key] = /big/i.test(k.key) ? 'too-large' : 'fits';
    return json(res, 200, { hardware: hw, line: small ? 'Apple M5 Pro · 4 GB' : 'Apple M5 Pro · 64 GB', recommendation: rec, installedFit, download: dlState, runActive: false });
  }
  if (parts[0] === 'models' && parts[1] === 'download') {
    if (req.method === 'GET') return json(res, 200, dlState);
    if (parts[2] === 'cancel') { clearInterval(dlTimer); dlState = { ...dlState, state: 'cancelled' }; return json(res, 200, dlState); }
    const b = await readBody(req);
    dlState = { state: 'running', id: b.id, name: 'Qwen3.6 35B-A3B', identifier: 'qwen/qwen3.6-35b-a3b', sizeGb: 22.7, percent: 0, line: 'Downloading', error: null };
    dlTimer = setInterval(() => { dlState.percent = Math.min(100, dlState.percent + 5); if (dlState.percent >= 100) { clearInterval(dlTimer); dlState.state = 'done'; MODELS.push({ key: 'qwen3.6-35b-a3b', name: 'Qwen3.6 35B-A3B', sizeBytes: 22.7 * 1024 ** 3 }); } }, 400);
    return json(res, 202, dlState);
  }
  if (parts[0] === 'shutdown' && req.method === 'POST') {
    if (!process.env.FIXTURE_MANAGED) return json(res, 409, { error: 'not in managed mode' });
    json(res, 202, { ok: true, stopping: true });
    setTimeout(() => process.exit(0), 1500);
    return;
  }
  if (parts[0] === 'model') {
    if (parts.length === 1 && req.method === 'GET') return json(res, 200, modelState());
    if (req.method === 'POST' && (parts[1] === 'load' || parts[1] === 'unload')) {
      if (isSplash()) return json(res, 409, { error: SPLASH_NO_CONTROL });
      const b = await readBody(req);
      if (!LMS) return json(res, 501, { error: 'LM Studio CLI not found' });
      if (model.busy) return json(res, 409, { error: 'another model operation is in progress' });
      if (parts[1] === 'load') {
        if (!MODELS.some((m) => m.key === b.model)) return json(res, 400, { error: 'unknown model' });
        model.busy = true;
        setTimeout(() => { model.busy = false; model.loaded = [b.model]; model.selected = b.model; json(res, 200, modelState()); }, LOAD_MS);
        return;
      }
      if (runs.some((r) => r.meta.status === 'running')) return json(res, 409, { error: 'cannot unload while a run is active' });
      model.busy = true;
      setTimeout(() => { model.busy = false; model.loaded = []; json(res, 200, modelState()); }, Math.min(LOAD_MS, 1000));
      return;
    }
    return json(res, 404, { error: 'not found' });
  }
  if (parts[0] !== 'runs') return json(res, 404, { error: 'not found' });

  if (parts.length === 1) {
    if (req.method === 'GET') return process.env.FIXTURE_RUNS_ERROR ? json(res, 500, { error: 'could not read the runs folder' }) : json(res, 200, runs.map((r) => ({ ...r.meta, annotationCount: annotationCount(annotDir(r.meta.id)) })));
    if (req.method === 'POST') {
      const b = await readBody(req);
      const task = typeof b.task === 'string' ? b.task.trim() : '';
      if (!task) return json(res, 400, { error: 'task is required' });
      if (runs.some((r) => r.meta.status === 'running')) return json(res, 409, { error: 'a run is already active' });
      let prov = null;
      if (!b.mock && provActive.provider !== 'local') {
        const st = provStatus(provActive.provider);
        if (!st.configured) return json(res, 409, { error: 'No API key for ' + st.label + '. Add one under Providers.' });
        if (!provActive.model) return json(res, 409, { error: 'Choose a ' + st.label + ' model first.' });
        if (!st.acknowledged) {
          if (b.cloudAck !== true) return json(res, 409, { error: 'Confirm first: this run sends your task, the pages the team reads and its notes to ' + st.label + '.', needsAck: true, provider: st.id });
          provAck.add(st.id);
        }
        prov = { provider: st.id, model: provActive.model };
      } else if (!b.mock && LMS && !model.loaded.length) return json(res, 409, { error: 'no model loaded' });
      const D = { quick: [2, 45], standard: [4, 150], overnight: [8, 480] }[b.depth] || [6, 480];
      if (b.context != null && (typeof b.context !== 'string' || b.context.length > 2000)) return json(res, 400, { error: 'context must be a string of at most 2000 characters' });
      if (b.intakeWaitSec != null && !(Number.isFinite(b.intakeWaitSec) && b.intakeWaitSec >= 0 && b.intakeWaitSec <= 600)) return json(res, 400, { error: 'intakeWaitSec must be between 0 and 600' });
      const run = createRun(task, { maxRounds: Number(b.maxRounds) || D[0], maxMinutes: Number(b.maxMinutes) || D[1], mock: !!b.mock, depth: b.depth, focus: focusOf(b.focus), context: (b.context || '').trim(), intakeWaitSec: Number(b.intakeWaitSec) || 0, prov });
      return json(res, 201, run.meta);
    }
  }
  const run = runs.find((r) => r.meta.id === parts[1]);
  if (!run) return json(res, 404, { error: 'run not found' });
  const sub = parts[2];

  if (!sub && req.method === 'GET') return json(res, 200, { ...run.meta, annotationCount: annotationCount(annotDir(run.meta.id)), human: { id: 'human', name: 'You' }, context: run.human?.context, facts: run.human?.facts || [], questions: run.human?.questions || [], inputs: run.human?.inputs || [], waiting: run.human?.waiting || false });
  if (sub === 'human' && req.method === 'POST') {
    const b = await readBody(req);
    const H = run.human;
    const running = run.meta.status === 'running';
    if (b.kind === 'answer' || b.kind === 'skip') {
      const q = H.questions.find((x) => x.id === b.questionId);
      if (!q) return json(res, 404, { error: 'question not found' });
      if (q.status !== 'open') return json(res, 409, { error: 'this question is already ' + q.status });
      if (!running) return json(res, 409, { error: 'the research has finished' });
      if (b.kind === 'answer') {
        if (typeof b.answer !== 'string' || !b.answer.trim() || b.answer.length > 2000) return json(res, 400, { error: 'answer must be 1 to 2000 characters' });
        publish(run, { type: 'human.answered', data: { questionId: q.id, answer: b.answer.trim() } });
      } else publish(run, { type: 'human.skipped', data: { questionId: q.id } });
      if (run.hold && !H.questions.some((x) => x.status === 'open')) releaseHold(run, H.questions.every((x) => x.status === 'skipped') ? 'skipped' : 'answered');
      return json(res, 200, { ok: true });
    }
    if (b.kind === 'continue') {
      if (!running || !run.hold) return json(res, 409, { error: 'the team is not waiting' });
      releaseHold(run, 'skipped');
      return json(res, 200, { ok: true });
    }
    if (b.kind === 'comment') {
      const t = b.target;
      const target = t && t.type === 'note' && typeof t.id === 'string' ? { type: 'note', id: t.id } : t && t.type === 'section' && typeof t.heading === 'string' ? { type: 'section', heading: t.heading } : t && t.type === 'run' ? { type: 'run' } : null;
      if (!target) return json(res, 400, { error: 'target must be a note, a section or the run' });
      if (target.type === 'note' && !run.notes[target.id]) return json(res, 404, { error: 'note not found' });
      const tag = ['weak-source', 'important', 'disagree', 'dig-deeper'].includes(b.tag) ? b.tag : undefined;
      const text = typeof b.text === 'string' ? b.text.trim().slice(0, 2000) : '';
      if (!tag && !text) return json(res, 400, { error: 'a comment needs a tag or some text' });
      const id = 'h' + String(++H.commentSeq).padStart(3, '0');
      publish(run, { type: 'human.commented', data: { id, target, ...(tag ? { tag } : {}), ...(text ? { text } : {}), round: run.meta.round || 1 } });
      return json(res, 201, { id });
    }
    return json(res, 400, { error: 'unknown kind' });
  }
  if (sub === 'continue' && req.method === 'POST') {
    if (run.meta.status === 'running') return json(res, 409, { error: 'the research is still running' });
    if (!process.env.FIXTURE_CONTINUE) return json(res, 501, { error: 'continuing a finished research is not implemented' });
    const next = createRun(run.meta.task, { maxRounds: 2, maxMinutes: 45, mock: true, depth: 'quick', context: run.human.context, intakeWaitSec: 0 });
    return json(res, 201, { id: next.meta.id });
  }
  if (!sub && req.method === 'DELETE') {
    if (run.meta.status === 'running') return json(res, 409, { error: 'cannot delete the active run' });
    runs.splice(runs.indexOf(run), 1);
    try { fs.rmSync(annotDir(run.meta.id), { recursive: true, force: true }); } catch { /* none */ }
    return json(res, 200, { ok: true });
  }
  if (sub === 'annotations' || sub === 'my-notes.md' || sub === 'report-with-notes.md') {
    const dir = annotDir(run.meta.id);
    const info = { id: run.meta.id, title: run.meta.title ?? null, task: run.meta.task, startedAt: run.meta.startedAt };
    if (sub === 'annotations' && req.method === 'GET') return json(res, 200, { ...readDoc(dir).doc, damaged: readDoc(dir).damaged });
    if (sub === 'annotations' && req.method === 'PUT') {
      if (process.env.FIXTURE_ANNOT_FAIL) return json(res, 500, { error: 'could not save the notes (fixture: FIXTURE_ANNOT_FAIL)' });
      const b = await readBody(req);
      try { return json(res, 200, { ...saveDoc(dir, b, info, run.report), damaged: false }); }
      catch (e) { if (e instanceof AnnotationError) return json(res, e.status, { error: e.message, ...(e.current ? { current: e.current } : {}) }); throw e; }
    }
    if (sub !== 'annotations' && req.method === 'GET') {
      const { doc } = readDoc(dir);
      const text = sub === 'my-notes.md' ? buildNotesMd(info, run.report, doc) : buildReportWithNotes(run.report, doc);
      const hd = { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' };
      if (url.searchParams.get('download') === '1') hd['content-disposition'] = `attachment; filename="${run.meta.id}${sub === 'my-notes.md' ? '-my-notes' : '-with-notes'}.md"`;
      res.writeHead(200, hd);
      return res.end(text);
    }
    return json(res, 405, { error: 'method not allowed' });
  }
  if (sub === 'stop' && req.method === 'POST') { stopRun(run); return json(res, 200, run.meta); }
  if (sub === 'events') {
    const since = Number(url.searchParams.get('since')) || 0;
    return json(res, 200, run.events.filter((e) => e.seq > since));
  }
  if (sub === 'stream') {
    const hdr = Number(req.headers['last-event-id']);
    const q = url.searchParams.get('since');
    const since = q != null ? Number(q) || 0 : Number.isFinite(hdr) ? hdr : 0;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(': hello\n\n');
    for (const e of run.events) if (e.seq > since) res.write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
    run.subs.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); run.subs.delete(res); });
    return;
  }
  if (sub === 'notes') {
    if (parts[3]) {
      const n = run.notes[parts[3]];
      return n ? json(res, 200, n) : json(res, 404, { error: 'note not found' });
    }
    return json(res, 200, noteList(run));
  }
  if (sub === 'report') {
    const h = { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' };
    if (url.searchParams.get('download')) h['content-disposition'] = `attachment; filename="${run.meta.id}.md"`;
    res.writeHead(200, h);
    return res.end(run.report);
  }
  return json(res, 404, { error: 'not found' });
});

// a finished run from "an hour ago" so the picker and the instant-replay path are exercised
createRun('Earlier run: how do local LLM agents compare to cloud agents?', { maxRounds: 6, maxMinutes: 480, mock: true, instant: true, instantBase: Date.now() - 3600_000, context: 'We are a studio of 12 people in Prague. Our budget is around 5,000 euros a year. We already pay for a hosted assistant' });

// ---- seeded finished runs for the library ----
function synth(id, startedAgo, durMin, o) {
  const start = Date.now() - startedAgo;
  const end = start + durMin * 60000;
  const meta = {
    id, task: o.task, title: o.title ?? null, status: 'finished', reason: o.reason, startedAt: new Date(start).toISOString(), finishedAt: new Date(end).toISOString(),
    maxRounds: o.maxRounds, maxMinutes: o.maxMinutes, mock: false, model: o.model || 'qwen3.6-35b-a3b', round: o.round, lastScore: o.score ?? null, eventCount: 6,
    depth: o.depth, noteCount: o.noteCount, usableNoteCount: o.usable, pagesRead: o.pages, reportChars: o.report ? o.report.length : 0,
  };
  const notes = {};
  if (o.report) for (const n of NOTES) notes[n.noteId] = { ...n };
  const events = [];
  const ev = (type, data, agent, at) => events.push({ seq: events.length + 1, ts: new Date(at).toISOString(), runId: id, type, ...(agent ? { agent } : {}), data });
  ev('run.started', { task: o.task, maxRounds: o.maxRounds, maxMinutes: o.maxMinutes, mock: false, model: meta.model, agents: AGENTS }, null, start);
  ev('round.started', { round: 1, questions: ['What is the current state of the art?'] }, null, start + 1000);
  ev('agent.said', { text: 'Starting with the main sources.', to: 'all' }, 'scout-a', start + 5000);
  if (o.reason === 'error') ev('tool.result', { tool: 'web_search', ok: false, summary: 'LLM server went away' }, 'scout-a', end - 5000);
  ev('run.finished', { reason: o.reason, ...(o.message ? { message: o.message } : {}) }, null, end);
  runs.push({ meta, events, notes, report: o.report || '', subs: new Set(), timer: null, script: [], idx: 0 });
}
const H = 3600_000;
synth('20261207-182620-75bd', 20 * H, 155, { task: 'Which local LLM agents work for a small branding studio, what do they cost, and what can go wrong? Cover 2025 to 2026 and end with a recommendation.', title: 'Local LLM agents for small studios: what works in 2026', reason: 'done', depth: 'standard', maxRounds: 4, maxMinutes: 150, round: 4, score: 8, noteCount: 47, usable: 38, pages: 81, report: LONG_REPORT });
synth('20261207-094501-a1c3', 30 * H, 47, { task: 'How do design studios price AI-assisted retainers?', title: 'Pricing models for AI-assisted design retainers', reason: 'done', depth: 'quick', maxRounds: 2, maxMinutes: 45, round: 2, score: 7, noteCount: 21, usable: 15, pages: 34, report: SHORT_REPORT });
synth('20261205-221000-c7d9', 70 * H, 460, { task: 'How do EU rules on AI-generated content affect creative agencies that deliver work to clients in several countries, and what do they have to disclose?', title: 'EU rules on AI-generated content for agencies', reason: 'max_rounds', depth: 'overnight', maxRounds: 8, maxMinutes: 480, round: 8, score: 6, noteCount: 96, usable: 71, pages: 212, report: SHORT_REPORT.replace('Pricing models for AI-assisted design retainers', 'EU rules on AI-generated content for agencies') });
synth('20261204-150000-e2f1', 96 * H, 22, { task: 'Self-hosted search engines for research agents: SearXNG compared with alternatives', title: null, reason: 'stopped', message: 'stopped by user', depth: 'quick', maxRounds: 2, maxMinutes: 45, round: 1, score: null, noteCount: 9, usable: 6, pages: 14, report: SHORT_REPORT.replace('Pricing models for AI-assisted design retainers', 'Self-hosted search engines for research agents') });
synth('20261203-101500-9b8a', 120 * H, 6, { task: 'Compare the energy use of local and hosted language models', reason: 'error', message: 'The model server stopped answering after 3 retries.', depth: 'standard', maxRounds: 4, maxMinutes: 150, round: 1, score: null, noteCount: 2, usable: 0, pages: 3, report: '' });
runs.sort((a, b) => Date.parse(b.meta.startedAt) - Date.parse(a.meta.startedAt));

if (process.env.FIXTURE_ACTIVE) {
  createRun('How should a small agency adopt research agents over the next year? Cover tools, costs, risks and a first project.', { maxRounds: 5, maxMinutes: 150, mock: false, depth: 'standard' });
}

server.listen(PORT, HOST, () => console.log(`woa dev fixture on http://${HOST}:${PORT}  (step ${STEP_MS} ms)`));
