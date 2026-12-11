// The Brave Search API key: where it comes from, how it is checked and stored. The key lives where the cloud model keys
// live (the macOS Keychain or the private file, see keystore.ts), never in lra.config, a run folder or a log.
// It is returned only to tools.ts for the one request that needs it; no message from here contains it.

import { KEY_RE, getKeyStore } from './keystore.ts';

const STORE_ID = 'brave-search';
export const BRAVE_ENV = 'BRAVE_API_KEY';
export const BRAVE_KEY_URL = 'https://api-dashboard.search.brave.com/app/keys';
/** LRA_BRAVE_URL points tests at a fake server. */
export const braveBase = (): string => (process.env.LRA_BRAVE_URL || 'https://api.search.brave.com').replace(/\/+$/, '');

let cached: string | null | undefined;

/** The key in use: the environment first, then the key store. */
export async function braveKey(): Promise<{ key: string; source: 'env' | 'store' } | null> {
  const env = (process.env[BRAVE_ENV] ?? '').trim();
  if (env) return { key: env, source: 'env' };
  if (cached === undefined) {
    try {
      cached = await getKeyStore().get(STORE_ID);
    } catch {
      return null; // a store failure is not cached: try again next time
    }
  }
  return cached ? { key: cached, source: 'store' } : null;
}

/** Tests: forget what was read from the store. */
export function forgetBraveKey(): void {
  cached = undefined;
}

export interface BraveStatus {
  configured: boolean;
  source: 'env' | 'store' | null;
  /** '…' and the last four characters of the key, or '' */
  hint: string;
  envVar: string | null;
  keyUrl: string;
}

export async function braveStatus(): Promise<BraveStatus> {
  const k = await braveKey();
  return {
    configured: !!k,
    source: k ? k.source : null,
    hint: k && k.key.length >= 12 ? '…' + k.key.slice(-4) : '',
    envVar: k && k.source === 'env' ? BRAVE_ENV : null,
    keyUrl: BRAVE_KEY_URL,
  };
}

export class BraveKeyError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** One request with this key. Returns the HTTP status (0 when Brave could not be reached). */
export async function braveRequest(query: string, count: number, key: string, signal?: AbortSignal): Promise<{ status: number; body: unknown }> {
  const url = new URL('/res/v1/web/search', braveBase());
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(count));
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ?? AbortSignal.timeout(20_000), headers: { accept: 'application/json', 'x-subscription-token': key } });
  } catch {
    return { status: 0, body: null };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* an error page that is not JSON */
  }
  return { status: res.status, body };
}

/** Check the key with one search, store it only if Brave accepts it. */
export async function saveBraveKey(rawKey: unknown): Promise<void> {
  if ((process.env[BRAVE_ENV] ?? '').trim()) throw new BraveKeyError(409, `The Brave Search key comes from the environment variable ${BRAVE_ENV}. Change or remove it where it is set; this page cannot.`);
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) throw new BraveKeyError(400, 'key must be a non-empty string');
  if (!KEY_RE.test(key)) throw new BraveKeyError(400, 'That does not look like an API key (letters, digits and - _ . only, no spaces).');
  const r = await braveRequest('test', 1, key);
  if (r.status === 401 || r.status === 403 || r.status === 422) throw new BraveKeyError(422, 'Brave Search did not accept this key. Check that you copied all of it. It was not saved.');
  if (r.status === 429) throw new BraveKeyError(502, 'Brave Search is rate limiting requests right now, so the key could not be checked. It was not saved. Try again in a minute.');
  if (r.status < 200 || r.status >= 300) throw new BraveKeyError(502, `Could not check the key with Brave Search (${r.status ? 'HTTP ' + r.status : 'no answer'}). It was not saved.`);
  try {
    await getKeyStore().set(STORE_ID, key);
  } catch {
    throw new BraveKeyError(500, 'Could not store the key.');
  }
  cached = key;
}

export async function removeBraveKey(): Promise<void> {
  if ((process.env[BRAVE_ENV] ?? '').trim()) throw new BraveKeyError(409, `The Brave Search key comes from the environment variable ${BRAVE_ENV}. Remove it where it is set; this page cannot.`);
  try {
    await getKeyStore().delete(STORE_ID);
  } catch {
    throw new BraveKeyError(500, 'Could not remove the key.');
  }
  cached = null;
}
