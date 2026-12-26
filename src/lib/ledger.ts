/**
 * "What the app changed" (refine 2, Part 7, ADR-064): one ledger of every call, accepted change, commitment
 * and habit test with its numbers, the totals, and each refine-2 feature's result before vs after it shipped.
 * Plus the monthly review: last full month vs the one before, per area, past the noise. Pure; health only
 * (money, business and goals never enter this file: test/refine2-part7.test.ts).
 */
import { T } from "./coach/detectors/config";
import type { CallRow } from "./coach/call";
import type { ChangeRow, Evaluation } from "./coach/detectors/types";
import type { Commitment, DayValue, Night } from "./coach/types";
import type { HabitTest } from "./coach/habit-test";
import { bestFrom, prExposures, type LiftSummary } from "./coach/lifts";
import type { PicksVsTry } from "./coach/try-track";
import { bedtimeMinutes } from "./sleep";
import { addDays, dayLabel } from "./time";

const L = T.ledger;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const variance = (xs: number[]) => { const m = mean(xs); return xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1); };
const clock = (m: number) => { const x = Math.round(m) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };

export type Move = "up" | "down" | "same";
/** Welch's test on two samples: up / down only past `L.z` standard errors; null when either side is short. */
export function moved(before: number[], after: number[], min: number = L.minPoints): Move | null {
  if (before.length < min || after.length < min) return null;
  const se = Math.sqrt(variance(before) / before.length + variance(after) / after.length);
  const d = mean(after) - mean(before);
  if (se === 0) return d === 0 ? "same" : d > 0 ? "up" : "down";
  return Math.abs(d) / se >= L.z ? (d > 0 ? "up" : "down") : "same";
}

export interface LedgerRow { kind: "call" | "change" | "commitment" | "habit"; day: string; text: string; result: string; numbers: string | null; good: boolean | null }
export interface FeatureRow { feature: string; shipped: string; result: string; line: string; good: boolean | null }
export interface Ledger {
  rows: LedgerRow[];
  totals: { callsWorked: number; callsScored: number; hitRate: number | null; changesWorked: number; changesJudged: number; kept: number; missed: number; testsKept: number; testsDropped: number };
  picks: { tryBetter: number; picksBetter: number; same: number; waiting: number; line: string };
  features: FeatureRow[];
}

const CALL_WORD: Record<string, string> = { worked: "Worked", didnt: "Didn't work", too_early: "Too early", unscored: "Couldn't tell" };
const EVAL_WORD: Record<Evaluation["result"], string> = { worked: "Worked", no_change: "No change", worse: "Worse", insufficient: "Too little data" };
const num = (b: number | null, a: number | null) => (b !== null && a !== null ? `${round(b)} → ${round(a)}` : null);
const round = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Math.round(x * 10) / 10);

/** When each refine-2 feature reached production (ADR-057 to ADR-063). */
export const SHIPPED = { tonight: "2026-12-10", gym: "2026-12-10", week: "2026-12-10", waist: "2026-12-10" } as const;

export interface LedgerInput {
  through: string;
  calls: CallRow[];
  changes: { change: ChangeRow; evaluation: Evaluation }[];
  commitments: Commitment[]; effective: Record<string, Commitment["status"]>;
  tests: HabitTest[];
  picks: PicksVsTry[];
  nights: Night[];
  /** Try attempts per session: met of the Try's sets. */
  tries: { day: string; met: number; of: number }[];
  /** Days with a session, and planned sessions a week (null without a split). */
  sessionDays: string[]; plannedPerWeek: number | null;
  waistReadings: number;
}

/** Bedtime minutes per night (by the morning's day), from the nights in. */
const beds = (nights: Night[]) => nights.filter((n) => n.sleep_start).map((n) => ({ day: n.day, b: bedtimeMinutes(n.sleep_start!) }));

