/**
 * Weight and waist (refine 2, Part 4, ADR-060). The waist is asked once a week in Sunday's check-in; the read
 * compares it with the weight trend over the same weeks. Facts only, no body-fat estimate, no calories.
 */
import { addDays } from "./time";

/** The Sunday a day's week starts on. */
export function weekOf(day: string): string {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -dow);
}

/** Due on a Sunday with no row for it yet (a skipped week has a row with null). Only Sundays: a missed week never piles up. */
export function waistDue(today: string, rows: { week_of: string }[]): string | null {
  if (weekOf(today) !== today) return null;
  return rows.some((r) => r.week_of === today) ? null : today;
}

export interface WaistRead { readings: number; line: string; waistChange: number | null; weightChange: number | null }
