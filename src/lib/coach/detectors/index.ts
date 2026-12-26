/**
 * The detector layer (COACH_ENGINE.md). Every detector is its own module returning flags of one
 * shape; this file runs them all, ranks/dedupes/escalates (rank.ts), applies small changes to the
 * next-session plan, collects big changes as proposals, and evaluates past changes (evaluate.ts).
 * Pure: the same input gives the same output, so the dashboard and the morning run agree.
 */
import { addDays, localDayOf } from "../../time";
import type { SessionPlan } from "../plan";
import { anomaly } from "./anomaly";
import { T } from "./config";
import { partialLog, protein, weightRate } from "./body";
import { coverage } from "./coverage";
import { evaluations } from "./evaluate";
import { fatigue } from "./fatigue";
import { gaps } from "./gaps";
import { goal } from "./goal";
import { patternsDetector } from "./patterns";
import { progression } from "./progression";
import { rank } from "./rank";
import { rhr, sleep } from "./recovery";
import { regression } from "./regression";
import { commitments, safety } from "./safety";
import { skips } from "./skips";
import { stall } from "./stall";
import { tryEngine } from "./try-engine";
import type { ChangeProposal, ChangeRow, Detector, DetectorInput, Evaluation, Flag, FlagKind, WatchItem } from "./types";

/**
 * What kind of thing each detector tells the lifter. Reminders are things they can see themselves
 * (a missed weigh-in, a skipped exercise, a partial food log, a commitment due): a compact line, never
 * a flag. Everything else is an insight: derived from their data, not visible in one entry.
 */
export const FLAG_KIND: Record<string, FlagKind> = {
  safety: "safety", gaps: "reminder", skips: "reminder", partial_log: "reminder", commitments: "reminder",
};
const SEV_ORDER = { low: 1, medium: 2, high: 3, safety: 4 } as const;
export const kindOf = (detector: string): FlagKind => FLAG_KIND[detector] ?? "insight";

export const DETECTORS: Detector[] = [
  safety, progression, stall, regression, fatigue, skips, coverage,
  weightRate, protein, partialLog, sleep, rhr, patternsDetector, anomaly, gaps, commitments, goal, tryEngine,
];

export interface DetectorResult {
  through: string; today: string; dayOne: string; calibrating: boolean;
  /** Every safety flag (safety first) plus the top 3 insights. Reminders are not flags. */
  flags: Flag[];
  /** Logging hygiene the lifter can see themselves: up to 4, one line each, never reviewed. */
  reminders: Flag[];
  /** Small changes applied automatically (load/rep progression, partial-log days). */
  autoApplied: Flag[];
  /** Big changes from today's flags, awaiting accept/reject (new ones). */
  proposals: ChangeProposal[];
  /** Proposals from earlier runs still awaiting a decision. */
  openProposals: ChangeRow[];
  /** Fired but not shown today: over the cap, or held back by the 7-day dedupe. */
  notShown: { flag: Flag; reason: string }[];
  watching: WatchItem[];
  evaluations: { change: ChangeRow; evaluation: Evaluation }[];
  errors: { detector: string; message: string }[];
  noFlags: boolean;
  /** Every flag before ranking (for the flag log). */
  all: Flag[];
}

export function runDetectors(i: DetectorInput): DetectorResult {
  let all: Flag[] = [];
  const watching: WatchItem[] = [], errors: DetectorResult["errors"] = [];
  for (const d of DETECTORS) {
    try { const out = d.run(i); all.push(...out.flags.map((f) => ({ ...f, kind: f.kind ?? kindOf(f.detector) }))); watching.push(...(out.watching ?? [])); }
    catch (e) { errors.push({ detector: d.key, message: e instanceof Error ? e.message : String(e) }); }
  }
  // One flag per key per run: a repeated key counted as a second "cycle" in the flag log (instant escalation).
  const byKey = new Map<string, Flag>();
  for (const f of all) {
    const cur = byKey.get(f.key);
    if (!cur || SEV_ORDER[f.severity] > SEV_ORDER[cur.severity] || (f.severity === cur.severity && f.magnitude > cur.magnitude)) byKey.set(f.key, f);
  }
  all = [...byKey.values()];
  // A big change the lifter already decided on isn't asked again: accepted ones are being judged
  // (14-28 days), rejected ones rest for 30. The flag behind it waits too, with the reason.
  const decided = new Map<string, string>();
  for (const c of i.history.changes) {
    if (c.status === "rejected" && c.decided_at && addDays(localDayOf(c.decided_at), 30) > i.through) decided.set(c.key, `you rejected this change on ${localDayOf(c.decided_at)}`);
    if (c.status === "accepted" && c.applied_on && addDays(c.applied_on, T.evaluation.byDays) > i.through) decided.set(c.key, `you accepted this change on ${c.applied_on}; it's being judged`);
  }
  const decidedHeld = all.filter((f) => f.proposal?.size === "big" && decided.has(f.proposal.key));
  const r = rank(all.filter((f) => !decidedHeld.includes(f)), i.history.flags, i.history.changes, i.through, i.history.reviews ?? [], i.history.known ?? []);
  const flags = [...r.safety, ...r.shown];
  const open = i.history.changes.filter((c) => c.status === "proposed");
  const recentlyRejected = new Set(decided.keys());
  // A probe proposal (ADR-080) is written even when its flag is over the 3-flag cap.
  const probeHeld = all.filter((f) => isProbeKind(f.proposal?.kind) && !flags.includes(f) && !decidedHeld.includes(f));
  const proposals = [...flags, ...probeHeld].flatMap((f) => (f.proposal && f.proposal.size === "big" && !open.some((o) => o.key === f.proposal!.key) && !recentlyRejected.has(f.proposal.key) ? [f.proposal] : []));
  return {
    through: i.through, today: i.today, dayOne: i.dayOne, calibrating: i.through < i.dayOne || ![...i.lifts.values()].some((l) => l.exposures.length > 0),
    flags, reminders: r.reminders, autoApplied: r.auto, proposals, openProposals: open,
    notShown: [...r.held, ...decidedHeld.map((f) => ({ flag: f, reason: decided.get(f.proposal!.key)! })), ...r.notShown.map((f) => ({ flag: f, reason: "over the 3-flag cap" }))],
    watching, evaluations: evaluations(i), errors,
    noFlags: flags.length === 0, all,
  };
}

/** Apply auto-applied progression to the plan and mark it, so "Next session" shows the new loads. */
export function applyToPlan(plan: SessionPlan, auto: Flag[]): SessionPlan {
  const byEx = new Map(auto.filter((f) => f.detector === "progression").map((f) => [f.key.slice("progression:".length), f]));
  return {
    ...plan,
    exercises: plan.exercises.map((e) => {
      const f = byEx.get(e.exercise);
      if (!f?.proposal) return e;
      const m = /→ ([\d.]+) lb/.exec(f.proposal.title);
      const w = m ? Number(m[1]) : e.targetWeight;
      return { ...e, targetWeight: w, targetReps: e.range[0], auto: f.proposal.kind === "load_up" ? `auto: +load to ${w} lb` : `auto: -load to ${w} lb`, text: `${f.action} ${e.effortNote ?? ""}`.trim() };
    }),
  };
}

export type { DetectorInput, Flag } from "./types";

/** Probe proposals (start one, or keep/remove at its end) are replaced, never stacked: only today's pick stays open. */
export const isProbeKind = (k: string | null | undefined) => k === "probe" || k === "probe_end";
