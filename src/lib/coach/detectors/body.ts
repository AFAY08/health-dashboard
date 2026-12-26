/**
 * Body and nutrition detectors. None of them prescribes calories or macros: the diet app owns
 * those; the action is always to check the app's adjustment/target and the logging.
 */
import { addDays } from "../../time";
import { weightTrend } from "../weight";
import { T } from "./config";
import type { Detector, DetectorInput, Flag, NutritionDay } from "./types";
import { between, ev, flag, fmtD, mean, r1, r2 } from "./util";

const LB_PER_KG = 2.20462;

/** Days since day one that look partially logged: under 1,800 kcal or far under the usual day. */
export function partialDays(i: DetectorInput): { day: NutritionDay; why: string }[] {
  const days = i.nutrition.filter((d) => d.day >= i.dayOne && d.day <= i.through && d.kcal !== null);
  const sorted = days.map((d) => d.kcal as number).sort((a, b) => a - b);
  const median = sorted.length >= 5 ? sorted[Math.floor(sorted.length / 2)] : null;
  return days.flatMap((d) => {
    const k = d.kcal as number;
    if (k < T.partialLog.kcalMin) return [{ day: d, why: `${Math.round(k)} kcal, under ${T.partialLog.kcalMin}` }];
    if (median && k < median * T.partialLog.shareOfUsual) return [{ day: d, why: `${Math.round(k)} kcal, under ${Math.round(T.partialLog.shareOfUsual * 100)}% of your usual ${Math.round(median)}` }];
    return [];
  });
}

function weightRun(i: DetectorInput) {
  // Only weigh-ins since day one; the flag needs the trend's own verdict (95% range excludes the goal).
  const goal = i.goals.weekly_gain_lb ?? T.weightRate.fallbackGoalLbPerWeek;
  const trend = weightTrend(i.weights, i.through, goal, i.dayOne);
  if (!trend.gate.ready || trend.ratePerWeek === null || (trend.verdict !== "below" && trend.verdict !== "above")) return { flags: [] };
  const rate = trend.ratePerWeek;
  const win = trend.series.filter((p) => p.scale !== null);
  return { flags: [flag(i, {
    key: "weight_rate", detector: "weight_rate", area: "body", severity: "medium", confidence: win.length >= 20 ? "high" : "medium",
    title: `Bodyweight ${trend.verdict === "below" ? "below" : "above"} the ${goal > 0 ? "+" : ""}${goal} lb/week goal: ${rate > 0 ? "+" : ""}${rate} lb/week (95% ${trend.rateLow} to ${trend.rateHigh})`,
    evidence: ev([{ label: `${T.weightTrend.windowDays}-day rate (since day one)`, value: rate, unit: "lb/week", baseline: goal },
      { label: "95% range", value: `${trend.rateLow} to ${trend.rateHigh}` }, { label: "Weigh-ins in window", value: win.length }],
      win.length, win[0]?.day ?? null, win.at(-1)?.day ?? null),
    action: "Check the diet app's latest adjustment and how closely your logging matches it.",
    due: `by ${fmtD(addDays(i.today, 3))}`, auto_apply: false, impact: 0.7, magnitude: r2(Math.abs(rate - goal)),
  })] };
}

function proteinRun(i: DetectorInput) {
  const partial = new Set(partialDays(i).map((p) => p.day.day));
  const from = addDays(i.through, -T.protein.windowDays);
  const days = between(i.nutrition, from, i.through).filter((d) => d.day >= i.dayOne && d.protein !== null && !partial.has(d.day) && d.status !== "incomplete");
  if (days.length < T.protein.minDays) return { flags: [] };
  const recent = [...i.weights].filter((w) => w.day <= i.through).slice(-7);
  const bw = mean(recent.map((w) => w.value));
  if (bw === null) return { flags: [] };
  const avg = mean(days.map((d) => d.protein as number))!;
  // The diet app's own target wins when it's typed in Settings > Goals; otherwise the g/kg floor.
  const target = i.goals.diet?.protein_g ?? null;
  const floor = target !== null ? target * (1 - T.protein.belowTargetShare) : (bw / LB_PER_KG) * T.protein.gPerKg;
  if (avg >= floor) return { flags: [] };
  const pre = recent.some((w) => w.day < i.dayOne);
  if (target !== null) return { flags: [flag(i, {
    key: "protein", detector: "protein", area: "nutrition", severity: "medium", confidence: days.length >= 6 ? "high" : "medium",
    title: `Protein ${Math.round(avg)} g/day, under your diet app's ${target} g target`,
    evidence: ev([{ label: `Protein ${T.protein.windowDays}-day avg (complete days)`, value: Math.round(avg), unit: "g", baseline: target }],
      days.length, days[0].day, days.at(-1)!.day),
    action: `Close the ${Math.round(target - avg)} g/day gap to your app's ${target} g, or update the target in Settings > Goals if the app changed it.`,
    due: `by ${fmtD(addDays(i.today, 3))}`, auto_apply: false, impact: 0.6, magnitude: r1(target - avg),
  })] };
  return { flags: [flag(i, {
    key: "protein", detector: "protein", area: "nutrition", severity: "medium", confidence: days.length >= 6 ? "high" : "medium",
    title: `Protein ${Math.round(avg)} g/day, under ${T.protein.gPerKg} g/kg (${Math.round(floor)} g at ${r1(bw)} lb)`,
    evidence: ev([{ label: `Protein ${T.protein.windowDays}-day avg (complete days)`, value: Math.round(avg), unit: "g", baseline: Math.round(floor) },
      { label: "Bodyweight (avg of last 7 weigh-ins)", value: r1(bw), unit: "lb" }], days.length, days[0].day, days.at(-1)!.day,
      pre ? "Bodyweight includes pre-day-one weigh-ins (low-confidence baseline)." : undefined),
    action: "Check the protein target in your diet app and how close you're getting to it.",
    due: `by ${fmtD(addDays(i.today, 3))}`, auto_apply: false, impact: 0.6, magnitude: r1(floor - avg),
  })] };
}

