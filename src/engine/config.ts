// Optional `lra.config` in the project folder (managed mode only): plain KEY=VALUE lines, never executed.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentDef } from './types.ts';

/** Only these keys are read from the file; anything else is ignored. */
export const CONFIG_KEYS = ['LRA_PROVIDER', 'LRA_MODEL', 'LRA_SEARCH', 'LRA_SEARCH_FALLBACK', 'LRA_SEARXNG_URL', 'LRA_SEARXNG_CONTAINER', 'LRA_LLM_URL', 'LRA_LOCAL_SERVER', 'LRA_LOCAL_MODEL', 'LRA_LMS_BIN', 'LRA_AGENT_NAMES', 'LRA_PARALLEL', 'LRA_FOLLOWUPS', 'LRA_MODERATOR', 'LRA_INTAKE_WAIT', 'LRA_HUMAN_NAME', 'LRA_EXTRA_SOURCES', 'LRA_TEMPERATURE', 'LRA_MAX_REPLY'] as const;

/** Parse KEY=VALUE lines. Supports `#` comment lines, blank lines, an optional `export `, and one pair of "..." or '...'. */
export function parseConfig(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '').trim(); // trailing comment on an unquoted value
    if (/[\u0000-\u001f]/.test(v)) continue;
    out[m[1]] = v;
  }
  return out;
}

/** Keys whose value the file supplied to the environment (as opposed to a variable set outside the file, which wins and is "locked"). */
export const fileSupplied = new Set<string>();

/** Where lra.config lives: LRA_CONFIG if set, else the project folder. Tests never get the real file: without LRA_CONFIG they get a throw-away path. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LRA_CONFIG) return env.LRA_CONFIG;
  if (env.NODE_TEST_CONTEXT) return join(tmpdir(), `woa-test-config-${process.pid}`);
  return fileURLToPath(new URL('../../lra.config', import.meta.url));
}

/** Apply the allowed keys of the file to `env`; a variable that is already set (non-empty) wins. Returns the keys applied. */
export function loadConfigFile(path: string, env: NodeJS.ProcessEnv = process.env, supplied: Set<string> = fileSupplied): string[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const applied: string[] = [];
  const parsed = parseConfig(text);
  for (const k of CONFIG_KEYS) {
    if (parsed[k] && !env[k]) {
      env[k] = parsed[k];
      supplied.add(k);
      applied.push(k);
    }
  }
  return applied;
}

/** A value as it is written to the file: bare when it is plain, else in double quotes. Throws on a value the parser could not read back. */
export function formatConfigValue(v: string): string {
  if (/[\u0000-\u001f"]/.test(v)) throw new Error('value cannot be written to the config file');
  return /^[A-Za-z0-9_.:\/@+-]+$/.test(v) ? v : `"${v}"`;
}

/**
 * The text of a config file with `updates` applied: a key that is there is changed in place (a repeated key keeps only its first line,
 * since the last one would win), a key set to null is removed, a new key is appended. Comments, blank lines, unknown lines
 * and the order of everything else are kept exactly.
 */
export function updateConfigText(text: string, updates: Record<string, string | null>): string {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const done = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const m = /^(\s*(?:export\s+)?)([A-Z][A-Z0-9_]*)(\s*=)/.exec(line);
    if (!m || !Object.hasOwn(updates, m[2])) { out.push(line); continue; }
    const key = m[2];
    const v = updates[key];
    if (v === null || done.has(key)) continue;
    done.add(key);
    out.push(`${m[1]}${key}=${formatConfigValue(v)}`);
  }
  for (const [key, v] of Object.entries(updates)) if (v !== null && !done.has(key)) out.push(`${key}=${formatConfigValue(v)}`);
  return out.length ? out.join(eol) + eol : '';
}

/** Write `text` to `path` through a temporary file in the same folder, so a reader never sees half a file. */
export function writeConfigFile(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: existsSync(path) ? undefined : 0o644 });
  renameSync(tmp, path);
}

/** Parse `scout-a=Name,scout-b=Name,...` into id -> display name. Unknown ids are ignored by `namedAgents`; names are trimmed and capped at 24 characters. */
export function parseAgentNames(spec: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(spec ?? '').split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const id = part.slice(0, i).trim();
    const name = part.slice(i + 1).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24).trim();
    if (id && name) out[id] = name;
  }
  return out;
}

/** The default agents with display names overridden by `spec` (the LRA_AGENT_NAMES form). Ids, roles and colours never change. */
export function namedAgents(base: readonly AgentDef[], spec: string | undefined): AgentDef[] {
  const names = parseAgentNames(spec);
  return base.map((a) => ({ ...a, name: Object.hasOwn(names, a.id) ? names[a.id] : a.name }));
}
