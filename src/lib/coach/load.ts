import "server-only";
import type { Db } from "../db";
import { addDays } from "../time";
import { sessionMinutes } from "../workout";
import { parseGymState } from "../gym-units";
import type { GlobalSignals, Movement, StallCard } from "../types";
import type { CoverageRow, MuscleRow } from "../types";
import type { CoachRaw, ExerciseNote, NoticeRow, ReviewRow } from "./types";
import type { ChangeRow, FlagLogRow, KnownMark, NutritionDay } from "./detectors/types";
import type { CallRow } from "./call";
import { scanLog } from "./lab";
import type { VolumeChange } from "./probe";

const SET_DAYS = 180, WEIGHT_DAYS = 120, SLEEP_DAYS = 90, NOTE_DAYS = 28, COMMITMENT_DAYS = 90;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** PostgREST returns at most 1,000 rows per request (and drops the rest silently, newest first when ordered ascending). */
const PAGE = 1000;
type Page<T> = { data: T[] | null; error: { message: string } | null };

/** Every row of a query, page by page. `page` must order by a unique key so pages don't overlap or skip. */
export async function pageAll<T>(page: (from: number, to: number) => PromiseLike<Page<T>>, maxPages = 50): Promise<Page<T>> {
  const out: T[] = [];
  for (let p = 0; p < maxPages; p++) {
    const r = await page(p * PAGE, p * PAGE + PAGE - 1);
    if (r.error) return { data: null, error: r.error };
    out.push(...(r.data ?? []));
    if ((r.data?.length ?? 0) < PAGE) break;
  }
  return { data: out, error: null };
}

/**
 * A failed query must stop the coach input when the coach is about to write something (the analysis
 * API, `strict`): an empty list read as "no data" is a wrong answer, not a missing one. The dashboard
 * is not strict: its signed-in user can't read every table (e.g. app_config), and a page that renders
 * with a missing piece beats a page that can't load. Failures are logged either way.
 */
export function failOnError(results: Record<string, { error: { message: string } | null }>, strict = true) {
  for (const [name, r] of Object.entries(results)) {
    if (!r.error) continue;
    if (strict) throw new Error(`coach input: ${name}: ${r.error.message}`);
    console.error(`coach input: ${name}: ${r.error.message}`);
  }
}

export interface LoadOptions { strict?: boolean }
/**
 * Everything the coach engine needs, in one parallel round trip. Works with the user
 * client (dashboard, RLS) and the admin client (analysis API). `through` = last complete day.
 */
