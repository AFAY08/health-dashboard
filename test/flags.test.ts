/** Home's daily flags and the day / week scores (the owner, 2026-12-19, ADR-098). */
import { describe, expect, it } from "vitest";
import { dailyFlags, exposures, type FlagInput } from "@/lib/flags";
import { scoreDay, scoreWeek, weekStart, type ScoreInput } from "@/lib/day-score";
import type { SetRow } from "@/lib/coach/types";
import { addDays } from "@/lib/time";

const THROUGH = "2026-12-18";
const e1rm = (w: number, r: number) => w * (1 + r / 30);
const set = (exercise: string, day: string, weight: number, reps: number, p: Partial<SetRow> = {}): SetRow => ({
  session_id: `${exercise}-${day}`, day, day_name: "Anterior", exercise, exercise_order: 1, set_no: 1,
  weight, reps, rir: 1, is_warmup: false, rest_min: null, e1rm: e1rm(weight, reps), ...p,
});
const base = (o: Partial<FlagInput>): FlagInput => ({ through: THROUGH, sets: [], nights: [], protein: [], carbs: [], sleepTarget: null, proteinTarget: null, ...o });
const keys = (o: Partial<FlagInput>) => dailyFlags(base(o)).map((f) => f.key);

describe("lift flags", () => {
  it("a lift that dropped 3 sessions in a row is flagged with its sets", () => {
    const sets = [set("Bench", "2026-12-08", 190, 7), set("Bench", "2026-12-11", 190, 6), set("Bench", "2026-12-15", 190, 5), set("Bench", "2026-12-18", 185, 5)];
    const f = dailyFlags(base({ sets }));
    expect(f.map((x) => x.text)).toEqual(["Bench has regressed 3 sessions in a row: 190×7 → 190×6 → 190×5 → 185×5"]);
  });
  it("two drops, or a drop inside the noise, is not a flag", () => {
    expect(keys({ sets: [set("Bench", "2026-12-11", 190, 7), set("Bench", "2026-12-15", 190, 6), set("Bench", "2026-12-18", 190, 5)] })).toEqual([]);
    // 0.3% down each time: under T.daily.dropPct.
    expect(keys({ sets: [set("Bench", "2026-12-04", 200, 5), set("Bench", "2026-12-08", 199.5, 5), set("Bench", "2026-12-11", 199, 5), set("Bench", "2026-12-15", 198.5, 5)] }))
      .not.toContain("regressed:Bench");
  });
  it("stalled: nothing better for 2 weeks across 2+ sessions", () => {
    const sets = [set("Lat Pulldown", "2026-12-03", 160, 8), set("Lat Pulldown", "2026-12-08", 160, 7), set("Lat Pulldown", "2026-12-12", 155, 8), set("Lat Pulldown", "2026-12-17", 160, 8)];
    expect(dailyFlags(base({ sets })).map((x) => x.text)).toEqual(["Lat Pulldown has stalled for 2 weeks: best 160×8 on Dec 3, nothing better in 3 sessions since"]);
  });
  it("a heavier weight is progress, so it ends a stall (ADR-095)", () => {
    const sets = [set("Lat Pulldown", "2026-12-03", 160, 8), set("Lat Pulldown", "2026-12-08", 165, 5), set("Lat Pulldown", "2026-12-17", 165, 5)];
    expect(keys({ sets })).toEqual([]);
  });
  it("not a stall under 2 weeks or with one session since the best", () => {
    expect(keys({ sets: [set("Row", "2026-12-10", 150, 8), set("Row", "2026-12-14", 150, 7), set("Row", "2026-12-17", 150, 7)] })).toEqual([]);
    expect(keys({ sets: [set("Row", "2026-12-01", 150, 8), set("Row", "2026-12-17", 150, 7)] })).toEqual([]);
  });
  it("a lift not done for 3 weeks is left alone", () => {
    expect(keys({ sets: [set("Fly", "2026-11-01", 100, 9), set("Fly", "2026-11-08", 100, 8), set("Fly", "2026-11-15", 100, 8), set("Fly", "2026-11-20", 100, 8)] })).toEqual([]);
  });
  it("warm-ups, first sessions on a new machine and flagged sessions don't count", () => {
    const sets = [set("Bench", "2026-12-08", 190, 7), set("Bench", "2026-12-11", 100, 5, { is_warmup: true }),
      set("Bench", "2026-12-15", 100, 3, { gym_role: "calibration" }), set("Bench", "2026-12-18", 150, 3)];
    const ex = exposures(sets, [{ id: "f", scope: "session", session_id: "Bench-2026-12-18", exercise: null, set_no: null, is_warmup: null, day: null, metric: null,
      kind: "x", effect: "not_comparable", note: "", source: "lifter", created_at: "" }]);
    expect(ex.get("Bench")!.map((e) => e.day)).toEqual(["2026-12-08"]);
  });
});

