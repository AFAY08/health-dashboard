import "server-only";
import { headers } from "next/headers";
import type { Db } from "../db";
import type { LoggedSet, Movement, ProgramPayload, WorkoutSession } from "../types";
import { pageAll } from "../coach/load";
import type { DataFlag, SetRow } from "../coach/types";
import { addDays, localMinutes } from "../time";
import { T } from "../coach/detectors/config";
import { sessionSummary } from "../workout-summary";
import { buildCoach } from "../coach";
import { coachRawCached } from "./coach";
import { mergeSuggestions } from "../coach/suggest";
import { convertTryOutputs, firstOnMachine, type GymName, isGym, parseGymState } from "../gym-units";
import { smallestIncrement } from "../coach/lifts";
import { type HistorySet, type LastTime, lastTimes, parseDropped, programDay, sessionOrder, shownTries, type TryNext, tryNext } from "../workout";

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const SESSION_COLS = "session_id, day, day_name, program_version, session_note, start_time, source, finished_at, started_at, duration_min, exercise_sequence, gym, dropped_sets";
/** A session on the same day that started later is not "last time" (ADR-054). Compared as New York minutes of the day; a typed start beats the clock. */
const startMin = (own: { start_time?: string | null; started_at?: string | null }) =>
  own.start_time ? Number(own.start_time.slice(0, 2)) * 60 + Number(own.start_time.slice(3, 5)) : own.started_at ? localMinutes(own.started_at) : null;
const startedAfter = (row: { day: string; session_started?: string | null }, own: { day: string; start_time?: string | null; started_at?: string | null }) => {
  const mine = startMin(own);
  return row.day === own.day && !!row.session_started && mine !== null && localMinutes(row.session_started) > mine;
};
const SET_COLS = "exercise, set_no, is_warmup, weight, reps, rir, rest_min, note";

/** The newest program version (the one the sheet or the dashboard applied last). */
export async function currentProgram(db: Db): Promise<{ version: string; payload: ProgramPayload } | null> {
  const { data } = await db.from("program_versions").select("version, payload").order("applied_at", { ascending: false }).limit(1).maybeSingle();
  return (data as { version: string; payload: ProgramPayload } | null) ?? null;
}

/** Workout tab with no session picked: the program's day types, the open session, recent sessions. */
export async function loadWorkoutHome(db: Db) {
  const [program, open, recent] = await Promise.all([
    currentProgram(db),
    db.from("workout_sessions").select(SESSION_COLS).eq("source", "dashboard").is("finished_at", null).limit(1).maybeSingle(),
    db.from("workout_sessions").select(SESSION_COLS).order("day", { ascending: false }).limit(10),
  ]);
  return {
    program,
    open: (open.data as WorkoutSession | null) ?? null,
    recent: (recent.data ?? []) as WorkoutSession[],
  };
}

/** A set done in place of a swapped exercise (ADR-063). */
export interface SwapSet { original: string; substitute: string; set_no: number; weight: number; reps: number; rir: number | null }