/** A feature's before vs after: the waiting line until `minAfterDays` days and `minPoints` values after it shipped. */
function beforeAfter(o: { feature: string; shipped: string; through: string; series: { day: string; v: number }[]; unit: (x: number) => string; lowerIsBetter?: boolean; what: string; min?: number; beforeDays?: number; stepDays?: number }): FeatureRow {
  const min = o.min ?? L.minPoints;
  const before = o.series.filter((x) => x.day < o.shipped && x.day >= addDays(o.shipped, -(o.beforeDays ?? 28))).map((x) => x.v);
  const after = o.series.filter((x) => x.day >= o.shipped && x.day <= o.through).map((x) => x.v);
  const ready = addDays(o.shipped, L.minAfterDays);
  if (o.through < ready || before.length < min || after.length < min) {
    const need = [o.through < ready ? `${L.minAfterDays} days after it shipped` : null, before.length < min ? `${min} ${o.what} before (has ${before.length})` : null,
      after.length < min ? `${min} after (has ${after.length})` : null].filter(Boolean).join(", ");
    // The earliest day: the 14 days are up and, one value a day (a week for a weekly series), the values after it could be in.
    const fill = addDays(o.shipped, min * (o.stepDays ?? 1));
    const earliest = [ready, fill, addDays(o.through, 1)].sort().at(-1)!;
    return { feature: o.feature, shipped: o.shipped, result: "Too early", line: `Needs ${need}; ${dayLabel(earliest)} at the earliest.`, good: null };
  }
  const m = moved(before, after, min)!;
  const better = m === "same" ? null : (m === "down") === !!o.lowerIsBetter;
  return { feature: o.feature, shipped: o.shipped, result: m === "same" ? "No change past the noise" : better ? "Better" : "Worse",
    line: `${o.unit(mean(before))} before → ${o.unit(mean(after))} after (${before.length} vs ${after.length} ${o.what})`, good: better };
}

