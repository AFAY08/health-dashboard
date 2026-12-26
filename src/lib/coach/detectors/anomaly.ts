/**
 * General anomaly detector: catches what no other detector looks for. For every tracked metric,
 * a candidate when the 7-day rolling mean sits more than 1 SD from the personal 28-day baseline
 * (the 28 days before that week) on 5+ consecutive days, or the last 5 daily values all sit beyond
 * 1 SD on the same side (a step change). A candidate becomes a flag only if it maps to an action;
 * otherwise it goes to the Watching list (COACH_ENGINE.md), never shown to the lifter.
 * Metrics owned by a dedicated detector (resting HR, weight, sleep, calories, protein) are skipped.
 */
import { addDays } from "../../time";
import { BASELINE_OK, T } from "./config";
import type { Detector, DetectorInput, Flag, WatchItem } from "./types";
import { between, ev, flag, fmtD, mean, nextSessionDue, r1, stdev } from "./util";

const OWNED = new Set(["resting_heart_rate", "weight_body_mass", "sleep_total_hr", "dietary_energy", "protein", "caffeine"]);
const LABEL: Record<string, string> = { step_count: "Steps", respiratory_rate: "Breathing rate", blood_oxygen_saturation: "Blood oxygen", heart_rate_avg: "Average heart rate", heart_rate_min: "Lowest heart rate", active_energy: "Active energy", dietary_water: "Water logged" };

/** Only these map to an action (direction: the side that's a problem). */
const ACTIONABLE: Record<string, { bad: "up" | "down"; severity: "low" | "medium"; action: (i: DetectorInput, usual: number) => string }> = {
  step_count: { bad: "down", severity: "low", action: (_i, u) => `Get back toward your usual ~${Math.round(u).toLocaleString("en-US")} steps: a 20-minute walk adds about 2,000.` },
  respiratory_rate: { bad: "up", severity: "medium", action: () => "Note how you feel; if it stays up another week, mention it to a doctor." },
  blood_oxygen_saturation: { bad: "down", severity: "medium", action: () => "Check the watch fit at night; if it stays low another week, mention it to a doctor." },
  heart_rate_avg: { bad: "up", severity: "low", action: (i) => `Recovery check for the ${nextSessionDue(i)}: go by RIR, no PR attempts.` },
  heart_rate_min: { bad: "up", severity: "low", action: (i) => `Recovery check for the ${nextSessionDue(i)}: go by RIR, no PR attempts.` },
};

export function candidates(i: DetectorInput) {
  const out: { metric: string; dir: "up" | "down"; roll: number; base: number; sd: number; n: number; from: string; lowConf: boolean; kind: "rolling" | "step" }[] = [];
  for (const [metric, all] of Object.entries(i.metrics)) {
    if (OWNED.has(metric)) continue;
    const series = (BASELINE_OK.has(metric) ? all : all.filter((x) => x.day >= i.dayOne)).filter((x) => x.day <= i.through);
    const baseOf = (end: string) => between(series, addDays(end, -T.anomaly.rollingDays - T.anomaly.baselineDays), addDays(end, -T.anomaly.rollingDays)).map((x) => x.value);
    // Rolling: each of the last `days` end-days.
    const sides: number[] = [];
    let last: { roll: number; base: number; sd: number; n: number } | null = null;
    for (let k = T.anomaly.days - 1; k >= 0; k--) {
      const end = addDays(i.through, -k);
      const win = between(series, addDays(end, -T.anomaly.rollingDays), end).map((x) => x.value);
      const base = baseOf(end);
      const m = mean(base), s = stdev(base), r = mean(win);
      if (win.length < 4 || base.length < 14 || m === null || !s || r === null) { sides.push(0); continue; }
      const side = Math.abs(r - m) > T.anomaly.sd * s ? Math.sign(r - m) : 0;
      sides.push(side); last = { roll: r, base: m, sd: s, n: base.length };
    }
    const rolling = last && sides.every((x) => x !== 0 && x === sides[0]);
    // Step: the last `days` daily values all beyond 1 SD on the same side.
    const tail = series.filter((x) => x.day > addDays(i.through, -T.anomaly.days));
    const base = baseOf(i.through), m = mean(base), s = stdev(base);
    const stepSides = m !== null && s ? tail.map((x) => (Math.abs(x.value - m) > T.anomaly.sd * s ? Math.sign(x.value - m) : 0)) : [];
    const step = tail.length === T.anomaly.days && stepSides.length === T.anomaly.days && stepSides.every((x) => x !== 0 && x === stepSides[0]);
    if (!rolling && !step) continue;
    const lowConf = between(series, addDays(i.through, -T.anomaly.rollingDays - T.anomaly.baselineDays), i.through).some((x) => x.day < i.dayOne);
    const dir = (rolling ? sides[0] : stepSides[0]) > 0 ? "up" : "down";
    out.push(rolling && last
      ? { metric, dir, ...last, from: addDays(i.through, -T.anomaly.days + 1), lowConf, kind: "rolling" }
      : { metric, dir, roll: mean(tail.map((x) => x.value))!, base: m!, sd: s!, n: base.length, from: tail[0].day, lowConf, kind: "step" });
  }
  return out;
}

