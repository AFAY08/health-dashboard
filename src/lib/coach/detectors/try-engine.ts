/**
 * Coach-adjusted Try vs the engine's Try (the owner, 2026-12-11, ADR-075). The coach may rewrite the engine's Try
 * numbers; this tallies how often each kind was met, set by set. At 30 coach-adjusted sets it proposes the engine
 * change as a check-in item the owner accepts or rejects; nothing changes automatically, and v7 is never edited
 * by the app (an accepted proposal is built by a later session).
 */
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, fmtD } from "./util";

export interface TrySources { engine: { met: number; of: number }; coach: { met: number; of: number } }

/** Two-sided two-proportion z-test p-value (normal approximation). */
export function twoPropP(a: { met: number; of: number }, b: { met: number; of: number }): number | null {
  if (!a.of || !b.of) return null;
  const p = (a.met + b.met) / (a.of + b.of), se = Math.sqrt(p * (1 - p) * (1 / a.of + 1 / b.of));
  if (!se) return null;
  const z = Math.abs(a.met / a.of - b.met / b.of) / se;
  // Abramowitz-Stegun erf approximation: p = 2 (1 - Phi(z)).
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return Math.round((1 - erf) * 1000) / 1000;
}

const pct = (x: { met: number; of: number }) => `${Math.round((x.met / x.of) * 100)}%`;

/** The tally line the coach copies: "Coach-adjusted Try met 8 of 10 sets (80%); the engine's 58 of 93 (62%). ..." */
export function trySourceLine(s: TrySources): string {
  const need = T.tryEngine.minCoachSets;
  const head = `Coach-adjusted Try met ${s.coach.met} of ${s.coach.of} sets${s.coach.of ? ` (${pct(s.coach)})` : ""}; the engine's ${s.engine.met} of ${s.engine.of}${s.engine.of ? ` (${pct(s.engine)})` : ""}.`;
  if (s.coach.of < need) return `${head} An engine change can be proposed at ${need} coach-adjusted sets (${need - s.coach.of} more).`;
  const p = twoPropP(s.coach, s.engine);
  return `${head} ${p !== null && p < T.tryEngine.alpha ? `A real difference (p = ${p}): an engine change is proposed in your check-in.` : `No clear difference${p !== null ? ` (p = ${p})` : ""}: the engine stays.`}`;
}

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  const s = i.trySources;
  if (!s || s.coach.of < T.tryEngine.minCoachSets || !s.engine.of) return { flags };
  const p = twoPropP(s.coach, s.engine);
  if (p === null || p >= T.tryEngine.alpha) return { flags };
  const better = s.coach.met / s.coach.of > s.engine.met / s.engine.of;
  flags.push(flag(i, {
    key: "try_engine:coach_adjusted", detector: "try_engine", area: "training", severity: "low", confidence: "medium",
    title: `Coach-adjusted Try numbers were met ${better ? "more" : "less"} often than the engine's: ${s.coach.met} of ${s.coach.of} (${pct(s.coach)}) vs ${s.engine.met} of ${s.engine.of} (${pct(s.engine)}), p = ${p}`,
    evidence: ev([{ label: "Coach-adjusted Try met", value: `${s.coach.met} of ${s.coach.of}` }, { label: "Engine Try met", value: `${s.engine.met} of ${s.engine.of}` }, { label: "p", value: p }],
      s.coach.of + s.engine.of, null, i.through),
    action: better
      ? "Accept to have the Try engine changed to plan like the coach's adjustments (a later session builds it; nothing changes until then, and v7 is never edited). Reject keeps the engine."
      : "The coach's adjustments missed more often: accept to have the coach stop adjusting the Try (a later session builds it). Reject keeps things as they are.",
    due: `when you decide (${fmtD(i.today)})`, auto_apply: false, impact: 0.3, magnitude: s.coach.of,
    proposal: { key: "try_engine:coach_adjusted", kind: "engine_change", size: "big",
      title: better ? "Change the Try engine to plan like the coach's adjustments" : "Stop the coach adjusting the Try",
      detail: trySourceLine(s), metric: null, direction: null, baseline: null },
  }));
  return { flags };
}

export const tryEngine: Detector = {
  key: "try_engine", area: "training", file: "src/lib/coach/detectors/try-engine.ts", run,
  doc: {
    looks: "Every Try set given since Try numbers began, by who wrote it: the engine (suggest.ts) or the coach's adjustment (tryTrack.bySource).",
    rule: `Only at ${T.tryEngine.minCoachSets}+ coach-adjusted sets, and only when the two hit rates differ (two-proportion test, p < ${T.tryEngine.alpha}).`,
    action: "Proposes the engine change as a big change in the check-in (accept / reject). Never applied automatically; v7 is never edited by the app.",
    source: "Owner's rule (coach round, 2026-12-11).",
  },
};
