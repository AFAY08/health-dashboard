/**
 * Inputs and outputs of the coach engine. Inputs are plain rows (loaded by load.ts);
 * every function in this folder except load.ts is pure, so it is unit-tested with fixtures.
 */
import type { GymState } from "../gym-units";
import type { CoverageRow, GlobalSignals, Movement, MuscleRow, StallCard } from "../types";
import type { ChangeRow, FlagLogRow, KnownMark, NutritionDay } from "./detectors/types";

export interface SetRow {
  session_id: string; day: string; day_name: string; exercise: string; exercise_order: number; set_no: number;
  weight: number; reps: number; rir: number | null; is_warmup: boolean; rest_min: number | null; e1rm: number;
  /** The session's start (started_at, else day + start_time), so two sessions on one day keep their order (ADR-054). */
  session_started?: string | null;
  /** The session's gym (ADR-096). `weight` and `e1rm` are in the toggle's gym; `logged_weight` is the number typed. */
  gym?: string | null;
  logged_weight?: number | null;
  /** The first two sessions on a checked lift at the other gym: the better one is the anchor, the other is not compared. */
  gym_role?: "anchor" | "calibration" | null;
}
export interface ProgramRow { day_name: string; exercise: string; sets: number; order: number; rep_min: number | null; rep_max: number | null }
export interface DayValue { day: string; value: number }
export interface Night { day: string; total_sleep_hr: number; sleep_start: string | null }
export interface NoteRow { id?: string; day: string; category: string | null; text: string; minutes?: number | null; distance_mi?: number | null }
export interface Goals {
  goal: string; focus: string; weekly_gain_lb: number | null; weekly_rate_pct: number | null;
  sleep_target_hr: number | null; bedtime_target: string | null; steps_target: number | null;
  /** The diet app's plan (Settings > Goals), per day; water as a range in oz. Optional so older fixtures build. */
  diet?: DietTargets;
}
export interface DietTargets { kcal: number | null; protein_g: number | null; carbs_g: number | null; fat_g: number | null; water_min_oz: number | null; water_max_oz: number | null }
export interface LiftGoal { exercise: string; target_weight: number; target_reps: number; by_date: string | null; note: string | null }
export interface Commitment {
  id: string; created_on: string; domain: string; text: string; target: string; check_on: string;
  status: "open" | "done" | "skipped" | "missed" | "dropped"; status_source: string | null; outcome: string | null; area_id: string | null;
  /** The owner's one-line reason for marking it Done against the data (ADR-073). */
  lifter_reason?: string | null;
}
export interface Area {
  id: string; name: string; description: string; kind: "check" | "number"; unit: string | null; target: number | null; cadence: "daily" | "weekly"; active: boolean;
  /** A habit that ticks itself from data the app has (Log > Habits); null/absent = ticked by hand. */
  auto?: "protein" | "sleep" | "trained" | "steps" | null;
  created_at?: string;
  /** The 14-day test (ADR-048): what it should improve (null = just do it), its start (null = the day added), 14 or 21 days, the settled verdict. */
  improves?: "sleep" | "bedtime" | "resting_hr" | "gym" | "just_do_it" | null;
  test_start?: string | null; test_days?: number | null; verdict?: "keep" | "drop" | null; verdict_on?: string | null;
}
export interface Checkin { area_id: string; day: string; value: number; note: string | null }

/** A data-quality flag (table data_flags). */
export interface DataFlag {
  id: string; scope: "session" | "exercise" | "set" | "metric" | "sleep" | "day";
  session_id: string | null; exercise: string | null; set_no: number | null; is_warmup: boolean | null;
  day: string | null; metric: string | null;
  kind: string; effect: "not_comparable" | "exclude"; note: string; source: "lifter" | "coach" | "sheet"; created_at: string;
}
/** A coach action from the audit log (coach_actions). */
export interface CoachActionRow { id: string; action: string; payload: Record<string, unknown>; target_id: string | null; reason: string; created_at: string; undone_at: string | null }
/** A proposed correction awaiting the lifter (data_corrections). */
export interface CorrectionRow { id: string; session_id: string; exercise: string; set_no: number; is_warmup: boolean; field: string; old_value: number | null; new_value: number; reason: string; status: string; created_at: string }
export interface SessionNote {
  session_id: string; day: string; day_name: string; session_note: string | null;
  /** Workout clock (dashboard sessions started on the day): minutes from Start to Finish, or typed. */
  started_at?: string | null; duration_min?: number | null;
  /** The order actually done when changed for this session only (ADR-026); null = program order. */
  exercise_sequence?: string[] | null;
  /** Exercises marked skipped in this session (Log > Workout), with the lifter's reason. */
  skipped?: { exercise: string; reason: string | null }[];
}
/** The owner's own description of how they do an exercise (Settings > Training program > Exercises). */
export interface ExerciseNote { name: string; how_i_do_it: string; how_updated_at: string | null }
/** The coach's review of one detector flag, and the owner's decision on a disagreement. */
export interface ReviewRow {
  id: string; through_date: string; flag_key: string; detector: string; severity: string;
  verdict: "agree" | "disagree" | "context"; reason: string;
  status: "open" | "check" | "coach" | "superseded" | "closed"; decided_at: string | null;
  flag: { title?: string; action?: string; magnitude?: number | null; to?: string | null };
}
/** A flag the coach raised itself (coach_notices), with the owner's "Wrong" mark. */
export interface NoticeRow {
  id: string; through_date: string; title: string; area: string; severity: string; confidence: string;
  evidence: string; refs: { kind: string; id: string; day?: string }[]; action: string; due: string; feedback: string | null;
}