function run(i: DetectorInput) {
  const flags: Flag[] = [], watching: WatchItem[] = [];
  for (const c of candidates(i)) {
    const label = LABEL[c.metric] ?? c.metric.replace(/_/g, " ");
    const evidence = ev([{ label: `${label}, ${c.kind === "rolling" ? "7-day mean" : "last 5 days"}`, value: r1(c.roll), baseline: `${r1(c.base)} ± ${r1(c.sd)}` }], c.n, c.from, i.through,
      c.lowConf ? "Baseline includes pre-day-one data (low confidence)." : undefined);
    const a = ACTIONABLE[c.metric];
    if (!a || a.bad !== c.dir) {
      watching.push({ key: `anomaly:${c.metric}:${c.dir}`, detector: "anomaly", metric: c.metric, text: `${label} ${c.dir === "up" ? "above" : "below"} its baseline by more than ${T.anomaly.sd} SD for ${T.anomaly.days}+ days; no action tied to it.`, evidence });
      continue;
    }
    flags.push(flag(i, {
      key: `anomaly:${c.metric}:${c.dir}`, detector: "anomaly", area: "other", severity: a.severity, confidence: c.lowConf ? "low" : "medium",
      title: `${label} ${c.dir === "up" ? "up" : "down"}: ${r1(c.roll)} vs your usual ${r1(c.base)} for ${T.anomaly.days}+ days`,
      evidence, action: a.action(i, c.base), due: fmtD(addDays(i.today, 6)), auto_apply: false, impact: a.severity === "medium" ? 0.5 : 0.3,
      magnitude: r1(Math.abs(c.roll - c.base) / c.sd),
    }));
  }
  return { flags, watching };
}

export const anomaly: Detector = {
  key: "anomaly", area: "other", file: "src/lib/coach/detectors/anomaly.ts", run,
  doc: { looks: "Every tracked metric (metrics_counted), except ones a dedicated detector owns (resting HR, weight, sleep, calories, protein, caffeine). Non-vitals use data since day one only.",
    rule: `Candidate when the ${T.anomaly.rollingDays}-day mean is more than ${T.anomaly.sd} SD from the prior ${T.anomaly.baselineDays}-day baseline (14+ points) on ${T.anomaly.days} consecutive days, or the last ${T.anomaly.days} values all sit beyond ${T.anomaly.sd} SD on one side (step change).`,
    action: `Shown only for metrics with a mapped action (${Object.keys(ACTIONABLE).join(", ")}) on the problem side; everything else goes to the Watching list in COACH_ENGINE.md.`, source: "Owner's rule." },
};
