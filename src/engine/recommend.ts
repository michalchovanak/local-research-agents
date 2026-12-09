// Pure model recommendation: (hardware, catalogue, installed models) -> what to run. No I/O.

import type { Hardware } from './hardware.ts';
import { usableMemoryGb } from './hardware.ts';
import type { Catalog, CatalogModel } from './model-catalog.ts';

/** The model plus its context must fit in this share of memory; the rest keeps the machine usable. */
export const MAX_MEMORY_SHARE = 0.7;
/** Above this share the fit is flagged "tight". */
export const COMFORT_MEMORY_SHARE = 0.6;
const ROUNDING_GB = 0.6; // a "16 GB" Mac can report 15.9 or 16.0 GiB; do not fall to the tier below for that

export interface InstalledModel {
  key: string;
  sizeBytes?: number;
}
export interface Pick {
  model: CatalogModel;
  installed: boolean;
  /** The key LM Studio uses for the installed copy (what `POST /api/model/load` takes). */
  installedKey: string | null;
}
export interface Recommendation {
  recommended: Pick | null;
  alternative: Pick | null;
  reason: string;
  warnings: string[];
  tooSmall: boolean;
  /** Memory (GB) a model plus context may take: 70% of usable memory. */
  budgetGb: number;
}
export type Fit = 'fits' | 'tight' | 'too-large';

const GIB = 1024 ** 3;
const lastSegment = (k: string) => k.toLowerCase().split('/').pop() ?? '';

/** How a model needing `neededGb` of memory sits on this machine. */
export function fitOf(hw: Hardware, neededGb: number): Fit {
  const mem = usableMemoryGb(hw);
  if (neededGb > mem * MAX_MEMORY_SHARE) return 'too-large';
  return neededGb > mem * COMFORT_MEMORY_SHARE ? 'tight' : 'fits';
}

/** Fit of an installed model of unknown make, from its size on disk (same +2.5 GB context estimate as the catalogue). */
export function installedFit(hw: Hardware, sizeBytes: number): Fit | null {
  return sizeBytes > 0 ? fitOf(hw, sizeBytes / GIB + 2.5) : null;
}

function findInstalled(m: CatalogModel, installed: InstalledModel[]): string | null {
  const want = lastSegment(m.identifier);
  return installed.find((i) => lastSegment(i.key) === want)?.key ?? null;
}

export function recommend(hw: Hardware, catalog: Catalog, installed: InstalledModel[] = []): Recommendation {
  const mem = usableMemoryGb(hw);
  const budgetGb = Math.round(mem * MAX_MEMORY_SHARE * 10) / 10;
  const warnings: string[] = [];
  const byId = new Map(catalog.models.map((x) => [x.id, x]));
  const tiers = [...catalog.tiers].sort((a, b) => b.minMemoryGb - a.minMemoryGb); // biggest first
  const smallest = tiers[tiers.length - 1];
  const empty = (reason: string): Recommendation => ({ recommended: null, alternative: null, reason, warnings, tooSmall: true, budgetGb });

  if (!smallest || mem + ROUNDING_GB < smallest.minMemoryGb) {
    return empty(`This machine has ${fmt(mem)} GB of ${hw.memoryKind === 'gpu' ? 'GPU ' : ''}memory. That is too small to run a local model that gives useful research results (the smallest we recommend needs ${smallest ? smallest.minMemoryGb : 8} GB). Use a bigger machine, or a hosted model.`);
  }

  // models in order of preference: the tier's picks, then those of every smaller tier
  const start = tiers.findIndex((t) => mem + ROUNDING_GB >= t.minMemoryGb);
  const order: CatalogModel[] = [];
  for (const t of tiers.slice(start)) {
    for (const id of [t.recommended, t.alternative]) {
      const x = id ? byId.get(id) : undefined;
      if (x && !order.includes(x)) order.push(x);
    }
  }
  const fitting = order.filter((x) => fitOf(hw, x.memoryGb) !== 'too-large');
  const mk = (x: CatalogModel): Pick => {
    const key = findInstalled(x, installed);
    return { model: x, installed: !!key, installedKey: key };
  };
  if (!fitting.length) return empty(`Nothing in the catalogue fits in ${fmt(budgetGb)} GB (70% of ${fmt(mem)} GB). The machine is too small for useful results.`);

  const top = fitting[0];
  let rec = top;
  let reason = `Best fit for ${fmt(mem)} GB: it needs about ${fmt(top.memoryGb)} GB with the 32768-token context, which leaves the Mac usable for other work.`;
  // a suitable model that is already installed beats a download
  const have = catalog.models
    .filter((x) => findInstalled(x, installed) && fitOf(hw, x.memoryGb) !== 'too-large' && x.memoryGb >= top.memoryGb * 0.6 && x.memoryGb <= top.memoryGb)
    .sort((a, b) => b.memoryGb - a.memoryGb);
  if (have.length && !findInstalled(top, installed)) {
    rec = have[0];
    reason = `${rec.name} is already installed and fits this machine, so no download is needed.`;
  } else if (findInstalled(top, installed)) reason = `${top.name} is already installed and is the best fit for ${fmt(mem)} GB.`;

  // the alternative is the next lighter pick; when an installed model replaced the pick, the download pick is offered instead
  const alt = rec !== top ? top : fitting.find((x) => x !== rec && x.memoryGb <= rec.memoryGb);
  if (fitOf(hw, rec.memoryGb) === 'tight') warnings.push(`It uses more than 60% of memory. Close other heavy apps before a long run.`);
  if (hw.memoryKind === 'system') warnings.push('No supported GPU was found, so the model would run on the CPU. That works but is slow.');
  if (!hw.appleSilicon && hw.memoryKind === 'gpu') warnings.push('Sizes assume the model fits in GPU memory; a larger model would spill into system RAM and slow down a lot.');
  if (!rec.measured) warnings.push('Not measured yet: speed and report quality on this tool are unknown.');
  return { recommended: mk(rec), alternative: alt ? mk(alt) : null, reason, warnings, tooSmall: false, budgetGb };
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
