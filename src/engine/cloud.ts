// chat() for the cloud providers: OpenAI and Gemini speak OpenAI-style chat completions; Claude goes through an adapter
// for the Messages API that translates both ways, so the rest of the engine sees the same ChatMessage / ToolDef /
// ChatResult shapes whatever answers.
//
// PROJECT CONSTRAINT (deliberate deviation from the usual advice to use the Anthropic SDK): this project has zero
// dependencies by design, so the Messages API is called over plain HTTPS (headers x-api-key and anthropic-version),
// not through the SDK and not through Anthropic's OpenAI-compatible endpoint. The request goes through httpText()
// (node:http/https) rather than global fetch because fetch gives up on response headers after 5 minutes, which is too
// short for a long non-streaming completion.

import { httpText, parseArgs } from './llm.ts';
import type { ChatMessage, ChatResult, ToolCall, ToolDef, Usage } from './llm.ts';
import { PROVIDERS, authHeaders, baseUrl, errorText, resolveKey, scrub } from './providers.ts';
import type { ProviderId } from './providers.ts';

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

// ---------------------------------------------------------------- retry

const retryBaseMs = (): number => Number(process.env.WOA_RETRY_BASE_MS) || 1000;
const retryMax = (): number => (process.env.WOA_RETRY_MAX !== undefined && process.env.WOA_RETRY_MAX !== '' ? Math.max(0, Number(process.env.WOA_RETRY_MAX) || 0) : 3);
const MAX_WAIT_MS = 60_000;

/** Seconds ("2", "0.5") or an HTTP date. */
export function retryAfterMs(v: string | string[] | undefined, now = Date.now()): number | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return null;
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return Math.min(MAX_WAIT_MS, n * 1000);
  const d = Date.parse(s);
  return Number.isFinite(d) ? Math.min(MAX_WAIT_MS, Math.max(0, d - now)) : null;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason instanceof Error ? signal.reason : new Error('request aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal!.reason instanceof Error ? signal!.reason : new Error('request aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const TRANSIENT_NET = /^(ECONNRESET|EPIPE|EAI_AGAIN|ETIMEDOUT|socket hang up)/;

// ---------------------------------------------------------------- parameters a model may reject

interface ParamState {
  /** the model refuses `temperature` */
  noTemperature: boolean;
  /** index into TOKEN_PARAMS for this provider; past the end = send no cap */
  tokenIdx: number;
}
const learned = new Map<string, ParamState>();
const TOKEN_PARAMS: Record<string, string[]> = {
  // OpenAI replaced max_tokens by max_completion_tokens (reasoning models refuse the old name); Gemini documents max_tokens
  openai: ['max_completion_tokens', 'max_tokens'],
  gemini: ['max_tokens', 'max_completion_tokens'],
};
export function resetLearnedParams(): void {
  learned.clear();
}

/** The name of a request parameter the 400 body complains about, if it is one we can take away. */
function rejectedParam(text: string, candidates: string[]): string | null {
  const msg = errorText(text).toLowerCase();
  let paramField = '';
  try {
    const j = JSON.parse(text);
    const e = Array.isArray(j) ? j[0]?.error ?? j[0] : j?.error ?? j;
    if (typeof e?.param === 'string') paramField = e.param.toLowerCase();
  } catch {
    /* not JSON */
  }
  for (const c of candidates) if (paramField === c || new RegExp(`(^|[^a-z_])${c}([^a-z_]|$)`).test(msg)) return c;
  return null;
}

// ---------------------------------------------------------------- shared result helpers

function cleanContent(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

class ProviderHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- OpenAI-style (OpenAI, Gemini)

function openAiBody(o: { model: string; messages: ChatMessage[]; tools?: ToolDef[]; temperature?: number; maxTokens?: number }, id: ProviderId, ps: ParamState): Record<string, unknown> {
  const body: Record<string, unknown> = { model: o.model, messages: o.messages, stream: false };
  if (!ps.noTemperature) body.temperature = o.temperature ?? 0.3;
  const tp = (TOKEN_PARAMS[id] ?? [])[ps.tokenIdx];
  if (o.maxTokens && tp) body[tp] = o.maxTokens;
  if (o.tools?.length) {
    body.tools = o.tools;
    body.tool_choice = 'auto';
  }
  return body;
}

export function parseOpenAi(text: string, label: string): { content: string; toolCalls: ToolCall[]; finishReason: ChatResult['finishReason']; promptTokens?: number; completionTokens?: number } {
  let j: {
    choices?: { finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown; tool_calls?: unknown[] } }[];
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  };
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`${label} returned invalid JSON: ${scrub(text).slice(0, 200)}`);
  }
  const choice = j.choices?.[0];
  const msg = choice?.message;
  if (!msg) throw new Error(`${label} returned no message: ${scrub(text).slice(0, 200)}`);
  const content = cleanContent(typeof msg.content === 'string' ? msg.content : '');
  const toolCalls: ToolCall[] = [];
  for (const [i, tc] of (msg.tool_calls ?? []).entries()) {
    const t = tc as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof t.function?.name === 'string' ? t.function.name : '';
    if (!name) continue;
    toolCalls.push({ id: typeof t.id === 'string' && t.id ? t.id : `call_${i}`, name, args: parseArgs(t.function?.arguments) });
  }
  const fr = choice?.finish_reason;
  let finishReason: ChatResult['finishReason'] = toolCalls.length ? 'tool_calls' : 'stop';
  if (typeof msg.refusal === 'string' && msg.refusal && !content && !toolCalls.length) finishReason = 'refusal';
  else if (fr === 'content_filter') finishReason = 'refusal';
  else if (fr === 'length') {
    finishReason = 'length';
    toolCalls.length = 0; // a call cut off by the cap has incomplete arguments: never run it
  }
  return { content, toolCalls, finishReason, promptTokens: num(j.usage?.prompt_tokens), completionTokens: num(j.usage?.completion_tokens) };
}

