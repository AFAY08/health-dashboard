/**
 * The coach's raw material for discoveries: the last 28 days joined into one row per day, so the
 * morning run can line up the night before, food, resting HR, steps and the session itself
 * (things the lifter never sees side by side). Pure; tested in test/coach.test.ts.
 */
import { bedtimeMinutes } from "../sleep";
import { addDays, eachDay } from "../time";
import { setExcluded } from "./lifts";
import type { DataFlag, DayValue, Night, SessionNote, SetRow } from "./types";
import type { NutritionDay } from "./detectors/types";

export interface DailyRow {
  day: string;
  /** Day number from day one (1 = day one); null before it (baseline only, low confidence). */
  day_no: number | null;
  /** The night that ended this morning (the night before this day's session). */
  sleep_h: number | null;
  bedtime: string | null;          // HH:MM, local
  rhr: number | null;
  weight_lb: number | null;
  kcal: number | null;
  protein_g: number | null;
  /** false = the food log is incomplete (under 1,800 kcal or marked so): don't read its numbers as intake. */
  food_counted: boolean | null;
  steps: number | null;
  caffeine_mg: number | null;
  session: { day_name: string; duration_min: number | null; working_sets: number; avg_rir: number | null; avg_rest_min: number | null } | null;
}

const hm = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const r1 = (x: number) => Math.round(x * 10) / 10;
const r0 = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x));
const avg = (xs: number[]) => (xs.length ? r1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export function dailyLog(a: {
  through: string; dayOne: string; days?: number;
  nights: Night[]; rhr: DayValue[]; weights: DayValue[]; steps: DayValue[]; caffeine: DayValue[];
  nutrition: NutritionDay[]; sessions: SessionNote[]; sets: SetRow[];
  /** Active data flags: sets flagged 'exclude' are left out, the same as the SQL rollups. */
  flags?: DataFlag[];
}): DailyRow[] {
  const from = addDays(a.through, -((a.days ?? 28) - 1));
  const val = (xs: DayValue[]) => new Map(xs.map((x) => [x.day, Number(x.value)]));
  const rhr = val(a.rhr), weight = val(a.weights), steps = val(a.steps), caf = val(a.caffeine);
  const night = new Map(a.nights.map((n) => [n.day, n]));
  const food = new Map(a.nutrition.map((n) => [n.day, n]));
  const dayOneMs = Date.parse(`${a.dayOne}T12:00:00Z`);
  return eachDay(from, a.through).map((day) => {
    const n = night.get(day), f = food.get(day);
    const s = a.sessions.find((x) => x.day === day);
    const working = s ? a.sets.filter((x) => x.session_id === s.session_id && !x.is_warmup && !setExcluded(a.flags ?? [], x)) : [];
    return {
      day,
      day_no: day >= a.dayOne ? Math.round((Date.parse(`${day}T12:00:00Z`) - dayOneMs) / 86400000) + 1 : null,
      sleep_h: n && Number(n.total_sleep_hr) > 0 ? r1(Number(n.total_sleep_hr)) : null,
      bedtime: n?.sleep_start ? hm(bedtimeMinutes(n.sleep_start)) : null,
      rhr: r0(rhr.get(day)),
      weight_lb: weight.has(day) ? r1(weight.get(day)!) : null,
      kcal: r0(f?.kcal),
      protein_g: r0(f?.protein),
      food_counted: f ? f.status === "complete" : null,
      steps: r0(steps.get(day)),
      caffeine_mg: r0(caf.get(day)),
      session: s ? {
        day_name: s.day_name, duration_min: s.duration_min ?? null, working_sets: working.length,
        avg_rir: avg(working.flatMap((x) => (x.rir === null ? [] : [Number(x.rir)]))),
        avg_rest_min: avg(working.flatMap((x) => (x.rest_min === null ? [] : [Number(x.rest_min)]))),
      } : null,
    };
  });
}
