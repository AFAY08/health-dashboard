/**
 * When the weight goes up, per lift (ADR-089). v7 adds weight once every working set is within one rep of
 * the top of the range and one set is at the top (`atTopOfRange`, the SQL `top_of_range`), and only once
 * the lift is grooved (6 sessions). This runs the Try engine's own same-weight step (`sameWeightReps`,
 * with the lift's learned rep gain) session by session from last time's sets, so the answer is exact
 * under one condition the lifter can see: meet each Try. Dates come from the split.
 *
 * A capped lift (Squat, SLDL) counts its sets at 1 RIR, as its Try does (ADR-070). Not forecast: a lift
 * with no comparable session yet, in a recovery window, stalled (v7 Part 5 comes first), or with an
 * auto-applied load drop. A lift whose weight goes up next session says so.
 */
import { T } from "./detectors/config";
import { fmtD } from "./detectors/util";
import { nextDates } from "./audit";
import { type LiftSummary, setExcluded } from "./lifts";
import { atTopOfRange, type SessionPlan } from "./plan";
import { repGains, repsAtCap, sameWeightReps, isCapped, type RepGain } from "./suggest";
import type { Movement } from "../types";
import type { DataFlag, SetRow } from "./types";

export interface WeightUp {
  exercise: string; day_name: string;
  /** The working weight now and last time's reps per programmed set (a capped lift's counted at 1 RIR). */
  weight: number; now: number[]; range: [number, number];
  /** Reps still to add for v7's top of the range (every set at top − 1 or more, one at the top). */
  repsToGo: number;
  /** Sessions at this weight still to do, counting the next one (0: the weight goes up next session); null past `T.weightUp.maxSessions`. */
  sessions: number | null;
  /** Sessions until grooved (0 once grooved), and whether grooving, not reps, is what holds the weight. */
  toGroove: number; learning: boolean;
  /** The session that reaches the top and the one the weight goes up on (from the split; null without one). */
  topOn: string | null; upOn: string | null;
  /** Reps a set added per session at the same weight (0-1 RIR sets), and whether that pace is the lifter's own yet. */
  pace: number; ownPace: boolean;
  /** For the logger and Data → Training. */
  short: string;
  line: string;
}
export interface WeightUps { items: WeightUp[]; skipped: { exercise: string; day_name: string; reason: string }[]; line: string }

export interface WeightUpInput {
  /** One plan per day type, each from its next date (auto-applied load changes in). */
  plans: SessionPlan[];
  sets: SetRow[]; flags: DataFlag[]; lifts: Map<string, LiftSummary>; movements: Movement[];
  schedule: Map<number, string> | null;
}

const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Reps to add before v7's top of the range: every set to top − 1, one of them to the top. */
export function repsToTop(reps: number[], top: number): number {
  if (!reps.length) return 0;
  const need = reps.reduce((a, r) => a + Math.max(0, top - 1 - r), 0);
  return need + (Math.max(...reps) >= top ? 0 : 1);
}

/** Sessions at the same weight until the top of the range, meeting each Try; null if not within `max`. */
export function sessionsToTop(srcs: Pick<SetRow, "weight" | "reps" | "rir">[], gain: Pick<RepGain, "low" | "high">, range: [number, number], max: number = T.weightUp.maxSessions): number | null {
  let cur = srcs.map((x) => ({ ...x }));
  for (let k = 0; k <= max; k++) {
    if (atTopOfRange(cur.map((x) => x.reps), range[1])) return k;
    if (k === max) break;
    const next = sameWeightReps(cur, gain, range);
    // Nothing left to add (every set already at the top of what the step allows): it can't get there by reps.
    if (next.every((r, i) => r === cur[i].reps)) return null;
    cur = cur.map((x, i) => ({ ...x, reps: next[i] }));
  }
  return null;
}

