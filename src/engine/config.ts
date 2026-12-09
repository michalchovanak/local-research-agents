// Optional `woa.config` in the project folder (managed mode only): plain KEY=VALUE lines, never executed.

import { readFileSync } from 'node:fs';
import type { AgentDef } from './types.ts';

/** Only these keys are read from the file; anything else is ignored. */
export const CONFIG_KEYS = ['WOA_MODEL', 'WOA_SEARCH', 'WOA_SEARXNG_URL', 'WOA_SEARXNG_CONTAINER', 'WOA_LLM_URL', 'WOA_LMS_BIN', 'WOA_AGENT_NAMES', 'WOA_PARALLEL', 'WOA_INTAKE_WAIT', 'WOA_HUMAN_NAME'] as const;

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

/** Apply the allowed keys of the file to `env`; a variable that is already set (non-empty) wins. Returns the keys applied. */
export function loadConfigFile(path: string, env: NodeJS.ProcessEnv = process.env): string[] {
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
      applied.push(k);
    }
  }
  return applied;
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

/** The default agents with display names overridden by `spec` (the WOA_AGENT_NAMES form). Ids, roles and colours never change. */
export function namedAgents(base: readonly AgentDef[], spec: string | undefined): AgentDef[] {
  const names = parseAgentNames(spec);
  return base.map((a) => ({ ...a, name: Object.hasOwn(names, a.id) ? names[a.id] : a.name }));
}
