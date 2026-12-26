/**
 * The week in numbers (ADR-088): the weekly review's scorecard, computed by code so the coach copies it instead of
 * counting sets, averaging nights and working out e1RM changes by hand from the input (an early review
 * did all of that itself, calorie estimates included). The week is the review's own: Monday to Sunday, as the
 * submit stores it (`date_trunc('week', through)`), holding `through`; the run that closes a week (through =
 * Sunday) sees it whole, any other run sees the week so far.
 *
 * Each line says what it compares and how many days or sessions:
 * - lifts: each lift's last comparable session this week vs its last before the week, up or down only past its own
 *   wobble (1.5x its usual move, at least 1%: the monthly review's bar), not compared when rest moved past 1 min;
 * - nights, resting HR and steps: this week vs last, a Welch test (T.ledger.z) with at least 3 values a side;
 * - bodyweight: the smoothed trend and the weigh-ins, never a verdict (ADR-045): the gate's line instead.
 * Health only: no money, no business, no calorie numbers. Pure.
 */
import { T } from "./detectors/config";
import type { CallRow } from "./call";
import type { CommitmentEvidence } from "./commitments";
import type { NutritionDay } from "./detectors/types";
import { prExposures, type Exposure, type LiftSummary } from "./lifts";
import type { Commitment, DayValue, Night, SessionNote, SetRow } from "./types";
import type { WeightTrend } from "./weight";
import { bedtimeMinutes, bedtimeTargetMin } from "../sleep";
import { median } from "../stats";
import { addDays, dayLabel } from "../time";
import { underCap } from "../workout";

/** Fewer values than this on either side: the numbers are said, never a direction. */
const MIN_SIDE = 3;

export type WeekMove = "up" | "down" | "same";
export interface WeekLift { exercise: string; from: string; to: string; pct: number; move: WeekMove }
export interface WeekReview {
  from: string; to: string;
  /** The whole week is in (the run that closes it). */
  complete: boolean;
  /** "Week Mon Dec 7 - Sun Dec 13 (days 11-17)" */
  label: string;
  sessions: { done: number; planned: number | null; workingSets: number; avgRir: number | null; medianMin: number | null; line: string };
  lifts: { up: WeekLift[]; same: WeekLift[]; down: WeekLift[]; notCompared: { exercise: string; why: string }[]; line: string };
  tries: { met: number; of: number; underCap: number; line: string | null };
  prs: string[];
  weight: { line: string };
  sleep: { avg: number | null; prevAvg: number | null; n: number; prevN: number; move: WeekMove | null; line: string | null };
  bedtime: { median: string | null; prevMedian: string | null; afterTarget: number; n: number; line: string | null };
  rhr: { avg: number | null; prevAvg: number | null; move: WeekMove | null; line: string | null };
  steps: { avg: number | null; prevAvg: number | null; atTarget: number; n: number; move: WeekMove | null; line: string | null };
  protein: { hit: number; counted: number; line: string | null };
  commitments: { kept: number; missed: number; open: number; line: string | null };
  calls: { worked: number; didnt: number; line: string | null };
  /** The scorecard in order, each line ready to copy into the weekly review. */
  lines: string[];
}

export interface WeekInput {
  through: string; dayOne: string;
  lifts: LiftSummary[]; sets: SetRow[]; sessions: SessionNote[];
  /** Weekday (0 = Sunday) → the day type the split trains then. */
  schedule: Map<number, string>;
  nights: Night[]; rhr: DayValue[]; steps: DayValue[]; nutrition: NutritionDay[];
  sleepTarget: number | null; bedtimeTarget: string | null; stepsTarget: number | null; proteinTarget: number | null;
  weight: WeightTrend;
  /** The weight gate's earliest day (`coach.unlocks`), when it waits. */
  weightArrives: string | null;
  /** Try attempts per session (coach.tryTrack's). */
  tries: { exercise: string; day: string; met: number; of: number; under_cap?: number }[];
  commitments: Commitment[]; effective: Record<string, Commitment["status"]>; evidence: Record<string, CommitmentEvidence>; chores: string[];
  calls: CallRow[];
}

