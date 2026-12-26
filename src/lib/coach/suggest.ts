/**
 * "Try" numbers for the next lift day: a weight and reps for every programmed working set,
 * shown under "Last" in the workout logger (ADR-024).
 *
 * Two layers. The engine (this file) computes a baseline from the last comparable session and
 * the next-session plan, so weight only moves when Training Philosophy v7 says it was earned. The
 * AI coach may then adjust an exercise inside `limits` (with a reason); the submit route checks
 * every adjusted set against those limits and stores the result in the analysis output.
 *
 * Baseline rules, per programmed working set (set N copies the last logged set when the program
 * has more sets than were logged):
 * - weight: the plan's target (v7 add-weight at top of range, the auto-applied load change, or the
 *   same weight); back-off sets move by the same amount;
 * - same weight as last time: last reps + the learned gain (`repGains`: starts at +1, or +2 when that
 *   set was logged at 2+ RIR, and moves toward what the lifter actually adds as sessions accumulate),
 *   spread over the sets so the session adds `round(gain × sets)` reps in total (`repAdds`; at least
 *   one rep more somewhere), capped at the top of the range;
 * - new weight: the reps that set's e1RM predicts at the new weight (rounded down), inside the range;
 * - no set is asked to beat the set before it at the same weight, and never fewer reps than last time
 *   (a set already past the top of the range holds its reps: v7 decides when the weight goes up).
 * - a lift capped at 1 RIR (Squat and SLDL, `T.safety.pinLifts`) plans its reps at 1 RIR: a basis set done at
 *   0-0.5 RIR counts as the reps it was worth at 1 RIR (235 × 4 @0 is 3), and a new weight's reps are one
 *   under what the e1RM predicts to failure (ADR-070, a v7 amendment).
 * Not made for a baseline lift (no comparable session) or a recovery window after time off.
 *
 * The coach may always go lighter (one step, or up to 2 fewer reps). Going heavier (one more rep,
 * or one step more weight at the reps the e1RM predicts) needs `push`, which is earned only when
 * readiness isn't low, the lift isn't stalled, every set last time had RIR logged, and either every
 * set was left at 2+ RIR or that session was a PR (ADR-095: its best set's weight × reps).
 */
import { addDays } from "../time";
import { firstOnMachine, firstOnMachineLine, type GymState, onLoadStep, otherGym } from "../gym-units";
import { type LiftSummary, setExcluded, smallestIncrement } from "./lifts";
import type { SessionPlan } from "./plan";
import type { DataFlag, SetRow } from "./types";
import { T } from "./detectors/config";

export interface SuggestedSet { weight: number; reps: number }
export interface SetLimit { weight: number; minReps: number; maxReps: number }
export interface SetLimits { lighter: SetLimit | null; same: SetLimit; heavier: SetLimit | null }

export interface LiftSuggestion {
  exercise: string; day_name: string;
  /** The day these are for (the split's date), or null without a split. */
  for_day: string | null;
  /** The session "Last" shows in the logger; the Try line only shows while it still matches. */
  basis_session_id: string; basis_day: string;
  /** Newer sessions of this lift that aren't comparable (a one-off order, another gym…): "Last" may show one of them. */
  also_after: string[];
  last: { weight: number; reps: number; rir: number | null }[];
  status: string; range: [number, number]; step: number;
  /** The engine's numbers, one per programmed working set. */
  sets: SuggestedSet[];
  /** What the coach may change each set to (heavier only when `push`). */
  limits: SetLimits[];
  push: boolean; pushWhy: string;
  why: string;
  /** The learned reps-per-set gain used at the same weight (ADR-029). */
  gain: RepGain;
  /** When the weight goes up if each Try is met (`coach.weightUp`'s short line, ADR-089); set by buildCoach. */
  weight_up?: string | null;
}
export interface Suggestions {
  for_day: string | null; day_name: string | null;
  items: LiftSuggestion[];
  skipped: { exercise: string; reason: string }[];
  /** Why there are no suggestions today (or a note about them). */
  reason: string | null;
}

