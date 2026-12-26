/**
 * Personal patterns, reported only with enough paired data and a real, meaningful effect:
 * split the pairs at the median of the driver, compare outcome means, effect size d
 * (difference / pooled SD). Reportable when |d| >= 0.5, each half has enough pairs, and the
 * difference is significant (Welch t, p < 0.01): |d| alone passes ~18% of pure noise at 30 pairs.
 */
import { bedtimeMinutes } from "../sleep";
import { T } from "./detectors/config";
import { mean, stdev } from "../stats";
import { addDays } from "../time";
import type { LiftSummary } from "./lifts";
import type { NutritionDay } from "./detectors/types";
import { gate, type DayValue, type Gate, type Night } from "./types";

export interface Pattern {
  key: string; label: string; gate: Gate;
  n: number; lowMean: number | null; highMean: number | null; d: number | null;
  /** Welch t statistic of the two halves (null when it can't be computed). */
  t: number | null;
  reportable: boolean; summary: string | null;
  /** confirmed = reportable; leaning = could be chance (6+ a side, |d| >= 0.5, permutation p < 0.2); null = neither. */
  status: "confirmed" | "leaning" | null;
  /** Two-sided permutation p of the mean difference (null under 6 pairs a side). */
  p: number | null;
  /** Leaning only: what would settle it, one line. */
  settle: string | null;
}

/** Seeded PRNG (mulberry32): the same data gives the same p every run. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * Two-sided permutation test of the difference in means between two groups. With `stopAt`, it stops once that
 * many shuffles beat the observed difference and returns hits / shuffles done (Besag and Clifford's sequential
 * p, a valid p-value): a clearly null test ends after a few dozen shuffles, a small p still runs them all.
 */
export function permutationP(low: number[], high: number[], shuffles: number = T.patterns.leanShuffles, stopAt?: number): number | null {
  if (low.length < 2 || high.length < 2) return null;
  const all = [...low, ...high];
  const m = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
  const observed = Math.abs(m(high) - m(low));
  const r = rng(all.length * 7919 + Math.round(observed * 1000));
  let hits = 0;
  const xs = [...all], cut = low.length;
  // The mean of xs[from..to), summed in the same order as `m` (the same p to the last bit), without a copy per shuffle.
  const part = (from: number, to: number) => { let a = 0; for (let i = from; i < to; i++) a += xs[i]; return a / (to - from); };
  for (let k = 0; k < shuffles; k++) {
    for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; }
    const diff = Math.abs(part(cut, xs.length) - part(0, cut));
    if (diff >= observed - 1e-12 && ++hits === stopAt) return hits / (k + 1);
  }
  return (hits + 1) / (shuffles + 1);
}

/**
 * Two-sided critical |t| for z = `z` (2.576 = p < 0.01) at `df` degrees of freedom
 * (Cornish-Fisher expansion of the t quantile; accurate to ~1% for df >= 4).
 */
export function tCritical(z: number, df: number): number {
  if (!(df > 0)) return Infinity;
  return z + (z ** 3 + z) / (4 * df) + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * df ** 2);
}

function compare(pairs: { x: number; y: number }[]) {
  const xs = pairs.map((p) => p.x).sort((a, b) => a - b);
  const med = xs[Math.floor(xs.length / 2)];
  return groups(pairs.filter((p) => p.x < med).map((p) => p.y), pairs.filter((p) => p.x >= med).map((p) => p.y));
}

/** Two groups' means, effect size d and Welch t (with its degrees of freedom). */
export function groups(low: number[], high: number[]) {
  const lm = mean(low), hm = mean(high), ls = stdev(low), hs = stdev(high);
  const pooled = ls !== null && hs !== null ? Math.sqrt((ls ** 2 + hs ** 2) / 2) : null;
  const d = lm !== null && hm !== null && pooled ? Math.round(((hm - lm) / pooled) * 100) / 100 : null;
  // Welch t and its Welch-Satterthwaite degrees of freedom.
  let t: number | null = null, df = 0;
  if (lm !== null && hm !== null && ls !== null && hs !== null && low.length > 1 && high.length > 1) {
    const vl = ls ** 2 / low.length, vh = hs ** 2 / high.length;
    if (vl + vh > 0) {
      t = (hm - lm) / Math.sqrt(vl + vh);
      df = (vl + vh) ** 2 / (vl ** 2 / (low.length - 1) + vh ** 2 / (high.length - 1));
    }
  }
  return { low, high, lm, hm, d, t, df };
}

