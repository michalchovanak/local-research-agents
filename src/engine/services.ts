// Companion services of a managed session (WOA_MANAGED=1): the SearXNG container and LM Studio.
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

export type ServiceState = 'idle' | 'starting' | 'ready' | 'off' | 'unavailable' | 'stopping';
export type Provider = 'searxng' | 'ddg';

export interface ServicesSnapshot {
  managed: boolean;
  phase: 'idle' | 'starting' | 'ready' | 'stopping' | 'stopped';
  model: { state: ServiceState; key: string | null; detail: string; startedByUs: boolean };
  lmStudio: { state: ServiceState; detail: string; startedByUs: boolean };
  search: { state: ServiceState; provider: Provider; container: string; url: string; detail: string; startedByUs: boolean };
}

export const isManaged = (): boolean => process.env.WOA_MANAGED === '1';
export const containerName = (): string => process.env.WOA_SEARXNG_CONTAINER || 'woa-searxng';
export const searxngUrl = (): string => process.env.WOA_SEARXNG_URL || 'http://localhost:8080';
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const MODEL_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,200}$/;
const CTX_LEN = 32768;

// ---- runtime search provider (tools.ts asks here) ----
let providerOverride: Provider | null = null;
/** The search provider in effect: the runtime choice if one was made, else WOA_SEARCH. */
export function searchProvider(): Provider {
  if (providerOverride) return providerOverride;
  return (process.env.WOA_SEARCH || 'ddg').toLowerCase() === 'searxng' ? 'searxng' : 'ddg';
}
/** Switch the provider at runtime; null returns control to WOA_SEARCH. */
export function setSearchProvider(p: Provider | null): void {
  providerOverride = p;
}

// ---- injectable runners ----
const defaultDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(process.env.WOA_DOCKER_BIN || 'docker', args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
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
export type AppOpener = (app: 'OrbStack' | 'Docker') => Promise<boolean>;
const defaultOpener: AppOpener = (app) =>
  new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve(false);
    execFile('open', ['-ga', app], { timeout: 15_000 }, (err) => resolve(!err));
  });
let opener: AppOpener = defaultOpener;
export function setAppOpener(o?: AppOpener): void {
  opener = o ?? defaultOpener;
}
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
  search: { state: 'idle', provider: searchProvider(), container: containerName(), url: searxngUrl(), detail: '', startedByUs: false },
});
let st: ServicesSnapshot = fresh();
let startedPromise: Promise<void> | null = null;
let stopPromise: Promise<void> | null = null;

export function resetServices(): void {
  st = fresh();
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
  if ((process.env.WOA_SEARCH || '').toLowerCase() === 'ddg') {
    st.search = { ...st.search, state: 'off', provider: 'ddg', detail: 'DuckDuckGo chosen (WOA_SEARCH=ddg)' };
    return;
  }
  let s = await containerStatus();
  if (s === 'daemon-down') {
    // try once to start the Docker engine app, then wait for it
    st.search.detail = 'starting Docker';
    const opened = (await opener('OrbStack')) || (await opener('Docker'));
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

  const want = (process.env.WOA_MODEL || '').trim();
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
 * Undo what this session started, nothing else: unload the models we loaded, stop the LM Studio server only if we
 * started it, stop the container only if we started it. Each step is independent; failures are logged and skipped.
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
    st.phase = 'stopped';
  })();
  return stopPromise;
}
