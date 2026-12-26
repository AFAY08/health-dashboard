/**
 * How the lifter did against past Try numbers (ADR-024, amended ADR-029): for each stored suggestion,
 * the next session of that day type that logged the lift, set by set. The coach reads it as
 * `coach.tryTrack` to calibrate (a lift that keeps missing its Try holds reps inside the limits; a lift
 * the lifter keeps loading heavier on their own is worth a word). Pure; facts only, it changes no number.
 */
import { T } from "./detectors/config";
import { isCappedLift, setOutcome, setPick, shownTries, type TryNext } from "../workout";
import { smallestIncrement, wobbleBar, type LiftSummary } from "./lifts";
import { gymFactor, type GymName, type GymState, isGym, onLoadStep } from "../gym-units";
import { signTestP } from "./progress";
import type { SetRow } from "./types";

interface StoredItem {
  exercise?: unknown; day_name?: unknown; basis_session_id?: unknown; basis_day?: unknown; also_after?: unknown;
  sets?: unknown; source?: unknown;
}
export interface TryAttempt {
  /** The session the Try was for and what it asked / what was done, in the logger's format. */
  day: string; session_id: string; source: "engine" | "coach";
  tried: string; did: string;
  met: number; of: number;
  /** Sets done at the Try weight that came up short, and the reps they missed by in total. */
  short_sets: number; short_reps: number;
  /** Sets the lifter loaded heavier or lighter than the Try on their own. */
  heavier: number; lighter: number;
  /** Squat / SLDL sets logged under the 1 RIR cap: never counted as met (ADR-086). */
  under_cap: number;
}
export interface TryTrackLift { exercise: string; attempts: TryAttempt[]; met: number; of: number }
export interface TryTrack {
  /** Newest first, at most `PER_LIFT` attempts per lift. */
  lifts: TryTrackLift[];
  /** All attempts in the window: sets that met their Try, of sets tried. */
  met: number; of: number;
  /** Lifts that missed most sets in each of their last two attempts (hold reps, or go lighter, inside limits). */
  missing: string[];
  /** Lifts loaded heavier than the Try in each of their last two attempts (the lifter is ahead of the engine). */
  aheadOfTry: string[];
  /** The same sets split by who wrote the Try: the engine's baseline, or the coach's adjustment. */
  bySource: Record<"engine" | "coach", { met: number; of: number }>;
  /** The same over every attempt in the window, not capped per lift: the coach-vs-engine tally (ADR-075). */
  bySourceAll: Record<"engine" | "coach", { met: number; of: number }>;
  /** The Try each (session, lift) was given: `${session_id}|${exercise}` → its sets (the stored analysis Try). */
  given: Map<string, { weight: number; reps: number }[]>;
}

export const PER_LIFT = 4;
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/**
 * `outputs`: analysis outputs, newest first (each may hold `lift_suggestions`). `sets`: logged sets
 * (warmups are ignored). The newest stored Try for an (exercise, basis session) wins.
 */
