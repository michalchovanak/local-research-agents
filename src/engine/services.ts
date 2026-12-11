// Companion services of a managed session (LRA_MANAGED=1): the SearXNG container and LM Studio.
// Start brings them up in the background, stop undoes ONLY what this session started.
// Every external command is execFile with a fixed argument array (no shell). Failures are soft:
// they are reported in the state and the engine falls back (DuckDuckGo search). See docs/PROTOCOL.md.

import { execFile } from 'node:child_process';
import { probeModels } from './llm.ts';
import { LOCAL_SERVER_LABEL, localServer, localServerManaged, notRunningMessage } from './local-server.ts';
import { getActive } from './providers.ts';
import {
  getModelState,
  isLmsMissing,
  lmsServerStartedByUs,
  lmsShortError,
  loadModel,
  markLmsServerStartedByUs,
  forgetModelLoadedByUs,
  runLms,
  sessionLoadedModels,
} from './lms.ts';

export interface CmdResult {
  stdout: string;
  stderr: string;
}
/** Runs docker with these arguments. Rejects with an error whose `code` is 'ENOENT' if docker is missing; stderr is attached. */
export type DockerRunner = (args: string[], timeoutMs: number) => Promise<CmdResult>;
/** True when the search engine answers at this base URL. */
export type SearchProbe = (baseUrl: string) => Promise<boolean>;

/** The Docker engine apps the session may open, in the order they are tried. */
export type EngineApp = 'OrbStack' | 'Docker';
const ENGINE_APPS: EngineApp[] = ['OrbStack', 'Docker'];

export type ServiceState = 'idle' | 'starting' | 'ready' | 'off' | 'unavailable' | 'stopping';
export type Provider = 'searxng' | 'ddg' | 'brave';

export interface ServicesSnapshot {
  managed: boolean;
  phase: 'idle' | 'starting' | 'ready' | 'stopping' | 'stopped';
  model: { state: ServiceState; key: string | null; detail: string; startedByUs: boolean };
  lmStudio: { state: ServiceState; detail: string; startedByUs: boolean };
  /** `engineStartedByUs`: the Docker engine app this session opened (it is stopped on quit when nothing else runs in it). */
  search: { state: ServiceState; provider: Provider; container: string; url: string; detail: string; startedByUs: boolean; engineStartedByUs: EngineApp | null };
}

export const isManaged = (): boolean => process.env.LRA_MANAGED === '1';
export const containerName = (): string => process.env.LRA_SEARXNG_CONTAINER || 'lra-searxng';
export const searxngUrl = (): string => process.env.LRA_SEARXNG_URL || 'http://localhost:8080';
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MODEL_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,200}$/;
const CTX_LEN = 32768;

// ---- runtime search provider (tools.ts asks here) ----
let providerOverride: Provider | null = null;
/** The engine chosen in the settings (LRA_SEARCH). */
export function chosenEngine(env: NodeJS.ProcessEnv = process.env): Provider {
  const v = (env.LRA_SEARCH || 'ddg').trim().toLowerCase();
  return v === 'searxng' || v === 'brave' ? v : 'ddg';
}
/**
 * The engine the app wants to use first: SearXNG when this session found its container ready, DuckDuckGo when SearXNG
 * was chosen but is not available, else the chosen one. Whether Brave has a key is checked by tools.ts (searchOrder).
 */
export function searchProvider(): Provider {
  if (providerOverride === 'searxng') return 'searxng';
  const c = chosenEngine();
  return providerOverride === 'ddg' && c === 'searxng' ? 'ddg' : c;
}
/** The engine to try first, before asking whether it is usable: a ready container, else the chosen one. */
export function preferredEngine(): Provider {
  return providerOverride === 'searxng' ? 'searxng' : chosenEngine();
}
/** Is SearXNG there to be asked? A managed session knows (it looked at the container); otherwise it is when it was chosen or given an address. */
export function searxngUsable(): boolean {
  if (providerOverride) return providerOverride === 'searxng';
  return chosenEngine() === 'searxng' || !!(process.env.LRA_SEARXNG_URL || '').trim();
}
/** The session's finding about SearXNG: 'searxng' = ready, 'ddg' = not available, null = not looked at (LRA_SEARCH decides). */
export function setSearchProvider(p: 'searxng' | 'ddg' | null): void {
  providerOverride = p;
}

