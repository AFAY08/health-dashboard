/**
 * Next-session plan, following Training Philosophy v7:
 * - work in the rep range; add reps at a fixed weight until every working set is at or
 *   within 1 rep of the top with at least one at the top (Part 8 "top of range"), then add weight;
 * - every working set at 0-1 RIR;
 * - stalls follow the Part 5 checklist (v7_stall_cards); after time off, a recovery window.
 * The v7 SQL verdict (v7_movement_status) wins; the local rule is only a fallback.
 */
import type { Movement, MovementStatus, StallCard } from "../types";
import { T } from "./detectors/config";

/** Squat and SLDL are capped at 1 RIR (the safety rule, T.safety.pinLifts). */
const capped = (exercise: string) => (T.safety.pinLifts as readonly string[]).includes(exercise);
import { type LiftSummary, onStep, smallestIncrement } from "./lifts";
import { gate, type Gate, type ProgramRow } from "./types";

export const DEFAULT_RANGE: [number, number] = [3, 8];

export interface Prescription {
  exercise: string; order: number; sets: number; range: [number, number];
  status: MovementStatus | "baseline";
  last: string | null;                 // "190 × 6/5"
  targetWeight: number | null; targetReps: number | null;
  text: string;
  effortNote: string | null;
  /** Set when the detector layer auto-applied a load change (shown marked in "Next session"). */
  auto?: string | null;
  /** The comparable session the targets are judged against (null for a baseline). */
  basis?: { session_id: string; day: string } | null;
}
export interface SessionPlan {
  gate: Gate;
  day_name: string | null;
  lastTrained: string | null;          // that day type's last session
  dueReason: string;
  /** The date the due session falls on (from the split in Settings -> Profile), when known. */
  dueDate?: string | null;
  exercises: Prescription[];
}

/** v7 Part 8 top-of-range rule on the sets at the working (top) weight. */
export function atTopOfRange(repsAtTop: number[], top: number) {
  return repsAtTop.length > 0 && repsAtTop.every((r) => r >= top - 1) && repsAtTop.some((r) => r >= top);
}

const fmtW = (w: number) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayLabel = (d: string) => { const x = new Date(`${d}T12:00:00Z`); return `${WD[x.getUTCDay()]} ${MO[x.getUTCMonth()]} ${x.getUTCDate()}`; };

/**
 * `schedule` (weekday -> day type, from the profile's split) and `today` pick the due day by the
 * calendar when known; otherwise the day type trained least recently is due.
 */
