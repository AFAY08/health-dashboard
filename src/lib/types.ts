/**
 * Shared domain types: the shapes pages and components agree on.
 * Row types mirror database views/functions in supabase/migrations; keep them in sync when SQL changes.
 */

// ---------------------------------------------------------------- days
/** complete = food logged; incomplete = no food (nutrition not counted); no_data = no health file. */
export type DayStatus = "complete" | "incomplete" | "in_progress" | "no_data";

export interface DayStatusRow {
  day: string;
  status: DayStatus;
  overridden: boolean;
  has_nutrition: boolean;
  has_sleep: boolean;
  metric_count: number;
}

/** One point of a daily series. null = missing or not counted (drawn as a gap, never a zero). */
export interface SeriesPoint {
  day: string;
  value: number | null;
  status: DayStatus;
}

// ---------------------------------------------------------------- analysis
export interface Insight {
  category: string;
  title: string;
  body: string;
  confidence: "low" | "medium" | "high";
  evidence: { label?: string; metric?: string; value?: unknown; baseline?: unknown; unit?: string }[];
}

export interface AnalysisOutput {
  summary: string;
  insights: Insight[];
  data_gaps?: string[];
}

export interface AnalysisRow {
  id: string;
  through_date: string;
  created_at: string;
  model: string | null;
  output: AnalysisOutput | null;
  philosophy_version?: string | null;
}

// ---------------------------------------------------------------- training (Training Philosophy v7, Part 8)
export type MovementStatus = "learning" | "recovery" | "add_weight" | "stalled" | "progressing" | "holding";

/** Row of v7_movement_status(). */
export interface Movement {
  day_name: string; exercise: string; status: MovementStatus; grooved: boolean; exposures_since_reset: number;
  last_day: string; last_top_weight: number; last_reps_at_top: number; best_top: number; best_reps: number;
  rep_min: number | null; rep_max: number | null; stall_streak: number; rest_logged: boolean;
  limiters: { muscle: string; role: string; status: string }[] | null; limiter_confirmed: boolean; in_program: boolean;
}

/** Row of v7_muscles(). */
export interface MuscleRow {
  muscle: string; display_name: string; week_volume: number | null; week_provisional: boolean | null;
  last_week_volume: number | null; last_week_provisional: boolean | null;
  limiter_coverage_this_week: string; limiter_coverage_last_week: string;
  movements: { exercise: string; day_name: string; status: MovementStatus; role: string }[];
  muscle_stalled: boolean; probe: string;
}

/** Row of v7_stall_cards(). */
export interface StallCard {
  day_name: string; exercise: string; stopped_at: number; step: string; detail: string;
  provisional: boolean; rest_unchecked: boolean; exposures: number;
}

/** Row of v7_coverage(). */
export interface CoverageRow {
  action: string; muscle: string; display_name: string; optional: boolean;
  covered_by: { exercise: string; status: string; in_program: boolean }[]; in_program: boolean; working_sets_28d: number;
}

/** v7_global(). */
export interface GlobalSignals {
  global_stall?: boolean; grooved_movements?: number; grooved_stalled?: number; progressing_fell_3_weeks?: boolean;
  /** Grooved movements progressing at the end of each of the last 4 weeks, oldest first. */
  progressing_by_week?: { week_ending: string; grooved_progressing: number }[];
}

/** Row of the exercise_session_summary view (working sets only). */
export interface ExerciseSummary {
  session_id: string; day: string; day_name: string; exercise: string; exercise_order: number;
  sets: number; top_weight: number; avg_rir: number | null; best_e1rm?: number | null;
  /** Average measured rest between working sets, min (null = none logged). */
  avg_rest?: number | null;
  /** `top_weight` and `best_e1rm` are in the toggle's gym; these are the session's gym and the top weight typed (ADR-096). */
  gym?: string | null; logged_top_weight?: number | null;
}

// ---------------------------------------------------------------- program and workout logging
/** One exercise of a day type in a program version. The sheet's program-file shape; the dashboard writes the same. */
export interface ProgramExercise {
  name: string; order: number; sets: number; unilateral: boolean;
  warmups?: number; rep_min?: number; rep_max?: number; setup?: string;
}
export interface ProgramDay { day: string; exercises: ProgramExercise[] }
/** program_versions.payload. */
export interface ProgramPayload {
  schema_version: 1 | 2; type: "program"; program_version: string; applied_at: string; days: ProgramDay[];
}

/** A workout_sessions row. source 'dashboard' = logged in the Workout tab; finished_at null = still open. */
export interface WorkoutSession {
  session_id: string; day: string; day_name: string; program_version: string | null;
  session_note: string | null; start_time: string | null; source: "sheet" | "dashboard"; finished_at: string | null;
  /** Workout clock: set by Start when the session is today; duration set by Finish (or typed). */
  started_at?: string | null; duration_min?: number | null;
  /** A one-time order for this session only (names), or null for program order (ADR-026). */
  exercise_sequence?: string[] | null;
  /** The gym it was done at (ADR-096): the toggle's when started, fixable afterwards. */
  gym?: string | null;
  /** `{ exercise: program sets not done this session }` (ADR-097); read with `parseDropped`. */
  dropped_sets?: unknown;
  /** The Try numbers the logger showed, saved at Submit (ADR-054). */
  tries_shown?: Record<string, unknown> | null;
}

/** A logged set (workout_sets). rir is null on warmups; rest_min null = not logged. */
export interface LoggedSet {
  exercise: string; set_no: number; is_warmup: boolean; weight: number; reps: number;
  rir: number | null; rest_min: number | null; note: string | null;
}
