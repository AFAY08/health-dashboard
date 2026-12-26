/**
 * Analytics → Lifts (ADR-098): each lift's sessions, best set and trend, from the coach's cached sets
 * (180 days, working sets only, in the gym toggle's numbers). Pure.
 */
import type { SetRow } from "./coach/types";
import { exposures } from "./flags";
import { addDays } from "./time";

export interface LiftSession { session_id: string; day: string; day_name: string; sets: string; e1rm: number }
export interface LiftSummary {
  exercise: string;
  best: { weight: number; reps: number; day: string } | null;
  last: LiftSession | null;
  /** Best e1RM of the last session vs the best of the sessions 4+ weeks before it, in %; null without both. */
  change4w: number | null;
  sessions: LiftSession[];
}

const n = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const setsText = (rows: SetRow[]) => rows.map((s) => `${n(s.weight)}×${s.reps}${s.rir !== null && s.rir !== undefined ? ` @${n(Number(s.rir))}` : ""}`).join(" · ");

export function liftSummaries(sets: SetRow[]): LiftSummary[] {
  const work = sets.filter((s) => !s.is_warmup && s.weight > 0);
  const ex = exposures(work);
  const out: LiftSummary[] = [];
  for (const [exercise, list] of ex) {
    const sessions: LiftSession[] = list.map((e) => {
      const rows = work.filter((s) => s.session_id === e.session_id && s.exercise === exercise).sort((a, b) => a.set_no - b.set_no);
      return { session_id: e.session_id, day: e.day, day_name: rows[0]?.day_name ?? "", sets: setsText(rows), e1rm: Math.round(e.e1rm * 10) / 10 };
    });
    let best: LiftSummary["best"] = null, bestE = 0;
    for (const e of list) if (e.e1rm > bestE) { bestE = e.e1rm; best = { ...e.best, day: e.day }; }
    const last = list.at(-1)!;
    const before = list.filter((e) => e.day <= addDays(last.day, -28)).at(-1);
    out.push({ exercise, best, last: sessions.at(-1) ?? null, sessions: [...sessions].reverse(),
      change4w: before ? Math.round(((last.e1rm - before.e1rm) / before.e1rm) * 1000) / 10 : null });
  }
  return out;
}
