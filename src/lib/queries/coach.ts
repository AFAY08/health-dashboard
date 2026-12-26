import "server-only";
import { waistDue } from "../body";
import { checkinTotal, type CheckinCounts } from "../checkin-count";
import { cache } from "react";
import { buildCoach } from "../coach";
import { cachedLoad } from "../cache";
import { loadCoachRaw, pageAll } from "../coach/load";
import type { Db } from "../db";
import { requireOwner } from "../supabase/server";
import { addDays, localToday } from "../time";
import { isTestDue, testDates } from "../coach/habit-test";
import { targetOffers, type TargetOffer } from "../coach/targets";
import { T } from "../coach/detectors/config";
import { habitOffers, type HabitOffer } from "../coach/habit-offers";
import { sleepContext } from "../coach/context";
import { bedtimeTarget, type BedCommitment } from "../tonight";
import type { Area } from "../coach/types";

/**
 * The coach's raw inputs through yesterday, as the owner sees them. Shared across requests until the
 * next write (ADR-035, `lib/cache.ts`); only for the signed-in owner, anyone else loads their own (RLS: nothing).
 */
export const coachRawCached = cache(async (db: Db) => {
  const through = addDays(localToday(), -1);
  const load = () => loadCoachRaw(db, through);
  return (await requireOwner()).owner ? cachedLoad("coachRaw", through, load) : load();
});

/** The coach engine for the dashboard (same code the analysis API uses). Shared across requests until the next write. */
export const coachContext = cache(async (db: Db) => {
  const through = addDays(localToday(), -1);
  const build = async () => buildCoach(await coachRawCached(db));
  return (await requireOwner()).owner ? cachedLoad("coach", through, build) : build();
});

/** Things waiting for an answer in the Today check-in: coach questions, limiter questions, proposed corrections. */
/** Disagreements stay in the check-in for a week; after that the check simply stands. */
export const REVIEW_OPEN_DAYS = 7;
export const reviewSince = () => addDays(localToday(), -1 - REVIEW_OPEN_DAYS);

/**
 * Per kind, what the morning check-in will show, from small reads (the layout must stay light, Mistakes row 24).
 * Every filter here is the one the check-in's list uses; `test/checkin-count.test.ts` builds both from the same
 * tables and compares them kind by kind. A failed read counts nothing for that kind and logs.
 */
export const checkinBreakdown = cache(async (db: Db): Promise<CheckinCounts> => {
  const today = localToday(), yesterday = addDays(today, -1);
  const [cq, q, c, due, props, reviews, habits, targets, offers, waist] = await Promise.all([
    db.from("coach_questions").select("id", { count: "exact", head: true }).eq("status", "open"),
    db.from("limiter_questions").select("id", { count: "exact", head: true }).eq("status", "open"),
    db.from("data_corrections").select("id", { count: "exact", head: true }).eq("status", "proposed"),
    // Only commitments whose check date has come: running ones can't be finished this morning.
    db.from("coach_commitments").select("id", { count: "exact", head: true }).eq("status", "open").lte("check_on", today),
    db.from("coach_changes").select("id", { count: "exact", head: true }).eq("status", "proposed"),
    db.from("coach_flag_reviews").select("id", { count: "exact", head: true }).eq("status", "open").gte("through_date", reviewSince()).lte("through_date", yesterday),
    // Habit tests whose last day is in and whose verdict isn't settled (ADR-048; the same rule as coach.habitTests[].due).
    db.from("life_areas").select("created_at, test_start, test_days, improves, active, cadence, verdict").eq("active", true).eq("cadence", "daily").is("verdict", null),
    loadTargetOffers(db, yesterday),
    loadHabitOffers(db, null, null),
    loadWaist(db),
  ]);
  const n = (r: { count: number | null; error: { message: string } | null }, what: string) => {
    if (r.error) { console.error(`checkinCount: ${what}`, r.error.message); return 0; }
    return r.count ?? 0;
  };
  if (habits.error) console.error("checkinCount: habit tests", habits.error.message);
  return {
    questions: n(cq, "questions"), limiter: n(q, "limiter questions"), corrections: n(c, "corrections"), due: n(due, "commitments"),
    proposals: n(props, "proposals"), disagreements: n(reviews, "disagreements"),
    habitTests: (habits.data ?? []).filter((h) => isTestDue(h, testDates(h, yesterday).dueOn, yesterday)).length,
    targets: targets.length, offers: offers.length, waist: waist.due ? 1 : 0,
  };
});

