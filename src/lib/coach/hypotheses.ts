/**
 * The coach's hypotheses, shown on the day they apply (the owner, 2026-12-11, ADR-074): facts from the data,
 * each with its n, never advice. Tonight names the evening's weekday when it is the latest (or earliest) bedtime
 * of the last 14 nights; a protein habit test shows protein on training days vs rest days.
 */
import { clockOf, type WeekdayBed } from "../tonight";
import { addDays } from "../time";
import { T } from "./detectors/config";
import type { NutritionDay } from "./detectors/types";

const PLURAL: Record<string, string> = { Mon: "Mondays", Tue: "Tuesdays", Wed: "Wednesdays", Thu: "Thursdays", Fri: "Fridays", Sat: "Saturdays", Sun: "Sundays" };
/** A weekday needs this many nights (in the last 14) to be named; at least 3 weekdays must have that many to compare. */
export const WEEKDAY_MIN_NIGHTS = 2;
export const WEEKDAY_MIN_DAYS = 3;
/** Protein: at least this many fully logged days on each side. */
export const PROTEIN_MIN_DAYS = 2;
export const PROTEIN_WINDOW_DAYS = 14;

/** Per weekday of the evening: "Fridays are your latest bedtime (01:05 median, n = 2)", or null when it isn't the latest or earliest. */
export function weekdayBedFacts(rows: WeekdayBed[]): Record<string, string | null> {
  const known = rows.filter((r) => r.now !== null && r.nNow >= WEEKDAY_MIN_NIGHTS) as (WeekdayBed & { now: number })[];
  const out: Record<string, string | null> = Object.fromEntries(rows.map((r) => [r.weekday, null]));
  if (known.length < WEEKDAY_MIN_DAYS) return out;
  const max = Math.max(...known.map((r) => r.now)), min = Math.min(...known.map((r) => r.now));
  const line = (r: WeekdayBed & { now: number }, which: string) =>
    `${PLURAL[r.weekday]} are your ${which} bedtime (${clockOf(r.now)} median, n = ${r.nNow}, last 14 nights)`;
  // A tie isn't a finding.
  const latest = known.filter((r) => r.now === max), earliest = known.filter((r) => r.now === min);
  if (latest.length === 1) out[latest[0].weekday] = line(latest[0], "latest");
  if (earliest.length === 1 && max !== min) out[earliest[0].weekday] = line(earliest[0], "earliest");
  return out;
}

export interface ProteinDayGap {
  training: { avg: number; n: number } | null; rest: { avg: number; n: number } | null;
  /** "Protein on training days: 141 g average (n = 4); rest days: 160 g (n = 3), last 14 days", or what it waits for. */
  line: string;
}

/** Protein on training days vs rest days over the last 14 fully logged days (complete days only; a day with a working set is a training day). */
export function proteinDayGap(nutrition: NutritionDay[], trainingDays: Set<string>, through: string, dayOne: string, target: number | null = null): ProteinDayGap {
  const from = addDays(through, -(PROTEIN_WINDOW_DAYS - 1));
  const days = nutrition.filter((d) => d.day >= from && d.day >= dayOne && d.day <= through && d.protein !== null && d.status === "complete");
  const side = (xs: NutritionDay[]) => (xs.length ? { avg: Math.round(xs.reduce((p, d) => p + (d.protein as number), 0) / xs.length), n: xs.length } : null);
  const training = side(days.filter((d) => trainingDays.has(d.day))), rest = side(days.filter((d) => !trainingDays.has(d.day)));
  if ((training?.n ?? 0) < PROTEIN_MIN_DAYS || (rest?.n ?? 0) < PROTEIN_MIN_DAYS) {
    return { training, rest, line: `Protein on training vs rest days: too early, needs ${PROTEIN_MIN_DAYS} fully logged days of each (have ${training?.n ?? 0} and ${rest?.n ?? 0}, last 14 days)` };
  }
  // Against the diet plan's protein, the side that falls short (a fact, never food advice).
  const short = target ? [["training days", training!.avg], ["rest days", rest!.avg]].filter(([, a]) => (a as number) < target).map(([s, a]) => `${s} ${target - (a as number)} g under`) : [];
  return { training, rest, line: `Protein on training days: ${training!.avg} g average (n = ${training!.n}); rest days: ${rest!.avg} g (n = ${rest!.n}), last 14 days`
    + (target ? `; target ${target} g: ${short.length ? short.join(", ") : "both at or over"}` : "") };
}

export interface FiberFact {
  /** Average logged fiber (g) on fully logged days in the window; null until `minDays` of them. */
  avg: number | null; n: number; reference: number; daysAtReference: number; high: number | null;
  /** "Fiber: 12.2 g a day logged (n = 13 fully logged days, last 14; highest 24.5 g); reference intake 38 g, reached on 0 of 13", or what it waits for. */
  line: string;
}

/**
 * Logged fiber on fully logged days over the last 14 days vs the reference intake (a fact, never food advice;
 * ADR-081). A day the diet app logged as incomplete, or before day one, is left out. Foods without fiber data
 * count as 0 in the diet app, so a low number can be partly a logging gap: the line says so.
 */
export function fiberFact(fiber: { day: string; value: number }[], nutrition: NutritionDay[], through: string, dayOne: string): FiberFact {
  const { referenceG: reference, windowDays, minDays } = T.fiber;
  const from = addDays(through, -(windowDays - 1));
  const complete = new Set(nutrition.filter((d) => d.status === "complete").map((d) => d.day));
  const days = fiber.filter((f) => f.day >= from && f.day >= dayOne && f.day <= through && complete.has(f.day) && Number.isFinite(f.value));
  const n = days.length;
  if (n < minDays) {
    return { avg: null, n, reference, daysAtReference: 0, high: null,
      line: `Fiber: too early, needs ${minDays} fully logged days (have ${n}, last ${windowDays} days)` };
  }
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const avg = r1(days.reduce((p, d) => p + d.value, 0) / n);
  const high = r1(Math.max(...days.map((d) => d.value)));
  const daysAtReference = days.filter((d) => d.value >= reference).length;
  return { avg, n, reference, daysAtReference, high,
    line: `Fiber: ${avg} g a day logged (n = ${n} fully logged days, last ${windowDays}; highest ${high} g); reference intake ${reference} g, reached on ${daysAtReference} of ${n}`
      + (avg < reference ? ". Foods without fiber data count as 0, so part of a low number can be logging" : "") };
}
