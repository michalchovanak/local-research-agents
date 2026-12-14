// The settings the Settings page can change, kept in lra.config (plain KEY=VALUE, git-ignored, never a secret).
//
// A strict whitelist: every key here has a validator and a way back to its raw text; nothing else is ever written.
// Precedence is unchanged: a variable set outside the file wins and the setting is "locked". Most settings are read by the
// engine from the environment on every call, so a write also updates the environment and takes effect on the next run
// (writes are refused while a run is active). The search engine is chosen once, when the app starts its services: it
// applies after a restart. Keys the file supplies are re-read at the start of every run, so editing the file by hand works too.

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { CONFIG_KEYS, configPath, fileSupplied, formatConfigValue, parseAgentNames, parseConfig, updateConfigText, writeConfigFile } from './config.ts';
import { followupLimit } from './followups.ts';
import { moderatorEnabled } from './moderator.ts';
import { parallelism } from './parallel.ts';
import { MAX_INTAKE_WAIT_SEC, humanName, intakeWaitDefault } from './human.ts';
import { LOCAL_SERVERS, normalizeBaseUrl, parseLocalServer } from './local-server.ts';
import { EXTRA_SOURCES, enabledSources } from './sources.ts';
import { AGENTS } from './types.ts';
import { chosenEngine } from './services.ts';
import { fallbackEnabled } from './tools.ts';
import { MAX_TOKENS_MAX, MAX_TOKENS_MIN, TEMPERATURE_MAX, maxTokensSetting, temperatureSetting } from './inference.ts';

export type Apply = 'next-run' | 'restart';
type Env = Record<string, string | undefined>;
type Check<T> = { ok: true; value: T } | { ok: false; error: string };

interface Def<T = unknown> {
  key: (typeof CONFIG_KEYS)[number];
  apply: Apply;
  default: T;
  /** the value the engine would read from this raw text */
  fromRaw(raw: string): T;
  /** the request value, checked (`current` is what is saved now, for settings made of several parts) */
  check(input: unknown, current: T): Check<T>;
  /** raw text for the file, or null to remove the line (the default applies) */
  toRaw(v: T): string | null;
}

const ctl = /[\u0000-\u001f\u007f]/;
const intIn = (name: string, min: number, max: number) => (input: unknown): Check<number> =>
  typeof input === 'number' && Number.isInteger(input) && input >= min && input <= max ? { ok: true, value: input } : { ok: false, error: `${name} must be a whole number from ${min} to ${max}` };
const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const MAX_AGENT_NAME = 24;
export const MAX_HUMAN_NAME = 40;
const AGENT_IDS = AGENTS.map((a) => a.id);

function namesFromRaw(raw: string): Record<string, string> {
  const m = parseAgentNames(raw);
  return Object.fromEntries(AGENTS.map((a) => [a.id, Object.hasOwn(m, a.id) ? m[a.id] : a.name]));
}