// ---- injectable runners ----
const defaultDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(process.env.LRA_DOCKER_BIN || 'docker', args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        reject(Object.assign(new Error(e.killed ? 'docker timed out' : e.message), { code: e.code, stdout: String(stdout), stderr: String(stderr) }));
      } else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
const defaultProbe: SearchProbe = async (base) => {
  try {
    const r = await fetch(new URL('/healthz', base), { signal: AbortSignal.timeout(1500) });
    return r.status < 500;
  } catch {
    return false;
  }
};
/** Opens a macOS app in the background (`open -ga <name>`); resolves false if there is no such app. Fixed names only. */
export type AppOpener = (app: EngineApp) => Promise<boolean>;
const defaultOpener: AppOpener = (app) =>
  new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(false);
    execFile('open', ['-ga', app], { timeout: 15_000 }, (err) => resolve(!err));
  });
let opener: AppOpener = defaultOpener;
export function setAppOpener(o?: AppOpener): void {
  opener = o ?? defaultOpener;
}
/** Is this engine app running right now? Asked before opening it, so an engine the person already had open is never taken for ours. */
export type AppRunning = (app: EngineApp) => Promise<boolean>;
// The app's own process, not its command-line tools: OrbStack's `docker` lives inside OrbStack.app too, and a docker
// command that happens to be running must not make the app look open.
const ENGINE_PROCESS: Record<EngineApp, string> = {
  OrbStack: '/OrbStack\\.app/Contents/MacOS/OrbStack( |$)',
  Docker: '/Docker\\.app/Contents/MacOS/',
};
const defaultAppRunning: AppRunning = (app) =>
  new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(false);
    execFile('pgrep', ['-f', ENGINE_PROCESS[app]], { timeout: 5000 }, (err) => resolve(!err));
  });
let appRunning: AppRunning = defaultAppRunning;
export function setAppRunning(r?: AppRunning): void {
  appRunning = r ?? defaultAppRunning;
}
/**
 * Stops an engine app this session opened. OrbStack: `orbctl stop` shuts the engine down in order, but its menu bar app
 * stays, so that is asked to quit as well (a plain SIGTERM, the same as Quit). Docker Desktop: `docker desktop stop`.
 * Rejects when the engine could not be stopped.
 */
export type EngineStopper = (app: EngineApp) => Promise<void>;
const defaultEngineStopper: EngineStopper = (app) =>
  new Promise((resolve, reject) => {
    const [bin, args] = app === 'OrbStack' ? [process.env.LRA_ORBCTL_BIN || 'orbctl', ['stop']] : [process.env.LRA_DOCKER_BIN || 'docker', ['desktop', 'stop']];
    execFile(bin, args, { timeout: 60_000, maxBuffer: 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr: String(stderr) }));
      if (app !== 'OrbStack') return resolve();
      execFile('pkill', ['-TERM', '-x', 'OrbStack'], { timeout: 5000 }, () => resolve()); // nothing to quit is fine
    });
  });
let engineStopper: EngineStopper = defaultEngineStopper;
export function setEngineStopper(s?: EngineStopper): void {
  engineStopper = s ?? defaultEngineStopper;
}
/**
 * Containers that start within this time of our opening the engine are the ones it restarts by itself (restart
 * policies): they run only because we opened it. One started later was started by the person, and then the engine stays.
 */
