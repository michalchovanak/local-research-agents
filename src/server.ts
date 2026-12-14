// HTTP API + SSE + static files. Binds to 127.0.0.1 only.

import http from 'node:http';
import { parallelism } from './engine/parallel.ts';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { probeModels, llmUrl } from './engine/llm.ts';
import { LmsError, getModelState, loadModel, noModelMessage, unloadModels, unloadOurModels } from './engine/lms.ts';
import { localServer, localServerManaged, noControlMessage } from './engine/local-server.ts';
import { resumeRun, startRun } from './engine/run.ts';
import { parseFocus } from './engine/lenses.ts';
import { RunAbort } from './engine/abort.ts';
import { parseFormat } from './engine/format.ts';
import { DocsError, checkDocsDir } from './engine/docs.ts';
import { MAX_QUEUE, QUEUE_ID_RE, QueueError, enqueue, headOfQueue, holdHead, listQueue, removeQueued } from './engine/queue.ts';
import type { RunParams } from './engine/queue.ts';
import type { Run } from './engine/types.ts';
import { KeyChangeError, PROVIDER_IDS, ProviderError, acknowledge, getActive, isCloud, isProviderId, listModels, providerStatus, readSettings, removeKey, saveKey, scrub, setActive } from './engine/providers.ts';
import type { ProviderId } from './engine/providers.ts';
import { HumanError, applyHumanBody, commentOnFinished } from './engine/humanflow.ts';
import { MAX_CONTEXT_CHARS, MAX_INTAKE_WAIT_SEC, intakeWaitDefault, parseHumanBody } from './engine/human.ts';
import { DEPTH_PRESETS } from './engine/types.ts';
import type { DepthPreset } from './engine/types.ts';
import { configPath, loadConfigFile } from './engine/config.ts';
import { SettingsError, defaultCtx, readSettings as readConfigSettings, syncEnv, writeSettings as writeConfigSettings } from './engine/settings.ts';
import { detectHardware, hardwareLine } from './engine/hardware.ts';
import { CATALOG } from './engine/model-catalog.ts';
import { installedFit, recommend } from './engine/recommend.ts';
import { DownloadError, cancelDownload, downloadActive, downloadStatus, resetDownload, startDownload } from './engine/download.ts';
import { chosenEngine, isManaged, servicesSnapshot, startServices, stopServices } from './engine/services.ts';
import { BraveKeyError, braveStatus, removeBraveKey, saveBraveKey } from './engine/brave.ts';
import { fallbackEnabled, searchOrder } from './engine/tools.ts';
import {
  activeRun,
  deleteRun,
  getHandle,
  getRun,
  humanOf,
  listNotes,
  listRuns,
  readEvents,
  readNote,
  readReport,
  recoverRuns,
  onRunFinished,
  reopenRun,
  subscribe,
  webRoot,
  NOTE_ID_RE,
  runPath,
} from './engine/store.ts';
import { AnnotationError, annotationCount, buildNotesMd, buildReportWithNotes, notesFile, readDoc, saveDoc } from './engine/annotations.ts';
import { writeFileSync } from 'node:fs';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}
const fail = (res: http.ServerResponse, status: number, error: string) => sendJson(res, status, { error });

