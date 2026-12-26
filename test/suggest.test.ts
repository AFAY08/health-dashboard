/** Per-set "Try" numbers (ADR-024): engine baseline, the coach's limits, and what gets stored. All data synthetic. */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { onStep, smallestIncrement } from "@/lib/coach/lifts";
import { tryNext, type TryNext } from "@/lib/workout";

/** "190-5 | 190-3", for comparing Try numbers. */
const fmtTry = (t: TryNext) => t.sets.map((s) => `${s.weight}-${s.reps}`).join(" | ");
import { liftSuggestionProblem, liftSuggestions, mergeSuggestions, predictReps, repAdds } from "@/lib/coach/suggest";
import type { CoachRaw, SetRow } from "@/lib/coach/types";

const THROUGH = "2026-12-20";
const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
];
const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
const base = (over: Partial<CoachRaw> = {}): CoachRaw => ({
  through: THROUGH, dayOne: "2000-01-01", sets: [], program, movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
  notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [], ...over,
});
/** One session: weight, reps per set, RIR per set. */
const session = (day: string, weight: number | number[], reps: number[], rir: (number | null)[] | number = 1, exercise = "Bench"): SetRow[] =>
  reps.map((r, i) => {
    const w = Array.isArray(weight) ? weight[i] : weight;
    const q = Array.isArray(rir) ? rir[i] : rir;
    return { session_id: `s-${day}-${exercise}`, day, day_name: "Anterior", exercise, exercise_order: 1, set_no: i + 1, weight: w, reps: r, rir: q,
      is_warmup: false, rest_min: 3, e1rm: Math.round(w * (1 + (r + (q ?? 0)) / 30) * 10) / 10 };
  });
const coach = (sets: SetRow[], over: Partial<CoachRaw> = {}) => buildCoach(base({ sets, ...over }));
const bench = (sets: SetRow[], over: Partial<CoachRaw> = {}) => coach(sets, over).suggestions.items.find((x) => x.exercise === "Bench")!;

