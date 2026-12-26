/**
 * What Submit gives back (Part 3 of the owner's 2026-12-10 brief, ADR-047): after "Finished.", the
 * session's PRs, Try numbers met, each lift up / same / down against its last comparable session (normal
 * wobble = same, T.signal), and weight increases earned (v7 add_weight from this session). A lift that
 * isn't comparable (flagged, no earlier comparable session, too little history for its wobble, or rest
 * moved more than T.rest.toleranceMin) is left out and only counted. Pure.
 */
import { GYM_CALIBRATION, liftSummary, wobbleBar } from "./coach/lifts";
import type { DataFlag, SetRow } from "./coach/types";
import type { Movement } from "./types";
import { isCappedLift, PICK_LABEL, setPick, tryResult, type TryNext, underCap } from "./workout";

/** `wobblePct`: the line the change must pass to count as up or down (1.5x the lift's usual move, at least 1%: `wobbleBar`). */
export interface LiftRead { exercise: string; read: "up" | "same" | "down"; pct: number; usualPct: number; wobblePct: number; top: string }
export interface SessionSummary {
  prs: string[];
  tries: { exercise: string; met: number; of: number }[];
  lifts: LiftRead[];
  earned: string[];
  /** Lifts left out because they can't be compared, with why (one word each). */
  notCompared: { exercise: string; why: string }[];
  /** Working sets done off the Try (your own pick), named: "Bench set 1: 190 × 5 (Try 185 × 7, heavier)". */
  offPlan: string[];
  /**
   * The 1 RIR cap (ADR-086), each capped lift done this session: kept (every working set at 1+ RIR, "235 × 6/4 @1/1")
   * or not, with the sets under it ("set 2: 235 × 4 @0"). A set without RIR isn't judged.
   */
  cap: { exercise: string; kept: boolean; line: string }[];
}

/** A lift whose previous comparable session is older than this isn't compared up / same / down (ADR-054). */
export const MAX_GAP_DAYS = 21;
const gapDays = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const MIN_PR_HISTORY = 2;   // a PR needs at least two earlier comparable sessions (as on Today, ADR-046)
const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

export function sessionSummary(x: {
  sessionId: string; dayName: string; day: string; exercises: string[];
  /** Every comparable-history set for these lifts up to this session, this session included (workout_set_metrics). */
  sets: SetRow[]; flags?: DataFlag[];
  tries?: Map<string, TryNext> | Record<string, TryNext>;
  movements?: Movement[];
}): SessionSummary {
  const out: SessionSummary = { prs: [], tries: [], lifts: [], earned: [], notCompared: [], offPlan: [], cap: [] };
  const tries = x.tries instanceof Map ? x.tries : new Map(Object.entries(x.tries ?? {}));
  const mine = x.sets.filter((s) => s.session_id === x.sessionId);
  for (const ex of x.exercises) {
    if (!mine.some((s) => s.exercise === ex && !s.is_warmup)) continue;
    if (isCappedLift(ex)) {
      const work = mine.filter((s) => s.exercise === ex && !s.is_warmup).sort((a, b) => a.set_no - b.set_no);
      const judged = work.filter((s) => s.rir !== null && s.rir !== undefined);
      const under = judged.filter((s) => underCap(ex, s.rir));
      if (under.length) out.cap.push({ exercise: ex, kept: false, line: under.map((s) => `set ${s.set_no}: ${fmtW(Number(s.weight))} × ${s.reps} @${s.rir}`).join(", ") });
      else if (judged.length === work.length) out.cap.push({ exercise: ex, kept: true, line: `${fmtW(Number(work[0].weight))} × ${work.map((s) => s.reps).join("/")} @${work.map((s) => s.rir).join("/")}` });
    }
    const t = tries.get(ex);
    if (t?.sets.length) {
      const r = tryResult(t, mine.map((s) => ({ ...s, weight: Number(s.weight), reps: Number(s.reps) })), ex);
      if (r.done) out.tries.push({ exercise: ex, met: r.met, of: t.sets.length });
      t.sets.forEach((target, k) => {
        const did = mine.find((s) => s.exercise === ex && !s.is_warmup && s.set_no === k + 1);
        if (!did) return;
        const pick = setPick(target, { weight: Number(did.weight), reps: Number(did.reps) });
        if (pick !== "try") out.offPlan.push(`${ex} set ${k + 1}: ${fmtW(Number(did.weight))} × ${did.reps} (Try ${fmtW(target.weight)} × ${target.reps}, ${PICK_LABEL[pick]})`);
      });
    }
    const l = liftSummary(x.sets.filter((s) => s.day <= x.day), ex, undefined, x.flags ?? []);
    const last = l.last;
    if (!last || last.session_id !== x.sessionId) continue;
    const top = `${fmtW(last.topWeight)} × ${Math.max(...last.repsAtTop)}`;
    // The first sessions after a gym switch set its numbers (ADR-096): neither is compared, and the first back isn't either.
    if (last.gymStart || last.flag?.kind === GYM_CALIBRATION.kind) { out.notCompared.push({ exercise: ex, why: "gym" }); continue; }
    if (last.flag) { out.notCompared.push({ exercise: ex, why: "flagged" }); continue; }
    const comparable = l.exposures.filter((e) => !e.flag);
    if (l.rest.withinUsual === false) { out.notCompared.push({ exercise: ex, why: "rest" }); continue; }
    if (l.isPr && comparable.length > MIN_PR_HISTORY) out.prs.push(`${ex} ${fmtW(last.bestSet.weight)} × ${last.bestSet.reps}: best set yet`);
    const prev = comparable.at(-2);
    if (prev && gapDays(prev.day, last.day) > MAX_GAP_DAYS) { out.notCompared.push({ exercise: ex, why: "gap" }); continue; }
    if (l.signal.read === null || l.signal.lastPct === null || l.signal.typicalPct === null) {
      out.notCompared.push({ exercise: ex, why: comparable.length < 2 ? "first" : "history" });
      continue;
    }
    out.lifts.push({ exercise: ex, read: l.signal.read === "typical" ? "same" : l.signal.read, pct: l.signal.lastPct, usualPct: l.signal.typicalPct,
      wobblePct: Math.round((wobbleBar(l.signal.typicalPct) as number) * 10) / 10, top });
  }
  const done = new Set(mine.filter((s) => !s.is_warmup).map((s) => s.exercise));
  out.earned = (x.movements ?? []).filter((m) => m.day_name === x.dayName && m.status === "add_weight" && m.last_day === x.day && done.has(m.exercise))
    .map((m) => m.exercise);
  return out;
}
