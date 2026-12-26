import { describe, expect, it } from "vitest";
import { trainingAudit, type AuditInput } from "@/lib/coach/audit";
import { parseSchedule } from "@/lib/coach/detectors/util";
import { eachDay } from "@/lib/time";
import type { Movement, MuscleRow, CoverageRow } from "@/lib/types";

// Synthetic: Anterior Mon + Thu, Posterior Tue + Fri.
const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Cable Crunch", sets: 3, order: 2, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Abductor Machine", sets: 2, order: 3, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "Lat Pulldown", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "Wrist Extension", sets: 1, order: 2, rep_min: 3, rep_max: 8 },
];
const mv = (day_name: string, exercise: string, exposures: number, status: Movement["status"] = "learning"): Movement => ({
  day_name, exercise, status, grooved: exposures >= 6, exposures_since_reset: exposures, last_day: "2026-12-11", last_top_weight: 100,
  last_reps_at_top: 10, best_top: 100, best_reps: 10, rep_min: 3, rep_max: 8, stall_streak: 0, rest_logged: true, limiters: null,
  limiter_confirmed: true, in_program: true,
});
const muscle = (m: string, name: string, sets: number, movements: { exercise: string; day_name: string; status: Movement["status"] }[], coverage = "covered"): MuscleRow => ({
  muscle: m, display_name: name, week_volume: sets, week_provisional: false, last_week_volume: sets, last_week_provisional: false,
  limiter_coverage_this_week: coverage, limiter_coverage_last_week: coverage, muscle_stalled: false,
  probe: "not eligible: every movement must be grooved and progressing",
  movements: movements.map((x) => ({ ...x, role: "limiter" })),
});
const base = (over: Partial<AuditInput> = {}): AuditInput => ({
  through: "2026-12-11", today: "2026-12-12", dayOne: "2026-11-27", program,
  movements: [mv("Anterior", "Bench", 5), mv("Anterior", "Cable Crunch", 3), mv("Anterior", "Abductor Machine", 5), mv("Posterior", "Lat Pulldown", 5), mv("Posterior", "Wrist Extension", 1)],
  muscles: [
    muscle("chest", "Chest", 10, [{ exercise: "Bench", day_name: "Anterior", status: "learning" }]),
    muscle("abs", "Abs", 2, [{ exercise: "Cable Crunch", day_name: "Anterior", status: "learning" }]),
    muscle("lats", "Lats", 8, [{ exercise: "Lat Pulldown", day_name: "Posterior", status: "learning" }]),
    muscle("forearms", "Forearms", 4, [{ exercise: "Wrist Extension", day_name: "Posterior", status: "learning" }]),
    muscle("adductors", "Adductors", 2, [], "missing"),
  ],
  coverage: [] as CoverageRow[],
  sessions: [
    { session_id: "a1", day: "2026-12-10", day_name: "Anterior", session_note: null, duration_min: 101 },
    { session_id: "a2", day: "2026-12-07", day_name: "Anterior", session_note: null, duration_min: null },   // a clock left running reads as not timed
    { session_id: "p1", day: "2026-12-11", day_name: "Posterior", session_note: null, duration_min: 91 },
  ],
  sets: [...Array.from({ length: 20 }, (_, k) => ({ session_id: "a1", is_warmup: false, set_no: k })), ...Array.from({ length: 21 }, (_, k) => ({ session_id: "p1", is_warmup: false, set_no: k })),
    { session_id: "a1", is_warmup: true, set_no: 99 }] as unknown as AuditInput["sets"],
  schedule: parseSchedule("Anterior Mon + Thu, Posterior Tue + Fri", ["Anterior", "Posterior"]),
  notes: [], metrics: {}, steps: [{ day: "2026-12-10", value: 5000 }, { day: "2026-12-11", value: 4000 }],
  rhr: [], stepsTarget: 10000,
  ...over,
});

