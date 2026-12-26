/** Shared helpers for detectors: flag construction, dates, the training schedule. */
import { mean, stdev } from "../../stats";
import { addDays } from "../../time";
import type { DetectorInput, Evidence, Flag, Severity } from "./types";

const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtD = (day: string) => { const d = new Date(`${day}T12:00:00Z`); return `${DAY_NAMES[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
export const r1 = (x: number) => Math.round(x * 10) / 10;
export const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Parse the profile's split ("Anterior Mon + Thu, Posterior Tue + Fri") into weekday -> day type,
 * using only day types that exist in the program file.
 */
export function parseSchedule(text: string | null | undefined, dayTypes: string[]): Map<number, string> {
  const out = new Map<number, string>();
  if (!text) return out;
  for (const part of text.split(/[,;\n]/)) {
    const type = dayTypes.find((d) => part.toLowerCase().includes(d.toLowerCase()));
    if (!type) continue;
    for (const m of part.toLowerCase().matchAll(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/g)) out.set(WEEKDAYS[m[1]], type);
  }
  return out;
}

/** The next date on/after `from` that the schedule assigns to `dayType` (null without a schedule). */
export function nextDateFor(schedule: Map<number, string>, dayType: string, from: string): string | null {
  for (let k = 0; k < 7; k++) { const d = addDays(from, k); if (schedule.get(weekday(d)) === dayType) return d; }
  return null;
}

/**
 * The first scheduled session after today, whatever its day type: the one whose night before is still
 * ahead (the morning run's "next session" is often today's, and the night before it is already over).
 */
export function sessionAfterToday(i: DetectorInput): string {
  if (!i.schedule?.size) return "next session";
  for (let k = 1; k <= 7; k++) {
    const d = addDays(i.today, k), t = i.schedule.get(weekday(d));
    if (t) return `next ${t} session (${fmtD(d)})`;
  }
  return "next session";
}

/** "next Posterior session (Fri Nov 27)" or a plain date. */
export function nextSessionDue(i: DetectorInput, dayType?: string | null): string {
  const t = dayType ?? i.plan.day_name;
  if (!t) return `next session`;
  const d = nextDateFor(i.schedule, t, i.today);
  return d ? `next ${t} session (${fmtD(d)})` : `next ${t} session`;
}

export function flag(i: DetectorInput, f: Omit<Flag, "id" | "expires"> & { expires?: string }): Flag {
  return { ...f, id: `${f.key}@${i.through}`, expires: f.expires ?? addDays(i.today, 7) };
}

export function ev(numbers: Evidence["numbers"], n: number, from: string | null, to: string | null, note?: string): Evidence {
  return { numbers, n, from, to, ...(note ? { note } : {}) };
}

export const lower = (s: Severity): Severity => (s === "low" ? "medium" : s === "medium" ? "high" : s);
/** Values in (from, to] by day. */
export const between = <T extends { day: string }>(xs: T[], from: string, to: string) => xs.filter((x) => x.day > from && x.day <= to);

export function z(x: number, base: number[]): number | null {
  const m = mean(base), s = stdev(base);
  return m === null || !s ? null : (x - m) / s;
}
export { mean, stdev };