export function buildLedger(i: LedgerInput): Ledger {
  const rows: LedgerRow[] = [];
  for (const c of i.calls) {
    if (!c.result) continue;
    rows.push({ kind: "call", day: c.evaluated_on ?? c.check_on, text: c.action, result: CALL_WORD[c.result] ?? c.result, numbers: num(c.before, c.after),
      good: c.result === "worked" ? true : c.result === "didnt" ? false : null });
  }
  for (const { change, evaluation } of i.changes) {
    if (change.status !== "accepted" && change.status !== "auto_applied") continue;
    rows.push({ kind: "change", day: change.evaluated_on ?? change.applied_on ?? change.created_on, text: change.title, result: EVAL_WORD[evaluation.result],
      numbers: num(evaluation.before, evaluation.after), good: evaluation.result === "worked" ? true : evaluation.result === "worse" || evaluation.result === "no_change" ? false : null });
  }
  for (const c of i.commitments) {
    const st = i.effective[c.id] ?? c.status;
    if (st === "open" || st === "dropped") continue;
    rows.push({ kind: "commitment", day: c.check_on, text: c.text, result: st === "done" ? "Kept" : st === "missed" ? "Missed" : "Skipped", numbers: c.outcome, good: st === "done" ? true : st === "missed" ? false : null });
  }
  for (const t of i.tests) {
    if (!t.settled && !t.due) continue;
    rows.push({ kind: "habit", day: t.checkOn, text: t.name, result: t.settled === "keep" ? "Kept" : t.settled === "drop" ? "Dropped" : "Verdict waiting",
      // A test settled long ago has no check-ins left in the loaded window: say nothing rather than "0 of 0 days".
      numbers: t.counted ? `${t.done} of ${t.counted} days${t.improved && t.improved.before !== null && t.improved.after !== null ? `; ${round(t.improved.before)} → ${round(t.improved.after)}` : ""}` : null,
      good: t.settled === "keep" ? true : t.settled === "drop" ? false : null });
  }
  rows.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

  const callsWorked = i.calls.filter((c) => c.result === "worked").length, callsScored = i.calls.filter((c) => c.result === "worked" || c.result === "didnt").length;
  const judged = rows.filter((r) => r.kind === "change" && r.result !== EVAL_WORD.insufficient);
  const totals = {
    callsWorked, callsScored, hitRate: callsScored ? Math.round((callsWorked / callsScored) * 100) : null,
    changesWorked: judged.filter((r) => r.good).length, changesJudged: judged.length,
    kept: rows.filter((r) => r.kind === "commitment" && r.result === "Kept").length, missed: rows.filter((r) => r.kind === "commitment" && r.result === "Missed").length,
    testsKept: rows.filter((r) => r.kind === "habit" && r.result === "Kept").length, testsDropped: rows.filter((r) => r.kind === "habit" && r.result === "Dropped").length,
  };

  const tryBetter = i.picks.filter((p) => p.read === "try").length, picksBetter = i.picks.filter((p) => p.read === "picks").length;
  const same = i.picks.filter((p) => p.read === "same").length, waiting = i.picks.filter((p) => p.read === null).length;
  const picks = { tryBetter, picksBetter, same, waiting,
    line: tryBetter + picksBetter + same ? `Try better on ${tryBetter}, your picks on ${picksBetter}, no difference on ${same} lift${tryBetter + picksBetter + same === 1 ? "" : "s"}`
      : `Too early: needs ${T.signal.minChanges} wobble changes and 6 sessions off the Try per lift` };

  // Each feature's result, before vs after it shipped (Parts 2-5).
  const bed = beds(i.nights).map((x) => ({ day: x.day, v: x.b }));
  const triesByDay = i.tries.filter((t) => t.of > 0).map((t) => ({ day: t.day, v: t.met / t.of }));
  const weekly: { day: string; v: number }[] = [];
  if (i.plannedPerWeek) {
    const days = new Set(i.sessionDays);
    // Whole weeks counted from the ship day: after = weeks starting on or after it and ended by `through`,
    // before = the 8 weeks ending the day before it. No week straddles the ship day.
    const week = (d: string) => { let n = 0; for (let k = 0; k < 7; k++) if (days.has(addDays(d, k))) n++; return { day: d, v: n / i.plannedPerWeek! }; };
    for (let d: string = SHIPPED.week; addDays(d, 6) <= i.through; d = addDays(d, 7)) weekly.push(week(d));
    for (let d = addDays(SHIPPED.week, -7); d >= addDays(SHIPPED.week, -56); d = addDays(d, -7)) weekly.push(week(d));
  }
  const features: FeatureRow[] = [
    beforeAfter({ feature: "Tonight (bedtime)", shipped: SHIPPED.tonight, through: i.through, series: bed, unit: clock, lowerIsBetter: true, what: "nights" }),
    beforeAfter({ feature: "The gym (Try sets met)", shipped: SHIPPED.gym, through: i.through, series: triesByDay, unit: (x) => `${Math.round(x * 100)}%`, what: "sessions" }),
    i.plannedPerWeek
      ? { ...beforeAfter({ feature: "Your week (sessions done of planned)", shipped: SHIPPED.week, through: i.through, series: weekly, unit: (x) => `${Math.round(x * 100)}%`, what: "weeks", min: L.minWeeks, beforeDays: 56, stepDays: 7 }) }
      : { feature: "Your week (sessions done of planned)", shipped: SHIPPED.week, result: "Too early", line: "Needs a training split in Settings → Profile.", good: null },
    { feature: "Weekly waist", shipped: SHIPPED.waist, result: i.waistReadings >= 4 ? "Measuring" : "Too early",
      line: i.waistReadings >= 4 ? `${i.waistReadings} Sunday readings: the change is on Data → Body` : `${i.waistReadings} of 4 Sunday readings`, good: null },
  ];
  return { rows, totals, picks, features };
}

// ---------------------------------------------------------------- monthly review

export interface AreaMonth { area: string; now: string | null; before: string | null; move: Move | null; good: boolean | null; n: string }
export interface MonthlyReview {
  /** ready: both months have enough days to compare; waiting says what's missing. */
  /** The month reviewed (YYYY-MM) and the one before. */
  month: string; prev: string;
  ready: boolean; waiting: string | null;
  areas: AreaMonth[];
  wins: string[];
  calls: { worked: number; scored: number };
  slipped: string | null;
}
const MONTH_NAME = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const monthOf = (d: string) => d.slice(0, 7);
const firstOf = (m: string) => `${m}-01`;
const prevMonth = (m: string) => monthOf(addDays(firstOf(m), -1));
const nextMonth = (m: string) => monthOf(addDays(firstOf(m), 32));
const inMonth = (m: string) => (d: string) => monthOf(d) === m;

export interface MonthlyInput {
  through: string; dayOne: string;
  nights: Night[]; rhr: DayValue[]; steps: DayValue[]; protein: DayValue[]; proteinTarget: number | null;
  sessionDays: string[]; lifts: LiftSummary[]; calls: CallRow[]; tests: HabitTest[];
}

