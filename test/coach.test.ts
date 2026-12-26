/** Coach engine scenarios. All data synthetic. */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { atTopOfRange } from "@/lib/coach/plan";
import type { CoachRaw, SetRow } from "@/lib/coach/types";
import { addDays } from "@/lib/time";
import type { Movement } from "@/lib/types";

const THROUGH = "2026-12-20";
const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Barbell Squat", sets: 2, order: 2, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "SLDL", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
];
const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
const base = (over: Partial<CoachRaw> = {}): CoachRaw => ({
  through: THROUGH, dayOne: "2000-01-01", sets: [], program, movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
  notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [], ...over,
});
let n = 0;
const session = (day: string, day_name: string, exercise: string, weight: number, reps: number[], rir = 1): SetRow[] => {
  const id = `s-${day}-${day_name}`;
  return reps.map((r, i) => ({ session_id: id, day, day_name, exercise, exercise_order: 1, set_no: i + 1, weight, reps: r, rir, is_warmup: false, rest_min: 3, e1rm: Math.round(weight * (1 + (r + rir) / 30) * 10) / 10, _n: n++ } as SetRow));
};
const mv = (over: Partial<Movement>): Movement => ({ day_name: "Anterior", exercise: "Bench", status: "progressing", grooved: false, exposures_since_reset: 3, last_day: THROUGH, last_top_weight: 190, last_reps_at_top: 6, best_top: 190, best_reps: 6, rep_min: 3, rep_max: 8, stall_streak: 0, rest_logged: true, limiters: null, limiter_confirmed: false, in_program: true, ...over });

describe("coach: no workouts yet (today's real state)", () => {
  const c = buildCoach(base());
  it("plans the first day type with baseline instructions", () => {
    expect(c.plan.gate.ready).toBe(true);
    expect(c.plan.day_name).toBe("Anterior");
    expect(c.plan.exercises.map((e) => e.status)).toEqual(["baseline", "baseline"]);
    expect(c.plan.exercises[0].text).toMatch(/3-8 reps.*0-1 RIR/);
  });
  it("everything data-dependent waits, with progress", () => {
    const waiting = c.unlocks.filter((u) => !u.ready).map((u) => u.key);
    expect(waiting).toEqual(expect.arrayContaining(["session_review", "strength_trends", "weight_trend", "readiness", "adherence", "pattern:bedtime_sleep"]));
    expect(c.unlocks.find((u) => u.key === "strength_trends")).toMatchObject({ have: 0, need: 6 });
    expect(c.review.lifts).toEqual([]);
  });
});