function plain(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function readBody(req: http.IncomingMessage, limit = 1_000_000): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** File-name slug of a report title: lower-case ascii words joined by hyphens, at most 60 characters; empty when nothing is left. */
export function slugOf(title: string | null | undefined): string {
  return String(title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function clampNum(v: unknown, def: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

async function serveStatic(pathname: string, res: http.ServerResponse): Promise<void> {
  const root = webRoot();
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return plain(res, 400, 'bad request');
  }
  if (rel.includes('\0')) return plain(res, 400, 'bad request');
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = resolve(root, '.' + rel);
  if (file !== root && !file.startsWith(root + sep)) return plain(res, 404, 'not found');
  try {
    let target = file;
    let st = await stat(target);
    if (st.isDirectory()) {
      target = join(target, 'index.html');
      st = await stat(target);
    }
    if (!st.isFile()) throw new Error('not a file');
    const data = await readFile(target);
    res.writeHead(200, {
      'content-type': TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    if (rel === '/index.html') return plain(res, 200, 'Local Research Agents server is running. The web client (web/index.html) is not there yet.');
    plain(res, 404, 'not found');
  }
}

function openStream(req: http.IncomingMessage, res: http.ServerResponse, runId: string, since: number): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write(': connected\n\n');
  let last = since;
  const send = (ev: { seq: number }) => {
    if (ev.seq <= last) return;
    last = ev.seq;
    res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  // replay and subscribe in the same tick: nothing can be appended in between
  for (const ev of readEvents(runId, since)) send(ev);
  const unsub = subscribe(runId, send);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  ping.unref();
  const cleanup = () => {
    clearInterval(ping);
    unsub();
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
}

/** Checks before a run sends the research to a cloud provider: a key, a model, and the user's one-time confirmation. */
async function cloudStart(provider: ProviderId, model: string | null, ack: boolean): Promise<{ status: number; error?: Record<string, unknown> }> {
  const st = await providerStatus(provider);
  if (!st.configured) return { status: 409, error: { error: `No API key for ${st.label}. Add one under Providers.` } };
  if (!model) return { status: 409, error: { error: `Choose a ${st.label} model first.` } };
  if (!st.acknowledged) {
    if (!ack) return { status: 409, error: { error: `Confirm first: this run sends your task, the pages the team reads and its notes to ${st.label}.`, needsAck: true, provider } };
    acknowledge(provider);
  }
  return { status: 200 };
}

function localHost(req: http.IncomingMessage): boolean {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL('http://' + (req.headers.host ?? '')).hostname);
  } catch {
    return false;
  }
}

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@/+-]{0,199}$/;

/** /api/providers/... Every route here, reads included, refuses a foreign Origin (they reveal which keys exist). Keys are never in a response. */
async function handleProviders(req: http.IncomingMessage, res: http.ServerResponse, parts: string[], method: string): Promise<void> {
  if (!sameOrigin(req) || !localHost(req)) return fail(res, 403, 'cross-origin request refused');
  try {
    if (parts.length === 0) {
      if (method !== 'GET') return fail(res, 405, 'method not allowed');
      const [list, act] = [await Promise.all(PROVIDER_IDS.map((id) => providerStatus(id))), getActive()];
      return sendJson(res, 200, { active: act, providers: list });
    }
    if (parts.length === 1 && parts[0] === 'active') {
      if (method !== 'POST') return fail(res, 405, 'method not allowed');
      const body = await jsonBody(req, res, 10_000);
      if (!body) return;
      if (!isProviderId(body.provider)) return fail(res, 400, 'provider must be one of: ' + PROVIDER_IDS.join(', '));
      if (activeRun()) return fail(res, 409, 'a run is active; wait for it to finish before changing the provider');
      let model: string | null = null;
      if (body.provider !== 'local') {
        const st = await providerStatus(body.provider);
        if (!st.configured) return fail(res, 409, `No API key for ${st.label}. Add one first.`);
        if (typeof body.model !== 'string' || !MODEL_ID_RE.test(body.model.trim())) return fail(res, 400, 'model must be a model id from the provider list');
        model = body.model.trim();
      }
      setActive(body.provider, model);
      return sendJson(res, 200, { active: getActive() });
    }
    const id = parts[0];
    if (!isProviderId(id)) return fail(res, 404, 'unknown provider');
    if (parts.length === 2 && parts[1] === 'key') {
      if (method === 'PUT') {
        const body = await jsonBody(req, res, 4_000);
        if (!body) return;
        await saveKey(id, body.key);
        return sendJson(res, 200, await providerStatus(id));
      }
      if (method === 'DELETE') {
        await removeKey(id);
        return sendJson(res, 200, { ...(await providerStatus(id)), active: getActive() });
      }
      return fail(res, 405, 'method not allowed');
    }
    if (parts.length === 2 && parts[1] === 'models') {
      if (method !== 'GET') return fail(res, 405, 'method not allowed');
      if (id === 'local') return fail(res, 400, 'the local models are listed by /api/model');
      const r = await listModels(id);
      return sendJson(res, 200, { provider: id, models: r.models, cached: r.cached });
    }
    return fail(res, 404, 'not found');
  } catch (e) {
    if (e instanceof KeyChangeError) return fail(res, e.status, e.message);
    if (e instanceof ProviderError) return fail(res, e.status === 409 ? 409 : 502, scrub(e.message));
    console.error('provider request failed:', scrub(e instanceof Error ? e.message : String(e)));
    return fail(res, 500, 'internal error');
  }
}

/** /api/search: which engines a search goes through, and the Brave Search key (write-only, like the cloud keys). */
async function handleSearch(req: http.IncomingMessage, res: http.ServerResponse, parts: string[], method: string): Promise<void> {
  if (!sameOrigin(req) || !localHost(req)) return fail(res, 403, 'cross-origin request refused');
  const state = async () => ({ chosen: chosenEngine(), order: await searchOrder(), fallback: fallbackEnabled(), brave: await braveStatus() });
  try {
    if (parts.length === 0) {
      if (method !== 'GET') return fail(res, 405, 'method not allowed');
      return sendJson(res, 200, await state());
    }
    if (parts.length === 2 && parts[0] === 'brave' && parts[1] === 'key') {
      if (method === 'PUT') {
        const body = await jsonBody(req, res, 4_000);
        if (!body) return;
        await saveBraveKey(body.key);
        return sendJson(res, 200, await state());
      }
      if (method === 'DELETE') {
        await removeBraveKey();
        return sendJson(res, 200, await state());
      }
      return fail(res, 405, 'method not allowed');
    }
    return fail(res, 404, 'not found');
  } catch (e) {
    if (e instanceof BraveKeyError) return fail(res, e.status, e.message);
    console.error('search request failed:', e instanceof Error ? e.message : e);
    return fail(res, 500, 'internal error');
  }
}

/** The settings file is read at start-up and at the start of each run when the app manages the server or LRA_CONFIG names it. */
const settingsFileRead = (): boolean => isManaged() || !!process.env.LRA_CONFIG;
const syncSettings = (): void => { if (settingsFileRead()) syncEnv(defaultCtx()); };

/** /api/settings: GET reads, PUT writes (whitelisted keys, every value validated; refused while a run is active). Same-origin like /api/providers. */
async function handleSettings(req: http.IncomingMessage, res: http.ServerResponse, method: string): Promise<void> {
  if (!sameOrigin(req) || !localHost(req)) return fail(res, 403, 'cross-origin request refused');
  const answer = (snap: ReturnType<typeof readConfigSettings>) => sendJson(res, 200, { ...snap, runActive: !!activeRun() });
  if (method === 'GET') {
    syncSettings();
    return answer(readConfigSettings(defaultCtx(), settingsFileRead()));
  }
  if (method !== 'PUT') return fail(res, 405, 'method not allowed');
  const body = await jsonBody(req, res, 10_000);
  if (!body) return;
  if (activeRun()) return fail(res, 409, 'a run is active; wait for it to finish before changing settings');
  try {
    const r = writeConfigSettings(body.settings, defaultCtx(), settingsFileRead());
    return answer(r.snapshot);
  } catch (e) {
    if (e instanceof SettingsError) return fail(res, e.status, e.message);
    console.error('settings request failed:', e instanceof Error ? e.message : e);
    return fail(res, 500, 'internal error');
  }
}

async function jsonBody(req: http.IncomingMessage, res: http.ServerResponse, limit: number): Promise<Record<string, unknown> | null> {
  try {
    const text = await readBody(req, limit);
    const parsed = text.trim() ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    fail(res, 400, 'request body must be a JSON object');
    return null;
  }
}

/** Validates the body of POST /api/runs into what a run is started with. */
function parseRunBody(body: Record<string, unknown>): { ok: true; params: RunParams } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  const task = typeof body.task === 'string' ? body.task.trim() : '';
  if (!task) return bad('task must be a non-empty string');
  let depth: DepthPreset | null = null;
  if (body.depth !== undefined && body.depth !== null) {
    if (typeof body.depth !== 'string' || !Object.hasOwn(DEPTH_PRESETS, body.depth)) return bad('depth must be "quick", "standard" or "overnight"');
    depth = body.depth as DepthPreset;
  }
  const preset = depth ? DEPTH_PRESETS[depth] : { maxRounds: 6, maxMinutes: 480 };
  let context: string | null = null;
  if (body.context !== undefined && body.context !== null) {
    if (typeof body.context !== 'string') return bad('context must be a string');
    if (body.context.length > MAX_CONTEXT_CHARS) return bad(`context must be at most ${MAX_CONTEXT_CHARS} characters`);
    context = body.context.trim() || null;
  }
  const parsedFocus = parseFocus(body.focus);
  if (!parsedFocus.ok) return bad(parsedFocus.error);
  const parsedFormat = parseFormat(body.format);
  if (!parsedFormat.ok) return bad(parsedFormat.error);
  let intakeWaitSec = intakeWaitDefault(depth);
  if (body.intakeWaitSec !== undefined && body.intakeWaitSec !== null) {
    const w = typeof body.intakeWaitSec === 'number' ? body.intakeWaitSec : typeof body.intakeWaitSec === 'string' && body.intakeWaitSec.trim() ? Number(body.intakeWaitSec) : NaN;
    if (!Number.isFinite(w) || w < 0 || w > MAX_INTAKE_WAIT_SEC) return bad(`intakeWaitSec must be a number from 0 to ${MAX_INTAKE_WAIT_SEC}`);
    intakeWaitSec = w;
  }
  let docsDir: string | null = null;
  if (body.docsDir !== undefined && body.docsDir !== null && body.docsDir !== '') {
    try {
      docsDir = checkDocsDir(body.docsDir);
    } catch (e) {
      return bad(e instanceof DocsError ? e.message : 'docsDir cannot be read');
    }
  }
  return {
    ok: true,
    params: {
      docsDir,
      task: task.slice(0, 4000),
      maxRounds: Math.round(clampNum(body.maxRounds, preset.maxRounds, 1, 50)),
      maxMinutes: clampNum(body.maxMinutes, preset.maxMinutes, 0.01, 10080),
      mock: body.mock === true,
      depth,
      context,
      intakeWaitSec,
      focus: parsedFocus.focus,
      format: parsedFormat.format,
    },
  };
}

/** Starts a run now, on the model or provider that is active: the checks of POST /api/runs, shared with the queue. */
async function launchRun(params: RunParams, cloudAck: boolean): Promise<{ run: Run } | { status: number; error: Record<string, unknown> }> {
  const mock = params.mock || process.env.LRA_MOCK === '1';
  let model = '';
  let provider: ProviderId = 'local';
  if (!mock) {
    const act = getActive();
    if (act.provider !== 'local') {
      const c = await cloudStart(act.provider, act.model, cloudAck);
      if (c.error) return { status: c.status, error: c.error };
      provider = act.provider;
      model = act.model as string;
    } else {
      const ms = await getModelState();
      const why = noModelMessage(ms);
      if (why) return { status: 409, error: { error: why } };
      model = ms.selected as string;
    }
    if (activeRun()) return { status: 409, error: { error: 'a run is already active' } };
  }
  syncSettings();
  return { run: startRun({ model, provider, ...params }).run };
}

// ---- the queue: the next run starts when one finishes ----

let pumpTimer: NodeJS.Timeout | null = null;
const QUEUE_RETRY_MS = 60_000;

function schedulePump(ms: number): void {
  if (pumpTimer) clearTimeout(pumpTimer);
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    void pumpQueue();
  }, ms);
  pumpTimer.unref?.();
}

