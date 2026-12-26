/** The replay (refine 2, Part 1) on synthetic data: every morning rebuilds, and the report finds flips, blips and redefinitions. */
import { describe, expect, it } from "vitest";
import type { CoachRaw, DayValue, Night, SetRow } from "@/lib/coach/types";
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

import { replay, rawAsOf, summarize, type ReplayDay } from "@/lib/coach/replay";

const day = (through: string, call: string, flags: string[], daily: ReplayDay["daily"] = {}): ReplayDay => ({ through, call, flags, daily });

describe("the replay", () => {
  it("rebuilds every morning of a clean dataset without errors, a steady call and no redefined numbers", () => {
    const { report } = replay(clean(), addDays(D1, 14), THROUGH);
    expect(report.errors).toEqual([]);
    expect(report.days).toBe(28);
    expect(report.redefined).toEqual([]);
    expect(report.flips.length).toBeLessThanOrEqual(1);
  });
  it("a morning sees only what existed then", () => {
    const r = rawAsOf(clean(), addDays(D1, 10));
    expect(r.sets.every((s) => s.day <= addDays(D1, 10))).toBe(true);
    expect(r.nights.every((n) => n.day <= addDays(D1, 10))).toBe(true);
  });
  it("reports a call flip, a flag that cleared within 3 days, and a past number that changed", () => {
    const rep = summarize([
      day("2026-12-01", "run_plan: Run the plan", [], { "2026-11-30": { sleep_h: 7.5 } }),
      day("2026-12-02", "bedtime: In bed by 00:00", ["sleep_debt"], { "2026-11-30": { sleep_h: 7.5 } }),
      day("2026-12-03", "bedtime: In bed by 00:00", [], { "2026-11-30": { sleep_h: 7.2 } }),
      day("2026-12-04", "bedtime: In bed by 00:00", [], {}),
    ]);
    expect(rep.flips).toEqual([{ through: "2026-12-02", from: "run_plan: Run the plan", to: "bedtime: In bed by 00:00" }]);
    expect(rep.blips).toEqual([{ key: "sleep_debt", from: "2026-12-02", to: "2026-12-02" }]);
    expect(rep.redefined).toEqual([{ day: "2026-11-30", field: "sleep_h", before: 7.5, after: 7.2, seenOn: "2026-12-03" }]);
  });
  it("a flag that holds past 3 days is not a blip", () => {
    const f = ["x"];
    const rep = summarize(["01", "02", "03", "04", "05", "06"].map((d, k) => day(`2026-12-${d}`, "a: b", k >= 1 && k <= 4 ? f : [])));
    expect(rep.blips).toEqual([]);
  });
});