export interface CoachRaw {
  through: string;                 // last complete day (yesterday)
  sets: SetRow[];                  // last 180 days, warmups included (flagged)
  program: ProgramRow[];           // current program
  movements: Movement[];           // v7_movement_status (in_program rows)
  stallCards: StallCard[];
  weights: DayValue[];             // weight_body_mass, last 120 days
  nights: Night[];                 // sleep_sessions, last 90 days
  /** The night woken into today (wake day = through + 1), if in: the phone's morning file for today carries it. */
  nightToday?: Night | null;
  rhr: DayValue[];                 // resting_heart_rate, last 90 days
  steps: DayValue[];
  caffeine: DayValue[];
  notes: NoteRow[];                // last 28 days
  goals: Goals;
  liftGoals: LiftGoal[];
  commitments: Commitment[];       // last 90 days + all open
  areas: Area[];
  checkins: Checkin[];             // last 28 days
  /** Targets already offered and decided (ADR-050). Optional so older fixtures build. */
  targetReviews?: { target: string; value: string; choice: string; decided_on?: string | null }[];
  flags: DataFlag[];               // active (not cleared)
  /** The gym toggle, each lift's checkbox and ratio (`gym_state()`, ADR-096); null when unread (nothing converts). */
  gym?: GymState | null;
  actions: CoachActionRow[];       // last 30 days, including undone ones
  corrections: CorrectionRow[];    // proposed, awaiting the lifter
  sessionNotes: SessionNote[];     // last 180 days
  /** The coach's own questions: open ones, and answers from the last 30 days. */
  questions?: CoachQuestion[];
  // ---- detector layer (COACH_ENGINE.md); optional so older fixtures still build
  /** First day of tracking (app_config.day_one). */
  dayOne?: string;
  /** The split from Settings -> Profile ("Anterior Mon + Thu, Posterior Tue + Fri"). */
  schedule?: string | null;
  coverage?: CoverageRow[];
  muscles?: MuscleRow[];
  /** v7_global(): both GLOBAL STALL clauses (half stalled; progressing count falling 3 weeks in a row). */
  v7Global?: GlobalSignals | null;
  /** Raw daily calories/protein with day status (partial-log detection). */
  nutrition?: NutritionDay[];
  /** Counted daily series by metric (anomaly detector), last ~70 days. */
  metrics?: Record<string, DayValue[]>;
  flagLog?: FlagLogRow[];
  changes?: ChangeRow[];
  /** Today's calls, newest first (coach_calls, last 120 days; ADR-046). */
  calls?: import("./call").CallRow[];
  /** Analysis outputs of the last ~10 days, newest first (their stored Try numbers, for wins). */
  tryOutputs?: unknown[];
  /** The scans stored with past coach runs, oldest first, before `through` (ADR-083). */
  scanLog?: import("./lab").ScanRecord[];
  /** Finished sessions' saved Try numbers (workout_sessions.tries_shown), last 180 days. */
  triesShown?: { session_id: string; tries_shown: unknown }[];
  /** Coach reviews of detector flags (last 60 days) with the owner's decisions. */
  reviews?: ReviewRow[];
  /** The coach's own flags (last 30 days) with the owner's "Wrong" marks. */
  notices?: NoticeRow[];
  /** Flags the lifter marked "Knew this" (coach_flag_known). */
  known?: KnownMark[];
  /** Probes and MRV cuts (volume_changes, newest first; v7 Part 5, ADR-080). */
  volumeChanges?: import("./probe").VolumeChange[];
  /** "How I do it" notes for exercises (non-empty only). */
  exerciseNotes?: ExerciseNote[];
}

export interface CoachQuestion { id: string; asked_on: string; domain: string; question: string; why: string | null; status: string; answer: string | null; answered_at: string | null }

/** A feature that needs data before it can say anything. */
/** `arrives`: the earliest day a waiting gate can open, where the data can decide it (ADR-067, `withArrivals`). */
export interface Gate { key: string; label: string; have: number; need: number; unit: string; ready: boolean; arrives?: string | null }

export const gate = (key: string, label: string, have: number, need: number, unit: string): Gate =>
  ({ key, label, have: Math.min(have, need), need, unit, ready: have >= need });

/** Gates worth a line in a daily note when still waiting (the rest are per-pattern/per-area noise). */
const NOTE_GATES = new Set(["sleep_context", "readiness", "weight_trend", "strength_trends", "adherence", "next_session"]);

/** "Bodyweight trend: 3 of 8 weigh-ins in 28 days (over 2+ weeks)": the exact have/need for each waiting gate. */
export function dataGapLines(gates: Gate[]): string[] {
  return gates.filter((g) => !g.ready && NOTE_GATES.has(g.key)).map((g) => `${g.label}: ${g.have} of ${g.need} ${g.unit}`);
}
