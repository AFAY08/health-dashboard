/** Fuzz: the engine never throws, and no detector errors, on messy data (nulls, zeros, gaps, garbage times and notes). */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import type { CoachRaw, SetRow } from "@/lib/coach/types";
import { addDays, eachDay } from "@/lib/time";

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const THROUGH = "2026-12-20", D1 = "2026-11-27";
const program = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Barbell Squat", sets: 2, order: 2, rep_min: null, rep_max: null },
  { day_name: "Posterior", exercise: "SLDL", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
];
describe("engine robustness", () => {
  it("never throws and no detector errors on messy data", () => {
    const bad: string[] = [];
    for (let seed = 1; seed <= 400; seed++) {
      const r = rng(seed), pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
      const days = eachDay(addDays(D1, -10), THROUGH).filter(() => r() > 0.25);
      const sets: SetRow[] = [];
      days.forEach((d, i) => { if (r() < 0.4) return; const type = i % 2 ? "Anterior" : "Posterior"; const id = `s${d}`;
        for (const ex of type === "Anterior" ? ["Bench", "Barbell Squat"] : ["SLDL"]) for (let k = 1; k <= 1 + Math.floor(r() * 4); k++) {
          const w = pick([0, 135, 185, 185.5, 225]), reps = pick([0, 1, 3, 6, 8, 12, 30]), rir = pick([null, 0, 0.5, 1, 2, 5]);
          sets.push({ session_id: id, day: d, day_name: type, exercise: ex, exercise_order: 1, set_no: k, weight: w, reps, rir, is_warmup: r() < 0.1, rest_min: pick([null, 0, 1, 2.5, 6]), e1rm: w * (1 + reps / 30) });
        } });
      const raw: CoachRaw = {
        through: THROUGH, dayOne: D1, schedule: pick([null, "Anterior Mon + Thu, Posterior Tue + Fri", "garbage"]), sets, program: pick([program, [], program.slice(0, 1)]),
        movements: [], stallCards: [], coverage: [], muscles: [],
        weights: days.filter(() => r() > 0.3).map((d) => ({ day: d, value: pick([0, 158, 160.5, 300]) })),
        nights: days.filter(() => r() > 0.3).map((d) => ({ day: d, total_sleep_hr: pick([0, 3, 7.5, 12]), sleep_start: pick([null, `${addDays(d, -1)}T23:10:00-05:00`, `${d}T02:00:00-05:00`, "bad"]) })),
        rhr: days.filter(() => r() > 0.3).map((d) => ({ day: d, value: pick([0, 55, 60, 99]) })),
        steps: days.map((d) => ({ day: d, value: pick([0, 3000, 12000]) })), caffeine: days.filter(() => r() > 0.5).map((d) => ({ day: d, value: pick([0, 100, 400]) })),
        notes: days.filter(() => r() > 0.8).map((d) => ({ day: d, category: pick([null, "Injury/Pain", "Sick"]), text: pick(["", "no pain today", "sharp pain", "numbers", "x".repeat(500)]) })),
        goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: pick([null, 0.2]), weekly_rate_pct: null, sleep_target_hr: pick([null, 8]), bedtime_target: pick([null, "23:00:00", "12:00", "xx"]), steps_target: null },
        liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [],
        sessionNotes: [...new Set(sets.map((s) => s.session_id))].map((id) => ({ session_id: id, day: id.slice(1), day_name: sets.find((s) => s.session_id === id)!.day_name, session_note: pick([null, "pain in knee", "ok"]), duration_min: pick([null, 0, 50, 200]) })),
        nutrition: days.map((d) => ({ day: d, kcal: pick([null, 0, 1500, 2800]), protein: pick([null, 0, 150]), overridden: r() > 0.9, status: pick(["complete", "incomplete", "unknown"]) })),
        metrics: { respiratory_rate: days.map((d) => ({ day: d, value: pick([14, 15, 20]) })) },
        flagLog: [], changes: [], known: [], reviews: [], notices: [],
      };
      try { const c = buildCoach(raw); if (c.detectors.errors.length) bad.push(`seed ${seed}: ${JSON.stringify(c.detectors.errors)}`); }
      catch (e) { bad.push(`seed ${seed} THROW: ${(e as Error).message}`); }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    // 400 full engine builds take ~5 s alone (4.8 s before ADR-086): the default 5 s per-test timeout was a
    // harness limit, not what this test checks, and it tripped under the full parallel run. Same assertions.
  }, 30_000);
});
