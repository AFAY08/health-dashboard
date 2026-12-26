/**
 * Fatigue / deload: 3+ lifts that dropped vs their previous exposure within the last 7 days,
 * together with resting HR > 1 SD above its 28-day baseline or a 7-day sleep average under 7 h.
 * v7's own GLOBAL STALL (half or more grooved movements stalled, or the number progressing falling
 * 3 weeks in a row) also fires it.
 */
import { addDays } from "../../time";
import { wobbleBar } from "../lifts";
import { T } from "./config";
import { dropped, restShort } from "./regression";
import type { Detector, DetectorInput, Flag } from "./types";
import { between, ev, flag, mean, r1, stdev } from "./util";

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  const weekFrom = addDays(i.through, -7);
  const down: string[] = [], shortRest: string[] = [];
  for (const [exercise, l] of i.lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    if (ex.length <= T.calibrationExposures) continue;
    const last = ex.at(-1)!, prev = ex.at(-2)!;
    if (!(last.day > weekFrom && dropped(last, prev))) continue;
    // A drop on short rest is the rest, not fatigue.
    (restShort(ex, ex.length - 1) ? shortRest : down).push(exercise);
  }
  const long = slowerSessions(i, weekFrom);
  const grooved = i.movements.filter((m) => m.grooved);
  const halfStalled = grooved.length >= 2 && grooved.filter((m) => m.status === "stalled").length * 2 >= grooved.length;
  // v7 Part 8 GLOBAL STALL has a second clause: grooved movements progressing falls 3 weeks in a row (SQL v7_global).
  const weeks = i.global?.progressing_by_week ?? [];
  const fellStall = i.global?.progressing_fell_3_weeks === true;
  const globalStall = halfStalled || fellStall;

  const rhr7 = mean(between(i.rhr, weekFrom, i.through).map((r) => r.value));
  const base = between(i.rhr, addDays(weekFrom, -28), weekFrom).map((r) => r.value);
  const bm = mean(base), bs = stdev(base);
  const rhrHigh = rhr7 !== null && bm !== null && bs !== null && rhr7 > bm + T.fatigue.rhrSd * bs;
  const sleep7 = mean(between(i.nights, weekFrom, i.through).map((n) => Number(n.total_sleep_hr)));
  const sleepLow = sleep7 !== null && sleep7 < T.fatigue.sleep7MinHr;

  const userRule = down.length >= T.fatigue.liftsRegressingInWeek && (rhrHigh || sleepLow || !!long);
  if (!userRule && !globalStall) {
    const w = fatigueWatch(i, weekFrom, bm, bs);
    if (w) flags.push(w);
    return { flags };
  }
  const preBaseline = base.length && between(i.rhr, addDays(weekFrom, -28), weekFrom).some((r) => r.day < i.dayOne);
  flags.push(flag(i, {
    key: "fatigue", detector: "fatigue", area: "recovery", severity: "high", confidence: userRule && globalStall ? "high" : "medium",
    title: halfStalled ? `Global stall: ${grooved.filter((m) => m.status === "stalled").length} of ${grooved.length} grooved lifts stalled`
      : fellStall ? `Global stall: grooved lifts progressing fell 3 weeks in a row${weeks.length ? ` (${weeks.map((w) => w.grooved_progressing).join(" → ")})` : ""}` : `${down.length} lifts dropped this week, with ${rhrHigh ? "resting HR up" : sleepLow ? "short sleep" : "slower sessions"}`,
    evidence: ev([
      { label: "Lifts down vs last exposure (7 days)", value: down.length ? down.join(", ") : "none" },
      ...(rhr7 !== null ? [{ label: "Resting HR 7-day avg", value: r1(rhr7), unit: "bpm", baseline: bm === null ? null : `${r1(bm)} ± ${r1(bs ?? 0)}` }] : []),
      ...(sleep7 !== null ? [{ label: "Sleep 7-day avg", value: r1(sleep7), unit: "h", baseline: T.fatigue.sleep7MinHr }] : []),
      ...(long ? [{ label: "Workout minutes per working set (7 days)", value: r1(long.recent), unit: "min", baseline: r1(long.base) }] : []),
      ...(shortRest.length ? [{ label: "Not counted (short rest)", value: shortRest.join(", ") }] : []),
    ], down.length + grooved.length, weekFrom, i.through, preBaseline ? "Resting HR baseline includes pre-day-one data (low confidence)." : undefined),
    action: "Take a deload week (see Proposed changes), then resume the plan.",
    due: `before the next session (${i.today})`, auto_apply: false, impact: 0.9, magnitude: down.length,
    proposal: { key: "deload", kind: "deload", size: "big", title: "Deload next week: same exercises and weights, 1 working set each, stop at 2 RIR",
      detail: "v7 Part 5 step 3: a global signal gets a global response (rest), not per-muscle cuts. The deload format itself is a derivation; v7 doesn't define one.",
      metric: "progressing_lifts", direction: "up", baseline: i.movements.filter((m) => m.status === "progressing" || m.status === "add_weight").length },
  }));
  return { flags };
}

