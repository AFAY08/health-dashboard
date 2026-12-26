/**
 * Habits: the end-of-day checklist (Log > Habits) and its numbers (Data > Habits). Pure; tested in
 * test/habits.test.ts. Storage is the existing `life_areas` (a habit) and `area_checkins` (a day's mark).
 *
 * A habit is ticked by hand, or follows a value the app already has (`auto`): protein >= the diet plan's
 * protein, sleep >= the sleep target, a workout logged, steps >= the steps target. The owner's own mark for
 * a day always wins (1 = done, 0 = not done); clearing it goes back to the automatic answer.
 */
import { addDays, eachDay } from "./time";

export type HabitAuto = "protein" | "sleep" | "trained" | "steps";

export interface Habit {
  id: string; name: string; description: string; kind: "check" | "number"; unit: string | null; target: number | null;
  cadence: "daily" | "weekly"; active: boolean; auto: HabitAuto | null;
  /** The New York day it was added: earlier unmarked days don't count against it. */
  start: string;
}

/** What the app already knows per day, and the targets from Settings → Goals. */
export interface HabitSignals {
  protein: Map<string, { value: number; complete: boolean }>;
  sleep: Map<string, number>;
  steps: Map<string, number>;
  trained: Set<string>;
  targets: { protein: number | null; sleep: number | null; steps: number | null };
}

/**
 * done / missed: decided. open: today, not done yet. waiting: an automatic habit whose number isn't in yet
 * (the phone sends a day's file the next morning). no_target: an automatic habit with its target unset.
 * before: a day before the habit existed, unmarked. Only done and missed count in rates and streaks.
 */
export type HabitState = "done" | "missed" | "open" | "waiting" | "no_target" | "before";
export interface HabitDay { state: HabitState; source: "you" | "auto" | null; value: number | null }

const decided = (s: HabitState) => s === "done" || s === "missed";

/** The automatic answer for a day, ignoring any mark. */
export function autoDay(auto: HabitAuto, day: string, today: string, sig: HabitSignals): HabitDay {
  if (auto === "trained") {
    if (sig.trained.has(day)) return { state: "done", source: "auto", value: 1 };
    return { state: day < today ? "missed" : "open", source: "auto", value: null };
  }
  const target = sig.targets[auto];
  if (target === null) return { state: "no_target", source: "auto", value: null };
  const v = auto === "protein" ? sig.protein.get(day)?.value ?? null : auto === "sleep" ? sig.sleep.get(day) ?? null : sig.steps.get(day) ?? null;
  if (v === null) return { state: "waiting", source: "auto", value: null };
  if (v >= target) return { state: "done", source: "auto", value: v };
  // Below target: last night's sleep is final; protein and steps may still grow today, and protein on a
  // day whose food log isn't complete is only a partial total.
  if (auto === "sleep") return { state: "missed", source: "auto", value: v };
  if (day >= today) return { state: "waiting", source: "auto", value: v };
  if (auto === "protein" && !sig.protein.get(day)?.complete) return { state: "waiting", source: "auto", value: v };
  return { state: "missed", source: "auto", value: v };
}

export interface HabitStats {
  /** Done over decided days in the window; null with no decided day. */
  rate: number | null; done: number; counted: number;
  rate7: number | null;
  /** Done days in a row ending today (an open or waiting today, or a waiting day, doesn't break it). */
  current: number;
  /** The longest run of done days in the window. */
  best: number;
}

/**
 * The automatic habits' answers as marks, for the coach's habit summary (`lib/coach/areas.ts`): a day the
 * app decided becomes value 1 (done) or 0 (missed); the owner's own marks are kept and win.
 */
export function withAutoMarks<M extends { area_id: string; day: string; value: number; note: string | null }>(
  habits: Habit[], marks: M[], from: string, through: string, sig: HabitSignals,
): (M | { area_id: string; day: string; value: number; note: null })[] {
  const have = new Set(marks.map((m) => `${m.area_id}|${m.day}`));
  const out: (M | { area_id: string; day: string; value: number; note: null })[] = [...marks];
  for (const h of habits.filter((x) => x.auto && x.active)) {
    for (const d of eachDay(from, through)) {
      if (have.has(`${h.id}|${d}`) || d < h.start) continue;
      const s = autoDay(h.auto!, d, addDays(through, 1), sig).state;
      if (decided(s)) out.push({ area_id: h.id, day: d, value: s === "done" ? 1 : 0, note: null });
    }
  }
  return out;
}
