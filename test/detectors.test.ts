/**
 * Detector layer (COACH_ENGINE.md): synthetic fixtures that should trigger each detector, one
 * clean dataset that should produce "No flags.", and the rank/dedupe/escalate/evaluate rules.
 * Everything runs through buildCoach, so it's the same path the 5:45 run and the dashboard use.
 */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { T } from "@/lib/coach/detectors/config";
import { fmtD } from "@/lib/coach/detectors/util";
import { evaluateChange } from "@/lib/coach/detectors/evaluate";
import { kindMultipliers, score } from "@/lib/coach/detectors/rank";
import { DETECTORS } from "@/lib/coach/detectors";
import { engineDoc } from "@/lib/coach/detectors/markdown";
import type { ChangeRow, Flag, FlagLogRow } from "@/lib/coach/detectors/types";
import { callPool, callWrites, COACH_FOCUS_NOTE, focusKeyOk, recoveryCosts, runningCommitments, winsThisWeek, type CallRow } from "@/lib/coach/call";
import type { CoachRaw, DayValue, Night, ReviewRow, SetRow } from "@/lib/coach/types";
import type { CoverageRow, Movement, MuscleRow } from "@/lib/types";
import { addDays, eachDay } from "@/lib/time";

const D1 = "2026-11-30";                      // a Monday: day one
const THROUGH = addDays(D1, 41);              // 6 weeks of data
const DAYS = eachDay(D1, THROUGH);
const wd = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const SCHEDULE = "Anterior Mon + Thu, Posterior Tue + Fri";
const PLAN: Record<number, string> = { 1: "Anterior", 4: "Anterior", 2: "Posterior", 5: "Posterior" };
const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Barbell Squat", sets: 2, order: 2, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Leg Extension", sets: 2, order: 3, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "SLDL", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "Lat Pulldown", sets: 2, order: 2, rep_min: 3, rep_max: 8 },
];
const START: Record<string, number> = { Bench: 185, "Barbell Squat": 225, "Leg Extension": 120, SLDL: 245, "Lat Pulldown": 150 };
const e1 = (w: number, r: number, rir: number) => Math.round(w * (1 + (r + rir) / 30) * 10) / 10;

/** Sessions on every scheduled day; each exposure adds 2.5 lb at 6/6 reps, 1 RIR (steady progress, never top of range). */
function sessions(mut?: (ex: string, k: number, day: string) => { weight?: number; reps?: number[]; rir?: number | null; rest?: number } | null) {
  const sets: SetRow[] = []; const notes: CoachRaw["sessionNotes"] = [];
  const count: Record<string, number> = {};
  for (const d of DAYS) {
    const type = PLAN[wd(d)]; if (!type) continue;
    const id = `s-${d}`;
    notes.push({ session_id: id, day: d, day_name: type, session_note: null });
    for (const p of program.filter((x) => x.day_name === type)) {
      const k = (count[p.exercise] = (count[p.exercise] ?? 0) + 1) - 1;
      const m = mut?.(p.exercise, k, d) ?? {};
      const w = m.weight ?? START[p.exercise] + 2.5 * k, reps = m.reps ?? [6, 6], rir = m.rir !== undefined ? m.rir : 1;
      reps.forEach((r, i) => sets.push({ session_id: id, day: d, day_name: type, exercise: p.exercise, exercise_order: p.order, set_no: i + 1, weight: w, reps: r, rir, is_warmup: false, rest_min: m.rest ?? 3, e1rm: e1(w, r, rir ?? 0) }));
    }
  }
  return { sets, sessionNotes: notes };
}
const daily = (f: (k: number, d: string) => number): DayValue[] => DAYS.map((d, k) => ({ day: d, value: f(k, d) }));
const nightsOf = (hrs: (k: number) => number, bed: (k: number) => string = () => "2026-01-01T22:45:00-05:00"): Night[] =>
  DAYS.map((d, k) => ({ day: d, total_sleep_hr: hrs(k), sleep_start: `${addDays(d, -1)}T${bed(k).slice(11)}` }));
const mvs = (): Movement[] => program.map((p) => ({ day_name: p.day_name, exercise: p.exercise, status: "progressing", grooved: true, exposures_since_reset: 12, last_day: THROUGH, last_top_weight: 0, last_reps_at_top: 6, best_top: 0, best_reps: 6, rep_min: 3, rep_max: 8, stall_streak: 0, rest_logged: true, limiters: null, limiter_confirmed: true, in_program: true }));
const coverage = (): CoverageRow[] => [{ action: "chest_across", muscle: "chest", display_name: "Chest", optional: false, covered_by: [{ exercise: "Bench", status: "confirmed", in_program: true }], in_program: true, working_sets_28d: 16 }];
const muscles = (): MuscleRow[] => [{ muscle: "chest", display_name: "Chest", week_volume: 4, week_provisional: false, last_week_volume: 4, last_week_provisional: false, limiter_coverage_this_week: "covered", limiter_coverage_last_week: "covered", movements: [{ exercise: "Bench", day_name: "Anterior", status: "progressing", role: "limiter" }], muscle_stalled: false, probe: "another probe is running (lats)" },
  { muscle: "triceps", display_name: "Triceps", week_volume: 2, week_provisional: false, last_week_volume: 2, last_week_provisional: false, limiter_coverage_this_week: "covered", limiter_coverage_last_week: "covered", movements: [{ exercise: "Bench", day_name: "Anterior", status: "progressing", role: "co_limiter" }], muscle_stalled: false, probe: "another probe is running (lats)" }];
const noise = (k: number, amp: number) => [0, amp, -amp, amp / 2, -amp / 2][k % 5];

/** The clean dataset: everything on target. Should produce "No flags." */
function clean(over: Partial<CoachRaw> = {}): CoachRaw {
  const s = sessions();
  return {
    through: THROUGH, dayOne: D1, schedule: SCHEDULE, program, ...s,
    movements: mvs(), stallCards: [], coverage: coverage(), muscles: muscles(),
    weights: daily((k) => 158 + (0.25 / 7) * k + noise(k, 0.3)),
    nights: nightsOf((k) => 8.1 + noise(k, 0.2)),
    // Flat (no noise) so no spurious pairing shows up as a pattern in the clean set.
    rhr: daily(() => 58), steps: daily(() => 8500), caffeine: [],
    nutrition: DAYS.map((d, k) => ({ day: d, kcal: 2700 + noise(k, 100), protein: 150 + noise(k, 8), overridden: false, status: "complete" })),
    metrics: { respiratory_rate: daily((k) => 15 + noise(k, 0.3)), blood_oxygen_saturation: daily((k) => 97 + noise(k, 0.5)) },
    notes: [], goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00", steps_target: null },
    liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], flagLog: [], changes: [],
    ...over,
  };
}
const run = (raw: CoachRaw) => buildCoach(raw).detectors;
/** Short sleep while the lifts have gone flat: recovery is costing something, so sleep can be the call (rung 4). */
const sleepCosts = () => clean({ ...sessions((ex) => ({ weight: START[ex] })), nights: nightsOf((k) => (k > DAYS.length - 9 ? 6.0 : 8.1) + noise(k, 0.1)) });
const keys = (raw: CoachRaw) => run(raw).flags.map((f) => f.key);
/** Flags and reminders (reminders are logging hygiene: listed, never flags). */
const surfaced = (raw: CoachRaw) => { const d = run(raw); return [...d.flags, ...d.reminders].map((f) => f.key); };

describe("clean dataset", () => {
  it("produces No flags. and nothing auto-applied or proposed", () => {
    const d = run(clean());
    expect(d.errors).toEqual([]);
    expect(d.flags).toEqual([]);
    expect(d.noFlags).toBe(true);
    expect(d.proposals).toEqual([]);
  });
});