describe("sleep, protein and carbs flags", () => {
  const nights = (h: number, n = 14) => Array.from({ length: n }, (_, i) => ({ day: addDays(THROUGH, 1 - i), total_sleep_hr: h, sleep_start: null }));
  it("sleep under target for 2 weeks, with the average", () => {
    const f = dailyFlags(base({ nights: nights(6.4), sleepTarget: 7.5 }));
    expect(f.map((x) => x.text)).toEqual(["Sleep has been below target for 2 weeks: 6.4 h average vs 7.5 h (14 of 14 nights under)"]);
  });
  it("no sleep flag on target, without a target, or with too few nights", () => {
    expect(keys({ nights: nights(7.6), sleepTarget: 7.5 })).toEqual([]);
    expect(keys({ nights: nights(6), sleepTarget: null })).toEqual([]);
    expect(keys({ nights: nights(6, 5), sleepTarget: 7.5 })).toEqual([]);
  });
  it("protein missed 3 fully logged days in a row; a day not logged ends the run", () => {
    const protein = [{ day: THROUGH, value: 120 }, { day: addDays(THROUGH, -1), value: 130 }, { day: addDays(THROUGH, -2), value: 140 }];
    expect(dailyFlags(base({ protein, proteinTarget: 154 })).map((x) => x.text)).toEqual(["Protein goal missed 3 days in a row: 140, 130, 120 g vs 154 g"]);
    expect(keys({ protein: [protein[0], protein[2]], proteinTarget: 154 })).toEqual([]);
    expect(keys({ protein: [protein[0], { ...protein[1], value: 160 }, protein[2]], proteinTarget: 154 })).toEqual([]);
  });
  it("low carbs only when a lift was down in yesterday's session", () => {
    const carbs = [...Array.from({ length: 14 }, (_, i) => ({ day: addDays(THROUGH, -2 - i), value: 250 })), { day: THROUGH, value: 120 }];
    const down = [set("Squat", "2026-12-15", 225, 6), set("Squat", THROUGH, 225, 4)];
    expect(dailyFlags(base({ sets: down, carbs })).map((x) => x.text)).toEqual(["Low carbs on Dec 18 (120 g vs your usual 250 g) could have hurt Squat, down from last time"]);
    expect(keys({ sets: [set("Squat", "2026-12-15", 225, 6), set("Squat", THROUGH, 225, 6)], carbs })).toEqual([]);
    expect(keys({ sets: down, carbs: carbs.map((c) => ({ ...c, value: 250 })) })).toEqual([]);
  });
  it("a normal day has no flags", () => {
    expect(dailyFlags(base({ nights: nights(7.8), sleepTarget: 7.5, protein: [{ day: THROUGH, value: 170 }], proteinTarget: 154 }))).toEqual([]);
  });
});

describe("day and week scores", () => {
  const TODAY = "2026-12-19"; // a Saturday
  const x = (o: Partial<ScoreInput> = {}): ScoreInput => ({
    today: TODAY, nights: [], protein: [], steps: [], sessionDays: new Set(), schedule: new Map([[6, "Anterior"], [3, "Posterior"]]),
    targets: { sleep: 7.5, protein: 154, steps: 10000 }, ...o,
  });
  it("today scores what is in; food and steps wait for tomorrow's file; the session is to do until logged", () => {
    const d = scoreDay(x({ nights: [{ day: TODAY, total_sleep_hr: 8, sleep_start: null }] }), TODAY);
    expect(d.items.map((i) => [i.label, i.status, i.detail])).toEqual([
      ["Sleep", "hit", "8.0 h of 7.5 h"], ["Anterior", "pending", "to do"], ["Protein", "pending", "not in yet"], ["Steps", "pending", "not in yet"],
    ]);
    expect(d.pct).toBe(100);
    expect(scoreDay(x({ sessionDays: new Set([TODAY]) }), TODAY).items.find((i) => i.key === "workout")!.status).toBe("hit");
  });
  it("a past day: hits over known targets; a planned session not logged is a miss; no target is left out", () => {
    const wed = "2026-12-16";
    const d = scoreDay(x({ nights: [{ day: wed, total_sleep_hr: 6, sleep_start: null }], protein: [{ day: wed, value: 160 }], steps: [{ day: wed, value: 12000 }],
      targets: { sleep: 7.5, protein: 154, steps: null } }), wed);
    expect(d.items.map((i) => [i.key, i.status])).toEqual([["sleep", "miss"], ["workout", "miss"], ["protein", "hit"]]);
    expect(d.pct).toBe(33);
    expect(scoreDay(x({ targets: { sleep: null, protein: null, steps: null } }), "2026-12-15").pct).toBeNull();
  });
  it("the week runs Sunday to today", () => {
    expect(weekStart(TODAY)).toBe("2026-12-13");
    expect(weekStart("2026-12-13")).toBe("2026-12-13");
    const w = scoreWeek(x({ protein: [{ day: "2026-12-14", value: 160 }, { day: "2026-12-15", value: 100 }], sessionDays: new Set(["2026-12-16"]) }));
    expect(w).toMatchObject({ from: "2026-12-13", to: TODAY, hit: 2, of: 3, pct: 67 });
  });
});
