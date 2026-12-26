/**
 * Lift goal behind its date. One quiet insight per lift, only when the lifter set a date, the lift has
 * 4+ comparable sessions and its own e1RM trend won't get there on time (or the date has passed).
 * It changes nothing: no load, set, order or program edit (v7 and the progression detector own those).
 * The action is the plan's next target and, if the date is no longer realistic, moving it in Settings.
 */
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, fmtD as fmt, nextSessionDue, r1 } from "./util";

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  for (const g of i.goalProgress ?? []) {
    // Behind on its trend (4+ sessions), or the weight jumps can't fit in the sessions left (ADR-047).
    if (g.pace !== "behind" || !g.byDate || (g.e1rmPerWeek === null && g.feasible !== false)) continue;
    const p = i.program.find((x) => x.exercise === g.exercise);
    if (!p) continue;                                                  // not in the program: no session to point at
    const label = `${g.target.weight} × ${g.target.reps}`;
    const passed = g.weeksToDate === null || g.weeksToDate <= 0;
    const rate = g.e1rmPerWeek ?? 0;   // only read in the "behind pace" title, which needs a trend
    // Missing is left out, never shown as 0.
    // A verdict from counting jumps is said in jumps and days left, never as a rate (ADR-052).
    const jumpsOnly = g.feasible === false;
    const numbers = jumpsOnly ? [
      ...(g.jumpsToTargetWeight !== null ? [{ label: "Weight jumps to go", value: g.jumpsToTargetWeight, unit: `of ${g.incrementLb} lb` }] : []),
      ...(g.sessionsLeft !== null ? [{ label: `${g.exercise} days left`, value: g.sessionsLeft }] : []),
      ...(g.realisticWeight !== null ? [{ label: "Realistic by the date", value: `${g.realisticWeight} × ${g.target.reps}` }] : []),
    ] : [
      ...(g.remainingE1rm !== null ? [{ label: "e1RM to go", value: g.remainingE1rm, unit: "lb" }] : []),
      ...(g.e1rmPerWeek !== null ? [{ label: "Your e1RM trend", value: r1(g.e1rmPerWeek), unit: "lb/week" }] : []),
      ...(passed || g.requiredPerWeek === null ? [] : [{ label: "Needed to hit the date", value: g.requiredPerWeek, unit: "lb/week" }]),
      ...(g.projectedDate ? [{ label: "At your rate", value: g.projectedDate }] : []),
    ];
    flags.push(flag(i, {
      key: `goal:${g.exercise}`, detector: "goal", area: "training", severity: "low", confidence: "low",   // always the lowest rank: it may fill an empty slot, never take one
      title: passed ? `${g.exercise} goal ${label}: the date (${fmt(g.byDate)}) has passed, ${g.remainingE1rm} lb e1RM to go`
        : g.feasible === false ? g.line
        : `${g.exercise} goal ${label} by ${fmt(g.byDate)}: behind pace (${r1(rate)} vs ${g.requiredPerWeek} lb e1RM/week needed)`,
      evidence: ev(numbers, g.sessions, null, i.through),
      action: `Beat the plan's target on ${g.exercise} at the ${nextSessionDue(i, p.day_name)} (see Next session). ${passed ? "Set a new date" : "If the date is no longer realistic, move it"} in Settings > Lift goals.`,
      due: nextSessionDue(i, p.day_name), auto_apply: false, impact: 0.1,
      magnitude: passed ? 1 : r1(Math.min(2, Math.max(0, ((g.requiredPerWeek ?? 0) - rate) / Math.max(g.requiredPerWeek ?? 1, 0.1)))),
    }));
  }
  return { flags };
}

export const goal: Detector = {
  key: "goal", area: "training", file: "src/lib/coach/detectors/goal.ts", run,
  doc: {
    looks: "Lift goals (Settings > Lift goals) against each lift's own e1RM trend (src/lib/coach/goals.ts).",
    rule: "A goal with a date, on a lift in the program, whose weight jumps (one per session at most) outnumber its sessions left on the split; or, with 4+ comparable sessions, whose e1RM gain per week is under 85% of what the date needs (or whose date has passed). \"Ahead\" needs a trend over 28+ days. Ahead, on track, no date and met goals are never flagged.",
    action: "Beat the plan's target next session; if the date is unrealistic, move it in Settings. Changes nothing in the program, loads or order.",
    source: "Owner's rule. v7 owns every training change; this only reports pace.",
  },
};
