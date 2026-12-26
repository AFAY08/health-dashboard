/**
 * Progression (auto-applied). Double progression in the 3-8 range at 0-1 RIR:
 * - load up when v7 says the lift is at the top of its range (Part 8 TOP OF RANGE: every working
 *   set within 1 rep of the top, one at the top) AND every working set was logged at <= 1 RIR;
 * - load down when any working set at the top weight fell below the bottom of the range.
 * The change goes straight into the next-session plan (small change) and is listed there.
 */
import { smallestIncrement as liftIncrement } from "../lifts";
import { atTopOfRange } from "../plan";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, nextSessionDue, r1 } from "./util";

/** Smallest load step for a lift: configured, else the smallest increase it has had, else the default. */
export function smallestIncrement(i: DetectorInput, exercise: string): { lb: number; source: string } {
  return liftIncrement(i.lifts.get(exercise), exercise);
}

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  for (const p of i.program) {
    const lift = i.lifts.get(p.exercise);
    const last = lift?.lastComparable;
    if (!last) continue;
    const [lo, hi] = [p.rep_min ?? T.progression.repMin, p.rep_max ?? T.progression.repMax];
    const mv = i.movements.find((m) => m.exercise === p.exercise && m.day_name === p.day_name);
    const topOfRange = mv ? mv.status === "add_weight" : atTopOfRange(last.repsAtTop, hi);
    const allRirOk = last.rirLogged === last.workingSets && last.rirOnTarget === last.workingSets;
    const belowRange = last.repsAtTop.some((r) => r < lo);
    const inc = smallestIncrement(i, p.exercise);
    const due = nextSessionDue(i, p.day_name);
    const lastStr = `${last.topWeight} × ${last.repsAtTop.join("/")}`;
    const numbers = [
      { label: `${p.exercise} last top sets (${last.day})`, value: lastStr },
      { label: "Working sets at 0-1 RIR", value: `${last.rirOnTarget} of ${last.workingSets}` },
      { label: "Rep range", value: `${lo}-${hi}` },
    ];
    if (topOfRange && allRirOk) {
      const w = r1(last.topWeight + inc.lb);
      flags.push(flag(i, {
        key: `progression:${p.exercise}`, detector: "progression", area: "training", severity: "low", confidence: "high",
        title: `${p.exercise}: top of the range at 0-1 RIR`, evidence: ev(numbers, last.workingSets, last.day, last.day),
        action: `Add ${inc.lb} lb: ${w} lb, aim for ${lo}+ reps on every working set (${inc.source} increment).`,
        due, auto_apply: true, impact: 0.3, magnitude: 0,
        proposal: { key: `load_up:${p.exercise}:${last.day}`, kind: "load_up", size: "small", title: `${p.exercise} ${last.topWeight} → ${w} lb`,
          detail: `Top of the range (${lastStr}) with every working set at 0-1 RIR.`, metric: `e1rm:${p.exercise}`, direction: "up", baseline: last.e1rm },
      }));
    } else if (belowRange) {
      const w = r1(Math.max(0, last.topWeight - inc.lb));
      flags.push(flag(i, {
        key: `progression:${p.exercise}`, detector: "progression", area: "training", severity: "low", confidence: "high",
        title: `${p.exercise}: a working set fell below ${lo} reps`, evidence: ev(numbers, last.workingSets, last.day, last.day),
        action: `Drop ${inc.lb} lb: ${w} lb, and build back up from ${lo} reps.`,
        due, auto_apply: true, impact: 0.3, magnitude: 0,
        proposal: { key: `load_down:${p.exercise}:${last.day}`, kind: "load_down", size: "small", title: `${p.exercise} ${last.topWeight} → ${w} lb`,
          detail: `${lastStr}: below the ${lo}-rep floor.`, metric: `e1rm:${p.exercise}`, direction: "up", baseline: last.e1rm },
      }));
    }
  }
  return { flags };
}

export const progression: Detector = {
  key: "progression", area: "training", file: "src/lib/coach/detectors/progression.ts", run,
  doc: {
    looks: "Each program lift's last comparable exposure since day one.",
    rule: `Load up when v7 marks it top of range (every working set within 1 rep of the top, one at the top) and every working set was logged at <= ${T.progression.rirMax} RIR. Load down when any working set at the top weight is under ${T.progression.repMin} reps. Increment (the owner's equipment): per-lift config, else a name rule (barbell, dumbbell, pulldown: 5 lb), else ${T.progression.defaultIncrementLb} lb.`,
    action: "Auto-applied to the next-session plan (marked) and recorded as a small change.",
    source: "Training Philosophy v7 Part 6 + Part 8 TOP OF RANGE; the load-down rule is the owner's addition (v7 doesn't cover it).",
  },
};
