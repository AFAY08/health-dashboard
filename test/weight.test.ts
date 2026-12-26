/**
 * Bodyweight since day one (the owner, 2026-12-10, ADR-045). Synthetic data only.
 * The regression: a 28-day window that reached before day one said -0.26 lb/wk while the weigh-ins
 * since day one said +0.30. Earlier weigh-ins must never move the rate, the smoothing or the verdict.
 */
import { describe, expect, it } from "vitest";
import { slopeWithRange, weightLine, weightTrend } from "@/lib/coach/weight";
import { addDays } from "@/lib/time";
import { buildCoach } from "@/lib/coach";

const D1 = "2026-11-27";
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
/** Daily weigh-ins from `from` for `n` days, value(k). */
const series = (from: string, n: number, f: (k: number) => number) => Array.from({ length: n }, (_, k) => ({ day: addDays(from, k), value: f(k) }));

describe("weight trend reads only weigh-ins since day one", () => {
  // Before day one: a cut from 168 down to 160 (falling 1 lb/wk). From day one: gaining +0.3 lb/wk.
  const before = series(addDays(D1, -40), 40, (k) => 168 - k / 7);
  const after = (days: number) => series(D1, days, (k) => 160 + (0.3 / 7) * k);

  it("pre-day-one weigh-ins change nothing: not the rate, the smoothing or the verdict", () => {
    const through = addDays(D1, 34);
    const withOld = weightTrend([...before, ...after(35)], through, 0.2, D1);
    const without = weightTrend(after(35), through, 0.2, D1);
    expect(withOld).toEqual(without);
    expect(withOld.ratePerWeek).toBeCloseTo(0.3, 2);   // the old code's window would have pulled this negative
    expect(withOld.latest!.trend).toBeGreaterThan(160);  // the smoothing starts from day one, not from 168
    expect(withOld.series.every((p) => p.day >= D1)).toBe(true);
  });

  it("no verdict before 28 days, and none before 20 weigh-ins", () => {
    const at = (days: number, every = 1) => weightTrend(after(days).filter((_, k) => k % every === 0), addDays(D1, days - 1), 0.2, D1);
    const early = at(14);   // 14 weigh-ins in 14 days
    expect(early.gate.ready).toBe(false);
    expect(early.verdict).toBeNull();
    expect(early.ratePerWeek).toBeNull();
    expect(weightLine(early)).toBe("Too early: needs 14 more days and 6 more weigh-ins");
    const sparse = at(40, 3);   // 40 days, 14 weigh-ins
    expect(sparse.gate.ready).toBe(false);
    expect(weightLine(sparse)).toBe("Too early: needs 6 more weigh-ins");
    expect(at(28).gate.ready).toBe(true);
  });

  it("below / above only when the 95% range excludes the goal; otherwise too close to call", () => {
    const r = rng(7);
    const noisy = (rate: number) => series(D1, 35, (k) => 160 + (rate / 7) * k + 0.8 * gauss(r));
    const through = addDays(D1, 34);
    const near = weightTrend(noisy(0.25), through, 0.2, D1);
    expect(near.verdict).toBe("too_close");
    expect(near.rateLow!).toBeLessThan(0.2);
    expect(near.rateHigh!).toBeGreaterThan(0.2);
    expect(weightTrend(series(D1, 35, (k) => 160 - (0.5 / 7) * k + (k % 2 ? 0.3 : -0.3)), through, 0.2, D1).verdict).toBe("below");
    expect(weightTrend(series(D1, 35, (k) => 160 + (1.2 / 7) * k + (k % 2 ? 0.3 : -0.3)), through, 0.2, D1).verdict).toBe("above");
    expect(weightTrend(noisy(0.25), through, null, D1).verdict).toBeNull();
  });

  it("a steady +0.2 gain with scale noise is almost never called below or above", () => {
    let called = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = rng(seed);
      const w = weightTrend(series(D1, 35, (k) => 158 + (0.2 / 7) * k + 0.8 * gauss(r)), addDays(D1, 34), 0.2, D1);
      if (w.verdict === "below" || w.verdict === "above") called++;
    }
    expect(called).toBeLessThanOrEqual(6);   // ~5% by construction
  });

  it("the range widens for day-to-day carry-over (autocorrelated water)", () => {
    const r = rng(3);
    let drift = 0;
    const pts = Array.from({ length: 28 }, (_, k) => { drift = 0.8 * drift + 0.5 * gauss(r); return { x: k, y: 160 + 0.03 * k + drift }; });
    const fit = slopeWithRange(pts)!;
    expect(fit.high - fit.low).toBeGreaterThan(0);
  });

  it("downstream: the coach input has no calorie estimate, and no weight flag before the gate", () => {
    const c = buildCoach({
      through: addDays(D1, 13), dayOne: D1, sets: [], program: [], movements: [], stallCards: [], weights: [...before, ...after(14)],
      nights: [], rhr: [], steps: [], caffeine: [], notes: [], liftGoals: [], commitments: [], areas: [], checkins: [], flags: [],
      goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: null, sleep_target_hr: null, bedtime_target: null, steps_target: null, diet: { kcal: 3000, protein_g: null, carbs_g: null, fat_g: null, water_min_oz: null, water_max_oz: null } },
      schedule: null, recentActions: [], pendingCorrections: [], questions: [], sessionNotes: [], nutrition: series(D1, 14, () => 3000).map((x) => ({ day: x.day, kcal: 3000, protein: 160, overridden: false, status: "complete" })),
    } as never);
    expect("energy" in c).toBe(false);
    expect(JSON.stringify(c)).not.toMatch(/impliedMaintenance|goalGapKcal|dietVsGoalKcal|observedSurplus/);
    expect(c.weight.verdict).toBeNull();
    expect(c.detectors.flags.map((f) => f.key)).not.toContain("weight_rate");
    expect(c.bulk.weightChangeLb).toBeNull();
  });
});
