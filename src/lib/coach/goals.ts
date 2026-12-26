/**
 * Lift goals, read by the coach: where each goal stands, what pace it needs and what pace the lifter
 * has. Pure facts from the lifter's own sessions (invariant 8: nothing here prescribes a load, adds a
 * set or reorders the program; v7 and the program own those). The coach uses it to say "ahead / on
 * track / behind" with numbers and to point the next-session target at the goal.
 */
import { addDays } from "../time";
import { T } from "./detectors/config";
import { smallestIncrement, type LiftSummary } from "./lifts";
import { gate, type Gate, type LiftGoal } from "./types";

export const GOAL_MIN_EXPOSURES = 4;
/** Within this share of the required weekly e1RM gain counts as on track (e1RM is noisy). */
export const ON_TRACK_SHARE = 0.85;
export const AHEAD_SHARE = 1.25;


export type GoalPace = "met" | "ahead" | "on_track" | "behind" | "no_date" | "waiting";

export interface GoalProgress {
  exercise: string;
  target: { weight: number; reps: number; e1rm: number };
  byDate: string | null;
  /** Comparable sessions of this lift since day one (the projection needs 4). */
  sessions: number;
  currentE1rm: number | null; topWeight: number | null;
  remainingE1rm: number | null;
  /** The lift's own e1RM trend, lb per week (null until 4 sessions). */
  e1rmPerWeek: number | null;
  weeksAtCurrentRate: number | null; projectedDate: string | null;
  /** With a date: weeks left, and the weekly e1RM gain that reaches the goal exactly on it. */
  weeksToDate: number | null; requiredPerWeek: number | null;
  /** Whole load increments from the current top weight to the target weight (at the lift's smallest logged increase). */
  incrementLb: number; jumpsToTargetWeight: number | null;
  /**
   * Honest math (ADR-047): days of this lift left on the split through the date (today included), whether
   * the weight jumps fit (v7 adds weight at most once a session), and the realistic weight if they don't.
   */
  sessionsLeft: number | null; feasible: boolean | null; realisticWeight: number | null;
  /** One line for the owner: "Bench 225 × 3 by Dec 31 needs 8 jumps of 5 lb; 7 Bench days left. Realistic: 220 × 3." */
  line: string;
  /** What the pace verdict rests on (ADR-052): "jumps" (weight jumps vs the lift's days left: say jumps and days, never a rate), "trend" (the e1RM trend), or null (no verdict). */
  basis: "jumps" | "trend" | null;
  pace: GoalPace;
}
export interface GoalsSummary { gate: Gate; goals: GoalProgress[] }

const r1 = (x: number) => Math.round(x * 10) / 10;
const epley = (w: number, reps: number) => Math.round(w * (1 + reps / 30) * 10) / 10;

/** Days on the split (weekday → day type) from `from` through `to` whose day type has `exercise`. */
export function liftDaysLeft(split: { schedule: Map<number, string>; program: { day_name: string; exercise: string }[] }, exercise: string, from: string, to: string): number {
  const types = new Set(split.program.filter((p) => p.exercise === exercise).map((p) => p.day_name));
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const t = split.schedule.get(new Date(`${d}T12:00:00Z`).getUTCDay());
    if (t && types.has(t)) n++;
  }
  return n;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

