/**
 * Closing the loop, one evaluator for everything the coach asks the lifter to change:
 * - `evaluateChange`: 14-28 days after a change was accepted (or auto-applied), did the metric it should
 *   move move? The result goes into Coach Memory and ranking (kindMultipliers).
 * - `judge`: today's call (ADR-046), and later habit tests: worked / didn't / too early / unscored on a check date.
 * Both measure with `measure` and compare with `compare`, so a call and a change are scored the same way.
 */
import { addDays, minutesAfterNoon } from "../../time";
import { T } from "./config";
import type { ChangeRow, DetectorInput, Evaluation } from "./types";
import { between, mean, r1 } from "./util";

/** What a metric key reads from the input: e1rm:<lift>, sets:<muscle>, progressing_lifts, sleep_total_hr, bedtime_min, resting_heart_rate, weight_body_mass, protein, or any counted metric. */
export function measure(i: DetectorInput, metric: string, from: string, to: string): { value: number | null; n: number } {
  const at = metric.indexOf(":");
  const [kind, name] = at >= 0 ? [metric.slice(0, at), metric.slice(at + 1)] : [metric, ""];
  if (kind === "e1rm") {
    // One session is noise (rounding, a bad day): judge the mean of the last three since the change.
    const ex = (i.lifts.get(name)?.exposures ?? []).filter((e) => !e.flag && e.day > from && e.day <= to);
    const last = ex.slice(-3);
    return { value: last.length ? mean(last.map((e) => e.e1rm)) : null, n: ex.length };
  }
  if (kind === "sets") {
    const c = i.coverage.filter((x) => x.muscle === name);
    return { value: c.length ? c.reduce((a, x) => a + x.working_sets_28d, 0) : null, n: c.length };
  }
  if (kind === "progressing_lifts") return { value: i.movements.filter((m) => m.status === "progressing" || m.status === "add_weight").length, n: i.movements.length };
  // A night with no sleep total loads as 0: missing, never a 0-hour night.
  const series = kind === "sleep_total_hr" ? i.nights.flatMap((n) => (Number(n.total_sleep_hr) > 0 ? [{ day: n.day, value: Number(n.total_sleep_hr) }] : []))
    : kind === "bedtime_min" ? i.nights.flatMap((n) => (n.sleep_start ? [{ day: n.day, value: minutesAfterNoon(n.sleep_start) }] : []))
    : kind === "resting_heart_rate" ? i.rhr
    : kind === "weight_body_mass" ? i.weights.filter((w) => w.day >= i.dayOne)
    : kind === "protein" ? i.nutrition.flatMap((d) => (d.protein !== null && d.status !== "incomplete" ? [{ day: d.day, value: d.protein }] : []))
    : i.metrics[kind] ?? [];
  const w = between(series, from, to).map((x) => x.value);
  return { value: mean(w), n: w.length };
}

/** Before vs after for a metric: the % change, signed so that positive is the wanted direction. */
export function compare(before: number, after: number, direction: "up" | "down") {
  const pct = before === 0 ? (after > 0 ? 100 : 0) : ((after - before) / Math.abs(before)) * 100;
  return { pct, signed: direction === "up" ? pct : -pct };
}

/** How far a metric must move to count, as a % in the wanted direction (a lift: beyond its usual wobble). */
function movedPct(i: DetectorInput, metric: string, before: number): number {
  if (metric.startsWith("e1rm:")) {
    const typical = i.lifts.get(metric.slice(5))?.signal.typicalPct ?? null;
    return typical === null ? T.evaluation.minChangePct : Math.max(typical * T.signal.beyond, T.signal.floorPct);
  }
  if (metric === "bedtime_min") return before ? (T.call.bedtimeMovedMin / before) * 100 : T.evaluation.minChangePct;
  return T.evaluation.minChangePct;
}

const NIGHTLY = new Set(["sleep_total_hr", "bedtime_min"]);

export type CallResult = "worked" | "didnt" | "too_early" | "unscored";
export interface Judged { result: CallResult; before: number | null; after: number | null; n: number; note: string }
export interface Judgeable { metric: string | null; direction: "up" | "down" | null; baseline: number | null; day: string; check_on: string; kind?: string; key?: string }