describe("engine baseline", () => {
  it("the owner's example: 185×5 @0 · 185×3 @1 → 185-6 | 185-4 (weight only goes up when earned)", () => {
    const s = bench(session("2026-12-15", 185, [5, 3], [0, 1]));
    expect(s.sets).toEqual([{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }]);
    expect(s.basis_session_id).toBe("s-2026-12-15-Bench");
    expect(s.push).toBe(false);
    expect(s.limits[0].heavier).toBeNull();
  });
  it("+2 reps where a set was left at 2+ RIR, and that earns a push", () => {
    const s = bench(session("2026-12-15", 185, [5, 4], [2, 2]));
    expect(s.sets).toEqual([{ weight: 185, reps: 7 }, { weight: 185, reps: 6 }]);
    expect(s.push).toBe(true);
    expect(s.pushWhy).toMatch(/2\+ RIR/);
    // Heavier: one step (+5, the default) at the reps the e1RM predicts.
    expect(s.limits[0].heavier).toEqual({ weight: 190, minReps: 4, maxReps: predictReps(185 * (1 + 7 / 30), 190) });
  });
  it("top of the range at 0-1 RIR: the auto-applied load, reps from the e1RM at the new weight", () => {
    const sets = [...session("2026-12-08", 180, [8, 7]), ...session("2026-12-15", 185, [8, 8], [1, 1])];
    const s = bench(sets);
    expect(s.sets.map((x) => x.weight)).toEqual([190, 190]);
    expect(s.sets[0].reps).toBe(predictReps(185 * (1 + 9 / 30), 190));
    expect(s.sets.every((x) => x.reps >= 3 && x.reps <= 8)).toBe(true);
    expect(s.why).toMatch(/\+5 lb/);
  });
  it("caps at the top of the range and never asks for fewer reps than last time", () => {
    expect(bench(session("2026-12-15", 185, [8, 6], [0, 0])).sets.map((x) => x.reps)).toEqual([8, 7]);
    // Set 2 beat set 1 last time: it isn't asked to beat set 1's target, but keeps its own 5.
    expect(bench(session("2026-12-15", 185, [3, 5], [0, 0])).sets.map((x) => x.reps)).toEqual([4, 5]);
  });
  it("a set below the range floor: the auto-applied load drop, at least the floor in reps", () => {
    const s = bench(session("2026-12-15", 185, [2, 2], [0, 0]));
    expect(s.sets).toEqual([{ weight: 180, reps: 3 }, { weight: 180, reps: 3 }]);
    expect(s.why).toMatch(/below 3 reps: -5 lb/);
  });
  it("real-log shapes: past the top holds its reps, half RIR, back-off sets, v7 learning holds the weight", () => {
    const mv = { day_name: "Anterior", exercise: "Bench", status: "learning" as const, grooved: false, exposures_since_reset: 1, last_day: "2026-12-15",
      last_top_weight: 160, last_reps_at_top: 16, best_top: 160, best_reps: 16, rep_min: 3, rep_max: 8, stall_streak: 0, rest_logged: true,
      limiters: null, limiter_confirmed: false, in_program: true };
    // Top of the range, but v7 says learning: same weight (no auto load-up), reps can't go past 8.
    const learning = bench(session("2026-12-15", 160, [8, 8], [1, 0]), { movements: [mv] });
    expect(learning.sets).toEqual([{ weight: 160, reps: 8 }, { weight: 160, reps: 8 }]);
    expect(learning.why).toMatch(/Learning the movement/);
    const one = { program: [{ ...program[0], sets: 1 }] };
    // Past the top while v7 says learning: hold the weight and the reps (never 22.5-8).
    expect(bench(session("2026-12-15", 22.5, [12], [2]), { ...one, movements: [{ ...mv, last_top_weight: 22.5 }] }).sets).toEqual([{ weight: 22.5, reps: 12 }]);
    // With no v7 verdict, the local top-of-range rule earns the step: reps from the e1RM.
    expect(bench(session("2026-12-15", 22.5, [12], [2]), one).sets).toEqual([{ weight: 27.5, reps: 6 }]);
    expect(bench(session("2026-12-15", 45, [5, 3], [0.5, 0])).sets).toEqual([{ weight: 45, reps: 6 }, { weight: 45, reps: 4 }]);
    expect(bench(session("2026-12-15", [22.5, 20], [6, 6], [0, 0])).sets).toEqual([{ weight: 22.5, reps: 7 }, { weight: 20, reps: 7 }]);
  });
  it("more programmed sets than were logged: the extra set copies the last one", () => {
    const s = bench(session("2026-12-15", 185, [5], [0]), { program: [{ ...program[0], sets: 3 }] });
    expect(s.sets).toEqual([{ weight: 185, reps: 6 }, { weight: 185, reps: 6 }, { weight: 185, reps: 6 }]);
  });
  it("back-off sets move with the top set", () => {
    const sets = [...session("2026-12-08", 180, [8, 8]), ...session("2026-12-15", [185, 165], [8, 8], [1, 1])];
    expect(bench(sets).sets.map((x) => x.weight)).toEqual([190, 170]);
  });
  it("no suggestion for a first-time lift", () => {
    const c = coach([]);
    expect(c.suggestions.items).toEqual([]);
    expect(c.suggestions.skipped[0]).toMatchObject({ exercise: "Bench", reason: expect.stringMatching(/baseline/) });
  });
  it("only the day before or the day of the lift", () => {
    const plan = { ...coach(session("2026-12-15", 185, [5, 3])).plan, dueDate: "2026-12-24" };
    const s = liftSuggestions({ plan, sets: session("2026-12-15", 185, [5, 3]), flags: [], lifts: new Map(), readiness: null, today: "2026-12-21" });
    expect(s.items).toEqual([]);
    expect(s.reason).toMatch(/made the day before/);
    expect(liftSuggestions({ plan: { ...plan, dueDate: "2026-12-22" }, sets: session("2026-12-15", 185, [5, 3]), flags: [], lifts: new Map(), readiness: null, today: "2026-12-21" }).items).toHaveLength(1);
  });
  it("low readiness never earns a push", () => {
    const sets = session("2026-12-15", 185, [5, 4], [2, 2]);
    const c = coach(sets);
    const s = liftSuggestions({ plan: c.plan, sets, flags: [], lifts: new Map(c.lifts.map((l) => [l.exercise, l])), readiness: "low", today: c.today });
    expect(s.items[0].push).toBe(false);
    expect(s.items[0].pushWhy).toMatch(/readiness is low/);
  });
});

