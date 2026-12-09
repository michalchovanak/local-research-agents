import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applyEvent, speedLine } from '../web/state.js';

let seq = 0;
const ev = (type: string, data: Record<string, unknown>, agent?: string) => ({ seq: ++seq, ts: '2026-01-01T00:00:00Z', runId: 'r', type, agent, data });

test('llm.usage aggregates per run, adds no feed lines, old runs show nothing', () => {
  seq = 0;
  let s = initialState();
  s = applyEvent(s, ev('run.started', { task: 't', model: 'inkling-2-mini', mock: false, maxRounds: 1, maxMinutes: 1 }));
  assert.equal(speedLine(s.usage), '');
  const feedLen = s.feed.length;
  s = applyEvent(s, ev('llm.usage', { model: 'inkling-2-mini', promptTokens: 1000, completionTokens: 100, ms: 4000, tokensPerSec: 25 }, 'editor'));
  s = applyEvent(s, ev('llm.usage', { model: 'inkling-2-mini', promptTokens: 3000, completionTokens: 300, ms: 4000, tokensPerSec: 75 }, 'scout-a'));
  s = applyEvent(s, ev('llm.usage', { model: 'x', completionTokens: 0, ms: 10 }, 'judge')); // ignored
  assert.equal(s.feed.length, feedLen);
  assert.deepEqual(s.usage, { model: 'inkling-2-mini', calls: 2, promptTokens: 4000, completionTokens: 400, ms: 8000, lastTps: 75 });
  assert.equal(speedLine(s.usage), 'inkling-2-mini · 50.0 tok/s avg · last 75.0 · 4.4k tokens');
  // a new run resets the totals
  s = applyEvent(s, ev('run.started', { task: 't2', model: 'other' }));
  assert.equal(s.usage, null);
});