let engineSettleMs = 2 * 60_000;
export function setEngineSettleMs(ms?: number): void {
  engineSettleMs = ms ?? 2 * 60_000;
}
let engineOpenedAt = 0;
/** How long to wait for Docker to come up after opening it. */
let dockerWaitMs = 30_000;
export function setDockerWaitMs(ms?: number): void {
  dockerWaitMs = ms ?? 30_000;
}
let docker: DockerRunner = defaultDocker;
let probe: SearchProbe = defaultProbe;
let pollMs = 1000;
export function setDockerRunner(r?: DockerRunner): void {
  docker = r ?? defaultDocker;
}
export function setSearchProbe(p?: SearchProbe): void {
  probe = p ?? defaultProbe;
}
/** Tests shorten the readiness polling. */
export function setServicesPollMs(ms?: number): void {
  pollMs = ms ?? 1000;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---- state ----
const fresh = (): ServicesSnapshot => ({
  managed: isManaged(),
  phase: 'idle',
  model: { state: 'idle', key: null, detail: '', startedByUs: false },
  lmStudio: { state: 'idle', detail: '', startedByUs: false },
  search: { state: 'idle', provider: searchProvider(), container: containerName(), url: searxngUrl(), detail: '', startedByUs: false, engineStartedByUs: null },
});
let st: ServicesSnapshot = fresh();
let startedPromise: Promise<void> | null = null;
let stopPromise: Promise<void> | null = null;

export function resetServices(): void {
  st = fresh();
  engineOpenedAt = 0;
  startedPromise = null;
  stopPromise = null;
  providerOverride = null;
}

export function servicesSnapshot(): ServicesSnapshot {
  const s = structuredClone(st);
  s.managed = isManaged();
  s.search.provider = searchProvider();
  s.search.container = containerName();
  s.search.url = searxngUrl();
  s.lmStudio.startedByUs = lmsServerStartedByUs();
  s.model.startedByUs = sessionLoadedModels().length > 0;
  return s;
}

// ---- docker ----
export type ContainerStatus = 'running' | 'stopped' | 'missing' | 'no-docker' | 'daemon-down' | 'error';

function dockerFail(e: unknown): ContainerStatus {
  if (isLmsMissing(e)) return 'no-docker';
  const x = e as { stderr?: string; message?: string };
  const text = `${x.stderr ?? ''} ${x.message ?? ''}`;
  if (/no such (object|container)/i.test(text)) return 'missing';
  if (/cannot connect|daemon|is the docker|connection refused|dial unix/i.test(text)) return 'daemon-down';
  return 'error';
}

export async function containerStatus(): Promise<ContainerStatus> {
  if (!CONTAINER_RE.test(containerName())) return 'error';
  try {
    const r = await docker(['inspect', '-f', '{{.State.Running}}', containerName()], 15_000);
    return r.stdout.trim() === 'true' ? 'running' : 'stopped';
  } catch (e) {
    return dockerFail(e);
  }
}

const SEARCH_REASON: Record<ContainerStatus, string> = {
  running: '',
  stopped: 'the search container is stopped',
  missing: 'the search container does not exist',
  'no-docker': 'Docker is not installed',
  'daemon-down': 'Docker is not running',
  error: 'could not check the search container',
};

function searchFallback(detail: string, state: ServiceState = 'unavailable'): void {
  setSearchProvider('ddg');
  st.search = { ...st.search, state, provider: 'ddg', detail: `${detail}; using DuckDuckGo`.replace(/^; /, '') };
}

async function startSearch(): Promise<void> {
  st.search = { ...st.search, state: 'starting', detail: 'checking the search container' };
  setSearchProvider('ddg');
  const chosen = (process.env.LRA_SEARCH || '').trim().toLowerCase();
  if (chosen === 'ddg' || chosen === 'brave') {
    // the container is only looked at when SearXNG may be used first
    st.search = { ...st.search, state: 'off', provider: chosen, detail: chosen === 'brave' ? 'Brave Search chosen (LRA_SEARCH=brave)' : 'DuckDuckGo chosen (LRA_SEARCH=ddg)' };
    return;
  }
  let s = await containerStatus();
  if (s === 'daemon-down') {
    // try once to start the Docker engine app, then wait for it
    st.search.detail = 'starting Docker';
    let opened = false;
    for (const app of ENGINE_APPS) {
      const wasRunning = await appRunning(app);
      if (!(await opener(app))) continue;
      opened = true;
      if (!wasRunning) {
        st.search.engineStartedByUs = app; // ours to stop on quit, even if it is slow to come up
        engineOpenedAt = Date.now();
      }
      break;
    }
    if (opened) {
      const end = Date.now() + dockerWaitMs;
      while (s === 'daemon-down' && Date.now() < end) {
        await sleep(pollMs);
        s = await containerStatus();
      }
    }
  }
  if (s === 'stopped') {
    try {
      await docker(['start', containerName()], 60_000);
      st.search.startedByUs = true;
    } catch (e) {
      return searchFallback(`could not start the search container (${lmsShortError(e)})`);
    }
    s = await containerStatus();
  }
  if (s !== 'running') return searchFallback(SEARCH_REASON[s]);
  // running: wait for the HTTP endpoint before switching
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (await probe(searxngUrl())) break;
    if (Date.now() >= deadline) return searchFallback('the search container does not answer yet');
    await sleep(pollMs);
  }
  setSearchProvider('searxng');
  st.search = { ...st.search, state: 'ready', provider: 'searxng', detail: '' };
}