describe("invariants (fuzz)", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
  it("every suggestion is on the plan, inside the range, and passes its own limits", () => {
    for (let k = 0; k < 400; k++) {
      const n = int(1, 4), nProg = int(1, 5);
      const sets: SetRow[] = [];
      let w = int(20, 80) * 5;
      for (let d = 1; d <= int(1, 5); d++) {
        const reps = Array.from({ length: n }, () => int(1, 12));
        sets.push(...session(`2026-12-${String(d * 3).padStart(2, "0")}`, w, reps, reps.map(() => (rnd() < 0.1 ? null : int(0, 4)))));
        if (rnd() < 0.3) w += 5;
      }
      const c = coach(sets, { program: [{ ...program[0], sets: nProg }] });
      const p = c.plan.exercises[0];
      for (const s of c.suggestions.items) {
        expect(s.sets).toHaveLength(nProg);
        const last = sets.filter((x) => x.session_id === s.basis_session_id);
        for (const [i, x] of s.sets.entries()) {
          expect(x.reps).toBeGreaterThanOrEqual(3);
          const src = last[Math.min(i, last.length - 1)];
          expect(x.reps).toBeLessThanOrEqual(x.weight === src.weight ? Math.max(8, src.reps) : 8);
          if (p.targetWeight !== null) expect(x.weight).toBe(p.targetWeight);
          if (x.weight === src.weight) expect(x.reps).toBeGreaterThanOrEqual(src.reps);
          if (!s.push) expect(s.limits[i].heavier).toBeNull();
        }
        // The engine's own numbers are always inside the coach's limits.
        expect(liftSuggestionProblem([{ exercise: s.exercise, sets: s.sets, reason: "unchanged" }], c.suggestions.items)).toBeNull();
      }
    }
  });
});

describe("coach adjustments", () => {
  const strict = coach(session("2026-12-15", 185, [5, 3], [0, 1])).suggestions;
  const earned = coach(session("2026-12-15", 185, [5, 4], [2, 2])).suggestions;
  const adj = (sets: { weight: number; reps: number }[], reason = "Slept 5.2 h avg") => [{ exercise: "Bench", sets, reason }];
  it.each([
    ["not an array", {}, "coach.lift_suggestions must be an array"],
    ["unknown exercise", [{ exercise: "Curl", sets: [], reason: "xyz" }], "coach.lift_suggestions[0].exercise is not in coach.suggestions.items (Curl)"],
    ["no reason", [{ exercise: "Bench", sets: [{ weight: 180, reps: 6 }, { weight: 180, reps: 4 }] }], "coach.lift_suggestions[0].reason is required"],
    ["wrong set count", adj([{ weight: 185, reps: 6 }]), "coach.lift_suggestions[0].sets must have 2 sets"],
    ["bad set", adj([{ weight: "185", reps: 6 }, { weight: 185, reps: 4 }] as never), "coach.lift_suggestions[0].sets[0] must be { weight: number, reps: integer }"],
    ["heavier, not earned", adj([{ weight: 190, reps: 5 }, { weight: 185, reps: 4 }]), "coach.lift_suggestions[0].sets[0] 190 × 5 is outside the allowed range (lighter 180 × 4-8, same 185 × 4-6; heavier not earned:"],
    ["extra rep, not earned", adj([{ weight: 185, reps: 7 }, { weight: 185, reps: 4 }]), "sets[0] 185 × 7 is outside the allowed range"],
    ["two steps lighter", adj([{ weight: 175, reps: 6 }, { weight: 185, reps: 4 }]), "sets[0] 175 × 6 is outside the allowed range"],
    ["twice", [...adj([{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }]), ...adj([{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }])], "one entry per exercise (Bench appears twice)"],
  ])("rejects: %s", (_l, list, msg) => {
    expect(liftSuggestionProblem(list, strict.items)).toContain(msg);
  });
  it("allows lighter always, and a push only when earned", () => {
    expect(liftSuggestionProblem(undefined, strict.items)).toBeNull();
    expect(liftSuggestionProblem(adj([{ weight: 180, reps: 6 }, { weight: 185, reps: 2 }]), strict.items)).toBeNull();
    expect(liftSuggestionProblem(adj([{ weight: 185, reps: 8 }, { weight: 190, reps: 5 }], "Left 2+ in reserve on both sets"), earned.items)).toBeNull();
  });
  it("stores the engine's numbers, or the coach's with its reason", () => {
    expect(mergeSuggestions(strict, undefined).items[0]).toMatchObject({ source: "engine", reason: null, sets: strict.items[0].sets });
    const m = mergeSuggestions(strict, adj([{ weight: 180, reps: 6 }, { weight: 180, reps: 4 }]));
    expect(m.items[0]).toMatchObject({ source: "coach", reason: "Slept 5.2 h avg", sets: [{ weight: 180, reps: 6 }, { weight: 180, reps: 4 }], engine: strict.items[0].sets });
    // An "adjustment" equal to the engine's numbers is stored as the engine's.
    expect(mergeSuggestions(strict, adj(strict.items[0].sets)).items[0]).toMatchObject({ source: "engine", reason: null });
  });
});

