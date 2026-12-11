// What does sending requests to the loaded model concurrently buy on this machine?
//
//   node scripts/bench-parallel.ts [--model <id>] [--reps 2] [--levels 1,2,4] [--tokens 400]
//
// Sends the same page-reader-sized prompt (about 3-4k prompt tokens, about 400 output tokens) to the loaded model with
// 1, 2 and 4 requests at once, a couple of repetitions each, and prints per-request tok/s, combined tok/s and wall time
// per batch. Run it on an idle machine; it is not part of `npm test`.
//
// Safety: it refuses to run while a woa run is active (asks the server's /api/services when it is reachable), it never
// loads or unloads a model (the model must already be loaded, which it checks with `lms ps`, so LM Studio cannot load
// anything on demand), and it writes nothing.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chat, httpText, llmUrl } from '../src/engine/llm.ts';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const lms = process.env.LRA_LMS_BIN || (existsSync(join(homedir(), '.lmstudio', 'bin', 'lms')) ? join(homedir(), '.lmstudio', 'bin', 'lms') : 'lms');
const reps = Math.max(1, Math.min(5, Math.floor(Number(arg('reps', '2'))) || 2));
const levels = arg('levels', '1,2,4').split(',').map((x) => Math.floor(Number(x))).filter((n) => n >= 1 && n <= 8);
const outTokens = Math.max(50, Math.min(2000, Math.floor(Number(arg('tokens', '400'))) || 400));

function fail(msg: string): never {
  console.error('bench-parallel: ' + msg);
  process.exit(1);
}

/** Refuse while a woa run is active. If the server is not reachable there is no run to disturb. */
async function checkNoRun(): Promise<void> {
  const url = `http://127.0.0.1:${process.env.PORT || '4317'}/api/services`;
  try {
    const r = await httpText(url, { timeoutMs: 3000 });
    if (r.status >= 200 && r.status < 300) {
      const j = JSON.parse(r.text) as { runActive?: unknown };
      if (j.runActive) fail('a woa run is active (see ' + url + '). Wait for it to finish; this benchmark would slow it down and distort both.');
      console.log('woa server reachable, no run active.');
      return;
    }
    fail(`could not tell whether a run is active (${url} answered HTTP ${r.status}). Not running.`);
  } catch (e) {
    if (e instanceof Error && /ECONNREFUSED|timed out|ENOTFOUND|EHOSTUNREACH/.test(e.message)) {
      console.log('woa server not reachable on the default port; assuming no run is active.');
      return;
    }
    throw e;
  }
}

/** Identifiers of the models that are loaded right now (read-only `lms ps --json`). */
function loadedModels(): Promise<{ id: string; context?: number; parallel?: number }[]> {
  return new Promise((resolve, reject) => {
    execFile(lms, ['ps', '--json'], { timeout: 20_000, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout) => {
      if (err) return reject(new Error('`lms ps` failed: ' + err.message));
      try {
        const j = JSON.parse(stdout) as Record<string, unknown>[];
        resolve(j.map((m) => ({ id: String(m.identifier ?? m.modelKey ?? m.path ?? ''), context: typeof m.contextLength === 'number' ? m.contextLength : undefined, parallel: typeof m.parallel === 'number' ? m.parallel : undefined })).filter((m) => m.id));
      } catch {
        reject(new Error('could not read the output of `lms ps --json`'));
      }
    });
  });
}

// A realistic page: prose with figures, names and dates, deterministic, a few thousand tokens.
function pageText(chars: number): string {
  const orgs = ['Northwind Research', 'the Helsinki Design Council', 'Atlas Analytics', 'the Brandt Institute', 'Lumen Studio'];
  const things = ['brand identity projects', 'pricing proposals', 'client onboarding', 'logo exploration', 'campaign reporting'];
  const out: string[] = [];
  let i = 0;
  while (out.join(' ').length < chars) {
    const o = orgs[i % orgs.length];
    const t = things[(i * 3) % things.length];
    out.push(`In ${2024 + (i % 3)}, ${o} surveyed ${200 + ((i * 37) % 800)} agencies and reported that ${10 + ((i * 7) % 60)} percent already use language models for ${t}, saving a median of ${2 + (i % 9)} hours per project at an average cost of ${15 + ((i * 11) % 90)} euros per seat and month. The authors note that results differ by studio size and that the ${i % 2 ? 'smallest' : 'largest'} studios report the strongest effect.`);
    i++;
  }
  return out.join(' ');
}

function prompt(nonce: string): { role: 'system' | 'user'; content: string }[] {
  return [
    { role: 'system', content: 'Role: page reader. You turn a web page into one research note. Reply with JSON only.' },
    {
      role: 'user',
      // the nonce comes first so that no request can reuse another request's cached prompt prefix
      content:
        `Request ${nonce}\n\nTask: How do design studios use AI?\n\nQuestion this page was found for: [economics] What do costs, prices and measured savings look like?\n\n` +
        `Page title: Survey of studio AI adoption\nPage url: https://example.org/survey\n\nPassages:\n${pageText(14000)}\n\n` +
        `Reply with JSON only: {"relevant": true, "title": "source and main claim", "summary": "about ${Math.round(outTokens * 0.6)} words of concrete facts", "quote": "one sentence copied from the passages", "published": "YYYY-MM-DD", "sourceType": "primary|publication|aggregator|other", "lens": "practice|research|technology|forecast|economics|risks", "vendorClaim": false, "leads": [{"name": "...", "why": "..."}]}`,
    },
  ];
}

