/**
 * RIR calibration and within-session fall-off, from the lifter's own sets (they can't see these
 * across weeks): when a set logged at 0-1 RIR is followed, at the same load, by a set with MORE
 * reps, the first wasn't that close to failure, and every "add weight at 0-1 RIR" rule (v7 and the
 * progression detector) leans on that number being honest. Rest is a confound, so only a strict
 * rep increase counts. Facts only: no load or volume advice (v7 owns it).
 */
import { addDays } from "../time";
import { setExcluded } from "./lifts";
import { gate, type DataFlag, type Gate, type SetRow } from "./types";

export const EFFORT_WINDOW_DAYS = 28;
export const EFFORT_MIN_PAIRS = 8;
/** At or above this share of near-failure sets followed by a rep increase, RIR is probably being underestimated. */
export const UNDERESTIMATE_SHARE = 0.3;

export interface EffortLift {
  exercise: string;
  /** Consecutive same-load working-set pairs whose first set was logged at 0-1 RIR. */
  pairs: number;
  /** ...of which the next set got strictly more reps. */
  moreRepsNext: number;
  /** Average reps lost from set 1 to set 2 at the same load (null with no such pair). */
  avgDropSet1to2: number | null;
}
export interface EffortCalibration {
  gate: Gate;
  windowDays: number;
  pairs: number; moreRepsNext: number; share: number | null;
  /** `rir_likely_underestimated` when the share is at least 30% on 8+ pairs; `consistent` otherwise; null while waiting. */
  read: "rir_likely_underestimated" | "consistent" | null;
  lifts: EffortLift[];
}

export function effortCalibration(sets: SetRow[], flags: DataFlag[], through: string): EffortCalibration {
  const from = addDays(through, -(EFFORT_WINDOW_DAYS - 1));
  const mine = sets.filter((s) => !s.is_warmup && s.day >= from && s.day <= through && !setExcluded(flags, s));
  const bySE = new Map<string, SetRow[]>();
  for (const s of mine) bySE.set(`${s.session_id}|${s.exercise}`, [...(bySE.get(`${s.session_id}|${s.exercise}`) ?? []), s]);
  const lifts = new Map<string, { pairs: number; more: number; drops: number[] }>();
  for (const rows of bySE.values()) {
    const ordered = [...rows].sort((a, b) => a.set_no - b.set_no);
    const row = lifts.get(ordered[0].exercise) ?? { pairs: 0, more: 0, drops: [] };
    for (let k = 0; k + 1 < ordered.length; k++) {
      const a = ordered[k], b = ordered[k + 1];
      if (Number(a.weight) !== Number(b.weight)) continue;
      if (k === 0) row.drops.push(a.reps - b.reps);
      if (a.rir === null || Number(a.rir) > 1) continue;
      row.pairs++;
      if (b.reps > a.reps) row.more++;
    }
    lifts.set(ordered[0].exercise, row);
  }
  const rows: EffortLift[] = [...lifts.entries()].map(([exercise, v]) => ({
    exercise, pairs: v.pairs, moreRepsNext: v.more,
    avgDropSet1to2: v.drops.length ? Math.round((v.drops.reduce((a, b) => a + b, 0) / v.drops.length) * 10) / 10 : null,
  })).filter((l) => l.pairs > 0 || l.avgDropSet1to2 !== null).sort((a, b) => b.pairs - a.pairs);
  const pairs = rows.reduce((a, l) => a + l.pairs, 0), more = rows.reduce((a, l) => a + l.moreRepsNext, 0);
  const g = gate("effort_calibration", "RIR calibration", pairs, EFFORT_MIN_PAIRS, "same-load set pairs in 28 days");
  const share = pairs ? Math.round((more / pairs) * 100) / 100 : null;
  return { gate: g, windowDays: EFFORT_WINDOW_DAYS, pairs, moreRepsNext: more, share,
    read: !g.ready || share === null ? null : share >= UNDERESTIMATE_SHARE ? "rir_likely_underestimated" : "consistent", lifts: rows };
}
