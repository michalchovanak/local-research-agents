// Model providers: the local server (LM Studio or Splash) and three optional cloud providers with the user's own API key.
// This module knows the providers, where their keys come from, which one is active, and how to list their models.
// A key is NEVER returned from here except to cloud.ts for the one request that needs it; every message that leaves
// this module has been through scrub().

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { httpText } from './llm.ts';
import { LMSTUDIO_URL, localBaseUrl } from './local-server.ts';
import { KEY_RE, configDir, getKeyStore, writePrivate } from './keystore.ts';

export type ProviderId = 'local' | 'openai' | 'gemini' | 'anthropic';

export interface ProviderDef {
  id: ProviderId;
  label: string;
  cloud: boolean;
  /** env variable that overrides the base URL (tests point it at a fake server) */
  baseEnv: string;
  defaultBase: string;
  /** environment variables that may hold the key, in order of preference */
  envKeys: string[];
  /** where the user creates a key (plain text in the page) */
  keyUrl: string;
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  local: { id: 'local', label: 'On this computer', cloud: false, baseEnv: 'LRA_LLM_URL', defaultBase: LMSTUDIO_URL, envKeys: [], keyUrl: '' },
  openai: { id: 'openai', label: 'OpenAI', cloud: true, baseEnv: 'LRA_OPENAI_URL', defaultBase: 'https://api.openai.com/v1', envKeys: ['OPENAI_API_KEY'], keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { id: 'gemini', label: 'Gemini', cloud: true, baseEnv: 'LRA_GEMINI_URL', defaultBase: 'https://generativelanguage.googleapis.com/v1beta/openai', envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], keyUrl: 'https://aistudio.google.com/apikey' },
  anthropic: { id: 'anthropic', label: 'Claude', cloud: true, baseEnv: 'LRA_ANTHROPIC_URL', defaultBase: 'https://api.anthropic.com/v1', envKeys: ['ANTHROPIC_API_KEY'], keyUrl: 'https://console.anthropic.com/settings/keys' },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
export const isProviderId = (v: unknown): v is ProviderId => typeof v === 'string' && Object.hasOwn(PROVIDERS, v);
export const isCloud = (v: unknown): boolean => isProviderId(v) && PROVIDERS[v].cloud;

export function baseUrl(id: ProviderId): string {
  if (id === 'local') return localBaseUrl();
  const def = PROVIDERS[id];
  return (process.env[def.baseEnv] || def.defaultBase).replace(/\/+$/, '');
}

export class ProviderError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- keys

export interface ResolvedKey {
  key: string;
  source: 'env' | 'store';
  envVar?: string;
}

const storeCache = new Map<string, string | null>();

function envKey(id: ProviderId): { key: string; envVar: string } | null {
  for (const v of PROVIDERS[id].envKeys) {
    const k = (process.env[v] ?? '').trim();
    if (k) return { key: k, envVar: v };
  }
  return null;
}

/** The key in use for a provider: the environment first, then the key store. Callers other than cloud.ts must not forward it. */
export async function resolveKey(id: ProviderId): Promise<ResolvedKey | null> {
  if (!PROVIDERS[id].cloud) return null;
  const e = envKey(id);
  if (e) return { key: e.key, source: 'env', envVar: e.envVar };
  if (!storeCache.has(id)) {
    try {
      storeCache.set(id, await getKeyStore().get(id));
    } catch {
      return null; // a store failure is not cached: try again next time
    }
  }
  const k = storeCache.get(id);
  return k ? { key: k, source: 'store' } : null;
}

export function forgetKeyCache(): void {
  storeCache.clear();
  modelCache.clear();
}

/** Remove anything that looks like a key, and every key we know, from text that may be shown or logged. */
export function scrub(text: string, extra: string[] = []): string {
  let out = String(text ?? '');
  const known = new Set<string>(extra.filter(Boolean));
  for (const id of PROVIDER_IDS) {
    const e = id === 'local' ? null : envKey(id);
    if (e) known.add(e.key);
    const c = storeCache.get(id);
    if (c) known.add(c);
  }
  for (const k of [...known].sort((a, b) => b.length - a.length)) if (k.length >= 6) out = out.split(k).join('[key hidden]');
  out = out.replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, '[key hidden]').replace(/sk-[A-Za-z0-9_-]{16,}/g, '[key hidden]').replace(/AIza[0-9A-Za-z_-]{20,}/g, '[key hidden]');
  out = out.replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[key hidden]');
  return out;
}

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  cloud: boolean;
  configured: boolean;
  source: 'env' | 'store' | null;
  /** '…' and the last four characters of the key, or '' */
  hint: string;
  envVar: string | null;
  keyUrl: string;
  /** the user has confirmed once that this provider receives their research */
  acknowledged: boolean;
}