interface One { promptTokens: number; completionTokens: number; ms: number }

async function one(model: string, nonce: string): Promise<One> {
  const r = await chat({ model, messages: prompt(nonce), temperature: 0.2, maxTokens: outTokens, timeoutMs: 15 * 60_000 });
  return { promptTokens: r.usage.promptTokens ?? 0, completionTokens: r.usage.completionTokens ?? 0, ms: r.usage.ms };
}

const f1 = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '-');
const pad = (s: string | number, n: number) => String(s).padStart(n);

async function main(): Promise<void> {
  await checkNoRun();
  if (!levels.length) fail('--levels needs numbers between 1 and 8');
  let loaded: { id: string; context?: number; parallel?: number }[];
  try {
    loaded = await loadedModels();
  } catch (e) {
    return fail((e as Error).message + '. Is LM Studio running and `lms` on the path (LRA_LMS_BIN)?');
  }
  if (!loaded.length) fail('no model is loaded. Load one in LM Studio first; this script never loads or unloads models.');
  const want = arg('model', '');
  const m = want ? loaded.find((x) => x.id === want) : loaded.length === 1 ? loaded[0] : undefined;
  if (!m) fail(want ? `"${want}" is not loaded. Loaded: ${loaded.map((x) => x.id).join(', ')}. (Not loading it for you.)` : `several models are loaded (${loaded.map((x) => x.id).join(', ')}); pick one with --model <id>.`);
  console.log(`model: ${m.id}${m.context ? `, context ${m.context}` : ''}${m.parallel ? `, ${m.parallel} parallel slots` : ''}   endpoint: ${llmUrl()}`);
  if (m.parallel && Math.max(...levels) > m.parallel) console.log(`note: the model has ${m.parallel} slots, so levels above that queue instead of running together.`);

  console.log('warm-up request (not counted)...');
  const warm = await one(m.id, 'warmup');
  console.log(`  ${warm.promptTokens} prompt tokens, ${warm.completionTokens} output tokens, ${f1(warm.ms / 1000)} s`);
  if (warm.promptTokens && (warm.promptTokens < 2500 || warm.promptTokens > 5500)) console.log(`  note: the prompt is ${warm.promptTokens} tokens, outside the intended 3-4k with this tokenizer.`);

  const rows: { level: number; rep: number; wall: number; per: number[]; combined: number; prompt: number; out: number }[] = [];
  for (const level of levels) {
    for (let rep = 1; rep <= reps; rep++) {
      const t0 = Date.now();
      const res = await Promise.all(Array.from({ length: level }, (_, k) => one(m.id, `c${level}-r${rep}-${k}-${Math.random().toString(36).slice(2, 8)}`)));
      const wall = (Date.now() - t0) / 1000;
      const per = res.map((x) => (x.ms > 0 ? x.completionTokens / (x.ms / 1000) : 0));
      const out = res.reduce((a, x) => a + x.completionTokens, 0);
      rows.push({ level, rep, wall, per, combined: wall > 0 ? out / wall : 0, prompt: Math.round(res.reduce((a, x) => a + x.promptTokens, 0) / res.length), out });
      console.log(`  ${level} at once, rep ${rep}: ${f1(wall)} s`);
    }
  }

  console.log('\nat once | rep | wall s | per-request tok/s (min / avg / max) | combined tok/s | prompt tok | output tok (all)');
  console.log('--------+-----+--------+-------------------------------------+----------------+------------+-----------------');
  for (const r of rows) {
    const avg = r.per.reduce((a, b) => a + b, 0) / r.per.length;
    console.log(`${pad(r.level, 7)} | ${pad(r.rep, 3)} | ${pad(f1(r.wall), 6)} | ${pad(`${f1(Math.min(...r.per))} / ${f1(avg)} / ${f1(Math.max(...r.per))}`, 35)} | ${pad(f1(r.combined), 14)} | ${pad(r.prompt, 10)} | ${pad(r.out, 15)}`);
  }
  const base = rows.filter((r) => r.level === levels[0]);
  const baseCombined = base.reduce((a, r) => a + r.combined, 0) / base.length;
  console.log('\nmean per level (combined tok/s = all output tokens of the batch / batch wall time):');
  for (const level of levels) {
    const rs = rows.filter((r) => r.level === level);
    const comb = rs.reduce((a, r) => a + r.combined, 0) / rs.length;
    const per = rs.flatMap((r) => r.per);
    const wall = rs.reduce((a, r) => a + r.wall, 0) / rs.length;
    console.log(`  ${level} at once: combined ${f1(comb)} tok/s (x${f1(comb / (baseCombined || 1))} vs ${levels[0]}), per request ${f1(per.reduce((a, b) => a + b, 0) / per.length)} tok/s, batch ${f1(wall)} s`);
  }
  console.log('\nRead it like this: if combined tok/s grows with the level, concurrency buys throughput even though each request gets slower.');
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