describe("coach: progression (Training Philosophy v7)", () => {
  // One day type, so the plan is always for the lifts below.
  const anteriorOnly = program.filter((p) => p.day_name === "Anterior");
  it("top-of-range rule", () => {
    expect(atTopOfRange([8, 7], 8)).toBe(true);
    expect(atTopOfRange([8, 6], 8)).toBe(false);
    expect(atTopOfRange([7, 7], 8)).toBe(false);
  });
  it("beats reps at the same weight, then adds the usual jump", () => {
    const sets = [...session("2026-12-01", "Anterior", "Bench", 185, [8, 8]), ...session("2026-12-08", "Anterior", "Bench", 190, [6, 5])];
    let c = buildCoach(base({ sets, program: anteriorOnly }));
    const bench = () => c.plan.exercises.find((e) => e.exercise === "Bench")!;
    expect(bench().status).toBe("progressing");
    expect(bench().text).toMatch(/Same weight 190 lb: beat 6\/5/);
    expect(bench()).toMatchObject({ targetWeight: 190, targetReps: 7 });

    c = buildCoach(base({ program: anteriorOnly, sets: [...sets, ...session("2026-12-15", "Anterior", "Bench", 190, [8, 7])] }));
    expect(bench().status).toBe("add_weight");
    // Top of the range at 0-1 RIR: the progression detector auto-applies the smallest increment logged (+5).
    expect(bench().text).toMatch(/Add 5 lb: 195 lb/);
    expect(bench()).toMatchObject({ targetWeight: 195, targetReps: 3, auto: "auto: +load to 195 lb" });
  });
  it("the SQL v7 verdict wins, and stalls carry the Part 5 step", () => {
    const sets = session("2026-12-15", "Anterior", "Bench", 190, [8, 8]);
    const c = buildCoach(base({ sets, program: anteriorOnly, movements: [mv({ status: "stalled", stall_streak: 3 })],
      stallCards: [{ day_name: "Anterior", exercise: "Bench", stopped_at: 2, step: "Rest comparable", detail: "Rest varied.", provisional: false, rest_unchecked: false, exposures: 3 }] }));
    const b = c.plan.exercises.find((e) => e.exercise === "Bench")!;
    expect(b.status).toBe("stalled");
    expect(b.text).toMatch(/Stalled \(3 flat\).*Part 5 step 2, Rest comparable: Rest varied\./);
  });
  it("alternates day types: the least recently trained is due", () => {
    const sets = [...session("2026-12-18", "Anterior", "Bench", 190, [6]), ...session("2026-12-19", "Posterior", "SLDL", 255, [8])];
    expect(buildCoach(base({ sets })).plan.day_name).toBe("Anterior");
    const sets2 = [...session("2026-12-19", "Anterior", "Bench", 190, [6]), ...session("2026-12-18", "Posterior", "SLDL", 255, [8])];
    expect(buildCoach(base({ sets: sets2 })).plan.day_name).toBe("Posterior");
  });
  it("flags effort when working sets aren't at 0-1 RIR", () => {
    const sets = [1, 8, 15].flatMap((d) => session(`2026-12-${String(d).padStart(2, "0")}`, "Anterior", "Bench", 190, [6, 6], 3));
    expect(buildCoach(base({ sets, program: anteriorOnly })).plan.exercises[0].effortNote).toMatch(/0% of logged working sets were at 0-1 RIR/);
  });
  it("on a lift capped at 1 RIR (Squat, SLDL) the effort note asks for 1 RIR, never failure", () => {
    const sets = [1, 8, 15].flatMap((d) => session(`2026-12-${String(d).padStart(2, "0")}`, "Posterior", "SLDL", 255, [8, 8], 3));
    const note = buildCoach(base({ sets, program: program.filter((p) => p.day_name === "Posterior") })).plan.exercises.find((e) => e.exercise === "SLDL")?.effortNote;
    expect(note).toBe("Only 0% of logged working sets were at 0-1 RIR; take every working set to 1 RIR (SLDL is capped at 1 RIR: never to failure).");
  });
});

describe("coach: review, trends, goals", () => {
  const sets = [
    ...session("2026-11-24", "Anterior", "Bench", 185, [8, 8]),
    ...session("2026-12-01", "Anterior", "Bench", 190, [6, 6]),
    ...session("2026-12-08", "Anterior", "Bench", 190, [7, 6]),
    ...session("2026-12-15", "Anterior", "Bench", 190, [8, 7]),
    ...session("2026-12-15", "Anterior", "Barbell Squat", 235, [5, 5]),
    ...session("2026-12-08", "Anterior", "Barbell Squat", 235, [6, 6]),
  ];
  const c = buildCoach(base({ sets, liftGoals: [{ exercise: "Bench", target_weight: 225, target_reps: 5, by_date: null, note: null }] }));
  it("reviews the last session per lift", () => {
    expect(c.review.day).toBe("2026-12-15");
    const r = Object.fromEntries(c.review.lifts.map((l) => [l.exercise, l.result]));
    expect(r).toEqual({ Bench: "up", "Barbell Squat": "down" });
  });
  it("lift trend, PR and goal projection", () => {
    const bench = c.lifts.find((l) => l.exercise === "Bench")!;
    expect(bench.trendGate.ready).toBe(true);
    expect(bench.isPr).toBe(true);
    expect(bench.e1rmPerWeek).toBeGreaterThan(0);
    expect(bench.goal).toMatchObject({ target_weight: 225, target_reps: 5, targetE1rm: 262.5 });
    expect(bench.goal!.weeksAtCurrentRate).toBeGreaterThan(0);
  });
});