/**
 * "Run the plan" on its check date: the sessions planned from the call's day up to the check date
 * (the split's days) against the sessions done, and each lift trained in that week up / same / down
 * past its own wobble against its last session before the call. Worked = every planned session happened
 * and more lifts rose than fell. before = planned, after = done.
 */
export function judgeRunPlan(i: DetectorInput, c: Judgeable): Judged {
  const days: string[] = [];
  for (let d = c.day; d < c.check_on; d = addDays(d, 1)) days.push(d);
  const planned = days.filter((d) => i.schedule.has(new Date(`${d}T12:00:00Z`).getUTCDay())).length;
  const done = new Set(i.sessions.filter((s) => s.day >= c.day && s.day < c.check_on).map((s) => s.day)).size;
  let up = 0, down = 0, same = 0;
  for (const l of i.lifts.values()) {
    const ex = l.exposures.filter((e) => !e.flag);
    const before = ex.filter((e) => e.day < c.day).at(-1);
    const after = ex.filter((e) => e.day >= c.day && e.day < c.check_on).at(-1);
    if (!before || !after || l.signal.typicalPct === null) continue;
    const beyond = Math.max(l.signal.typicalPct * T.signal.beyond, T.signal.floorPct);
    const pct = ((after.e1rm - before.e1rm) / before.e1rm) * 100;
    if (pct >= beyond) up++; else if (pct <= -beyond) down++; else same++;
  }
  const lifts = `${up} up, ${same} same, ${down} down`;
  const note = `${done} of ${planned} planned sessions; lifts ${lifts}.`;
  if (i.through < c.check_on) return { result: "too_early", before: planned, after: done, n: done, note: `Check on ${c.check_on}. So far ${note}` };
  if (!planned) return { result: "unscored", before: 0, after: done, n: done, note: "No session was planned that week." };
  const worked = done >= planned && up > down;
  return { result: worked ? "worked" : "didnt", before: planned, after: done, n: done, note };
}

/** The key of a 0-RIR safety call (ADR-071): scored on each capped lift's next session, not on a date. */
export const isCapCall = (key: string | undefined) => !!key && key.startsWith("safety:0rir:");
/** How long a cap call waits for the capped lifts' next sessions before it is "unscored". */
export const CAP_WAIT_DAYS = 21;

/** Each capped lift in the program and its first session on or after `from`: did every working set keep 1+ RIR? */
export function capSessions(i: DetectorInput, from: string) {
  return (T.safety.pinLifts as readonly string[]).filter((lift) => i.lifts.has(lift)).map((lift) => {
    const work = i.sets.filter((s) => s.exercise === lift && !s.is_warmup && s.day >= from);
    const first = work.reduce<typeof work[number] | null>((a, s) => (!a || s.day < a.day || (s.day === a.day && s.session_id < a.session_id) ? s : a), null);
    const sets = first ? work.filter((s) => s.session_id === first.session_id).sort((a, b) => a.set_no - b.set_no) : [];
    const kept = first ? sets.every((s) => s.rir !== null && s.rir >= 1) : null;
    const line = first ? `${lift} ${first.day} ${sets[0].weight} × ${sets.map((s) => s.reps).join("/")} @${sets.map((s) => s.rir ?? "?").join("/")}` : null;
    return { lift, day: first?.day ?? null, kept, line };
  });
}

/**
 * A 0-RIR safety call: worked once every capped lift's next session (from the call's day) kept every working
 * set at 1+ RIR; didn't work as soon as one didn't; too early while one is still to come.
 */
export function judgeCapCall(i: DetectorInput, c: Judgeable): Judged {
  const s = capSessions(i, c.day);
  const done = s.filter((x) => x.day !== null);
  const broke = done.filter((x) => !x.kept);
  const out = (result: CallResult, note: string): Judged => ({ result, before: null, after: done.length - broke.length, n: done.length, note });
  if (broke.length) return out("didnt", `Under 1 RIR: ${broke.map((x) => x.line).join("; ")}.`);
  const waiting = s.filter((x) => x.day === null).map((x) => x.lift);
  if (!waiting.length && s.length) return out("worked", `Kept 1 RIR: ${done.map((x) => x.line).join("; ")}.`);
  if (addDays(c.day, CAP_WAIT_DAYS) <= i.through) return out("unscored", `No ${waiting.join(" or ")} session in ${CAP_WAIT_DAYS} days.`);
  return out("too_early", `Waiting on ${waiting.join(" and ")}'s next session${done.length ? `; kept 1 RIR so far: ${done.map((x) => x.line).join("; ")}` : ""}.`);
}