/**
 * Starts the first run of the queue if nothing is working. A run from the queue does not wait for answers at its start
 * (nobody may be there); it records its assumptions, as a run does when nobody answers. When it cannot start (no model
 * loaded, ...) the reason is kept on the item and it is tried again every minute.
 */
export async function pumpQueue(): Promise<void> {
  if (shuttingDown || activeRun()) return;
  const head = headOfQueue();
  if (!head) return;
  try {
    const out = await launchRun({ ...head.params, intakeWaitSec: 0 }, head.cloudAck === true);
    if ('error' in out) {
      if (!activeRun()) holdHead(head.id, String(out.error.error ?? 'could not start'));
      schedulePump(QUEUE_RETRY_MS);
      return;
    }
    removeQueued(head.id);
    console.log(`queue: started ${out.run.id}`);
  } catch (e) {
    holdHead(head.id, e instanceof Error ? e.message : String(e));
    schedulePump(QUEUE_RETRY_MS);
  }
}

onRunFinished(() => {
  if (!shuttingDown && headOfQueue()) schedulePump(1500);
});

async function handleQueue(req: http.IncomingMessage, res: http.ServerResponse, parts: string[], method: string): Promise<void> {
  if (parts.length === 0 && method === 'GET') return sendJson(res, 200, { items: listQueue(), active: !!activeRun(), max: MAX_QUEUE });
  if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
  if (parts.length === 1 && parts[0] === 'start' && method === 'POST') {
    if (activeRun()) return fail(res, 409, 'a run is already active');
    if (!headOfQueue()) return fail(res, 409, 'the queue is empty');
    await pumpQueue();
    const head = headOfQueue();
    return sendJson(res, 200, { items: listQueue(), active: !!activeRun(), max: MAX_QUEUE, ...(head?.hold && !activeRun() ? { hold: head.hold } : {}) });
  }
  if (parts.length === 1 && method === 'DELETE') {
    if (!QUEUE_ID_RE.test(parts[0]) || !removeQueued(parts[0])) return fail(res, 404, 'not in the queue');
    return sendJson(res, 200, { items: listQueue(), active: !!activeRun(), max: MAX_QUEUE });
  }
  return fail(res, parts.length <= 1 ? 405 : 404, parts.length <= 1 ? 'method not allowed' : 'not found');
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"
  const method = req.method ?? 'GET';

  if (parts.length === 1 && parts[0] === 'config') {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    const act = getActive();
    if (act.provider !== 'local') {
      // a cloud provider is active: nothing is asked of LM Studio
      return sendJson(res, 200, { llmUrl: llmUrl(), localServer: localServer(), model: act.model, provider: act.provider, search: (await searchOrder())[0], mockForced: process.env.LRA_MOCK === '1', llmReachable: null, parallel: parallelism() });
    }
    const [probe, ms, order] = await Promise.all([probeModels(2000), getModelState(), searchOrder()]);
    return sendJson(res, 200, {
      llmUrl: llmUrl(),
      localServer: localServer(),
      model: ms.selected,
      provider: 'local',
      search: order[0],
      mockForced: process.env.LRA_MOCK === '1',
      llmReachable: probe.reachable,
      parallel: parallelism(),
    });
  }

  if (parts.length === 1 && parts[0] === 'services') {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    const snap = servicesSnapshot();
    snap.search.provider = (await searchOrder())[0]; // what a search is sent to first, a Brave key included
    return sendJson(res, 200, { ...snap, shuttingDown, runActive: !!activeRun() });
  }

  if (parts[0] === 'search') return handleSearch(req, res, parts.slice(1), method);
  if (parts[0] === 'queue') return handleQueue(req, res, parts.slice(1), method);

  if (parts.length === 1 && parts[0] === 'shutdown') {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    if (!isManaged()) return fail(res, 409, 'the server was not started in managed mode (LRA_MANAGED=1)');
    void shutdown();
    return sendJson(res, 202, { ok: true, stopping: true });
  }

  if (parts.length === 1 && parts[0] === 'hardware') {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    const [hw, ms] = await Promise.all([detectHardware(), getModelState()]);
    const installed = ms.available.map((a) => ({ key: a.key, sizeBytes: a.sizeBytes }));
    const fits: Record<string, string> = {};
    for (const a of ms.available) {
      const f = installedFit(hw, a.sizeBytes);
      if (f) fits[a.key] = f;
    }
    return sendJson(res, 200, {
      hardware: hw,
      line: hardwareLine(hw),
      recommendation: recommend(hw, CATALOG, installed),
      installedFit: fits,
      download: downloadStatus(),
      runActive: !!activeRun(),
    });
  }

  if (parts[0] === 'models' && parts[1] === 'download' && parts.length <= 3) {
    const sub = parts[2];
    if (parts.length === 2 && method === 'GET') return sendJson(res, 200, downloadStatus());
    if (method !== 'POST' || (sub !== undefined && sub !== 'cancel')) return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    try {
      if (sub === 'cancel') return sendJson(res, 200, cancelDownload());
      if (!localServerManaged()) return fail(res, 409, noControlMessage(localServer()));
      if (activeRun()) return fail(res, 409, 'a run is active; wait for it to finish before downloading a model');
      const body = await jsonBody(req, res, 10_000);
      if (!body) return;
      return sendJson(res, 202, startDownload(body.id));
    } catch (e) {
      if (e instanceof DownloadError) return fail(res, e.status, e.message);
      throw e;
    }
  }

  if (parts[0] === 'model' && parts.length <= 2) {
    try {
      if (parts.length === 1) {
        if (method !== 'GET') return fail(res, 405, 'method not allowed');
        return sendJson(res, 200, await getModelState());
      }
      if (method !== 'POST') return fail(res, 405, 'method not allowed');
      if (parts[1] === 'load' || parts[1] === 'unload') {
        if (!localServerManaged()) return fail(res, 409, noControlMessage(localServer()));
      }
      if (parts[1] === 'load') {
        const body = await jsonBody(req, res);
        if (!body) return;
        if (activeRun()) return fail(res, 409, 'a run is active; stop it before loading another model');
        return sendJson(res, 200, await loadModel(body.model, body.contextLength));
      }
      if (parts[1] === 'unload') {
        if (activeRun()) return fail(res, 409, 'a run is active; stop it before unloading the model');
        return sendJson(res, 200, await unloadModels());
      }
      return fail(res, 404, 'not found');
    } catch (e) {
      if (e instanceof LmsError) return fail(res, e.status, e.message);
      console.error('model control failed:', e);
      return fail(res, 502, 'the model control request failed');
    }
  }

  if (parts[0] === 'providers') return handleProviders(req, res, parts.slice(1), method);
  if (parts.length === 1 && parts[0] === 'settings') return handleSettings(req, res, method);

  if (parts[0] !== 'runs') return fail(res, 404, 'not found');

  if (parts.length === 1) {
    if (method === 'GET') return sendJson(res, 200, listRuns());
    if (method === 'POST') {
      let body: Record<string, unknown>;
      try {
        const text = await readBody(req);
        const parsed = text.trim() ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        body = parsed as Record<string, unknown>;
      } catch {
        return fail(res, 400, 'request body must be a JSON object');
      }
      const parsed = parseRunBody(body);
      if (!parsed.ok) return fail(res, 400, parsed.error);
      const ack = body.cloudAck === true;
      // a run that reads a folder of this computer is started only from this app's own page
      if (parsed.params.docsDir && !sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
      if (body.queue === true && (activeRun() || listQueue().length)) {
        // a run is working (or others wait already): this one waits its turn
        if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
        try {
          const q = enqueue(parsed.params, ack);
          if (!activeRun()) schedulePump(50);
          return sendJson(res, 202, { queued: q.item, position: q.position });
        } catch (e) {
          if (e instanceof QueueError) return fail(res, e.status, e.message);
          throw e;
        }
      }
      if (activeRun()) return fail(res, 409, 'a run is already active');
      const out = await launchRun(parsed.params, ack);
      if ('error' in out) return sendJson(res, out.status, out.error);
      return sendJson(res, 201, out.run);
    }
    return fail(res, 405, 'method not allowed');
  }

  const id = parts[1];
  if (method === 'DELETE' && parts.length === 2) {
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    let rawId = id;
    try {
      rawId = decodeURIComponent(id);
    } catch {
      return fail(res, 400, 'invalid run id');
    }
    const r = deleteRun(rawId);
    if (r === 'invalid') return fail(res, 400, 'invalid run id');
    if (r === 'not_found') return fail(res, 404, 'run not found');
    if (r === 'active') return fail(res, 409, 'run is active; stop it first');
    return sendJson(res, 200, { ok: true, id: rawId });
  }
  const run = getRun(id);
  if (!run) return fail(res, 404, 'run not found');

  if (parts.length === 2) {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    // the human state is always the replay of the event log (the log is the source of truth)
    return sendJson(res, 200, { ...run, annotationCount: annotationCount(runPath(id)), ...humanOf(id).api(run.context ?? null) });
  }

  const sub = parts[2];
  // the reader's own highlights and notes: allowed on any run that has a report folder, also while it is still running
  // (they simply find their place again when the report changes)
  if (sub === 'annotations' && parts.length === 3) {
    const dir = runPath(id);
    const info = { id, title: run.title ?? null, task: run.task, startedAt: run.startedAt };
    if (method === 'GET') {
      const { doc, damaged } = readDoc(dir);
      return sendJson(res, 200, { ...doc, damaged });
    }
    if (method !== 'PUT') return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    const body = await jsonBody(req, res, 8_000_000);
    if (!body) return;
    try {
      const doc = saveDoc(dir, body, info, readReport(id));
      return sendJson(res, 200, { ...doc, damaged: false });
    } catch (e) {
      if (e instanceof AnnotationError) return sendJson(res, e.status, { error: e.message, ...(e.current ? { current: e.current } : {}) });
      console.error('saving annotations failed:', e instanceof Error ? e.message : e);
      return fail(res, 500, 'could not save the notes');
    }
  }
  if ((sub === 'my-notes.md' || sub === 'report-with-notes.md') && parts.length === 3) {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    const dir = runPath(id);
    const { doc } = readDoc(dir);
    const report = readReport(id);
    const info = { id, title: run.title ?? null, task: run.task, startedAt: run.startedAt };
    let text: string;
    try {
      text = sub === 'my-notes.md' ? buildNotesMd(info, report, doc) : buildReportWithNotes(report, doc);
    } catch (e) {
      console.error('building the notes file failed:', e instanceof Error ? e.message : e);
      return fail(res, 500, 'could not build the file');
    }
    if (sub === 'my-notes.md' && doc.rev > 0) {
      try { writeFileSync(notesFile(dir), text); } catch { /* the download still works */ }
    }
    const headers: Record<string, string> = { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' };
    if (url.searchParams.get('download') === '1') headers['content-disposition'] = `attachment; filename="${slugOf(run.title) || id}${sub === 'my-notes.md' ? '-my-notes' : '-with-notes'}.md"`;
    res.writeHead(200, headers);
    return void res.end(text);
  }
  if (sub === 'stop' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    const live = getHandle(id);
    if (live) live.requestStop();
    else if (run.status === 'paused') reopenRun(id)?.finish('stopped', 'Stopped while it was paused'); // what it has so far stays as its result
    return sendJson(res, 200, getRun(id));
  }
  if (sub === 'pause' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    const live = getHandle(id);
    if (!live || live.run.status !== 'running') return fail(res, 409, run.status === 'paused' ? 'the run is already paused' : 'the run is not active');
    live.requestPause('user');
    void freeModelWhenPaused(id);
    return sendJson(res, 202, { ...live.run, pausing: true });
  }
  if (sub === 'resume' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    if (run.status !== 'paused') return fail(res, 409, getHandle(id)?.pauseRequested ? 'the run is still finishing its current step; try again in a moment' : 'the run is not paused');
    if (activeRun()) return fail(res, 409, 'a run is already active');
    let b: Record<string, unknown> = {};
    try {
      const text = await readBody(req, 10_000);
      const parsed = text.trim() ? JSON.parse(text) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) b = parsed as Record<string, unknown>;
    } catch {
      return fail(res, 400, 'request body must be a JSON object');
    }
    let model: string | undefined;
    if (!run.mock) {
      if (isCloud(run.provider)) {
        const c = await cloudStart(run.provider as ProviderId, run.model, b.cloudAck === true);
        if (c.error) return sendJson(res, c.status, c.error);
      } else {
        // the model this session unloaded when the run was paused is loaded again
        let ms = await getModelState();
        if (noModelMessage(ms) && localServerManaged() && freedForPause.get(id)) {
          try {
            ms = await loadModel(freedForPause.get(id), undefined);
          } catch (e) {
            if (e instanceof LmsError) return fail(res, e.status, e.message);
            throw e;
          }
        }
        const why = noModelMessage(ms);
        if (why) return fail(res, 409, why);
        model = ms.selected as string;
      }
      if (activeRun()) return fail(res, 409, 'a run is already active');
    }
    freedForPause.delete(id);
    syncSettings();
    const h = resumeRun(id, { model });
    if (!h) return fail(res, 409, 'the run is not paused');
    return sendJson(res, 200, h.run);
  }
  if (sub === 'human' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    let raw: unknown;
    try {
      const text = await readBody(req, 20_000);
      raw = text.trim() ? JSON.parse(text) : {};
    } catch {
      return fail(res, 400, 'request body must be a JSON object');
    }
    const body = parseHumanBody(raw);
    if (typeof body === 'string') return fail(res, 400, body);
    try {
      const h = getHandle(id);
      if (h && h.run.status === 'running') {
        const r = applyHumanBody(h, body, true);
        return sendJson(res, 'seq' in r ? 201 : 200, r);
      }
      if (body.kind !== 'comment') return fail(res, 409, 'the run is finished; only comments are accepted');
      return sendJson(res, 201, commentOnFinished(id, body));
    } catch (e) {
      if (e instanceof HumanError) return fail(res, e.status, e.message);
      throw e;
    }
  }
  if (sub === 'continue' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    if (run.status !== 'finished') return fail(res, 409, 'the run is still active');
    if (activeRun()) return fail(res, 409, 'a run is already active');
    let b: Record<string, unknown> = {};
    try {
      const text = await readBody(req, 10_000);
      const parsed = text.trim() ? JSON.parse(text) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      b = parsed as Record<string, unknown>;
    } catch {
      return fail(res, 400, 'request body must be a JSON object');
    }
    let depth: DepthPreset | null = run.depth ?? null;
    if (b.depth !== undefined && b.depth !== null) {
      if (typeof b.depth !== 'string' || !Object.hasOwn(DEPTH_PRESETS, b.depth)) return fail(res, 400, 'depth must be "quick", "standard" or "overnight"');
      depth = b.depth as DepthPreset;
    }
    const preset = b.depth !== undefined && b.depth !== null ? DEPTH_PRESETS[depth!] : { maxRounds: run.maxRounds, maxMinutes: run.maxMinutes };
    const mock = run.mock || b.mock === true || process.env.LRA_MOCK === '1';
    let model = '';
    let provider: ProviderId = 'local';
    if (!mock) {
      if (isCloud(run.provider)) {
        // a continuation keeps the provider and model of the run it continues
        const c = await cloudStart(run.provider as ProviderId, run.model, b.cloudAck === true);
        if (c.error) return sendJson(res, c.status, c.error);
        provider = run.provider as ProviderId;
        model = run.model;
      } else {
        const ms = await getModelState();
        const why = noModelMessage(ms);
        if (why) return fail(res, 409, why);
        model = ms.selected as string;
      }
      if (activeRun()) return fail(res, 409, 'a run is already active');
    }
    syncSettings();
    const h = startRun({
      model,
      provider,
      task: run.task,
      maxRounds: Math.round(clampNum(b.maxRounds, preset.maxRounds, 1, 50)),
      maxMinutes: clampNum(b.maxMinutes, preset.maxMinutes, 0.01, 10080),
      mock,
      depth,
      context: run.context ?? null,
      focus: run.focus ?? null,
      format: run.format ?? null,
      docsDir: run.docsDir ?? null,
      intakeWaitSec: clampNum(b.intakeWaitSec, 0, 0, MAX_INTAKE_WAIT_SEC),
      continuedFrom: id,
    });
    return sendJson(res, 201, h.run);
  }
  if (method !== 'GET') return fail(res, 405, 'method not allowed');

  if (sub === 'events' && parts.length === 3) {
    return sendJson(res, 200, readEvents(id, clampNum(url.searchParams.get('since'), 0, 0, Number.MAX_SAFE_INTEGER)));
  }
  if (sub === 'stream' && parts.length === 3) {
    const header = req.headers['last-event-id'];
    // the header first: the browser sends it when it reconnects by itself (to the same URL, whose `since` is then out of date)
    const since = clampNum((Array.isArray(header) ? header[0] : header) ?? url.searchParams.get('since'), 0, 0, Number.MAX_SAFE_INTEGER);
    return openStream(req, res, id, since);
  }
  if (sub === 'notes' && parts.length === 3) {
    return sendJson(
      res,
      200,
      listNotes(id).map(({ body: _body, ...rest }) => rest),
    );
  }
  if (sub === 'notes' && parts.length === 4) {
    if (!NOTE_ID_RE.test(parts[3])) return fail(res, 404, 'note not found');
    const n = readNote(id, parts[3]);
    return n ? sendJson(res, 200, n) : fail(res, 404, 'note not found');
  }
  if (sub === 'report' && parts.length === 3) {
    const headers: Record<string, string> = { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' };
    if (url.searchParams.get('download') === '1') headers['content-disposition'] = `attachment; filename="${slugOf(run.title) || id}.md"`;
    res.writeHead(200, headers);
    return void res.end(readReport(id));
  }
  return fail(res, 404, 'not found');
}

/**
 * Destructive local endpoint: a browser page on another site must not be able to trigger it. Requests with an Origin
 * header are accepted only from this server's own host (127.0.0.1 / localhost / [::1] on the port it listens on);
 * a request without Origin (curl, the launcher) is not a browser cross-site request and passes.
 */
export function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site' || fetchSite === 'same-site') return false;
  if (origin === undefined) return true;
  if (Array.isArray(origin)) return false;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  const host = req.headers.host ?? '';
  return o.protocol === 'http:' && o.host === host && ['127.0.0.1', 'localhost', '[::1]'].includes(o.hostname);
}

/** run id -> the model this session unloaded when that run was paused (loaded again when it is resumed) */
const freedForPause = new Map<string, string>();

/** A pause frees the model: once the run has stopped at its checkpoint, the models this session loaded are unloaded. */
async function freeModelWhenPaused(id: string): Promise<void> {
  const end = Date.now() + 30 * 60_000;
  while (Date.now() < end) {
    const r = getRun(id);
    if (!r || r.status === 'finished') return;
    if (r.status === 'paused') break;
    await new Promise((res) => setTimeout(res, 250));
  }
  const r = getRun(id);
  if (!r || r.status !== 'paused' || r.pauseReason !== 'user' || r.mock || isCloud(r.provider) || activeRun() || shuttingDown) return;
  try {
    const keys = await unloadOurModels();
    if (keys.length) {
      freedForPause.set(id, keys.includes(r.model) ? r.model : keys[0]);
      console.log(`paused: unloaded ${keys.join(', ')}`);
    }
  } catch (e) {
    console.error('could not free the model after the pause:', e instanceof Error ? e.message : e);
  }
}

let shuttingDown = false;
const defaultExit = (): void => {
  theServer?.closeAllConnections();
  theServer?.close();
  process.exit(0);
};
let exitHandler: () => void = defaultExit;
let runWaitMs = 20_000;
let theServer: http.Server | null = null;
/** Tests replace the final process exit; call with no argument to restore it. */
export function setExitHandler(fn?: () => void): void {
  exitHandler = fn ?? defaultExit;
}
export function setShutdownRunWaitMs(ms?: number): void {
  runWaitMs = ms ?? 20_000;
}
export function resetShutdown(): void {
  shuttingDown = false;
  shutdownPromise = null;
}

let shutdownPromise: Promise<void> | null = null;
/** Stop the active run (bounded wait), undo what this session started, then exit. Safe to call repeatedly. */
export function shutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  shutdownPromise = (async () => {
    try {
      const h = activeRun();
      if (h) {
        // the run is paused, not stopped: its checkpoint stays in the run folder and it can be resumed at the next start
        h.requestPause('shutdown');
        const end = Date.now() + runWaitMs;
        while (activeRun() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
        const still = activeRun();
        if (still) {
          // a model call that takes longer than the wait: it is cut off, and the run goes on from its last checkpoint
          still.pause('shutdown', 'The app was closed while this run was working');
          still.abort.abort(new RunAbort('stopped', 'the app was shut down'));
        }
      }
      if (downloadActive()) resetDownload();
      await stopServices();
    } catch (e) {
      console.error('shutdown failed:', e);
    }
    exitHandler();
  })();
  return shutdownPromise;
}

/**
 * A managed server is a child of the app that started it. If that app dies without telling us (a crash, a force quit),
 * our parent changes: clean up and exit too, so no server, model or container is left behind with nothing to stop it.
 */
export function watchParent(ppid: () => number = () => process.ppid, everyMs = 2000): NodeJS.Timeout {
  const first = ppid();
  const t = setInterval(() => {
    if (ppid() === first) return;
    clearInterval(t);
    console.log('the app that started this server is gone: shutting down');
    void shutdown();
  }, everyMs);
  t.unref();
  return t;
}

export function createServer(): http.Server {
  return http.createServer((req, res) => {
    (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      // Every request: only under this computer's own name (a page on another site that resolves its name to 127.0.0.1
      // must not read reports), and nothing but a read from another site's page (it must not start, stop or change anything).
      if (!localHost(req)) return fail(res, 403, 'this server only answers on localhost');
      if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'method not allowed');
      return serveStatic(url.pathname, res);
    })().catch((e) => {
      console.error('request failed:', e);
      if (!res.headersSent) fail(res, 500, 'internal error');
      else res.end();
    });
  });
}

