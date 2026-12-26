/** Life areas (habits and anything beyond training): consistency over the last 14 days. */
import { mean } from "../stats";
import { addDays, eachDay, localDayOf } from "../time";
import { withAutoMarks, type Habit, type HabitSignals } from "../habits";
import { T } from "./detectors/config";
import { groups, groupsReportable } from "./patterns";
import { gate, type Area, type Checkin, type CoachRaw, type Gate } from "./types";

/**
 * The owner's marks plus the automatic habits' answers (protein, sleep, trained, steps: Log > Habits), so
 * an automatic habit the app ticked counts as done here too. Last 28 days through `through`.
 */
export function habitMarks(raw: Pick<CoachRaw, "areas" | "checkins" | "through" | "nutrition" | "nights" | "steps" | "sessionNotes" | "goals">): Checkin[] {
  const habits: Habit[] = raw.areas.filter((a) => a.auto).map((a) => ({ ...a, auto: a.auto ?? null, start: a.created_at ? localDayOf(a.created_at) : "0000-01-01" }));
  if (!habits.length) return raw.checkins;
  const sig: HabitSignals = {
    protein: new Map((raw.nutrition ?? []).filter((d) => d.protein !== null).map((d) => [d.day, { value: d.protein as number, complete: d.status === "complete" }])),
    sleep: new Map(raw.nights.map((n) => [n.day, n.total_sleep_hr])),
    steps: new Map(raw.steps.map((s) => [s.day, s.value])),
    trained: new Set(raw.sessionNotes.map((s) => s.day)),
    targets: { protein: raw.goals.diet?.protein_g ?? null, sleep: raw.goals.sleep_target_hr, steps: raw.goals.steps_target },
  };
  return withAutoMarks(habits, raw.checkins, addDays(raw.through, -27), raw.through, sig);
}

export interface AreaSummary {
  id: string; name: string; kind: Area["kind"]; cadence: Area["cadence"]; unit: string | null; target: number | null;
  gate: Gate; checkins14: number; done14: number; streak: number; avg14: number | null; lastDay: string | null;
}

export function areaSummaries(areas: Area[], checkins: Checkin[], through: string): AreaSummary[] {
  const days = eachDay(addDays(through, -13), through);
  return areas.filter((a) => a.active).map((a) => {
    const mine = checkins.filter((c) => c.area_id === a.id);
    const byDay = new Map(mine.map((c) => [c.day, Number(c.value)]));
    const in14 = days.map((d) => byDay.get(d)).filter((v): v is number => v !== undefined);
    const hit = (v: number) => (a.kind === "check" || a.target === null ? v > 0 : v >= a.target);
    let streak = 0; for (const d of [...days].reverse()) { const v = byDay.get(d); if (v !== undefined && hit(v)) streak++; else break; }
    return {
      id: a.id, name: a.name, kind: a.kind, cadence: a.cadence, unit: a.unit, target: a.target,
      gate: gate(`area:${a.id}`, `${a.name} consistency`, in14.length, 7, "check-ins in 14 days"),
      checkins14: in14.length, done14: in14.filter(hit).length, streak,
      avg14: a.kind === "number" ? mean(in14) : null,
      lastDay: mine.map((c) => c.day).sort().at(-1) ?? null,
    };
  });
}

/**
 * The morning note's habits block (coach.habits, ADR-044): each habit's streak, best streak and misses over the
 * last 28 days, how yesterday went, and whether the days' habits go with sleep (hours that morning) and training
 * (a session that day). Days count from each habit's start. A manual habit with no tick is "not ticked" (counted
 * as not done); an automatic habit whose data isn't in yet is left out. Links are reported only when they pass
 * the same test as coach.patterns (|d| >= 0.5, Welch p < 0.01, 5+ days in each group).
 */
export interface HabitLine {
  name: string; auto: Area["auto"] | null; days: number; done: number; rate: number | null;
  streak: number; best: number; missed7: number;
  /** Counted days in the last 7 (a habit started 3 days ago has 3): the note says "missed M of N". */
  days7: number;
  yesterday: "done" | "not_done" | "not_ticked" | "not_in_yet" | "before_start";
  /** Worth a line in the note: missed or not ticked yesterday, a miss in the last 7 days, or the streak just reached a whole week. */
  news: boolean;
}
export interface HabitLink {
  key: "habits_sleep" | "habits_training"; label: string; n: number;
  /** Share of the day's habits done (0..1) in each group. */
  without: number | null; with: number | null; d: number | null; reportable: boolean; summary: string | null;
}
export interface HabitCoach { habits: HabitLine[]; days: number; rate28: number | null; rate7: number | null; links: HabitLink[] }