/** The nav badge and Coach's "N things waiting": the check-in's items, counted the one way (`checkinTotal`). */
export const checkinCount = cache(async (db: Db) => checkinTotal(await checkinBreakdown(db)));

/**
 * Targets nobody hits (ADR-050) for the badge and the habit offers: the same `targetOffers` the check-in runs on the coach's raw inputs, fed by
 * small reads of the same tables (the layout stays light). Nights excluded by a data flag are left out, as `loadCoachRaw` does.
 * A failed read counts nothing and logs.
 */
export const loadTargetOffers = cache(async (db: Db, through: string): Promise<TargetOffer[]> => {
  // One round of reads (the window's 28 days); days before day one are dropped below.
  const window = addDays(through, -(T.targetReview.days - 1));
  const [d1, goals, reviews, stepsAll, nightsAll, flags] = await Promise.all([
    db.from("app_config").select("value").eq("key", "day_one").maybeSingle(),
    db.from("coach_goals").select("steps_target, sleep_target_hr, bedtime_target").maybeSingle(),
    db.from("coach_target_reviews").select("target, value, choice, decided_on"),
    db.from("metrics_counted").select("day, value").eq("metric", "step_count").gte("day", window).lte("day", through),
    db.from("sleep_sessions").select("day, total_sleep_hr, sleep_start").gte("day", window).lte("day", through),
    pageAll<{ scope: string; day: string | null }>((a, b) => db.from("data_flags").select("id, scope, day").is("cleared_at", null).eq("effect", "exclude").gte("day", window).lte("day", through).order("id").range(a, b)),
  ]);
  // Day one (ADR-045): the coach counts only days since it (`fromDayOne`), so the badge must too, or a target
  // gets counted here from days the check-in never sees (the owner, 2026-12-11: "1 waiting" and nothing in it).
  if (d1.error) console.error("checkinCount: day one", d1.error.message);
  const dayOne = (d1.data?.value as string | undefined) ?? T.dayOne;
  const from = window > dayOne ? window : dayOne;
  const steps = { ...stepsAll, data: (stepsAll.data ?? []).filter((x) => x.day >= from) };
  const nights = { ...nightsAll, data: (nightsAll.data ?? []).filter((x) => x.day >= from) };
  const failed = [goals, reviews, steps, nights, flags].find((r) => r.error);
  if (failed?.error) { console.error("checkinCount: targets", failed.error.message); return []; }
  if (from > through) return [];
  const g = goals.data;
  if (!g) return [];
  const excluded = new Set((flags.data ?? []).filter((f) => f.scope === "sleep" || f.scope === "day").map((f) => f.day));
  const num = (v: unknown) => (v == null ? null : Number(v));
  return targetOffers({
    goals: { steps_target: num(g.steps_target), sleep_target_hr: num(g.sleep_target_hr), bedtime_target: g.bedtime_target ?? null },
    steps: (steps.data ?? []).map((x) => ({ day: x.day, value: Number(x.value) })),
    nights: (nights.data ?? []).filter((n) => !excluded.has(n.day)).map((n) => ({ day: n.day, total_sleep_hr: Number(n.total_sleep_hr), sleep_start: n.sleep_start })),
    through, reviewed: reviews.data ?? [],
  });
});

/**
 * Habit tests offered in the check-in (ADR-055), from a few small reads: the one definition the badge, Today and
 * Start all use, so they agree (the layout badge must not rebuild the coach after every write). The order puts the
 * call's area first; the count doesn't depend on it. A failed read offers nothing and logs (never a guess).
 */
