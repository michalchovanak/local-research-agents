// Inference parameters the person may set for every model call: a temperature and a cap on the reply length.
//
// Both are optional. Without them the engine's own values apply: a temperature chosen by the kind of work (0.2 for replies
// that must be JSON, 0.3 as the default and for report sections, 0.4 in one writing step) and a reply cap only where the
// engine sets one. A temperature that is set replaces the engine's everywhere; some models come with a recommended one.
// A cap that is set applies to every call, and where the engine has its own cap the smaller of the two is used.
// The context window and the other sampling options stay with the model server.

type Env = Record<string, string | undefined>;

export const TEMPERATURE_MAX = 2;
export const MAX_TOKENS_MIN = 256;
export const MAX_TOKENS_MAX = 200_000;

/** LRA_TEMPERATURE as a number from 0 to 2, or null when it is not set or not usable. */
export function temperatureSetting(env: Env = process.env): number | null {
  const raw = (env.LRA_TEMPERATURE ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 0 && n <= TEMPERATURE_MAX ? n : null;
}

/** LRA_MAX_REPLY as a whole number of tokens, or null when it is not set or not usable. */
export function maxTokensSetting(env: Env = process.env): number | null {
  const raw = (env.LRA_MAX_REPLY ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= MAX_TOKENS_MIN && n <= MAX_TOKENS_MAX ? n : null;
}

/** The call's options with the person's settings applied (the same object when nothing is set). */
export function withInference<T extends { temperature?: number; maxTokens?: number }>(o: T, env: Env = process.env): T {
  const t = temperatureSetting(env);
  const m = maxTokensSetting(env);
  if (t === null && m === null) return o;
  const out = { ...o };
  if (t !== null) out.temperature = t;
  if (m !== null) out.maxTokens = o.maxTokens && o.maxTokens > 0 ? Math.min(o.maxTokens, m) : m;
  return out;
}
