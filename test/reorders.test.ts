/** One-off session orders as coach context (ADR-027). All data synthetic. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { ORDER_FLAG_NOTE } from "@/lib/coach/reorders";
import type { CoachRaw, DataFlag, SetRow } from "@/lib/coach/types";

const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Barbell Squat", sets: 2, order: 2, rep_min: 3, rep_max: 8 },
];
const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
const set = (sid: string, day: string, exercise: string, w: number, reps: number[]): SetRow[] => reps.map((r, i) => ({
  session_id: sid, day, day_name: "Anterior", exercise, exercise_order: 1, set_no: i + 1, weight: w, reps: r, rir: 1, is_warmup: false, rest_min: 3,
  e1rm: Math.round(w * (1 + (r + 1) / 30) * 10) / 10 }));
const flag = (sid: string, exercise: string): DataFlag => ({ id: `f-${sid}-${exercise}`, scope: "exercise", session_id: sid, exercise, set_no: null, is_warmup: null,
  day: null, metric: null, kind: "other", effect: "not_comparable", note: ORDER_FLAG_NOTE, source: "lifter", created_at: "2026-12-10T12:00:00Z" } as DataFlag);

describe("reorders", () => {
  it("the flag note matches the SQL that writes it", () => {
    const sql = readFileSync("supabase/migrations/20261130000001_session_order_and_credit_carry.sql", "utf8");
    expect(sql).toContain(`'${ORDER_FLAG_NOTE}'`);
  });
  it("summarizes moved lifts against their last normal session, and how often each moved", () => {
    const sets = [
      ...set("a", "2026-12-01", "Bench", 185, [6, 5]), ...set("a", "2026-12-01", "Barbell Squat", 235, [5, 5]),
      ...set("b", "2026-12-04", "Bench", 185, [5, 4]), ...set("b", "2026-12-04", "Barbell Squat", 235, [6, 6]),
      ...set("c", "2026-12-08", "Bench", 185, [7, 6]), ...set("c", "2026-12-08", "Barbell Squat", 235, [6, 5]),
    ];
    const sessionNotes = [
      { session_id: "a", day: "2026-12-01", day_name: "Anterior", session_note: null },
      { session_id: "b", day: "2026-12-04", day_name: "Anterior", session_note: null, exercise_sequence: ["Barbell Squat", "Bench"] },
      { session_id: "c", day: "2026-12-08", day_name: "Anterior", session_note: null },
    ];
    const raw: CoachRaw = { through: "2026-12-10", dayOne: "2000-01-01", sets, program, movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
      notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [flag("b", "Barbell Squat"), flag("b", "Bench")], actions: [], corrections: [], sessionNotes };
    const r = buildCoach(raw).reorders;
    expect(r.sessions).toHaveLength(1);
    const squat = r.sessions[0].moved.find((m) => m.exercise === "Barbell Squat")!;
    expect(squat).toMatchObject({ programPosition: 2, donePosition: 1, lastNormalE1rm: 235 * (1 + 6 / 30) });
    expect(squat.changePct).toBeGreaterThan(0);
    expect(r.byLift).toEqual([{ exercise: "Barbell Squat", times: 1, lastDay: "2026-12-04" }, { exercise: "Bench", times: 1, lastDay: "2026-12-04" }]);
    // The moved session never becomes the basis for the next Try numbers, and "Last" showing it still shows them.
    const c = buildCoach({ ...raw, through: "2026-12-05", sets: sets.filter((x) => x.session_id !== "c"), sessionNotes: sessionNotes.slice(0, 2) });
    const bench = c.suggestions.items.find((x) => x.exercise === "Bench")!;
    expect(bench.basis_session_id).toBe("a");
    expect(bench.also_after).toEqual(["b"]);
  });
  it("nothing reordered: empty", () => {
    const raw = { through: "2026-12-10", dayOne: "2000-01-01", sets: [], program, movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
      notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [] } as CoachRaw;
    expect(buildCoach(raw).reorders).toEqual({ sessions: [], byLift: [] });
  });
});
