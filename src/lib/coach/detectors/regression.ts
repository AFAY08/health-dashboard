/**
 * Regression: performance (estimated 1RM) dropped on 2 consecutive comparable exposures.
 * Cross-checks the night before, bedtime, the day before's calories/protein and that morning's
 * resting HR, and names the likely cause (or says none was found).
 */
import { bedtimeMinutes, bedtimeTargetMin } from "../../sleep";
import { addDays } from "../../time";
import type { Exposure } from "../lifts";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, mean, nextSessionDue, r1, z } from "./util";

const DROP = 0.005;   // under 0.5% is noise in e1RM rounding
export const dropped = (a: Exposure, b: Exposure) => a.e1rm < b.e1rm * (1 - DROP);

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Exposure k rested shorter than usual: its median rest is `T.rest.shortByMin`+ minutes under the
 * median of the lift's earlier logged rests. Unlogged rest is never "short" (unchecked, not assumed).
 */
export function restShort(ex: Exposure[], k: number): { rest: number; usual: number } | null {
  const r = ex[k]?.restMedian;
  if (r === null || r === undefined) return null;
  const prior = ex.slice(0, k).flatMap((e) => (e.restMedian === null ? [] : [e.restMedian]));
  if (!prior.length) return null;
  const usual = median(prior);
  return usual - r >= T.rest.shortByMin ? { rest: r, usual } : null;
}

/** Lifts whose last 2 comparable exposures each dropped, past calibration. `short`: a judged drop came with short rest. */
export function regressions(i: DetectorInput) {
  const out: { exercise: string; day_name: string; ex: Exposure[]; short: { day: string; rest: number; usual: number } | null }[] = [];
  for (const [exercise, l] of i.lifts) {
    const ex = l.exposures.filter((e) => !e.flag);
    const k = T.regression.consecutiveDrops;
    // The judged exposures must come after the first `calibrationExposures`.
    if (ex.length < Math.max(k + 1, T.calibrationExposures + k)) continue;
    const tail = ex.slice(-(k + 1));
    if (!tail.slice(1).every((e, j) => dropped(e, tail[j]))) continue;
    let short: { day: string; rest: number; usual: number } | null = null;
    for (let j = ex.length - k; j < ex.length; j++) { const s = restShort(ex, j); if (s) short = { day: ex[j].day, ...s }; }
    out.push({ exercise, day_name: tail.at(-1)!.day_name, ex: tail, short });
  }
  return out;
}

