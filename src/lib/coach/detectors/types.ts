/**
 * The detector layer's shapes. A detector is a pure function DetectorInput -> Flag[] (plus
 * optional watching candidates). Ranking, dedupe and escalation happen in rank.ts.
 */
import type { CoverageRow, GlobalSignals, Movement, MuscleRow, StallCard } from "../../types";
import type { GoalProgress } from "../goals";
import type { LiftSummary } from "../lifts";
import type { Pattern } from "../patterns";
import type { SessionPlan } from "../plan";
import type { CommitmentEvidence } from "../commitments";
import type { Commitment, DayValue, Goals, Night, NoteRow, ProgramRow, SessionNote, SetRow } from "../types";

export type Severity = "safety" | "high" | "medium" | "low";
export type Confidence = "high" | "medium" | "low";
export type Area = "training" | "body" | "nutrition" | "sleep" | "recovery" | "data" | "commitments" | "safety" | "patterns" | "other";

export interface Evidence {
  /** The numbers, labelled ("Sleep 7-day avg": 6.8 h). */
  numbers: { label: string; value: number | string; unit?: string; baseline?: number | string | null }[];
  n: number;                       // data points behind it
  from: string | null; to: string | null;
  note?: string;                   // e.g. "baseline includes pre-day-one data (low confidence)"
}

/** A change the lifter accepts or rejects (big) or that is applied to the plan automatically (small). */
export interface ChangeProposal {
  key: string; kind: string; size: "small" | "big";
  title: string; detail: string;
  metric: string | null; direction: "up" | "down" | null; baseline: number | null;
}

export interface Flag {
  id: string;                      // `${key}@${through}`
  key: string;                     // stable across runs: dedupe/escalation key
  detector: string;
  area: Area;
  severity: Severity;
  title: string;                   // what happened, one line
  evidence: Evidence;
  action: string;                  // specific: what to do
  due: string;                     // a date or "next <Day> session (<date>)"
  confidence: Confidence;
  auto_apply: boolean;
  expires: string;                 // last day this flag stays meaningful
  /** How much acting would change outcomes, 0-1 (ranking). */
  impact: number;
  /** Larger = worse; a repeat inside the dedupe window shows again only if this grows. */
  magnitude: number;
  proposal?: ChangeProposal;
  /** Set by rank.ts. */
  repeat?: { times: number; escalatedFrom: Severity } | null;
  /**
   * Set by runDetectors from the detector (FLAG_KIND): "insight" = something the lifter can't see in
   * one log entry (a trend, a cross-check, a deviation from their own baseline); "reminder" = logging
   * hygiene they can see themselves (a missed weigh-in, a skipped exercise), one compact line;
   * "safety" = always shown until the lifter marks it known.
   */
  kind?: FlagKind;
}

export type FlagKind = "insight" | "reminder" | "safety";

/** The lifter tapped "Knew this" on a flag: hold it back unless it gets worse or happens again. */
export interface KnownMark { flag_key: string; title: string; detector: string; magnitude: number | null; evidence_to: string | null; marked_at: string }

/** Something unusual that isn't tied to an action: logged to the "Watching" list, never shown as a flag. */
export interface WatchItem { key: string; detector: string; metric: string; text: string; evidence: Evidence }

/** A disagreement the owner settled: "coach" = the owner sided with the coach (the flag is held back). */
export interface ReviewDecision { flag_key: string; status: string; decided_at: string | null; magnitude: number | null; to: string | null }
export interface FlagLogRow { key: string; through_date: string; severity: Severity; magnitude: number | null; shown: boolean }
export interface ChangeRow {
  id: string; key: string; kind: string; size: "small" | "big"; title: string; detail: string | null;
  metric: string | null; direction: "up" | "down" | null; baseline: number | null;
  status: "proposed" | "accepted" | "rejected" | "auto_applied" | "expired";
  created_on: string; decided_at: string | null; applied_on: string | null; evaluation: Evaluation | null; evaluated_on: string | null;
}
export interface Evaluation { result: "worked" | "no_change" | "worse" | "insufficient"; before: number | null; after: number | null; n: number; note: string }

export interface NutritionDay { day: string; kcal: number | null; protein: number | null; overridden: boolean; status: string }

export interface DetectorInput {
  /** Try sets met, by who wrote the Try (tryTrack.bySource; ADR-075). */
  trySources?: { engine: { met: number; of: number }; coach: { met: number; of: number } };
  through: string;                 // last complete day
  today: string;                   // the day the run's advice is for
  dayOne: string;
  program: ProgramRow[];
  schedule: Map<number, string>;   // weekday (0 = Sun) -> day type
  plan: SessionPlan;
  lifts: Map<string, LiftSummary>; // exposures since day one
  /** Lift goals (Settings) against each lift's own trend. */
  goalProgress?: GoalProgress[];
  movements: Movement[];
  stallCards: StallCard[];
  /** v7's own global-stall verdict (SQL v7_global); null when it wasn't loaded. */
  global?: GlobalSignals | null;
  coverage: CoverageRow[];
  muscles: MuscleRow[];
  sets: SetRow[];                  // since day one
  sessions: SessionNote[];         // since day one
  nights: Night[];                 // since day one
  weights: DayValue[];             // all (pre-day-one = baseline only)
  rhr: DayValue[];                 // all (pre-day-one = baseline only)
  nutrition: NutritionDay[];       // raw daily totals since day one
  metrics: Record<string, DayValue[]>;  // counted series (anomaly)
  notes: NoteRow[];
  goals: Goals;
  commitments: Commitment[];
  /** What the data says per commitment and the follow-through rate the coach reads (`adherence`, ADR-045): the due
   *  reminder uses them so it never asks "Did you do it?" about one the data already scored. Absent: it asks. */
  accountability?: { evidence: Record<string, CommitmentEvidence>; done: number; resolved: number };
  patterns: Pattern[];
  /** Probes and MRV cuts (volume_changes; ADR-080). Absent: no probe autopilot. */
  volumeChanges?: import("../probe").VolumeChange[];
  history: { flags: FlagLogRow[]; changes: ChangeRow[]; reviews?: ReviewDecision[]; known?: KnownMark[] };
}

export interface DetectorOutput { flags: Flag[]; watching?: WatchItem[] }
export interface Detector {
  key: string; area: Area; file: string;
  /** For COACH_ENGINE.md: what it looks for, the rule, and its action. */
  doc: { looks: string; rule: string; action: string; source: string };
  run: (i: DetectorInput) => DetectorOutput;
}