/** What is stored in analyses.output.lift_suggestions and read by the logger. */
export interface StoredSuggestion {
  exercise: string; day_name: string; for_day: string | null; basis_session_id: string; basis_day: string;
  also_after: string[];
  sets: SuggestedSet[]; engine: SuggestedSet[]; source: "engine" | "coach"; reason: string | null;
  /** The logger's "Weight up …" line under the Try (ADR-089); absent when the lift has none. */
  weight_up?: string;
}
export interface StoredSuggestions { for_day: string | null; day_name: string | null; items: StoredSuggestion[] }

const r1 = (x: number) => Math.round(x * 10) / 10;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Reps to failure a set's e1RM predicts at `w` (inverse Epley, rounded down). */
export const predictReps = (e1rm: number, w: number) => (w > 0 ? Math.floor((e1rm / w - 1) * 30 + 1e-9) : 0);
const e1rmOf = (s: Pick<SetRow, "weight" | "reps" | "rir" | "e1rm">) =>
  Number.isFinite(s.e1rm) && s.e1rm > 0 ? s.e1rm : s.weight * (1 + (s.reps + (s.rir ?? 0)) / 30);
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

/** The RIR a capped lift (Squat, SLDL) stops at (ADR-070). */
export const CAP_RIR = 1;
export const isCapped = (exercise: string) => (T.safety.pinLifts as readonly string[]).includes(exercise);
/** The reps a set was worth at the cap: 235 × 4 @0 is 3 at 1 RIR, 235 × 6 @0.5 is 5; a set at 1+ RIR (or no RIR) keeps its reps. */
export const repsAtCap = (reps: number, rir: number | null) =>
  rir === null || rir >= CAP_RIR ? reps : Math.max(1, Math.floor(reps + rir - CAP_RIR + 1e-9));

/** Learned reps added per set at the same weight (ADR-029), by how the set was left last time. */
export interface RepGain {
  /** Sets left at 0-1 RIR (or RIR not logged) and at 2+ RIR: the gain the engine uses (shrunk toward the pool, then the default). */
  low: number; high: number;
  /** Set pairs this lift contributed, and all lifts together. */
  n: number; nAll: number;
}
type Bucket = { sum: number; n: number };

/**
 * Same-weight set pairs between consecutive comparable sessions of a lift (same day type): how many
 * reps each set added, split by last time's RIR. Excluded sets and not-comparable sessions don't count.
 */
function gainPairs(sets: SetRow[], flags: DataFlag[], lift: LiftSummary | undefined): { low: Bucket; high: Bucket } {
  const out = { low: { sum: 0, n: 0 }, high: { sum: 0, n: 0 } };
  if (!lift) return out;
  const exps = lift.exposures.filter((e) => !e.flag);
  const work = (id: string) => sets.filter((s) => s.session_id === id && s.exercise === lift.exercise && !s.is_warmup && !setExcluded(flags, s));
  for (const day of new Set(exps.map((e) => e.day_name))) {
    const seq = exps.filter((e) => e.day_name === day);
    for (let i = 1; i < seq.length; i++) {
      const a = work(seq[i - 1].session_id), b = work(seq[i].session_id);
      for (const x of a) {
        const y = b.find((z) => z.set_no === x.set_no);
        if (!y || Math.abs(y.weight - x.weight) >= 0.05) continue;
        const k = x.rir !== null && x.rir >= 2 ? out.high : out.low;
        k.sum += clamp(y.reps - x.reps, T.repGain.clampMin, T.repGain.clampMax); k.n++;
      }
    }
  }
  return out;
}

/**
 * Each lift's learned rep gain: its own pairs, shrunk toward the other lifts' pairs, which are shrunk
 * toward the default (each level worth `priorSets` pairs). Leaving the lift out of its own prior keeps
 * its evidence from counting twice, so one session never swings the numbers: with no other lifts, a
 * lift that repeats its reps at 0-1 RIR still gets +1 per set after one and two such sessions, and
 * holds (one rep more somewhere) from the third.
 */