export function goalProgress(goals: LiftGoal[], lifts: Map<string, LiftSummary>, today: string,
  split?: { schedule: Map<number, string>; program: { day_name: string; exercise: string }[] }): GoalsSummary {
  const out = goals.map((g): GoalProgress => {
    const l = lifts.get(g.exercise);
    const comparable = l?.exposures.filter((e) => !e.flag) ?? [];
    const last = l?.lastComparable ?? null;
    const target = { weight: g.target_weight, reps: g.target_reps, e1rm: epley(g.target_weight, g.target_reps) };
    const inc = smallestIncrement(l, g.exercise);
    const remaining = last ? r1(target.e1rm - last.e1rm) : null;
    const rate = comparable.length >= GOAL_MIN_EXPOSURES ? l?.e1rmPerWeek ?? null : null;
    const weeksAt = l?.goal?.weeksAtCurrentRate ?? null;
    const daysToDate = g.by_date ? Math.round((Date.parse(`${g.by_date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86400000) : null;
    const weeksToDate = daysToDate === null ? null : r1(daysToDate / 7);
    const required = remaining !== null && remaining > 0 && weeksToDate !== null && weeksToDate > 0 ? r1(remaining / weeksToDate) : null;
    let pace: GoalPace;   // reassigned below when the jumps don't fit
    if (remaining !== null && remaining <= 0) pace = "met";
    else if (!last || rate === null) pace = "waiting";
    else if (!g.by_date) pace = "no_date";
    else if (weeksToDate === null || weeksToDate <= 0) pace = "behind";           // the date passed
    // "Ahead" needs a trend over 4+ weeks: a short run of good sessions extrapolates into nonsense (ADR-047).
    else if (rate >= required! * AHEAD_SHARE && (l?.trendSpanDays ?? 0) >= T.liftGoal.aheadMinSpanDays) pace = "ahead";
    else if (rate >= required! * AHEAD_SHARE) pace = "on_track";
    else if (rate >= required! * ON_TRACK_SHARE) pace = "on_track";
    else pace = "behind";                                                         // includes flat or falling
    const jumps = last ? Math.max(0, Math.ceil((g.target_weight - last.topWeight) / inc.lb)) : null;
    const left = split && g.by_date && g.by_date >= today && split.schedule.size ? liftDaysLeft(split, g.exercise, today, g.by_date) : null;
    const feasible = jumps === null || left === null ? null : jumps <= left;
    const realistic = feasible === false && last ? last.topWeight + left! * inc.lb : null;
    // Jumps can't beat the clock: a goal whose weight jumps outnumber the sessions left is behind, whatever the trend says.
    if (feasible === false && pace !== "met") pace = "behind";
    const goalTxt = `${g.exercise} ${fmtW(g.target_weight)} × ${g.target_reps}${g.by_date ? ` by ${shortDay(g.by_date)}` : ""}`;
    const line = pace === "met" ? `${goalTxt}: met`
      : !last ? `${goalTxt}: no comparable session yet`
      : jumps === 0 ? `${goalTxt}: at the weight; ${remaining} lb e1RM to go (reps)`
      : left === null ? `${goalTxt}: ${jumps} jump${jumps === 1 ? "" : "s"} of ${fmtW(inc.lb)} lb to go`
      : `${goalTxt} needs ${jumps} jump${jumps === 1 ? "" : "s"} of ${fmtW(inc.lb)} lb; ${left} ${g.exercise} day${left === 1 ? "" : "s"} left.${realistic !== null ? ` Not possible: realistic is ${fmtW(realistic)} × ${g.target_reps}.` : ""}`;
    return {
      exercise: g.exercise, target, byDate: g.by_date, sessions: comparable.length,
      currentE1rm: last ? last.e1rm : null, topWeight: last ? last.topWeight : null, remainingE1rm: remaining,
      e1rmPerWeek: rate, weeksAtCurrentRate: weeksAt, projectedDate: weeksAt === null ? null : addDays(today, Math.round(weeksAt * 7)),
      weeksToDate, requiredPerWeek: required, incrementLb: inc.lb,
      jumpsToTargetWeight: jumps, sessionsLeft: left, feasible, realisticWeight: realistic, line, pace,
      basis: feasible === false && pace !== "met" ? "jumps" : pace === "waiting" || pace === "met" || pace === "no_date" ? null : "trend",
    };
  });
  const ready = out.filter((g) => g.pace !== "waiting").length;
  return { gate: gate("lift_goal_pace", "Lift goal pace", ready, Math.max(1, out.length), "goals with 4+ sessions of the lift"), goals: out };
}

