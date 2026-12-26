import "server-only";
import { pageAll } from "../coach/load";
import type { Db } from "../db";
import { sessionMinutes } from "../workout";
import { OVERVIEW_METRICS } from "../metrics";
import { addDays } from "../time";
import type { DataFlag } from "../coach/types";
import type { DayStatus, ExerciseSummary } from "../types";

/** Sparklines show 14 days; deltas compare against the 28 days before. */
export const SPARK_DAYS = 14;
export const BASELINE_DAYS = 28;

/** Everything shown for one day (Overview and /day/[date]), in one parallel round trip. */
export async function loadDay(db: Db, day: string) {
  const from28 = addDays(day, -BASELINE_DAYS), from14 = addDays(day, -(SPARK_DAYS - 1));
  const [st, metrics, counted, sleep, sleepBase, sessions, exercises, notes, flags, skips, swaps] = await Promise.all([
    db.from("day_status").select("*").eq("day", day).maybeSingle(),
    db.from("daily_metrics").select("day, metric, value, unit, is_outlier").in("metric", OVERVIEW_METRICS).gte("day", from14).lte("day", day),
    db.from("metrics_counted").select("day, metric, value").in("metric", OVERVIEW_METRICS).gte("day", from28).lte("day", day),
    db.from("sleep_sessions").select("*").eq("day", day).maybeSingle(),
    db.from("sleep_sessions").select("total_sleep_hr").gte("day", from28).lt("day", day),
    db.from("workout_sessions").select("session_id, day_name, session_note, start_time, duration_min, gym").eq("day", day),
    db.from("exercise_session_summary").select("*").eq("day", day).order("exercise_order"),
    db.from("journal_entries").select("id, category, text, minutes, distance_mi").eq("day", day).is("deleted_at", null),
    // Active flags are few; filter to this day (by date or by its sessions) below.
    pageAll((a, b) => db.from("data_flags").select("id, scope, session_id, exercise, set_no, is_warmup, day, metric, kind, effect, note, source, created_at").is("cleared_at", null).order("id").range(a, b)),
    db.from("workout_skips").select("session_id, exercise, reason, workout_sessions!inner(day)").eq("workout_sessions.day", day),
    // Sets done in place of a swapped exercise (ADR-063).
    db.from("workout_swap_sets").select("session_id, original, substitute, set_no, weight, reps, rir, workout_sessions!inner(day)").eq("workout_sessions.day", day).order("set_no"),
  ]);
  if (swaps.error) console.error("day: swap sets", swaps.error.message);
  const sessionIds = new Set((sessions.data ?? []).map((s) => s.session_id as string));
  return {
    day,
    status: (st.data?.status as DayStatus | undefined) ?? "no_data",
    overridden: !!st.data?.overridden,
    hasStatus: !!st.data,
    metrics: (metrics.data ?? []) as { day: string; metric: string; value: number; unit: string | null; is_outlier: boolean }[],
    counted: (counted.data ?? []) as { day: string; metric: string; value: number }[],
    sleep: sleep.data,
    sleepBase: (sleepBase.data ?? []).map((x) => Number(x.total_sleep_hr)),
    sessions: (sessions.data ?? []).map((s) => ({ ...s, duration_min: sessionMinutes(s.duration_min) })) as { session_id: string; day_name: string; session_note: string | null; start_time: string | null; duration_min: number | null; gym?: string | null }[],
    exercises: (exercises.data ?? []) as ExerciseSummary[],
    skipped: ((skips.data ?? []) as { session_id: string; exercise: string; reason: string | null }[]).map(({ session_id, exercise, reason }) => ({ session_id, exercise, reason })),
    swaps: ((swaps.data ?? []) as { session_id: string; original: string; substitute: string; set_no: number; weight: number; reps: number; rir: number | null }[])
      .map(({ session_id, original, substitute, set_no, weight, reps, rir }) => ({ session_id, original, substitute, set_no, weight: Number(weight), reps, rir: rir === null ? null : Number(rir) })),
    notes: (notes.data ?? []) as { id: string; category: string | null; text: string; minutes: number | null; distance_mi: number | null }[],
    flags: ((flags.data ?? []) as DataFlag[]).filter((f) => f.day === day || (f.session_id && sessionIds.has(f.session_id))),
  };
}
export type DayData = Awaited<ReturnType<typeof loadDay>>;

/** The 7 days ending at `day`: how complete the tracking was. Used by the Overview "This week" card. */
export async function loadWeek(db: Db, day: string) {
  const from = addDays(day, -6);
  const [statuses, nights, sessions] = await Promise.all([
    db.from("day_status").select("day, status").gte("day", from).lte("day", day),
    db.from("sleep_sessions").select("day").gte("day", from).lte("day", day),
    db.from("workout_sessions").select("day").gte("day", from).lte("day", day),
  ]);
  return {
    days: 7,
    foodLogged: (statuses.data ?? []).filter((s) => s.status === "complete").length,
    nightsRecorded: (nights.data ?? []).length,
    // Days with a workout, as This week and the run-the-plan call count them (two sessions on one day are one).
    workouts: new Set((sessions.data ?? []).map((s) => s.day)).size,
  };
}
export type WeekData = Awaited<ReturnType<typeof loadWeek>>;