describe("coach: context", () => {
  const days = (count: number) => Array.from({ length: count }, (_, i) => addDays(THROUGH, -(count - 1) + i));
  it("weight trend vs goal", () => {
    const rising = days(28).map((d, i) => ({ day: d, value: 160 + (0.2 / 7) * i + (i % 2 ? 0.6 : -0.6) }));
    expect(buildCoach(base({ weights: rising })).weight).toMatchObject({ verdict: "too_close" });   // ADR-045: the range includes the goal
    const flat = days(28).map((d, i) => ({ day: d, value: 160 + (i % 2 ? 0.3 : -0.3) }));   // ADR-045: the 95% range must clear the goal
    const w = buildCoach(base({ weights: flat })).weight;
    expect(w.verdict).toBe("below");
    expect(Math.abs(w.ratePerWeek!)).toBeLessThan(0.2);
  });
  it("readiness flags a short latest night and high resting HR", () => {
    const nights = days(20).map((d, i) => ({ day: d, total_sleep_hr: i === 19 ? 5.5 : 8 + (i % 3) * 0.2, sleep_start: `${addDays(d, -1)}T23:00:00-05:00` }));
    const rhr = days(20).map((d, i) => ({ day: d, value: i >= 18 ? 66 : 55 + (i % 3) }));
    const r = buildCoach(base({ nights, rhr })).readiness;
    expect(r.level).toBe("low");
    expect(r.reasons.join(" ")).toMatch(/well under your usual.*target|target/);
    expect(r.reasons.join(" ")).toMatch(/Resting HR above your usual two days running/);
  });
  it("accountability: due, rate and streak", () => {
    const cm = (id: string, status: string, check_on: string) => ({ id, created_on: "2026-12-10", domain: "sleep", text: "t", target: "x", check_on, status, status_source: null, outcome: null, area_id: null }) as never;
    const a = buildCoach(base({ commitments: [cm("a", "done", "2026-12-12"), cm("b", "done", "2026-12-13"), cm("c", "missed", "2026-12-11"),
      cm("d", "done", "2026-12-14"), cm("e", "skipped", "2026-12-10"), cm("f", "open", "2026-12-21"), cm("g", "open", "2026-12-30")] })).adherence;
    expect(a.gate.ready).toBe(true);
    expect(a.due.map((c) => c.id)).toEqual(["f"]);
    expect(a.doneRate).toBe(0.6);
    expect(a.streak).toBe(3);
  });
  it("patterns stay quiet until there is enough data, then report a real effect", () => {
    const few = days(10).map((d) => ({ day: d, total_sleep_hr: 8, sleep_start: `${addDays(d, -1)}T23:00:00-05:00` }));
    expect(buildCoach(base({ nights: few })).patterns[0]).toMatchObject({ reportable: false, summary: null });
    const many = days(40).map((d, i) => {
      const late = i % 2 === 1;
      return { day: d, total_sleep_hr: (late ? 7 : 8.2) + (i % 4) * 0.05, sleep_start: late ? `${d}T00:45:00-05:00` : `${addDays(d, -1)}T22:45:00-05:00` };
    });
    const p = buildCoach(base({ nights: many })).patterns.find((x) => x.key === "bedtime_sleep")!;
    expect(p.reportable).toBe(true);
    expect(p.summary).toMatch(/Later-bedtime nights averaged 7\.\d+ h vs 8\.\d+ h/);
  });
  it("life areas: streak and consistency", () => {
    const areas = [{ id: "a1", name: "Read", description: "", kind: "check" as const, unit: null, target: null, cadence: "daily" as const, active: true }];
    const checkins = days(5).map((d) => ({ area_id: "a1", day: d, value: 1, note: null }));
    const s = buildCoach(base({ areas, checkins })).areas[0];
    expect(s).toMatchObject({ streak: 5, done14: 5, checkins14: 5 });
    expect(s.gate.ready).toBe(false);
  });
});

