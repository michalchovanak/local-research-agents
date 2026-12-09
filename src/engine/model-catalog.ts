// Model catalogue: which local model to suggest for how much memory. PLAIN DATA, edit freely.
//
// HOW TO ADD OR UPDATE AN ENTRY
//  1. Verify the identifier. It must be exactly what `lms get <identifier>` accepts, i.e. the "publisher/name" on the
//     model's page at https://lmstudio.ai/models/<family> (the page lists every size with its identifier and download size).
//     Never add an entry whose identifier you have not seen there. Do not run `lms get` just to test it: it downloads.
//  2. Add it to MODELS below. `downloadGb` is the size shown on the model page (or `lms ls` after installing).
//     `memoryGb` is the memory needed to run it at 32768 tokens of context (the context this tool loads):
//     today an ESTIMATE = downloadGb + 2.5 GB for the context cache and runtime. After you measure real usage
//     (LM Studio shows it, or `lms ps`), replace the estimate.
//  3. `format`: we pass no format flag, so LM Studio picks the build that suits the machine (MLX on Apple Silicon where an
//     MLX build exists, GGUF otherwise). Edit the text only if you pin a variant with `@quant` in `identifier`.
//  4. Benchmark it, then fill `measured` ({ tokensPerSec: [min, max], hardware, note }). Leave it `null` until then.
//     The UI shows "not measured yet" for null and never shows a speed that is not in this file.
//  5. Put it in TIERS: a tier applies to machines with at least `minMemoryGb` of memory. Each has one `recommended`
//     model and optionally one lighter `alternative` (ids from MODELS). The recommendation code additionally refuses
//     anything that does not fit in ~70% of memory, so a tier may name a model that only fits on bigger machines of that tier.
//
// Entries verified against https://lmstudio.ai/models (qwen3.5, qwen3.6, gemma-4 pages) on 2026-12-08.

export interface Measured {
  /** Observed generation speed range in tokens per second. */
  tokensPerSec: [number, number];
  /** What it was measured on, e.g. "Apple M5 Pro, 64 GB". */
  hardware: string;
  note: string;
}

export interface CatalogModel {
  /** Stable short id used by the API (`POST /api/models/download { id }`). */
  id: string;
  name: string;
  /** Exact argument of `lms get`. */
  identifier: string;
  /** Parameter count as shown to people, e.g. "35B (3B active)". */
  params: string;
  kind: 'dense' | 'moe';
  format: string;
  downloadGb: number;
  /** Memory needed at 32768 context, GB. */
  memoryGb: number;
  /** Honest one-liner about result quality. */
  quality: string;
  /** null = not measured yet. */
  measured: Measured | null;
}

export interface Tier {
  /** Applies to machines with at least this much memory (GB). */
  minMemoryGb: number;
  recommended: string;
  alternative?: string;
}

const FORMAT = 'MLX on Apple Silicon where available, otherwise GGUF (LM Studio chooses)';
const CTX = 2.5; // GB added to the download size for a 32768-token context cache and runtime (estimate)

const m = (e: Omit<CatalogModel, 'format' | 'memoryGb' | 'measured'> & Partial<Pick<CatalogModel, 'memoryGb' | 'measured'>>): CatalogModel => ({
  format: FORMAT,
  memoryGb: Math.round((e.downloadGb + CTX) * 10) / 10,
  measured: null,
  ...e,
});

export const MODELS: CatalogModel[] = [
  m({
    id: 'qwen3.5-2b',
    name: 'Qwen3.5 2B',
    identifier: 'qwen/qwen3.5-2b',
    params: '2B',
    kind: 'dense',
    downloadGb: 2.0,
    quality: 'Tiny and quick, but reports will be thin and need careful checking. Use only if nothing larger fits.',
  }),
  m({
    id: 'qwen3.5-4b',
    name: 'Qwen3.5 4B',
    identifier: 'qwen/qwen3.5-4b',
    params: '4B',
    kind: 'dense',
    downloadGb: 3.75,
    quality: 'Fast and light, but reports will be shallower and need more checking.',
  }),
  m({
    id: 'qwen3.5-9b',
    name: 'Qwen3.5 9B',
    identifier: 'qwen/qwen3.5-9b',
    params: '9B',
    kind: 'dense',
    downloadGb: 7.0,
    quality: 'A sensible small model. Expect usable but simpler reports than the larger ones.',
  }),
  m({
    id: 'gemma-4-12b',
    name: 'Gemma 4 12B',
    identifier: 'google/gemma-4-12b',
    params: '12B',
    kind: 'dense',
    downloadGb: 7.4,
    quality: 'Mid-size and moderately quick. Reports should be decent; sources still need checking.',
  }),
  m({
    id: 'gemma-4-26b-a4b',
    name: 'Gemma 4 26B-A4B',
    identifier: 'google/gemma-4-26b-a4b',
    params: '26B (4B active)',
    kind: 'moe',
    downloadGb: 15.6,
    memoryGb: 19, // a little more for its larger context cache
    quality: 'Mixture-of-experts: large-model knowledge at small-model speed. Not tested with this tool yet.',
  }),
  m({
    id: 'qwen3.6-27b',
    name: 'Qwen3.6 27B',
    identifier: 'qwen/qwen3.6-27b',
    params: '27B',
    kind: 'dense',
    downloadGb: 16.1,
    quality: 'Dense and strong, but slower than the mixture-of-experts models of similar size.',
  }),
  m({
    id: 'qwen3.6-35b-a3b',
    name: 'Qwen3.6 35B-A3B',
    identifier: 'qwen/qwen3.6-35b-a3b',
    params: '35B (3B active)',
    kind: 'moe',
    // The LM Studio page lists 20.4 GB for the default build; the copy installed on the benchmark machine is 22.7 GB.
    downloadGb: 22.7,
    quality: 'Fast for its size and produces accepted reports in this tool. Still check the sources it cites.',
    measured: { tokensPerSec: [70, 77], hardware: 'Apple M5 Pro, 64 GB', note: 'Produced accepted reports.' },
  }),
];

// Order does not matter; the code sorts by minMemoryGb.
export const TIERS: Tier[] = [
  { minMemoryGb: 8, recommended: 'qwen3.5-2b' }, // 4B would need ~6 GB, over 70% of 8 GB
  { minMemoryGb: 12, recommended: 'qwen3.5-4b', alternative: 'qwen3.5-2b' }, // mostly discrete GPUs; Macs ship with 8 or 16
  { minMemoryGb: 16, recommended: 'qwen3.5-9b', alternative: 'qwen3.5-4b' },
  { minMemoryGb: 24, recommended: 'gemma-4-12b', alternative: 'qwen3.5-9b' },
  { minMemoryGb: 32, recommended: 'gemma-4-26b-a4b', alternative: 'gemma-4-12b' },
  { minMemoryGb: 48, recommended: 'qwen3.6-35b-a3b', alternative: 'gemma-4-26b-a4b' },
  { minMemoryGb: 64, recommended: 'qwen3.6-35b-a3b', alternative: 'gemma-4-26b-a4b' },
  // 96 GB and up: larger models exist on LM Studio but none is verified and benchmarked for this tool yet.
  { minMemoryGb: 96, recommended: 'qwen3.6-35b-a3b', alternative: 'qwen3.6-27b' },
];

export const CATALOG = { models: MODELS, tiers: TIERS };
export type Catalog = typeof CATALOG;