/** Monday of the week holding `day` (SQL `date_trunc('week', day)`). */
export function reviewWeekStart(day: string): string {
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((wd + 6) % 7));
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const variance = (xs: number[]) => { const m = avg(xs)!; return xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1); };
const clock = (m: number) => { const x = Math.round(m) % 1440; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));
const top = (e: Exposure) => `${fmtW(e.topWeight)} × ${e.repsAtTop.join("/")}`;
const signed = (x: number) => `${x > 0 ? "+" : ""}${r1(x)}%`;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 864e5);

/** Welch's test (T.ledger.z), with at least MIN_SIDE values a side; null when either side is short. */
export function weekMove(before: number[], after: number[]): WeekMove | null {
  if (before.length < MIN_SIDE || after.length < MIN_SIDE) return null;
  const se = Math.sqrt(variance(before) / before.length + variance(after) / after.length);
  const d = avg(after)! - avg(before)!;
  if (se === 0) return d === 0 ? "same" : d > 0 ? "up" : "down";
  return Math.abs(d) / se >= T.ledger.z ? (d > 0 ? "up" : "down") : "same";
}

const moveWord = (m: WeekMove | null, upIsGood: boolean) =>
  m === null ? "too few days to compare" : m === "same" ? "within the usual wobble" : (m === "up") === upIsGood ? "better, past the wobble" : "worse, past the wobble";

