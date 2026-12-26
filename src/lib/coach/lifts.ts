/**
 * Per-lift strength history from working sets: top set, estimated 1RM (RIR-adjusted
 * Epley, computed in SQL as workout_set_metrics.e1rm), trend, PRs, usual weight jump,
 * effort adherence (Training Philosophy v7: every working set at 0-1 RIR).
 */
import { T } from "./detectors/config";
import { slope } from "./weight";
import { gate, type DataFlag, type Gate, type LiftGoal, type SetRow } from "./types";

export const TREND_SESSIONS = 3;
export const PROJECTION_SESSIONS = 4;

export interface Exposure {
  session_id: string; day: string; day_name: string;
  topWeight: number; repsAtTop: number[]; setsAtTop: number; workingSets: number;
  e1rm: number; rirLogged: number; rirOnTarget: number; restMedian: number | null;
  /** The working set that moved the most weight × reps (ties: the heavier). A PR beats the best of these (ADR-095). */
  bestSet: { weight: number; reps: number; load: number };
  /** Not comparable (different gym, estimated loads…): counted as training, never judged. */
  flag: { kind: string; note: string; source: string } | null;
  /**
   * A checked lift's first judged session at a different gym than its last judged one: the anchor going there, or
   * the first session back (ADR-096). It starts that gym's numbers: never a PR, never compared, and the best set
   * restarts at it, as v7's best does (migration 20261213000004).
   */
  gymStart?: boolean;
}

export interface LiftSummary {
  exercise: string;
  exposures: Exposure[];                 // oldest first, flagged ones included
  last: Exposure | null;                 // most recent, even if flagged
  lastComparable: Exposure | null;       // most recent unflagged: what the next session is judged against
  previous: Exposure | null;
  bestE1rm: number | null;
  isPr: boolean;                         // last exposure's best set moved more weight × reps than any before it (ADR-095)
  trendGate: Gate;
  e1rmPerWeek: number | null;            // slope over the exposures (needs TREND_SESSIONS spanning T.liftTrend.minSpanDays; null before)
  /** Days from the first to the last comparable session: the span the trend would be measured over. */
  trendSpanDays: number | null;
  change4w: number | null;               // e1RM now vs ~4 weeks ago (or vs the first session, when there's less history)
  /** The exposure change4w is measured from: the last one 28+ days before the latest, else the first. */
  change4wFrom: string | null;
  usualJump: number | null;              // median positive change in top weight between exposures
  effort: { logged: number; onTarget: number; share: number | null };   // working sets at 0-1 RIR
  goal: null | { target_weight: number; target_reps: number; targetE1rm: number; remaining: number; weeksAtCurrentRate: number | null; by_date: string | null };
  /**
   * Is the last change real or this lift's usual session-to-session wobble? `typicalPct`: median absolute
   * % e1RM change between consecutive comparable exposures (null until T.signal.minChanges changes).
   * `lastPct`: last comparable vs the one before. `read`: `up` / `down` when beyond T.signal.beyond x typical,
   * else `typical`; null while waiting. `sessionsSincePr`: comparable exposures since the best set (weight × reps).
   */
  signal: { typicalPct: number | null; lastPct: number | null; n: number; read: "up" | "down" | "typical" | null; sessionsSincePr: number | null };
  /**
   * v7 Part 6 rest check on the last comparable exposure: `usualMin` is the median of the earlier comparable
   * exposures' median rest, `lastMin` the last one's. `withinUsual` is true when rest stayed within
   * T.rest.toleranceMin of the usual, false when it didn't (that session isn't a clean comparison), and
   * null when either side wasn't logged (v7: "say it can't be checked").
   */
  rest: { usualMin: number | null; lastMin: number | null; offByMin: number | null; withinUsual: boolean | null };
}

