// Hardware detection for the model recommendation. Dependencies: none (`node:os`, `sysctl` on macOS, `nvidia-smi`
// where it exists). Every probe fails soft: a missing tool just leaves that field null.

import { execFile } from 'node:child_process';
import os from 'node:os';

export interface Hardware {
  platform: string; // process.platform
  arch: string; // process.arch
  /** CPU / chip marketing name, e.g. "Apple M5 Pro"; "Unknown" when it cannot be read. */
  chip: string;
  appleSilicon: boolean;
  /** Total physical memory in GiB, one decimal. */
  totalMemGb: number;
  /** Performance-core count (Apple Silicon: hw.perflevel0); null when unknown. */
  perfCores: number | null;
  /** Logical CPU count. */
  cores: number;
  /** A discrete GPU with its own memory (NVIDIA via nvidia-smi); null on Apple Silicon and when not detected. */
  gpu: { name: string; memoryGb: number } | null;
  /** 'unified' = Apple Silicon (the model shares all memory), 'gpu' = a discrete GPU's memory is what counts, 'system' = RAM only (CPU inference). */
  memoryKind: 'unified' | 'gpu' | 'system';
}

/** Runs a command and resolves with stdout; rejects on any failure. Tests inject their own. */
export type HardwareProbe = (cmd: string, args: string[]) => Promise<string>;

const defaultProbe: HardwareProbe = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 2500, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });

let probe: HardwareProbe = defaultProbe;
let cached: Hardware | null = null;
/** Tests inject a probe (and may override os facts); call with no argument to restore. Also clears the cache. */
export function setHardwareProbe(p?: HardwareProbe): void {
  probe = p ?? defaultProbe;
  cached = null;
}

const GIB = 1024 ** 3;
const round1 = (n: number) => Math.round(n * 10) / 10;

async function sysctl(key: string): Promise<string | null> {
  try {
    const out = (await probe('sysctl', ['-n', key])).trim();
    return out || null;
  } catch {
    return null;
  }
}
const toInt = (s: string | null): number | null => {
  const n = s == null ? NaN : parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export async function detectHardware(force = false): Promise<Hardware> {
  if (cached && !force) return cached;
  const platform = process.platform;
  const arch = process.arch;
  const cpus = os.cpus();
  let chip = (cpus[0]?.model ?? '').replace(/\s+/g, ' ').trim() || 'Unknown';
  let totalBytes = os.totalmem();
  let perfCores: number | null = null;
  let gpu: Hardware['gpu'] = null;

  if (platform === 'darwin') {
    const [brand, mem, perf] = await Promise.all([sysctl('machdep.cpu.brand_string'), sysctl('hw.memsize'), sysctl('hw.perflevel0.physicalcpu')]);
    if (brand) chip = brand;
    const m = toInt(mem);
    if (m) totalBytes = m;
    perfCores = toInt(perf);
  } else {
    // nvidia-smi ships with the NVIDIA driver on Linux and Windows; other GPUs are not detected (the RAM figure is used).
    try {
      const out = await probe('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
      let best: { name: string; memoryGb: number } | null = null;
      for (const line of out.split('\n')) {
        const i = line.lastIndexOf(',');
        if (i < 1) continue;
        const mib = Number(line.slice(i + 1).trim());
        if (!Number.isFinite(mib) || mib <= 0) continue;
        const g = { name: line.slice(0, i).trim(), memoryGb: round1(mib / 1024) };
        if (!best || g.memoryGb > best.memoryGb) best = g;
      }
      gpu = best;
    } catch {
      /* no NVIDIA GPU or driver */
    }
  }

  const appleSilicon = platform === 'darwin' && arch === 'arm64';
  cached = {
    platform,
    arch,
    chip,
    appleSilicon,
    totalMemGb: round1(totalBytes / GIB),
    perfCores,
    cores: cpus.length || 1,
    gpu: appleSilicon ? null : gpu,
    memoryKind: appleSilicon ? 'unified' : gpu ? 'gpu' : 'system',
  };
  return cached;
}

/** The memory (GiB) a model has to fit into: all memory on Apple Silicon, the GPU's on a discrete-GPU machine, else RAM. */
export function usableMemoryGb(hw: Hardware): number {
  return hw.memoryKind === 'gpu' && hw.gpu ? hw.gpu.memoryGb : hw.totalMemGb;
}

/** One line for the UI: "Apple M5 Pro · 64 GB". */
export function hardwareLine(hw: Hardware): string {
  const gb = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1)) + ' GB';
  const parts = [hw.chip, gb(hw.totalMemGb)];
  if (hw.gpu) parts.push(`${hw.gpu.name} ${gb(hw.gpu.memoryGb)}`);
  return parts.join(' · ');
}