export async function providerStatus(id: ProviderId): Promise<ProviderStatus> {
  const def = PROVIDERS[id];
  const base = { id, label: def.label, cloud: def.cloud, keyUrl: def.keyUrl, envVar: null as string | null };
  if (!def.cloud) return { ...base, configured: true, source: null, hint: '', acknowledged: true };
  const k = await resolveKey(id);
  return {
    ...base,
    configured: !!k,
    source: k ? k.source : null,
    hint: k && k.key.length >= 12 ? '…' + k.key.slice(-4) : '',
    envVar: k && k.source === 'env' ? (k.envVar ?? null) : null,
    acknowledged: readSettings().acknowledged.includes(id),
  };
}

export class KeyChangeError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Check the key against the provider's model list, store it only if that works. Never stores a key that failed. */
export async function saveKey(id: ProviderId, rawKey: unknown): Promise<void> {
  const def = PROVIDERS[id];
  if (!def.cloud) throw new KeyChangeError(400, 'this provider does not use a key');
  const env = envKey(id);
  if (env) throw new KeyChangeError(409, `The key for ${def.label} comes from the environment variable ${env.envVar}. Change or remove it where it is set; this page cannot.`);
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key) throw new KeyChangeError(400, 'key must be a non-empty string');
  if (!KEY_RE.test(key)) throw new KeyChangeError(400, 'That does not look like an API key (letters, digits and - _ . only, no spaces).');
  try {
    await fetchModels(id, key); // throws ProviderError with a clean message
  } catch (e) {
    const status = e instanceof ProviderError ? e.status : 0;
    if (status === 401 || status === 403 || status === 400) throw new KeyChangeError(422, `${def.label} did not accept this key. Check that you copied all of it. It was not saved.`);
    if (status === 429) throw new KeyChangeError(502, `${def.label} is rate limiting requests right now, so the key could not be checked. It was not saved. Try again in a minute.`);
    throw new KeyChangeError(502, `Could not check the key with ${def.label}: ${scrub((e as Error).message, [key]).slice(0, 200)}. It was not saved.`);
  }
  try {
    await getKeyStore().set(id, key);
  } catch (e) {
    throw new KeyChangeError(500, `Could not store the key: ${scrub((e as Error).message, [key]).slice(0, 150)}`);
  }
  storeCache.set(id, key);
  modelCache.delete(id);
}

export async function removeKey(id: ProviderId): Promise<void> {
  const def = PROVIDERS[id];
  if (!def.cloud) throw new KeyChangeError(400, 'this provider does not use a key');
  const env = envKey(id);
  if (env) throw new KeyChangeError(409, `The key for ${def.label} comes from the environment variable ${env.envVar}. Remove it where it is set; this page cannot.`);
  try {
    await getKeyStore().delete(id);
  } catch (e) {
    throw new KeyChangeError(500, `Could not remove the key: ${scrub((e as Error).message).slice(0, 150)}`);
  }
  storeCache.delete(id);
  modelCache.delete(id);
  const s = readSettings();
  if (s.provider === id) writeSettings({ ...s, provider: 'local', model: null });
}

// ---------------------------------------------------------------- settings (no secrets)

export interface Settings {
  /** null until the user chooses once; then LRA_PROVIDER decides */
  provider: ProviderId | null;
  model: string | null;
  /** providers the user has confirmed receive their research */
  acknowledged: ProviderId[];
}

let memorySettings: Settings | null = null;
let cachedSettings: Settings | null = null;
const isolated = (): boolean => !!process.env.NODE_TEST_CONTEXT && !process.env.LRA_KEYS_FILE && !process.env.LRA_KEYSTORE;
export const settingsFile = (): string => join(configDir(), 'settings.json');
const EMPTY: Settings = { provider: null, model: null, acknowledged: [] };

export function readSettings(): Settings {
  if (isolated()) return (memorySettings ??= { ...EMPTY, acknowledged: [] });
  const f = settingsFile();
  if (cachedSettings && cachedFile === f) return cachedSettings;
  let s: Settings = { ...EMPTY, acknowledged: [] };
  if (existsSync(f)) {
    try {
      const j = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
      s = {
        provider: isProviderId(j.provider) ? j.provider : null,
        model: typeof j.model === 'string' && j.model ? j.model.slice(0, 200) : null,
        acknowledged: Array.isArray(j.acknowledged) ? j.acknowledged.filter((x): x is ProviderId => isProviderId(x) && x !== 'local') : [],
      };
    } catch {
      /* unreadable: start from the defaults */
    }
  }
  cachedFile = f;
  return (cachedSettings = s);
}
let cachedFile = '';