const epley = (w: number, reps: number) => Math.round(w * (1 + reps / 30) * 10) / 10;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Same rule as SQL flag_excludes_set: an active 'exclude' flag on the session, exercise or set. */
export function setExcluded(flags: DataFlag[], s: Pick<SetRow, "session_id" | "exercise" | "set_no" | "is_warmup">) {
  return flags.some((f) => f.effect === "exclude" && f.session_id === s.session_id &&
    (f.scope === "session" || (f.scope === "exercise" && f.exercise === s.exercise) ||
     (f.scope === "set" && f.exercise === s.exercise && f.set_no === s.set_no && !!f.is_warmup === s.is_warmup)));
}
/** Same rule as SQL flag_not_comparable. */
export function notComparableFlag(flags: DataFlag[], session_id: string, exercise: string) {
  return flags.find((f) => f.effect === "not_comparable" && f.session_id === session_id && (f.scope === "session" || f.exercise === exercise)) ?? null;
}

/**
 * Load step for a lift (the owner's equipment): per-exercise config, else a name rule (barbell,
 * dumbbell, pulldown), else the machine/cable default. Weights the coach suggests move in these steps.
 */
export function smallestIncrement(_l: LiftSummary | undefined, exercise: string): { lb: number; source: string } {
  const cfg = (T.progression.incrementLb as Record<string, number>)[exercise];
  if (cfg) return { lb: cfg, source: "configured" };
  const name = exercise.toLowerCase();
  const rule = T.progression.incrementByName.find((r) => r.contains.some((w) => name.includes(w)));
  if (rule) return { lb: rule.lb, source: `${rule.contains.find((w) => name.includes(w))} rule` };
  return { lb: T.progression.defaultIncrementLb, source: "machine/cable default" };
}

/** A jump rounded to whole load steps (at least one step). */
export function onStep(jump: number, step: number): number {
  return Math.max(1, Math.round(jump / step)) * step;
}

/** The flag a calibration session carries (SQL gym_role, ADR-096): counted as training, never judged. */
export const GYM_CALIBRATION = { kind: "gym_switch", note: "First sessions on the other gym's machine: the better one set its numbers", source: "app" } as const;

export function exposuresOf(sets: SetRow[], exercise: string, flags: DataFlag[] = []): Exposure[] {
  const bySession = new Map<string, SetRow[]>();
  const gymOf = new Map<string, string>();
  for (const s of sets) if (s.exercise === exercise && !s.is_warmup && !setExcluded(flags, s)) bySession.set(s.session_id, [...(bySession.get(s.session_id) ?? []), s]);
  const out: Exposure[] = [];
  for (const [session_id, rows] of bySession) {
    const top = Math.max(...rows.map((r) => Number(r.weight)));
    const atTop = rows.filter((r) => Number(r.weight) === top).sort((a, b) => a.set_no - b.set_no);
    const rir = rows.filter((r) => r.rir !== null);
    const best = rows.map((r) => ({ weight: Number(r.weight), reps: r.reps, load: Number(r.weight) * r.reps }))
      .reduce((b, s) => (s.load > b.load || (s.load === b.load && s.weight > b.weight) ? s : b));
    out.push({
      session_id, day: rows[0].day, day_name: rows[0].day_name,
      topWeight: top, repsAtTop: atTop.map((r) => r.reps), setsAtTop: atTop.length, workingSets: rows.length,
      e1rm: Math.max(...rows.map((r) => Number(r.e1rm))),
      rirLogged: rir.length, rirOnTarget: rir.filter((r) => (r.rir as number) <= T.progression.rirMax).length,
      restMedian: median(rows.map((r) => r.rest_min).filter((v): v is number => v !== null).map(Number)),
      bestSet: { weight: best.weight, reps: best.reps, load: Math.round(best.load * 10) / 10 },
      flag: (() => {
        const f = notComparableFlag(flags, session_id, exercise);
        if (f) return { kind: f.kind, note: f.note, source: f.source };
        // The first session on the other gym's machine that wasn't the better of the two (ADR-096).
        return rows.some((r) => r.gym_role === "calibration") ? GYM_CALIBRATION : null;
      })(),
    });
    gymOf.set(session_id, rows[0].gym ?? "college");
  }
  // Two sessions on one day both count, in the order they started (ADR-054).
  const started = new Map<string, string>();
  for (const s of sets) if (s.exercise === exercise && s.session_started) started.set(s.session_id, s.session_started);
  const at = (e: Exposure) => (started.has(e.session_id) ? Date.parse(started.get(e.session_id)!) : 0);
  out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : at(a) - at(b) || (a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0)));
  // A converted lift (it has a ratio, so the database tags its first sessions) restarts its numbers at each gym
  // switch, as v7 does: flagged sessions don't count as the gym it was last judged at (ADR-096).
  if (sets.some((s) => s.exercise === exercise && s.gym_role)) {
    let lastGym: string | null = null;
    for (const e of out) {
      if (e.flag) continue;
      const g = gymOf.get(e.session_id) ?? "college";
      if (lastGym !== null && g !== lastGym) e.gymStart = true;
      lastGym = g;
    }
  }
  return out;
}

