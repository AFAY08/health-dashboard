/**
 * Home's daily flags (the owner, 2026-12-19, ADR-098): zero or more a day, only real news, never made up.
 * Five rules, computed in code from the data (no AI run, no proposals, no program changes):
 * a lift regressed N sessions in a row, a lift stalled for 2+ weeks, sleep under target for 2 weeks,
 * protein missed N days in a row, low carbs around a session where a lift dropped. Thresholds: `T.daily`.
 * Pure: the page passes the coach's cached raw inputs.
 */
import { T } from "./coach/detectors/config";
import type { DataFlag, DayValue, Night, SetRow } from "./coach/types";
import { median } from "./stats";
import { addDays } from "./time";

export interface Flag { key: string; area: "lifts" | "sleep" | "nutrition"; text: string }

const D = T.daily;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (day: string) => `${MON[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
const num = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const setText = (s: { weight: number; reps: number }) => `${num(s.weight)}×${s.reps}`;

/** One lift in one session: its best working set by e1RM, and its top weight. */
export interface Exposure { exercise: string; session_id: string; day: string; started: string; e1rm: number; top: number; best: { weight: number; reps: number } }

/**
 * Each lift's sessions, oldest first: working sets only, the first sessions on a new machine left out
 * (ADR-096), and any session, lift or set the owner flagged (not comparable or excluded) left out.
 */
export function exposures(sets: SetRow[], flags: DataFlag[] = []): Map<string, Exposure[]> {
  const flagged = (s: SetRow) => flags.some((f) => (f.scope === "session" && f.session_id === s.session_id)
    || (f.scope === "exercise" && f.session_id === s.session_id && f.exercise === s.exercise)
    || (f.scope === "set" && f.session_id === s.session_id && f.exercise === s.exercise && f.set_no === s.set_no && !f.is_warmup)
    || (f.scope === "day" && f.day === s.day));
  const by = new Map<string, Exposure>();
  for (const s of sets) {
    if (s.is_warmup || s.gym_role === "calibration" || !(s.e1rm > 0) || !(s.weight > 0) || flagged(s)) continue;
    const k = `${s.exercise}|${s.session_id}`;
    const e = by.get(k);
    if (!e) by.set(k, { exercise: s.exercise, session_id: s.session_id, day: s.day, started: s.session_started ?? s.day, e1rm: s.e1rm, top: s.weight, best: { weight: s.weight, reps: s.reps } });
    else {
      if (s.e1rm > e.e1rm) { e.e1rm = s.e1rm; e.best = { weight: s.weight, reps: s.reps }; }
      e.top = Math.max(e.top, s.weight);
    }
  }
  const out = new Map<string, Exposure[]>();
  for (const e of by.values()) (out.get(e.exercise) ?? out.set(e.exercise, []).get(e.exercise)!).push(e);
  for (const list of out.values()) list.sort((a, b) => (a.day === b.day ? a.started.localeCompare(b.started) : a.day.localeCompare(b.day)));
  return out;
}

const dropped = (prev: Exposure, cur: Exposure) => cur.e1rm < prev.e1rm * (1 - D.dropPct / 100);

/** A lift whose best e1RM fell `regressSessions` sessions in a row. */
function regressed(list: Exposure[]): Exposure[] | null {
  const n = D.regressSessions;
  if (list.length < n + 1) return null;
  const run = list.slice(-(n + 1));
  return run.every((e, i) => i === 0 || dropped(run[i - 1], e)) ? run : null;
}

/** A lift with no better set (higher e1RM or a heavier top weight) for `stallDays`, and enough sessions since its best. */
function stalled(list: Exposure[], through: string): { best: Exposure; since: number; days: number } | null {
  let at = -1;
  list.forEach((e, i) => { if (at < 0 || e.e1rm > list[at].e1rm || e.top > list[at].top) at = i; });
  if (at < 0) return null;
  const best = list[at], since = list.length - 1 - at;
  const days = Math.round((Date.parse(`${through}T12:00:00Z`) - Date.parse(`${best.day}T12:00:00Z`)) / 86400000);
  return days >= D.stallDays && since >= D.stallMinSessions ? { best, since, days } : null;
}

export interface FlagInput {
  /** The last complete day (yesterday). */
  through: string;
  sets: SetRow[];
  dataFlags?: DataFlag[];
  /** Nights by wake day, through today when today's night is in. */
  nights: Night[];
  /** Counted series (fully logged days only for nutrition). */
  protein: DayValue[];
  carbs: DayValue[];
  sleepTarget: number | null;
  proteinTarget: number | null;
}

export function dailyFlags(x: FlagInput): Flag[] {
  const out: Flag[] = [];
  const lifts = exposures(x.sets, x.dataFlags);
  const recent = (list: Exposure[]) => list.length > 0 && list.at(-1)!.day > addDays(x.through, -D.staleDays);

  for (const [exercise, list] of lifts) {
    if (!recent(list)) continue;
    const run = regressed(list);
    if (run) {
      out.push({ key: `regressed:${exercise}`, area: "lifts",
        text: `${exercise} has regressed ${D.regressSessions} sessions in a row: ${run.map((e) => setText(e.best)).join(" → ")}` });
      continue;
    }
    const st = stalled(list, x.through);
    if (st) {
      const weeks = Math.floor(st.days / 7);
      out.push({ key: `stalled:${exercise}`, area: "lifts",
        text: `${exercise} has stalled for ${weeks} week${weeks === 1 ? "" : "s"}: best ${setText(st.best.best)} on ${md(st.best.day)}, nothing better in ${st.since} sessions since` });
    }
  }

  // Sleep: the last `sleepDays` nights (today's included once it is in).
  if (x.sleepTarget) {
    const from = addDays(x.through, 2 - D.sleepDays);
    const nights = x.nights.filter((n) => n.day >= from && n.day <= addDays(x.through, 1));
    if (nights.length >= D.sleepMinNights) {
      const avg = nights.reduce((a, n) => a + n.total_sleep_hr, 0) / nights.length;
      const under = nights.filter((n) => n.total_sleep_hr < x.sleepTarget!).length;
      if (avg < x.sleepTarget) out.push({ key: "sleep:under", area: "sleep",
        text: `Sleep has been below target for 2 weeks: ${avg.toFixed(1)} h average vs ${num(x.sleepTarget)} h (${under} of ${nights.length} nights under)` });
    }
  }

  // Protein: fully logged days in a row under target, back from yesterday. A day not logged ends the run.
  if (x.proteinTarget) {
    const by = new Map(x.protein.map((p) => [p.day, p.value]));
    const run: number[] = [];
    for (let d = x.through; by.has(d) && by.get(d)! < x.proteinTarget; d = addDays(d, -1)) run.push(by.get(d)!);
    if (run.length >= D.proteinDays) out.push({ key: "protein:missed", area: "nutrition",
      text: `Protein goal missed ${run.length} days in a row: ${run.slice(0, D.proteinDays).reverse().map((v) => Math.round(v)).join(", ")} g vs ${Math.round(x.proteinTarget)} g` });
  }

  // Low carbs: yesterday's session had a lift down, and carbs that day or the day before were well under usual.
  const downs = [...lifts.entries()].filter(([, l]) => l.length >= 2 && l.at(-1)!.day === x.through && dropped(l.at(-2)!, l.at(-1)!)).map(([ex]) => ex);
  if (downs.length) {
    const carbs = new Map(x.carbs.map((c) => [c.day, c.value]));
    const base = median(x.carbs.filter((c) => c.day < addDays(x.through, -1) && c.day >= addDays(x.through, -1 - D.carbBaseDays)).map((c) => c.value));
    const baseN = x.carbs.filter((c) => c.day < addDays(x.through, -1) && c.day >= addDays(x.through, -1 - D.carbBaseDays)).length;
    const low = [x.through, addDays(x.through, -1)].filter((d) => carbs.has(d)).map((d) => ({ d, v: carbs.get(d)! }))
      .sort((a, b) => a.v - b.v)[0];
    if (base && baseN >= D.carbMinDays && low && low.v < base * D.lowCarbShare) {
      out.push({ key: "carbs:low", area: "nutrition",
        text: `Low carbs ${low.d === x.through ? "on" : "the day before"} ${md(x.through)} (${Math.round(low.v)} g vs your usual ${Math.round(base)} g) could have hurt ${downs.join(", ")}, down from last time` });
    }
  }
  return out;
}

/** The five rules over the coach's raw inputs: one definition for Home and the coach's input (`coach.daily_flags`). */
export function flagsFromRaw(raw: import("./coach/types").CoachRaw): Flag[] {
  return dailyFlags({
    through: raw.through, sets: raw.sets, dataFlags: raw.flags,
    nights: [...raw.nights, ...(raw.nightToday ? [raw.nightToday] : [])],
    protein: raw.metrics?.protein ?? [], carbs: raw.metrics?.carbohydrates ?? [],
    sleepTarget: raw.goals.sleep_target_hr, proteinTarget: raw.goals.diet?.protein_g ?? null,
  });
}
