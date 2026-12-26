/**
 * Patterns: report each pairing once, on the first run after it reaches its data threshold and a
 * meaningful effect (|d| >= 0.5); silent before that. Re-reported only if the effect grows by 0.2+.
 * Pairings: bedtime -> sleep, caffeine -> sleep, sleep / bedtime / food / resting HR -> performance and
 * days between sessions -> a lift's progress (engine), plus
 * steps -> sleep and sleep -> next-morning resting HR (tested here). All use data since day one.
 */
import { addDays } from "../../time";
import { build, type Pattern } from "../patterns";
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, r2 } from "./util";

const ACTION: Record<string, (p: Pattern, i: DetectorInput) => string> = {
  bedtime_sleep: (_p, i) => `Use it: in bed by ${i.goals.bedtime_target ?? "23:00"} on nights before training.`,
  caffeine_sleep: () => "Use it: keep caffeine to the morning (before your session) on days before training.",
  caffeine_bedtime: (_p, i) => `Use it: no caffeine after noon on nights you aim for ${i.goals.bedtime_target ?? "your bedtime"}.`,
  sleep_performance: (_p, i) => `Use it: protect the night before each session (in bed by ${i.goals.bedtime_target ?? "23:00"}).`,
  steps_sleep: () => "Use it: on low-step days, add a 20-minute walk.",
  bedtime_performance: (_p, i) => `Use it: in bed by ${i.goals.bedtime_target ?? "23:00"} the night before a lift day.`,
  kcal_performance: () => "Use it: hit your diet app's plan on the day before each lift day.",
  rhr_performance: () => "Use it: on a morning your resting HR is up, go by RIR and don't force a PR.",
  gap_performance: () => "Keep it in mind when you place lift days in the week (the split itself is v7's call).",
  sleep_rhr: (_p, i) => `Use it: after a short night, go by RIR in the next session and get to bed by ${i.goals.bedtime_target ?? "23:00"}.`,
};

export function allPatterns(i: DetectorInput): Pattern[] {
  const since = <T extends { day: string }>(xs: T[]) => xs.filter((x) => x.day >= i.dayOne);
  const nightBy = new Map(since(i.nights).map((n) => [n.day, Number(n.total_sleep_hr)]));
  const steps = since(i.metrics.step_count ?? []);
  const stepsSleep = steps.flatMap((s) => { const y = nightBy.get(addDays(s.day, 1)); return y === undefined ? [] : [{ x: s.value, y }]; });
  const sleepRhr = since(i.rhr).flatMap((r) => { const x = nightBy.get(r.day); return x === undefined ? [] : [{ x, y: r.value }]; });
  return [
    ...i.patterns,
    build("steps_sleep", "More steps → more sleep?", stepsSleep, 30, 10, "days with steps and the next night's sleep",
      (lm, hm) => `Higher-step days were followed by ${hm.toFixed(2)} h vs ${lm.toFixed(2)} h of sleep.`),
    build("sleep_rhr", "Longer sleep → lower resting HR next morning?", sleepRhr, 30, 10, "nights with the next morning's resting HR",
      (lm, hm) => `After longer nights resting HR averaged ${hm.toFixed(1)} bpm vs ${lm.toFixed(1)} bpm after shorter ones.`),
  ];
}

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  for (const p of allPatterns(i)) {
    if (!p.gate.ready || !p.reportable || p.d === null || Math.abs(p.d) < T.patterns.minAbsD) continue;
    const lm = p.lowMean ?? 0, hm = p.highMean ?? 0, avg = (Math.abs(lm) + Math.abs(hm)) / 2;
    if (avg && Math.abs(hm - lm) / avg < T.patterns.minRelDiff) continue;                // real but too small to act on
    const key = `pattern:${p.key}`;
    const prior = i.history.flags.filter((h) => h.key === key && h.shown);
    const lastMag = prior.length ? Math.max(...prior.map((h) => h.magnitude ?? 0)) : null;
    if (lastMag !== null && Math.abs(p.d) < lastMag + 0.2) continue;   // reported already
    const conf = Math.abs(p.d) >= 0.8 && p.n >= 40 ? "high" : "medium";
    flags.push(flag(i, {
      key, detector: "patterns", area: "patterns", severity: "low", confidence: conf,
      title: `${p.label.replace(/\?$/, "")}: ${p.d > 0 ? "yes, higher goes with higher" : "yes, higher goes with lower"} (d = ${r2(p.d)}, n = ${p.n})`,
      evidence: ev([{ label: "Lower half", value: r2(p.lowMean ?? 0) }, { label: "Upper half", value: r2(p.highMean ?? 0) }, { label: "Effect size d", value: r2(p.d) }], p.n, i.dayOne, i.through, p.summary ?? undefined),
      action: (ACTION[p.key] ?? (() => "Keep it in mind when planning the week."))(p, i),
      due: "this week", auto_apply: false, impact: 0.3, magnitude: Math.abs(p.d), expires: addDays(i.today, 30),
    }));
  }
  return { flags };
}

export const patternsDetector: Detector = {
  key: "patterns", area: "patterns", file: "src/lib/coach/detectors/patterns.ts", run,
  doc: { looks: "Paired data since day one: bedtime→sleep, caffeine→sleep, and before a session → its performance: sleep, bedtime, kcal the day before, morning resting HR; days between sessions → a lift's change (src/lib/coach/patterns.ts), steps→sleep, sleep→next-morning resting HR.",
    rule: `Median split; effect size d = difference / pooled SD. Reported once when the pairing's threshold is met (30 pairs, 10 per half; 10 sessions, 5 per half for performance; 20 lift sessions, 8 per half for days between), |d| >= ${T.patterns.minAbsD}, the difference is significant (Welch t, p < 0.01, so noise rarely passes) and the halves differ by ${T.patterns.minRelDiff * 100}%+ of their mean. Silent before; repeated only if |d| grows by 0.2.`,
    action: "A concrete way to use the pattern.", source: "Owner's rule." },
};