/** The index the best set is counted from for the comparable exposure at `k`: its gym's latest start (ADR-096), else 0. */
export const bestFrom = (ex: { gymStart?: boolean }[], k: number) => { for (let i = k; i > 0; i--) if (ex[i].gymStart) return i; return 0; };

export function liftSummary(sets: SetRow[], exercise: string, goal: LiftGoal | undefined, flags: DataFlag[] = []): LiftSummary {
  const all = exposuresOf(sets, exercise, flags);
  // Everything that judges strength uses comparable exposures only.
  const ex = all.filter((e) => !e.flag);
  const last = all[all.length - 1] ?? null;
  const lastComparable = ex[ex.length - 1] ?? null;
  const previous = ex[ex.length - 2] ?? null;
  // The best set since the gym the last session was at started its numbers (ADR-096; the whole history at one gym).
  const from = ex.length ? bestFrom(ex, ex.length - 1) : 0;
  const bestLoadBefore = ex.slice(from, -1).reduce((m, e) => Math.max(m, e.bestSet.load), 0);
  const bestE1rm = ex.length ? Math.max(...ex.map((e) => e.e1rm)) : null;
  const trendGate = gate(`lift_trend:${exercise}`, `${exercise} strength trend`, ex.length, TREND_SESSIONS, "comparable sessions");

  let e1rmPerWeek: number | null = null;
  const trendSpanDays = lastComparable ? Math.round((Date.parse(lastComparable.day) - Date.parse(ex[0].day)) / 864e5) : null;
  let change4w: number | null = null;
  let change4wFrom: string | null = null;
  if (trendGate.ready && lastComparable) {
    const base = Date.parse(ex[0].day);
    const s = slope(ex.map((e) => ({ x: (Date.parse(e.day) - base) / 864e5, y: e.e1rm })));
    // A slope over a few days extrapolates one good (or bad) session into a weekly rate: wait for the span.
    e1rmPerWeek = s === null || (trendSpanDays ?? 0) < T.liftTrend.minSpanDays ? null : Math.round(s * 7 * 10) / 10;
    const cutoff = Date.parse(lastComparable.day) - 28 * 864e5;
    const ref = [...ex].reverse().find((e) => Date.parse(e.day) <= cutoff) ?? ex[0];
    change4w = Math.round((lastComparable.e1rm - ref.e1rm) * 10) / 10;
    change4wFrom = ref.day;
  }
  // A move across a gym switch is a different machine, not a jump or a session-to-session wobble (ADR-096).
  const jumps = ex.slice(1).map((e, i) => (e.gymStart ? 0 : e.topWeight - ex[i].topWeight)).filter((d) => d > 0);
  const logged = ex.reduce((a, e) => a + e.rirLogged, 0);
  const onTarget = ex.reduce((a, e) => a + e.rirOnTarget, 0);

  let goalOut: LiftSummary["goal"] = null;
  if (goal) {
    const targetE1rm = epley(goal.target_weight, goal.target_reps);
    const remaining = lastComparable ? Math.round((targetE1rm - lastComparable.e1rm) * 10) / 10 : targetE1rm;
    const weeks = ex.length >= PROJECTION_SESSIONS && e1rmPerWeek && e1rmPerWeek > 0 && remaining > 0
      ? Math.round((remaining / e1rmPerWeek) * 10) / 10 : null;
    goalOut = { target_weight: goal.target_weight, target_reps: goal.target_reps, targetE1rm, remaining, weeksAtCurrentRate: weeks, by_date: goal.by_date };
  }

  const steps = ex.slice(1).map((e, i) => (e.gymStart ? null : ((e.e1rm - ex[i].e1rm) / ex[i].e1rm) * 100));
  const pcts = steps.filter((p): p is number => p !== null);
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const typical = pcts.length >= T.signal.minChanges ? r1(median(pcts.map(Math.abs)) as number) : null;
  const lastStep = steps.length ? steps[steps.length - 1] : null;
  const lastPct = lastStep === null ? null : r1(lastStep);
  const bar = wobbleBar(typical);
  const prAt = ex.length ? ex.reduce((b, e, i) => (i >= from && e.bestSet.load >= ex[b].bestSet.load ? i : b), from) : -1;
  const signal: LiftSummary["signal"] = {
    typicalPct: typical, lastPct, n: pcts.length,
    read: bar === null || lastPct === null ? null : Math.abs(lastPct) <= bar ? "typical" : lastPct > 0 ? "up" : "down",
    sessionsSincePr: prAt < 0 ? null : ex.length - 1 - prAt,
  };

  const usualRest = median(ex.slice(0, -1).map((e) => e.restMedian).filter((v): v is number => v !== null));
  const lastRest = lastComparable?.restMedian ?? null;
  const offBy = usualRest === null || lastRest === null ? null : r1(lastRest - usualRest);
  const rest: LiftSummary["rest"] = { usualMin: usualRest === null ? null : r1(usualRest), lastMin: lastRest === null ? null : r1(lastRest), offByMin: offBy,
    withinUsual: offBy === null ? null : Math.abs(offBy) <= T.rest.toleranceMin };

  return {
    exercise, exposures: all, last, lastComparable, previous, bestE1rm, signal, rest,
    isPr: !!last && !last.flag && !last.gymStart && ex.length > 1 && last.bestSet.load > bestLoadBefore,
    trendGate, e1rmPerWeek, trendSpanDays, change4w, change4wFrom, usualJump: median(jumps),
    effort: { logged, onTarget, share: logged ? Math.round((onTarget / logged) * 100) / 100 : null },
    goal: goalOut,
  };
}