/** The last full month vs the one before (from the 1st), each area up / down only past the noise. */
export function monthlyReview(i: MonthlyInput): MonthlyReview {
  const month = prevMonth(monthOf(addDays(i.through, 1))), prev = prevMonth(month);
  const a = inMonth(month), b = inMonth(prev);
  // Days of a month on or after day one.
  const daysIn = (m: string) => {
    const from = firstOf(m) < i.dayOne ? i.dayOne : firstOf(m), to = firstOf(nextMonth(m));
    return Math.max(0, Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 864e5));
  };
  const ok = (m: string) => daysIn(m) >= L.minMonthDays && daysIn(prevMonth(m)) >= L.minMonthDays;
  const ready = ok(month), shown = daysIn(month) >= L.minMonthDays;
  let first = monthOf(i.dayOne);
  for (let k = 0; k < 24 && daysIn(first) < L.minMonthDays; k++) first = nextMonth(first);
  let firstCmp = first;
  for (let k = 0; k < 24 && !ok(firstCmp); k++) firstCmp = nextMonth(firstCmp);
  const waiting = !shown ? `The first review (${MONTH_NAME(first)}) arrives ${dayLabel(firstOf(nextMonth(first)))}.`
    : !ready ? `${MONTH_NAME(prev)} has under ${L.minMonthDays} days, so nothing is compared yet; the first month-vs-month read arrives ${dayLabel(firstOf(nextMonth(firstCmp)))}.` : null;

  const series = (xs: { day: string; v: number }[], name: string, fmt: (x: number) => string, lowerIsBetter = false): AreaMonth => {
    const now = xs.filter((x) => a(x.day)).map((x) => x.v), before = xs.filter((x) => b(x.day)).map((x) => x.v);
    const move = moved(before, now);
    return { area: name, now: now.length ? fmt(mean(now)) : null, before: before.length ? fmt(mean(before)) : null, move,
      good: move === null || move === "same" ? null : (move === "down") === lowerIsBetter, n: `${now.length} vs ${before.length} days` };
  };
  const nightsV = i.nights.map((n) => ({ day: n.day, v: Number(n.total_sleep_hr) }));
  const bedV = beds(i.nights).map((x) => ({ day: x.day, v: x.b }));
  const days = new Set(i.sessionDays);
  const weeks = (m: string) => { const out: number[] = []; let d = firstOf(m); while (monthOf(addDays(d, 6)) === m) { let n = 0; for (let k = 0; k < 7; k++) if (days.has(addDays(d, k))) n++; out.push(n); d = addDays(d, 7); } return out; };
  const wNow = weeks(month), wBefore = weeks(prev);
  const sessMove = moved(wBefore, wNow, 3);
  const liftsUp = i.lifts.map((l) => {
    const bar = l.signal.typicalPct === null ? null : Math.max(l.signal.typicalPct * T.signal.beyond, T.signal.floorPct);
    const best = (f: (d: string) => boolean) => Math.max(0, ...l.exposures.filter((e) => !e.flag && f(e.day)).map((e) => e.e1rm));
    const now = best(a), before = best(b);
    if (!now || !before || bar === null) return null;
    const pct = ((now - before) / before) * 100;
    return Math.abs(pct) < bar ? "same" : pct > 0 ? "up" : "down";
  }).filter((x): x is Move => x !== null);
  const up = liftsUp.filter((x) => x === "up").length, down = liftsUp.filter((x) => x === "down").length;
  const areas: AreaMonth[] = [
    { area: "Lifts (best e1RM, past each lift's wobble)", now: liftsUp.length ? `${up} up, ${down} down` : null, before: null,
      move: liftsUp.length ? (up > down ? "up" : down > up ? "down" : "same") : null, good: liftsUp.length && up !== down ? up > down : null, n: `${liftsUp.length} lifts` },
    { area: "Sessions a week", now: wNow.length ? String(round(mean(wNow))) : null, before: wBefore.length ? String(round(mean(wBefore))) : null, move: sessMove,
      good: sessMove === "up" ? true : sessMove === "down" ? false : null, n: `${wNow.length} vs ${wBefore.length} weeks` },
    series(nightsV, "Sleep", (x) => `${round(x)} h`),
    series(bedV, "Bedtime", clock, true),
    series(i.rhr.map((x) => ({ day: x.day, v: Number(x.value) })), "Resting HR", (x) => `${Math.round(x)} bpm`, true),
    series(i.steps.map((x) => ({ day: x.day, v: Number(x.value) })), "Steps", (x) => Math.round(x).toLocaleString("en-US")),
    ...(i.proteinTarget ? [series(i.protein.map((x) => ({ day: x.day, v: Number(x.value) >= i.proteinTarget! ? 1 : 0 })), "Protein target hit", (x) => `${Math.round(x * 100)}%`)] : []),
  ];
  const calls = i.calls.filter((c) => a(c.evaluated_on ?? c.check_on));
  const slippedArea = ready ? areas.find((x) => x.good === false) : undefined;
  return {
    // Until both months have enough days, show this month's values only: no read, no "before".
    month, prev, ready, waiting, areas: !shown ? [] : ready ? areas : areas.map((x) => ({ ...x, before: null, move: null, good: null, now: x.area.startsWith("Lifts") ? null : x.now })),
    wins: monthWins(i, month),
    calls: { worked: calls.filter((c) => c.result === "worked").length, scored: calls.filter((c) => c.result === "worked" || c.result === "didnt").length },
    slipped: !ready ? null : slippedArea ? `${slippedArea.area}: ${slippedArea.before} → ${slippedArea.now}` : "None slipped past the noise.",
  };
}