export async function loadCoachRaw(db: Db, through: string, { strict = false }: LoadOptions = {}): Promise<CoachRaw> {
  const since = (n: number) => addDays(through, -n);
  const counted = (metric: string, days: number) =>
    db.from("metrics_counted").select("day, value").eq("metric", metric).gt("day", since(days)).lte("day", through).order("day");
  // Both groups of reads go out at once (they don't depend on each other): one database round trip, not two.
  const first = Promise.all([loadDetectorExtras(db, through, strict), loadCountedSeries(db, through, 70, strict),
    pageAll<{ session_id: string; exercise: string; reason: string | null }>((a, b) =>
      db.from("workout_skips").select("session_id, exercise, reason").order("session_id").order("exercise").range(a, b))]);
  const second = Promise.all([
    pageAll((a, b) => db.from("workout_set_metrics").select("session_id, day, day_name, exercise, exercise_order, set_no, weight, reps, rir, is_warmup, rest_min, e1rm, session_started, gym, logged_weight, gym_role")
      .gt("day", since(SET_DAYS)).lte("day", through).order("day").order("session_id").order("exercise_order").order("set_no").range(a, b)),
    db.rpc("v7_program_as_of", { p_as_of: null }),
    db.rpc("v7_movement_status", { p_as_of: null }),
    db.rpc("v7_stall_cards", { p_as_of: null }),
    counted("weight_body_mass", WEIGHT_DAYS),
    // Through today: the phone's morning file for today carries the night just slept (wake day = today).
    db.from("sleep_sessions").select("day, total_sleep_hr, sleep_start").gt("day", since(SLEEP_DAYS)).lte("day", addDays(through, 1)).order("day"),
    counted("resting_heart_rate", SLEEP_DAYS),
    counted("step_count", SLEEP_DAYS),
    counted("caffeine", SLEEP_DAYS),
    db.from("journal_entries").select("id, day, category, text, minutes, distance_mi").is("deleted_at", null).gt("day", since(NOTE_DAYS)).lte("day", through),
    db.from("coach_goals").select("*").maybeSingle(),
    db.from("lift_goals").select("exercise, target_weight, target_reps, by_date, note"),
    db.from("coach_commitments").select("id, created_on, domain, text, target, check_on, status, status_source, outcome, area_id, lifter_reason")
      .or(`status.eq.open,created_on.gt.${since(COMMITMENT_DAYS)}`).order("created_on"),
    db.from("life_areas").select("id, name, description, kind, unit, target, cadence, active, auto, created_at, improves, test_start, test_days, verdict, verdict_on").order("sort").order("name"),
    db.from("area_checkins").select("area_id, day, value, note").gt("day", since(NOTE_DAYS)).lte("day", through),
    // Active flags never expire on their own (a reorder adds one per lift): paged past the 1,000-row cap.
    pageAll((a, b) => db.from("data_flags").select("id, scope, session_id, exercise, set_no, is_warmup, day, metric, kind, effect, note, source, created_at").is("cleared_at", null).order("id").range(a, b)),
    db.from("coach_actions").select("id, action, payload, target_id, reason, created_at, undone_at").gt("created_at", `${since(30)}T00:00:00Z`).order("created_at", { ascending: false }),
    db.from("data_corrections").select("id, session_id, exercise, set_no, is_warmup, field, old_value, new_value, reason, status, created_at").eq("status", "proposed"),
    pageAll((a, b) => db.from("workout_sessions").select("session_id, day, day_name, session_note, started_at, duration_min, exercise_sequence").gt("day", since(SET_DAYS)).lte("day", through)
      .order("day").order("session_id").range(a, b)),
    db.from("coach_questions").select("id, asked_on, domain, question, why, status, answer, answered_at")
      .or(`status.eq.open,answered_at.gt.${since(30)}T00:00:00Z`).order("asked_at"),
    db.from("coach_target_reviews").select("target, value, choice, decided_on"),
  ]);
  const [[extra, metrics, skips], [sets, program, movements, stalls, weights, nights, rhr, steps, caffeine, notes, goals, liftGoals, commitments, areas, checkins, flags, actions, corrections, sessionNotes, questions, targetReviews]] =
    await Promise.all([first, second]);
  failOnError({ skips }, strict);
  const skipsBy = new Map<string, { exercise: string; reason: string | null }[]>();
  for (const k of (skips.data ?? []) as { session_id: string; exercise: string; reason: string | null }[]) {
    skipsBy.set(k.session_id, [...(skipsBy.get(k.session_id) ?? []), { exercise: k.exercise, reason: k.reason }]);
  }
  failOnError({ sets, program, movements, stalls, weights, nights, rhr, steps, caffeine, notes, goals, liftGoals, commitments, areas, checkins, flags, actions, corrections, sessionNotes, questions, targetReviews }, strict);
  const activeFlags = (flags.data ?? []) as CoachRaw["flags"];
  // Nights flagged 'exclude' (sleep or whole day) are left out, like metrics_counted does for metrics.
  const nightExcluded = (day: string) => activeFlags.some((f) => f.effect === "exclude" && f.day === day && (f.scope === "sleep" || f.scope === "day"));
  const dv = (r: { data: { day: string; value: unknown }[] | null }) => (r.data ?? []).map((x) => ({ day: x.day, value: Number(x.value) }));
  const g = goals.data;
  const allNights = (nights.data ?? []).filter((n) => !nightExcluded(n.day) && n.total_sleep_hr !== null && n.total_sleep_hr !== undefined)
    .map((n) => ({ day: n.day, total_sleep_hr: Number(n.total_sleep_hr), sleep_start: n.sleep_start }));
  return {
    through,
    sets: (sets.data ?? []).map((s) => ({ ...s, weight: Number(s.weight), e1rm: Number(s.e1rm), rest_min: num(s.rest_min), logged_weight: num(s.logged_weight) })) as CoachRaw["sets"],
    program: ((program.data ?? []) as { day_name: string; exercise: string; ex_order: number; sets: number; rep_min: number | null; rep_max: number | null }[])
      .sort((a, b) => (a.day_name === b.day_name ? a.ex_order - b.ex_order : a.day_name < b.day_name ? -1 : 1))
      .map((p) => ({ day_name: p.day_name, exercise: p.exercise, sets: p.sets, order: p.ex_order, rep_min: p.rep_min, rep_max: p.rep_max })),
    movements: ((movements.data ?? []) as Movement[]).filter((m) => m.in_program),
    stallCards: (stalls.data ?? []) as StallCard[],
    weights: dv(weights), rhr: dv(rhr), steps: dv(steps), caffeine: dv(caffeine),
    // A night with no total isn't a 0-hour night (missing is null, never 0): it would read as low recovery,
    // sleep debt and a missed sleep commitment. It is left out like an excluded night.
    nights: allNights.filter((n) => n.day <= through),
    // Kept apart so every window still ends at `through`; used where the night before today matters
    // (a bedtime or sleep commitment, the last-night line, recovery for today's session).
    nightToday: allNights.find((n) => n.day > through) ?? null,
    notes: notes.data ?? [],
    goals: {
      goal: g?.goal ?? "lean_bulk", focus: g?.focus ?? "", weekly_gain_lb: num(g?.weekly_gain_lb), weekly_rate_pct: num(g?.weekly_rate_pct),
      sleep_target_hr: num(g?.sleep_target_hr), bedtime_target: g?.bedtime_target ?? null, steps_target: num(g?.steps_target),
      diet: { kcal: num(g?.kcal_target), protein_g: num(g?.protein_target_g), carbs_g: num(g?.carbs_target_g), fat_g: num(g?.fat_target_g),
        water_min_oz: num(g?.water_min_oz), water_max_oz: num(g?.water_max_oz) },
    },
    liftGoals: (liftGoals.data ?? []).map((l) => ({ ...l, target_weight: Number(l.target_weight) })),
    commitments: (commitments.data ?? []) as CoachRaw["commitments"],
    areas: (areas.data ?? []).map((a) => ({ ...a, target: num(a.target) })) as CoachRaw["areas"],
    checkins: (checkins.data ?? []).map((c) => ({ ...c, value: Number(c.value) })),
    flags: activeFlags,
    actions: (actions.data ?? []) as CoachRaw["actions"],
    questions: (questions.data ?? []) as CoachRaw["questions"],
    corrections: (corrections.data ?? []).map((c) => ({ ...c, old_value: num(c.old_value), new_value: Number(c.new_value) })) as CoachRaw["corrections"],
    sessionNotes: (sessionNotes.data ?? []).map((s) => ({ ...s, duration_min: sessionMinutes(s.duration_min), skipped: skipsBy.get(s.session_id) ?? [] })) as CoachRaw["sessionNotes"],
    targetReviews: (targetReviews.data ?? []) as CoachRaw["targetReviews"],
    ...extra, metrics,
  };
}