/**
 * PRs by the Submit summary's rule (ADR-047), the one rule everywhere (Today's wins, Progress, the month): an unflagged
 * session whose best set moved more weight × reps than every earlier unflagged one's (the owner, ADR-095), with at
 * least two earlier, and its rest within the usual.
 */
export function prExposures<E extends { day: string; bestSet: { load: number }; flag: unknown; restMedian?: number | null; gymStart?: boolean }>(exposures: E[], dayOne: string | null = null): E[] {
  // History starts at day one, as the Submit summary's (ADR-045).
  const ex = exposures.filter((e) => !e.flag && (dayOne === null || e.day >= dayOne));
  const out: E[] = [];
  for (let k = 2; k < ex.length; k++) {
    const e = ex[k];
    // The first session after a gym switch starts that gym's numbers; later ones beat the best since it (ADR-096).
    if (e.gymStart) continue;
    if (!(e.bestSet.load > Math.max(...ex.slice(bestFrom(ex, k - 1), k).map((p) => p.bestSet.load)))) continue;
    const usual = median(ex.slice(0, k).map((p) => p.restMedian).filter((v): v is number => v !== null && v !== undefined));
    if (usual !== null && e.restMedian != null && Math.abs(Math.round((e.restMedian - usual) * 10) / 10) > T.rest.toleranceMin) continue;
    out.push(e);
  }
  return out;
}

/** The line a session must pass to count as a real move: 1.5x the lift's usual move, at least 1% (T.signal). null until the usual move is known. */
export function wobbleBar(typicalPct: number | null): number | null {
  return typicalPct === null ? null : Math.max(typicalPct * T.signal.beyond, T.signal.floorPct);
}