export function repGains(sets: SetRow[], flags: DataFlag[], lifts: Map<string, LiftSummary>): Map<string, RepGain> {
  const K = T.repGain.priorSets;
  const per = new Map([...lifts].map(([ex, l]) => [ex, gainPairs(sets, flags, l)]));
  const pool = { low: { sum: 0, n: 0 }, high: { sum: 0, n: 0 } };
  for (const g of per.values()) for (const b of ["low", "high"] as const) { pool[b].sum += g[b].sum; pool[b].n += g[b].n; }
  const shrink = (b: Bucket, prior: number) => (K * prior + b.sum) / (K + b.n);
  const others = (g: Bucket, b: "low" | "high") => ({ sum: pool[b].sum - g.sum, n: pool[b].n - g.n });
  return new Map([...per].map(([ex, g]) => [ex, {
    low: r1(shrink(g.low, shrink(others(g.low, "low"), T.repGain.defaultLow))),
    high: r1(shrink(g.high, shrink(others(g.high, "high"), T.repGain.defaultHigh))),
    n: g.low.n + g.high.n, nAll: pool.low.n + pool.high.n,
  }]));
}

/**
 * Reps to add to each set at the same weight. The learned gain is an average per set (0.6 means about
 * three reps over five sets), so the session's total is `round(sum of each set's gain)`, handed out
 * whole reps first, then the rest to the largest fractional shares (earlier sets win ties: they are the
 * freshest). Rounding each set on its own asked a 0.6 lifter for +1 on every set, nearly twice what
 * they add: 32 of 57 engine sets were met through 2026-12-07. `room` is how far each set can go before
 * the top of the range; a set with no room gives its rep to another set, but no set gets more than
 * its own share rounded up.
 */
export function repAdds(srcs: Pick<SetRow, "rir">[], gain: Pick<RepGain, "low" | "high">, room: number[]): number[] {
  const g = srcs.map((s) => Math.max(0, s.rir !== null && s.rir >= 2 ? gain.high : gain.low));
  const total = Math.round(g.reduce((a, x) => a + x, 0) + 1e-9);
  const adds = g.map((x, i) => Math.max(0, Math.min(Math.floor(x + 1e-9), room[i] ?? 0)));
  let left = total - adds.reduce((a, x) => a + x, 0);
  const order = g.map((x, i) => i).sort((a, b) => (g[b] - Math.floor(g[b] + 1e-9)) - (g[a] - Math.floor(g[a] + 1e-9)) || a - b);
  while (left > 0) {
    let gave = false;
    for (const i of order) {
      if (left <= 0) break;
      // Never more than this set's own share rounded up: a capped set's rep doesn't double up on another.
      if (adds[i] < Math.min(room[i] ?? 0, Math.ceil(g[i] - 1e-9))) { adds[i]++; left--; gave = true; }
    }
    if (!gave) break;
  }
  return adds;
}

/**
 * Next session's reps at the same weight, one per programmed set (`srcs`: last time's set for each,
 * a capped lift's counted at 1 RIR): the learned gain spread by `repAdds` up to the top of the range,
 * never fewer reps than last time, never more than the set before it at the same weight, and one rep
 * more somewhere when the gain rounds to none (unless every set is at the top). The Try numbers use it
 * for a same-weight session and the load-up forecast steps it session by session (ADR-089), so the
 * two can't drift apart.
 */
export function sameWeightReps(srcs: Pick<SetRow, "weight" | "reps" | "rir">[], gain: Pick<RepGain, "low" | "high">, range: [number, number]): number[] {
  const [lo, hi] = range;
  const adds = repAdds(srcs, gain, srcs.map((s) => Math.max(0, hi - s.reps)));
  const out: number[] = [];
  srcs.forEach((src, i) => {
    let reps = Math.max(clamp(src.reps + adds[i], lo, hi), src.reps);
    if (i > 0 && srcs[i - 1].weight === src.weight && reps > out[i - 1]) reps = Math.max(src.reps, out[i - 1]);
    out.push(reps);
  });
  // A learned gain under half a rep rounds to none: still beat last time by one rep somewhere (the
  // latest set with room that stays at or under the set before it), unless every set is at the top.
  if (out.every((r, i) => r === srcs[i].reps)) {
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i] < hi && (i === 0 || srcs[i - 1].weight !== srcs[i].weight || out[i - 1] > out[i])) { out[i]++; break; }
    }
  }
  return out;
}

export interface SuggestInput {
  plan: SessionPlan; sets: SetRow[]; flags: DataFlag[]; lifts: Map<string, LiftSummary>;
  readiness: "normal" | "low" | null; today: string;
  /** The gym toggle (ADR-096): the Try numbers are for the gym it shows; `sets` are already in its numbers. */
  gym?: GymState | null;
}

