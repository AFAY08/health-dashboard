/**
 * The program scorecard (coach.progress): "is it working?" as numbers the coach can't argue itself
 * into or out of. Each lift's e1RM over ~4 weeks (the same rows as coach.bulk) counts as up, held or
 * down; a one-sided sign test across lifts says whether "most lifts are going up" is more than chance.
 * Plus the week's last-session reads (coach.lifts[].signal), the lifts longest without a best, and the
 * lifts whose last session isn't a clean comparison because rest moved (v7 Part 6).
 * Facts only: v7's stall verdicts stay in SQL (coach.stalls); this never calls a lift stalled.
 */
import { T } from "./detectors/config";
import type { BulkQuality } from "./energy";
import type { LiftSummary } from "./lifts";
import { gate, type Gate } from "./types";

export interface ProgramProgress {
  gate: Gate;
  /** Lifts with a ~4-week e1RM change, and how they split (held = within ±T.progress.tiePct). */
  lifts: number; up: string[]; held: string[]; down: string[];
  /** Median e1RM change per week across lifts with a trend, as % of the lift's current e1RM. */
  medianPctPerWeek: number | null;
  /** Median days the lifts' changes span: 28 once there's 4 weeks of history, fewer before (say "over N days", not "4 weeks"). */
  spanDays: number | null;
  /** One-sided sign-test p-values over the up/down lifts (held ones dropped). */
  pUp: number | null; pDown: number | null;
  /** working: more lifts up than chance (p <= alpha); going_backwards: more down; unclear: neither; null: not enough lifts, or the changes span under T.progress.minSpanDays. */
  read: "working" | "going_backwards" | "unclear" | null;
  /** The last comparable session of each lift, by its own wobble (signal.read). */
  lastSessions: { up: string[]; typical: string[]; down: string[] };
  /** Lifts 3+ comparable sessions past their best e1RM, longest first (a fact, not a stall verdict). */
  sincePr: { exercise: string; sessions: number }[];
  /** Lifts whose last session's rest moved more than T.rest.toleranceMin from usual: not a clean comparison. */
  restOff: { exercise: string; usualMin: number; lastMin: number }[];
  /**
   * The same answer as it stood 2 weeks and 1 week before `through` (computed from the data up to that
   * day), then now: is it holding, improving or slipping? Filled by buildCoach; empty in unit calls.
   */
  trend: ProgressPoint[];
}
export interface ProgressPoint { through: string; read: ProgramProgress["read"]; up: number; held: number; down: number; medianPctPerWeek: number | null }

export const TREND_WEEKS_BACK = [2, 1];
export const progressPoint = (through: string, p: ProgramProgress): ProgressPoint =>
  ({ through, read: p.read, up: p.up.length, held: p.held.length, down: p.down.length, medianPctPerWeek: p.medianPctPerWeek });

const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** P(X >= k) for X ~ Binomial(n, 0.5). */
export function signTestP(k: number, n: number): number {
  if (n <= 0) return 1;
  let c = 1, sum = 0; // c = C(n, i)
  for (let i = 0; i <= n; i++) { if (i >= k) sum += c; c = (c * (n - i)) / (i + 1); }
  return sum / 2 ** n;
}

export function programProgress(lifts: LiftSummary[], bulk: BulkQuality): ProgramProgress {
  const tie = T.progress.tiePct;
  const up = bulk.lifts.filter((l) => l.e1rmChangePct > tie).map((l) => l.exercise);
  const down = bulk.lifts.filter((l) => l.e1rmChangePct < -tie).map((l) => l.exercise);
  const held = bulk.lifts.filter((l) => Math.abs(l.e1rmChangePct) <= tie).map((l) => l.exercise);
  const g = gate("program_progress", "Is the program working", bulk.lifts.length, T.progress.minLifts, "lifts with a 4-week change");
  const n = up.length + down.length;
  const pUp = n ? r3(signTestP(up.length, n)) : null;
  const pDown = n ? r3(signTestP(down.length, n)) : null;
  const span = median(bulk.lifts.map((l) => l.days ?? 28));
  const longEnough = span !== null && span >= T.progress.minSpanDays;
  const read = !g.ready || !longEnough ? null : pUp !== null && pUp <= T.progress.alpha ? "working" : pDown !== null && pDown <= T.progress.alpha ? "going_backwards" : "unclear";

  const perWeek = lifts.flatMap((l) => l.e1rmPerWeek !== null && l.lastComparable?.e1rm ? [(l.e1rmPerWeek / l.lastComparable.e1rm) * 100] : []);
  const med = median(perWeek);
  const by = (r: "up" | "typical" | "down") => lifts.filter((l) => l.signal.read === r).map((l) => l.exercise);

  return {
    gate: g, lifts: bulk.lifts.length, up, held, down,
    spanDays: span === null ? null : Math.round(span),
    medianPctPerWeek: med === null ? null : r1(med),
    pUp, pDown, read,
    lastSessions: { up: by("up"), typical: by("typical"), down: by("down") },
    sincePr: lifts.filter((l) => (l.signal.sessionsSincePr ?? 0) >= 3).map((l) => ({ exercise: l.exercise, sessions: l.signal.sessionsSincePr as number }))
      .sort((a, b) => b.sessions - a.sessions),
    restOff: lifts.filter((l) => l.rest.withinUsual === false).map((l) => ({ exercise: l.exercise, usualMin: l.rest.usualMin as number, lastMin: l.rest.lastMin as number })),
    trend: [],
  };
}