export function tryTrack(outputs: unknown[], sets: (Pick<SetRow, "session_id" | "day" | "day_name" | "exercise" | "set_no" | "is_warmup" | "weight" | "reps" | "rir"> & Pick<Partial<SetRow>, "gym" | "logged_weight">)[], gym: GymState | null = null): TryTrack {
  const seen = new Set<string>();
  const given = new Map<string, { weight: number; reps: number }[]>();
  const byLift = new Map<string, TryAttempt[]>();
  const work = sets.filter((s) => !s.is_warmup);
  for (const o of outputs) {
    const items = (o as { lift_suggestions?: { items?: unknown } } | null)?.lift_suggestions?.items;
    if (!Array.isArray(items)) continue;
    // A Try is in the gym the toggle showed when it was made (college before ADR-096); the sets are compared as logged.
    const tryGym: GymName = isGym((o as { gym?: unknown }).gym) ? (o as { gym: GymName }).gym : "college";
    for (const it of items as StoredItem[]) {
      if (typeof it?.exercise !== "string" || typeof it.basis_session_id !== "string" || typeof it.basis_day !== "string" || typeof it.day_name !== "string") continue;
      const tSets = Array.isArray(it.sets) ? (it.sets as { weight?: unknown; reps?: unknown }[]) : [];
      if (!tSets.length || !tSets.every((x) => isNum(x?.weight) && Number.isInteger(x.reps))) continue;
      const key = `${it.exercise}|${it.basis_session_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const skip = new Set([it.basis_session_id, ...(Array.isArray(it.also_after) ? it.also_after.filter((x): x is string => typeof x === "string") : [])]);
      // The first later session of this day type that logged the lift: that's where the Try was used.
      const mine = work.filter((s) => s.exercise === it.exercise && s.day_name === it.day_name && s.day > (it.basis_day as string) && !skip.has(s.session_id));
      const first = mine.reduce<typeof mine[number] | null>((a, s) => (!a || s.day < a.day || (s.day === a.day && s.session_id < a.session_id) ? s : a), null);
      if (!first) continue;
      const did = mine.filter((s) => s.session_id === first.session_id).sort((a, b) => a.set_no - b.set_no)
        .map((s) => ({ ...s, weight: s.logged_weight ?? s.weight }));
      // Done at the other gym on a checked lift: the Try in that gym's numbers, as the logger showed it (none before a ratio).
      const sessGym: GymName = isGym(first.gym) ? first.gym : tryGym;
      const lift = gym?.lifts[it.exercise];
      if (sessGym !== tryGym && lift?.differs && lift.ratio === null) continue;
      const f = sessGym !== tryGym && lift?.differs ? gymFactor(lift.ratio, tryGym, sessGym) : 1;
      const step = smallestIncrement(undefined, it.exercise).lb;
      const targets = tSets.map((x) => ({ weight: f === 1 ? (x.weight as number) : onLoadStep((x.weight as number) * f, step), reps: x.reps as number }));
      const pairs = targets.map((t, k) => ({ t, d: did.find((s) => s.set_no === k + 1) })).filter((p) => p.d);
      if (!pairs.length) continue;
      if (!given.has(`${first.session_id}|${it.exercise}`)) given.set(`${first.session_id}|${it.exercise}`, targets);
      // A capped lift's set under 1 RIR is not a Try met (ADR-086): its reps came from breaking the cap.
      const capped = isCappedLift(it.exercise);
      const outs = pairs.map((p) => setOutcome(p.t, { weight: p.d!.weight, reps: p.d!.reps, rir: p.d!.rir }, capped));
      const list = byLift.get(it.exercise) ?? [];
      list.push({
        day: first.day, session_id: first.session_id, source: it.source === "coach" ? "coach" : "engine",
        tried: targets.map((t) => `${fmtW(t.weight)}-${t.reps}`).join(" | "),
        did: did.map((s) => `${fmtW(s.weight)}×${s.reps}${s.rir === null ? "" : ` @${s.rir}`}`).join(" | "),
        met: outs.filter((x) => x.met).length, of: outs.length,
        short_sets: outs.filter((x) => x.short > 0).length, short_reps: outs.reduce((a, x) => a + x.short, 0),
        heavier: outs.filter((x) => x.off === "heavier").length, lighter: outs.filter((x) => x.off === "lighter").length,
        under_cap: outs.filter((x) => x.cap).length,
      });
      byLift.set(it.exercise, list);
    }
  }
  const bySourceAll = { engine: { met: 0, of: 0 }, coach: { met: 0, of: 0 } };
  const lifts = [...byLift].map(([exercise, all]) => {
    // One attempt per session (two stored Trys can point at the same session): the newest Try wins.
    const bySession = new Map<string, TryAttempt>();
    for (const a of all) if (!bySession.has(a.session_id)) bySession.set(a.session_id, a);
    for (const a of bySession.values()) { bySourceAll[a.source].met += a.met; bySourceAll[a.source].of += a.of; }
    const attempts = [...bySession.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, PER_LIFT);
    return { exercise, attempts, met: attempts.reduce((n, a) => n + a.met, 0), of: attempts.reduce((n, a) => n + a.of, 0) };
  }).sort((a, b) => a.exercise.localeCompare(b.exercise));
  const lastTwo = (l: TryTrackLift) => (l.attempts.length >= 2 ? l.attempts.slice(0, 2) : null);
  const bySource = { engine: { met: 0, of: 0 }, coach: { met: 0, of: 0 } };
  for (const l of lifts) for (const a of l.attempts) { bySource[a.source].met += a.met; bySource[a.source].of += a.of; }
  return {
    lifts,
    met: lifts.reduce((n, l) => n + l.met, 0), of: lifts.reduce((n, l) => n + l.of, 0),
    missing: lifts.filter((l) => lastTwo(l)?.every((a) => a.met * 2 < a.of)).map((l) => l.exercise),
    aheadOfTry: lifts.filter((l) => lastTwo(l)?.every((a) => a.heavier > 0)).map((l) => l.exercise),
    bySource, bySourceAll, given,
  };
}

/**
 * Your picks vs the Try (refine 2, Part 1): per lift, the sessions where the lifter loaded a working set off
 * the Try (heavier or lighter) against the sessions that followed it, judged by the next comparable session's
 * e1RM change. Says who did better only past the lift's wobble (T.signal) and only once there are
 * `PICKS_MIN_OFF` off-plan sessions and `PICKS_MIN_TRY` Try-followed ones. Facts only: v7 still decides loads.
 */
export const PICKS_MIN_OFF = 6, PICKS_MIN_TRY = 3;
export interface PicksVsTry {
  exercise: string; offPlan: number; followed: number;
  /** Mean next-session e1RM change (%) after each kind; null with none. */
  offPct: number | null; tryPct: number | null;
  read: "picks" | "try" | "same" | null;
  line: string;
}
export function picksVsTry(lifts: Iterable<LiftSummary>, sets: Pick<SetRow, "session_id" | "exercise" | "set_no" | "is_warmup" | "weight" | "reps">[],
  given: Map<string, { weight: number; reps: number }[]>, shown: { session_id: string; tries_shown: unknown }[] = []): PicksVsTry[] {
  const tries = new Map(given);
  for (const s of shown) for (const [ex, t] of shownTries(s.tries_shown) ?? new Map<string, TryNext>()) tries.set(`${s.session_id}|${ex}`, t.sets);
  const out: PicksVsTry[] = [];
  for (const l of lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    const off: number[] = [], on: number[] = [];
    ex.forEach((e, i) => {
      const next = ex[i + 1];
      const t = tries.get(`${e.session_id}|${l.exercise}`);
      if (!next || !t?.length || !e.e1rm) return;
      const work = sets.filter((s) => s.session_id === e.session_id && s.exercise === l.exercise && !s.is_warmup);
      const picks = t.map((x, k) => { const d = work.find((s) => s.set_no === k + 1); return d ? setPick(x, { weight: Number(d.weight), reps: Number(d.reps) }) : null; }).filter((x) => x !== null);
      if (!picks.length) return;
      const pct = ((next.e1rm - e.e1rm) / e.e1rm) * 100;
      (picks.some((p) => p === "heavier" || p === "lighter") ? off : on).push(pct);
    });
    if (!off.length && !on.length) continue;
    const m = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, x) => a + x, 0) / xs.length) * 10) / 10 : null);
    const offPct = m(off), tryPct = m(on);
    const ready = off.length >= PICKS_MIN_OFF && on.length >= PICKS_MIN_TRY && l.signal.typicalPct !== null;
    const bar = l.signal.typicalPct === null ? null : Math.round(Math.max(l.signal.typicalPct * T.signal.beyond, T.signal.floorPct) * 10) / 10;
    let read: PicksVsTry["read"] = null, line: string;
    if (!ready || offPct === null || tryPct === null || bar === null) {
      line = `Too early: ${off.length} of ${PICKS_MIN_OFF} sessions on your own picks, ${on.length} of ${PICKS_MIN_TRY} on the Try`;
    } else {
      const diff = offPct - tryPct;
      read = diff > bar ? "picks" : diff < -bar ? "try" : "same";
      const sign = (x: number) => `${x > 0 ? "+" : ""}${x}%`;
      line = `${read === "picks" ? "Your picks did better" : read === "try" ? "The Try did better" : "No difference past the wobble"}: next session ${sign(offPct)} after your picks (n ${off.length}) vs ${sign(tryPct)} after the Try (n ${on.length}), wobble ±${bar}%`;
    }
    out.push({ exercise: l.exercise, offPlan: off.length, followed: on.length, offPct, tryPct, read, line });
  }
  return out.sort((a, b) => a.exercise.localeCompare(b.exercise));
}

/**
 * Heavier than the Try (ADR-072): every session where a working set was loaded above that session's Try, judged on
 * the session itself (its e1RM vs the lift's previous comparable session, past the lift's wobble), tallied by lift
 * type. Until `minPicks` picks it only counts; then a two-sided sign test per type and overall. Facts only.
 */
export const isCompound = (exercise: string) => T.heavierPicks.compound.test(exercise) && !T.heavierPicks.notCompound.test(exercise);
export interface HeavierPick { exercise: string; day: string; kind: "compound" | "isolation"; load: string; pct: number | null; read: "up" | "same" | "down" | null }
export interface HeavierTally { up: number; same: number; down: number; unknown: number }
export interface HeavierPicks {
  n: number; need: number; ready: boolean;
  compound: HeavierTally; isolation: HeavierTally;
  /** Newest first. */
  picks: HeavierPick[];
  /** The day of the newest pick (the coach reports the tally only on a day a new one came in). */
  latest: string | null;
  /** null until `ready`: "up" / "down" when the sign test says so, else "same". */
  verdict: { compound: "up" | "down" | "same" | null; isolation: "up" | "down" | "same" | null; all: "up" | "down" | "same" | null };
  line: string;
}
export function heavierPicks(lifts: Iterable<LiftSummary>, sets: Pick<SetRow, "session_id" | "exercise" | "set_no" | "is_warmup" | "weight" | "reps">[],
  given: Map<string, { weight: number; reps: number }[]>, shown: { session_id: string; tries_shown: unknown }[] = []): HeavierPicks {
  const tries = new Map(given);
  for (const s of shown) for (const [ex, t] of shownTries(s.tries_shown) ?? new Map<string, TryNext>()) tries.set(`${s.session_id}|${ex}`, t.sets);
  const picks: HeavierPick[] = [];
  for (const l of lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    ex.forEach((e, i) => {
      const t = tries.get(`${e.session_id}|${l.exercise}`);
      if (!t?.length) return;
      const work = sets.filter((s) => s.session_id === e.session_id && s.exercise === l.exercise && !s.is_warmup);
      const k = t.findIndex((x, j) => { const d = work.find((s) => s.set_no === j + 1); return !!d && setPick(x, { weight: Number(d.weight), reps: Number(d.reps) }) === "heavier"; });
      if (k < 0) return;
      const prev = ex[i - 1];
      const pct = prev?.e1rm ? Math.round(((e.e1rm - prev.e1rm) / prev.e1rm) * 1000) / 10 : null;
      const bar = wobbleBar(l.signal.typicalPct);
      const read = pct === null || bar === null ? null : pct >= bar ? "up" : pct <= -bar ? "down" : "same";
      const w = Number(work.find((s) => s.set_no === k + 1)!.weight);
      picks.push({ exercise: l.exercise, day: e.day, kind: isCompound(l.exercise) ? "compound" : "isolation", load: `${t.length > 1 ? `set ${k + 1} ` : ""}${fmtW(w)} (Try ${fmtW(t[k].weight)})`, pct, read });
    });
  }
  picks.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.exercise.localeCompare(b.exercise)));
  const tally = (k: HeavierPick["kind"] | null): HeavierTally => {
    const xs = picks.filter((p) => !k || p.kind === k);
    return { up: xs.filter((p) => p.read === "up").length, same: xs.filter((p) => p.read === "same").length, down: xs.filter((p) => p.read === "down").length, unknown: xs.filter((p) => p.read === null).length };
  };
  const compound = tally("compound"), isolation = tally("isolation"), all = tally(null);
  const need = T.heavierPicks.minPicks, n = picks.length, ready = n - all.unknown >= need;
  const sign = (t: HeavierTally): "up" | "down" | "same" | null => {
    const m = t.up + t.down;
    if (!ready || !m) return null;
    const p = Math.min(1, 2 * signTestP(Math.max(t.up, t.down), m));
    return p < T.heavierPicks.alpha ? (t.up > t.down ? "up" : "down") : "same";
  };
  const verdict = { compound: sign(compound), isolation: sign(isolation), all: sign(all) };
  const fmt = (t: HeavierTally) => `${t.up} up, ${t.same} same, ${t.down} down${t.unknown ? `, ${t.unknown} not judged yet` : ""}`;
  const kinds = [compound.up + compound.same + compound.down + compound.unknown ? `compounds ${fmt(compound)}` : null,
    isolation.up + isolation.same + isolation.down + isolation.unknown ? `isolation ${fmt(isolation)}` : null].filter(Boolean).join("; ");
  const say = (v: string | null) => (v === "up" ? "went up" : v === "down" ? "went down" : "no clear effect");
  const line = !n ? "No session loaded heavier than its Try yet."
    : !ready ? `Heavier than the Try: ${n} pick${n === 1 ? "" : "s"} (${kinds}). Verdict at ${need} judged picks (${need - (n - all.unknown)} more).`
    : `Heavier than the Try, ${n} picks: compounds ${say(verdict.compound)}, isolation ${say(verdict.isolation)} (sign test past each lift's wobble; ${kinds}).`;
  return { n, need, ready, compound, isolation, picks, latest: picks[0]?.day ?? null, verdict, line };
}
