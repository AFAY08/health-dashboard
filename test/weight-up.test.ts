/**
 * When the weight goes up (ADR-089): the Try engine's same-weight step run session by session until v7's top of
 * the range, plus the grooving wait, dated from the split. Synthetic data on the owner's split (Anterior Mon + Thu,
 * Posterior Tue + Fri); every same-weight set pair adds one rep, so every lift's learned gain is exactly 1.
 */
import { describe, expect, it } from "vitest";
import { repsToTop, sessionsToTop, weightUps } from "@/lib/coach/weight-up";
import { liftSummary } from "@/lib/coach/lifts";
import { nextSession } from "@/lib/coach/plan";
import { liftSuggestions, mergeSuggestions, repGains, sameWeightReps } from "@/lib/coach/suggest";
import { tryNext, type LastTime } from "@/lib/workout";
import { compactCoachInput } from "@/lib/analysis/compact";
import type { Movement } from "@/lib/types";
import type { ProgramRow, SetRow } from "@/lib/coach/types";

const ANT = ["2026-12-03", "2026-12-07", "2026-12-10"];
const row = (exercise: string, day: string, set_no: number, weight: number, reps: number, rir: number | null) =>
  ({ session_id: `s-${day}`, day, day_name: ANT.includes(day) ? "Anterior" : "Posterior", exercise, exercise_order: 1, set_no, weight, reps, rir,
    is_warmup: false, rest_min: set_no === 1 ? null : 3, e1rm: weight * (1 + (reps + (rir ?? 0)) / 30) }) as unknown as SetRow;
const pair = (exercise: string, day: string, weight: number, reps: number[], rir: number) => reps.map((r, k) => row(exercise, day, k + 1, weight, r, rir));
const sets: SetRow[] = [
  // Bench: +1 a set each session (4 pairs: its own pace). Fly: at the top last time. Squat: capped, last time at 0 RIR.
  ...pair("Bench", "2026-12-03", 190, [3, 1], 0), ...pair("Bench", "2026-12-07", 190, [4, 2], 0), ...pair("Bench", "2026-12-10", 190, [5, 3], 0),
  ...pair("Fly", "2026-12-07", 22.5, [7, 7, 6], 0), ...pair("Fly", "2026-12-10", 22.5, [8, 8, 7], 0),
  ...pair("Barbell Squat", "2026-12-07", 235, [4, 2], 1), ...pair("Barbell Squat", "2026-12-10", 235, [5, 3], 0),
  // Calf Press: at the top but still learning (4 of 6). Pulldown: stalled (a new weight each time, so no pairs).
  ...pair("Calf Press", "2026-12-08", 320, [7, 7], 0), ...pair("Calf Press", "2026-12-11", 320, [8, 8], 0),
  ...pair("Pulldown", "2026-12-08", 165, [7, 6], 0), ...pair("Pulldown", "2026-12-11", 170, [7, 6], 0),
];
const prog = (day_name: string, exercise: string, order: number, n: number): ProgramRow => ({ day_name, exercise, order, sets: n, rep_min: 3, rep_max: 8 });
const program: ProgramRow[] = [prog("Anterior", "Bench", 1, 2), prog("Anterior", "Fly", 2, 3), prog("Anterior", "Barbell Squat", 3, 2),
  prog("Posterior", "Calf Press", 1, 2), prog("Posterior", "Pulldown", 2, 2), prog("Posterior", "Row", 3, 2)];
const mv = (day_name: string, exercise: string, status: Movement["status"], exposures: number): Movement => ({
  day_name, exercise, status, grooved: exposures >= 6, exposures_since_reset: exposures, last_day: "2026-12-10", last_top_weight: 0, last_reps_at_top: 0,
  best_top: 0, best_reps: 0, rep_min: 3, rep_max: 8, stall_streak: status === "stalled" ? 3 : 0, rest_logged: true, limiters: null, limiter_confirmed: false, in_program: true });
const movements = [mv("Anterior", "Bench", "progressing", 8), mv("Anterior", "Fly", "add_weight", 8), mv("Anterior", "Barbell Squat", "progressing", 8),
  mv("Posterior", "Calf Press", "learning", 4), mv("Posterior", "Pulldown", "stalled", 8)];
const exercises = [...new Set([...program.map((p) => p.exercise), ...sets.map((s) => s.exercise)])];
const lifts = new Map(exercises.map((e) => [e, liftSummary(sets, e, undefined, [])]));
const schedule = new Map([[1, "Anterior"], [4, "Anterior"], [2, "Posterior"], [5, "Posterior"]]);
const TODAY = "2026-12-13";   // a Sunday
const plans = ["Anterior", "Posterior"].map((dt) => nextSession(program.filter((p) => p.day_name === dt), movements, lifts, [], schedule, TODAY));
const out = weightUps({ plans, sets, flags: [], lifts, movements, schedule });
const item = (ex: string) => out.items.find((x) => x.exercise === ex)!;

describe("reps and sessions to v7's top of the range", () => {
  it("counts every set to top − 1 and one at the top", () => {
    expect(repsToTop([5, 3], 8)).toBe(7);
    expect(repsToTop([8, 6], 8)).toBe(1);
    expect(repsToTop([7, 7], 8)).toBe(1);
    expect(repsToTop([8, 8], 8)).toBe(0);
    expect(repsToTop([9], 8)).toBe(0);
  });
  it("steps the Try engine's same-weight rule session by session", () => {
    const s = (reps: number[]) => reps.map((r) => ({ weight: 190, reps: r, rir: 0 }));
    expect(sessionsToTop(s([5, 3]), { low: 1, high: 2 }, [3, 8])).toBe(4);   // 6/4, 7/5, 8/6, 8/7
    expect(sessionsToTop(s([5, 3]), { low: 0.5, high: 1 }, [3, 8])).toBe(7); // one rep a session
    expect(sessionsToTop(s([8, 7]), { low: 1, high: 2 }, [3, 8])).toBe(0);
    expect(sessionsToTop(s([3, 3, 3]), { low: 0.1, high: 0.2 }, [3, 12], 5)).toBeNull();   // past the limit
  });
});

