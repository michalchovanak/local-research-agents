// Which local model server the app talks to. Dependency free on purpose, so llm.ts, providers.ts and lms.ts can all use it.
//
// Two kinds of server:
//   managed    LM Studio. The app starts its server and loads, unloads and downloads models through the `lms` CLI.
//   connected  everything else that speaks the OpenAI-compatible API (Ollama, llama.cpp, Splash, or any address). The person
//              starts it; the app only TALKS to it: it never starts, stops or configures it, and the models are what
//              GET {base}/models lists.

export type LocalServer = 'lmstudio' | 'ollama' | 'llamacpp' | 'splash' | 'custom';

export interface LocalServerDef {
  label: string;
  /** the app controls it through a CLI (only LM Studio) */
  managed: boolean;
  /** base URL of its OpenAI-compatible API when WOA_LLM_URL is not set */
  defaultUrl: string;
  /** what the person types in a terminal to start it ('' when there is no one command) */
  startCommand: string;
}

export const LMSTUDIO_URL = 'http://localhost:1234/v1';
export const SPLASH_START_COMMAND = 'splash serve --model <model>';

export const LOCAL_SERVER_DEFS: Record<LocalServer, LocalServerDef> = {
  lmstudio: { label: 'LM Studio', managed: true, defaultUrl: LMSTUDIO_URL, startCommand: '' },
  ollama: { label: 'Ollama', managed: false, defaultUrl: 'http://localhost:11434/v1', startCommand: 'ollama serve' },
  llamacpp: { label: 'llama.cpp', managed: false, defaultUrl: 'http://localhost:8080/v1', startCommand: 'llama-server -m <model.gguf> -c 32768' },
  splash: { label: 'Splash', managed: false, defaultUrl: 'http://localhost:8000/v1', startCommand: SPLASH_START_COMMAND },
  // any other OpenAI-compatible server: the address comes from WOA_LLM_URL (the default is only a placeholder until it is set)
  custom: { label: 'Other server', managed: false, defaultUrl: 'http://localhost:8000/v1', startCommand: '' },
};
export const LOCAL_SERVERS = Object.keys(LOCAL_SERVER_DEFS) as readonly LocalServer[];
export const LOCAL_SERVER_LABEL = Object.fromEntries(LOCAL_SERVERS.map((s) => [s, LOCAL_SERVER_DEFS[s].label])) as Record<LocalServer, string>;
export const isLocalServer = (v: unknown): v is LocalServer => typeof v === 'string' && Object.hasOwn(LOCAL_SERVER_DEFS, v);

/** The selected server from WOA_LOCAL_SERVER; anything else (or unset) is LM Studio. */
export function parseLocalServer(raw: string | undefined | null): LocalServer {
  const v = String(raw ?? '').trim().toLowerCase();
  return isLocalServer(v) ? v : 'lmstudio';
}
export const localServer = (env: NodeJS.ProcessEnv = process.env): LocalServer => parseLocalServer(env.WOA_LOCAL_SERVER);
export const localServerLabel = (env: NodeJS.ProcessEnv = process.env): string => LOCAL_SERVER_LABEL[localServer(env)];
/** True when the app controls the selected server itself (LM Studio); false when it only talks to it. */
export const localServerManaged = (env: NodeJS.ProcessEnv = process.env): boolean => LOCAL_SERVER_DEFS[localServer(env)].managed;

/** Splash's port: SPLASH_PORT when it is a valid port, else 8000. */
export function splashPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number((env.SPLASH_PORT ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 8000;
}

/** The address of a server when WOA_LLM_URL is not set. */
export function defaultBaseUrl(server: LocalServer, env: NodeJS.ProcessEnv = process.env): string {
  return server === 'splash' ? `http://localhost:${splashPort(env)}/v1` : LOCAL_SERVER_DEFS[server].defaultUrl;
}

/** Base URL of the local server's OpenAI-compatible API: WOA_LLM_URL wins, else the default of the selected server. */
export function localBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.WOA_LLM_URL || '').trim();
  return (url || defaultBaseUrl(localServer(env), env)).replace(/\/+$/, '');
}

/**
 * A base URL as the person typed it, made usable: http or https only, no user name or password, no query; an address with
 * no path gets "/v1" (what every OpenAI-compatible server uses), so "localhost:11434" works. Returns null when it is not a URL.
 */
export function normalizeBaseUrl(input: string): string | null {
  let text = input.trim();
  if (!text || text.length > 300 || /[\s"'\u0000-\u001f]/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'http://' + text;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password || u.search || u.hash) return null;
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${path || '/v1'}`;
}

/** True when the address is this computer (so nothing leaves it). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** Shown when a connected server does not answer. */
export function notRunningMessage(server: LocalServer): string {
  const d = LOCAL_SERVER_DEFS[server];
  if (server === 'splash') return `Splash is not running. Start it in Terminal with \`${SPLASH_START_COMMAND}\`.`;
  if (server === 'custom') return 'The model server does not answer. Start it, or check its address in Settings.';
  return `${d.label} is not running. Start it in a terminal with \`${d.startCommand}\`, or check its address in Settings.`;
}
/** Shown by the load, unload and download routes when the app does not control the selected server. */
export function noControlMessage(server: LocalServer): string {
  if (server === 'splash') return `Splash loads its model when you start it: ${SPLASH_START_COMMAND}`;
  return `${LOCAL_SERVER_DEFS[server].label} is not controlled by this app: it loads and unloads its models itself. Choose the model in Settings.`;
}
/** Shown when Splash does not answer. */
export const SPLASH_NOT_RUNNING = notRunningMessage('splash');
/** Shown by the load, unload and download routes when Splash is selected. */
export const SPLASH_NO_CONTROL = noControlMessage('splash');