describe("the training audit (ADR-079)", () => {
  it("dates when each day type's lifts reach v7's 6 exposures from the split", () => {
    const a = trainingAudit(base());
    const ant = a.phase.byDayType.find((p) => p.day_name === "Anterior")!;
    expect(ant.learning.find((l) => l.exercise === "Bench")?.groovesOn).toBe("2026-12-14");
    expect(ant.learning.find((l) => l.exercise === "Cable Crunch")?.groovesOn).toBe("2026-12-21");   // 3 more: Mon 14, Thu 17, Mon 21
    expect(ant.allGroovedOn).toBe("2026-12-21");
    // A setup change restarts the count (Wrist Extension, Dec 9): 5 more Posterior sessions.
    expect(a.phase.byDayType.find((p) => p.day_name === "Posterior")!.allGroovedOn).toBe("2026-12-29");
    expect(a.phase.line).toMatch(/^Anterior: 2 of 3 lifts reach 6 exposures on Mon Dec 14, all by Mon Dec 21; Posterior: 1 of 2 lifts reach 6 exposures on Tue Dec 15, all by Tue Dec 29\./);
  });
  it("a session already logged today pushes that day type's dates to the next one", () => {
    const a = trainingAudit(base({ today: "2026-12-14", sessions: [...base().sessions, { session_id: "a3", day: "2026-12-14", day_name: "Anterior", session_note: null }] }));
    expect(a.phase.byDayType[0].learning.find((l) => l.exercise === "Bench")?.groovesOn).toBe("2026-12-17");
  });
  it("without a split it says so instead of inventing dates", () => {
    const a = trainingAudit(base({ schedule: new Map() }));
    expect(a.phase.byDayType[0].allGroovedOn).toBeNull();
    expect(a.phase.line).toMatch(/no split in Settings/);
  });
  it("volume: lowest first, the 10-20 band, muscles never the limiter, exercises with no credit", () => {
    const a = trainingAudit(base());
    expect(a.volume.muscles.map((m) => m.name)).toEqual(["Abs", "Adductors", "Forearms", "Lats", "Chest"]);
    expect(a.volume.untracked).toEqual(["Abductor Machine"]);
    expect(a.volume.neverLimiter).toEqual(["Adductors"]);
    expect(a.volume.line).toMatch(/4 of 5 under 10, 0 over 20\./);
    expect(a.dataFixes.map((f) => f.key)).toContain("untracked:Abductor Machine");
  });
  it("probes: soonest first, then lowest sets; a stalled movement blocks its muscle", () => {
    const a = trainingAudit(base());
    expect(a.probes.queue.map((q) => [q.name, q.eligibleFrom])).toEqual([["Chest", "2026-12-14"], ["Lats", "2026-12-15"], ["Abs", "2026-12-21"], ["Forearms", "2026-12-29"]]);
    const stalled = trainingAudit(base({ muscles: base().muscles.map((m) => (m.muscle === "chest" ? { ...m, movements: m.movements.map((x) => ({ ...x, status: "stalled" as const })) } : m)) }));
    expect(stalled.probes.queue.map((q) => q.name)).not.toContain("Chest");
    expect(stalled.probes.line).toMatch(/Not eligible: Chest \(Bench is stalled\)/);
  });
  it("time: only timed sessions, minutes per working set (warmups out), and the sets that fit under 120", () => {
    const t = trainingAudit(base()).time.byDayType;
    expect(t[0]).toMatchObject({ day_name: "Anterior", timed: 1, medianMin: 101, programSets: 7, minPerSet: 5.1, headroomMin: 19, setsThatFit: 3 });
    expect(t[1]).toMatchObject({ day_name: "Posterior", medianMin: 91, minPerSet: 4.3, headroomMin: 29, setsThatFit: 6 });
  });
  it("conditioning: cardio notes, runs by their words, minutes this week vs last", () => {
    const notes = [
      { day: "2026-12-10", category: "Cardio", text: "easy run", minutes: 25, distance_mi: 2.4 },
      { day: "2026-12-02", category: "Cardio", text: "bike", minutes: 30, distance_mi: null },
      { day: "2026-12-09", category: "Other", text: "went for a jog after class", minutes: null, distance_mi: null },
      { day: "2026-12-09", category: "Stress", text: "exam week", minutes: null, distance_mi: null },
    ];
    const c = trainingAudit(base({ notes })).conditioning;
    expect(c).toMatchObject({ cardioSessions: 3, runs: 2, cardioMin: 55, runMiles: 2.4, minLast7: 25, minPrev7: 30, steps7: 4500, days: 15 });
    expect(c.line).toContain("(15 days: ");   // only days since day one are loaded: the span says so
    expect(c.line).toMatch(/^3 cardio sessions logged in 15 days \(2 runs\), 25 min in the last 7 days vs 30 the 7 before/);
    expect(trainingAudit(base()).dataFixes.map((f) => f.key)).toEqual(expect.arrayContaining(["log:cardio", "export:hrv", "export:vo2"]));
  });
  it("resting HR is read against its own first 14 days, and HRV / VO2 max once they arrive", () => {
    const rhr = [...eachDay("2026-11-27", "2026-12-03").map((day) => ({ day, value: 70 })), ...eachDay("2026-12-05", "2026-12-11").map((day) => ({ day, value: 73 }))];
    const c = trainingAudit(base({ rhr, metrics: { heart_rate_variability: [{ day: "2026-12-10", value: 55 }], vo2_max: [{ day: "2026-12-08", value: 44.26 }] } })).conditioning;
    expect(c.rhr.base).toBe(71.4);   // Nov 27-Dec 10: seven at 70, Dec 5-10 at 73
    expect(c.rhr.now7).toBe(73);
    expect(c.hrvDays).toBe(1);
    expect(c.vo2max).toEqual({ day: "2026-12-08", value: 44.3 });
    const keys = trainingAudit(base({ metrics: { heart_rate_variability: [{ day: "2026-12-10", value: 55 }], vo2_max: [{ day: "2026-12-08", value: 44 }] } })).dataFixes.map((f) => f.key);
    expect(keys).not.toContain("export:hrv");
    expect(keys).not.toContain("export:vo2");
  });
  it("never says anything about money, calories or a diagnosis", () => {
    const a = JSON.stringify(trainingAudit(base()));
    expect(a).not.toMatch(/kcal|calorie|\$|spend|business|diagnos/i);
  });
});