/** Is `high` vs `low` a real difference: |d| >= the pattern threshold, Welch p < 0.01, enough in each group. */
export function groupsReportable(c: ReturnType<typeof groups>, minGroup: number): boolean {
  const significant = c.t !== null && Math.abs(c.t) >= tCritical(T.patterns.minZ, c.df);
  return c.d !== null && Math.abs(c.d) >= T.patterns.minAbsD && significant && c.low.length >= minGroup && c.high.length >= minGroup;
}

export function build(key: string, label: string, pairs: { x: number; y: number }[], need: number, minGroup: number, unit: string, describe: (lm: number, hm: number) => string, settle?: string): Pattern {
  const g = gate(`pattern:${key}`, label, pairs.length, need, unit);
  const lean = T.patterns.leanMinGroup;
  const empty = { key, label, gate: g, n: pairs.length, lowMean: null, highMean: null, d: null, t: null, reportable: false, summary: null, status: null, p: null, settle: null };
  if (!g.ready && pairs.length < 2 * lean) return empty;
  const c = compare(pairs);
  const reportable = g.ready && groupsReportable(c, minGroup);
  // Confirmed is exactly the bar the patterns detector reports at: reportable and a difference big enough to act on.
  const avg = c.lm !== null && c.hm !== null ? (Math.abs(c.lm) + Math.abs(c.hm)) / 2 : 0;
  const bigEnough = c.lm !== null && c.hm !== null && (!avg || Math.abs(c.hm - c.lm) / avg >= T.patterns.minRelDiff);
  const confirmed = reportable && bigEnough;
  const p = c.low.length >= lean && c.high.length >= lean ? permutationP(c.low, c.high) : null;
  const leaning = !reportable && bigEnough && c.d !== null && Math.abs(c.d) >= T.patterns.minAbsD && p !== null && p < T.patterns.leanP;
  const more = Math.max(0, need - pairs.length);
  return { key, label, gate: g, n: pairs.length, lowMean: c.lm, highMean: c.hm, d: c.d, t: c.t, reportable,
    summary: (confirmed || leaning) && c.lm !== null && c.hm !== null ? describe(c.lm, c.hm) : null,
    status: confirmed ? "confirmed" : leaning ? "leaning" : null, p: p === null ? null : Math.round(p * 1000) / 1000,
    settle: leaning ? `${settle ? `${settle}; ` : ""}${more ? `${more} more ${unit} before it can be confirmed` : "more of the same data to confirm or drop it"}` : null };
}

/** At most one leaning pattern is shown (dashboard and note): the lowest p. The rest lose their leaning status. */
export function oneLeaning(ps: Pattern[]): Pattern[] {
  const best = ps.filter((x) => x.status === "leaning").sort((a, b) => (a.p ?? 1) - (b.p ?? 1))[0];
  return ps.map((x) => x.status === "leaning" && x !== best ? { ...x, status: null, summary: null, settle: null } : x);
}

/**
 * Per session day, each lift's % e1RM change vs its previous comparable exposure (flagged exposures left out):
 * the performance a pattern pairs with what came before. Shared with the discovery scan (`scan.ts`).
 */
export function sessionChanges(lifts: Map<string, LiftSummary>): Map<string, number[]> {
  const bySession = new Map<string, number[]>();
  for (const l of lifts.values()) l.exposures.filter((e) => !e.flag).forEach((e, i, ex) => {
    const prev = ex[i - 1]; if (!prev || !prev.e1rm) return;
    bySession.set(e.day, [...(bySession.get(e.day) ?? []), ((e.e1rm - prev.e1rm) / prev.e1rm) * 100]);
  });
  return bySession;
}

/**
 * Pairings: bedtime → sleep, caffeine → sleep and → that night's bedtime, and what came before a session → that session's
 * performance (sleep and bedtime the night before, counted kcal the day before, resting HR that
 * morning), plus days since a lift's previous session → that lift's change. Performance is the
 * average % e1RM change of the session's lifts vs each one's previous comparable exposure.
 * Each pairing is tested at p < 0.01 on its own; with eight of them, about one false finding in
 * twelve runs of pure noise, so a pattern is a finding to test, and the coach says so.
 */
