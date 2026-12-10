// Where the user's cloud API keys live. Never inside the project, never in a run folder, never in a log.
//
//  - macOS: the login Keychain, through /usr/bin/security. The key is fed to `security -i` on stdin, so it never
//    appears in a process argument list (anyone can read argv with `ps`). Reads and deletes carry no secret in argv.
//  - everywhere else, or when the Keychain call fails: a JSON file outside the project,
//    ~/.config/local-research-agents/keys.json, mode 0600 in a 0700 directory.
//
// Tests inject their own store with setKeyStore(); WOA_KEYSTORE=file with WOA_KEYS_FILE=<path> forces the file backend.

import { spawn, execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface KeyStore {
  get(provider: string): Promise<string | null>;
  set(provider: string, key: string): Promise<void>;
  delete(provider: string): Promise<void>;
}

/** Real keys are printable ASCII without spaces or quotes. This also keeps the `security -i` command line safe. */
export const KEY_RE = /^[A-Za-z0-9_.~+/=:-]{8,512}$/;

export const KEYCHAIN_SERVICE_DEFAULT = 'local-research-agents';
const SECURITY = '/usr/bin/security';

function keychainService(): string {
  const s = process.env.WOA_KEYCHAIN_SERVICE; // only for manual verification with a throw-away service name
  return s && /^[A-Za-z0-9._-]{1,80}$/.test(s) ? s : KEYCHAIN_SERVICE_DEFAULT;
}

/** Folder of the key file and of settings.json; never under the project. */
export function configDir(): string {
  if (process.env.WOA_KEYS_FILE) return dirname(process.env.WOA_KEYS_FILE);
  return join(homedir(), '.config', 'local-research-agents');
}
export function keysFile(): string {
  return process.env.WOA_KEYS_FILE || join(configDir(), 'keys.json');
}

function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* a directory we do not own: leave it */
  }
}

/** Atomic write with the file already at 0600 when it appears. */
export function writePrivate(file: string, text: string): void {
  ensureDir(dirname(file));
  const tmp = file + '.tmp';
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export class FileKeyStore implements KeyStore {
  private read(): Record<string, string> {
    try {
      const j = JSON.parse(readFileSync(keysFile(), 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(j)) if (typeof v === 'string') out[k] = v;
        return out;
      }
    } catch {
      /* missing or unreadable: no keys */
    }
    return {};
  }
  async get(provider: string): Promise<string | null> {
    return this.read()[provider] ?? null;
  }
  async set(provider: string, key: string): Promise<void> {
    const all = this.read();
    all[provider] = key;
    writePrivate(keysFile(), JSON.stringify(all, null, 2));
  }
  async delete(provider: string): Promise<void> {
    const all = this.read();
    if (!(provider in all)) return;
    delete all[provider];
    writePrivate(keysFile(), JSON.stringify(all, null, 2));
  }
}

export class MemoryKeyStore implements KeyStore {
  private m = new Map<string, string>();
  async get(p: string): Promise<string | null> {
    return this.m.get(p) ?? null;
  }
  async set(p: string, k: string): Promise<void> {
    this.m.set(p, k);
  }
  async delete(p: string): Promise<void> {
    this.m.delete(p);
  }
}

function exec(args: string[], timeoutMs = 15_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(SECURITY, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (!err) return resolve({ code: 0, stdout: String(stdout) });
      const e = err as NodeJS.ErrnoException & { code?: number | string };
      if (typeof e.code === 'number') return resolve({ code: e.code, stdout: String(stdout) });
      reject(new Error('could not run the macOS security tool'));
    });
  });
}

export class KeychainKeyStore implements KeyStore {
  async get(provider: string): Promise<string | null> {
    const r = await exec(['find-generic-password', '-s', keychainService(), '-a', provider, '-w']);
    if (r.code !== 0) return null; // 44 = not found
    const v = r.stdout.replace(/\r?\n$/, '');
    return v || null;
  }
  async set(provider: string, key: string): Promise<void> {
    if (!KEY_RE.test(key)) throw new Error('the key has characters a key never has');
    if (!/^[a-z0-9-]{1,32}$/.test(provider)) throw new Error('bad provider id');
    await new Promise<void>((resolve, reject) => {
      // the secret goes down stdin of an interactive `security`, never into argv
      const p = spawn(SECURITY, ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
      const timer = setTimeout(() => {
        p.kill();
        reject(new Error('the Keychain did not answer'));
      }, 30_000);
      p.on('error', () => {
        clearTimeout(timer);
        reject(new Error('could not run the macOS security tool'));
      });
      p.on('close', () => {
        clearTimeout(timer);
        resolve();
      });
      p.stdin.on('error', () => {});
      p.stdin.end(`add-generic-password -U -s "${keychainService()}" -a "${provider}" -w "${key}"\n`);
    });
    // `security -i` exits 0 even when a command fails: read it back to be sure
    if ((await this.get(provider)) !== key) throw new Error('the Keychain did not store the key');
  }
  async delete(provider: string): Promise<void> {
    await exec(['delete-generic-password', '-s', keychainService(), '-a', provider]); // 44 = nothing to delete
  }
}

/** Keychain first (macOS), the private file as the fallback; reads look in both so a fallback key is found. */
export class DefaultKeyStore implements KeyStore {
  private file = new FileKeyStore();
  private chain = new KeychainKeyStore();
  private useKeychain = process.platform === 'darwin' && process.env.WOA_KEYSTORE !== 'file' && !process.env.WOA_KEYS_FILE;
  async get(p: string): Promise<string | null> {
    if (this.useKeychain) {
      try {
        const v = await this.chain.get(p);
        if (v) return v;
      } catch {
        /* fall through to the file */
      }
    }
    return this.file.get(p);
  }
  async set(p: string, k: string): Promise<void> {
    if (this.useKeychain) {
      try {
        await this.chain.set(p, k);
        await this.file.delete(p).catch(() => {}); // do not leave an older copy in the file
        return;
      } catch {
        /* the Keychain refused: use the private file */
      }
    }
    await this.file.set(p, k);
  }
  async delete(p: string): Promise<void> {
    if (this.useKeychain) await this.chain.delete(p).catch(() => {});
    await this.file.delete(p);
  }
}

let store: KeyStore | null = null;
/** Tests inject a store here; call with no argument to go back to the default. */
export function setKeyStore(s?: KeyStore | null): void {
  store = s ?? null;
}
export function getKeyStore(): KeyStore {
  if (store) return store;
  // `node --test` without an explicit key file: never touch the real Keychain or home directory
  if (process.env.NODE_TEST_CONTEXT && !process.env.WOA_KEYS_FILE && !process.env.WOA_KEYSTORE) return (store = new MemoryKeyStore());
  return (store = new DefaultKeyStore());
}
export const keysFileExists = (): boolean => existsSync(keysFile());