// ---------------------------------------------------------------- Claude (Messages API)

interface AnthropicBlock {
  type: string;
  [k: string]: unknown;
}
interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: AnthropicBlock[];
}

/** System messages go to the top-level `system`; tool calls become tool_use blocks, tool results tool_result blocks in a user turn. */
export function toAnthropic(messages: ChatMessage[]): { system: string; messages: AnthropicMessage[] } {
  const system: string[] = [];
  const out: AnthropicMessage[] = [];
  const push = (role: 'user' | 'assistant', blocks: AnthropicBlock[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks); // consecutive turns of one role are one turn
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content) system.push(m.content);
    } else if (m.role === 'user') {
      push('user', m.content ? [{ type: 'text', text: m.content }] : []);
    } else if (m.role === 'assistant') {
      const blocks: AnthropicBlock[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls ?? []) blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '(empty reply)' }]);
    } else if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content ?? '' }]);
    }
  }
  // tool_result blocks must come first in their user turn
  for (const m of out) if (m.role === 'user') m.content.sort((a, b) => Number(b.type === 'tool_result') - Number(a.type === 'tool_result'));
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '(start)' }] });
  return { system: system.join('\n\n'), messages: out };
}

function anthropicBody(o: { model: string; messages: ChatMessage[]; tools?: ToolDef[]; temperature?: number; maxTokens?: number }, ps: ParamState): Record<string, unknown> {
  const t = toAnthropic(o.messages);
  const body: Record<string, unknown> = {
    model: o.model,
    max_tokens: o.maxTokens && o.maxTokens > 0 ? o.maxTokens : 16000, // required by the API; non-streaming, so kept below the SDK timeout threshold
    messages: t.messages,
  };
  if (t.system) body.system = t.system;
  if (!ps.noTemperature) body.temperature = Math.min(1, Math.max(0, o.temperature ?? 0.3));
  if (o.tools?.length) {
    body.tools = o.tools.map((d) => ({ name: d.function.name, description: d.function.description, input_schema: d.function.parameters }));
    body.tool_choice = { type: 'auto' }; // never a forced choice: newer models refuse it
  }
  return body;
}

function parseAnthropic(text: string): { content: string; toolCalls: ToolCall[]; finishReason: ChatResult['finishReason']; promptTokens?: number; completionTokens?: number } {
  let j: { content?: AnthropicBlock[]; stop_reason?: unknown; usage?: Record<string, unknown> };
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`Claude returned invalid JSON: ${scrub(text).slice(0, 200)}`);
  }
  if (!Array.isArray(j.content)) throw new Error(`Claude returned no content: ${scrub(text).slice(0, 200)}`);
  let content = '';
  const toolCalls: ToolCall[] = [];
  for (const b of j.content) {
    if (b.type === 'text' && typeof b.text === 'string') content += b.text;
    else if (b.type === 'tool_use' && typeof b.name === 'string') {
      const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? (b.input as Record<string, unknown>) : {};
      toolCalls.push({ id: typeof b.id === 'string' && b.id ? b.id : `call_${toolCalls.length}`, name: b.name, args: input });
    } // thinking blocks are not part of the answer
  }
  content = cleanContent(content);
  let finishReason: ChatResult['finishReason'] = toolCalls.length ? 'tool_calls' : 'stop';
  if (j.stop_reason === 'refusal') {
    finishReason = 'refusal';
    toolCalls.length = 0;
  } else if (j.stop_reason === 'max_tokens') {
    finishReason = 'length';
    toolCalls.length = 0; // the last tool_use may be cut off: never run it
  }
  const u = j.usage ?? {};
  // input_tokens counts only what was not served from or written to the prompt cache
  const parts = [num(u.input_tokens), num(u.cache_creation_input_tokens), num(u.cache_read_input_tokens)];
  const promptTokens = parts.some((p) => p !== undefined) ? parts.reduce<number>((a, p) => a + (p ?? 0), 0) : undefined;
  return { content, toolCalls, finishReason, promptTokens, completionTokens: num(u.output_tokens) };
}

