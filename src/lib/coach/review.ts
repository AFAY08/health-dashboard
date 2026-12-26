/** Review of the most recent session against each lift's previous exposure. */
import { addDays } from "../time";
import type { LiftSummary } from "./lifts";
import { gate, type Gate } from "./types";

export interface LiftReview {
  exercise: string; result: "up" | "same" | "down" | "first" | "flagged"; flag: string | null;
  today: string; before: string | null; e1rmDelta: number | null; effortShare: number | null; restMedian: number | null;
  /** Set when the weight and reps read the same but the e1RM moved: the RIR logged decided it (copy it, don't call it a different session). */
  why?: string;
  /**
   * Past this lift's usual wobble? `lifts[].signal.read` for this session ("up" / "down" = real, "typical" =
   * within the wobble, null = the wobble isn't known yet). `result` is only the raw move (over 0.5 lb): a +0.8 lb
   * e1RM is "up" there and "typical" here. Better or worse is said only on this (ADR-036).
   */
  signal: "up" | "down" | "typical" | null;
}
export interface SessionReview { gate: Gate; day: string | null; day_name: string | null; recent: boolean; lifts: LiftReview[]; summary: { up: number; same: number; down: number; first: number; flagged: number } }

const fmt = (w: number, reps: number[]) => `${Number.isInteger(w) ? w : w.toFixed(1)} × ${reps.join("/")}`;

export function lastSessionReview(lifts: Map<string, LiftSummary>, through: string): SessionReview {
  let day: string | null = null; let day_name: string | null = null;
  for (const l of lifts.values()) if (l.last && l.last.day <= through && (!day || l.last.day > day)) { day = l.last.day; day_name = l.last.day_name; }
  const g = gate("session_review", "Session review", day ? 1 : 0, 1, "logged session");
  const out: LiftReview[] = [];
  if (day) {
    for (const l of lifts.values()) {
      const idx = l.exposures.findIndex((e) => e.day === day);
      if (idx < 0) continue;
      const cur = l.exposures[idx];
      // Compare with the previous comparable exposure; a flagged session isn't judged at all.
      const prev = l.exposures.slice(0, idx).filter((e) => !e.flag).at(-1) ?? null;
      const delta = prev && !cur.flag ? Math.round((cur.e1rm - prev.e1rm) * 10) / 10 : null;
      const today = fmt(cur.topWeight, cur.repsAtTop), before = prev ? fmt(prev.topWeight, prev.repsAtTop) : null;
      const result: LiftReview["result"] = cur.flag ? "flagged" : delta === null ? "first" : delta > 0.5 ? "up" : delta < -0.5 ? "down" : "same";
      out.push({
        ...(before === today && (result === "up" || result === "down")
          ? { why: `Same weight and reps as last time; the RIR logged moved the e1RM ${delta! > 0 ? "up" : "down"} ${Math.abs(delta!)} lb (${result === "down" ? "less" : "more"} left in reserve this time).` } : {}),
        exercise: l.exercise, today, before,
        flag: cur.flag ? `${cur.flag.kind.replace("_", " ")}${cur.flag.note ? `: ${cur.flag.note}` : ""}` : null,
        result,
        // The lift's signal reads its last comparable session vs the one before: the same pair as here when this session counts.
        signal: !cur.flag && l.lastComparable?.day === cur.day && l.lastComparable?.session_id === cur.session_id ? l.signal.read : null,
        e1rmDelta: delta, effortShare: cur.rirLogged ? Math.round((cur.rirOnTarget / cur.rirLogged) * 100) / 100 : null, restMedian: cur.restMedian,
      });
    }
  }
  const count = (r: LiftReview["result"]) => out.filter((x) => x.result === r).length;
  return {
    gate: g, day, day_name, recent: !!day && day >= addDays(through, -3), lifts: out,
    summary: { up: count("up"), same: count("same"), down: count("down"), first: count("first"), flagged: count("flagged") },
  };
}