export function patterns(nights: Night[], caffeine: DayValue[], lifts: Map<string, LiftSummary>, nutrition: NutritionDay[] = [], rhr: DayValue[] = []): Pattern[] {
  const nightByDay = new Map(nights.map((n) => [n.day, Number(n.total_sleep_hr)]));
  // 1. Bedtime -> sleep length (same night)
  const bed = nights.filter((n) => n.sleep_start).map((n) => ({ x: bedtimeMinutes(n.sleep_start as string), y: Number(n.total_sleep_hr) }));
  // 2. Caffeine on a day -> sleep the night after (night belongs to the wake day)
  const caf = caffeine.flatMap((c) => { const s = nightByDay.get(addDays(c.day, 1)); return s === undefined ? [] : [{ x: Number(c.value), y: s }]; });
  // 3. Sleep the night before a session -> that session's average e1RM change vs each lift's previous exposure (%)
  const bySession = sessionChanges(lifts);
  const pairBefore = (driver: (day: string) => number | undefined) => [...bySession.entries()].flatMap(([day, changes]) => {
    const x = driver(day); const m = mean(changes); return x === undefined || !Number.isFinite(x) || m === null ? [] : [{ x, y: m }];
  });
  const perf = pairBefore((day) => nightByDay.get(day));
  const bedByDay = new Map(nights.filter((n) => n.sleep_start).map((n) => [n.day, bedtimeMinutes(n.sleep_start as string)]));
  // 2b. Caffeine on a day (daily total) -> bedtime that night (wake day + 1; refine 2, Part 1)
  const cafBed = caffeine.flatMap((c) => { const b = bedByDay.get(addDays(c.day, 1)); return b === undefined ? [] : [{ x: Number(c.value), y: b }]; });
  const kcalByDay = new Map(nutrition.filter((d) => d.status === "complete" && d.kcal !== null).map((d) => [d.day, Number(d.kcal)]));
  const rhrByDay = new Map(rhr.map((r) => [r.day, Number(r.value)]));
  // 4. Days since this lift's previous comparable exposure -> its % change (one pair per exposure)
  const gaps: { x: number; y: number }[] = [];
  for (const l of lifts.values()) l.exposures.filter((e) => !e.flag).forEach((e, i, ex) => {
    const prev = ex[i - 1]; if (!prev || !prev.e1rm) return;
    gaps.push({ x: Math.round((Date.parse(e.day) - Date.parse(prev.day)) / 864e5), y: ((e.e1rm - prev.e1rm) / prev.e1rm) * 100 });
  });
  return [
    build("bedtime_sleep", "Later bedtime → shorter sleep?", bed, 30, 10, "nights with a bedtime",
      (lm, hm) => `Later-bedtime nights averaged ${hm.toFixed(2)} h vs ${lm.toFixed(2)} h on earlier nights.`, "7 nights in bed by your target, then compare"),
    build("caffeine_sleep", "More caffeine → less sleep?", caf, 30, 10, "days with caffeine and the next night's sleep",
      (lm, hm) => `Higher-caffeine days were followed by ${hm.toFixed(2)} h of sleep vs ${lm.toFixed(2)} h after lower-caffeine days.`, "a week with no caffeine after noon, then compare"),
    build("caffeine_bedtime", "More caffeine → later bedtime?", cafBed, 30, 10, "days with caffeine and that night's bedtime",
      (lm, hm) => `Higher-caffeine days were followed by a bedtime ${Math.round(hm - lm)} min ${hm >= lm ? "later" : "earlier"} than lower-caffeine days.`, "a week with no caffeine after noon, then compare"),
    build("sleep_performance", "Sleep before a session → performance?", perf, 10, 5, "sessions with the night before recorded",
      (lm, hm) => `After longer nights, lifts moved ${hm.toFixed(1)}% vs ${lm.toFixed(1)}% after shorter nights (avg e1RM change per lift).`, "your sleep target before the next 4 sessions"),
    build("bedtime_performance", "Bedtime the night before → performance?", pairBefore((day) => bedByDay.get(day)), 10, 5, "sessions with the bedtime before",
      (lm, hm) => `After later bedtimes, lifts moved ${hm.toFixed(1)}% vs ${lm.toFixed(1)}% after earlier ones (avg e1RM change per lift).`, "in bed by your target before the next 4 sessions"),
    build("kcal_performance", "Food the day before → performance?", pairBefore((day) => kcalByDay.get(addDays(day, -1))), 10, 5, "sessions after a fully logged day",
      (lm, hm) => `After higher-calorie days, lifts moved ${hm.toFixed(1)}% vs ${lm.toFixed(1)}% after lower ones (avg e1RM change per lift).`),
    build("rhr_performance", "Morning resting HR → performance?", pairBefore((day) => rhrByDay.get(day)), 10, 5, "sessions with that morning's resting HR",
      (lm, hm) => `On higher resting-HR mornings, lifts moved ${hm.toFixed(1)}% vs ${lm.toFixed(1)}% on lower ones (avg e1RM change per lift).`),
    build("gap_performance", "Days between sessions of a lift → its progress?", gaps, 20, 8, "lift sessions with a previous one",
      (lm, hm) => `With longer gaps since the lift's last session, it moved ${hm.toFixed(1)}% vs ${lm.toFixed(1)}% with shorter gaps.`),
  ];
}