const DEFS: Def[] = [
  {
    key: 'LRA_LOCAL_SERVER', apply: 'next-run', default: 'lmstudio',
    fromRaw: (raw) => parseLocalServer(raw),
    check: (i) => (typeof i === 'string' && (LOCAL_SERVERS as readonly string[]).includes(i) ? { ok: true, value: i } : { ok: false, error: `the local model server must be one of: ${LOCAL_SERVERS.join(', ')}` }),
    toRaw: (v) => (v === 'lmstudio' ? null : String(v)),
  } satisfies Def<string> as Def,
  {
    // the address of the local server; empty = the default address of the selected server
    key: 'LRA_LLM_URL', apply: 'next-run', default: '',
    fromRaw: (raw) => raw.trim().replace(/\/+$/, ''),
    check(input) {
      if (typeof input !== 'string') return { ok: false, error: 'the server address must be text' };
      if (!input.trim()) return { ok: true, value: '' };
      const url = normalizeBaseUrl(input);
      return url ? { ok: true, value: url } : { ok: false, error: 'the server address must look like http://localhost:11434/v1 (http or https, no user name, password or query)' };
    },
    toRaw: (v) => v || null,
  } satisfies Def<string> as Def,
  {
    // the model to use on a connected server that lists several (Ollama, llama.cpp, another server)
    key: 'LRA_LOCAL_MODEL', apply: 'next-run', default: '',
    fromRaw: (raw) => raw.trim(),
    check(input) {
      if (typeof input !== 'string') return { ok: false, error: 'the model must be text' };
      const m = input.trim();
      if (ctl.test(m) || m.includes('"')) return { ok: false, error: 'the model name cannot contain quotes or control characters' };
      if (m.length > 200) return { ok: false, error: 'the model name can be at most 200 characters' };
      return { ok: true, value: m };
    },
    toRaw: (v) => v || null,
  } satisfies Def<string> as Def,
  {
    key: 'LRA_FOLLOWUPS', apply: 'next-run', default: 2,
    fromRaw: (raw) => followupLimit({ LRA_FOLLOWUPS: raw }),
    check: intIn('follow-up questions', 0, 2),
    toRaw: (v) => String(v),
  } satisfies Def<number> as Def,
  {
    key: 'LRA_MODERATOR', apply: 'next-run', default: true,
    fromRaw: (raw) => moderatorEnabled({ LRA_MODERATOR: raw }),
    check: (i) => (typeof i === 'boolean' ? { ok: true, value: i } : { ok: false, error: 'the unused-findings step must be true or false' }),
    toRaw: (v) => (v ? '1' : '0'),
  } satisfies Def<boolean> as Def,
  {
    key: 'LRA_PARALLEL', apply: 'next-run', default: 2,
    fromRaw: (raw) => parallelism({ LRA_PARALLEL: raw }),
    check: intIn('parallel lanes', 1, 4),
    toRaw: (v) => String(v),
  } satisfies Def<number> as Def,
  {
    key: 'LRA_AGENT_NAMES', apply: 'next-run', default: Object.fromEntries(AGENTS.map((a) => [a.id, a.name])),
    fromRaw: namesFromRaw,
    check(input, current: Record<string, string>) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'names must be an object of agent id to name' };
      const next = { ...current };
      for (const [id, v] of Object.entries(input)) {
        if (!AGENT_IDS.includes(id)) return { ok: false, error: `unknown agent "${id.slice(0, 40)}"` };
        if (typeof v !== 'string') return { ok: false, error: `the name of ${id} must be text` };
        const name = v.trim();
        if (ctl.test(name) || /["',]/.test(name)) return { ok: false, error: `the name of ${id} cannot contain quotes, commas or control characters` };
        if (name.length > MAX_AGENT_NAME) return { ok: false, error: `the name of ${id} can be at most ${MAX_AGENT_NAME} characters` };
        next[id] = name || (AGENTS.find((a) => a.id === id) as { name: string }).name;
      }
      return { ok: true, value: next };
    },
    toRaw(v: Record<string, string>) {
      const parts = AGENTS.filter((a) => v[a.id] && v[a.id] !== a.name).map((a) => `${a.id}=${v[a.id]}`);
      return parts.length ? parts.join(',') : null;
    },
  } satisfies Def<Record<string, string>> as Def,
  {
    key: 'LRA_HUMAN_NAME', apply: 'next-run', default: 'You',
    fromRaw: (raw) => humanName({ LRA_HUMAN_NAME: raw }),
    check(input) {
      if (typeof input !== 'string') return { ok: false, error: 'your name must be text' };
      const n = input.trim();
      if (ctl.test(n) || n.includes('"')) return { ok: false, error: 'your name cannot contain quotes or control characters' };
      if (n.length > MAX_HUMAN_NAME) return { ok: false, error: `your name can be at most ${MAX_HUMAN_NAME} characters` };
      return { ok: true, value: n || 'You' };
    },
    toRaw: (v) => (v === 'You' ? null : String(v)),
  } satisfies Def<string> as Def,
  {
    key: 'LRA_INTAKE_WAIT', apply: 'next-run', default: 120,
    fromRaw: (raw) => intakeWaitDefault(null, { LRA_INTAKE_WAIT: raw }),
    check: intIn('the wait', 0, MAX_INTAKE_WAIT_SEC),
    toRaw: (v) => String(v),
  } satisfies Def<number> as Def,
  {
    key: 'LRA_SEARCH', apply: 'restart', default: 'ddg',
    fromRaw: (raw) => chosenEngine({ LRA_SEARCH: raw }),
    check: (i) => (i === 'searxng' || i === 'ddg' || i === 'brave' ? { ok: true, value: i } : { ok: false, error: 'the search engine must be "searxng", "brave" or "ddg"' }),
    toRaw: (v) => String(v),
  } satisfies Def<string> as Def,
  {
    key: 'LRA_SEARCH_FALLBACK', apply: 'next-run', default: true,
    fromRaw: (raw) => fallbackEnabled({ LRA_SEARCH_FALLBACK: raw }),
    check: (i) => (typeof i === 'boolean' ? { ok: true, value: i } : { ok: false, error: 'the search fallback must be true or false' }),
    toRaw: (v) => (v ? null : '0'),
  } satisfies Def<boolean> as Def,
  {
    key: 'LRA_EXTRA_SOURCES', apply: 'next-run', default: [...EXTRA_SOURCES],
    fromRaw: (raw) => enabledSources(raw),
    // on or off for all of them; a partial list can only be written by hand in the file
    check: (i, cur: string[]) => (typeof i === 'boolean' ? { ok: true, value: i ? (cur.length ? cur : [...EXTRA_SOURCES]) : [] } : { ok: false, error: 'extra sources must be true or false' }),
    toRaw: (v: string[]) => (v.length === EXTRA_SOURCES.length ? null : v.length ? v.join(',') : 'none'),
  } satisfies Def<string[]> as Def,
  {
    // null = not set: the engine's own temperature for each kind of work applies
    key: 'LRA_TEMPERATURE', apply: 'next-run', default: null,
    fromRaw: (raw) => temperatureSetting({ LRA_TEMPERATURE: raw }),
    check: (i) => (typeof i === 'number' && Number.isFinite(i) && i >= 0 && i <= TEMPERATURE_MAX ? { ok: true, value: Math.round(i * 100) / 100 } : { ok: false, error: `the temperature must be a number from 0 to ${TEMPERATURE_MAX}, or empty` }),
    toRaw: (v) => (v === null ? null : String(v)),
  } satisfies Def<number | null> as Def,
  {
    // null = not set: a reply is capped only where the engine caps it
    key: 'LRA_MAX_REPLY', apply: 'next-run', default: null,
    fromRaw: (raw) => maxTokensSetting({ LRA_MAX_REPLY: raw }),
    check: (i) => (typeof i === 'number' && Number.isInteger(i) && i >= MAX_TOKENS_MIN && i <= MAX_TOKENS_MAX ? { ok: true, value: i } : { ok: false, error: `the longest reply must be a whole number of tokens from ${MAX_TOKENS_MIN} to ${MAX_TOKENS_MAX}, or empty` }),
    toRaw: (v) => (v === null ? null : String(v)),
  } satisfies Def<number | null> as Def,
];