// ---- the local model server (LM Studio, or a connected server which is only looked at) ----
async function startModel(): Promise<void> {
  if (getActive().provider !== 'local') {
    // a cloud provider is active: LM Studio is left exactly as it is (no server start, no model load)
    st.lmStudio = { ...st.lmStudio, state: 'off', detail: 'a cloud provider is active' };
    st.model = { ...st.model, state: 'off', detail: 'a cloud provider is active' };
    return;
  }
  if (!localServerManaged()) {
    // a connected server is started by the person: the app only looks (never `lms`, never starts anything)
    const server = localServer();
    const label = LOCAL_SERVER_LABEL[server];
    const ms = await getModelState();
    if (!ms.serverRunning) {
      st.lmStudio = { ...st.lmStudio, state: 'unavailable', detail: notRunningMessage(server) };
      st.model = { ...st.model, state: 'unavailable', detail: notRunningMessage(server) };
    } else {
      st.lmStudio = { ...st.lmStudio, state: 'ready', detail: '' };
      if (ms.selected) st.model = { ...st.model, state: 'ready', key: ms.selected, detail: `served by ${label}` };
      else st.model = { ...st.model, state: 'off', detail: ms.available.length ? 'no model chosen; pick one in the page' : `${label} reports no model` };
    }
    return;
  }
  st.lmStudio = { ...st.lmStudio, state: 'starting', detail: '' };
  let reachable = (await probeModels(1500)).reachable;
  if (!reachable) {
    try {
      await runLms(['server', 'start'], 60_000);
      markLmsServerStartedByUs(true);
      for (let i = 0; i < 15 && !reachable; i++) {
        reachable = (await probeModels(1500)).reachable;
        if (!reachable) await sleep(pollMs);
      }
    } catch (e) {
      const why = isLmsMissing(e) ? 'LM Studio CLI (lms) not found' : `lms server start failed: ${lmsShortError(e)}`;
      st.lmStudio = { ...st.lmStudio, state: 'unavailable', detail: why };
      st.model = { ...st.model, state: 'unavailable', detail: why };
      return;
    }
  }
  st.lmStudio = reachable ? { ...st.lmStudio, state: 'ready', detail: '' } : { ...st.lmStudio, state: 'unavailable', detail: 'LM Studio server did not answer' };
  if (!reachable) {
    st.model = { ...st.model, state: 'unavailable', detail: 'LM Studio server did not answer' };
    return;
  }

  const want = (process.env.LRA_MODEL || '').trim();
  const now = await getModelState();
  if (want && MODEL_KEY_RE.test(want)) {
    st.model = { ...st.model, key: want };
    if (now.loaded.some((m) => m.key === want)) {
      st.model = { ...st.model, state: 'ready', detail: 'already loaded' };
      return;
    }
    st.model = { ...st.model, state: 'starting', detail: 'loading the model' };
    try {
      await loadModel(want, CTX_LEN); // lms load <key> --context-length 32768 --gpu max -y; remembers it as ours
      st.model = { ...st.model, state: 'ready', detail: '' };
    } catch (e) {
      st.model = { ...st.model, state: 'unavailable', detail: e instanceof Error ? e.message.slice(0, 200) : 'could not load the model' };
    }
    return;
  }
  if (now.loaded.length) st.model = { ...st.model, state: 'ready', key: now.selected ?? now.loaded[0].key, detail: 'already loaded' };
  else st.model = { ...st.model, state: 'off', detail: 'no model chosen; pick one in the page' };
}

