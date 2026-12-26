/**
 * One-time session orders (ADR-026/027) as context for the coach: which sessions in the last 28
 * days were done out of program order, which lifts moved (a lift for the same muscle moved around
 * them, ADR-095; program place vs where it was done), and how each did against its last normal session. v7 never judges these exposures
 * (they carry a not_comparable flag); this summary lets the AI weigh them as a small factor, as
 * much as the context calls for: a lift that keeps doing better or worse when moved, or reorders
 * becoming common.
 */
import { addDays } from "../time";
import type { LiftSummary } from "./lifts";
import type { DataFlag, ProgramRow, SessionNote } from "./types";

/** Must equal public.session_order_flag_note() (migration 20261130000001); test/reorders.test.ts checks it. */
export const ORDER_FLAG_NOTE = "Done out of program order this session (one-time reorder in the logger)";

export interface MovedLift {
  exercise: string; programPosition: number | null; donePosition: number;
  e1rm: number | null; lastNormalE1rm: number | null; changePct: number | null;
}
export interface ReorderSession { session_id: string; day: string; day_name: string; order: string[]; moved: MovedLift[] }
export interface ReorderSummary {
  /** Sessions in the last 28 days done in a one-off order. */
  sessions: ReorderSession[];
  /** Per lift: how often it was moved in those 28 days (most first). */
  byLift: { exercise: string; times: number; lastDay: string }[];
}

export function reorderSummary(sessions: SessionNote[], flags: DataFlag[], lifts: Map<string, LiftSummary>, program: ProgramRow[], through: string): ReorderSummary {
  const since = addDays(through, -27);
  const out: ReorderSession[] = [];
  for (const s of sessions) {
    if (!s.exercise_sequence?.length || s.day < since || s.day > through) continue;
    const prog = program.filter((p) => p.day_name === s.day_name).sort((a, b) => a.order - b.order).map((p) => p.exercise);
    const movedNames = flags.filter((f) => f.session_id === s.session_id && f.note === ORDER_FLAG_NOTE && f.exercise).map((f) => f.exercise as string);
    const moved = movedNames.map((exercise): MovedLift => {
      const ex = lifts.get(exercise)?.exposures ?? [];
      const here = ex.find((e) => e.session_id === s.session_id) ?? null;
      const before = ex.filter((e) => !e.flag && e.day < s.day).at(-1) ?? null;
      const changePct = here && before && before.e1rm > 0 ? Math.round(((here.e1rm - before.e1rm) / before.e1rm) * 1000) / 10 : null;
      const p = prog.indexOf(exercise);
      return { exercise, programPosition: p >= 0 ? p + 1 : null, donePosition: s.exercise_sequence!.indexOf(exercise) + 1,
        e1rm: here?.e1rm ?? null, lastNormalE1rm: before?.e1rm ?? null, changePct };
    });
    out.push({ session_id: s.session_id, day: s.day, day_name: s.day_name, order: s.exercise_sequence, moved });
  }
  out.sort((a, b) => (a.day < b.day ? 1 : -1));
  const count = new Map<string, { times: number; lastDay: string }>();
  for (const s of out) for (const m of s.moved) {
    const c = count.get(m.exercise);
    count.set(m.exercise, { times: (c?.times ?? 0) + 1, lastDay: c && c.lastDay > s.day ? c.lastDay : s.day });
  }
  const byLift = [...count].map(([exercise, c]) => ({ exercise, ...c })).sort((a, b) => b.times - a.times || a.exercise.localeCompare(b.exercise));
  return { sessions: out, byLift };
}
