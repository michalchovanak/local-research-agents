// Leaving nothing behind: a real server process started WITHOUT managed mode (plain `npm start`) still shuts down in
// order on Ctrl+C, on SIGTERM and when its Terminal window is closed (SIGHUP). Nothing real is touched: nothing was
// started by the session, lms and docker point at files that do not exist, and the port is a random one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'woa-test-exit-'));
after(() => rmSync(dir, { recursive: true, force: true }));

async function startAndSignal(sig: NodeJS.Signals): Promise<{ code: number | null; signal: NodeJS.Signals | null; out: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: '0', LRA_RUNS_DIR: dir, LRA_CONFIG: join(dir, 'none.config'), LRA_LMS_BIN: join(dir, 'no-lms'), LRA_DOCKER_BIN: join(dir, 'no-docker'), LRA_LLM_URL: 'http://127.0.0.1:9/v1' };
  for (const k of ['LRA_MANAGED', 'LRA_MOCK', 'LRA_MODEL', 'LRA_LOCAL_SERVER', 'LRA_SEARCH']) delete env[k];
  const child = spawn(process.execPath, ['src/server.ts'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.on('exit', (code, signal) => r({ code, signal })));
  const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  try {
    for (let i = 0; i < 200 && !out.includes('listening on'); i++) await new Promise((x) => setTimeout(x, 50));
    assert.match(out, /listening on/, out);
    child.kill(sig);
    return { ...(await done), out };
  } finally {
    clearTimeout(timer);
  }
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  test(`${sig} without managed mode: the server shuts down in order instead of being killed`, async () => {
    const r = await startAndSignal(sig);
    assert.match(r.out, new RegExp(`${sig}: shutting down`));
    assert.equal(r.signal, null, 'exited by itself, not killed by the signal');
    assert.equal(r.code, 0);
  });
}