/** Background start. Order: search container, LM Studio server, model. Never throws. */
export function startServices(): Promise<void> {
  if (startedPromise) return startedPromise;
  st = fresh();
  st.phase = 'starting';
  startedPromise = (async () => {
    try {
      await startSearch();
    } catch (e) {
      searchFallback(`search start failed (${lmsShortError(e)})`);
    }
    try {
      await startModel();
    } catch (e) {
      st.model = { ...st.model, state: 'unavailable', detail: lmsShortError(e) };
    }
    if (st.phase === 'starting') st.phase = 'ready';
  })();
  return startedPromise;
}

/**
 * Did the person start something of their own in the engine we opened? Containers the engine brought back by itself
 * when we opened it do not count (see engineSettleMs). Not answering yet is still ours to stop; anything unclear counts
 * as in use and the engine is left alone.
 */
async function engineInUse(): Promise<boolean> {
  try {
    const ids = (await docker(['ps', '-q'], 15_000)).stdout.split(/\s+/).filter((id) => /^[0-9a-f]{6,64}$/.test(id));
    if (!ids.length) return false;
    const started = (await docker(['inspect', '-f', '{{.State.StartedAt}}', ...ids], 15_000)).stdout.trim().split('\n');
    const limit = engineOpenedAt + engineSettleMs;
    return started.length !== ids.length || started.some((t) => !(Date.parse(t.trim()) <= limit));
  } catch (e) {
    return dockerFail(e) !== 'daemon-down';
  }
}

/**
 * Undo what this session started, nothing else: unload the models we loaded, stop the LM Studio server only if we
 * started it, stop the container only if we started it, and stop the Docker engine app only if we opened it and the
 * person has not started containers of their own in it since. Each step is independent; failures are logged and skipped.
 * The caller has already stopped the active run.
 */
export function stopServices(): Promise<void> {
  if (stopPromise) return stopPromise;
  stopPromise = (async () => {
    if (startedPromise) await startedPromise.catch(() => {});
    st.phase = 'stopping';
    for (const key of sessionLoadedModels()) {
      st.model = { ...st.model, state: 'stopping' };
      try {
        if (MODEL_KEY_RE.test(key)) await runLms(['unload', key], 2 * 60_000);
        forgetModelLoadedByUs(key);
      } catch (e) {
        console.error('unload failed:', lmsShortError(e));
      }
    }
    if (lmsServerStartedByUs()) {
      st.lmStudio = { ...st.lmStudio, state: 'stopping' };
      try {
        await runLms(['server', 'stop'], 60_000);
        markLmsServerStartedByUs(false);
      } catch (e) {
        console.error('lms server stop failed:', lmsShortError(e));
      }
    }
    setSearchProvider('ddg');
    if (st.search.startedByUs && CONTAINER_RE.test(containerName())) {
      st.search = { ...st.search, state: 'stopping' };
      try {
        await docker(['stop', containerName()], 60_000);
        st.search.startedByUs = false;
      } catch (e) {
        console.error('docker stop failed:', lmsShortError(e));
      }
    }
    const engine = st.search.engineStartedByUs;
    if (engine) {
      if (await engineInUse()) console.log(`${engine} is left running: you started other containers in it`);
      else {
        try {
          await engineStopper(engine);
          st.search.engineStartedByUs = null;
        } catch (e) {
          console.error(`could not stop ${engine}:`, lmsShortError(e));
        }
      }
    }
    st.phase = 'stopped';
  })();
  return stopPromise;
}