export function weightUps(i: WeightUpInput): WeightUps {
  const gains = repGains(i.sets, i.flags, i.lifts);
  const items: WeightUp[] = [];
  const skipped: WeightUps["skipped"] = [];
  for (const plan of i.plans) {
    const dt = plan.day_name;
    if (!dt) continue;
    const dates = (k: number) => (i.schedule?.size && plan.dueDate ? nextDates(i.schedule, dt, plan.dueDate, k) : []);
    for (const p of plan.exercises) {
      const skip = (reason: string) => skipped.push({ exercise: p.exercise, day_name: dt, reason });
      if (p.status === "baseline" || !p.basis) { skip("no comparable session yet"); continue; }
      if (p.status === "recovery") { skip("recovery window after time off: rebuild toward your best first"); continue; }
      if (p.status === "stalled") { skip("stalled: v7 Part 5's checklist comes first"); continue; }
      if (p.auto?.startsWith("auto: -load")) { skip("the weight comes down next session (auto-applied)"); continue; }
      const real = i.sets.filter((x) => x.session_id === p.basis!.session_id && x.exercise === p.exercise && !x.is_warmup && !setExcluded(i.flags, x))
        .sort((a, b) => a.set_no - b.set_no);
      if (!real.length || p.sets < 1) { skip("no working sets in the last session"); continue; }
      const capped = isCapped(p.exercise);
      const basis = capped ? real.map((x) => ({ ...x, reps: repsAtCap(x.reps, x.rir) })) : real;
      const srcs = Array.from({ length: p.sets }, (_, k) => basis[Math.min(k, basis.length - 1)]);
      const [, hi] = p.range;
      const weight = Math.max(...srcs.map((x) => x.weight));
      const now = srcs.map((x) => x.reps);
      const gain = gains.get(p.exercise) ?? { low: T.repGain.defaultLow, high: T.repGain.defaultHigh, n: 0, nAll: 0 };
      const ownPace = gain.n >= T.repGain.priorSets;
      const mv = i.movements.find((m) => m.day_name === dt && m.exercise === p.exercise);
      const toGroove = mv && !mv.grooved ? Math.max(0, T.audit.grooved - mv.exposures_since_reset) : 0;
      const base = { exercise: p.exercise, day_name: dt, weight, now, range: p.range, repsToGo: repsToTop(now, hi), toGroove, pace: gain.low, ownPace };
      const head = `${p.exercise} (${dt})`;
      const capNote = capped && real.some((x, k) => x.reps !== basis[k].reps) ? " counted at 1 RIR" : "";

      // v7 says add weight next session (top of the range last time, or an auto-applied load increase).
      if (p.status === "add_weight" || p.auto?.startsWith("auto: +load")) {
        const upOn = dates(1)[0] ?? null;
        items.push({ ...base, repsToGo: 0, sessions: 0, toGroove: 0, learning: false, topOn: null, upOn,
          short: `Weight up this session${p.targetWeight ? `: ${fmtW(p.targetWeight)} lb` : ""}`,
          line: `${head}: the weight goes up next session${upOn ? ` (${fmtD(upOn)})` : ""}${p.targetWeight ? ` to ${fmtW(p.targetWeight)} lb` : ""}: v7's top of the range was reached.` });
        continue;
      }
      // v7 didn't say add weight, so the top still has to be logged (an extra set below it, a set not counted): at least one more session.
      const k0 = sessionsToTop(srcs, gain, p.range);
      const k = k0 === null ? null : Math.max(1, k0);
      if (k === null) {
        items.push({ ...base, sessions: null, learning: false, topOn: null, upOn: null,
          short: `Weight up: over ${T.weightUp.maxSessions} sessions at this pace (${s(base.repsToGo, "rep")} to go)`,
          line: `${head}: ${fmtW(weight)} × ${now.join("/")}${capNote}, ${s(base.repsToGo, "rep")} to the top of the range (${hi}); meeting each Try it takes over ${T.weightUp.maxSessions} sessions at this pace.` });
        continue;
      }
      const n = Math.max(k, toGroove);
      const d = dates(n + 1);
      const atTop = k0 === 0;
      const topOn = atTop ? null : d[k - 1] ?? null, upOn = d[n] ?? null;
      const learning = toGroove > 0 && (toGroove > k || atTop);
      const per = `+${fmtW(gain.low)} ${gain.low === 1 ? "rep" : "reps"} a set`;
      const pace = ownPace ? `your pace (${per} a session)` : `a starting pace (${per}; it learns yours from ${T.repGain.priorSets} set pairs)`;
      const gap = atTop ? "already at the top of the range" : `${s(base.repsToGo, "rep")} to the top of the range (every set ${hi - 1}+, one at ${hi})`;
      const reach = atTop ? "" : ` Meeting each Try at ${pace}, it gets there in ${s(k, "session")}${topOn ? ` (${fmtD(topOn)})` : ""}.`;
      const held = learning ? ` It is still learning (${mv!.exposures_since_reset} of ${T.audit.grooved} sessions), so the weight waits until it is grooved.`
        : atTop ? " v7 didn't call add weight from the last session (it judges every working set logged): hold the top once more." : "";
      const when = upOn ? fmtD(upOn) : `after ${s(n, "session")}`;
      items.push({ ...base, sessions: n, learning, topOn, upOn,
        short: n === 1 ? `Meet this Try and the weight goes up next time${upOn ? ` (${fmtD(upOn)})` : ""}`
          : learning ? `Weight up ${upOn ? `${fmtD(upOn)} at the earliest` : `after ${s(n, "session")}`}: still learning (${mv!.exposures_since_reset} of ${T.audit.grooved})`
          : `Weight up ${upOn ? fmtD(upOn) : `after ${s(n, "session")}`} if you meet each Try (${s(base.repsToGo, "rep")} to go)`,
        line: `${head}: ${fmtW(weight)} × ${now.join("/")}${capNote}, ${gap}.${reach}${held} The weight goes up ${when}.` });
    }
  }
  items.sort((a, b) => (a.sessions ?? 99) - (b.sessions ?? 99) || (a.upOn ?? "9").localeCompare(b.upOn ?? "9") || a.exercise.localeCompare(b.exercise));
  const soon = items.filter((x) => x.sessions !== null).slice(0, 4).map((x) => `${x.exercise} ${x.upOn ? fmtD(x.upOn) : x.sessions === 0 ? "next session" : `after ${s(x.sessions as number, "session")}`}`);
  const line = !items.length ? "No lift has a weight-up date yet: each needs a comparable session first."
    : `Next weight increases if each Try is met: ${soon.join("; ")}.${skipped.length ? ` Not forecast: ${skipped.map((x) => `${x.exercise} (${x.reason.split(":")[0]})`).join(", ")}.` : ""}`;
  return { items, skipped, line };
}
