// HTTP API + SSE + static files. Binds to 127.0.0.1 only.

import http from 'node:http';
import { parallelism } from './engine/parallel.ts';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve, sep } from 'node:path';
import { probeModels, llmUrl } from './engine/llm.ts';
import { LmsError, getModelState, loadModel, unloadModels } from './engine/lms.ts';
import { startRun } from './engine/run.ts';
import { HumanError, applyHumanBody, commentOnFinished } from './engine/humanflow.ts';
import { MAX_CONTEXT_CHARS, MAX_INTAKE_WAIT_SEC, intakeWaitDefault, parseHumanBody } from './engine/human.ts';
import { DEPTH_PRESETS } from './engine/types.ts';
import type { DepthPreset } from './engine/types.ts';
import { loadConfigFile } from './engine/config.ts';
import { detectHardware, hardwareLine } from './engine/hardware.ts';
import { CATALOG } from './engine/model-catalog.ts';
import { installedFit, recommend } from './engine/recommend.ts';
import { DownloadError, cancelDownload, downloadActive, downloadStatus, resetDownload, startDownload } from './engine/download.ts';
import { isManaged, searchProvider, servicesSnapshot, startServices, stopServices } from './engine/services.ts';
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
  subscribe,
  webRoot,
  NOTE_ID_RE,
} from './engine/store.ts';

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

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  const parts = url.pathname.split('/').filter(Boolean).slice(1); // drop "api"
  const method = req.method ?? 'GET';

  if (parts.length === 1 && parts[0] === 'config') {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    const [probe, ms] = await Promise.all([probeModels(2000), getModelState()]);
    return sendJson(res, 200, {
      llmUrl: llmUrl(),
      model: ms.selected,
      search: searchProvider(),
      mockForced: process.env.WOA_MOCK === '1',
      llmReachable: probe.reachable,
      parallel: parallelism(),
    });
  }

  if (parts.length === 1 && parts[0] === 'services') {
    if (method !== 'GET') return fail(res, 405, 'method not allowed');
    return sendJson(res, 200, { ...servicesSnapshot(), shuttingDown, runActive: !!activeRun() });
  }

  if (parts.length === 1 && parts[0] === 'shutdown') {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    if (!sameOrigin(req)) return fail(res, 403, 'cross-origin request refused');
    if (!isManaged()) return fail(res, 409, 'the server was not started in managed mode (WOA_MANAGED=1)');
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
      if (activeRun()) return fail(res, 409, 'a run is active; wait for it to finish before downloading a model');
      let body: Record<string, unknown> = {};
      try {
        const text = await readBody(req, 10_000);
        const parsed = text.trim() ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        body = parsed as Record<string, unknown>;
      } catch {
        return fail(res, 400, 'request body must be a JSON object');
      }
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
      if (parts[1] === 'load') {
        let body: Record<string, unknown> = {};
        try {
          const text = await readBody(req);
          const parsed = text.trim() ? JSON.parse(text) : {};
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
          body = parsed as Record<string, unknown>;
        } catch {
          return fail(res, 400, 'request body must be a JSON object');
        }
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
      return fail(res, 502, 'LM Studio CLI failed');
    }
  }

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
      const task = typeof body.task === 'string' ? body.task.trim() : '';
      if (!task) return fail(res, 400, 'task must be a non-empty string');
      let depth: DepthPreset | null = null;
      if (body.depth !== undefined && body.depth !== null) {
        if (typeof body.depth !== 'string' || !Object.hasOwn(DEPTH_PRESETS, body.depth)) return fail(res, 400, 'depth must be "quick", "standard" or "overnight"');
        depth = body.depth as DepthPreset;
      }
      const preset = depth ? DEPTH_PRESETS[depth] : { maxRounds: 6, maxMinutes: 480 };
      let context: string | null = null;
      if (body.context !== undefined && body.context !== null) {
        if (typeof body.context !== 'string') return fail(res, 400, 'context must be a string');
        if (body.context.length > MAX_CONTEXT_CHARS) return fail(res, 400, `context must be at most ${MAX_CONTEXT_CHARS} characters`);
        context = body.context.trim() || null;
      }
      let intakeWaitSec = intakeWaitDefault(depth);
      if (body.intakeWaitSec !== undefined && body.intakeWaitSec !== null) {
        const w = typeof body.intakeWaitSec === 'number' ? body.intakeWaitSec : typeof body.intakeWaitSec === 'string' && body.intakeWaitSec.trim() ? Number(body.intakeWaitSec) : NaN;
        if (!Number.isFinite(w) || w < 0 || w > MAX_INTAKE_WAIT_SEC) return fail(res, 400, `intakeWaitSec must be a number from 0 to ${MAX_INTAKE_WAIT_SEC}`);
        intakeWaitSec = w;
      }
      if (activeRun()) return fail(res, 409, 'a run is already active');
      const mock = body.mock === true || process.env.WOA_MOCK === '1';
      let model = '';
      if (!mock) {
        const ms = await getModelState();
        if (!ms.selected || (ms.lmsAvailable && !ms.loaded.length)) return fail(res, 409, 'no model loaded');
        model = ms.selected;
        if (activeRun()) return fail(res, 409, 'a run is already active');
      }
      const h = startRun({
        model,
        task: task.slice(0, 4000),
        maxRounds: Math.round(clampNum(body.maxRounds, preset.maxRounds, 1, 50)),
        maxMinutes: clampNum(body.maxMinutes, preset.maxMinutes, 0.01, 10080),
        mock: body.mock === true,
        depth,
        context,
        intakeWaitSec,
      });
      return sendJson(res, 201, h.run);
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
    return sendJson(res, 200, { ...run, ...humanOf(id).api(run.context ?? null) });
  }

  const sub = parts[2];
  if (sub === 'stop' && parts.length === 3) {
    if (method !== 'POST') return fail(res, 405, 'method not allowed');
    getHandle(id)?.requestStop();
    return sendJson(res, 200, getRun(id));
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
    const mock = run.mock || b.mock === true || process.env.WOA_MOCK === '1';
    let model = '';
    if (!mock) {
      const ms = await getModelState();
      if (!ms.selected || (ms.lmsAvailable && !ms.loaded.length)) return fail(res, 409, 'no model loaded');
      model = ms.selected;
      if (activeRun()) return fail(res, 409, 'a run is already active');
    }
    const h = startRun({
      model,
      task: run.task,
      maxRounds: Math.round(clampNum(b.maxRounds, preset.maxRounds, 1, 50)),
      maxMinutes: clampNum(b.maxMinutes, preset.maxMinutes, 0.01, 10080),
      mock,
      depth,
      context: run.context ?? null,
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
    const since = clampNum(url.searchParams.get('since') ?? (Array.isArray(header) ? header[0] : header), 0, 0, Number.MAX_SAFE_INTEGER);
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
        h.requestStop();
        const end = Date.now() + runWaitMs;
        while (activeRun() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
        const still = activeRun();
        if (still) still.finish('stopped', 'the app was shut down');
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

export function createServer(): http.Server {
  return http.createServer((req, res) => {
    (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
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
    const file = process.env.WOA_CONFIG || fileURLToPath(new URL('../woa.config', import.meta.url));
    const applied = loadConfigFile(file);
    if (applied.length) console.log(`woa.config: applied ${applied.join(', ')}`);
    process.env.WOA_SEARXNG_URL ||= 'http://127.0.0.1:8899'; // the project's own container mapping
  }
  const n = recoverRuns();
  if (n) console.log(`marked ${n} interrupted run(s) as finished (server restarted)`);
  const port = Number(process.env.PORT || 4317);
  startServer(port)
    .then((s) => {
      if (isManaged()) {
        for (const sig of ['SIGINT', 'SIGTERM'] as const) {
          process.on(sig, () => {
            if (shuttingDown) {
              console.log(`${sig} again: exiting now`);
              process.exit(1);
            }
            console.log(`${sig}: shutting down`);
            void shutdown();
          });
        }
        void startServices();
      }
      const addr = s.address();
      console.log(`Local Research Agents listening on http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : port}${process.env.WOA_MOCK === '1' ? ' (mock)' : ''}`);
    })
    .catch((e) => {
      console.error('failed to start:', e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
