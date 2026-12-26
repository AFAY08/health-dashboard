/**
 * Habits as 14-day tests (the owner's brief, Part 4; ADR-048). Pure; tested in test/detectors.test.ts ("14-day tests").
 *
 * Each habit runs a test from its start (`test_start`, else the day it was added) for 14 days (21 once
 * extended). The day after the last day is in, the check-in shows the verdict:
 *   done on < 50% of counted days            -> make it smaller
 *   >= 70% done and the target improved      -> keep    (improved = `judge` says worked: beyond the usual wobble)
 *   >= 70% done and no improvement           -> drop
 *   otherwise                                -> extend 7 days, once (after that: smaller under 70%, drop at 70%+)
 * A "just do it" habit (or one naming nothing) is judged on completion alone: >= 70% keeps it.
 * Gym performance is each program lift judged by the same `judge` (e1RM); improved when at least 2 lifts
 * worked and more worked than didn't. Fewer than `minCounted` counted days: no call (extend once, then the
 * owner decides). Sleep, bedtime and resting HR are due a day later, so the night after the last day counts.
 */
import { T } from "./detectors/config";
import { judge, type CallResult } from "./detectors/evaluate";
import type { DetectorInput } from "./detectors/types";
import type { Area, Checkin } from "./types";
import { addDays, eachDay, localDayOf } from "../time";

export type Improves = "sleep" | "bedtime" | "resting_hr" | "gym" | "just_do_it";
export const IMPROVES: { key: Improves; label: string }[] = [
  { key: "sleep", label: "Sleep" }, { key: "bedtime", label: "Bedtime" }, { key: "resting_hr", label: "Resting HR" },
  { key: "gym", label: "Gym performance" }, { key: "just_do_it", label: "Just do it" },
];
const METRIC: Record<Exclude<Improves, "gym" | "just_do_it">, { metric: string; direction: "up" | "down" }> = {
  sleep: { metric: "sleep_total_hr", direction: "up" },
  bedtime: { metric: "bedtime_min", direction: "down" },
  resting_hr: { metric: "resting_heart_rate", direction: "down" },
};
export const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const NIGHTLY: Improves[] = ["sleep", "bedtime", "resting_hr"];

/** The test's start (null = the day it was added, New York) and the day its verdict is due: one rule for the coach and the badge. */
export function testDates(a: { created_at?: string | null; test_start?: string | null; test_days?: number | null; improves?: string | null }, fallback: string) {
  const start = a.test_start ?? (a.created_at ? localDayOf(a.created_at) : fallback);
  const days = a.test_days ?? T.habitTest.days, checkOn = addDays(start, days - 1);
  // A habit aimed at the night (or the morning after) is judged on the night after its last day too.
  const dueOn = NIGHTLY.includes((a.improves ?? "just_do_it") as Improves) ? addDays(checkOn, 1) : checkOn;
  return { start, days, checkOn, dueOn };
}
/** Due: active, daily, unsettled, and the day it waits for is in (through = yesterday). */
export const isTestDue = (a: { active: boolean; cadence: string; verdict?: string | null }, dueOn: string, through: string) =>
  a.active && a.cadence === "daily" && !a.verdict && through >= dueOn;

export type HabitVerdict = "keep" | "smaller" | "drop" | "extend";
export interface HabitTest {
  id: string; name: string; improves: Improves;
  start: string; days: number; checkOn: string; extended: boolean;
  /** Day N of the test (1-based), capped at its length. */
  dayN: number;
  done: number; counted: number; rate: number | null;
  /** The weekday missed most in the test so far (at least 2 misses, and more than any other weekday). */
  missedMost: string | null;
  /** worked / didnt / too_early / unscored, with before -> after; null for "just do it". */
  improved: { result: CallResult; before: number | null; after: number | null; note: string } | null;
  /** The settled verdict (the owner's), if any: the test is over. */
  settled: "keep" | "drop" | null;
  /** Due: the last day is in and no verdict is settled. */
  due: boolean;
  verdict: HabitVerdict | null;
  /** One line: "11 of 14 days; sleep 6.9 → 7.3 h, beyond the usual wobble. Keep it." */
  line: string | null;
  /** A fact the test is about, with its n (ADR-074): protein on training vs rest days for a protein habit. */
  fact?: string | null;
}

/** The day's state for a habit: true done, false missed, null not counted (auto data not in, before its start, not loaded). */
export function habitState(a: Area, byKey: Map<string, number>, d: string, loadedFrom: string): boolean | null {
  if (d < loadedFrom) return null;
  const v = byKey.get(`${a.id}|${d}`);
  if (v === undefined) return a.auto ? null : false;
  return a.kind === "check" || a.target === null ? v > 0 : v >= (a.target as number);
}

