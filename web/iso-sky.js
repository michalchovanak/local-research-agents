// Time of day for the office: how dark the room is at a given local hour. The keys are the
// ambient light of the old office's light model; night() turns them into 0 (bright day) .. 1 (deep night).

// [hour, ambient rgb]
const KEYS = [
  [0, [0.16, 0.19, 0.34]],
  [4.6, [0.16, 0.19, 0.34]],
  [5.9, [0.3, 0.27, 0.42]],
  [7.6, [0.7, 0.76, 0.9]],
  [10, [0.84, 0.88, 0.93]],
  [13, [0.9, 0.9, 0.9]],
  [16, [0.88, 0.84, 0.77]],
  [18.2, [0.78, 0.63, 0.6]],
  [19.7, [0.4, 0.29, 0.42]],
  [21.2, [0.17, 0.19, 0.34]],
  [24, [0.16, 0.19, 0.34]],
];
const smooth = (t) => t * t * (3 - 2 * t);

/** Ambient light at `hour` (0..24, fractional): { amb: [r, g, b], lum } */
export function skyAt(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && h >= KEYS[i + 1][0]) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = smooth(Math.min(1, Math.max(0, (h - a[0]) / (b[0] - a[0]))));
  const amb = a[1].map((v, k) => v + (b[1][k] - v) * t);
  return { amb, lum: amb[0] * 0.3 + amb[1] * 0.55 + amb[2] * 0.15 };
}

/** 0 = full daylight, 1 = deep night */
export function nightAt(hour) {
  const { lum } = skyAt(hour);
  return Math.min(1, Math.max(0, (0.72 - lum) / 0.5));
}