/**
 * Score a call on its check date. The window is the call's day through the check date (data later than that
 * is not the call's doing). "Too early" until the check date, or until enough data arrives within the grace
 * days after it; then "unscored". It never counts as a win. Without a metric a call is "unscored".
 */
export function judge(i: DetectorInput, c: Judgeable): Judged {
  if (c.kind === "run_plan") return judgeRunPlan(i, c);
  if (isCapCall(c.key)) return judgeCapCall(i, c);
  if (i.through < c.check_on) {
    if (!c.metric || !c.direction) return { result: "too_early", before: null, after: null, n: 0, note: `Check on ${c.check_on}.` };
  } else if (!c.metric || !c.direction) return { result: "unscored", before: null, after: null, n: 0, note: "Nothing to measure." };
  const metric = c.metric as string, direction = c.direction as "up" | "down";
  // Nights are keyed by the day you wake up: the night that ended on the call's day came before the call.
  const nightly = NIGHTLY.has(metric);
  const from = nightly ? c.day : addDays(c.day, -1);
  const to = i.through < c.check_on ? i.through : c.check_on;
  const after = measure(i, metric, from, to);
  const before = c.baseline ?? measure(i, metric, addDays(c.day, -29), addDays(c.day, -1)).value;
  // A lift needs one session; a snapshot metric (sets in 28 days, lifts progressing) one reading; daily ones a few days.
  const need = metric.startsWith("e1rm:") || metric.startsWith("sets:") || metric === "progressing_lifts" ? 1 : T.call.minPoints;
  const out = (result: CallResult, note: string): Judged => ({ result, before: before === null ? null : r1(before), after: after.value === null ? null : r1(after.value), n: after.n, note });
  if (i.through < c.check_on) return out("too_early", `Check on ${c.check_on}.`);
  if (before === null || after.value === null || after.n < need) {
    return addDays(c.check_on, T.call.graceDays) <= i.through ? out("unscored", "Not enough data by the check date.") : out("too_early", "Waiting for data.");
  }
  const { pct, signed } = compare(before, after.value, direction);
  const result = signed >= movedPct(i, metric, before) ? "worked" : "didnt";
  return out(result, `${metric}: ${r1(before)} → ${r1(after.value)} (${pct > 0 ? "+" : ""}${r1(pct)}%) over ${after.n} data point${after.n === 1 ? "" : "s"}.`);
}

export function evaluateChange(i: DetectorInput, c: ChangeRow): Evaluation | null {
  if (!c.applied_on || c.evaluated_on || !c.metric || !c.direction) return null;
  if (!(c.status === "accepted" || c.status === "auto_applied")) return null;
  if (addDays(c.applied_on, T.evaluation.afterDays) > i.through) return null;          // too early
  const after = measure(i, c.metric, c.applied_on, i.through);
  const before = c.baseline ?? measure(i, c.metric, addDays(c.applied_on, -28), c.applied_on).value;
  const final = addDays(c.applied_on, T.evaluation.byDays) <= i.through;
  // A strength metric needs more than one session after the change before it's called (until day 28).
  if (!final && c.metric.startsWith("e1rm:") && after.n < T.evaluation.minExposures) return null;
  if (after.value === null || before === null || after.n === 0) {
    return final ? { result: "insufficient", before, after: after.value, n: after.n, note: "Not enough data after the change to judge it." } : null;
  }
  const { pct, signed } = compare(before, after.value, c.direction);
  const result = signed >= T.evaluation.minChangePct ? "worked" : signed <= -T.evaluation.minChangePct ? "worse" : "no_change";
  if (result === "no_change" && !final) return null;   // give it until day 28 before calling it flat
  return { result, before: r1(before), after: r1(after.value), n: after.n,
    note: `${c.metric}: ${r1(before)} → ${r1(after.value)} (${pct > 0 ? "+" : ""}${r1(pct)}%) over ${after.n} data point${after.n === 1 ? "" : "s"} since ${c.applied_on}.` };
}

export function evaluations(i: DetectorInput) {
  return i.history.changes.flatMap((c) => { const e = evaluateChange(i, c); return e ? [{ change: c, evaluation: e }] : []; });
}