export const loadHabitOffers = cache(async (db: Db, callMetric: string | null, callKey: string | null, max = 2): Promise<HabitOffer[]> => {
  const today = localToday(), through = addDays(today, -1);
  const from14 = addDays(through, -13), from60 = addDays(through, -59);
  // Nothing is offered while a test runs or past the cap: decide that from one read before the rest.
  const areas = await db.from("life_areas").select("name, active, auto, verdict, cadence");
  if (areas.error) { console.error("habit offers", areas.error.message); return []; }
  const all = (areas.data ?? []) as { name: string; active: boolean; auto: string | null; verdict: string | null; cadence: string }[];
  const running = all.filter((a) => a.active && a.cadence === "daily" && a.verdict === null).length;
  if (running > 0 || all.filter((a) => a.active).length >= T.habitTest.maxActive) return [];
  const [reviewing, snoozes, goals, nights, flags, protein, status, commits] = await Promise.all([
    loadTargetOffers(db, through).then((t) => t.map((o) => o.key)),
    db.from("coach_habit_offers").select("key, snoozed_until"),
    db.from("coach_goals").select("bedtime_target, sleep_target_hr, protein_target_g").maybeSingle(),
    db.from("sleep_sessions").select("day, total_sleep_hr, sleep_start").gte("day", from14).lte("day", through),
    pageAll<{ scope: string; day: string | null }>((a, b) => db.from("data_flags").select("id, scope, day").is("cleared_at", null).eq("effect", "exclude").gte("day", from14).lte("day", through).order("id").range(a, b)),
    db.from("daily_metrics").select("day, value").eq("metric", "protein").gte("day", from60).lte("day", through),
    db.from("day_status").select("day, status").eq("status", "incomplete").gte("day", from60).lte("day", through),
    // A running bedtime commitment is the one bedtime target (ADR-067).
    db.from("coach_commitments").select("text, target, status, check_on").eq("status", "open"),
  ]);
  const failed = [snoozes, goals, nights, flags, protein, status].find((r) => r.error);
  if (commits.error) console.error("habit offers: commitments", commits.error.message); // degrade to the Settings target
  if (failed?.error) { console.error("habit offers", failed.error.message); return []; }
  const g = goals.data;
  const num = (v: unknown) => (v == null ? null : Number(v));
  const bed = bedtimeTarget(g?.bedtime_target ?? null, (commits.data ?? []) as BedCommitment[], today)?.time ?? null;
  const excluded = new Set((flags.data ?? []).filter((f) => f.scope === "sleep" || f.scope === "day").map((f) => f.day));
  const sleep = sleepContext((nights.data ?? []).filter((n) => !excluded.has(n.day))
    .map((n) => ({ day: n.day, total_sleep_hr: Number(n.total_sleep_hr), sleep_start: n.sleep_start })), through, num(g?.sleep_target_hr), bed);
  const incomplete = new Set((status.data ?? []).map((s) => s.day));
  return habitOffers({
    today, max, callMetric, callKey, reviewing,
    areas: all.map((a) => ({ name: a.name, active: a.active, auto: a.auto as Area["auto"], verdict: a.verdict as "keep" | "drop" | null })),
    running,
    snoozed: (snoozes.data ?? []).map((x) => ({ key: x.key, until: x.snoozed_until })),
    sleep: { avg14: sleep.avg14, target: sleep.target, nights14: sleep.nights14, bedtimeTarget: bed, bedNights14: sleep.bedNights14, afterTarget14: sleep.afterTarget14 },
    protein: { target: num(g?.protein_target_g), days: (protein.data ?? []).filter((d) => !incomplete.has(d.day) && d.value != null)
      .map((d) => ({ day: d.day, value: Number(d.value) })).sort((a, b) => (a.day < b.day ? -1 : 1)) },
  });
});

/**
 * The weekly waist (ADR-060): this Sunday's ask (due) and every reading, for the check-in, the badge and Data → Body.
 * A failed read asks nothing and logs.
 */
export const loadWaist = cache(async (db: Db): Promise<{ due: string | null; rows: { week_of: string; waist_in: number | null }[] }> => {
  const { data, error } = await db.from("body_measures").select("week_of, waist_in").order("week_of");
  if (error) { console.error("waist", error.message); return { due: null, rows: [] }; }
  const rows = (data ?? []).map((r) => ({ week_of: r.week_of as string, waist_in: r.waist_in === null ? null : Number(r.waist_in) }));
  return { due: waistDue(localToday(), rows), rows };
});
