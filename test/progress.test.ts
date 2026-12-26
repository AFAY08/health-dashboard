/** coach.progress (is the program working), coach.lifts[].rest (v7 Part 6), energy gaps, noteSection. */
import { describe, expect, it } from "vitest";
import { liftSummary } from "@/lib/coach/lifts";
import { programProgress, signTestP } from "@/lib/coach/progress";
import type { SetRow } from "@/lib/coach/types";

const set = (day: string, weight: number, reps: number, rest: number | null = 3, exercise = "Bench"): SetRow => ({
  session_id: `s${day}${exercise}`, day, day_name: "Anterior", exercise, exercise_order: 1, set_no: 1,
  weight, reps, rir: 1, is_warmup: false, rest_min: rest, e1rm: weight * (1 + reps / 30),
});

describe("sign test", () => {
  it("matches the binomial tail", () => {
    expect(signTestP(0, 4)).toBe(1);
    expect(signTestP(4, 4)).toBeCloseTo(1 / 16, 6);
    expect(signTestP(5, 6)).toBeCloseTo(7 / 64, 6);
    expect(signTestP(1, 0)).toBe(1);
  });
});

describe("program progress", () => {
  const bulk = (rows: [string, number][], days = 28) => ({
    gate: { key: "bulk_quality", label: "", have: rows.length, need: 3, unit: "", ready: true } as never,
    weightChangeLb: null, weightChangePct: null, lifts: rows.map(([exercise, e1rmChangePct]) => ({ exercise, e1rmChangePct, days })),
    medianLiftPct: null, liftsUp: 0, liftsFlat: 0, liftsDown: 0, read: null,
  });
  it("calls it working only when more lifts rose than chance allows", () => {
    const p = programProgress([], bulk([["A", 3], ["B", 2], ["C", 4], ["D", 5], ["E", 0.5]]));
    expect(p.up).toEqual(["A", "B", "C", "D"]); expect(p.held).toEqual(["E"]);
    expect(p.pUp).toBeCloseTo(0.063, 3); expect(p.read).toBe("working");
    expect(programProgress([], bulk([["A", 3], ["B", -2], ["C", 4], ["D", 5]])).read).toBe("unclear");
    expect(programProgress([], bulk([["A", -3], ["B", -2], ["C", -4], ["D", -5]])).read).toBe("going_backwards");
  });
  it("waits for enough lifts", () => {
    const p = programProgress([], bulk([["A", 3], ["B", 2], ["C", 4]]));
    expect(p.gate.ready).toBe(false); expect(p.read).toBeNull();
    expect(p.spanDays).toBe(28);
  });
  it("gives no verdict while the changes span under two weeks (one session to the next is wobble)", () => {
    const p = programProgress([], bulk([["A", 3], ["B", 2], ["C", 4], ["D", 5], ["E", 6]], 6));
    expect(p.spanDays).toBe(6); expect(p.pUp).toBeLessThan(0.1); expect(p.read).toBeNull();
  });
});

describe("rest check (v7 Part 6)", () => {
  const base = [set("2026-11-20", 185, 6), set("2026-11-23", 185, 7), set("2026-11-26", 185, 6)];
  it("passes rest within a minute of usual and fails beyond it", () => {
    expect(liftSummary([...base, set("2026-11-29", 185, 7, 3.8)], "Bench", undefined).rest).toEqual({ usualMin: 3, lastMin: 3.8, offByMin: 0.8, withinUsual: true });
    const off = liftSummary([...base, set("2026-11-29", 185, 7, 5.5)], "Bench", undefined);
    expect(off.rest.withinUsual).toBe(false);
    const p = programProgress([off], { gate: { ready: false } as never, weightChangeLb: null, weightChangePct: null, lifts: [], medianLiftPct: null, liftsUp: 0, liftsFlat: 0, liftsDown: 0, read: null });
    expect(p.restOff).toEqual([{ exercise: "Bench", usualMin: 3, lastMin: 5.5 }]);
  });
  it("says it can't be checked when rest wasn't logged", () => {
    expect(liftSummary([...base, set("2026-11-29", 185, 7, null)], "Bench", undefined).rest.withinUsual).toBeNull();
  });
});

import { patterns } from "@/lib/coach/patterns";
describe("performance patterns", () => {
  // 12 Bench sessions; the morning resting HR is high on every other one, and those sessions drop.
  const days = Array.from({ length: 13 }, (_, i) => `2026-11-${String(i * 2 + 1).padStart(2, "0")}`);
  const sets: SetRow[] = []; let w = 185;
  days.forEach((d, i) => { if (i) w += i % 2 ? 5 : -4; sets.push(set(d, w, 6)); });
  const lifts = new Map([["Bench", liftSummary(sets, "Bench", undefined)]]);
  const rhr = days.map((day, i) => ({ day, value: i % 2 ? 55 + (i % 3) : 62 + (i % 3) }));
  const nutrition = days.map((d, i) => ({ day: d, kcal: 3000, protein: null, overridden: false, status: i ? "complete" : "incomplete" }));
  const byKey = Object.fromEntries(patterns([], [], lifts, nutrition, rhr).map((p) => [p.key, p]));

  it("finds a real link between morning resting HR and the session", () => {
    const p = byKey.rhr_performance;
    expect(p.gate.ready).toBe(true);
    expect(p.reportable).toBe(true);
    expect(p.highMean!).toBeLessThan(p.lowMean!);
  });
  it("stays silent without enough pairs, and pairs kcal with the day before", () => {
    expect(byKey.kcal_performance.n).toBe(0);           // logged days are the session days, not the day before
    expect(byKey.gap_performance.gate.ready).toBe(false); // 12 lift changes of 20 needed
    expect(byKey.bedtime_performance.n).toBe(0);
  });
});

describe("lift trend span", () => {
  it("gives no weekly rate until the sessions span two weeks (three in six days is one good day, not a rate)", () => {
    const short = liftSummary([set("2026-11-27", 185, 6), set("2026-11-30", 185, 8), set("2026-12-03", 195, 7)], "Bench", undefined);
    expect(short.trendGate.ready).toBe(true);
    expect(short.trendSpanDays).toBe(6);
    expect(short.e1rmPerWeek).toBeNull();
    expect(short.change4w).not.toBeNull();     // the measured change (labelled with its real span) still shows
    const long = liftSummary([set("2026-11-20", 185, 6), set("2026-11-27", 185, 7), set("2026-12-04", 190, 7)], "Bench", undefined);
    expect(long.trendSpanDays).toBe(14);
    expect(long.e1rmPerWeek).toBeGreaterThan(0);
  });
});