export function weekdayOf(d: string) { return (new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7; }

export function missedMost(days: string[], states: (boolean | null)[]): string | null {
  const n = Array(7).fill(0);
  states.forEach((s, k) => { if (s === false) n[weekdayOf(days[k])]++; });
  const top = Math.max(...n);
  if (top < T.habitTest.missMin || n.filter((x) => x === top).length > 1) return null;
  return WEEKDAY[n.indexOf(top)];
}

function improvement(i: DetectorInput, improves: Improves, start: string, checkOn: string): HabitTest["improved"] {
  if (improves === "just_do_it") return null;
  if (improves === "gym") {
    const lifts = [...new Set(i.program.map((p) => p.exercise))];
    if (!lifts.length) return { result: "unscored", before: null, after: null, note: "No lift in the program." };
    const js = lifts.map((ex) => judge(i, { metric: `e1rm:${ex}`, direction: "up", baseline: null, day: start, check_on: checkOn }));
    const worked = js.filter((j) => j.result === "worked").length, didnt = js.filter((j) => j.result === "didnt").length;
    const note = `${worked} of ${worked + didnt} lifts up beyond their usual wobble`;
    if (js.some((j) => j.result === "too_early")) return { result: "too_early", before: null, after: null, note };
    if (worked + didnt === 0) return { result: "unscored", before: null, after: null, note: "No lift to compare." };
    return { result: worked >= T.habitTest.gymMinLifts && worked > didnt ? "worked" : "didnt", before: null, after: null, note };
  }
  const m = METRIC[improves];
  const j = judge(i, { ...m, baseline: null, day: start, check_on: checkOn });
  return { result: j.result, before: j.before, after: j.after, note: j.note };
}

const pct = (r: number) => `${Math.round(r * 100)}%`;

/** The verdict from completion and improvement (null until the test is due). */
export function verdictFor(rate: number | null, improves: Improves, improved: HabitTest["improved"], extended: boolean, counted: number = T.habitTest.minCounted): HabitVerdict | null {
  const H = T.habitTest;
  if (rate === null || counted < H.minCounted) return extended ? null : "extend";   // too few days to call: once more, then the owner decides
  if (rate < H.smallerBelow) return "smaller";
  if (rate >= H.keepAt) {
    if (improves === "just_do_it" || !improved) return "keep";
    if (improved.result === "worked") return "keep";
    if (improved.result === "didnt") return "drop";
    if (improved.result === "too_early") return null;   // the last nights' data isn't in yet: wait, the owner can still decide
    return extended ? "drop" : "extend";      // couldn't tell: once more, then it hasn't shown it helps
  }
  return extended ? "smaller" : "extend";      // 50-70%: once more, then make it smaller
}

const VERDICT_TEXT: Record<HabitVerdict, string> = { keep: "Keep it.", smaller: "Make it smaller.", drop: "Drop it.", extend: "Extend 7 days." };
const UNIT: Record<string, (v: number) => string> = {
  sleep: (v) => `${v.toFixed(1)} h`, resting_hr: (v) => `${Math.round(v)} bpm`,
  bedtime: (v) => { const m = Math.round(v) + 12 * 60; return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; },
};

/** Every active daily habit's test, as of `through` (the last day in). */
export function habitTests(areas: Area[], marks: Checkin[], i: DetectorInput, loadedFrom: string): HabitTest[] {
  const byKey = new Map(marks.map((m) => [`${m.area_id}|${m.day}`, Number(m.value)]));
  return areas.filter((a) => a.active && a.cadence === "daily").map((a) => {
    const improves: Improves = a.improves ?? "just_do_it";
    const { start, days, checkOn, dueOn } = testDates(a, i.through);
    const to = i.through < checkOn ? i.through : checkOn;
    const window = to >= start ? eachDay(start, to) : [];
    const states = window.map((d) => habitState(a, byKey, d, loadedFrom));
    const done = states.filter((s) => s === true).length, counted = states.filter((s) => s !== null).length;
    const rate = counted ? done / counted : null;
    const due = isTestDue(a, dueOn, i.through);
    const improved = due ? improvement(i, improves, start, dueOn) : null;
    const verdict = due ? verdictFor(rate, improves, improved, days > T.habitTest.days, counted) : null;
    const change = improved && improved.before !== null && improved.after !== null && UNIT[improves]
      ? `; ${IMPROVES.find((x) => x.key === improves)!.label.toLowerCase()} ${UNIT[improves](improved.before)} → ${UNIT[improves](improved.after)}${improved.result === "worked" ? ", beyond the usual wobble" : improved.result === "didnt" ? ", no improvement beyond the usual wobble" : ""}`
      : improved && improves === "gym" ? `; ${improved.note}` : "";
    return {
      id: a.id, name: a.name, improves, start, days, checkOn, extended: days > T.habitTest.days,
      // Today is day N (through is yesterday): a habit added today is on day 1.
      dayN: Math.max(0, Math.min(days, eachDay(start, addDays(i.through, 1)).length)), done, counted, rate: rate === null ? null : Math.round(rate * 100) / 100,
      missedMost: missedMost(window, states), improved, settled: a.verdict ?? null, due, verdict,
      line: due ? `${done} of ${counted} days (${rate === null ? "none counted" : pct(rate)})${change}. ${verdict ? VERDICT_TEXT[verdict] : counted < T.habitTest.minCounted ? "Too few days counted to call." : "Waiting for the last data."}` : null,
    };
  });
}