export function writeSettings(s: Settings): void {
  if (isolated()) {
    memorySettings = s;
    return;
  }
  writePrivate(settingsFile(), JSON.stringify(s, null, 2));
  cachedSettings = s;
  cachedFile = settingsFile();
}

/** Tests: forget what was read or written. */
export function resetSettings(): void {
  memorySettings = null;
  cachedSettings = null;
  cachedFile = '';
}

export function acknowledge(id: ProviderId): void {
  const s = readSettings();
  if (!s.acknowledged.includes(id)) writeSettings({ ...s, acknowledged: [...s.acknowledged, id] });
}

/** The provider and model used for the next run. Saved choice first, then LRA_PROVIDER / LRA_MODEL, then the local server. */
export function getActive(): { provider: ProviderId; model: string | null } {
  const s = readSettings();
  const envP = (process.env.LRA_PROVIDER ?? '').trim().toLowerCase();
  const provider: ProviderId = s.provider ?? (isProviderId(envP) ? envP : 'local');
  if (provider === 'local') return { provider, model: null };
  const model = s.provider === provider && s.model ? s.model : s.provider === null && envP === provider ? (process.env.LRA_MODEL || '').trim() || null : null;
  return { provider, model };
}

export function setActive(provider: ProviderId, model: string | null): void {
  writeSettings({ ...readSettings(), provider, model: provider === 'local' ? null : model });
}

// ---------------------------------------------------------------- model lists

export function authHeaders(id: ProviderId, key: string): Record<string, string> {
  if (id === 'anthropic') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  return { authorization: `Bearer ${key}` };
}

/** Message of an error body without the rest of it. */
export function errorText(text: string): string {
  try {
    const j = JSON.parse(text);
    const e = Array.isArray(j) ? j[0]?.error ?? j[0] : j?.error ?? j;
    const m = typeof e === 'string' ? e : e?.message;
    if (typeof m === 'string' && m) return m;
  } catch {
    /* not JSON */
  }
  return String(text).replace(/\s+/g, ' ').trim();
}

export interface ModelInfo {
  id: string;
  name?: string;
}

// Not a list of models: these only keep obviously non-chat families (embeddings, speech, images, moderation) out of the picker.
const NOT_CHAT = /(embed|whisper|tts|transcribe|dall-e|moderation|imagen|veo|aqa|image|audio|realtime|speech|^text-|babbage|davinci)/i;

async function fetchModels(id: ProviderId, key: string): Promise<ModelInfo[]> {
  const def = PROVIDERS[id];
  const url = baseUrl(id) + '/models' + (id === 'anthropic' ? '?limit=1000' : '');
  let r: Awaited<ReturnType<typeof httpText>>;
  try {
    r = await httpText(url, { timeoutMs: 20_000, headers: authHeaders(id, key) });
  } catch (e) {
    throw new ProviderError(0, scrub((e as Error).message, [key]));
  }
  if (r.status < 200 || r.status >= 300) throw new ProviderError(r.status, `${def.label} answered HTTP ${r.status}: ${scrub(errorText(r.text), [key]).slice(0, 200)}`);
  let j: { data?: { id?: unknown; display_name?: unknown }[]; models?: { name?: unknown }[] };
  try {
    j = JSON.parse(r.text);
  } catch {
    throw new ProviderError(502, `${def.label} returned a model list that is not JSON`);
  }
  const rows = Array.isArray(j.data) ? j.data : [];
  const out: ModelInfo[] = [];
  for (const m of rows) {
    let mid = typeof m.id === 'string' ? m.id : '';
    if (id === 'gemini') mid = mid.replace(/^models\//, '');
    if (!mid || mid.length > 200 || (id !== 'anthropic' && NOT_CHAT.test(mid))) continue;
    out.push(id === 'anthropic' && typeof m.display_name === 'string' ? { id: mid, name: m.display_name } : { id: mid });
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

const modelCache = new Map<string, { at: number; models: ModelInfo[] }>();
const MODELS_TTL_MS = 5 * 60_000;

/** The provider's own list of models (cached for a few minutes). */
export async function listModels(id: ProviderId, fresh = false): Promise<{ models: ModelInfo[]; cached: boolean }> {
  const k = await resolveKey(id);
  if (!k) throw new ProviderError(409, `No API key for ${PROVIDERS[id].label}. Add one under Providers.`);
  const hit = modelCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < MODELS_TTL_MS) return { models: hit.models, cached: true };
  const models = await fetchModels(id, k.key);
  modelCache.set(id, { at: Date.now(), models });
  return { models, cached: false };
}