/**
 * Fatigue watch (refine 2, Part 1): one flag, facts only (no proposal, never a load change), when 3+ lifts
 * dropped past their own wobble (T.signal, as the Submit summary reads a lift) within 7 days, or resting HR
 * sat past its own wobble (above the 28-day baseline + T.fatigue.rhrSd SD) on 3+ mornings in the last 7 with
 * at least one lift down past its wobble. A drop on short rest doesn't count. Only when the deload flag didn't fire.
 */
export function fatigueWatch(i: DetectorInput, weekFrom: string, bm: number | null, bs: number | null): Flag | null {
  const downPast: string[] = [];
  for (const [exercise, l] of i.lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    const last = ex.at(-1);
    if (!last || last.day <= weekFrom || l.signal.read !== "down" || l.rest.withinUsual === false) continue;
    if (restShort(ex, ex.length - 1)) continue;
    downPast.push(`${exercise} ${l.signal.lastPct}% (past its ±${r1(wobbleBar(l.signal.typicalPct) as number)}% wobble)`);
  }
  const base = between(i.rhr, addDays(weekFrom, -28), weekFrom);
  const high = bm !== null && bs !== null && base.length >= T.fatigue.watchMinBaseMornings
    ? between(i.rhr, weekFrom, i.through).filter((r) => r.value > bm + T.fatigue.rhrSd * bs) : [];
  const byLifts = downPast.length >= T.fatigue.watchLifts;
  const byRhr = high.length >= T.fatigue.watchRhrMornings && downPast.length >= 1;
  if (!byLifts && !byRhr) return null;
  return flag(i, {
    key: "fatigue_watch", detector: "fatigue", area: "recovery", severity: "medium", confidence: byLifts && byRhr ? "high" : "medium",
    title: byLifts ? `Fatigue watch: ${downPast.length} lifts down past their wobble this week` : `Fatigue watch: resting HR up ${high.length} mornings, with a lift down`,
    evidence: ev([
      { label: "Lifts down past their wobble (7 days)", value: downPast.length ? downPast.join(", ") : "none" },
      ...(bm !== null ? [{ label: "Mornings resting HR past its wobble (7 days)", value: high.length ? high.map((r) => `${r.day.slice(5)} ${r1(r.value)}`).join(", ") : "none", unit: "bpm", baseline: `${r1(bm)} ± ${r1(bs ?? 0)}` }] : []),
    ], downPast.length + high.length, weekFrom, i.through),
    action: "Facts only: go by RIR and don't chase a PR next session; v7 sets the loads.",
    due: `next session (${i.today} or later)`, auto_apply: false, impact: 0.5, magnitude: downPast.length + high.length,
  });
}

/**
 * Workout clock as a fatigue signal: minutes per working set in the last 7 days vs the 28 days
 * before (dashboard sessions with a duration). Per set, so a bigger session isn't "slower".
 * Only ever supports the lifts-down rule; it never fires the flag on its own.
 */
export function slowerSessions(i: DetectorInput, weekFrom: string): { recent: number; base: number } | null {
  const sets = new Map<string, number>();
  for (const s of i.sets) if (!s.is_warmup) sets.set(s.session_id, (sets.get(s.session_id) ?? 0) + 1);
  const per = (from: string, to: string) => i.sessions
    .filter((s) => s.day > from && s.day <= to && s.duration_min && sets.get(s.session_id))
    .map((s) => (s.duration_min as number) / (sets.get(s.session_id) as number));
  const recent = per(weekFrom, i.through), base = per(addDays(weekFrom, -28), weekFrom);
  if (recent.length < T.fatigue.minSessions || base.length < T.fatigue.minBaseSessions) return null;
  const r = mean(recent)!, b = mean(base)!;
  return r > b * (1 + T.fatigue.minPerSetUp) ? { recent: r, base: b } : null;
}

export const fatigue: Detector = {
  key: "fatigue", area: "recovery", file: "src/lib/coach/detectors/fatigue.ts", run,
  doc: {
    looks: "Lifts that dropped vs their previous exposure in the last 7 days; resting HR; sleep; workout clock (minutes per working set); v7 global stall.",
    rule: `${T.fatigue.liftsRegressingInWeek}+ lifts down in the last 7 days (a drop on rest ${T.rest.shortByMin}+ min shorter than usual doesn't count) AND (resting HR 7-day avg > 28-day baseline + ${T.fatigue.rhrSd} SD OR sleep 7-day avg < ${T.fatigue.sleep7MinHr} h OR workouts ${Math.round(T.fatigue.minPerSetUp * 100)}%+ longer per working set than the 28 days before, with ${T.fatigue.minSessions}+ recent and ${T.fatigue.minBaseSessions}+ earlier timed sessions). Also fires on v7 GLOBAL STALL: half or more grooved movements stalled, or the number progressing falling 3 weeks in a row (SQL v7_global).`,
    action: `Propose a deload week (big change). Otherwise a fatigue watch (facts only, no proposal): ${T.fatigue.watchLifts}+ lifts down past their own wobble in 7 days, or resting HR past its wobble on ${T.fatigue.watchRhrMornings}+ of the last 7 mornings with a lift down.`,
    source: "Owner's rule + v7 Part 5 step 3 / Part 8 GLOBAL STALL. Deload format and the workout-clock signal are derivations.",
  },
};