export const SETTING_KEYS = DEFS.map((d) => d.key) as string[];

export interface SettingsCtx {
  path: string;
  env: NodeJS.ProcessEnv;
  supplied: Set<string>;
}
export const defaultCtx = (): SettingsCtx => ({ path: configPath(), env: process.env, supplied: fileSupplied });

const readText = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

const envRaw = (ctx: SettingsCtx, key: string): string | null => {
  const v = ctx.env[key];
  return v !== undefined && v.trim() !== '' ? v : null;
};
/** A variable set outside the file (the file only fills in what the environment lacks). */
const isLocked = (ctx: SettingsCtx, key: string): boolean => envRaw(ctx, key) !== null && !ctx.supplied.has(key);

/**
 * Bring the environment in line with the file for the settings the engine reads on every call, except what is locked.
 * Called at the start of each run, so editing lra.config by hand also needs no restart.
 */
export function syncEnv(ctx: SettingsCtx = defaultCtx()): void {
  const parsed = parseConfig(readText(ctx.path));
  for (const d of DEFS) {
    if (d.apply !== 'next-run' || isLocked(ctx, d.key)) continue;
    const raw = parsed[d.key];
    if (raw) {
      ctx.env[d.key] = raw;
      ctx.supplied.add(d.key);
    } else if (ctx.supplied.has(d.key)) {
      delete ctx.env[d.key];
      ctx.supplied.delete(d.key);
    }
  }
}

export interface SettingState {
  /** what the page shows: the environment's value when locked, else what is saved (or the default) */
  value: unknown;
  default: unknown;
  apply: Apply;
  source: 'env' | 'file' | 'default';
  locked: boolean;
  lockedReason?: string;
  /** saved, but only used after the app is restarted */
  pendingRestart: boolean;
}