export function nextSession(program: ProgramRow[], movements: Movement[], lifts: Map<string, LiftSummary>, stallCards: StallCard[],
  schedule?: Map<number, string>, today?: string): SessionPlan {
  const g = gate("next_session", "Next-session plan", program.length ? 1 : 0, 1, "current program");
  // Day types in the program's own order (first appearance).
  const dayTypes = [...new Set(program.map((p) => p.day_name))];
  if (!dayTypes.length) return { gate: g, day_name: null, lastTrained: null, dueReason: "No current program.", exercises: [] };

  const lastByDay = new Map<string, string | null>(dayTypes.map((d) => [d, null]));
  for (const l of lifts.values()) for (const e of l.exposures) {
    if (!lastByDay.has(e.day_name)) continue;
    const cur = lastByDay.get(e.day_name);
    if (!cur || e.day > cur) lastByDay.set(e.day_name, e.day);
  }
  // Due = the day type trained least recently (never trained first), ties in program order.
  const due = [...dayTypes].sort((a, b) => {
    const la = lastByDay.get(a), lb = lastByDay.get(b);
    if (la === lb) return 0;
    if (!la) return -1; if (!lb) return 1;
    return la < lb ? -1 : 1;
  })[0];
  let pick = due, dueDate: string | null = null, byCalendar = false;
  if (schedule?.size && today) {
    for (let k = 0; k < 7 && !dueDate; k++) {
      const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + k);
      const iso = d.toISOString().slice(0, 10), t = schedule.get(d.getUTCDay());
      if (t && dayTypes.includes(t)) { pick = t; dueDate = iso; byCalendar = true; }
    }
  }
  const lastTrained = lastByDay.get(pick) ?? null;
  const dueReason = byCalendar && dueDate
    ? `${dayLabel(dueDate)} is ${/^[AEIOU]/i.test(pick) ? "an" : "a"} ${pick} day (your split).${lastTrained ? ` Last ${pick}: ${dayLabel(lastTrained)}.` : ` First ${pick} session since day one.`}`
    : lastTrained ? `${pick} was trained least recently (last ${lastTrained}).` : `${pick} hasn't been logged yet under this program.`;

  const exercises = program.filter((p) => p.day_name === pick).sort((a, b) => a.order - b.order).map((p): Prescription => {
    const range: [number, number] = [p.rep_min ?? DEFAULT_RANGE[0], p.rep_max ?? DEFAULT_RANGE[1]];
    const lift = lifts.get(p.exercise);
    // Judge against the last comparable exposure; a flagged one (different gym…) doesn't set targets.
    const comparable = lift?.exposures.filter((e) => !e.flag) ?? [];
    const last = comparable.filter((e) => e.day_name === pick).at(-1) ?? comparable.at(-1) ?? null;
    const latest = lift?.exposures.filter((e) => e.day_name === pick).at(-1) ?? lift?.last ?? null;
    const flaggedNote = latest?.flag
      ? ` (Last session ${latest.day} is flagged: ${latest.flag.kind.replace("_", " ")}, so targets ${last ? `use ${last.day}` : "start from a fresh baseline"}.)` : "";
    const base = { exercise: p.exercise, order: p.order, sets: p.sets, range };
    if (!last) {
      return { ...base, status: "baseline", last: null, targetWeight: null, targetReps: null, effortNote: null, basis: null,
        text: `${latest ? "No comparable session yet" : "First logged session"}: pick a weight you can do for ${range[0]}-${range[1]} reps and take every working set to ${capped(p.exercise) ? `1 RIR (${p.exercise} is capped at 1 RIR: never to failure)` : "0-1 RIR"}. This sets the baseline.${flaggedNote}` };
    }
    const mv = movements.find((m) => m.exercise === p.exercise && m.day_name === pick);
    const status: MovementStatus = mv?.status ?? (atTopOfRange(last.repsAtTop, range[1]) ? "add_weight" : "progressing");
    const lastStr = `${fmtW(last.topWeight)} × ${last.repsAtTop.join("/")}`;
    const first = last.repsAtTop[0] ?? range[0];
    let text: string; let targetWeight: number | null = last.topWeight; let targetReps: number | null = Math.min(first + 1, range[1]);
    if (status === "add_weight") {
      // Your usual jump, rounded to whole load steps of your equipment (else one step).
      const step = smallestIncrement(lift, p.exercise).lb;
      const jump = lift?.usualJump ? onStep(lift.usualJump, step) : step;
      targetWeight = Math.round((last.topWeight + jump) * 10) / 10; targetReps = range[0];
      text = `Top of range last time. Add weight: ${fmtW(last.topWeight)} → ${fmtW(targetWeight)} lb (${lift?.usualJump ? "your usual jump" : `one ${fmtW(step)} lb step`}), then build reps again from ${range[0]}.`;
    } else if (status === "recovery") {
      text = `Recovery window after time off: rebuild toward your best (${fmtW(mv?.best_top ?? last.topWeight)} × ${mv?.best_reps ?? first}). Don't force a PR.`;
    } else if (status === "stalled") {
      const card = stallCards.find((c) => c.exercise === p.exercise && c.day_name === pick);
      text = `Stalled${mv ? ` (${mv.stall_streak} flat)` : ""}. Same weight ${fmtW(last.topWeight)} lb: beat ${last.repsAtTop.join("/")}.` +
        (card ? ` Part 5 step ${card.stopped_at}, ${card.step}: ${card.detail}` : "");
    } else {
      text = `Same weight ${fmtW(last.topWeight)} lb: beat ${last.repsAtTop.join("/")}. One more rep on at least one set (top of range is ${range[1]}).`;
    }
    const eff = lift?.effort;
    const effortNote = eff && eff.logged >= 6 && eff.share !== null && eff.share < 0.8
      // Squat and SLDL are capped at 1 RIR (the safety rule): "0-1" there would push toward failure the safety call forbids.
      ? `Only ${Math.round(eff.share * 100)}% of logged working sets were at 0-1 RIR; ${capped(p.exercise)
        ? `take every working set to 1 RIR (${p.exercise} is capped at 1 RIR: never to failure).` : "v7 wants every working set there."}` : null;
    return { ...base, status, last: lastStr, targetWeight, targetReps, text: text + flaggedNote, effortNote, basis: { session_id: last.session_id, day: last.day } };
  });
  return { gate: g, day_name: pick, lastTrained, dueReason, dueDate, exercises };
}