describe("load steps (the owner's equipment)", () => {
  it("barbell, dumbbell and lat pulldown in 5s; leg extension and hamstring curl in 7.5s; everything else in 2.5s", () => {
    const step = (e: string) => smallestIncrement(undefined, e).lb;
    expect(["Bench", "Barbell Squat", "SLDL", "Lat Pulldown", "Dumbbell Shoulder Press", "Dumbbell Curl"].map(step)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(["Leg Extension", "Hamstring Curl"].map(step)).toEqual([7.5, 7.5]);
    expect(["Cable Lateral Raise", "Flared Machine Row", "Abductor Machine", "Wrist Curl"].map(step)).toEqual([2.5, 2.5, 2.5, 2.5]);
    // New exercises follow the name rule.
    expect(["Barbell Row", "Incline Dumbbell Press", "Close Grip Pulldown"].map(step)).toEqual([5, 5, 5]);
  });
  it("a usual jump is rounded to whole steps", () => {
    expect(onStep(7.5, 5)).toBe(10);
    expect(onStep(2.5, 5)).toBe(5);
    expect(onStep(10, 7.5)).toBe(7.5);
    expect(onStep(15, 7.5)).toBe(15);
  });
  it("suggested weights and the coach's limits use the lift's step", () => {
    const one = [{ ...program[0], exercise: "Leg Extension", sets: 1 }];
    const s = coach(session("2026-12-15", 145, [6], [2], "Leg Extension"), { program: one }).suggestions.items[0];
    expect(s.step).toBe(7.5);
    expect(s.limits[0].lighter?.weight).toBe(137.5);
    expect(s.limits[0].heavier?.weight).toBe(152.5);
    const top = coach([...session("2026-12-08", 137.5, [8], [1], "Leg Extension"), ...session("2026-12-15", 145, [8], [1], "Leg Extension")], { program: one });
    expect(top.suggestions.items[0].sets[0].weight).toBe(152.5);
  });
});

describe("stored shape round trip (engine -> submit -> logger)", () => {
  it("what mergeSuggestions stores is exactly what the logger reads and shows", () => {
    const sets = session("2026-12-15", 185, [5, 3], [0, 1]);
    const c = coach(sets);
    const stored = mergeSuggestions(c.suggestions, [{ exercise: "Bench", sets: [{ weight: 180.00000001, reps: 6 }, { weight: 180, reps: 4 }], reason: "Held: short sleep" }]);
    // Stored as JSON in analyses.output, read back by the logger.
    const output = JSON.parse(JSON.stringify({ summary: "s", lift_suggestions: stored }));
    const last = new Map([["Bench", { day: "2026-12-15", session_id: "s-2026-12-15-Bench", sets: [] }]]);
    const t = tryNext([output], "Anterior", last).get("Bench")!;
    expect(fmtTry(t)).toBe("180-6 | 180-4");
    expect(t.reason).toBe("Held: short sleep");
    // Engine-only numbers, no reason.
    const plain = tryNext([JSON.parse(JSON.stringify({ lift_suggestions: mergeSuggestions(c.suggestions, null) }))], "Anterior", last).get("Bench")!;
    expect(fmtTry(plain)).toBe("185-6 | 185-4");
    expect(plain.reason).toBeNull();
  });
  it("null adjustments mean none", () => {
    expect(liftSuggestionProblem(null, [])).toBeNull();
  });
});

describe("back-to-back lift days (the owner's split: Anterior Mon + Thu, Posterior Tue + Fri)", () => {
  const split = [
    { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
    { day_name: "Posterior", exercise: "SLDL", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  ];
  const sets = [
    ...session("2026-11-27", 185, [5, 3], [0, 1]),
    ...session("2026-11-28", 255, [6, 6], [2, 1], "SLDL").map((x) => ({ ...x, day_name: "Posterior" })),
  ];
  const run = (through: string) => buildCoach(base({ through, sets, program: split, schedule: "Anterior Mon + Thu, Posterior Tue + Fri" })).suggestions;
  it("Monday's run makes Monday's Anterior and Tuesday's Posterior numbers", () => {
    const s = run("2026-11-29");
    expect(s.items.map((x) => [x.exercise, x.day_name, x.for_day])).toEqual([["Bench", "Anterior", "2026-11-30"], ["SLDL", "Posterior", "2026-12-01"]]);
    expect(s.items[1].sets).toEqual([{ weight: 255, reps: 8 }, { weight: 255, reps: 7 }]);
  });
  it("Tuesday's run (no lift Wednesday) makes Tuesday's only; Wednesday's makes Thursday's", () => {
    expect(run("2026-11-30").items.map((x) => x.day_name)).toEqual(["Posterior"]);
    expect(run("2026-12-01").items.map((x) => [x.day_name, x.for_day])).toEqual([["Anterior", "2026-12-03"]]);
  });
  it("Thursday's run makes Thursday's and Friday's", () => {
    expect(run("2026-12-02").items.map((x) => [x.day_name, x.for_day])).toEqual([["Anterior", "2026-12-03"], ["Posterior", "2026-12-04"]]);
  });
  it("the logger shows each day's numbers only on its own day type", () => {
    const stored = JSON.parse(JSON.stringify({ lift_suggestions: mergeSuggestions(run("2026-11-29"), null) }));
    const lastPost = new Map([["SLDL", { day: "2026-11-28", session_id: "s-2026-11-28-SLDL", sets: [] }]]);
    expect(fmtTry(tryNext([stored], "Posterior", lastPost).get("SLDL")!)).toBe("255-8 | 255-7");
    expect(tryNext([stored], "Anterior", lastPost).size).toBe(0);
  });
});

describe("a whole week of the owner's split: every lift day has numbers by the night before", () => {
  const split = [
    { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
    { day_name: "Posterior", exercise: "SLDL", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  ];
  const sets = [
    ...session("2026-11-27", 185, [5, 3], [0, 1]),
    ...session("2026-11-28", 255, [6, 6], [2, 1], "SLDL").map((x) => ({ ...x, day_name: "Posterior" })),
  ];
  const run = (through: string) => buildCoach(base({ through, sets, program: split, schedule: "Anterior Mon + Thu, Posterior Tue + Fri" })).suggestions;
  const days: [string, string][] = [["2026-11-30", "Anterior"], ["2026-12-01", "Posterior"], ["2026-12-03", "Anterior"], ["2026-12-04", "Posterior"]];
  it.each(days)("%s (%s): made by the run the day before", (day, dayName) => {
    // The run on day D-1 has through = D-2.
    const dayBefore = run(new Date(Date.parse(`${day}T12:00:00Z`) - 2 * 864e5).toISOString().slice(0, 10));
    expect(dayBefore.items.some((x) => x.day_name === dayName && x.for_day === day)).toBe(true);
  });
});

describe("learned rep gains (ADR-029): the Try numbers learn from more sessions, never from one", () => {
  /** Bench at 185 repeated `n` times at the same reps and RIR (no gain between sessions). */
  const repeats = (n: number, reps = [5, 4], rir: number[] = [0, 0]) =>
    Array.from({ length: n }, (_, i) => session(`2026-12-${String(1 + i * 3).padStart(2, "0")}`, 185, reps, rir)).flat();
  it("no history: the default rule (+1 per set at 0-1 RIR)", () => {
    const s = bench(session("2026-12-15", 185, [5, 3], [0, 1]));
    expect(s.gain).toMatchObject({ low: 1, high: 2, n: 0 });
  });
  it("sessions that didn't add reps shrink the ask toward what the lifter adds, never below one rep", () => {
    // No history: +1 per set (gain 1, two sets, +2 in all).
    expect(bench(session("2026-12-15", 185, [5, 4], [0, 0])).sets.map((x) => x.reps)).toEqual([6, 5]);
    // Flat sessions: gain 0.7 / 0.5 / 0.4 a set is about one rep over two sets, on the freshest set.
    expect(bench(repeats(2)).sets.map((x) => x.reps)).toEqual([6, 4]);   // 2 pairs: gain 0.7
    expect(bench(repeats(3)).sets.map((x) => x.reps)).toEqual([6, 4]);   // 4 pairs: gain 0.5
    const s = bench(repeats(4));                                          // 6 pairs: gain 0.4
    expect(s.gain.low).toBeCloseTo(0.4);
    // Still asks for one more rep somewhere.
    expect(s.sets.map((x) => x.reps)).toEqual([6, 4]);
    expect(s.why).toMatch(/learned from your logs, 6 set pairs/);
  });
  it("a lifter who adds 2 reps a session at 0-1 RIR gets asked for more", () => {
    const sets = [5, 7].map((r, i) => session(`2026-12-${String(1 + i * 3).padStart(2, "0")}`, 185, [r - 2, r - 3], [0, 0])).flat()
      .concat(...[3, 5, 7].map((r, i) => session(`2026-12-${String(7 + i * 3).padStart(2, "0")}`, 135, [r, r], [1, 1], "Row").map((x) => ({ ...x, day_name: "Anterior" }))));
    const s = coach(sets, { program: [...program, { day_name: "Anterior", exercise: "Row", sets: 2, order: 2, rep_min: 3, rep_max: 8 }] }).suggestions.items.find((x) => x.exercise === "Bench")!;
    expect(s.gain.low).toBeGreaterThan(1.4);
    expect(s.gain.low).toBeLessThan(1.75);
    // last 5, 4 @0 with about +1.6 a set: +3 over the two sets (the freshest set gets the odd one).
    expect(s.sets.map((x) => x.reps)).toEqual([7, 5]);
  });
  it("other lifts teach a new lift (the pool), but its own sessions win as they accumulate", () => {
    const row = [0, 1, 2, 3].map((i) => session(`2026-11-${String(10 + i * 3)}`, 135, [6, 5], [0, 0], "Row").map((x) => ({ ...x, day_name: "Anterior" }))).flat();
    const prog = [...program, { day_name: "Anterior", exercise: "Row", sets: 2, order: 2, rep_min: 3, rep_max: 8 }];
    const fresh = coach([...row, ...session("2026-12-15", 185, [5, 4], [0, 0])], { program: prog }).suggestions.items.find((x) => x.exercise === "Bench")!;
    expect(fresh.gain.n).toBe(0);
    expect(fresh.gain.low).toBeCloseTo(0.4);   // Row's 6 flat pairs, from the default 1
  });
  it("repAdds: the session adds round(gain × sets) reps, whole reps first, then the largest shares, earliest first", () => {
    const low = (n: number) => Array.from({ length: n }, () => ({ rir: 0 }));
    expect(repAdds(low(2), { low: 1, high: 2 }, [5, 5])).toEqual([1, 1]);
    expect(repAdds(low(2), { low: 0.6, high: 2 }, [5, 5])).toEqual([1, 0]);      // 1.2 → 1
    expect(repAdds(low(3), { low: 0.6, high: 2 }, [5, 5, 5])).toEqual([1, 1, 0]); // 1.8 → 2
    expect(repAdds(low(5), { low: 0.6, high: 2 }, [5, 5, 5, 5, 5])).toEqual([1, 1, 1, 0, 0]);
    expect(repAdds([{ rir: 0 }, { rir: 2 }], { low: 0.6, high: 2 }, [5, 5])).toEqual([1, 2]); // 2.6 → 3
    // A set with no room passes its rep on, but no set gets more than its own share rounded up.
    expect(repAdds(low(2), { low: 0.6, high: 2 }, [0, 5])).toEqual([0, 1]);
    expect(repAdds(low(2), { low: 1, high: 2 }, [0, 5])).toEqual([0, 1]);
    expect(repAdds(low(2), { low: 0, high: 2 }, [5, 5])).toEqual([0, 0]);
  });
  it("the owner's 2026-12-08 Posterior: Lat Pulldown 165 × 8 | 165 × 6 @0 at gain 0.4 → 165-8 | 165-7", () => {
    expect(bench(session("2026-12-15", 165, [8, 6], [0, 0]), { program: [{ ...program[0] }] }).sets.map((x) => x.reps)).toEqual([8, 7]);
  });
  it("a set past the top of the range may go one step heavier across the range when a push is earned", () => {
    const one = { program: [{ ...program[0], sets: 1 }] };
    const mv = { day_name: "Anterior", exercise: "Bench", status: "learning" as const, grooved: false, exposures_since_reset: 1, last_day: "2026-12-15",
      last_top_weight: 7.5, last_reps_at_top: 10, best_top: 7.5, best_reps: 10, rep_min: 3, rep_max: 8, stall_streak: 0, rest_logged: true,
      limiters: null, limiter_confirmed: false, in_program: true };
    // 7.5 × 10 @3 on a cable (2.5 lb steps): Epley says ~2 reps at 10 lb; the lifter did 10 × 10.
    const s = bench(session("2026-12-15", 7.5, [10], [3]), { ...one, movements: [mv] });
    expect(s.sets).toEqual([{ weight: 7.5, reps: 10 }]);   // v7 learning holds the weight
    expect(s.push).toBe(true);
    expect(s.limits[0].heavier).toEqual({ weight: 12.5, minReps: 3, maxReps: 8 });   // one Bench step (5 lb)
    // Not earned (0 RIR, not a best): still no heavier.
    const flat = [...session("2026-12-12", 7.5, [11], [0]), ...session("2026-12-15", 7.5, [10], [0])];
    expect(bench(flat, { ...one, movements: [mv] }).limits[0].heavier).toBeNull();
  });
  it("flagged sets and weight changes don't teach it anything", () => {
    const sets = [...session("2026-12-01", 180, [5, 4], [0, 0]), ...session("2026-12-04", 185, [5, 4], [0, 0])];
    expect(bench(sets).gain.n).toBe(0);
  });
});

describe("capped lifts plan reps at 1 RIR (ADR-070, a v7 amendment)", () => {
  const sq = { program: [{ day_name: "Anterior", exercise: "Barbell Squat", sets: 2, order: 1, rep_min: 3, rep_max: 8 }] };
  const squat = (sets: SetRow[]) => coach(sets, sq).suggestions.items.find((x) => x.exercise === "Barbell Squat")!;
  it("two sets past the cap: 205 × 6 @0.5 | 205 × 4 @0 counts as 5/3 at 1 RIR, not 6/4", () => {
    const s = squat(session("2026-12-15", 205, [6, 4], [0.5, 0], "Barbell Squat"));
    expect(s.sets.every((x) => x.weight === 205)).toBe(true);
    // The default +1 a set goes on 5/3 (what the sets were worth at 1 RIR), not on 6/4: 6/4 at 1 RIR, where
    // the uncapped rule would have asked 7/5 at 0-0.5.
    expect(s.sets.map((x) => x.reps)).toEqual([6, 4]);
    expect(bench(session("2026-12-15", 205, [6, 4], [0.5, 0])).sets.map((x) => x.reps)).toEqual([7, 5]);
    expect(s.last).toEqual([{ weight: 205, reps: 6, rir: 0.5 }, { weight: 205, reps: 4, rir: 0 }]);
    expect(s.why).toMatch(/Capped at 1 RIR: last time counted at 1 RIR \(5\/3\)/);
  });
  it("sets already at 1 RIR keep their reps; Bench (not capped) is unchanged", () => {
    expect(squat(session("2026-12-15", 205, [6, 4], [1, 1], "Barbell Squat")).sets).toEqual([{ weight: 205, reps: 7 }, { weight: 205, reps: 5 }]);
    expect(bench(session("2026-12-15", 185, [5, 3], [0, 1])).sets).toEqual([{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }]);
  });
  it("a new weight's reps are one under what the e1RM predicts to failure", () => {
    const sets = [...session("2026-12-08", 230, [8, 7], 1, "Barbell Squat").map((x) => ({ ...x, session_id: "a" })), ...session("2026-12-15", 205, [8, 8], [1, 1], "Barbell Squat")];
    const s = squat(sets);
    expect(s.sets[0].weight).toBe(210);
    expect(s.sets[0].reps).toBe(predictReps(205 * (1 + 9 / 30), 210) - 1);
  });
});

describe("heavier than the Try: a tally by lift type (ADR-072)", async () => {
  const { heavierPicks, isCompound } = await import("@/lib/coach/try-track");
  const ex = (session_id: string, day: string, e1rm: number) => ({ session_id, day, day_name: "Anterior", topWeight: 0, repsAtTop: [], setsAtTop: 0, workingSets: 1, e1rm, rirLogged: 1, rirOnTarget: 1, restMedian: 3, flag: null });
  const lift = (exercise: string, exposures: ReturnType<typeof ex>[]) => ({ exercise, exposures, signal: { typicalPct: 0.7, lastPct: null, n: 3, read: null, sessionsSincePr: null } }) as never;
  const s = (session_id: string, exercise: string, weight: number, reps: number) => ({ session_id, exercise, set_no: 1, is_warmup: false, weight, reps });
  it("classifies compounds by name (calf work isn't one)", () => {
    expect(["Bench", "SLDL", "Barbell Squat", "Flared Machine Row", "Dumbbell Shoulder Press", "Lat Pulldown"].every(isCompound)).toBe(true);
    expect(["Cable Bicep Supination", "Recline Dumbbell Curl", "Straight Leg Calf Press", "Leg Extension"].some(isCompound)).toBe(false);
  });
  it("a mixed week: Bench 190 and SLDL 245 down past the wobble, Supination up; Try-weight sessions don't count", () => {
    const lifts = [lift("Bench", [ex("b1", "2026-12-07", 208.2), ex("b2", "2026-12-10", 204.8)]), lift("SLDL", [ex("d1", "2026-12-08", 314.5), ex("d2", "2026-12-11", 309.2)]),
      lift("Cable Bicep Supination", [ex("c1", "2026-12-08", 23.3), ex("c2", "2026-12-11", 25.4)]), lift("Recline Dumbbell Curl", [ex("r1", "2026-12-08", 42), ex("r2", "2026-12-11", 43.2)])];
    const given = new Map([["b2|Bench", [{ weight: 185, reps: 8 }]], ["d2|SLDL", [{ weight: 235, reps: 8 }]], ["c2|Cable Bicep Supination", [{ weight: 10, reps: 10 }]], ["r2|Recline Dumbbell Curl", [{ weight: 35, reps: 7 }]]]);
    const sets = [s("b2", "Bench", 190, 5), s("d2", "SLDL", 245, 6), s("c2", "Cable Bicep Supination", 12.5, 7), s("r2", "Recline Dumbbell Curl", 35, 7)];
    const h = heavierPicks(lifts, sets, given);
    expect(h.n).toBe(3);
    expect(h.compound).toEqual({ up: 0, same: 0, down: 2, unknown: 0 });
    expect(h.isolation).toEqual({ up: 1, same: 0, down: 0, unknown: 0 });
    expect(h.latest).toBe("2026-12-11");
    expect(h.picks.find((p) => p.exercise === "SLDL")?.load).toBe("245 (Try 235)");
    expect(h.ready).toBe(false);
    expect(h.verdict.all).toBeNull();
    expect(h.line).toBe("Heavier than the Try: 3 picks (compounds 0 up, 0 same, 2 down; isolation 1 up, 0 same, 0 down). Verdict at 12 judged picks (9 more).");
  });
  it("a verdict at 12 judged picks: a sign test per lift type", () => {
    const lifts = Array.from({ length: 12 }, (_, k) => lift(k < 12 ? "Bench" : "x", [ex(`p${k}`, `2026-12-0${(k % 9) + 1}`, 200), ex(`q${k}`, `2026-12-1${k % 9}`, 190)]));
    const given = new Map(lifts.map((_, k) => [`q${k}|Bench`, [{ weight: 185, reps: 8 }]]));
    const sets = lifts.map((_, k) => s(`q${k}`, "Bench", 190, 5));
    const h = heavierPicks(lifts, sets, given);
    // A back-off set loaded above its own Try names that set.
    const two = heavierPicks([lift("Flared Machine Row", [ex("f1", "2026-12-07", 220), ex("f2", "2026-12-08", 226)])],
      [s("f2", "Flared Machine Row", 180, 8), { ...s("f2", "Flared Machine Row", 180, 5), set_no: 2 }], new Map([["f2|Flared Machine Row", [{ weight: 180, reps: 8 }, { weight: 175, reps: 6 }]]]));
    expect(two.picks[0].load).toBe("set 2 180 (Try 175)");
    expect(h.ready).toBe(true);
    expect(h.verdict.compound).toBe("down");
    expect(h.verdict.isolation).toBeNull();
    expect(h.line).toMatch(/^Heavier than the Try, 12 picks: compounds went down, isolation no clear effect/);
  });
});
