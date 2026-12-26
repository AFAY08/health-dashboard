/**
 * Home's day and week scores (the owner, 2026-12-19, ADR-098): the share of the day's targets hit, 0-100%.
 * A day's targets: sleep (the night woken into it) at the sleep target, protein at the diet plan's protein
 * (fully logged days only), steps at the steps target, and the planned session on a day the split plans one.
 * A target with no number in Settings is left out. Only what is in counts: today's food and steps arrive with
 * tomorrow's file, so today scores what is known and lists the rest as not in yet; today's session counts once
 * logged (until then it is still to do, never a miss). The week is Sunday to today, hits over targets known.
 * Pure: the page passes the coach's cached raw inputs plus today's logged sessions.
 */
import type { DayValue, Night } from "./coach/types";
import { addDays, eachDay } from "./time";

export type ItemStatus = "hit" | "miss" | "pending";
export interface ScoreItem { key: "sleep" | "protein" | "steps" | "workout"; label: string; status: ItemStatus; detail: string }
export interface DayScore { day: string; pct: number | null; items: ScoreItem[] }
export interface WeekScore { from: string; to: string; pct: number | null; hit: number; of: number }

export interface ScoreInput {
  today: string;
  nights: Night[];
  protein: DayValue[];
  steps: DayValue[];
  /** Days with a logged session (any day type). */
  sessionDays: Set<string>;
  /** Weekday (0 = Sunday) → planned day type, from the split. */
  schedule: Map<number, string>;
  targets: { sleep: number | null; protein: number | null; steps: number | null };
}

const pct = (hit: number, of: number) => (of ? Math.round((hit / of) * 100) : null);
const fmtH = (h: number) => `${h.toFixed(1)} h`;

export function scoreDay(x: ScoreInput, day: string): DayScore {
  const isToday = day === x.today;
  const nights = new Map(x.nights.map((n) => [n.day, n.total_sleep_hr]));
  const protein = new Map(x.protein.map((p) => [p.day, p.value]));
  const steps = new Map(x.steps.map((p) => [p.day, p.value]));
  const items: ScoreItem[] = [];
  const measured = (key: ScoreItem["key"], label: string, v: number | undefined, target: number | null, show: (n: number) => string) => {
    if (!target) return;
    if (v === undefined) { items.push({ key, label, status: "pending", detail: isToday ? "not in yet" : "no data" }); return; }
    items.push({ key, label, status: v >= target ? "hit" : "miss", detail: `${show(v)} of ${show(target)}` });
  };
  measured("sleep", "Sleep", nights.get(day), x.targets.sleep, fmtH);
  const planned = x.schedule.get(new Date(`${day}T12:00:00Z`).getUTCDay()) ?? null;
  if (planned) {
    const done = x.sessionDays.has(day);
    items.push({ key: "workout", label: planned, status: done ? "hit" : isToday ? "pending" : "miss", detail: done ? "done" : isToday ? "to do" : "missed" });
  }
  measured("protein", "Protein", protein.get(day), x.targets.protein, (n) => `${Math.round(n)} g`);
  measured("steps", "Steps", steps.get(day), x.targets.steps, (n) => Math.round(n).toLocaleString("en-US"));
  const known = items.filter((i) => i.status !== "pending");
  return { day, pct: pct(known.filter((i) => i.status === "hit").length, known.length), items };
}

/** Sunday of the week holding `day`. */
export const weekStart = (day: string) => addDays(day, -new Date(`${day}T12:00:00Z`).getUTCDay());

export function scoreWeek(x: ScoreInput): WeekScore {
  const from = weekStart(x.today);
  let hit = 0, of = 0;
  for (const d of eachDay(from, x.today)) {
    for (const i of scoreDay(x, d).items) {
      if (i.status === "pending") continue;
      of++;
      if (i.status === "hit") hit++;
    }
  }
  return { from, to: x.today, pct: pct(hit, of), hit, of };
}