export function liftSuggestions({ plan, sets, flags, lifts, readiness, today, gym = null }: SuggestInput): Suggestions {
  const gains = repGains(sets, flags, lifts);
  const none = (reason: string): Suggestions => ({ for_day: plan.dueDate ?? null, day_name: plan.day_name, items: [], skipped: [], reason });
  if (!plan.day_name || !plan.exercises.length) return none("No program day to suggest for.");
  // Made the day before and the morning of: older numbers would miss the sessions in between.
  if (plan.dueDate && plan.dueDate > addDays(today, 1)) return none(`Next lift day is ${plan.dueDate}; suggestions are made the day before.`);
  const items: LiftSuggestion[] = [];
  const skipped: Suggestions["skipped"] = [];
  const firstHere = gym ? firstOnMachine(sets.filter((s) => !s.is_warmup), plan.exercises.map((p) => p.exercise), gym.gym, gym) : new Set<string>();
  for (const p of plan.exercises) {
    if (p.status === "baseline" || !p.basis) { skipped.push({ exercise: p.exercise, reason: "no comparable session yet: set the baseline" }); continue; }
    if (gym && firstHere.has(p.exercise)) { skipped.push({ exercise: p.exercise, reason: firstOnMachineLine(gym.gym) }); continue; }
    if (p.status === "recovery") { skipped.push({ exercise: p.exercise, reason: "recovery window after time off: go by RIR toward your best" }); continue; }
    const real = sets.filter((s) => s.session_id === p.basis!.session_id && s.exercise === p.exercise && !s.is_warmup && !setExcluded(flags, s))
      .sort((a, b) => a.set_no - b.set_no);
    // A capped lift plans from what each set was worth at 1 RIR (its e1RM is unchanged: a new weight's reps come from it).
    const capped = isCapped(p.exercise);
    const basis = capped ? real.map((s) => ({ ...s, reps: repsAtCap(s.reps, s.rir) })) : real;
    const atCap = (reps: number) => (capped ? reps - CAP_RIR : reps);
    if (!basis.length || p.sets < 1) { skipped.push({ exercise: p.exercise, reason: "no working sets in the basis session" }); continue; }
    const [lo, hi] = p.range;
    const lift = lifts.get(p.exercise);
    const step = smallestIncrement(lift, p.exercise).lb;
    const gain = gains.get(p.exercise) ?? { low: T.repGain.defaultLow, high: T.repGain.defaultHigh, n: 0, nAll: 0 };
    const topW = Math.max(...basis.map((s) => s.weight));
    // Last time was at the other gym (ADR-096): its weights are converted, so the Try goes back on this gym's load steps
    // and each set's reps come from its e1RM at that weight.
    const converted = !!gym && real.some((s) => !!s.gym && s.gym !== gym.gym && s.logged_weight != null && s.logged_weight !== s.weight);
    const onGym = (w: number) => (converted ? onLoadStep(w, step) : w);
    const targetW = topW > 0 ? onGym(r1(p.targetWeight ?? (p.status === "add_weight" ? topW + step : topW))) : topW;
    const delta = r1(targetW - topW);

    const out: SuggestedSet[] = [];
    const srcs: SetRow[] = Array.from({ length: p.sets }, (_, i) => basis[Math.min(i, basis.length - 1)]);
    // Same weight: the shared step (never fewer reps than last time; a set already past the top holds its reps).
    const sameReps = delta === 0 && !converted ? sameWeightReps(srcs, gain, p.range) : null;
    for (let i = 0; i < p.sets; i++) {
      const src = srcs[i];
      const w = src.weight === topW ? targetW : onGym(r1(Math.max(0, src.weight + delta)));
      if (sameReps && w === src.weight) { out.push({ weight: w, reps: sameReps[i] }); continue; }
      const same = w === src.weight;
      const floor = same ? src.reps : lo;
      let reps = same ? src.reps : atCap(predictReps(e1rmOf(src), w));
      reps = clamp(reps, lo, hi);
      if (same) reps = Math.max(reps, floor);
      const prev = out[i - 1];
      if (prev && prev.weight === w && reps > prev.reps) reps = Math.max(floor, prev.reps);
      out.push({ weight: w, reps });
    }

    const allRir = basis.every((s) => s.rir !== null);
    const sandbag = allRir && basis.every((s) => (s.rir as number) >= 2);
    const pr = !!lift?.isPr && lift.lastComparable?.session_id === p.basis.session_id;
    const pushNo = readiness === "low" ? "readiness is low today"
      : p.status === "stalled" ? "the lift is stalled (v7 Part 5 first)"
      : !allRir ? "not every set last time had RIR logged"
      : !(sandbag || pr) ? "last time wasn't left at 2+ RIR on every set and wasn't a PR" : null;
    const push = pushNo === null;
    const pushWhy = push ? (sandbag ? "every set last time was left at 2+ RIR" : "last session was a PR") : `not earned: ${pushNo}`;

    const limits: SetLimits[] = out.map((s, i) => {
      const heavierW = r1(s.weight + step);
      const cap = Math.min(hi, atCap(predictReps(e1rmOf(srcs[i]), heavierW)));
      // A set already past the top of the range: Epley under-predicts at high reps and light loads (one
      // step on a 7.5 lb cable is +33%: it said 2 reps at 10 lb after 7.5 × 10 @3; the lifter did 10 × 10),
      // so the heavier step is offered across the whole range and the coach picks the reps.
      const pastTop = srcs[i].reps > hi && s.weight === srcs[i].weight;
      const heavier: SetLimit | null = !push || s.weight <= 0 ? null
        : cap >= lo ? { weight: heavierW, minReps: Math.max(1, cap - 2), maxReps: cap }
        : pastTop ? { weight: heavierW, minReps: lo, maxReps: hi } : null;
      return {
        lighter: s.weight > 0 && s.weight - step > 0 ? { weight: r1(s.weight - step), minReps: Math.max(1, s.reps - 2), maxReps: hi } : null,
        same: { weight: s.weight, minReps: Math.max(1, s.reps - 2), maxReps: push ? Math.max(s.reps, Math.min(hi, s.reps + 1)) : s.reps },
        heavier,
      };
    });

    const capNote = capped && real.some((s, i) => s.reps !== basis[i].reps) ? ` Capped at ${CAP_RIR} RIR: last time counted at ${CAP_RIR} RIR (${basis.map((s) => s.reps).join("/")}).` : "";
    const why = (delta > 0 ? `Top of the range last time: +${fmtW(delta)} lb, reps from each set's e1RM at the new weight.`
      : delta < 0 ? `A set fell below ${lo} reps: ${fmtW(delta)} lb, reps from each set's e1RM at the new weight.`
      : p.status === "stalled" ? "Stalled: same weight, beat last time by a rep (Part 5 checklist in the plan)."
      : p.status === "learning" ? `Learning the movement (v7): same weight, a rep more per set up to ${hi}; weight goes up once it's grooved.`
      : gain.n || gain.nAll ? `Same weight: +${fmtW(gain.low)} reps per set at 0-1 RIR, +${fmtW(gain.high)} at 2+ (learned from your logs, ${gain.n} set pairs on this lift), up to ${hi}.`
      : `Same weight: one more rep per set (two where you left 2+ in reserve), up to ${hi}.`) + capNote
      + (converted ? ` Last time was at the ${otherGym(gym!.gym)} gym: converted to ${gym!.gym} numbers.` : "");
    items.push({
      exercise: p.exercise, day_name: plan.day_name, for_day: plan.dueDate ?? null, basis_session_id: p.basis.session_id, basis_day: p.basis.day,
      also_after: (lift?.exposures ?? []).filter((e) => e.flag && e.day >= p.basis!.day && e.session_id !== p.basis!.session_id).map((e) => e.session_id),
      last: real.map((s) => ({ weight: s.weight, reps: s.reps, rir: s.rir })),
      status: p.auto ? p.auto : p.status, range: p.range, step, sets: out, limits, push, pushWhy, why, gain,
    });
  }
  return { for_day: plan.dueDate ?? null, day_name: plan.day_name, items, skipped,
    reason: plan.dueDate ? null : "No split in Settings > Profile: these are for the next session of this day type." };
}