export function likelyCauses(i: DetectorInput, day: string): { causes: string[]; checked: string[] } {
  const causes: string[] = [], checked: string[] = [];
  const night = i.nights.find((n) => n.day === day);
  const target = i.goals.sleep_target_hr;
  if (night) {
    const hrs = Number(night.total_sleep_hr);
    const base = i.nights.filter((n) => n.day < day).slice(-28).map((n) => Number(n.total_sleep_hr));
    const zs = z(hrs, base);
    checked.push(`sleep ${r1(hrs)} h`);
    if ((target && hrs < target - 0.5) || (zs !== null && zs <= -1)) causes.push(`short night before (${r1(hrs)} h${target ? ` vs ${target} h target` : ""})`);
    if (night.sleep_start && i.goals.bedtime_target) {
      const bed = bedtimeMinutes(night.sleep_start);
      const tgt = bedtimeTargetMin(i.goals.bedtime_target);
      if (tgt !== null) checked.push("bedtime");
      if (tgt !== null && bed - tgt > T.sleep.bedtimeLateMin) causes.push(`late bedtime (${Math.round(bed - tgt)} min past ${i.goals.bedtime_target})`);
    }
  }
  const prev = i.nutrition.find((d) => d.day === addDays(day, -1));
  const usual = i.nutrition.filter((d) => d.day < addDays(day, -1) && d.day >= addDays(day, -8) && d.kcal !== null);
  if (prev && prev.kcal !== null) {
    checked.push("calories/protein the day before");
    const k = mean(usual.map((d) => d.kcal as number)), pr = mean(usual.flatMap((d) => (d.protein === null ? [] : [d.protein])));
    if (k && prev.kcal < k * 0.8) causes.push(`low calories the day before (${Math.round(prev.kcal)} vs ~${Math.round(k)} kcal)`);
    if (pr && prev.protein !== null && prev.protein < pr * 0.8) causes.push(`low protein the day before (${Math.round(prev.protein)} vs ~${Math.round(pr)} g)`);
  }
  const rhr = i.rhr.find((r) => r.day === day);
  if (rhr) {
    checked.push("resting HR");
    const zr = z(rhr.value, i.rhr.filter((r) => r.day < day).slice(-28).map((r) => r.value));
    if (zr !== null && zr >= 1) causes.push(`resting HR up that morning (${Math.round(rhr.value)} bpm, +${r1(zr)} SD)`);
  }
  return { causes, checked };
}

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  for (const r of regressions(i)) {
    const [a, , c] = [r.ex[0], r.ex[1], r.ex.at(-1)!];
    const pct = r1(((c.e1rm - a.e1rm) / a.e1rm) * 100);
    const numbers = r.ex.map((e) => ({ label: `${e.day} top sets`, value: `${e.topWeight} × ${e.repsAtTop.join("/")}${e.restMedian !== null ? ` · rest ${r1(e.restMedian)} min` : ""}`, baseline: e.e1rm }));
    if (r.short) {
      // Shorter rest explains a rep drop; v7 doesn't judge strength on a session that isn't comparable.
      flags.push(flag(i, {
        key: `regression:${r.exercise}`, detector: "regression", area: "training", severity: "low", confidence: "medium",
        title: `${r.exercise}: down ${pct}% e1RM, but you rested ${r1(r.short.rest)} min vs your usual ${r1(r.short.usual)}`,
        evidence: ev(numbers, r.ex.length, a.day, c.day, `Short rest on ${r.short.day}: that drop isn't counted as lost strength.`),
        action: `Rest your usual ${r1(r.short.usual)} min between sets of ${r.exercise} next time (the rest timer tracks it) and repeat ${c.topWeight} lb.`,
        due: nextSessionDue(i, r.day_name), auto_apply: false, impact: 0.3, magnitude: Math.abs(pct),
      }));
      continue;
    }
    const { causes, checked } = likelyCauses(i, c.day);
    const cause = causes.length ? `Likely cause: ${causes.join("; ")}.` : `No cause found in ${checked.length ? checked.join(", ") : "the data available"}.`;
    flags.push(flag(i, {
      key: `regression:${r.exercise}`, detector: "regression", area: "training", severity: "medium",
      confidence: causes.length ? "medium" : "low",
      title: `${r.exercise}: down 2 sessions in a row (${pct}% e1RM)`,
      evidence: ev(numbers, r.ex.length, a.day, c.day, cause),
      action: `Repeat ${c.topWeight} lb and go by RIR; don't chase a PR. ${causes.length ? `Fix the cause first: ${causes[0]}.` : "If it drops again, the v7 stall checklist decides the next step."}`,
      due: nextSessionDue(i, r.day_name), auto_apply: false, impact: 0.6, magnitude: Math.abs(pct),
    }));
  }
  return { flags };
}

export const regression: Detector = {
  key: "regression", area: "training", file: "src/lib/coach/detectors/regression.ts", run,
  doc: {
    looks: "Each lift's comparable exposures since day one (estimated 1RM and median rest).",
    rule: `e1RM dropped (by more than 0.5%) on ${T.regression.consecutiveDrops} consecutive exposures, none of them among the first ${T.calibrationExposures}. If one of those sessions rested ${T.rest.shortByMin}+ min shorter than the lift's usual (median of earlier sessions), it's a low flag that says rest your usual time, not lost strength. Otherwise cross-checks the night before (hours vs target and own usual), bedtime vs target + ${T.sleep.bedtimeLateMin} min, calories/protein the day before (< 80% of the prior week), and that morning's resting HR (>= +1 SD).`,
    action: "Repeat the load, go by RIR, fix the named cause; otherwise let the v7 stall checklist decide.",
    source: "Owner's rule. v7 reads regressions inside its stall definition; this flag doesn't change volume.",
  },
};