export function habitCoach(raw: Pick<CoachRaw, "areas" | "through" | "nights" | "sessionNotes">, marks: Checkin[]): HabitCoach {
  const W = T.habits;
  const from = addDays(raw.through, -(W.days - 1));
  const days = eachDay(from, raw.through);
  const active = raw.areas.filter((a) => a.active && a.cadence === "daily");
  const byKey = new Map(marks.map((m) => [`${m.area_id}|${m.day}`, Number(m.value)]));
  const startOf = (a: Area) => (a.created_at ? localDayOf(a.created_at) : "0000-01-01");
  const hit = (a: Area, v: number) => (a.kind === "check" || a.target === null ? v > 0 : v >= a.target);
  // Each habit's state per day: true done, false not done, null not counted (before its start, or auto data not in).
  const state = (a: Area, d: string): boolean | null => {
    if (d < startOf(a)) return null;
    const v = byKey.get(`${a.id}|${d}`);
    if (v === undefined) return a.auto ? null : false;
    return hit(a, v);
  };
  const habits: HabitLine[] = active.map((a) => {
    const states = days.map((d) => state(a, d));
    const counted = states.filter((s): s is boolean => s !== null);
    let streak = 0; for (const s of [...states].reverse()) { if (s === null) continue; if (s) streak++; else break; }
    let best = 0, run = 0; for (const s of states) { if (s === null) continue; run = s ? run + 1 : 0; best = Math.max(best, run); }
    const last7 = states.slice(-7).filter((s) => s === false).length, days7 = states.slice(-7).filter((s) => s !== null).length;
    const y = raw.through, ys = state(a, y);
    const yesterday: HabitLine["yesterday"] = y < startOf(a) ? "before_start" : ys === null ? "not_in_yet" : ys ? "done" : byKey.has(`${a.id}|${y}`) ? "not_done" : "not_ticked";
    return { name: a.name, auto: a.auto ?? null, days: counted.length, done: counted.filter(Boolean).length,
      rate: counted.length ? Math.round((counted.filter(Boolean).length / counted.length) * 100) / 100 : null, streak, best, missed7: last7, days7, yesterday,
      news: yesterday === "not_done" || yesterday === "not_ticked" || last7 > 0 || (yesterday === "done" && streak >= 7 && streak % 7 === 0) };
  });
  // The share of each day's counted habits that got done (optionally leaving out one automatic habit).
  const shareOf = (skip: Area["auto"] | null) => {
    const m = new Map<string, number>();
    for (const d of days) {
      const s = active.filter((a) => !skip || a.auto !== skip).map((a) => state(a, d)).filter((x): x is boolean => x !== null);
      if (s.length) m.set(d, s.filter(Boolean).length / s.length);
    }
    return m;
  };
  const share = shareOf(null);
  const avg = (ds: string[]) => { const v = ds.map((d) => share.get(d)).filter((x): x is number => x !== undefined); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null; };
  const sleep = new Map(raw.nights.map((n) => [n.day, n.total_sleep_hr]));
  const trained = new Set(raw.sessionNotes.map((s) => s.day));
  // A link leaves out the automatic habit that is the driver itself (the sleep habit vs sleep would be circular).
  const link = (key: HabitLink["key"], label: string, skip: Area["auto"], split: (d: string) => boolean | null, word: [string, string]): HabitLink => {
    const sh = shareOf(skip);
    const ds = [...sh.keys()].filter((d) => split(d) !== null);
    const lo = ds.filter((d) => split(d) === false).map((d) => sh.get(d)!), hi = ds.filter((d) => split(d) === true).map((d) => sh.get(d)!);
    if (ds.length < W.minDays) return { key, label, n: ds.length, without: null, with: null, d: null, reportable: false, summary: null };
    const c = groups(lo, hi);
    const reportable = groupsReportable(c, W.minGroup);
    const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
    return { key, label, n: ds.length, without: c.lm, with: c.hm, d: c.d, reportable,
      summary: reportable ? `Habits done: ${pct(c.hm)} on ${word[1]} vs ${pct(c.lm)} on ${word[0]} (${hi.length} and ${lo.length} days).` : null };
  };
  // Sleep: at or above the median of the counted days' sleep, vs below (the same median split as coach.patterns).
  const hrs = [...share.keys()].map((d) => sleep.get(d)).filter((v): v is number => typeof v === "number").sort((a, b) => a - b);
  const med = hrs.length ? hrs[Math.floor(hrs.length / 2)] : null;
  const links = !active.length ? [] : [
    link("habits_sleep", "Habits vs the night's sleep", "sleep", (d) => { const h = sleep.get(d); return med === null || typeof h !== "number" ? null : h >= med; },
      [`shorter nights (under ${med ?? "?"} h)`, `longer nights (${med ?? "?"} h+)`]),
    link("habits_training", "Habits vs training days", "trained", (d) => trained.has(d), ["rest days", "training days"]),
  ];
  return { habits, days: share.size, rate28: avg(days), rate7: avg(days.slice(-7)), links };
}
