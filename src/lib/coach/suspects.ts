/**
 * Data the coach should look at before trusting it. Never flags anything by itself: the coach
 * (or the lifter) decides, and only for measurement problems, never to hide a bad result.
 */
import type { LiftSummary } from "./lifts";
import type { WeightTrend } from "./weight";
import type { DataFlag, SessionNote } from "./types";

export interface Suspect {
  type: "load_jump" | "session_note" | "weigh_in";
  scope: "session" | "exercise" | "metric";
  session_id?: string; exercise?: string; day: string; metric?: string;
  reason: string;
}

/** Top-weight change between comparable exposures that's too big to be ordinary progress. */
export const LOAD_JUMP = 0.25;
/** A change this small in pounds is one loading step on a light lift (a cable pin, a 2.5 or 5 lb plate), never a suspect. */
export const LOAD_JUMP_MIN_LB = 5;
/** Session-note words that usually mean the loads aren't comparable. */
const NOTE_HINT = /\b(different|other|new|hotel|travel(l?ing)?)\s+(gym|machine|equipment|cable|stack)|\bguess(ed|ing)?\b|\bestimat(e|ed|ing)\b|\bno\s+(plates|weights?)\b/i;
/** Weigh-in this far from the smoothed trend is worth a look. */
export const WEIGH_IN_LB = 3;

export function suspects(lifts: LiftSummary[], notes: SessionNote[], weight: WeightTrend, flags: DataFlag[]): Suspect[] {
  const flaggedSession = (id: string, ex?: string) => flags.some((f) => f.session_id === id && (f.scope === "session" || !ex || f.exercise === ex));
  const out: Suspect[] = [];
  for (const l of lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    for (let i = 1; i < ex.length; i++) {
      const a = ex[i - 1], b = ex[i];
      if (!a.topWeight) continue;
      const change = (b.topWeight - a.topWeight) / a.topWeight;
      if (Math.abs(change) > LOAD_JUMP && Math.abs(b.topWeight - a.topWeight) > LOAD_JUMP_MIN_LB && !flaggedSession(b.session_id, l.exercise)) {
        out.push({ type: "load_jump", scope: "exercise", session_id: b.session_id, exercise: l.exercise, day: b.day,
          reason: `${l.exercise} top weight ${a.topWeight} → ${b.topWeight} (${change > 0 ? "+" : ""}${Math.round(change * 100)}%) between ${a.day} and ${b.day}: different equipment or a typo?` });
      }
    }
  }
  for (const n of notes) {
    if (n.session_note && NOTE_HINT.test(n.session_note) && !flaggedSession(n.session_id)) {
      out.push({ type: "session_note", scope: "session", session_id: n.session_id, day: n.day, reason: `${n.day_name} ${n.day} note: "${n.session_note.slice(0, 160)}"` });
    }
  }
  for (const p of weight.series) {
    if (p.scale !== null && p.trend !== null && Math.abs(p.scale - p.trend) > WEIGH_IN_LB &&
        !flags.some((f) => f.day === p.day && (f.scope === "day" || f.metric === "weight_body_mass"))) {
      out.push({ type: "weigh_in", scope: "metric", day: p.day, metric: "weight_body_mass",
        reason: `Weigh-in ${p.scale.toFixed(1)} lb is ${(p.scale - p.trend).toFixed(1)} lb off the trend (${p.trend.toFixed(1)}).` });
    }
  }
  return out;
}