/** Top 3 wins of a month: calls that worked, habit tests kept, then the biggest PRs (the one PR rule, prExposures: ADR-047, ADR-095). */
function monthWins(i: MonthlyInput, month: string): string[] {
  const a = inMonth(month);
  const out = [
    ...i.calls.filter((c) => c.result === "worked" && a(c.evaluated_on ?? c.check_on)).map((c) => `${dayLabel(c.evaluated_on ?? c.check_on)}: the call worked: ${c.action}`),
    ...i.tests.filter((t) => t.settled === "keep" && a(t.checkOn)).map((t) => `${dayLabel(t.checkOn)}: kept the habit ${t.name}`),
  ];
  const prs: { day: string; pct: number; text: string }[] = [];
  for (const l of i.lifts) {
    const judged = l.exposures.filter((e) => !e.flag && e.day >= i.dayOne);
    for (const e of prExposures(l.exposures, i.dayOne)) {
      if (!a(e.day)) continue;
      const k = judged.indexOf(e);
      const before = Math.max(...judged.slice(bestFrom(judged, k - 1), k).map((p) => p.bestSet.load));
      prs.push({ day: e.day, pct: (e.bestSet.load - before) / before, text: `${dayLabel(e.day)}: ${l.exercise} PR, ${round(e.bestSet.weight)} × ${e.bestSet.reps}` });
    }
  }
  prs.sort((x, y) => y.pct - x.pct);
  return [...out, ...prs.map((p) => p.text)].slice(0, 3);
}

/** The review as an Obsidian note (`Coach/Monthly/<YYYY-MM>.md`). Health only. */
export function monthlyMarkdown(r: MonthlyReview): string {
  const lines = [`---`, `type: coach-monthly`, `month: ${r.month}`, `---`, `# ${MONTH_NAME(r.month)} vs ${MONTH_NAME(r.prev)}`, ``];
  if (!r.areas.length) return [...lines, r.waiting ?? "", ``].join("\n");
  if (r.waiting) lines.push(r.waiting, ``);
  lines.push(`| Area | ${MONTH_NAME(r.prev)} | ${MONTH_NAME(r.month)} | Read | n |`, `|---|---|---|---|---|`);
  for (const x of r.areas) lines.push(`| ${x.area} | ${x.before ?? "—"} | ${x.now ?? "—"} | ${x.move === null ? "Too little data" : x.move === "same" ? "Same" : x.good ? "Better" : "Worse"} | ${x.n} |`);
  lines.push(``, `## Top wins`, ...(r.wins.length ? r.wins.map((w) => `- ${w}`) : ["- None this month."]), ``,
    `## Calls`, `${r.calls.worked} of ${r.calls.scored} scored calls worked.`, ``, `## Slipped`, r.slipped ?? "", ``);
  return lines.join("\n");
}