export function startServer(port: number): Promise<http.Server> {
  const server = createServer();
  theServer = server;
  return new Promise((resolveP, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolveP(server));
  });
}

if (import.meta.main) {
  process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e));
  process.on('uncaughtException', (e) => console.error('uncaught exception:', e));
  if (isManaged()) {
    const file = configPath();
    const applied = loadConfigFile(file);
    if (applied.length) console.log(`lra.config: applied ${applied.join(', ')}`);
    process.env.LRA_SEARXNG_URL ||= 'http://127.0.0.1:8899'; // the project's own container mapping
  }
  const n = recoverRuns();
  if (n) console.log(`${n} run(s) were interrupted when the server last stopped: paused where a checkpoint exists, else finished`);
  const port = Number(process.env.PORT || 4317);
  startServer(port)
    .then((s) => {
      // In every mode, not only the managed one: a model loaded from the Settings page of `npm start` is ours to unload
      // on Ctrl+C too. SIGHUP is the Terminal window being closed.
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
        process.on(sig, () => {
          if (shuttingDown) {
            console.log(`${sig} again: exiting now`);
            process.exit(1);
          }
          console.log(`${sig}: shutting down`);
          void shutdown();
        });
      }
      if (isManaged()) {
        watchParent();
        void startServices();
      }
      const addr = s.address();
      console.log(`Local Research Agents listening on http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}${process.env.LRA_MOCK === '1' ? ' (mock)' : ''}`);
    })
    .catch((e) => {
      console.error('failed to start:', e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