function partialRun(i: DetectorInput) {
  const flags: Flag[] = [];
  for (const p of partialDays(i)) {
    if (p.day.overridden || p.day.status === "incomplete") continue;   // the owner decided, or it's already out
    flags.push(flag(i, {
      key: `partial_log:${p.day.day}`, detector: "partial_log", area: "data", severity: "low", confidence: "medium",
      title: `${fmtD(p.day.day)} looks partly logged (${p.why})`,
      evidence: ev([{ label: "Calories logged", value: Math.round(p.day.kcal as number), unit: "kcal" }, ...(p.day.protein !== null ? [{ label: "Protein logged", value: Math.round(p.day.protein), unit: "g" }] : [])], 1, p.day.day, p.day.day),
      action: `Marked incomplete, so it's left out of averages. If you did log everything, set it back to complete on its day page.`,
      due: "now (applied)", auto_apply: true, impact: 0.2, magnitude: 0,
      proposal: { key: `day_status:${p.day.day}`, kind: "set_day_status", size: "small", title: `${p.day.day} marked incomplete`, detail: p.why, metric: null, direction: null, baseline: null },
    }));
  }
  return { flags };
}

export const weightRate: Detector = {
  key: "weight_rate", area: "body", file: "src/lib/coach/detectors/body.ts", run: weightRun,
  doc: { looks: "Weigh-ins since day one only (earlier ones are never read, not even for smoothing).", rule: `Silent until ${T.weightTrend.minDays}+ days since day one and ${T.weightTrend.minWeighIns}+ weigh-ins. Then the least-squares rate over the last ${T.weightTrend.windowDays} days with a 95% range (widened for day-to-day carry-over); flags only when that range excludes the goal rate (Settings → Goals; +${T.weightRate.fallbackGoalLbPerWeek} if none). Otherwise the verdict is "too close to call" and nothing fires.`,
    action: "Always: check the diet app's adjustment and your logging. Never prescribes calories.", source: "Owner's rule; the diet app owns calories." },
};
export const protein: Detector = {
  key: "protein", area: "nutrition", file: "src/lib/coach/detectors/body.ts", run: proteinRun,
  doc: { looks: "Protein on complete, fully logged days since day one; bodyweight (last 7 weigh-ins).", rule: `${T.protein.windowDays}-day average (needs ${T.protein.minDays}+ days) more than ${Math.round(T.protein.belowTargetShare * 100)}% under the diet app's protein target (Settings > Goals), or, with no target typed in, under ${T.protein.gPerKg} g/kg of bodyweight.`,
    action: "Check the diet app's protein target and how close you get. Never prescribes an amount to eat.", source: "Owner's rule." },
};
export const partialLog: Detector = {
  key: "partial_log", area: "data", file: "src/lib/coach/detectors/body.ts", run: partialRun,
  doc: { looks: "Daily calories since day one.", rule: `A day under ${T.partialLog.kcalMin} kcal is already incomplete in the day status (SQL, ADR-002), so it only drops out of protein and averages. This detector's own action is the other case: a day at ${T.partialLog.kcalMin}+ kcal but under ${Math.round(T.partialLog.shareOfUsual * 100)}% of the median day (with 5+ days). Days the owner overrode are left alone.`,
    action: "Auto-applied: the day is set to incomplete (an audited, undoable coach action), so it drops out of averages.", source: "Owner's rule; ADR-002 day status." },
};
