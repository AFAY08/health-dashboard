/**
 * The gym (refine 2, Part 3, ADR-059): plate math, a warm-up ramp, the next PR, usual rest, session pace.
 * Pure: the logger and the Tonight card call these. v7 owns loads: nothing here changes a set or the program.
 */
import { T } from "./coach/detectors/config";
import { CAP_RIR, isCappedLift } from "./workout";
const fmt = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

/**
 * A capped lift's record (Squat and SLDL, ADR-086): its newest `T.safety.capSessions` sessions with RIR on every
 * working set, and in how many every working set kept 1+ RIR. Shown on the lift's card in the gym and read by
 * the coach (`coach.cap`), so the morning note and the logger count the same sessions. Null for an uncapped lift
 * or one with no judged session.
 */
export interface CapSession { day: string; kept: boolean; sets: string }
export interface CapRecord { exercise: string; kept: number; of: number; sessions: CapSession[]; line: string }
export function capRecord(rows: { session_id: string; day: string; exercise: string; set_no: number; weight: number | null; reps: number | null; rir: number | null; is_warmup: boolean }[],
  exercise: string, n: number = T.safety.capSessions): CapRecord | null {
  if (!isCappedLift(exercise)) return null;
  const by = new Map<string, { day: string; sets: typeof rows }>();
  for (const r of rows) {
    if (r.exercise !== exercise || r.is_warmup) continue;
    const g = by.get(r.session_id) ?? { day: r.day, sets: [] };
    g.sets.push(r);
    by.set(r.session_id, g);
  }
  const sessions = [...by].sort((a, b) => (a[1].day === b[1].day ? (a[0] < b[0] ? 1 : -1) : a[1].day < b[1].day ? 1 : -1))
    .map(([, g]) => g).filter((g) => g.sets.every((s) => s.rir !== null && s.rir !== undefined)).slice(0, n)
    .map((g): CapSession => {
      const sets = [...g.sets].sort((a, b) => a.set_no - b.set_no);
      return { day: g.day, kept: sets.every((s) => Number(s.rir) >= CAP_RIR),
        sets: `${fmt(Number(sets[0].weight ?? 0))} × ${sets.map((s) => s.reps ?? "?").join("/")} @${sets.map((s) => fmt(Number(s.rir))).join("/")}` };
    });
  if (!sessions.length) return null;
  const kept = sessions.filter((s) => s.kept).length, of = sessions.length;
  const line = of === 1 ? (kept ? "kept on your last session" : "broken on your last session") : `kept on ${kept} of your last ${of} sessions`;
  return { exercise, kept, of, sessions, line };
}