describe("a sharp weight drop with no form reset is a data fix", () => {
  const set = (day: string, sid: string, weight: number, reps: number) =>
    ({ session_id: sid, day, day_name: "Posterior", exercise: "Wrist Extension", exercise_order: 2, set_no: 1, weight, reps, rir: 1, is_warmup: false, rest_min: null, e1rm: weight * (1 + (reps + 1) / 30) });
  const sets = [set("2026-12-01", "w1", 17.5, 7), set("2026-12-04", "w2", 17.5, 8), set("2026-12-08", "w3", 12.5, 8), set("2026-12-11", "w4", 12.5, 9)];
  const withMv = (n: number) => base({ sets: sets as never, movements: [mv("Posterior", "Wrist Extension", n)] });
  it("17.5 → 12.5 on Tue Dec 8 with 4 exposures since any reset: asked once", () => {
    const f = trainingAudit(withMv(4)).dataFixes.filter((x) => x.key.startsWith("drop:"));
    expect(f).toHaveLength(1);
    expect(f[0].key).toBe("drop:Wrist Extension:2026-12-08");
    expect(f[0].problem).toMatch(/^Wrist Extension dropped from 17.5 to 12.5 on Tue Dec 8 .* 29% loss\.$/);
  });
  it("a reset logged at or after the drop (2 exposures since) settles it; a small drop never asks", () => {
    expect(trainingAudit(withMv(2)).dataFixes.some((x) => x.key.startsWith("drop:"))).toBe(false);
    const small = [set("2026-12-04", "w2", 17.5, 8), set("2026-12-08", "w3", 15, 8)];
    expect(trainingAudit(base({ sets: small as never, movements: [mv("Posterior", "Wrist Extension", 4)] })).dataFixes.some((x) => x.key.startsWith("drop:"))).toBe(false);
  });
});

describe("easy-run days come from the split", () => {
  it("Anterior Mon + Thu, Posterior Tue + Fri: Sat (two days before Mon), then Sun, then Wed", () => {
    const c = trainingAudit(base()).conditioning;
    expect(c.runDays).toEqual(["Sat", "Sun", "Wed"]);
    expect(c.line).toMatch(/easy-run days on your split, furthest from the next lift first: Sat, Sun, Wed\.$/);
    expect(trainingAudit(base({ schedule: new Map() })).conditioning.runDays).toEqual([]);
  });
});