describe("coach: data quality flags", () => {
  const anteriorOnly = program.filter((p) => p.day_name === "Anterior");
  const flag = (over: Partial<import("@/lib/coach/types").DataFlag>) => ({ id: "f1", scope: "session" as const, session_id: null, exercise: null, set_no: null, is_warmup: null, day: null, metric: null,
    kind: "different_gym", effect: "not_comparable" as const, note: "guessed the stack", source: "lifter" as const, created_at: "2026-12-16T00:00:00Z", ...over });
  const sets = [
    ...session("2026-12-01", "Anterior", "Bench", 190, [6, 5]),
    ...session("2026-12-08", "Anterior", "Bench", 260, [8, 8]),          // different gym, guessed (+37%)
    ...session("2026-12-15", "Anterior", "Bench", 190, [7, 6]),
  ];
  const flagged = [flag({ session_id: "s-2026-12-08-Anterior" })];

  it("a not-comparable session is training, but never judged", () => {
    const c = buildCoach(base({ sets, program: anteriorOnly, flags: flagged }));
    const bench = c.lifts.find((l) => l.exercise === "Bench")!;
    expect(bench.exposures).toHaveLength(3);                           // still counted as an exposure
    expect(bench.exposures[1].flag).toMatchObject({ kind: "different_gym" });
    expect(bench.bestE1rm).toBe(240.7);                                // 190 x 7 @ RIR 1; the guessed 260 x 8 (e1RM 338) never counted
    expect(bench.isPr).toBe(true);                                     // 190 x 7/6 beats 190 x 6/5
    expect(bench.usualJump).toBeNull();                                // no fake +40 lb jump learned
  });

  it("when the latest session is flagged, the plan targets the last comparable one and says so", () => {
    const latestFlagged = [...session("2026-12-01", "Anterior", "Bench", 190, [6, 5]), ...session("2026-12-15", "Anterior", "Bench", 230, [8, 8])];
    const c = buildCoach(base({ sets: latestFlagged, program: anteriorOnly, flags: [flag({ session_id: "s-2026-12-15-Anterior" })] }));
    const b = c.plan.exercises.find((e) => e.exercise === "Bench")!;
    expect(b.status).not.toBe("add_weight");                           // 230 x 8/8 would have said "add weight"
    expect(b.text).toMatch(/beat 6\/5/);
    expect(b.text).toMatch(/Last session 2026-12-15 is flagged: different gym, so targets use 2026-12-01/);
    expect(c.review.lifts.find((l) => l.exercise === "Bench")).toMatchObject({ result: "flagged", flag: "different gym: guessed the stack" });
  });

  it("a first-ever session at a different gym leaves the lift at baseline", () => {
    const c = buildCoach(base({ sets: session("2026-12-15", "Anterior", "Bench", 230, [8, 8]), program: anteriorOnly, flags: [flag({ session_id: "s-2026-12-15-Anterior" })] }));
    const b = c.plan.exercises.find((e) => e.exercise === "Bench")!;
    expect(b.status).toBe("baseline");
    expect(b.text).toMatch(/^No comparable session yet/);
  });

  it("exclude flags drop sets entirely (same rule as SQL)", () => {
    const c = buildCoach(base({ sets, program: anteriorOnly, flags: [flag({ scope: "set", session_id: "s-2026-12-15-Anterior", exercise: "Bench", set_no: 1, is_warmup: false, effect: "exclude", kind: "typo" })] }));
    const last = c.lifts.find((l) => l.exercise === "Bench")!.last!;
    expect(last.repsAtTop).toEqual([6]);
  });

  it("suspects: a one-step change on a light lift (5 → 7.5 → 10 lb, a cable pin) is ordinary loading", async () => {
    const { suspects } = await import("@/lib/coach/suspects");
    const x = (day: string, topWeight: number) => ({ session_id: day, day, topWeight, flag: null });
    const lifts = [{ exercise: "Cable Bicep Supination", exposures: [x("2026-11-28", 5), x("2026-12-04", 7.5), x("2026-12-08", 10)] },
      { exercise: "Leg Press", exposures: [x("2026-11-28", 200), x("2026-12-04", 300)] }];
    const out = suspects(lifts as never, [], { series: [] } as never, []);
    expect(out.map((o) => o.exercise)).toEqual(["Leg Press"]);
  });
  it("suspects: big load jumps, telling session notes, off-trend weigh-ins (unflagged only)", () => {
    const s1 = buildCoach(base({ sets, program: anteriorOnly,
      sessionNotes: [{ session_id: "s-2026-12-08-Anterior", day: "2026-12-08", day_name: "Anterior", session_note: "Trained at a different gym, guessed cable stacks" }],
      weights: [...Array(20)].map((_, i) => ({ day: addDays(THROUGH, -19 + i), value: i === 19 ? 166 : 160 })) }));
    const types = s1.suspects.map((x) => x.type).sort();
    expect(types).toEqual(["load_jump", "load_jump", "session_note", "weigh_in"]);
    const s2 = buildCoach(base({ sets, program: anteriorOnly, flags: flagged,
      sessionNotes: [{ session_id: "s-2026-12-08-Anterior", day: "2026-12-08", day_name: "Anterior", session_note: "different gym, guessed" }] }));
    expect(s2.suspects).toEqual([]);                                    // already flagged: nothing to suggest
  });
});