/**
 * Today's lift day plus tomorrow's when it is a different day type (back-to-back days in the split:
 * Mon Anterior, Tue Posterior), so the next day's numbers are there the night before and don't
 * depend on that morning's run finishing before the session. An exercise in both keeps today's.
 */
export function withNextDay(today: Suggestions, next: Suggestions | null): Suggestions {
  if (!next || !next.items.length || next.day_name === today.day_name) return today;
  const have = new Set(today.items.map((x) => x.exercise));
  return { ...today, items: [...today.items, ...next.items.filter((x) => !have.has(x.exercise))],
    skipped: [...today.skipped, ...next.skipped.filter((x) => !have.has(x.exercise))] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fmtLimit = (l: SetLimit | null, name: string) => (l ? `${name} ${fmtW(l.weight)} × ${l.minReps}-${l.maxReps}` : null);

/**
 * The coach's adjustments (coach.lift_suggestions) against the engine's suggestions for the same
 * day. Returns the first problem, or null. Messages are part of the API contract.
 */
export function liftSuggestionProblem(list: unknown, items: LiftSuggestion[]): string | null {
  if (list === undefined || list === null) return null;
  if (!Array.isArray(list)) return "coach.lift_suggestions must be an array";
  const seen = new Set<string>();
  for (const [i, a] of list.entries()) {
    const at = `coach.lift_suggestions[${i}]`;
    if (!isObj(a)) return `${at} must be an object`;
    const base = items.find((x) => x.exercise === a.exercise);
    if (!base) return `${at}.exercise is not in coach.suggestions.items (${String(a.exercise)})`;
    if (seen.has(base.exercise)) return `coach.lift_suggestions: one entry per exercise (${base.exercise} appears twice)`;
    seen.add(base.exercise);
    if (!(typeof a.reason === "string" && a.reason.trim().length >= 3 && a.reason.length <= 160)) return `${at}.reason is required (why you changed the engine's numbers, 3 to 160 characters)`;
    if (!Array.isArray(a.sets) || a.sets.length !== base.sets.length) return `${at}.sets must have ${base.sets.length} sets (one per programmed working set)`;
    for (const [k, s] of a.sets.entries()) {
      if (!isObj(s) || typeof s.weight !== "number" || !Number.isFinite(s.weight) || !Number.isInteger(s.reps)) return `${at}.sets[${k}] must be { weight: number, reps: integer }`;
      const lim = base.limits[k];
      const pick = [lim.lighter, lim.same, lim.heavier].find((l) => l && Math.abs(l.weight - (s.weight as number)) < 0.05);
      if (!pick || (s.reps as number) < pick.minReps || (s.reps as number) > pick.maxReps) {
        const allowed = [fmtLimit(lim.lighter, "lighter"), fmtLimit(lim.same, "same"), fmtLimit(lim.heavier, "heavier")].filter(Boolean).join(", ");
        return `${at}.sets[${k}] ${fmtW(s.weight as number)} × ${String(s.reps)} is outside the allowed range (${allowed}${base.push ? "" : `; heavier ${base.pushWhy}`})`;
      }
    }
  }
  return null;
}

/** The engine's suggestions with the coach's (validated) adjustments applied: what gets stored. */
export function mergeSuggestions(s: Suggestions, adjust: unknown): StoredSuggestions {
  const list = (Array.isArray(adjust) ? adjust : []) as { exercise: string; sets: SuggestedSet[]; reason: string }[];
  return {
    for_day: s.for_day, day_name: s.day_name,
    items: s.items.map((x) => {
      const a = list.find((l) => l.exercise === x.exercise);
      // Stored at the allowed weight it matched (a sent 182.50000001 is stored as 182.5).
      const snap = (w: number, k: number) => [x.limits[k].lighter, x.limits[k].same, x.limits[k].heavier]
        .find((l) => l && Math.abs(l.weight - w) < 0.05)?.weight ?? w;
      const sets = a ? a.sets.map((v, k) => ({ weight: snap(v.weight, k), reps: v.reps })) : x.sets;
      const changed = !!a && sets.some((v, k) => v.weight !== x.sets[k].weight || v.reps !== x.sets[k].reps);
      return { exercise: x.exercise, day_name: x.day_name, for_day: x.for_day, basis_session_id: x.basis_session_id, basis_day: x.basis_day, also_after: x.also_after,
        sets, engine: x.sets, source: changed ? "coach" : "engine", reason: changed ? a!.reason.trim() : null,
        ...(x.weight_up ? { weight_up: x.weight_up } : {}) };
    }),
  };
}