describe("coach.weightUp", () => {
  it("dates a same-weight lift from the split, at its own pace", () => {
    const b = item("Bench");
    expect(b).toMatchObject({ day_name: "Anterior", weight: 190, now: [5, 3], repsToGo: 7, sessions: 4, toGroove: 0, learning: false,
      topOn: "2026-12-24", upOn: "2026-12-28", pace: 1, ownPace: true });
    expect(b.short).toBe("Weight up Mon Dec 28 if you meet each Try (7 reps to go)");
    expect(b.line).toBe("Bench (Anterior): 190 × 5/3, 7 reps to the top of the range (every set 7+, one at 8). Meeting each Try at your pace (+1 rep a set a session), it gets there in 4 sessions (Thu Dec 24). The weight goes up Mon Dec 28.");
  });
  it("says the weight goes up next session when v7 says add weight", () => {
    const f = item("Fly");
    expect(f).toMatchObject({ sessions: 0, repsToGo: 0, upOn: "2026-12-14" });
    expect(f.short).toMatch(/^Weight up this session: [\d.]+ lb$/);
  });
  it("counts a capped lift's sets at 1 RIR, as its Try does", () => {
    const q = item("Barbell Squat");
    expect(q).toMatchObject({ now: [4, 2], repsToGo: 9, sessions: 5, topOn: "2026-12-28", upOn: "2026-12-31" });
    expect(q.line).toContain("235 × 4/2 counted at 1 RIR, 9 reps to the top of the range");
  });
  it("waits for grooving when the reps are already there", () => {
    const c = item("Calf Press");
    expect(c).toMatchObject({ repsToGo: 0, sessions: 2, toGroove: 2, learning: true, topOn: null, upOn: "2026-12-22" });
    expect(c.short).toBe("Weight up Tue Dec 22 at the earliest: still learning (4 of 6)");
    expect(c.line).toContain("already at the top of the range. It is still learning (4 of 6 sessions)");
  });
  it("forecasts nothing for a stalled lift or one with no comparable session", () => {
    expect(out.items.map((x) => x.exercise)).toEqual(["Fly", "Calf Press", "Bench", "Barbell Squat"]);
    expect(out.skipped).toEqual([
      { exercise: "Pulldown", day_name: "Posterior", reason: "stalled: v7 Part 5's checklist comes first" },
      { exercise: "Row", day_name: "Posterior", reason: "no comparable session yet" },
    ]);
    expect(out.line).toBe("Next weight increases if each Try is met: Fly Mon Dec 14; Calf Press Tue Dec 22; Bench Mon Dec 28; Barbell Squat Thu Dec 31. Not forecast: Pulldown (stalled), Row (no comparable session yet).");
  });
  it("without a split it counts sessions instead of dates", () => {
    const noSplit = ["Anterior"].map((dt) => nextSession(program.filter((p) => p.day_name === dt), movements, lifts, []));
    const b = weightUps({ plans: noSplit, sets, flags: [], lifts, movements, schedule: null }).items.find((x) => x.exercise === "Bench")!;
    expect(b).toMatchObject({ sessions: 4, upOn: null, topOn: null });
    expect(b.short).toBe("Weight up after 4 sessions if you meet each Try (7 reps to go)");
  });
});

describe("one definition with the Try numbers", () => {
  it("the forecast's first step is the engine's Try for the next session", () => {
    const s = liftSuggestions({ plan: plans[0], sets, flags: [], lifts, readiness: null, today: TODAY });
    const bench = s.items.find((x) => x.exercise === "Bench")!;
    expect(bench.sets.map((x) => x.reps)).toEqual([6, 4]);
    const gain = repGains(sets, [], lifts).get("Bench")!;
    expect(sameWeightReps([{ weight: 190, reps: 5, rir: 0 }, { weight: 190, reps: 3, rir: 0 }], gain, [3, 8])).toEqual([6, 4]);
  });
  it("the logger gets the line with the stored Try, and the coach input drops the duplicate", () => {
    const s = liftSuggestions({ plan: plans[0], sets, flags: [], lifts, readiness: null, today: TODAY });
    for (const it of s.items) it.weight_up = out.items.find((x) => x.exercise === it.exercise && x.day_name === it.day_name)?.short ?? null;
    const stored = mergeSuggestions(s, null);
    expect(stored.items.find((x) => x.exercise === "Bench")!.weight_up).toBe("Weight up Mon Dec 28 if you meet each Try (7 reps to go)");
    const last = new Map<string, LastTime>([["Bench", { day: "2026-12-10", session_id: "s-2026-12-10", sets: [] }]]);
    expect(tryNext([{ lift_suggestions: stored }], "Anterior", last).get("Bench")!.weightUp).toBe("Weight up Mon Dec 28 if you meet each Try (7 reps to go)");
    // The brief writes the weight-up line into the note (ADR-090): the coach's input no longer carries the forecast.
    const compact = compactCoachInput({ weightUp: out }) as unknown as Record<string, unknown>;
    expect(compact).not.toHaveProperty("weightUp");
  });
});