describe("coach: sleep is a vital (2026-11-29 fix)", () => {
  const days = (count: number) => Array.from({ length: count }, (_, i) => addDays(THROUGH, -(count - 1) + i));
  const nightsAll = days(14).map((d, i) => ({ day: d, total_sleep_hr: 8 + (i % 2) * 0.2, sleep_start: `${addDays(d, -1)}T23:30:00-05:00` }));
  const dayOne = addDays(THROUGH, -1);
  it("sleep context uses nights before day one as a low-confidence baseline instead of going blind", () => {
    const s = buildCoach(base({ dayOne, nights: nightsAll })).sleep;
    expect(s.nights14).toBe(14);
    expect(s.gate.ready).toBe(true);
    expect(s.lowConfidence).toBe(true);
    expect(buildCoach(base({ nights: nightsAll })).sleep.lowConfidence).toBe(false);
  });
  it("patterns still only use nights since day one", () => {
    expect(buildCoach(base({ dayOne, nights: nightsAll })).patterns.every((p) => !p.reportable)).toBe(true);
  });
  it("a bedtime target between 4 AM and 7 PM is a typo (12:00 = noon), so it's ignored, not compared", () => {
    const s = buildCoach(base({ nights: nightsAll, goals: { ...goals, bedtime_target: "12:00:00" } })).sleep;
    expect(s.bedtimeTargetMin).toBeNull();
    expect(s.bedtimeTargetInvalid).toBe(true);
    expect(buildCoach(base({ nights: nightsAll, goals: { ...goals, bedtime_target: "00:00:00" } })).sleep.bedtimeTargetMin).toBe(24 * 60);
  });
  it("a noon target never raises a late-bedtime flag; a real one still does", () => {
    const late = days(7).map((d) => ({ day: d, total_sleep_hr: 8, sleep_start: `${d}T05:30:00Z` }));   // 12:30 AM ET
    const keys = (t: string) => buildCoach(base({ nights: late, goals: { ...goals, bedtime_target: t } })).detectors.flags.map((f) => f.key);
    expect(keys("12:00:00")).not.toContain("sleep:late");
    expect(keys("23:00:00")).toContain("sleep:late");
  });
});

describe("dataGapLines", () => {
  it("lists waiting note-level gates with have of need, skips ready and per-pattern gates", async () => {
    const { dataGapLines, gate } = await import("@/lib/coach/types");
    const lines = dataGapLines([
      gate("weight_trend", "Bodyweight trend", 3, 8, "weigh-ins in 28 days"),
      gate("sleep_context", "Sleep context", 7, 7, "nights in the last 14"),
      gate("pattern:caffeine", "Caffeine vs sleep", 1, 10, "pairs"),
    ]);
    expect(lines).toEqual(["Bodyweight trend: 3 of 8 weigh-ins in 28 days"]);
  });
});

describe("coach: the night just slept (wake day = today) counts where the night before today matters", () => {
  const today = addDays(THROUGH, 1);
  const utcAt = (day: string, hhmm: string) => `${day}T${hhmm}:00Z`;
  const nights = Array.from({ length: 20 }, (_, k) => { const day = addDays(THROUGH, -k); return { day, total_sleep_hr: 7.5, sleep_start: utcAt(day, "04:00") }; });
  const commit = { id: "b1", created_on: THROUGH, domain: "sleep", text: "In bed by 00:00 every night", target: "In bed by 00:00 on 5 of 7 nights",
    check_on: addDays(THROUGH, 8), status: "open", status_source: null, outcome: null, area_id: null } as unknown as CoachRaw["commitments"][number];
  const withToday = buildCoach(base({ nights, nightToday: { day: today, total_sleep_hr: 4, sleep_start: utcAt(today, "05:30") }, commitments: [commit] }));
  const without = buildCoach(base({ nights, commitments: [commit] }));
  it("the last-night line and the bedtime commitment use it", () => {
    expect(withToday.tonight.lastNight?.day).toBe(today);
    expect(without.tonight.lastNight?.day).toBe(THROUGH);
    expect(withToday.adherence.evidence.b1).toMatchObject({ counted: 1, hit: 0 });
    expect(without.adherence.evidence.b1).toMatchObject({ counted: 0 });
  });
  it("recovery reads it as the latest night; every other window still ends at through", () => {
    expect(withToday.readiness.latestNight).toEqual({ day: today, hours: 4 });
    expect(without.readiness.latestNight?.day).toBe(THROUGH);
    expect(withToday.sleep).toEqual(without.sleep);
  });
});

describe("memory numbers come from the input (ADR-077)", async () => {
  const { sleepContext } = await import("@/lib/coach/context");
  it("debt7 is the net shortfall: a block's start is recomputed by today's formula", () => {
    const nights = [7.5, 8.5, 7.0, 7.8, 8.2, 6.5, 7.5].map((h, k) => ({ day: `2026-12-0${k + 3}`, total_sleep_hr: h, sleep_start: null })) as never;
    const c = sleepContext(nights, "2026-12-09", 8, null);
    // 7 nights at 8 h = 56 h; slept 53 h: 3.0 h short, where the short nights alone add to 3.7 h.
    expect(c.debt7Hr).toBe(3);
  });
});
