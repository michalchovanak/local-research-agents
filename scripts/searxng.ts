// Sets up the local SearXNG search container in one step:   npm run searxng
//
// It writes searxng/settings.yml (once, with a fresh secret key; an existing file is never changed), creates the container
// if there is none, starts it if it is stopped, waits until it answers a search, and notes the address in lra.config so
// the app uses it. Running it again is safe. To undo it:   npm run searxng -- remove
//
// Needs Docker or OrbStack. The app itself still never creates a container: this script is the one place that does.

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath, parseConfig, updateConfigText, writeConfigFile } from '../src/engine/config.ts';

export const IMAGE = 'searxng/searxng:latest';
export const DEFAULT_URL = 'http://127.0.0.1:8899';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** The settings file: JSON output on (the app reads JSON), the limiter off (one local user), and more web engines than the default. */
export function settingsYaml(secret: string): string {
  return [
    '# Written by `npm run searxng`. Yours to edit; the script never overwrites it.',
    'use_default_settings: true',
    'server:',
    `  secret_key: "${secret}"`,
    '  limiter: false',
    '  image_proxy: false',
    'search:',
    '  formats:',
    '    - html',
    '    - json',
    '# More web engines, so that one blocked engine does not leave the team without results.',
    'engines:',
    '  - name: bing',
    '    disabled: false',
    '  - name: brave',
    '    disabled: false',
    '  - name: yahoo',
    '    disabled: false',
    '',
  ].join('\n');
}

/** Create `dir`/settings.yml unless it is already there. Returns true when it was written. */
export function ensureSettings(dir: string): boolean {
  const file = join(dir, 'settings.yml');
  if (existsSync(file)) return false;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, settingsYaml(randomBytes(32).toString('hex')), { mode: 0o600 });
  return true;
}

/** Host and port the container is published on, from the address the app will use. Only this computer is allowed. */
export function publishTarget(url: string): { host: string; port: number } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
  const port = Number(u.port || 80);
  if (u.protocol !== 'http:' || host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** The `docker run` arguments that create the container. */
export function runArgs(name: string, target: { host: string; port: number }, dir: string): string[] {
  return ['run', '-d', '--name', name, '--restart', 'no', '-p', `${target.host}:${target.port}:8080`, '-v', `${dir}:/etc/searxng`, IMAGE];
}

const docker = (args: string[], timeoutMs = 60_000): Promise<string> =>
  new Promise((ok, fail) => {
    execFile('docker', args, { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) fail(Object.assign(err, { stderr: String(stderr) }));
      else ok(String(stdout).trim());
    });
  });

type State = 'running' | 'stopped' | 'missing' | 'no-docker' | 'daemon-down';
async function containerState(name: string): Promise<State> {
  try {
    return (await docker(['inspect', '-f', '{{.State.Running}}', name], 15_000)) === 'true' ? 'running' : 'stopped';
  } catch (e) {
    const x = e as NodeJS.ErrnoException & { stderr?: string };
    if (x.code === 'ENOENT') return 'no-docker';
    if (/no such (object|container)/i.test(`${x.stderr} ${x.message}`)) return 'missing';
    return 'daemon-down';
  }
}

async function answers(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/search?q=test&format=json`, { signal: AbortSignal.timeout(8000) });
    return r.ok && Array.isArray(((await r.json()) as { results?: unknown }).results);
  } catch {
    return false;
  }
}

const say = (s: string): void => console.log(s);

async function main(): Promise<number> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const cfgFile = configPath();
  const cfg = existsSync(cfgFile) ? parseConfig(readFileSync(cfgFile, 'utf8')) : {};
  const name = process.env.LRA_SEARXNG_CONTAINER || cfg.LRA_SEARXNG_CONTAINER || 'lra-searxng';
  const url = (process.env.LRA_SEARXNG_URL || cfg.LRA_SEARXNG_URL || DEFAULT_URL).replace(/\/+$/, '');
  const dir = resolve(process.env.LRA_SEARXNG_DIR || join(root, 'searxng'));
  const target = publishTarget(url);
  if (!NAME_RE.test(name)) { say(`"${name}" is not a valid container name.`); return 1; }
  if (!target) { say(`LRA_SEARXNG_URL must be an http address on this computer with a port, like ${DEFAULT_URL} (it is ${url}).`); return 1; }

  let state = await containerState(name);
  if (state === 'no-docker') { say('Docker was not found. Install Docker Desktop or OrbStack, start it, and run this again.\nWithout it the app searches through DuckDuckGo, which needs nothing set up.'); return 1; }
  if (state === 'daemon-down') { say('Docker is installed but not running. Start Docker Desktop or OrbStack and run this again.'); return 1; }

  if (process.argv[2] === 'remove') {
    if (state === 'missing') { say(`There is no container named ${name}.`); return 0; }
    await docker(['rm', '-f', name]);
    say(`Removed the container ${name}. Your settings in ${dir} are kept.`);
    return 0;
  }

  if (ensureSettings(dir)) say(`Wrote ${join(dir, 'settings.yml')} with a new secret key.`);
  else say(`Using the existing ${join(dir, 'settings.yml')}.`);

  if (state === 'missing') {
    say(`Creating the container ${name} from ${IMAGE} (the first time this downloads the image)…`);
    try {
      await docker(runArgs(name, target, dir), 10 * 60_000);
    } catch (e) {
      const text = String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n').pop();
      say(`Docker could not create the container: ${text}`);
      if (/port is already allocated|address already in use/i.test(String(text))) say(`Port ${target.port} is taken. Choose another, for example: LRA_SEARXNG_URL=http://127.0.0.1:8898 npm run searxng`);
      await docker(['rm', '-f', name]).catch(() => {});
      return 1;
    }
  } else if (state === 'stopped') {
    say(`Starting the container ${name}…`);
    await docker(['start', name]);
  } else say(`The container ${name} is already running.`);

  process.stdout.write('Waiting for SearXNG to answer');
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    up = await answers(url);
    if (!up) { process.stdout.write('.'); await new Promise((r) => setTimeout(r, 2000)); }
  }
  say('');
  state = await containerState(name);
  if (!up) {
    say(state === 'running'
      ? `The container runs but ${url} does not answer a JSON search. If it was created on another port, set LRA_SEARXNG_URL to that address. Its log: docker logs ${name}`
      : `The container stopped. Its log: docker logs ${name}`);
    return 1;
  }

  // note the address where the app reads it (the macOS app and any start with LRA_CONFIG); other lines of the file are kept
  const updates: Record<string, string> = { LRA_SEARCH: 'searxng', LRA_SEARXNG_URL: url };
  if (name !== 'lra-searxng') updates.LRA_SEARXNG_CONTAINER = name;
  const before = existsSync(cfgFile) ? readFileSync(cfgFile, 'utf8') : '';
  const after = updateConfigText(before, updates);
  if (after !== before) writeConfigFile(cfgFile, after);

  say(`SearXNG answers at ${url}.`);
  say('');
  say('The macOS app uses it from its next start. It starts and stops the container for you, and uses DuckDuckGo when Docker is off.');
  say('From a terminal, start the tool with:');
  say('');
  say(`  LRA_SEARCH=searxng LRA_SEARXNG_URL=${url} npm start`);
  say('');
  say(`Started that way the container must be running: docker start ${name}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
