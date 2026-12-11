// scripts/recompose.ts: re-runs only the report composition into report.recomposed.md and never touches the run's own files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recompose } from '../scripts/recompose.ts';

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out[p] = readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

test('recompose (mock provider): writes report.recomposed.md from existing notes, leaves every other file untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'woa-recompose-'));
  const prev = { dir: process.env.LRA_RUNS_DIR, speed: process.env.LRA_MOCK_SPEED };
  process.env.LRA_RUNS_DIR = root;
  process.env.LRA_MOCK_SPEED = '0.001';
  try {
    const id = '20260101-000000-abcd';
    const dir = join(root, id);
    cpSync(new URL('./fixtures/recompose-run', import.meta.url), dir, { recursive: true });
    const before = snapshot(dir);
    const lines: string[] = [];
    const r = await recompose(id, { mock: true, log: (s) => lines.push(s) });
    assert.equal(r.file, join(dir, 'report.recomposed.md'));
    const text = readFileSync(r.file, 'utf8');
    assert.match(text, /^# /);
    assert.match(text, /\n## Recommendation\n/);
    assert.match(text, /\[n001\]/);
    assert.match(text, /\n## Sources\n/);
    assert.ok(lines.some((l) => /^section: /.test(l)));
    const after = snapshot(dir);
    delete after[r.file];
    assert.deepEqual(after, before, 'original report, events, run.json, notes and sections.json are unchanged');
    assert.ok(Object.keys(before).some((k) => k.endsWith('sections.json')), 'the fixture has a section cache that must stay as it is');
    await assert.rejects(recompose('not-a-run', { mock: true }), /not a run id/);
    await assert.rejects(recompose('20260101-000000-ffff', { mock: true }), /run not found/);
  } finally {
    if (prev.dir === undefined) delete process.env.LRA_RUNS_DIR;
    else process.env.LRA_RUNS_DIR = prev.dir;
    if (prev.speed === undefined) delete process.env.LRA_MOCK_SPEED;
    else process.env.LRA_MOCK_SPEED = prev.speed;
    rmSync(root, { recursive: true, force: true });
  }
});