export function weekReview(i: WeekInput): WeekReview {
  const from = reviewWeekStart(i.through), to = addDays(from, 6);
  const end = i.through < to ? i.through : to;
  const pFrom = addDays(from, -7), pTo = addDays(from, -1);
  const inW = (d: string) => d >= from && d <= end && d >= i.dayOne;
  const inP = (d: string) => d >= pFrom && d <= pTo && d >= i.dayOne;
  const complete = i.through >= to;
  const dayNo = (d: string) => days(i.dayOne, d) + 1;
  const label = `Week ${dayLabel(from)} - ${dayLabel(to)} (days ${Math.max(1, dayNo(from))}-${dayNo(to)})${complete ? "" : `, so far through ${dayLabel(end)}`}`;

  // ---- sessions
  const working = i.sets.filter((s) => !s.is_warmup && inW(s.day));
  const sessionDays = [...new Set(working.map((s) => s.day))].sort();
  const byDay = sessionDays.map((d) => `${working.find((s) => s.day === d)!.day_name} ${dayLabel(d)}`);
  let planned = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (d >= i.dayOne && i.schedule.has(new Date(`${d}T12:00:00Z`).getUTCDay())) planned++;
  const rirs = working.map((s) => s.rir).filter((x): x is number => x !== null && Number.isFinite(Number(x))).map(Number);
  const avgRir = rirs.length ? r1(avg(rirs)!) : null;
  const mins = i.sessions.filter((s) => inW(s.day) && s.duration_min != null && Number.isFinite(Number(s.duration_min))).map((s) => Number(s.duration_min));
  const medianMin = mins.length ? Math.round(median(mins)!) : null;
  const sessionsLine = `Sessions: ${sessionDays.length}${i.schedule.size ? ` of ${planned} on the split` : ""}${byDay.length ? ` (${byDay.join(", ")})` : ""}. `
    + `${working.length} working sets${avgRir !== null ? `, average RIR ${avgRir}` : ""}`
    + `${medianMin !== null ? `, sessions ${mins.length > 1 ? `${Math.round(Math.min(...mins))}-${Math.round(Math.max(...mins))} min (median ${medianMin})` : `${medianMin} min`}` : ""}.`;

  // ---- lifts: last comparable session this week vs the last one before it, past the lift's own wobble
  const up: WeekLift[] = [], same: WeekLift[] = [], down: WeekLift[] = [];
  const notCompared: { exercise: string; why: string }[] = [];
  for (const l of i.lifts) {
    const now = l.exposures.filter((e) => !e.flag && inW(e.day)).at(-1);
    if (!now) { if (l.exposures.some((e) => inW(e.day))) notCompared.push({ exercise: l.exercise, why: "flagged not comparable" }); continue; }
    const before = l.exposures.filter((e) => !e.flag && e.day < from && e.day >= i.dayOne).at(-1);
    if (!before) { notCompared.push({ exercise: l.exercise, why: "first week" }); continue; }
    if (l.signal.typicalPct === null) { notCompared.push({ exercise: l.exercise, why: "its usual wobble isn't known yet" }); continue; }
    if (now.restMedian !== null && before.restMedian !== null && Math.abs(now.restMedian - before.restMedian) > T.rest.toleranceMin) {
      notCompared.push({ exercise: l.exercise, why: `rest moved (${r1(before.restMedian)} → ${r1(now.restMedian)} min)` }); continue;
    }
    const pct = ((now.e1rm - before.e1rm) / before.e1rm) * 100;
    const bar = Math.max(l.signal.typicalPct * T.signal.beyond, T.signal.floorPct);
    const row: WeekLift = { exercise: l.exercise, from: top(before), to: top(now), pct: r1(pct), move: Math.abs(pct) < bar ? "same" : pct > 0 ? "up" : "down" };
    (row.move === "up" ? up : row.move === "down" ? down : same).push(row);
  }
  const named = (xs: WeekLift[]) => xs.map((x) => `${x.exercise} ${x.from} → ${x.to} (${signed(x.pct)})`).join("; ");
  const judged = up.length + same.length + down.length;
  const liftsLine = judged
    ? `Lifts vs last week (past each lift's wobble): ${up.length} up, ${same.length} same, ${down.length} down.${up.length ? ` Up: ${named(up)}.` : ""}${down.length ? ` Down: ${named(down)}.` : ""}`
      + `${notCompared.length ? ` Not compared: ${notCompared.map((x) => `${x.exercise} (${x.why})`).join(", ")}.` : ""}`
    : `Lifts vs last week: none to compare yet${notCompared.length ? ` (${notCompared.map((x) => `${x.exercise}: ${x.why}`).join(", ")})` : ""}.`;

  // ---- Try numbers and PRs
  const tw = i.tries.filter((t) => inW(t.day) && t.of > 0);
  const met = tw.reduce((a, t) => a + t.met, 0), of = tw.reduce((a, t) => a + t.of, 0), underCap = tw.reduce((a, t) => a + (t.under_cap ?? 0), 0);
  const triesLine = of ? `Try numbers: met ${met} of ${of} sets${underCap ? ` (${underCap} under the 1 RIR cap, never met)` : ""}.` : null;
  // A capped lift's PR made with a set under the 1 RIR cap is named apart, never a win (ADR-086).
  const capBroken = underCapSessions(i.sets);
  const best = new Map<string, { day: string; text: string }>();
  for (const l of i.lifts) for (const e of prExposures(l.exposures, i.dayOne)) {
    if (!inW(e.day)) continue;
    const cur = best.get(l.exercise);
    const broke = capBroken.has(`${l.exercise}|${e.session_id}`);
    if (!cur || e.day >= cur.day) best.set(l.exercise, { day: e.day, text: `${l.exercise} ${fmtW(e.bestSet.weight)} × ${e.bestSet.reps} (${dayLabel(e.day).split(" ")[0]}${broke ? ", under the 1 RIR cap: not a win" : ""})` });
  }
  const prs = [...best.values()].sort((a, b) => b.day.localeCompare(a.day)).map((p) => p.text);

  // ---- bodyweight: numbers and the gate, never a verdict (ADR-045)
  const series = i.weight.series.filter((p) => p.scale !== null && p.trend !== null);
  const wNow = series.filter((p) => inW(p.day)), wPrev = series.filter((p) => inP(p.day));
  const gateLine = i.weight.gate.ready
    ? i.weight.verdict === "too_close" ? "too close to call against the goal" : i.weight.verdict ? `${i.weight.verdict} the goal rate (95% range excludes it)` : "no goal rate set"
    : `no verdict yet: ${i.weight.gate.have} of ${i.weight.gate.need} weigh-ins since day one${i.weightArrives ? `, ${dayLabel(i.weightArrives)} at the earliest` : ""}`;
  const weightLine = wNow.length
    ? `Bodyweight: trend ${wPrev.length ? `${wPrev.at(-1)!.trend!.toFixed(1)} → ` : ""}${wNow.at(-1)!.trend!.toFixed(1)} lb (${wNow.length} weigh-in${wNow.length === 1 ? "" : "s"} this week${wPrev.length ? `, ${wPrev.length} the week before` : ""}); ${gateLine}.`
    : `Bodyweight: no weigh-ins this week; ${gateLine}.`;

  // ---- sleep and bedtime (nights by the morning you wake)
  const one = new Map<string, Night>();
  for (const n of i.nights) { const h = Number(n.total_sleep_hr); if (!Number.isFinite(h) || h <= 0) continue; const had = one.get(n.day); if (!had || h > Number(had.total_sleep_hr)) one.set(n.day, n); }
  const nights = [...one.values()];
  const hNow = nights.filter((n) => inW(n.day)).map((n) => Number(n.total_sleep_hr)), hPrev = nights.filter((n) => inP(n.day)).map((n) => Number(n.total_sleep_hr));
  const sleepMove = weekMove(hPrev, hNow);
  const atTarget = i.sleepTarget ? hNow.filter((h) => h >= i.sleepTarget!).length : 0;
  const sleepLine = hNow.length
    ? `Sleep: ${r1(avg(hNow)!)} h a night (${hNow.length} nights${i.sleepTarget ? `, ${atTarget} at ${i.sleepTarget} h` : ""})${hPrev.length ? ` vs ${r1(avg(hPrev)!)} h the week before (${hPrev.length}): ${moveWord(sleepMove, true)}` : ""}.`
    : null;
  const bNow = nights.filter((n) => inW(n.day) && n.sleep_start).map((n) => bedtimeMinutes(n.sleep_start!));
  const bPrev = nights.filter((n) => inP(n.day) && n.sleep_start).map((n) => bedtimeMinutes(n.sleep_start!));
  const bt = bedtimeTargetMin(i.bedtimeTarget);
  const after = bt === null ? 0 : bNow.filter((m) => m > bt).length;
  const bMed = bNow.length ? clock(median(bNow)!) : null, bPrevMed = bPrev.length ? clock(median(bPrev)!) : null;
  const bedLine = bMed
    ? `Bedtime: median ${bMed}${bt !== null ? `, ${after} of ${bNow.length} nights after ${clock(bt)}` : ""}${bPrevMed ? ` (the week before: ${bPrevMed})` : ""}.`
    : null;

  // ---- resting HR, steps, protein
  const rNow = i.rhr.filter((x) => inW(x.day) && Number.isFinite(Number(x.value))).map((x) => Number(x.value));
  const rPrev = i.rhr.filter((x) => inP(x.day) && Number.isFinite(Number(x.value))).map((x) => Number(x.value));
  const rMove = weekMove(rPrev, rNow);
  const rhrLine = rNow.length ? `Resting HR: ${Math.round(avg(rNow)!)} bpm (${rNow.length} days)${rPrev.length ? ` vs ${Math.round(avg(rPrev)!)} the week before: ${moveWord(rMove, false)}` : ""}.` : null;
  const sNow = i.steps.filter((x) => inW(x.day) && Number.isFinite(Number(x.value))).map((x) => Number(x.value));
  const sPrev = i.steps.filter((x) => inP(x.day) && Number.isFinite(Number(x.value))).map((x) => Number(x.value));
  const sMove = weekMove(sPrev, sNow);
  const sAt = i.stepsTarget ? sNow.filter((v) => v >= i.stepsTarget!).length : 0;
  const n0 = (x: number) => Math.round(x).toLocaleString("en-US");
  const stepsLine = sNow.length
    ? `Steps: ${n0(avg(sNow)!)} a day (${sNow.length} days${i.stepsTarget ? `, ${sAt} at ${n0(i.stepsTarget)}` : ""})${sPrev.length ? ` vs ${n0(avg(sPrev)!)} the week before: ${moveWord(sMove, true)}` : ""}.`
    : null;
  const food = i.nutrition.filter((d) => inW(d.day) && d.status !== "incomplete" && d.protein !== null && Number.isFinite(Number(d.protein)));
  const pHit = i.proteinTarget ? food.filter((d) => Number(d.protein) >= i.proteinTarget!).length : 0;
  const proteinLine = i.proteinTarget && food.length
    ? `Protein: ${pHit} of ${food.length} fully logged days at ${i.proteinTarget} g (average ${Math.round(avg(food.map((d) => Number(d.protein)))!)} g).` : null;

  // ---- commitments (a commitment belongs to the week of its last day covered) and calls scored this week
  const chores = new Set(i.chores);
  const cs = i.commitments.filter((c) => !chores.has(c.id) && c.status !== "dropped" && inWeekRange(addDays(c.check_on, -1), from, to));
  const st = (c: Commitment) => i.effective[c.id] ?? c.status;
  const kept = cs.filter((c) => st(c) === "done"), missed = cs.filter((c) => st(c) === "missed" || st(c) === "skipped"), open = cs.filter((c) => st(c) === "open");
  const cLine = (c: Commitment) => `${c.text}${i.evidence[c.id]?.line ? ` (${i.evidence[c.id].line})` : ""}`;
  const commitLine = cs.length
    ? `Commitments: ${kept.length} kept, ${missed.length} missed${open.length ? `, ${open.length} still running` : ""}. ${[...kept.map((c) => `Kept: ${cLine(c)}`), ...missed.map((c) => `Missed: ${cLine(c)}`), ...open.map((c) => `Running: ${cLine(c)}`)].join("; ")}.`
    : null;
  // A call belongs to the week of its last day covered (check_on is the morning after), like Data → Progress.
  const scored = i.calls.filter((c) => inWeekRange(addDays(c.check_on, -1), from, to) && (c.result === "worked" || c.result === "didnt"));
  const worked = scored.filter((c) => c.result === "worked").length;
  const callsLine = scored.length ? `Calls scored: ${worked} of ${scored.length} worked (${scored.map((c) => `${c.result === "worked" ? "worked" : "didn't"}: ${c.action}`).join("; ")}).` : null;

  const lines = [label, sessionsLine, liftsLine, triesLine, prs.length ? `PRs: ${prs.join("; ")}.` : null, weightLine, sleepLine, bedLine, rhrLine, stepsLine, proteinLine, commitLine, callsLine]
    .filter((x): x is string => !!x);
  return {
    from, to, complete, label,
    sessions: { done: sessionDays.length, planned: i.schedule.size ? planned : null, workingSets: working.length, avgRir, medianMin, line: sessionsLine },
    lifts: { up, same, down, notCompared, line: liftsLine },
    tries: { met, of, underCap, line: triesLine },
    prs,
    weight: { line: weightLine },
    sleep: { avg: hNow.length ? r1(avg(hNow)!) : null, prevAvg: hPrev.length ? r1(avg(hPrev)!) : null, n: hNow.length, prevN: hPrev.length, move: sleepMove, line: sleepLine },
    bedtime: { median: bMed, prevMedian: bPrevMed, afterTarget: after, n: bNow.length, line: bedLine },
    rhr: { avg: rNow.length ? Math.round(avg(rNow)!) : null, prevAvg: rPrev.length ? Math.round(avg(rPrev)!) : null, move: rMove, line: rhrLine },
    steps: { avg: sNow.length ? Math.round(avg(sNow)!) : null, prevAvg: sPrev.length ? Math.round(avg(sPrev)!) : null, atTarget: sAt, n: sNow.length, move: sMove, line: stepsLine },
    protein: { hit: pHit, counted: food.length, line: proteinLine },
    commitments: { kept: kept.length, missed: missed.length, open: open.length, line: commitLine },
    calls: { worked, didnt: scored.length - worked, line: callsLine },
    lines,
  };
}

const inWeekRange = (d: string, from: string, to: string) => d >= from && d <= to;

/** `exercise|session_id` of every session where a capped lift had a working set under the 1 RIR cap (ADR-086). */
export function underCapSessions(sets: Pick<SetRow, "exercise" | "session_id" | "is_warmup" | "rir">[]): Set<string> {
  return new Set(sets.filter((s) => !s.is_warmup && underCap(s.exercise, s.rir)).map((s) => `${s.exercise}|${s.session_id}`));
}