describe("each detector fires on its fixture", () => {
  it("stall (v7 MRV) proposes removing one set", () => {
    const d = run(clean({ stallCards: [{ day_name: "Posterior", exercise: "SLDL", stopped_at: 6, step: "MRV", detail: "", provisional: false, rest_unchecked: false, exposures: 3 }] }));
    const f = d.flags.find((x) => x.key === "stall:SLDL")!;
    expect(f.proposal).toMatchObject({ kind: "remove_set", size: "big", title: "Remove 1 working set from SLDL (2 → 1)" });
    expect(d.proposals.map((p) => p.key)).toContain("remove_set:SLDL");
  });
  it("stall: v7 step 4 (another movement progressing) goes to Watching, not a flag", () => {
    const d = run(clean({ stallCards: [{ day_name: "Posterior", exercise: "SLDL", stopped_at: 4, step: "Muscle still progressing", detail: "", provisional: false, rest_unchecked: false, exposures: 3 }] }));
    expect(d.flags.map((x) => x.key)).not.toContain("stall:SLDL");
    expect(d.watching.map((w) => w.key)).toContain("stall:SLDL");
  });
  it("regression names the short night before as the likely cause", () => {
    const s = sessions((ex, k) => (ex === "Bench" && k >= 10 ? { weight: 205 - (k - 10) * 10 } : null));
    const benchDays = s.sets.filter((x) => x.exercise === "Bench").map((x) => x.day);
    const last = benchDays.at(-1)!;
    const d = run(clean({ ...s, nights: nightsOf((k) => (DAYS[k] === last ? 5.5 : 8.1 + noise(k, 0.2))) }));
    const f = d.flags.find((x) => x.key === "regression:Bench")!;
    expect(f).toBeTruthy();
    expect(f.evidence.note).toMatch(/Likely cause: short night before \(5\.5 h/);
  });
  it("fatigue: 3 lifts down this week with short sleep proposes a deload", () => {
    // Every lift's last exposure (all inside the last 7 days) drops 20 lb.
    const s = sessions((ex, k) => (k === 11 ? { weight: START[ex] + 2.5 * k - 20 } : null));
    const d = run(clean({ ...s, nights: nightsOf((k) => (k >= DAYS.length - 7 ? 6.4 : 8.1)) }));
    const f = d.flags.find((x) => x.key === "fatigue")!;
    expect(f.severity).toBe("high");
    expect(f.proposal?.kind).toBe("deload");
  });
  it("regression on short rest is a low flag that says rest your usual time", () => {
    const s = sessions((ex, k) => (ex === "Bench" && k >= 10 ? { weight: 205 - (k - 10) * 10, rest: k === 11 ? 1.5 : 3 } : null));
    const f = run(clean(s)).all.find((x) => x.key === "regression:Bench")!;
    expect(f.severity).toBe("low");
    expect(f.title).toMatch(/rested 1\.5 min vs your usual 3/);
    expect(f.action).toMatch(/^Rest your usual 3 min/);
  });
  it("regression: longer rest than usual doesn't excuse a drop", () => {
    const s = sessions((ex, k) => (ex === "Bench" && k >= 10 ? { weight: 205 - (k - 10) * 10, rest: k === 11 ? 5 : 3 } : null));
    expect(run(clean(s)).all.find((x) => x.key === "regression:Bench")!.severity).toBe("medium");
  });
  it("fatigue: drops on short rest don't count toward the deload", () => {
    const s = sessions((ex, k) => (k === 11 ? { weight: START[ex] + 2.5 * k - 20, rest: 1.5 } : null));
    const d = run(clean({ ...s, nights: nightsOf((k) => (k >= DAYS.length - 7 ? 6.4 : 8.1)) }));
    expect(d.all.map((f) => f.key)).not.toContain("fatigue");
  });
  it("fatigue: slower workouts (minutes per set) support lifts down without sleep or HR", () => {
    const s = sessions((ex, k) => (k === 11 ? { weight: START[ex] + 2.5 * k - 20 } : null));
    const timed = s.sessionNotes.map((n) => ({ ...n, duration_min: n.day > addDays(THROUGH, -7) ? 75 : 50 }));
    const f = run(clean({ ...s, sessionNotes: timed })).all.find((x) => x.key === "fatigue")!;
    expect(f.title).toMatch(/slower sessions/);
    expect(f.evidence.numbers.map((n) => n.label)).toContain("Workout minutes per working set (7 days)");
    // Same lifts down, normal workout length: no fatigue flag.
    const flat = s.sessionNotes.map((n) => ({ ...n, duration_min: 50 }));
    expect(run(clean({ ...s, sessionNotes: flat })).all.map((x) => x.key)).not.toContain("fatigue");
  });
  it("skips: the same exercise skipped twice in 21 days asks to keep or swap it", () => {
    const s = sessions();
    const ant = s.sessionNotes.filter((n) => n.day_name === "Anterior").slice(-2).map((n) => n.session_id);
    const notes = s.sessionNotes.map((n) => (ant.includes(n.session_id) ? { ...n, skipped: [{ exercise: "Leg Extension", reason: "gym was packed" }] } : n));
    const f = run(clean({ ...s, sessionNotes: notes })).all.find((x) => x.key === "skips:Leg Extension")!;
    expect(f.severity).toBe("medium");
    expect(f.title).toMatch(/^Leg Extension: skipped 2 of the last \d+ Anterior sessions/);
    expect(f.action).toMatch(/swap it/);
  });
  it("skips: done in the 2 sessions of its day type since the last skip, the pattern is over", () => {
    const s = sessions();
    const ant = s.sessionNotes.filter((n) => n.day_name === "Anterior").slice(-4, -2).map((n) => n.session_id);
    const notes = s.sessionNotes.map((n) => (ant.includes(n.session_id) ? { ...n, skipped: [{ exercise: "Leg Extension", reason: "ran out of time" }] } : n));
    expect(run(clean({ ...s, sessionNotes: notes })).all.some((x) => x.key === "skips:Leg Extension")).toBe(false);
  });
  it("skips: one skip is a choice, not a flag; a pain reason is a safety flag", () => {
    const s = sessions();
    const last = s.sessionNotes.filter((n) => n.day_name === "Anterior").at(-1)!.session_id;
    const one = (reason: string) => s.sessionNotes.map((n) => (n.session_id === last ? { ...n, skipped: [{ exercise: "Barbell Squat", reason }] } : n));
    expect(run(clean({ ...s, sessionNotes: one("short on time") })).all.map((f) => f.key).filter((k) => k.startsWith("skips:") || k.startsWith("safety:"))).toEqual([]);
    const d = run(clean({ ...s, sessionNotes: one("knee pain on the way down") }));
    expect(d.flags.find((f) => f.severity === "safety")?.title).toMatch(/Skipped Barbell Squat: knee pain/);
  });
  it("weight rate: the 95% range under the goal says check the diet app", () => {
    const f = run(clean({ weights: daily((k) => 160 - (0.4 / 7) * k) })).flags.find((x) => x.key === "weight_rate")!;
    expect(f.title).toMatch(/^Bodyweight below the \+0\.2 lb\/week goal: -0\.4 lb\/week \(95% /);
    expect(f.action).toBe("Check the diet app's latest adjustment and how closely your logging matches it.");
    expect(f.action).not.toMatch(/kcal|calories to/i);
  });
  it("weight rate stays silent before 20 weigh-ins", () => {
    expect(keys(clean({ weights: daily((k) => 160 - (0.4 / 7) * k).filter((_, k) => k % 3 === 0) }))).not.toContain("weight_rate");
  });
  it("protein under 1.6 g/kg of bodyweight", () => {
    const f = run(clean({ nutrition: DAYS.map((d) => ({ day: d, kcal: 2700, protein: 95, overridden: false, status: "complete" })) })).flags.find((x) => x.key === "protein")!;
    expect(f.title).toMatch(/^Protein 95 g\/day, under 1\.6 g\/kg \(11\d g at 159\.\d lb\)$/);
  });
  it("protein: the diet app's target (Settings > Goals) replaces the g/kg floor", () => {
    const base = clean();
    const diet = (protein_g: number) => ({ ...base.goals, diet: { kcal: 2900, protein_g, carbs_g: 350, fat_g: 80, water_min_oz: 60, water_max_oz: 120 } });
    // Clean data eats ~150 g: fine against 160 (within 10%), flagged against 180.
    expect(run({ ...base, goals: diet(160) }).all.map((f) => f.key)).not.toContain("protein");
    const f = run({ ...base, goals: diet(180) }).all.find((x) => x.key === "protein")!;
    expect(f.title).toMatch(/^Protein 15\d g\/day, under your diet app's 180 g target$/);
    expect(f.action).toMatch(/^Close the (29|30) g\/day gap to your app's 180 g/);
  });
  it("a partial-log day is auto-applied (marked incomplete), unless the owner overrode it", () => {
    const day = DAYS.at(-3)!;
    const nut = (overridden: boolean) => DAYS.map((d) => ({ day: d, kcal: d === day ? 1200 : 2700, protein: 150, overridden: d === day && overridden, status: "complete" }));
    const d = run(clean({ nutrition: nut(false) }));
    expect(d.autoApplied.map((f) => f.key)).toContain(`partial_log:${day}`);
    expect(d.flags.map((f) => f.key)).not.toContain(`partial_log:${day}`);     // listed as applied, not as a flag
    expect(run(clean({ nutrition: nut(true) })).autoApplied).toEqual([]);
  });
  it("late bedtimes (median > 30 min past 23:00)", () => {
    const f = run(clean({ nights: nightsOf(() => 7.9, () => "2026-01-01T00:10:00-05:00") })).flags.find((x) => x.key === "sleep:late")!;
    expect(f.title).toMatch(/Bedtime 00:10 median, 70 min past your 23:00 target/);
  });
  it("short sleep (7-day avg under 7.5 h)", () => {
    expect(keys(clean({ nights: nightsOf(() => 6.9) }))).toContain("sleep:short");
  });
  it("short sleep: an average that rounds to the line says two decimals, and the night to protect is still ahead", () => {
    const f = run(clean({ nights: nightsOf(() => 7.48) })).flags.find((x) => x.key === "sleep:short")!;
    expect(f.title).toMatch(/^Sleep averaged 7\.48 h over \d nights \(under 7\.5 h\)$/);
    expect(run(clean({ nights: nightsOf(() => 6.9) })).flags.find((x) => x.key === "sleep:short")!.title).toMatch(/^Sleep averaged 6\.9 h/);
    // Just under the line: never "7.50 h (under 7.5 h)".
    expect(run(clean({ nights: nightsOf(() => 7.4968) })).flags.find((x) => x.key === "sleep:short")!.title).toMatch(/^Sleep averaged 7\.49 h/);
    // Never "the night before" a session that is today: that night is over by the morning run.
    const today = addDays(THROUGH, 1);
    expect(f.action).not.toContain(fmtD(today));
  });
  it("resting HR above baseline + 1 SD for 3+ days, linked to the next session", () => {
    const f = run(clean({ rhr: daily((k) => (k >= DAYS.length - 4 ? 66 : 58 + noise(k, 1))) })).flags.find((x) => x.key === "rhr_high")!;
    expect(f.title).toMatch(/4 days running/);
    expect(f.action).toMatch(/Recovery risk for the next (Anterior|Posterior) session/);
  });
  it("coverage gap proposes a v7 movement on a day that fits the split", () => {
    const cov = [...coverage(), { action: "triceps_overhead", muscle: "triceps", display_name: "Triceps (overhead)", optional: false, covered_by: [], in_program: false, working_sets_28d: 0 }];
    const f = run(clean({ coverage: cov })).flags.find((x) => x.key === "coverage:triceps_overhead")!;
    expect(f.proposal?.title).toBe("Add Overhead Cable Triceps Extension: 2 sets on Anterior");
  });
  it("a pain note is a safety flag, always shown", () => {
    const d = run(clean({ notes: [{ day: addDays(THROUGH, -1), category: "Injury/Pain", text: "Left shoulder pain on bench" }] }));
    expect(d.flags[0]).toMatchObject({ severity: "safety", key: `safety:pain:${addDays(THROUGH, -1)}` });
  });
  it("pain words are matched as words: 'numbers' and 'no pain' are not complaints", async () => {
    const { mentionsPain } = await import("@/lib/coach/detectors/safety");
    expect(mentionsPain("first numbers for this block")).toBe(false);
    expect(mentionsPain("these are the reference numbers for next week")).toBe(false);
    expect(mentionsPain("no pain today, felt great")).toBe(false);
    expect(mentionsPain("it didn't hurt at all")).toBe(false);
    expect(mentionsPain("without any pain")).toBe(false);
    for (const t of ["left shoulder pain on bench", "tweaked my back", "numbness in two fingers", "no pain at first but now a sharp pain", "knee hurts on the way down"]) expect(mentionsPain(t)).toBe(true);
  });
  it("0 RIR on Barbell Squat: safety pins and 1 rep in reserve", () => {
    const s = sessions((ex, k) => (ex === "Barbell Squat" && k === 11 ? { rir: 0 } : null));
    const f = run(clean(s)).flags.find((x) => x.key === "safety:0rir:Barbell Squat")!;
    expect(f.action).toMatch(/safety pins.*1 rep in reserve/);
    expect(f.title).toMatch(/2 working sets taken to failure \(0 RIR\)/);
  });
  it("0.5 RIR on Squat is under the 1 RIR cap too (ADR-086), as the call is scored; 1 RIR is not", () => {
    const half = run(clean(sessions((ex, k) => (ex === "Barbell Squat" && k === 11 ? { rir: 0.5 } : null)))).flags.find((x) => x.key === "safety:0rir:Barbell Squat")!;
    expect(half.title).toMatch(/2 working sets under the 1 RIR cap on/);
    expect(half.evidence.numbers.map((x) => x.value)).toEqual(expect.arrayContaining([expect.stringMatching(/@ 0\.5 RIR$/)]));
    expect(run(clean(sessions())).flags.some((x) => x.key === "safety:0rir:Barbell Squat")).toBe(false);
  });
  it("data gaps: missing RIR, weigh-ins, nights and a planned session", () => {
    const s = sessions((ex, k) => (ex === "Bench" && k === 11 ? { rir: null as unknown as number } : null));
    const lastPlanned = [...DAYS].reverse().find((d) => PLAN[wd(d)])!;
    const d = run(clean({
      ...s, sessionNotes: s.sessionNotes.filter((x) => x.day !== lastPlanned), sets: s.sets.filter((x) => x.day !== lastPlanned),
      weights: daily((k) => 158 + k * 0.03).filter((w) => w.day < addDays(THROUGH, -4)),
      nights: nightsOf(() => 8).filter((n) => n.day < addDays(THROUGH, -3)),
    }));
    const all = [...d.flags, ...d.reminders, ...d.notShown.map((x) => x.flag)].map((f) => f.key);
    expect(d.flags.some((f) => f.detector === "gaps")).toBe(false);
    expect(d.reminders.every((f) => f.kind === "reminder")).toBe(true);
    expect(all).toEqual(expect.arrayContaining(["gap:rir", "gap:weigh_in", "gap:sleep", `gap:session:${lastPlanned}`]));
  });
  it("a commitment past its check date is asked about once", () => {
    const c = { id: "c1", created_on: D1, domain: "sleep", text: "Lights out 23:00", target: "5 of 7", check_on: addDays(THROUGH, 1), status: "open" as const, status_source: null, outcome: null, area_id: null };
    expect(surfaced(clean({ commitments: [c] }))).toContain("commitment:c1");
    const asked: FlagLogRow = { key: "commitment:c1", through_date: addDays(THROUGH, -1), severity: "low", magnitude: 1, shown: true };
    expect(surfaced(clean({ commitments: [c], flagLog: [asked] }))).not.toContain("commitment:c1");
  });
  it("a due commitment the data scored gives the data's verdict, not \"Did you do it?\", and the coach's rate (fix night, Dec 11)", () => {
    const c = { id: "c2", created_on: addDays(THROUGH, -7), domain: "sleep", text: "In bed by 23:00 every night", target: "at least 5 of 7 nights",
      check_on: addDays(THROUGH, 1), status: "open" as const, status_source: null, outcome: null, area_id: null };
    // A logging chore marked done: never part of the follow-through rate (ADR-045), so it can't make "1 of 1 done".
    const chore = { ...c, id: "c3", text: "Log every set with RIR", target: "every set", created_on: addDays(THROUGH, -9), check_on: addDays(THROUGH, -2), status: "done" as const };
    const coach = buildCoach(clean({ commitments: [c, chore] }));
    const e = coach.adherence.evidence.c2;
    expect(e?.status === "done" || e?.status === "missed").toBe(true);
    const r = coach.detectors.reminders.find((f) => f.key === "commitment:c2")!;
    expect(r.title).not.toMatch(/Did you do it/);
    expect(r.title).toContain(`your data says ${e!.status}`);
    expect(r.evidence.numbers.map((n) => n.value)).toContain(e!.line);
    const rate = r.evidence.numbers.find((n) => n.label === "Follow-through so far")!.value;
    const { done, skipped, missed } = coach.adherence.resolved28;
    expect(rate).toBe(`${done} of ${done + skipped + missed} done`);
    expect(rate).toBe(e!.status === "done" ? "1 of 1 done" : "0 of 1 done");
    // Past the 5-commitment gate the count isn't capped: 6 done + this one is never "7 of 5 done".
    const past = Array.from({ length: 6 }, (_, k) => ({ ...c, id: `p${k}`, text: `Stretch after session ${k}`, target: "every session",
      created_on: addDays(THROUGH, -12 + k), check_on: addDays(THROUGH, -5 + k), status: "done" as const, status_source: "lifter" as const }));
    const many = buildCoach(clean({ commitments: [c, ...past] }));
    const manyRate = many.detectors.reminders.find((f) => f.key === "commitment:c2")!.evidence.numbers.find((n) => n.label === "Follow-through so far")!.value;
    expect(many.adherence.gate.have).toBe(5);
    expect(manyRate).toMatch(/^(6|7) of 7 done$/);
    // One the data can't score still asks.
    const free = { ...c, id: "c4", text: "Stretch after every session", target: "every session" };
    const asks = buildCoach(clean({ commitments: [free] })).detectors.reminders.find((f) => f.key === "commitment:c4")!;
    expect(asks.title).toMatch(/^Did you do it\?/);
    expect(asks.action).toBe("Mark it Done or Missed in today's check-in.");
  });
  it("patterns report once their threshold is met, and stay silent before", () => {
    const bed = (k: number) => (k % 2 ? "2026-01-01T00:30:00-05:00" : "2026-01-01T22:30:00-05:00");
    const hrs = (k: number) => (k % 2 ? 7.2 : 8.4) + noise(k, 0.1);
    expect(keys(clean({ nights: nightsOf(hrs, bed) }))).toContain("pattern:bedtime_sleep");
    const short = clean({ nights: nightsOf(hrs, bed).slice(-20) });
    expect(keys(short)).not.toContain("pattern:bedtime_sleep");
  });
  it("anomaly: a step change in steps becomes a flag; one with no mapped action goes to Watching", () => {
    const d = run(clean({ steps: daily((k) => (k >= DAYS.length - 6 ? 3000 : 8500 + noise(k, 600))),
      metrics: { respiratory_rate: daily((k) => 15 + noise(k, 0.3)), walking_speed: daily((k) => (k >= DAYS.length - 6 ? 2.0 : 3 + noise(k, 0.05))) } }));
    expect(d.flags.map((f) => f.key)).toContain("anomaly:step_count:down");
    expect(d.watching.map((w) => w.key)).toContain("anomaly:walking_speed:down");
  });
  it("progression: top of range at <= 1 RIR auto-applies the lift's load step to the plan (Bench: 5 lb)", () => {
    const s = sessions((ex, k) => (ex === "Bench" && k === 11 ? { weight: 212.5, reps: [8, 8] } : null));
    const c = buildCoach(clean({ ...s, movements: mvs().map((m) => (m.exercise === "Bench" ? { ...m, status: "add_weight" } : m)) }));
    expect(c.detectors.autoApplied.map((f) => f.key)).toContain("progression:Bench");
    const bench = c.plan.exercises.find((e) => e.exercise === "Bench");
    if (bench) expect(bench).toMatchObject({ targetWeight: 217.5, auto: "auto: +load to 217.5 lb" });
  });
  it("calibration: no stall or regression on a lift's first 2 exposures", () => {
    const s = sessions((ex, k) => (ex === "SLDL" && k === 1 ? { weight: 200 } : null));
    const firstTwo = { ...s, sets: s.sets.filter((x) => x.exercise !== "SLDL" || s.sets.filter((y) => y.exercise === "SLDL").indexOf(x) < 4) };
    const d = run(clean({ ...firstTwo, stallCards: [{ day_name: "Posterior", exercise: "SLDL", stopped_at: 6, step: "MRV", detail: "", provisional: false, rest_unchecked: false, exposures: 3 }] }));
    expect(d.all.map((f) => f.key)).not.toContain("stall:SLDL");
    expect(d.all.map((f) => f.key)).not.toContain("regression:SLDL");
  });
});

describe("day one", () => {
  it("data before day one never counts toward performance, sleep or patterns", () => {
    // Everything bad happened before day one; after it, clean.
    const pre = eachDay(addDays(D1, -30), addDays(D1, -1));
    const raw = clean({
      nights: [...pre.map((d) => ({ day: d, total_sleep_hr: 5, sleep_start: `${addDays(d, -1)}T01:30:00-05:00` })), ...nightsOf((k) => 8.1 + noise(k, 0.2))],
      notes: [{ day: addDays(D1, -2), category: "Injury/Pain", text: "back pain" }],
    });
    expect(run(raw).flags).toEqual([]);
  });
  it("vitals may use pre-day-one data as a baseline, labelled low confidence", () => {
    const pre = eachDay(addDays(D1, -40), addDays(D1, -1)).map((d, k) => ({ day: d, value: 58 + noise(k, 1) }));
    const raw = clean({ through: addDays(D1, 6), rhr: [...pre, ...eachDay(D1, addDays(D1, 6)).map((d, k) => ({ day: d, value: k >= 3 ? 67 : 58 }))] });
    const f = run(raw).flags.find((x) => x.key === "rhr_high")!;
    expect(f.confidence).toBe("low");
    expect(f.evidence.note).toMatch(/pre-day-one/);
  });
});

describe("rank, dedupe, escalate", () => {
  const busy = () => clean({
    nights: nightsOf(() => 6.8, () => "2026-01-01T00:20:00-05:00"),
    nutrition: DAYS.map((d) => ({ day: d, kcal: 2700, protein: 90, overridden: false, status: "complete" })),
    weights: daily((k) => 160 - (0.4 / 7) * k),
    rhr: daily((k) => (k >= DAYS.length - 4 ? 66 : 58 + noise(k, 1))),
    coverage: [...coverage(), { action: "obliques_rotation", muscle: "obliques", display_name: "Obliques", optional: false, covered_by: [], in_program: false, working_sets_28d: 0 }],
    notes: [{ day: THROUGH, category: null, text: "knee twinge on squats" }],
  });
  it("shows every safety flag plus at most 3 others, ranked, no duplicates", () => {
    const d = run(busy());
    const non = d.flags.filter((f) => f.severity !== "safety");
    expect(d.flags[0].severity).toBe("safety");
    expect(non.length).toBe(T.rank.maxShown);
    expect(new Set(d.flags.map((f) => f.key)).size).toBe(d.flags.length);
    expect(d.notShown.length).toBeGreaterThan(0);
    // Ranked by severity x confidence x impact: medium/high before low.
    const sev = { safety: 4, high: 3, medium: 2, low: 1 } as const;
    expect(non.map((f) => sev[f.severity])).toEqual([...non.map((f) => sev[f.severity])].sort((a, b) => b - a));
  });
  it("a flag shown in the last 7 days is held back unless it got worse", () => {
    const first = run(busy()).flags.find((f) => f.severity !== "safety")!;
    const log: FlagLogRow[] = [{ key: first.key, through_date: addDays(THROUGH, -2), severity: first.severity, magnitude: first.magnitude, shown: true }];
    expect(run(busy() && { ...busy(), flagLog: log }).flags.map((f) => f.key)).not.toContain(first.key);
    const worse: FlagLogRow[] = [{ ...log[0], magnitude: first.magnitude / 2 }];
    expect(run({ ...busy(), flagLog: worse }).flags.map((f) => f.key)).toContain(first.key);
  });
  it("a flag ignored for 2 cycles escalates one level and says it's repeating", () => {
    const log: FlagLogRow[] = [8, 15].map((n) => ({ key: "sleep:late", through_date: addDays(THROUGH, -n), severity: "low", magnitude: 1, shown: true }));
    const d = run({ ...clean({ nights: nightsOf(() => 7.9, () => "2026-01-01T00:10:00-05:00") }), flagLog: log });
    const f = d.flags.find((x) => x.key === "sleep:late")!;
    expect(f.severity).toBe("medium");
    expect(f.title).toMatch(/^Repeating \(3rd time\): /);
  });
  it("a flag the owner sided with the coach on is held for 7 days, unless worse or newer", () => {
    const first = run(busy()).flags.find((f) => f.severity !== "safety")!;
    const review = (over: Partial<ReviewRow> = {}): ReviewRow => ({
      id: "r1", through_date: addDays(THROUGH, -2), flag_key: first.key, detector: first.detector, severity: first.severity,
      verdict: "disagree", reason: "travel", status: "coach", decided_at: `${addDays(THROUGH, -1)}T12:00:00Z`,
      flag: { magnitude: first.magnitude, to: first.evidence.to }, ...over,
    });
    const d = run({ ...busy(), reviews: [review()] });
    expect(d.flags.map((f) => f.key)).not.toContain(first.key);
    expect(d.notShown.find((x) => x.flag.key === first.key)?.reason).toMatch(/you sided with the coach/);
    expect(run({ ...busy(), reviews: [review({ status: "open", decided_at: null })] }).flags.map((f) => f.key)).toContain(first.key);
    expect(run({ ...busy(), reviews: [review({ status: "check" })] }).flags.map((f) => f.key)).toContain(first.key);
    expect(run({ ...busy(), reviews: [review({ flag: { magnitude: first.magnitude / 2, to: first.evidence.to } })] }).flags.map((f) => f.key)).toContain(first.key);
    expect(run({ ...busy(), reviews: [review({ decided_at: `${addDays(THROUGH, -9)}T12:00:00Z` })] }).flags.map((f) => f.key)).toContain(first.key);
    const safetyKey = `safety:pain:${THROUGH}`;
    const safe = run(busy()).flags.find((f) => f.key === safetyKey)!;
    const held = run({ ...busy(), reviews: [review({ flag_key: safetyKey, flag: { magnitude: safe.magnitude, to: safe.evidence.to } })] });
    expect(held.flags.map((f) => f.key)).not.toContain(safetyKey);
  });
  it("safety flags are never deduped", () => {
    const key = `safety:pain:${THROUGH}`;
    const log: FlagLogRow[] = [{ key, through_date: addDays(THROUGH, -1), severity: "safety", magnitude: 1, shown: true }];
    expect(run({ ...busy(), flagLog: log }).flags.map((f) => f.key)).toContain(key);
  });
});

describe("closing the loop", () => {
  const change = (over: Partial<ChangeRow>): ChangeRow => ({ id: "x", key: "remove_set:SLDL", kind: "remove_set", size: "big", title: "t", detail: null, metric: "e1rm:SLDL", direction: "up", baseline: 250, status: "accepted", created_on: addDays(THROUGH, -20), decided_at: null, applied_on: addDays(THROUGH, -20), evaluation: null, evaluated_on: null, ...over });
  it("judges a change 14-28 days later against its metric", () => {
    const c = buildCoach(clean());
    const input = { lifts: new Map(c.lifts.map((l) => [l.exercise, l])), through: THROUGH, coverage: [], movements: [], nights: [], metrics: {} } as never;
    expect(evaluateChange(input, change({}))?.result).toBe("worked");
    expect(evaluateChange(input, change({ applied_on: addDays(THROUGH, -5) }))).toBeNull();   // too early
    expect(evaluateChange(input, change({ baseline: 400 }))?.result).toBe("worse");
  });
  it("prefers kinds of change that worked before", () => {
    const stall = { day_name: "Posterior", exercise: "SLDL", stopped_at: 6, step: "MRV", detail: "", provisional: false, rest_unchecked: false, exposures: 3 };
    const ev = (result: "worked" | "worse") => change({ key: "remove_set:Other", evaluation: { result, before: 1, after: 2, n: 3, note: "" }, evaluated_on: THROUGH });
    const scored = (r: "worked" | "worse") => {
      const f = run(clean({ stallCards: [stall], changes: [ev(r)] })).flags.find((x) => x.key === "stall:SLDL")!;
      return score(f, kindMultipliers([ev(r)]));
    };
    expect(scored("worked")).toBeGreaterThan(scored("worse"));
  });
});

describe("COACH_ENGINE.md", () => {
  it("documents every detector with its file and the thresholds", () => {
    const doc = engineDoc(DETECTORS);
    for (const d of DETECTORS) { expect(doc).toContain(`### ${d.key} `); expect(doc).toContain(d.file); }
    expect(doc).toContain(`"kcalMin": ${T.partialLog.kcalMin}`);
  });
});

describe("the coach is for what the lifter doesn't know (ADR-019)", () => {
  const stepDrop = { steps: daily((k) => (k >= DAYS.length - 6 ? 3000 : 8500 + noise(k, 600))) };
  const insight = () => run(clean(stepDrop)).flags.find((f) => f.key === "anomaly:step_count:down")!;
  const mark = (f: { key: string; title: string; detector: string; magnitude: number; evidence: { to: string | null } }, over: Partial<{ magnitude: number; evidence_to: string | null; marked_at: string }> = {}) => ({
    flag_key: f.key, title: f.title, detector: f.detector, magnitude: f.magnitude, evidence_to: f.evidence.to, marked_at: `${THROUGH}T12:00:00Z`, ...over,
  });

  it("every flag has a kind; insights are flags, reminders never are", () => {
    const d = run(clean(stepDrop));
    expect(d.flags.every((f) => f.kind === "insight" || f.kind === "safety")).toBe(true);
    expect(insight().kind).toBe("insight");
  });
  it("Knew this holds an insight back, and it says why", () => {
    const f = insight();
    const d = run(clean({ ...stepDrop, known: [mark(f)] }));
    expect(d.flags.map((x) => x.key)).not.toContain(f.key);
    expect(d.notShown.find((x) => x.flag.key === f.key)?.reason).toMatch(/you knew/);
  });
  it("...unless it got 25%+ worse than when marked", () => {
    const f = insight();
    const d = run(clean({ ...stepDrop, known: [mark(f, { magnitude: f.magnitude / 1.3 })] }));
    expect(d.flags.map((x) => x.key)).toContain(f.key);
  });
  it("...or 28 days have passed", () => {
    const f = insight();
    const d = run(clean({ ...stepDrop, known: [mark(f, { marked_at: `${addDays(THROUGH, -T.rank.knownDays)}T12:00:00Z` })] }));
    expect(d.flags.map((x) => x.key)).toContain(f.key);
  });
  it("a safety flag marked known stays quiet until it happens again", () => {
    const day = addDays(THROUGH, -1);
    const pain = { notes: [{ day, category: "Injury/Pain", text: "Left shoulder pain on bench" }] };
    const f = run(clean(pain)).flags.find((x) => x.severity === "safety")!;
    expect(run(clean({ ...pain, known: [mark(f)] })).flags.some((x) => x.key === f.key)).toBe(false);
    // the same key with newer evidence (a later occurrence) comes back
    expect(run(clean({ ...pain, known: [mark(f, { evidence_to: addDays(day, -2) })] })).flags.some((x) => x.key === f.key)).toBe(true);
  });
});

describe("coach.daily: the last 28 days lined up", () => {
  it("one row per day with the night before, food, vitals and the session", () => {
    const c = buildCoach(clean());
    expect(c.daily).toHaveLength(28);
    expect(c.daily.at(-1)!.day).toBe(THROUGH);
    const trained = c.daily.find((r) => r.session)!;
    expect(trained.session!.working_sets).toBeGreaterThan(0);
    expect(trained.day_no).toBeGreaterThan(0);
    expect(c.daily.every((r) => r.food_counted === null || typeof r.food_counted === "boolean")).toBe(true);
  });
  it("sets flagged exclude don't count (same rule as the SQL rollups)", async () => {
    const { dailyLog } = await import("@/lib/coach/daily");
    const set = (n: number) => ({ session_id: "s1", day: "2026-11-28", day_name: "Anterior", exercise: "Bench", exercise_order: 1, set_no: n, weight: 200, reps: 5, rir: 1, is_warmup: false, rest_min: 3, e1rm: 233 });
    const base = { through: "2026-11-28", dayOne: "2026-11-27", days: 1, nights: [], rhr: [], weights: [], steps: [], caffeine: [], nutrition: [],
      sessions: [{ session_id: "s1", day: "2026-11-28", day_name: "Anterior", session_note: null }], sets: [set(1), set(2)] };
    expect(dailyLog(base)[0].session!.working_sets).toBe(2);
    const flag = { id: "f", scope: "set", session_id: "s1", exercise: "Bench", set_no: 2, is_warmup: false, day: null, metric: null, kind: "typo", effect: "exclude", note: "", source: "coach", created_at: "" };
    expect(dailyLog({ ...base, flags: [flag] as never })[0].session!.working_sets).toBe(1);
  });
  it("days before day one have no day number (baseline only)", async () => {
    const { dailyLog } = await import("@/lib/coach/daily");
    const rows = dailyLog({ through: "2026-11-28", dayOne: "2026-11-27", days: 3, nights: [{ day: "2026-11-26", total_sleep_hr: 7.2, sleep_start: "2026-11-26T04:30:00Z" }],
      rhr: [], weights: [{ day: "2026-11-28", value: 158.24 }], steps: [], caffeine: [], nutrition: [{ day: "2026-11-27", kcal: 1500.4, protein: 89.6, overridden: false, status: "incomplete" }], sessions: [], sets: [] });
    expect(rows.map((r) => r.day_no)).toEqual([null, 1, 2]);
    expect(rows[0]).toMatchObject({ sleep_h: 7.2, bedtime: "23:30" });
    expect(rows[1]).toMatchObject({ kcal: 1500, protein_g: 90, food_counted: false }); // rounded like coach_days
    expect(rows[2].weight_lb).toBe(158.2);
  });
});

// ---------------------------------------------------------------------------------------------
// Review fixes (2026-11-29): noise-proof weight rate and patterns, stall waits after a cut,
// decided proposals aren't re-asked, evaluation uses several sessions, local-day windows.
// ---------------------------------------------------------------------------------------------
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
const STALL6 = { day_name: "Posterior", exercise: "SLDL", stopped_at: 6, step: "MRV", detail: "", provisional: false, rest_unchecked: false, exposures: 3 };

describe("weight rate reads the smoothed trend, not the scale's noise", () => {
  it("a +0.2 lb/week gain with 0.8 lb of daily scale noise almost never flags", () => {
    let fired = 0;
    // ADR-045: a flag needs the 95% range to exclude the goal, so about 5% of steady gains are called by
    // construction (the old raw 14-day slope flagged 28-65%). Checked over 200 runs, not 40.
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      if (keys(clean({ weights: daily((k) => 158 + (0.2 / 7) * k + 0.8 * gauss(r)) })).includes("weight_rate")) fired++;
    }
    expect(fired).toBeLessThanOrEqual(14);   // 7%: 5% expected plus sampling room       // a raw 14-day slope flagged about half of these
  }, 30_000);   // 200 full coach builds: ~5 s alone, over vitest's 5 s default under a full parallel run (same assertion)
  it("a real fall still flags", () => {
    expect(keys(clean({ weights: daily((k) => 160 - (0.6 / 7) * k) }))).toContain("weight_rate");
  });
  it("reads nothing before day one, and nothing before 28 days", () => {
    const early = daily((k) => 160 - (0.6 / 7) * k).filter((_, k) => k < 21);          // 21 weigh-ins, then nothing for 3 weeks
    expect(keys(clean({ weights: early }))).not.toContain("weight_rate");
    const preDayOne = Array.from({ length: 60 }, (_, k) => ({ day: addDays(D1, -60 + k), value: 175 - k / 7 }));   // a cut before day one
    const raw = clean({ weights: [...preDayOne, ...daily((k) => 160 + (0.2 / 7) * k)] });
    expect(buildCoach(raw).weight).toEqual(buildCoach(clean({ weights: daily((k) => 160 + (0.2 / 7) * k) })).weight);
  });
});

describe("patterns need a real effect, not just |d| >= 0.5", () => {
  it("independent noise is (almost) never reported as a pattern", () => {
    let fired = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed * 7);
      const nights = DAYS.map((d) => ({ day: d, total_sleep_hr: 7.5 + 0.6 * gauss(r), sleep_start: `${addDays(d, -1)}T${String(21 + Math.floor(r() * 4)).padStart(2, "0")}:00:00-05:00` }));
      if (keys(clean({ nights })).some((k) => k.startsWith("pattern:"))) fired++;
    }
    expect(fired).toBeLessThanOrEqual(2);
  });
  it("tCritical matches the t table within 1%", async () => {
    const { tCritical } = await import("@/lib/coach/patterns");
    expect(tCritical(2.576, 28)).toBeGreaterThan(2.763 * 0.99);
    expect(tCritical(2.576, 28)).toBeLessThan(2.763 * 1.01);
    expect(tCritical(2.576, 8)).toBeGreaterThan(3.355 * 0.99);
    expect(tCritical(2.576, 8)).toBeLessThan(3.355 * 1.01);
  });
});

describe("a removed set needs time before the coach judges it", () => {
  const cut = (applied: string, over: Partial<ChangeRow> = {}): ChangeRow => ({ id: "c1", key: "remove_set:SLDL", kind: "remove_set", size: "big", title: "t", detail: null, metric: "e1rm:SLDL", direction: "up", baseline: 250,
    status: "accepted", created_on: applied, decided_at: `${applied}T14:00:00Z`, applied_on: applied, evaluation: null, evaluated_on: null, ...over });
  it("three days after accepting it, a stall isn't proposed again or turned into a swap", () => {
    const d = run(clean({ stallCards: [STALL6], changes: [cut(addDays(THROUGH, -3))] }));
    expect(d.flags.map((f) => f.key)).not.toContain("stall:SLDL");
    expect(d.proposals).toEqual([]);
    expect(d.watching.find((w) => w.key === "stall:SLDL")?.text).toMatch(/waiting for 3 sessions on the new volume \(\d so far\)/);
  });
  it("with 3+ sessions on the new volume and still stalled, it proposes a swap", () => {
    const d = run(clean({ stallCards: [STALL6], changes: [cut(addDays(THROUGH, -30))] }));
    expect(d.proposals.map((p) => p.key)).toContain("swap:SLDL");
  });
  it("a different exercise that shares a name prefix doesn't count as the cut", () => {
    const d = run(clean({ stallCards: [STALL6], changes: [cut(addDays(THROUGH, -30), { key: "remove_set:SLDL Pause" })] }));
    expect(d.proposals.map((p) => p.key)).toEqual(["remove_set:SLDL"]);
  });
});

describe("a change the lifter already decided on isn't asked again", () => {
  const deloadFixture = () => {
    const s = sessions((ex, k) => (k === 11 ? { weight: START[ex] + 2.5 * k - 20 } : null));
    return { ...s, nights: nightsOf((k) => (k >= DAYS.length - 7 ? 6.4 : 8.1)) };
  };
  const deload = (over: Partial<ChangeRow>): ChangeRow => ({ id: "d1", key: "deload", kind: "deload", size: "big", title: "t", detail: null, metric: "progressing_lifts", direction: "up", baseline: 3,
    status: "accepted", created_on: addDays(THROUGH, -5), decided_at: `${addDays(THROUGH, -5)}T14:00:00Z`, applied_on: addDays(THROUGH, -5), evaluation: null, evaluated_on: null, ...over });
  it("fires and proposes a deload at first", () => {
    expect(run(clean(deloadFixture())).proposals.map((p) => p.key)).toContain("deload");
  });
  it("an accepted deload isn't proposed again while it's being judged", () => {
    const d = run(clean({ ...deloadFixture(), changes: [deload({})] }));
    expect(d.proposals).toEqual([]);
    expect(d.flags.map((f) => f.key)).not.toContain("fatigue");
    expect(d.notShown.find((x) => x.flag.key === "fatigue")?.reason).toMatch(/you accepted this change on/);
  });
  it("a rejected one rests for 30 days, and says why", () => {
    const d = run(clean({ ...deloadFixture(), changes: [deload({ status: "rejected", applied_on: null })] }));
    expect(d.proposals).toEqual([]);
    expect(d.notShown.find((x) => x.flag.key === "fatigue")?.reason).toMatch(/you rejected this change on/);
  });
  it("after the judging window it can come back", () => {
    const d = run(clean({ ...deloadFixture(), changes: [deload({ applied_on: addDays(THROUGH, -T.evaluation.byDays - 1) })] }));
    expect(d.proposals.map((p) => p.key)).toContain("deload");
  });
});

describe("evaluation judges several sessions, not one", () => {
  const ex = (day: string, e1rm: number) => ({ day, e1rm, flag: null });
  const input = (exposures: ReturnType<typeof ex>[]) => ({ lifts: new Map([["SLDL", { exposures }]]), through: THROUGH, coverage: [], movements: [], nights: [], metrics: {} }) as never;
  const change = (applied: string): ChangeRow => ({ id: "x", key: "remove_set:SLDL", kind: "remove_set", size: "big", title: "t", detail: null, metric: "e1rm:SLDL", direction: "up", baseline: 250,
    status: "accepted", created_on: applied, decided_at: null, applied_on: applied, evaluation: null, evaluated_on: null });
  it("one session after the change isn't enough before day 28", () => {
    expect(evaluateChange(input([ex(addDays(THROUGH, -1), 300)]), change(addDays(THROUGH, -20)))).toBeNull();
  });
  it("at day 28 one session is judged (better than 'insufficient')", () => {
    expect(evaluateChange(input([ex(addDays(THROUGH, -1), 300)]), change(addDays(THROUGH, -30)))?.result).toBe("worked");
  });
  it("uses the mean of the last three, so one good day doesn't win", () => {
    const e = evaluateChange(input([ex(addDays(THROUGH, -9), 200), ex(addDays(THROUGH, -5), 200), ex(addDays(THROUGH, -1), 300)]), change(addDays(THROUGH, -20)));
    expect(e?.result).toBe("worse");                                  // mean 233 vs baseline 250
  });
});

describe("windows use the owner's day, not the UTC day", () => {
  it("localDayOf: 8 PM Eastern on Dec 7 is Dec 7, not Dec 8", async () => {
    const { localDayOf } = await import("@/lib/time");
    expect(localDayOf("2026-12-08T01:00:00Z")).toBe("2026-12-07");
    expect(localDayOf("2026-12-07T16:00:00Z")).toBe("2026-12-07");
  });
  it("a 'Knew this' tapped in the evening expires on its 28th local day", () => {
    const stepDrop = { steps: daily((k) => (k >= DAYS.length - 6 ? 3000 : 8500 + noise(k, 600))) };
    const f = run(clean(stepDrop)).flags.find((x) => x.key === "anomaly:step_count:down")!;
    // 8 PM Eastern on THROUGH - 28 is 01:00 UTC the next day: the UTC date would hold it one more day.
    const m = { flag_key: f.key, title: f.title, detector: f.detector, magnitude: f.magnitude, evidence_to: f.evidence.to, marked_at: `${addDays(THROUGH, -27)}T01:00:00Z` };
    expect(run(clean({ ...stepDrop, known: [m] })).flags.map((x) => x.key)).toContain(f.key);
  });
});

// ---------------------------------------------------------------------------------------------
// Second review pass: same-day pain notes, one flag per key, readiness recency, sleep debt,
// the scale and the food log together (energy), strength vs bodyweight (bulk).
// ---------------------------------------------------------------------------------------------
describe("flags are unique per key", () => {
  it("two pain notes on one day are one safety flag listing both", () => {
    const day = addDays(THROUGH, -1);
    const d = run(clean({ notes: [{ id: "n1", day, category: "Injury/Pain", text: "Left shoulder pain on bench" }, { id: "n2", day, category: null, text: "Elbow hurts after curls" }] }));
    const pain = d.flags.filter((f) => f.key === `safety:pain:${day}`);
    expect(pain).toHaveLength(1);
    expect(pain[0].evidence.n).toBe(2);
    expect(pain[0].title).toMatch(/shoulder pain.*elbow hurts/i);
    expect(new Set(d.all.map((f) => f.key)).size).toBe(d.all.length);
  });
});

describe("readiness only reads fresh data", () => {
  const nights = (endDay: string, last: number) => Array.from({ length: 20 }, (_, k) => ({ day: addDays(endDay, -(19 - k)), total_sleep_hr: k === 19 ? last : 8 + noise(k, 0.15), sleep_start: null }));
  const rhr = (endDay: string, bump: boolean) => Array.from({ length: 20 }, (_, k) => ({ day: addDays(endDay, -(19 - k)), value: k >= 18 && bump ? 70 : 58 + noise(k, 1) }));
  it("a short night this morning and two high RHR days running make recovery low", async () => {
    const { readiness } = await import("@/lib/coach/readiness");
    const r = readiness(nights(THROUGH, 5), rhr(THROUGH, true), THROUGH, 8);
    expect(r.level).toBe("low");
    expect(r.reasons.length).toBe(3);                                  // short vs usual, 3 h under target, RHR up two days running
  });
  it("the same readings from last week say nothing about today", async () => {
    const { readiness } = await import("@/lib/coach/readiness");
    const old = addDays(THROUGH, -6);
    const r = readiness(nights(old, 5), rhr(old, true), THROUGH, 8);
    expect(r.level).toBe("normal");
    expect(r.reasons).toEqual([]);
  });
  it("two high readings that aren't on consecutive days aren't 'two days running'", async () => {
    const { readiness } = await import("@/lib/coach/readiness");
    const gappy = rhr(THROUGH, true).filter((_, k) => k !== 18);
    expect(readiness(nights(THROUGH, 8), gappy, THROUGH, 8).reasons.filter((x) => /two days running/.test(x))).toEqual([]);
  });
});

describe("sleep debt", () => {
  it("is the target times the nights minus the hours slept: one definition, a long night counts (ADR-052)", () => {
    const hrs = (k: number) => (k % 7 === 0 ? 9 : 7);                 // a 9 h night among 7 h nights, against an 8 h target
    const s = buildCoach(clean({ nights: nightsOf(hrs) })).sleep;
    expect(s.nights7).toBe(7);
    expect(s.debt7Hr).toBe(Math.round((8 * 7 - (s.total7Hr as number)) * 10) / 10);
    expect(s.debt7Hr).toBe(5);                                         // 6 nights 1 h short, one 1 h over: 5, not 6
  });
  it("the week's line is the owner's own sum: 53 h over 7 nights at 8 h is 3.0 h short, not the short nights' 4.5 h", async () => {
    const { sleepLine } = await import("@/lib/coach/context");
    const week = [7, 7.5, 6.5, 9, 8.5, 7, 7.5].map((h, k) => ({ day: `2026-12-0${k + 3}`, total_sleep_hr: h, sleep_start: null }));
    expect(sleepLine(week, 8)).toBe("7.6 h a night over the last 7 nights (53.0 h) vs your 8 h target: 3.0 h short in total (about 26 min a night)");
  });
  it("is null without a sleep target", () => {
    const raw = clean();
    expect(buildCoach({ ...raw, goals: { ...raw.goals, sleep_target_hr: null } }).sleep.debt7Hr).toBeNull();
  });
});

describe("no calorie estimate (ADR-045)", () => {
  it("the coach input carries no maintenance or kcal gap", () => {
    const c = buildCoach(clean({ weights: daily((k) => 158 + (0.5 / 7) * k) }));
    expect("energy" in c).toBe(false);
    expect(JSON.stringify(c)).not.toMatch(/impliedMaintenance|goalGapKcal|dietVsGoalKcal|observedSurplus/);
  });
});

describe("bulk quality: strength vs the bodyweight being added", () => {
  const gaining = daily((k) => 158 + (1 / 7) * k);                      // +1 lb/week
  it("strength rising with the weight is keeping up", () => {
    expect(buildCoach(clean({ weights: gaining })).bulk).toMatchObject({ read: "strength_keeping_up", liftsDown: 0 });
  });
  it("weight rising while every lift is flat is weight ahead of strength", () => {
    const s = sessions((ex) => ({ weight: START[ex] }));
    expect(buildCoach(clean({ ...s, weights: gaining })).bulk.read).toBe("weight_ahead_of_strength");
  });
  it("weight rising while lifts fall is called out", () => {
    const s = sessions((ex, k) => ({ weight: START[ex] - 2.5 * k }));
    expect(buildCoach(clean({ ...s, weights: gaining })).bulk.read).toBe("strength_falling");
  });
  it("no read while not gaining", () => {
    expect(buildCoach(clean({ weights: daily(() => 158) })).bulk.read).toBeNull();
  });
});

describe("RIR calibration (effort) and set fall-off", () => {
  it("a near-failure set followed by MORE reps at the same load says RIR is likely underestimated", () => {
    const e = buildCoach(clean(sessions(() => ({ reps: [6, 7] })))).effort;
    expect(e.gate.ready).toBe(true);
    expect(e.read).toBe("rir_likely_underestimated");
    expect(e.share).toBe(1);
    expect(e.lifts.every((l) => l.avgDropSet1to2 === -1)).toBe(true);       // set 2 had one rep MORE
  });
  it("normal fall-off is consistent, and reports the average rep drop", () => {
    const e = buildCoach(clean(sessions(() => ({ reps: [7, 5] })))).effort;
    expect(e.read).toBe("consistent");
    expect(e.moreRepsNext).toBe(0);
    expect(e.lifts[0].avgDropSet1to2).toBe(2);
  });
  it("only sets logged at 0-1 RIR count as near failure, and a changed load isn't a pair", () => {
    expect(buildCoach(clean(sessions(() => ({ reps: [6, 7], rir: 2 })))).effort.pairs).toBe(0);
    const stepped = sessions(() => ({ reps: [6, 7] }));
    // a second set at a different load: no same-load pair
    const changed = { ...stepped, sets: stepped.sets.map((s) => (s.set_no === 2 ? { ...s, weight: s.weight + 5 } : s)) };
    expect(buildCoach(clean(changed)).effort.pairs).toBe(0);
  });
  it("waits (with counts) before 8 pairs", () => {
    const e = buildCoach(clean({ ...sessions(() => ({ reps: [6, 7] })), sessionNotes: [], sets: sessions(() => ({ reps: [6, 7] })).sets.slice(-6) })).effort;
    expect(e.gate.ready).toBe(false);
    expect(e.read).toBeNull();
  });
});

describe("a check that fails to run is never silent", () => {
  it("a throwing detector is named in data gaps; the others still run", async () => {
    const { safety } = await import("@/lib/coach/detectors/safety");
    const { vi } = await import("vitest");
    const spy = vi.spyOn(safety, "run").mockImplementation(() => { throw new Error("boom"); });
    try {
      const c = buildCoach(clean());
      expect(c.detectors.errors).toEqual([{ detector: "safety", message: "boom" }]);
      expect(c.dataGaps).toContain('The "safety" check failed to run (boom); its flags are missing today');
    } finally { spy.mockRestore(); }
  });
});

describe("v7 GLOBAL STALL's second clause (progressing falls 3 weeks in a row)", () => {
  const weeks = [4, 3, 2, 1].map((n, k) => ({ week_ending: addDays(THROUGH, -7 * (3 - k)), grooved_progressing: n }));
  it("fires the fatigue flag and a deload proposal even with no lift stalled", () => {
    const d = run(clean({ v7Global: { progressing_fell_3_weeks: true, progressing_by_week: weeks } }));
    const f = d.flags.find((x) => x.key === "fatigue")!;
    expect(f.title).toBe("Global stall: grooved lifts progressing fell 3 weeks in a row (4 → 3 → 2 → 1)");
    expect(f.proposal?.kind).toBe("deload");
  });
  it("is silent when v7 says it isn't (or wasn't loaded)", () => {
    expect(keys(clean({ v7Global: { progressing_fell_3_weeks: false, progressing_by_week: weeks } }))).not.toContain("fatigue");
    expect(keys(clean())).not.toContain("fatigue");
  });
});

describe("lift goals: the coach reads pace, flags only when behind a date, changes nothing", () => {
  const goal = (over: Partial<{ exercise: string; target_weight: number; target_reps: number; by_date: string | null }> = {}) =>
    ({ exercise: "Bench", target_weight: 315, target_reps: 5, by_date: addDays(THROUGH, 28), note: null, ...over });
  const pace = (g: ReturnType<typeof goal>, raw: Partial<CoachRaw> = {}) => buildCoach(clean({ liftGoals: [g], ...raw })).goalPace.goals[0];

  it("a far-off goal on a short deadline is behind, with the numbers", () => {
    const p = pace(goal());
    expect(p.pace).toBe("behind");
    expect(p.requiredPerWeek).toBeGreaterThan(p.e1rmPerWeek!);
    expect(p.remainingE1rm).toBeGreaterThan(0);
    expect(p.jumpsToTargetWeight).toBe(Math.ceil((315 - p.topWeight!) / p.incrementLb));
    expect(p.projectedDate! > p.byDate!).toBe(true);
  });
  it("the same goal with time to spare is on track or ahead, and not flagged", () => {
    const p = pace(goal({ by_date: addDays(THROUGH, 200) }));
    expect(["on_track", "ahead"]).toContain(p.pace);
    expect(keys(clean({ liftGoals: [goal({ by_date: addDays(THROUGH, 200) })] }))).not.toContain("goal:Bench");
  });
  it("behind a date: one low insight, pointing at the plan and Settings, nothing else", () => {
    const d = run(clean({ liftGoals: [goal()] }));
    const f = d.flags.find((x) => x.key === "goal:Bench")!;
    expect(f).toMatchObject({ severity: "low", kind: "insight", auto_apply: false });
    // 315 × 5 needs more weight jumps than Bench days left: said plainly, with what's realistic (ADR-047).
    expect(f.title).toMatch(/^Bench 315 × 5 by .+ needs \d+ jumps of [\d.]+ lb; \d+ Bench days left\. Not possible: realistic is [\d.]+ × 5\.$/);
    expect(f.action).toMatch(/Beat the plan's target on Bench.*Settings > Lift goals/);
    expect(f.proposal).toBeUndefined();                                 // never a program, load or set change
    expect(d.proposals).toEqual([]);
    expect(d.autoApplied.map((a) => a.key)).not.toContain("goal:Bench");
  });
  it("a passed date says so and asks for a new one", () => {
    const f = run(clean({ liftGoals: [goal({ by_date: addDays(THROUGH, -3) })] })).flags.find((x) => x.key === "goal:Bench")!;
    expect(f.title).toMatch(/has passed, \d+(\.\d)? lb e1RM to go/);
    expect(f.action).toMatch(/Set a new date in Settings/);
  });
  it("no date, a met goal, or too few sessions are never flagged", () => {
    expect(pace(goal({ by_date: null })).pace).toBe("no_date");
    expect(pace(goal({ target_weight: 135, by_date: addDays(THROUGH, 5) })).pace).toBe("met");
    // A goal the jumps can reach (a far date) waits for 4 sessions before any pace; an impossible one is behind at once (ADR-047).
    const few = pace(goal({ by_date: addDays(THROUGH, 400) }), { ...sessions(), sets: sessions().sets.filter((s) => s.day <= addDays(D1, 8)), sessionNotes: sessions().sessionNotes.filter((s) => s.day <= addDays(D1, 8)) });
    expect(few.pace).toBe("waiting");
    for (const g of [goal({ by_date: null }), goal({ target_weight: 135 })]) expect(keys(clean({ liftGoals: [g] }))).not.toContain("goal:Bench");
  });
  it("a goal on a lift that isn't in the program is read but never flagged", () => {
    const d = run(clean({ liftGoals: [goal({ exercise: "Hip Thrust" })] }));
    expect(d.flags.map((f) => f.key)).not.toContain("goal:Hip Thrust");
  });
  it("it never outranks anything else, and with no goals the clean dataset still says No flags.", () => {
    expect(run(clean()).noFlags).toBe(true);
    const f = run(clean({ liftGoals: [goal()] })).flags.find((x) => x.key === "goal:Bench")!;
    const insight = run(clean({ steps: daily((k) => (k >= DAYS.length - 6 ? 3000 : 8500 + noise(k, 600))), liftGoals: [goal()] }));
    expect(score(insight.flags.find((x) => x.key.startsWith("anomaly"))!)).toBeGreaterThan(score(f));
    expect(score(f)).toBeLessThan(0.1);                                // below every other kind of insight
  });
  it("changes no screen: the dashboard's 'Coach is learning' list is untouched (it already has per-lift goal rows)", () => {
    expect(buildCoach(clean({ liftGoals: [goal()] })).unlocks.map((g) => g.key)).not.toContain("lift_goal_pace");
  });
});

describe("today's call (ADR-046)", () => {
  const today = addDays(THROUGH, 1);
  const row = (o: Partial<CallRow>): CallRow => ({ id: o.key ?? "x", day: today, kind: "flag", key: "k", action: "Do it", number: null, metric: null, direction: null,
    baseline: null, check_on: addDays(today, 7), result: null, before: null, after: null, note: null, evaluated_on: null, ...o });

  it("runs the plan when nothing needs changing, with the next session and what we're waiting on", () => {
    const c = buildCoach(clean());
    expect(c.call.kind).toBe("run_plan");
    expect(c.call.action).toMatch(/^Run the plan: (Anterior|Posterior) on \w{3} \w{3} \d+$/);
    expect(c.call.metric).toBeNull();
    expect(c.calls.current).toEqual(c.call);
    expect(c.calls.last).toBeNull();
    expect(c.calls.record).toEqual({ worked: 0, scored: 0, total: 0 });
    expect(c.calls.writes.insert).toEqual(c.call);
  });

  it("calls the top insight with its metric, baseline and check date", () => {
    const c = buildCoach(sleepCosts());
    expect(c.detectors.flags.some((f) => f.key === "sleep:short")).toBe(true);
    expect(c.call.key).toBe("sleep:short");
    expect(c.call.metric).toBe("sleep_total_hr");
    expect(c.call.direction).toBe("up");
    expect(c.call.baseline).not.toBeNull();
    expect(c.call.check_on).toBe(addDays(today, T.call.checkDays.sleep_total_hr));
  });

  it("keeps a running call's own dates, scores past calls with the shared evaluator and counts only worked/didn't", () => {
    const sleepy = sleepCosts();
    const running = row({ id: "r", key: "sleep:short", day: addDays(today, -3), metric: "sleep_total_hr", direction: "up", baseline: 6, check_on: addDays(today, 4) });
    const worked = row({ id: "w", key: "stall:Bench", day: addDays(today, -20), check_on: addDays(today, -10), result: "worked", before: 200, after: 210, metric: "e1rm:Bench", direction: "up" });
    const early = row({ id: "e", key: "x", day: addDays(today, -15), check_on: addDays(today, -14), result: "too_early", metric: null });
    const c = buildCoach({ ...sleepy, calls: [running, worked, early] });
    expect(c.calls.current.day).toBe(running.day);
    expect(c.calls.current.check_on).toBe(running.check_on);
    expect(c.calls.judged.result).toBe("too_early");
    expect(c.calls.last?.call.key).toBe("x");
    expect(c.calls.last?.judged.result).toBe("unscored");      // no metric: never a win, never a loss
    expect(c.calls.record).toEqual({ worked: 1, scored: 1, total: 3 });
    expect(c.calls.writes.insert).toBeNull();                 // still running: nothing new stored
    expect(c.calls.writes.evaluate.map((e) => e.id)).toEqual(["e"]);
  });

  it("judges a sleep call: worked when the nights after rise, didn't when flat, too early before the check date", () => {
    const up = clean({ nights: nightsOf((k) => (k > DAYS.length - 8 ? 8.1 : 6.5)) });
    const flat = clean({ nights: nightsOf(() => 6.5) });
    const call = row({ key: "sleep:short", day: addDays(THROUGH, -6), check_on: THROUGH, metric: "sleep_total_hr", direction: "up", baseline: 6.5 });
    const j = (raw: CoachRaw) => buildCoach({ ...raw, calls: [call] }).calls.history[0].judged;
    expect(j(up).result).toBe("worked");
    expect(j(up).before).toBe(6.5);
    expect(j(flat).result).toBe("didnt");
    const later = { ...call, check_on: addDays(THROUGH, 3) };
    expect(buildCoach({ ...up, calls: [later] }).calls.history[0].judged.result).toBe("too_early");
  });

  it("a lift call counts only beyond the lift's usual wobble", () => {
    const c = buildCoach(clean());
    const typical = c.lifts.find((l) => l.exercise === "Bench")?.signal.typicalPct;
    expect(typical).not.toBeNull();
    const last = c.lifts.find((l) => l.exercise === "Bench")!.exposures.at(-1)!;
    const call = (base: number) => row({ key: "stall:Bench", day: addDays(last.day, -1), check_on: THROUGH, metric: "e1rm:Bench", direction: "up", baseline: base });
    const judged = (base: number) => buildCoach({ ...clean(), calls: [call(base)] }).calls.history[0].judged.result;
    expect(judged(last.e1rm * 0.999)).toBe("didnt");          // inside the wobble: same, not a win
    expect(judged(last.e1rm * 0.9)).toBe("worked");
  });

  it("replaces a call stored earlier today from less data, once, and never one already scored", () => {
    const stale = row({ id: "t", key: "old", day: today });
    expect(buildCoach({ ...clean(), calls: [stale] }).calls.writes).toMatchObject({ insert: null, replace: { id: "t" } });
    expect(buildCoach({ ...clean(), calls: [{ ...stale, result: "unscored" }] }).calls.writes).toMatchObject({ insert: null, replace: null });
  });

  it("a call without a measure is too early, not unscored, before its check date; a replaced row isn't scored in the same pass", () => {
    const plan = row({ id: "p", key: "run_plan", kind: "run_plan", day: today, check_on: addDays(today, 7) });
    const sleepy = sleepCosts();
    const w = buildCoach({ ...sleepy, calls: [plan] }).calls.writes;
    expect(w.replace?.id).toBe("p");
    expect(w.evaluate).toEqual([]);
    expect(buildCoach({ ...clean(), calls: [plan] }).calls.judged.result).toBe("too_early");
  });

  it("keeps a running call while its flag still fires, even when the flag is held back from today's list", () => {
    const sleepy = sleepCosts();
    const shown = buildCoach(sleepy);
    const running = row({ id: "r", key: "sleep:short", day: addDays(today, -2), metric: "sleep_total_hr", direction: "up", baseline: 6, check_on: addDays(today, 5) });
    const held = buildCoach({ ...sleepy, calls: [running], flagLog: [{ key: "sleep:short", through_date: addDays(THROUGH, -1), severity: "medium", magnitude: 99, shown: true }] });
    expect(shown.detectors.flags.some((f) => f.key === "sleep:short")).toBe(true);
    expect(held.detectors.flags.some((f) => f.key === "sleep:short")).toBe(false);   // held back by rank
    expect(held.call.key).toBe("sleep:short");
    expect(held.calls.current.day).toBe(running.day);
    expect(held.calls.writes.insert).toBeNull();
  });

  it("wins: one line per lift (its newest PR), newest first, so a second lift isn't crowded out", () => {
    const x = (day: string, e1rm: number, w: number, r: number) => ({ day, e1rm, flag: null, restMedian: 3, topWeight: w, repsAtTop: [r], bestSet: { weight: w, reps: r, load: w * r } });
    const lifts = [
      { exercise: "Cable Bicep Supination", exposures: [x("2026-12-01", 12, 10, 6), x("2026-12-04", 12.5, 10, 7), x("2026-12-08", 13.3, 10, 10), x("2026-12-11", 15, 12.5, 9)] },
      { exercise: "Wrist Curl", exposures: [x("2026-12-01", 30, 25, 6), x("2026-12-04", 31, 25, 7), x("2026-12-11", 35, 27.5, 8)] },
    ];
    const w = winsThisWeek({ through: "2026-12-11", lifts: lifts as never, plan: { exercises: [] } as never });
    expect(w).toEqual(["Cable Bicep Supination PR: 12.5 × 9 (Fri)", "Wrist Curl PR: 27.5 × 8 (Fri)"]);
    // A heavier set that moved less is not a PR (ADR-095): 12.5 × 7 = 87.5 against 10 × 10 = 100.
    lifts[0].exposures[3] = x("2026-12-11", 15, 12.5, 7);
    expect(winsThisWeek({ through: "2026-12-11", lifts: lifts as never, plan: { exercises: [] } as never }))
      .toEqual(["Wrist Curl PR: 27.5 × 8 (Fri)", "Cable Bicep Supination PR: 10 × 10 (Tue)"]);
  });
  it("wins this week: PRs, Try met, weight increases earned; at most three", () => {
    const c = buildCoach(clean());
    expect(c.wins.length).toBeGreaterThan(0);
    expect(c.wins.length).toBeLessThanOrEqual(3);
    expect(c.wins.some((w) => / PR: /.test(w))).toBe(true);
  });
});

describe("habits as 14-day tests (ADR-048)", () => {
  // A sleep habit is due the day after the night after its last day: started THROUGH - 14, its 14th day is THROUGH - 1.
  const START = addDays(THROUGH, -14), LAST = addDays(START, 13);
  const habit = (over: Partial<CoachRaw["areas"][number]> = {}) => ({ id: "h1", name: "Lights out 22:30", description: "", kind: "check" as const, unit: null, target: null,
    cadence: "daily" as const, active: true, auto: null, created_at: `${START}T15:00:00Z`, improves: "sleep" as const, test_start: START, test_days: 14, verdict: null, ...over });
  const ticks = (n: number) => eachDay(START, LAST).slice(0, n).map((day) => ({ area_id: "h1", day, value: 1, note: null }));
  const test = (raw: CoachRaw) => buildCoach(raw).habitTests[0];
  // Sleep jumps from ~7.1 h to ~8.1 h the night the test starts: beyond the usual wobble.
  const better = nightsOf((k) => (DAYS[k] >= START ? 8.1 : 7.1) + noise(k, 0.1));
  it("not due before its last day is in; day N of 14", () => {
    const t = test(clean({ areas: [habit({ test_start: addDays(THROUGH, -5) })], checkins: ticks(6) }));
    expect(t.due).toBe(false);
    expect(t.verdict).toBeNull();
    expect(t.dayN).toBe(7);    // today (THROUGH + 1) is day 7
    // A sleep habit whose 14th day is THROUGH waits for the night after it.
    expect(test(clean({ areas: [habit({ test_start: addDays(THROUGH, -13) })], checkins: ticks(12) })).due).toBe(false);
  });
  it("done 12 of 14 and sleep improved beyond the wobble: keep", () => {
    const t = test(clean({ areas: [habit()], checkins: ticks(12), nights: better }));
    expect(t.due).toBe(true);
    expect(t.improved?.result).toBe("worked");
    expect(t.verdict).toBe("keep");
    expect(t.line).toMatch(/^12 of 14 days \(86%\); sleep 7\.1 h → 8\.1 h, beyond the usual wobble\. Keep it\.$/);
  });
  it("done 12 of 14 with no improvement: drop", () => {
    const t = test(clean({ areas: [habit()], checkins: ticks(12) }));
    expect(t.improved?.result).toBe("didnt");
    expect(t.verdict).toBe("drop");
  });
  it("done on under half the days: make it smaller", () => {
    expect(test(clean({ areas: [habit()], checkins: ticks(6), nights: better })).verdict).toBe("smaller");
  });
  it("between 50% and 70%: extend 7 days once, then make it smaller", () => {
    expect(test(clean({ areas: [habit()], checkins: ticks(8), nights: better })).verdict).toBe("extend");
    const ext = habit({ test_start: addDays(THROUGH, -21), test_days: 21 });
    const t = test(clean({ areas: [ext], checkins: eachDay(addDays(THROUGH, -21), addDays(THROUGH, -1)).slice(0, 12).map((day) => ({ area_id: "h1", day, value: 1, note: null })), nights: better }));
    expect(t.extended).toBe(true);
    expect(t.verdict).toBe("smaller");
  });
  it("just do it is judged on completion alone", () => {
    expect(test(clean({ areas: [habit({ improves: "just_do_it" })], checkins: ticks(10) })).verdict).toBe("keep");
    expect(test(clean({ areas: [habit({ improves: null })], checkins: ticks(10) })).improved).toBeNull();
  });
  it("a settled verdict is not due again", () => {
    expect(test(clean({ areas: [habit({ verdict: "keep" })], checkins: ticks(12) })).due).toBe(false);
  });
  it("names the weekday missed most (2+ misses, a clear top)", () => {
    // Tick every day except the two Wednesdays in the window.
    const miss = eachDay(START, LAST).filter((d) => wd(d) !== 3).map((day) => ({ area_id: "h1", day, value: 1, note: null }));
    expect(test(clean({ areas: [habit()], checkins: miss })).missedMost).toBe("Wed");
    expect(test(clean({ areas: [habit()], checkins: ticks(14) })).missedMost).toBeNull();
  });
  it("too few counted days: extend once, then the owner decides", () => {
    // An automatic habit whose data is mostly missing: 6 counted days of 14.
    const auto = habit({ auto: "steps", improves: "just_do_it" });
    const raw = clean({ areas: [auto], steps: daily((k, d) => (d >= addDays(LAST, -5) && d <= LAST ? 9000 : NaN)).filter((x) => !Number.isNaN(x.value)), goals: { ...clean().goals, steps_target: 8000 } });
    const t = test({ ...raw, checkins: [] });
    expect(t.counted).toBeLessThan(10);
    expect(t.verdict).toBe("extend");
  });
  it("gym performance with no program lifts is unscored, never stuck waiting", () => {
    const t = test(clean({ areas: [habit({ improves: "gym" })], checkins: ticks(12), program: [] }));
    expect(t.improved?.result).toBe("unscored");
    expect(t.verdict).toBe("extend");
  });
});

describe("sleep is the call only when it costs something (rung 4, 2026-12-12)", () => {
  const short = nightsOf((k) => (k > DAYS.length - 9 ? 6.0 : 8.1) + noise(k, 0.1));
  it("short sleep while the lifts climb is not the call; the same nights with flat lifts are", () => {
    const climbing = buildCoach(clean({ nights: short }));
    expect(climbing.detectors.all.some((f) => f.key === "sleep:short")).toBe(true);
    expect(climbing.call.key).not.toBe("sleep:short");
    expect(buildCoach(sleepCosts()).call.key).toBe("sleep:short");
  });
  it("costs: a fatigue or resting-HR flag, a sleep pattern, or lifts not clearly working", () => {
    const f = (key: string) => ({ key } as Flag);
    const working = { read: "working", up: 12, down: 2 };
    expect(recoveryCosts({ progress: working, flags: [f("sleep:short")] })).toBe(false);
    expect(recoveryCosts({ progress: { read: null, up: 12, down: 2 }, flags: [] })).toBe(false);
    expect(recoveryCosts({ progress: { read: null, up: 3, down: 3 }, flags: [] })).toBe(true);
    expect(recoveryCosts({ progress: { read: "unclear", up: 5, down: 4 }, flags: [] })).toBe(true);
    expect(recoveryCosts({ progress: working, flags: [f("rhr_high")] })).toBe(true);
    expect(recoveryCosts({ progress: working, flags: [], patterns: [{ key: "sleep_performance", status: "leaning" }] })).toBe(true);
    expect(recoveryCosts({ progress: working, flags: [], patterns: [{ key: "sleep_performance", status: null }, { key: "caffeine_sleep", status: "confirmed" }] })).toBe(false);
    expect(recoveryCosts({ progress: null, flags: [] })).toBe(true);
  });
});

describe("one focus everywhere (ADR-052)", () => {
  const today = addDays(THROUGH, 1);
  const sleepy = () => sleepCosts();
  const shownYesterday = (key: string): FlagLogRow => ({ key, through_date: addDays(THROUGH, -1), severity: "medium", magnitude: 99, shown: true });

  it("a flag held back for display (shown yesterday) is still the call: Today and the note name the same thing", () => {
    const c = buildCoach({ ...sleepy(), flagLog: [shownYesterday("sleep:short")] });
    expect(c.detectors.flags.some((f) => f.key === "sleep:short")).toBe(false);
    expect(c.detectors.all.some((f) => f.key === "sleep:short")).toBe(true);
    expect(c.call.key).toBe("sleep:short");
    expect(c.calls.current.key).toBe("sleep:short");
  });

  it("the coach's focus_key beats the computed call, is marked as the coach's and a rebuild never replaces it", () => {
    const raw = sleepy();
    const key = buildCoach(raw).detectors.all.find((f) => f.key !== "sleep:short" && f.kind !== "reminder")?.key ?? "run_plan";
    const c = buildCoach(raw, { focusKey: key });
    expect(c.call.key).toBe(key);
    expect(c.call.source).toBe("coach");
    // Stored as the coach's: a later rebuild without the key (the ingest schedule) leaves it alone.
    const stored: CallRow = { id: "c", day: today, kind: c.call.kind, key, action: c.call.action, number: null, metric: c.call.metric, direction: c.call.direction,
      baseline: c.call.baseline, check_on: c.call.check_on, result: null, before: null, after: null, note: COACH_FOCUS_NOTE, evaluated_on: null };
    const rebuilt = buildCoach({ ...raw, calls: [stored] });
    expect(rebuilt.calls.writes.replace).toBeNull();
    expect(rebuilt.calls.current.key).toBe(key);
  });

  it("only flags held for display join the pool: never one the owner set aside, a reminder or a chore", () => {
    const f = (key: string, extra: Partial<Flag> = {}) => ({ key, kind: "insight", area: "sleep", severity: "medium", ...extra } as unknown as Flag);
    const pool = callPool([f("a")], [
      { flag: f("b"), reason: `shown ${THROUGH}; not worse` }, { flag: f("c"), reason: "over the 3-flag cap" },
      { flag: f("d", { severity: "safety" }), reason: "you marked this known on 2026-12-01" },
      { flag: f("e"), reason: "you rejected this change on 2026-12-01" }]);
    expect(pool.map((x) => x.key)).toEqual(["a", "b", "c"]);
    expect(focusKeyOk("b", [f("a")], [{ flag: f("b"), reason: `shown ${THROUGH}; not worse` }])).toBe(true);
    expect(focusKeyOk("gap:sleep", [{ ...f("gap:sleep"), kind: "reminder" } as Flag], [])).toBe(false);
    expect(focusKeyOk("run_plan", [], [])).toBe(true);
  });

  it("a new safety call replaces the coach's row; a run-the-plan focus holds until its check date", () => {
    const raw = sleepy();
    const coachRow: CallRow = { id: "c", day: today, kind: "flag", key: "sleep:short", action: "a", number: null, metric: "sleep_total_hr", direction: "up",
      baseline: 7, check_on: addDays(today, 7), result: null, before: null, after: null, note: COACH_FOCUS_NOTE, evaluated_on: null };
    const live = { ...buildCoach(raw).call, kind: "safety" as const, key: "safety:pain:x" };
    expect(callWrites(live, [coachRow], buildCoach(raw).detectors as never).replace?.id).toBe("c");
    const planRow: CallRow = { ...coachRow, id: "p", day: addDays(today, -2), kind: "run_plan", key: "run_plan", metric: null, direction: null, baseline: null, note: COACH_FOCUS_NOTE };
    expect(buildCoach({ ...raw, calls: [planRow] }).call.kind).toBe("run_plan");
  });

  it("run the plan is scored on its check date: planned sessions done and more lifts up than down", () => {
    const c = buildCoach(clean());
    const sessionDays = [...new Set(c.sessions.map((s) => s.day))].sort();
    const from = addDays(THROUGH, -13), check = addDays(THROUGH, -6);
    const row: CallRow = { id: "p", day: from, kind: "run_plan", key: "run_plan", action: "Run the plan", number: null, metric: null, direction: null,
      baseline: null, check_on: check, result: null, before: null, after: null, note: null, evaluated_on: null };
    const j = buildCoach({ ...clean(), calls: [row] }).calls.history[0].judged;
    expect(["worked", "didnt"]).toContain(j.result);
    expect(j.after).toBe(sessionDays.filter((d) => d >= from && d < check).length);
    expect(j.note).toMatch(/^\d+ of \d+ planned sessions; lifts \d+ up, \d+ same, \d+ down\.$/);
    const early = buildCoach({ ...clean(), calls: [{ ...row, check_on: addDays(THROUGH, 3) }] }).calls.history[0].judged;
    expect(early.result).toBe("too_early");
    expect(c.calls.record.total).toBe(0);
  });

  it("a commitment the call depends on shows its running score from data", () => {
    const c = runningCommitments({ metric: "bedtime_min", key: "sleep:late" },
      [{ id: "b", text: "In bed by 00:00", check_on: addDays(today, 5) }, { id: "s", text: "10,000 steps", check_on: addDays(today, 5) }],
      { b: { kind: "bedtime", hit: 2, counted: 3, need: 5, days: 7, line: "Your data says 2 of 3 nights in bed by 00:00 (needs 5)" },
        s: { kind: "steps", hit: 1, counted: 3, need: 7, days: 7, line: "Your data says 1 of 3 days at 10,000+ steps" } }, today);
    expect(c).toEqual([{ id: "b", text: "In bed by 00:00", check_on: addDays(today, 5), line: "2 of 3 nights in bed by 00:00 so far (needs 5 of 7)" }]);
  });

  it("a running commitment with no data yet names the day its first night arrives", () => {
    const c = runningCommitments({ metric: "bedtime_min", key: "sleep:late" }, [{ id: "b", text: "In bed by 00:00", check_on: "2026-12-17" }],
      { b: { kind: "bedtime", hit: 0, counted: 0, need: 5, days: 7, line: "No data yet for nights in bed by 00:00", firstArrives: "2026-12-12" } }, "2026-12-11");
    expect(c[0].line).toBe("No data yet (needs 5 of 7; the first arrives Sat Dec 12)");
  });

  it("a goal verdict from counting jumps says jumps and days left, never a rate", () => {
    const g = { exercise: "Bench", target_weight: 315, target_reps: 5, by_date: addDays(THROUGH, 28), note: null };
    const c = buildCoach(clean({ liftGoals: [g] }));
    const p = c.goalPace.goals[0];
    expect(p.feasible).toBe(false);
    expect(p.basis).toBe("jumps");
    const f = c.detectors.all.find((x) => x.key === "goal:Bench")!;
    expect(f.title).toBe(p.line);
    expect(f.evidence.numbers.map((n) => n.label)).toEqual(["Weight jumps to go", "Bench days left", "Realistic by the date"]);
    expect(JSON.stringify(f.evidence)).not.toMatch(/lb\/week|trend/i);
  });
});

describe("the coach's own focus becomes the call (ADR-052)", () => {
  const today = addDays(THROUGH, 1);
  it("a focus with no flag (bedtime) is stored as the call with its metric, baseline and check date, and holds until then", () => {
    const focus = { action: "In bed by 00:00 through Wed Dec 16", number: "11 of 13 nights after midnight", metric: "bedtime_min", direction: "down" as const };
    const c = buildCoach(clean(), { focus });
    expect(c.call).toMatchObject({ key: "coach:bedtime_min", metric: "bedtime_min", direction: "down", source: "coach", check_on: addDays(today, T.call.checkDays.bedtime_min) });
    // The number is the code's 28-day value, never the coach's own arithmetic (refine Part 5).
    expect(c.call.number).toMatch(c.call.baseline === null ? /11 of 13 nights/ : /^Last 28 days: \d{2}:\d{2}$/);
    expect(c.call.baseline).not.toBeNull();
    expect(c.calls.writes.insert?.source).toBe("coach");
    const stored: CallRow = { id: "f", day: today, kind: "flag", key: c.call.key, action: c.call.action, number: c.call.number, metric: "bedtime_min", direction: "down",
      baseline: c.call.baseline, check_on: c.call.check_on, result: null, before: null, after: null, note: COACH_FOCUS_NOTE, evaluated_on: null };
    // The next mornings (no focus sent, e.g. the ingest schedule) keep it as today's call until its check date.
    const later = buildCoach({ ...clean(), calls: [{ ...stored, day: addDays(today, -2) }] });
    expect(later.calls.current.key).toBe("coach:bedtime_min");
    expect(later.calls.writes.insert).toBeNull();
  });
  it("the submit's focus is validated: a metric the call can't score is refused", async () => {
    const { coachProblem } = await import("@/lib/analysis/submit");
    const base = { headline: "h", note_md: "n", memory_md: "m" };
    expect(coachProblem({ ...base, focus: { action: "Go to bed", metric: "vibes", direction: "down" } }, THROUGH)).toMatch(/^coach.focus.metric must be one of/);
    expect(coachProblem({ ...base, focus: { action: "Go to bed", metric: "bedtime_min", direction: "down" } }, THROUGH)).toBeNull();
  });
});