/**
 * Every counted metric for the last `days` days, grouped by metric (paged: PostgREST caps rows per request).
 * Pages go out four at a time (2,626 rows live on 2026-12-11 were three requests one after another, each a
 * round trip to the database before the coach could build); a short page ends it. Ordered by day and metric,
 * so pages never overlap.
 */
async function loadCountedSeries(db: Db, through: string, days: number, strict: boolean): Promise<Record<string, { day: string; value: number }[]>> {
  const out: Record<string, { day: string; value: number }[]> = {};
  const page = 1000, batch = 4;
  const read = (from: number) => db.from("metrics_counted").select("day, metric, value").gt("day", addDays(through, -days)).lte("day", through)
    .order("day").order("metric").range(from, from + page - 1);
  for (let start = 0; start < 20000; start += page * batch) {
    const results = await Promise.all(Array.from({ length: batch }, (_, i) => read(start + i * page)));
    let done = false;
    for (const { data, error } of results) {
      if (error) { failOnError({ "counted series": { error } }, strict); return out; }
      for (const r of data ?? []) (out[r.metric] ??= []).push({ day: r.day, value: Number(r.value) });
      if ((data?.length ?? 0) < page) { done = true; break; }
    }
    if (done) break;
  }
  return out;
}

async function loadDetectorExtras(db: Db, through: string, strict: boolean) {
  const since = (n: number) => addDays(through, -n);
  const [cfg, schedule, coverage, muscles, food, status, flagLog, changes, reviews, notices, exNotes, known, v7global, calls, tryOutputs, shown, vchanges, gym] = await Promise.all([
    db.from("app_config").select("value").eq("key", "day_one").maybeSingle(),
    db.from("profile").select("value").eq("key", "schedule").maybeSingle(),
    db.rpc("v7_coverage", { p_as_of: null }),
    db.rpc("v7_muscles", { p_as_of: null }),
    db.from("daily_metrics").select("day, metric, value").in("metric", ["dietary_energy", "protein"]).gt("day", since(60)).lte("day", through),
    db.from("day_status").select("day, status, overridden").gt("day", since(60)).lte("day", through),
    pageAll((a, b) => db.from("coach_flag_log").select("key, through_date, severity, magnitude, shown").gt("through_date", since(120)).lte("through_date", through)
      .order("through_date").order("id").range(a, b)),
    pageAll((a, b) => db.from("coach_changes").select("id, key, kind, size, title, detail, metric, direction, baseline, status, created_on, decided_at, applied_on, evaluation, evaluated_on")
      .order("created_on").order("id").range(a, b)),
    db.from("coach_flag_reviews").select("id, through_date, flag_key, detector, severity, verdict, reason, status, decided_at, flag")
      .gt("through_date", since(60)).lte("through_date", through).order("through_date", { ascending: false }),
    db.from("coach_notices").select("id, through_date, title, area, severity, confidence, evidence, refs, action, due, feedback")
      .gt("through_date", since(30)).lte("through_date", through).order("through_date", { ascending: false }),
    db.from("exercise_catalog").select("name, how_i_do_it, how_updated_at").not("how_i_do_it", "is", null),
    db.from("coach_flag_known").select("flag_key, title, detector, magnitude, evidence_to, marked_at").order("marked_at", { ascending: false }),
    db.rpc("v7_global", { p_as_of: null }),
    db.from("coach_calls").select("id, day, kind, key, action, number, metric, direction, baseline, check_on, result, before, after, note, evaluated_on")
      .gt("day", since(120)).order("day", { ascending: false }).limit(200),
    // Stored Try numbers, newest first: "Try met" wins on Today (ADR-046), and the coach-vs-engine tally (ADR-075).
    db.from("analyses").select("through_date, output").gt("through_date", since(120)).lte("through_date", through)
      .order("through_date", { ascending: false }).order("created_at", { ascending: false }).limit(150),
    // The Try each finished session showed (saved at Submit, ADR-054): your picks vs the Try (refine 2, Part 1).
    db.from("workout_sessions").select("session_id, tries_shown").not("tries_shown", "is", null).gt("day", since(180)).lte("day", through),
    // Probes and MRV cuts (ADR-080): an extra, a failed read leaves the autopilot idle (logged).
    db.from("volume_changes").select("id, kind, muscle, day_name, exercise, started_on, sets_before, sets_after, status, outcome, ended_on")
      .order("started_on", { ascending: false }).limit(50),
    // The gym toggle, each lift's checkbox and ratio (ADR-096): the sets above are already in the toggle's gym.
    db.rpc("gym_state"),
  ]);
  failOnError({ cfg, schedule, coverage, muscles, food, status, flagLog, changes, reviews, notices, exNotes, known, v7global, calls, tryOutputs, gym }, strict);
  // Picks vs Try is an extra: a failed read leaves it empty (logged), never fails the coach.
  if (shown.error) console.error("coach input: tries_shown", shown.error.message);
  if (vchanges.error) console.error("coach input: volume_changes", vchanges.error.message);
  const byDay = new Map<string, NutritionDay>();
  for (const s of status.data ?? []) byDay.set(s.day, { day: s.day, kcal: null, protein: null, overridden: !!s.overridden, status: s.status });
  for (const f of food.data ?? []) {
    const d = byDay.get(f.day) ?? { day: f.day, kcal: null, protein: null, overridden: false, status: "unknown" };
    if (f.metric === "dietary_energy") d.kcal = Number(f.value); else d.protein = Number(f.value);
    byDay.set(f.day, d);
  }
  return {
    dayOne: (cfg.data?.value as string | undefined) ?? undefined,
    schedule: (schedule.data?.value as string | undefined) ?? null,
    v7Global: (v7global.data ?? null) as GlobalSignals | null,
    coverage: (coverage.data ?? []) as CoverageRow[],
    muscles: (muscles.data ?? []) as MuscleRow[],
    nutrition: [...byDay.values()].filter((d) => d.kcal !== null || d.protein !== null).sort((a, b) => (a.day < b.day ? -1 : 1)),
    flagLog: ((flagLog.data ?? []) as FlagLogRow[]).map((r) => ({ ...r, magnitude: r.magnitude === null ? null : Number(r.magnitude) })),
    changes: ((changes.data ?? []) as ChangeRow[]).map((c) => ({ ...c, baseline: c.baseline === null ? null : Number(c.baseline) })),
    reviews: (reviews.data ?? []) as ReviewRow[],
    notices: (notices.data ?? []) as NoticeRow[],
    exerciseNotes: (exNotes.data ?? []) as ExerciseNote[],
    tryOutputs: ((tryOutputs.data ?? []) as { output: unknown }[]).map((r) => r.output),
    // The scans stored with past coach runs (ADR-083), for the lab notebook.
    scanLog: scanLog((tryOutputs.data ?? []) as { through_date: string; output: unknown }[], through),
    triesShown: (shown.error ? [] : shown.data ?? []) as { session_id: string; tries_shown: unknown }[],
    volumeChanges: (vchanges.error ? [] : vchanges.data ?? []) as VolumeChange[],
    calls: ((calls.data ?? []) as CallRow[]).map((c) => ({ ...c, baseline: num(c.baseline), before: num(c.before), after: num(c.after) })),
    gym: parseGymState(gym.data),
    known: ((known.data ?? []) as KnownMark[]).map((k) => ({ ...k, magnitude: k.magnitude === null ? null : Number(k.magnitude) })),
  };
}
