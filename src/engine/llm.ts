// OpenAI-compatible chat completions client (non-streaming, tool calling via `tools`).
// Uses node:http directly: the built-in fetch has a 5 minute headers timeout that
// is too short for slow local models.

import http from 'node:http';
import https from 'node:https';
import { extractJson } from './json.ts';
import { cloudChat } from './cloud.ts';
import { localBaseUrl } from './local-server.ts';

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface ToolDef {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Usage {
  model: string;
  /** undefined when the server did not report it */
  promptTokens?: number;
  completionTokens?: number;
  /** which provider answered (absent for the local server) */
  provider?: string;
  /** wall-clock ms of the whole completion request */
  ms: number;
  /** the most completion requests of this process that were in flight at once while this one ran (1 = it ran alone) */
  concurrent?: number;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  usage: Usage;
  /** why the model stopped, when the server said: 'length' = cut off by the token cap (tool calls are then dropped), 'refusal' = the provider declined */
  finishReason?: 'stop' | 'tool_calls' | 'length' | 'refusal';
}

export function llmUrl(): string {
  return localBaseUrl();
}

export function httpText(
  url: string,
  o: { method?: string; body?: string; timeoutMs: number; signal?: AbortSignal; headers?: Record<string, string> },
): Promise<{ status: number; text: string; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      reject(new Error(`invalid URL: ${url}`));
      return;
    }
    const lib = u.protocol === 'https:' ? https : http;
    let timedOut = false;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, o.timeoutMs);
    const headers: Record<string, string> = { accept: 'application/json', ...(o.headers ?? {}) };
    if (o.body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(o.body));
    }
    const onAbort = () => ac.abort();
    const done = () => {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    };
    if (o.signal) {
      if (o.signal.aborted) onAbort();
      else o.signal.addEventListener('abort', onAbort, { once: true });
    }
    const fail = (e: unknown) => {
      done();
      if (o.signal?.aborted && !timedOut) {
        // a cancelled request: surface the reason (a RunAbort for stop, time limit or a failed sibling lane)
        reject(o.signal.reason instanceof Error ? o.signal.reason : new Error('request aborted'));
        return;
      }
      const err = e as NodeJS.ErrnoException & { cause?: { code?: string } };
      if (timedOut) reject(new Error(`timed out after ${Math.round(o.timeoutMs / 1000)}s`));
      else reject(new Error(err.code || err.cause?.code || err.message || String(e)));
    };
    const req = lib.request(u, { method: o.method ?? 'GET', headers, signal: ac.signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        done();
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers });
      });
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(o.body);
  });
}

/** Quick probe of {local base URL}/models. */
export async function probeModels(timeoutMs = 2000): Promise<{ reachable: boolean; models: string[] }> {
  try {
    const r = await httpText(llmUrl() + '/models', { timeoutMs });
    if (r.status < 200 || r.status >= 300) return { reachable: false, models: [] };
    const j = JSON.parse(r.text) as { data?: { id?: unknown }[] };
    const models = (j.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
    return { reachable: true, models };
  } catch {
    return { reachable: false, models: [] };
  }
}

export function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through to tolerant extraction */
  }
  const v = extractJson(raw);
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** completion requests currently in flight in this process (to tell how many shared the model while one ran) */
const inFlight = new Set<{ peak: number }>();

export async function chat(o: {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  temperature?: number;
  /** cap on the completion length (only sent when set) */
  maxTokens?: number;
  timeoutMs?: number;
  /** called after every successful completion */
  onUsage?: (u: Usage) => void;
  /** aborts the request; the signal's reason (a RunAbort) is thrown as it is */
  signal?: AbortSignal;
  /** which provider answers: 'local' (default, the OpenAI-compatible local server: LM Studio or Splash) or a cloud provider id */
  provider?: string;
}): Promise<ChatResult> {
  if (o.provider && o.provider !== 'local') return cloudChat({ ...o, provider: o.provider });
  const body: Record<string, unknown> = {
    model: o.model,
    messages: o.messages,
    temperature: o.temperature ?? 0.3,
    stream: false,
  };
  if (o.maxTokens) body.max_tokens = o.maxTokens;
  if (o.tools?.length) {
    body.tools = o.tools;
    body.tool_choice = 'auto';
  }
  let r: { status: number; text: string };
  const t0 = Date.now();
  const flight = { peak: inFlight.size + 1 };
  for (const f of inFlight) f.peak = Math.max(f.peak, inFlight.size + 1);
  inFlight.add(flight);
  try {
    r = await httpText(llmUrl() + '/chat/completions', {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs: o.timeoutMs ?? 10 * 60 * 1000,
      signal: o.signal,
    });
  } catch (e) {
    if (o.signal?.aborted && o.signal.reason instanceof Error) throw o.signal.reason;
    throw new Error(`LLM request failed at ${llmUrl()}: ${(e as Error).message}`);
  } finally {
    inFlight.delete(flight);
  }
  if (r.status < 200 || r.status >= 300) {
    throw new Error(`LLM server answered HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  }
  const ms = Date.now() - t0;
  let j: { choices?: { message?: { content?: unknown; tool_calls?: unknown[] } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
  try {
    j = JSON.parse(r.text);
  } catch {
    throw new Error(`LLM server returned invalid JSON: ${r.text.slice(0, 200)}`);
  }
  const msg = j.choices?.[0]?.message;
  if (!msg) throw new Error(`LLM server returned no message: ${r.text.slice(0, 200)}`);
  let content = typeof msg.content === 'string' ? msg.content : '';
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const toolCalls: ToolCall[] = [];
  for (const [i, tc] of (msg.tool_calls ?? []).entries()) {
    const t = tc as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    const name = typeof t.function?.name === 'string' ? t.function.name : '';
    if (!name) continue;
    toolCalls.push({ id: typeof t.id === 'string' && t.id ? t.id : `call_${i}`, name, args: parseArgs(t.function?.arguments) });
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const usage: Usage = { model: o.model, promptTokens: num(j.usage?.prompt_tokens), completionTokens: num(j.usage?.completion_tokens), ms, concurrent: flight.peak };
  o.onUsage?.(usage);
  return { content, toolCalls, usage };
}