/** One session with its program day, logged sets and last time for each exercise. null = no such session. */
export async function loadWorkoutSession(db: Db, sessionId: string) {
  const { data: s } = await db.from("workout_sessions").select(`${SESSION_COLS}, tries_shown`).eq("session_id", sessionId).maybeSingle();
  const session = s as WorkoutSession | null;
  if (!session) return null;
  const [program, sets, skips, swaps] = await Promise.all([
    session.program_version
      ? db.from("program_versions").select("version, payload").eq("version", session.program_version).maybeSingle()
          .then((r) => r.data as { version: string; payload: ProgramPayload } | null)
      : currentProgram(db),
    db.from("workout_sets").select(SET_COLS).eq("session_id", sessionId),
    db.from("workout_skips").select("exercise, reason").eq("session_id", sessionId),
    // Swap sets (ADR-063): their own table, read only here and on the day page.
    db.from("workout_swap_sets").select("original, substitute, set_no, weight, reps, rir").eq("session_id", sessionId).order("set_no"),
  ]);
  if (swaps.error) console.error("workout: swap sets", swaps.error.message);
  const programOrder = programDay(program?.payload ?? null, session.day_name);
  const exercises = sessionOrder(programOrder, session.exercise_sequence);
  const names = exercises.map((e) => e.name);
  const [{ data: hist }, { data: notes }, recent, credits, gymRead] = names.length
    ? await Promise.all([
        // In the toggle's gym (ADR-096), with the session's gym and the number typed.
        db.from("workout_set_metrics").select(`session_id, day, day_name, session_started, gym, logged_weight, gym_role, ${SET_COLS}`)
          .in("exercise", names).neq("session_id", sessionId).lte("day", session.day)
          .order("day", { ascending: false }).limit(500),
        db.from("exercise_catalog").select("name, how_i_do_it").in("name", names).not("how_i_do_it", "is", null),
        // The coach's Try numbers live in the latest analysis outputs (ADR-024).
        db.from("analyses").select("output").order("through_date", { ascending: false }).order("created_at", { ascending: false }).limit(3),
        // The Part 4 ledger: a one-time order only stops a lift counting when a lift for one of its muscles moved (ADR-095).
        db.from("exercise_muscle_credits").select("exercise, muscle").in("exercise", names).gt("credit", 0),
        // The toggle, each lift's checkbox and ratio: Try numbers made at the other gym are converted (ADR-096).
        db.rpc("gym_state"),
      ])
    : [{ data: [] }, { data: [] }, { data: [], error: null }, { data: [], error: null }, { data: null, error: null }];
  // A failed read is not "no suggestions": log it; the logger still works without the Try line.
  if (recent.error) console.error("workout: coach suggestions", recent.error.message);
  if (credits.error) console.error("workout: muscle credits", credits.error.message);
  const muscles: Record<string, string[]> = {};
  for (const c of (credits.data ?? []) as { exercise: string; muscle: string }[]) (muscles[c.exercise] ??= []).push(c.muscle);
  if (gymRead.error) console.error("workout: gym state", gymRead.error.message);
  const gymState = parseGymState(gymRead.data);
  const sessionGym: GymName = isGym(session.gym) ? session.gym : "college";
  const rows = ((hist ?? []) as (HistorySet & { session_started?: string | null })[]).map((r) => ({ ...r, weight: Number(r.weight), logged_weight: num(r.logged_weight) }));
  const last = lastTimes(rows.filter((r) => !startedAfter(r, session)), session.day_name);
  // First time on this gym's machine (ADR-096): no Try, and nothing prefilled from the other gym's numbers.
  const firstHere = firstOnMachine(rows.filter((r) => !r.is_warmup), names, sessionGym, gymState);
  const outputs = convertTryOutputs(((recent.data ?? []) as { output: unknown }[]).map((r) => r.output), sessionGym, gymState, (ex) => smallestIncrement(undefined, ex).lb);
  const saved = tryNext(outputs, session.day_name, last);
  for (const ex of firstHere) saved.delete(ex);
  return {
    session: { ...session, duration_min: session.duration_min === null || session.duration_min === undefined ? null : Number(session.duration_min) },
    skipped: Object.fromEntries(((skips.data ?? []) as { exercise: string; reason: string | null }[]).map((k) => [k.exercise, k.reason])),
    swaps: ((swaps.data ?? []) as SwapSet[]).map((r) => ({ ...r, weight: Number(r.weight), rir: r.rir === null ? null : Number(r.rir) })),
    how: Object.fromEntries(((notes ?? []) as { name: string; how_i_do_it: string }[]).map((n) => [n.name, n.how_i_do_it])),
    exercises,
    /** Unfinished sets taken off this session per lift (ADR-097); the program keeps its sets. */
    dropped: parseDropped(session.dropped_sets),
    sessionGym,
    firstHere: [...firstHere],
    /** Program order, for the one-time reorder panel ("back to program order"). */
    programOrder: programOrder.map((e) => e.name),
    /** Each exercise's credited muscles, for the one-time order line (which lifts it stops counting); null if unread. */
    muscles: credits.error ? null : muscles,
    logged: (sets.data ?? []) as LoggedSet[],
    last,
    // A finished session keeps the saved Try numbers it was logged against (they show how it went);
    // an open one also gets live numbers for lifts no coach run covered yet.
    // Saved at Submit (tries_shown): exactly what the logger showed, live numbers included (ADR-054).
    ...(session.finished_at ? { tries: shownTries(session.tries_shown) ?? saved, noTry: new Map<string, string>() } : await withLiveTries(db, session.day_name, last, saved)),
  };
}
/**
 * Try numbers for lifts the coach run hasn't covered (no run yet today, or a session started before
 * it finished): the same engine, computed here from data through yesterday, without the AI's
 * adjustments, on page load only. Saved numbers always win. Any failure just leaves those lifts
 * without a Try line. `noTry`: why the engine made none for a lift (a baseline to set, a recovery window).
 */
