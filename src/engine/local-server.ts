// Which local model server the app talks to: LM Studio (default) or Splash. Dependency free on purpose, so llm.ts, providers.ts
// and lms.ts can all use it. The app only TALKS to Splash (it never starts, stops or configures it).

export type LocalServer = 'lmstudio' | 'splash';
export const LOCAL_SERVERS: readonly LocalServer[] = ['lmstudio', 'splash'];
export const LOCAL_SERVER_LABEL: Record<LocalServer, string> = { lmstudio: 'LM Studio', splash: 'Splash' };
export const LMSTUDIO_URL = 'http://localhost:1234/v1';

/** The selected server from WOA_LOCAL_SERVER; anything else (or unset) is LM Studio. */
export function parseLocalServer(raw: string | undefined | null): LocalServer {
  return String(raw ?? '').trim().toLowerCase() === 'splash' ? 'splash' : 'lmstudio';
}
export const localServer = (env: NodeJS.ProcessEnv = process.env): LocalServer => parseLocalServer(env.WOA_LOCAL_SERVER);
export const localServerLabel = (env: NodeJS.ProcessEnv = process.env): string => LOCAL_SERVER_LABEL[localServer(env)];

/** Splash's port: SPLASH_PORT when it is a valid port, else 8000. */
export function splashPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number((env.SPLASH_PORT ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 8000;
}

/** Base URL of the local server's OpenAI-compatible API: WOA_LLM_URL wins, else the default of the selected server. */
export function localBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.WOA_LLM_URL || '').trim();
  const def = localServer(env) === 'splash' ? `http://localhost:${splashPort(env)}/v1` : LMSTUDIO_URL;
  return (url || def).replace(/\/+$/, '');
}

export const SPLASH_START_COMMAND = 'splash serve --model <model>';
/** Shown when Splash does not answer. */
export const SPLASH_NOT_RUNNING = `Splash is not running. Start it in Terminal with \`${SPLASH_START_COMMAND}\`.`;
/** Shown by the load, unload and download routes when Splash is selected. */
export const SPLASH_NO_CONTROL = `Splash loads its model when you start it: ${SPLASH_START_COMMAND}`;