export interface SettingsSnapshot {
  file: { name: string; exists: boolean; /** the file is read at start-up and at the start of each run */ read: boolean };
  agents: { id: string; role: string; defaultName: string }[];
  limits: { agentName: number; humanName: number; intakeWait: number; temperatureMax: number; maxTokensMin: number; maxTokensMax: number };
  settings: Record<string, SettingState>;
}

/** `fileRead`: this server reads the file (managed mode, or an explicit LRA_CONFIG); else a change applies to this session only. */
export function readSettings(ctx: SettingsCtx = defaultCtx(), fileRead = false): SettingsSnapshot {
  const text = readText(ctx.path);
  const parsed = parseConfig(text);
  const settings: Record<string, SettingState> = {};
  for (const d of DEFS) {
    const locked = isLocked(ctx, d.key);
    const env = envRaw(ctx, d.key);
    const effective = env !== null ? d.fromRaw(env) : d.default;
    const inFile = parsed[d.key] !== undefined && parsed[d.key] !== '';
    const saved = inFile ? d.fromRaw(parsed[d.key]) : d.default;
    const value = locked ? effective : saved;
    const s: SettingState = {
      value,
      default: d.default,
      apply: d.apply,
      source: locked ? 'env' : inFile ? 'file' : 'default',
      locked,
      pendingRestart: d.apply === 'restart' && !locked && !sameValue(saved, effective),
    };
    if (locked) s.lockedReason = `Set by the environment variable ${d.key}, which wins over lra.config. Remove it where it is set and restart the app to change it here.`;
    settings[d.key] = s;
  }
  return {
    file: { name: basename(ctx.path), exists: existsSync(ctx.path), read: fileRead },
    agents: AGENTS.map((a) => ({ id: a.id, role: a.role, defaultName: a.name })),
    limits: { agentName: MAX_AGENT_NAME, humanName: MAX_HUMAN_NAME, intakeWait: MAX_INTAKE_WAIT_SEC, temperatureMax: TEMPERATURE_MAX, maxTokensMin: MAX_TOKENS_MIN, maxTokensMax: MAX_TOKENS_MAX },
    settings,
  };
}

export class SettingsError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Validate every value, then write them all (or none). A value of null puts a setting back to its default (the line leaves
 * the file). Unknown keys and locked settings are refused. Returns the keys that changed.
 */
export function writeSettings(input: unknown, ctx: SettingsCtx = defaultCtx(), fileRead = false): { snapshot: SettingsSnapshot; changed: string[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new SettingsError(400, 'send an object of setting names and values');
  const text = readText(ctx.path);
  const parsed = parseConfig(text);
  const updates: Record<string, string | null> = {};
  for (const [key, v] of Object.entries(input)) {
    const d = DEFS.find((x) => x.key === key);
    if (!d) throw new SettingsError(400, `"${key.slice(0, 40)}" is not a setting that can be changed here`);
    if (isLocked(ctx, key)) throw new SettingsError(409, `${key} is set by an environment variable, which takes precedence over lra.config`);
    if (v === null) { updates[key] = null; continue; }
    const current = parsed[key] ? d.fromRaw(parsed[key]) : d.default;
    const r = d.check(v, current);
    if (!r.ok) throw new SettingsError(400, r.error);
    updates[key] = d.toRaw(r.value);
    if (updates[key] !== null) formatConfigValue(updates[key] as string); // throws when it could not be read back
  }
  const changed = Object.keys(updates).filter((k) => (updates[k] ?? undefined) !== parsed[k]);
  if (changed.length) {
    try {
      writeConfigFile(ctx.path, updateConfigText(text, updates));
    } catch {
      throw new SettingsError(500, `could not write ${basename(ctx.path)}`);
    }
  }
  // settings read on every call take effect at once; the search engine waits for a restart
  for (const k of Object.keys(updates)) {
    const d = DEFS.find((x) => x.key === k) as Def;
    if (d.apply !== 'next-run') continue;
    const raw = updates[k];
    if (raw === null) { delete ctx.env[k]; ctx.supplied.delete(k); }
    else { ctx.env[k] = raw; ctx.supplied.add(k); }
  }
  return { snapshot: readSettings(ctx, fileRead), changed };
}
