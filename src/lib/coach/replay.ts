/**
 * The replay (refine 2, Part 1): rebuild the coach for every day since day one from one snapshot of raw rows,
 * as if each morning had only the data up to that day, and report what a lifter would have seen wobble:
 *  - the call flipping day to day (a call should hold until its check date unless the data really moved);
 *  - flags that fired and cleared again within 3 days (noise, or a gate at its edge);
 *  - numbers for a past day that changed between one morning and the next (a definition that isn't stable).
 * Pure: `npm run replay -- <snapshot.json>` runs it on live data (scripts/replay/), `test/replay.test.ts` on synthetic data.
 * Limits: v7's SQL verdicts (movements, stall cards, coverage) are as of the snapshot, not as of each day.
 */
import { buildCoach } from "./index";
import { addDays, eachDay, localDayOf } from "../time";
import type { CoachRaw } from "./types";

export interface ReplayDay { through: string; call: string; flags: string[]; daily: Record<string, Record<string, unknown>> }
export interface ReplayReport {
  days: number;
  flips: { through: string; from: string; to: string }[];
  /** A flag key seen on `from` and gone again by `to` (at most 3 days later). */
  blips: { key: string; from: string; to: string }[];
  /** A number for a past day that two consecutive mornings disagree on. */
  redefined: { day: string; field: string; before: unknown; after: unknown; seenOn: string }[];
  errors: { through: string; message: string }[];
}

const upTo = <X>(xs: X[] | undefined, d: string, key: (x: X) => string | null | undefined): X[] => (xs ?? []).filter((x) => { const k = key(x); return !k || (k.length > 10 ? localDayOf(k) : k) <= d; });   // a timestamp's New York day, never its UTC date

/** The raw rows as the morning after `through` would have had them. */
export function rawAsOf(raw: CoachRaw, through: string): CoachRaw {
  const day = <X extends { day: string }>(xs: X[] | undefined) => upTo(xs, through, (x) => x.day);
  return {
    ...raw, through,
    sets: day(raw.sets), weights: day(raw.weights), nights: day(raw.nights),
    nightToday: [...raw.nights, ...(raw.nightToday ? [raw.nightToday] : [])].find((n) => n.day === addDays(through, 1)) ?? null, rhr: day(raw.rhr), steps: day(raw.steps), caffeine: day(raw.caffeine),
    notes: day(raw.notes), checkins: day(raw.checkins), sessionNotes: day(raw.sessionNotes), nutrition: day(raw.nutrition),
    metrics: Object.fromEntries(Object.entries(raw.metrics ?? {}).map(([k, v]) => [k, day(v)])),
    // What was known then: made by then, and still open then (a later resolution isn't known yet).
    commitments: upTo(raw.commitments, through, (c) => c.created_on).map((c) => (c.check_on > addDays(through, 1) ? { ...c, status: "open", status_source: null } : c)),
    calls: upTo(raw.calls, through, (c) => c.day),
    flags: upTo(raw.flags, through, (f) => f.created_at),
    flagLog: upTo(raw.flagLog, through, (f) => f.through_date),
    changes: upTo(raw.changes, through, (c) => c.created_on),
    reviews: upTo(raw.reviews, through, (r) => r.through_date),
    notices: upTo(raw.notices, through, (n) => n.through_date),
    known: upTo(raw.known, through, (k) => k.marked_at),
    questions: upTo(raw.questions, through, (q) => q.asked_on),
    actions: upTo(raw.actions, through, (a) => a.created_at),
    corrections: upTo(raw.corrections, through, (c) => c.created_at),
    tryOutputs: [], triesShown: [],
  };
}

export function replay(raw: CoachRaw, from?: string, to?: string): { report: ReplayReport; days: ReplayDay[] } {
  const start = from ?? addDays(raw.dayOne ?? raw.through, 1);
  const end = to ?? raw.through;
  const days: ReplayDay[] = [];
  const errors: ReplayReport["errors"] = [];
  for (const through of eachDay(start, end)) {
    try {
      const c = buildCoach(rawAsOf(raw, through));
      const daily: ReplayDay["daily"] = {};
      for (const r of c.daily as unknown as Record<string, unknown>[]) {
        const row: Record<string, unknown> = {};
        for (const k of Object.keys(r)) if (k !== "day" && (r[k] === null || typeof r[k] !== "object")) row[k] = r[k];
        daily[String(r.day)] = row;
      }
      days.push({ through, call: `${c.call.key}: ${c.call.action}`, flags: [...c.detectors.flags, ...c.detectors.reminders].map((f) => f.key), daily });
    } catch (e) {
      errors.push({ through, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { report: summarize(days, errors), days };
}

/** The report from the mornings' results (pure, tested on its own). */
export function summarize(days: ReplayDay[], errors: ReplayReport["errors"] = []): ReplayReport {
  const flips: ReplayReport["flips"] = [];
  for (let k = 1; k < days.length; k++) {
    const a = days[k - 1].call.split(":")[0], b = days[k].call.split(":")[0];
    if (a !== b) flips.push({ through: days[k].through, from: days[k - 1].call, to: days[k].call });
  }
  const blips: ReplayReport["blips"] = [];
  for (let k = 0; k < days.length; k++) {
    for (const key of days[k].flags) {
      if (k > 0 && days[k - 1].flags.includes(key)) continue;   // only where it starts
      let n = k; while (n + 1 < days.length && days[n + 1].flags.includes(key)) n++;
      if (n + 1 < days.length && n - k < 3) blips.push({ key, from: days[k].through, to: days[n].through });
    }
  }
  const redefined: ReplayReport["redefined"] = [];
  for (let k = 1; k < days.length; k++) {
    const prev = days[k - 1], cur = days[k];
    for (const [day, row] of Object.entries(prev.daily)) {
      const now = cur.daily[day];
      if (!now || day >= prev.through) continue;   // the newest day may still fill in (late sync)
      for (const [field, v] of Object.entries(row)) {
        const w = now[field];
        if (v !== w && !(typeof v === "number" && typeof w === "number" && Math.abs(v - w) < 1e-9)) redefined.push({ day, field, before: v, after: w, seenOn: cur.through });
      }
    }
  }
  return { days: days.length, flips, blips, redefined, errors };
}