// ---------------------------------------------------------------- the one entry point

export async function cloudChat(o: {
  provider: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  onUsage?: (u: Usage) => void;
  signal?: AbortSignal;
}): Promise<ChatResult> {
  const id = o.provider as ProviderId;
  const def = PROVIDERS[id];
  if (!def || !def.cloud) throw new Error(`unknown provider "${o.provider}"`);
  const k = await resolveKey(id);
  if (!k) throw new Error(`No API key for ${def.label}. Add one under Providers.`);
  const url = baseUrl(id) + (id === 'anthropic' ? '/messages' : '/chat/completions');
  const lk = `${id}|${o.model}`;
  const ps = learned.get(lk) ?? { noTemperature: false, tokenIdx: 0 };
  learned.set(lk, ps);
  const t0 = Date.now();
  let retries = 0;
  let adjusts = 0;
  for (;;) {
    const body = id === 'anthropic' ? anthropicBody(o, ps) : openAiBody(o, id, ps);
    let r: Awaited<ReturnType<typeof httpText>> | null = null;
    let netErr = '';
    try {
      r = await httpText(url, {
        method: 'POST',
        body: JSON.stringify(body),
        timeoutMs: o.timeoutMs ?? 10 * 60 * 1000,
        signal: o.signal,
        headers: authHeaders(id, k.key),
      });
    } catch (e) {
      if (o.signal?.aborted) throw o.signal.reason instanceof Error ? o.signal.reason : e;
      netErr = scrub((e as Error).message, [k.key]);
      if (!TRANSIENT_NET.test(netErr) || retries >= retryMax()) throw new Error(`${def.label} request failed: ${netErr}`);
    }
    if (r && r.status >= 200 && r.status < 300) {
      const p = id === 'anthropic' ? parseAnthropic(r.text) : parseOpenAi(r.text, def.label);
      const usage: Usage = { model: o.model, provider: id, promptTokens: p.promptTokens, completionTokens: p.completionTokens, ms: Date.now() - t0 };
      o.onUsage?.(usage);
      return { content: p.content, toolCalls: p.toolCalls, usage, finishReason: p.finishReason };
    }
    if (r && r.status === 400 && adjusts < 4) {
      // a 400 that names a parameter this model does not take: leave it out and ask again (and remember, so later calls skip it)
      const names = id === 'anthropic' ? ['temperature'] : ['temperature', ...(TOKEN_PARAMS[id] ?? [])];
      const named = rejectedParam(r.text, names);
      if (named === 'temperature' && !ps.noTemperature) {
        ps.noTemperature = true;
        adjusts++;
        continue;
      }
      const cur = (TOKEN_PARAMS[id] ?? [])[ps.tokenIdx];
      if (named && named === cur && o.maxTokens) {
        ps.tokenIdx++;
        adjusts++;
        continue;
      }
    }
    const transient = !r || r.status === 429 || r.status >= 500;
    if (transient && retries < retryMax()) {
      const wait = (r ? retryAfterMs(r.headers['retry-after']) : null) ?? Math.min(MAX_WAIT_MS, retryBaseMs() * 2 ** retries + Math.random() * retryBaseMs() * 0.25);
      retries++;
      await sleepAbortable(wait, o.signal);
      continue;
    }
    const status = r ? r.status : 0;
    const detail = scrub(errorText(r ? r.text : netErr), [k.key]).slice(0, 300);
    const hint = status === 401 || status === 403 ? ' The key was not accepted; check it under Providers.' : status === 429 ? ' Rate limit or quota reached.' : '';
    throw new ProviderHttpError(status, `${def.label} answered HTTP ${status}: ${detail}.${hint}`.replace(/\.\.$/, '.'));
  }
}
