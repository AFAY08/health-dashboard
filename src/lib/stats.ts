/** Small numeric helpers. Every function returns null for an empty input instead of NaN. */

export function mean(values: readonly number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** Sample standard deviation (n - 1). Needs at least two values. */
export function stdev(values: readonly number[]): number | null {
  const m = mean(values);
  if (m === null || values.length < 2) return null;
  return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / (values.length - 1));
}

export const min = (values: readonly number[]) => (values.length ? Math.min(...values) : null);
export const max = (values: readonly number[]) => (values.length ? Math.max(...values) : null);

/** Median (null for an empty input). */
export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b), k = Math.floor(s.length / 2);
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

/** Ranks 1..n, ties get their average rank. */
export function ranks(values: readonly number[]): number[] {
  const idx = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, error under 1.5e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Mann-Kendall trend test on values in time order: Kendall's tau and a two-sided p from the normal
 * approximation with the tie correction and a continuity correction (fine from about 10 points).
 */
export function mannKendall(values: readonly number[]): { tau: number; p: number } | null {
  const n = values.length;
  if (n < 4) return null;
  let s = 0;
  for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) s += Math.sign(values[j] - values[i]);
  const ties = new Map<number, number>();
  for (const v of values) ties.set(v, (ties.get(v) ?? 0) + 1);
  const tieTerm = [...ties.values()].reduce((a, t) => a + t * (t - 1) * (2 * t + 5), 0);
  const variance = (n * (n - 1) * (2 * n + 5) - tieTerm) / 18;
  if (!(variance > 0)) return null;
  const z = s === 0 ? 0 : (s - Math.sign(s)) / Math.sqrt(variance);
  return { tau: s / (n * (n - 1) / 2), p: Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))) };
}

/** Theil-Sen slope: the median of the slopes between every pair of points (robust to outliers). */
export function theilSen(points: readonly { t: number; y: number }[]): number | null {
  const slopes: number[] = [];
  for (let i = 0; i < points.length - 1; i++) for (let j = i + 1; j < points.length; j++) {
    const dt = points[j].t - points[i].t;
    if (dt !== 0) slopes.push((points[j].y - points[i].y) / dt);
  }
  return median(slopes);
}

/** Benjamini-Hochberg q-values (false discovery rate), in the order given; null p stays null and isn't counted. */
export function benjaminiHochberg(ps: readonly (number | null)[]): (number | null)[] {
  const real = ps.map((p, i) => ({ p, i })).filter((x): x is { p: number; i: number } => x.p !== null).sort((a, b) => a.p - b.p);
  const m = real.length, out: (number | null)[] = ps.map(() => null);
  let next = 1;
  for (let k = m - 1; k >= 0; k--) {
    next = Math.min(next, (real[k].p * m) / (k + 1));
    out[real[k].i] = next;
  }
  return out;
}