async function withLiveTries(db: Db, dayName: string, last: Map<string, LastTime>, saved: Map<string, TryNext>): Promise<{ tries: Map<string, TryNext>; noTry: Map<string, string> }> {
  const none = { tries: saved, noTry: new Map<string, string>() };
  if ([...last.keys()].every((ex) => saved.has(ex))) return none;
  // Not on the re-render after a set save or skip (a server action): the logger keeps what the
  // page load showed, and saving a set stays fast mid-workout.
  if ((await headers()).has("next-action")) return none;
  try {
    const raw = await coachRawCached(db);
    // Just this day type, no calendar: the engine plans exactly this session.
    const coach = buildCoach({ ...raw, program: raw.program.filter((p) => p.day_name === dayName), schedule: null });
    const live = tryNext([{ lift_suggestions: mergeSuggestions(coach.suggestions, null) }], dayName, last);
    const tries = new Map([...live, ...saved]);
    const noTry = new Map(coach.suggestions.skipped.filter((x) => !tries.has(x.exercise)).map((x) => [x.exercise, x.reason]));
    return { tries, noTry };
  } catch (e) {
    console.error("workout: live Try numbers", e instanceof Error ? e.message : e);
    return none;
  }
}

export type WorkoutSessionData = NonNullable<Awaited<ReturnType<typeof loadWorkoutSession>>>;

/**
 * After Submit (ADR-047): what this session gave back. Reads the lifts' sets since day one (at most 180 days,
 * paged), active data flags and v7's statuses. Any failed read leaves the summary out (logged), never the page.
 */
export async function loadSessionSummary(db: Db, s: { session_id: string; day: string; day_name: string; start_time?: string | null; started_at?: string | null }, exercises: string[], tries: Map<string, TryNext>) {
  if (!exercises.length) return sessionSummary({ sessionId: s.session_id, dayName: s.day_name, day: s.day, exercises, sets: [], tries, movements: [] });
  const cfg = await db.from("app_config").select("value").eq("key", "day_one").maybeSingle();
  if (cfg.error) { console.error("workout: session summary day one", cfg.error.message); return null; }
  const dayOne = (cfg.data?.value as string | undefined) ?? T.dayOne;
  // Day one counts (>=): sets before it never set a PR, a wobble or a baseline (ADR-045's day-one rule).
  const from = [addDays(s.day, -180), dayOne].sort().at(-1) as string;
  const [sets, flags, movements] = await Promise.all([
    pageAll<SetRow>((a, b) => db.from("workout_set_metrics").select("session_id, day, day_name, exercise, exercise_order, set_no, weight, reps, rir, is_warmup, rest_min, e1rm, session_started, gym, gym_role")
      .in("exercise", exercises).gte("day", from).lte("day", s.day).order("day").order("session_id").order("exercise_order").order("set_no").range(a, b)),
    pageAll((a, b) => db.from("data_flags").select("id, scope, session_id, exercise, set_no, is_warmup, day, metric, kind, effect, note, source, created_at")
      .is("cleared_at", null).order("id").range(a, b)),
    db.rpc("v7_movement_status", { p_as_of: null }),
  ]);
  const failed = [sets.error, flags.error, movements.error].find(Boolean);
  if (failed) { console.error("workout: session summary", failed.message); return null; }
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const rows = ((sets.data ?? []) as SetRow[]).filter((r) => r.session_id === s.session_id || !startedAfter(r, s)).map((r) => ({ ...r, weight: Number(r.weight), reps: Number(r.reps), e1rm: Number(r.e1rm), rir: num(r.rir), rest_min: num(r.rest_min) }));
  return sessionSummary({ sessionId: s.session_id, dayName: s.day_name, day: s.day, exercises, sets: rows,
    flags: (flags.data ?? []) as DataFlag[], tries, movements: (movements.data ?? []) as Movement[] });
}
