"use server";

/**
 * Workout logger (Log > Workout). Every write goes through an owner-only SQL function
 * (migration 20261128000001) that validates it and writes the same workout_sessions / workout_sets
 * rows a sheet session has, so v7, the coach and every page read one set of rows.
 * The SQL error messages are written for the lifter and shown as-is.
 */
import { revalidate } from "@/lib/cache";
import { redirect } from "next/navigation";
import { optNum, optStr, str } from "@/lib/forms";
import { shownTries } from "@/lib/workout";
import { ownerDb } from "@/lib/supabase/server";
import { isDay } from "@/lib/time";
import { MAX_SESSION_MIN, SWAP_PREFIX } from "@/lib/workout";

const HOME = "/log/workout";
const back = (sessionId: string | null, q: string) => `${HOME}?${sessionId ? `session=${sessionId}&` : ""}${q}`;
const err = (m: string) => `error=${encodeURIComponent(m)}`;
const time = (v: string) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

/** A finished or edited session changes what every training page shows. */
function changedEverywhere() {
  revalidate("/", "layout");
}

export async function startWorkout(f: FormData) {
  const db = await ownerDb();
  const day = str(f, "day"), dayName = str(f, "day_name");
  if (!isDay(day) || !dayName) redirect(back(null, err("Pick a day type and a date")));
  const { data, error } = await db.rpc("workout_start", {
    p_day: day, p_day_name: dayName, p_start_time: time(str(f, "start_time")), p_note: optStr(f, "session_note"),
  });
  if (error) redirect(back(null, err(error.message)));
  revalidate(HOME);
  redirect(back(String(data), "started=1"));
}

export interface SetInput {
  sessionId: string; exercise: string; warmup: boolean; setNo: number;
  weight: number | null; reps: number | null; rir: number | null; restMin: number | null; note: string;
}

/** One set. Called from the logger as each set is done; saving the same set again edits it. */
export async function saveSet(s: SetInput): Promise<{ error?: string }> {
  const db = await ownerDb();
  if (s.weight === null || s.reps === null) return { error: "Enter weight and reps" };
  if (!s.warmup && s.rir === null) return { error: "RIR is required on working sets" };
  // Warmups are weight and reps only (the SQL drops the rest too).
  const { error } = await db.rpc("workout_save_set", {
    p_session: s.sessionId, p_exercise: s.exercise, p_warmup: s.warmup, p_set: s.setNo,
    p_weight: s.weight, p_reps: s.reps, p_rir: s.warmup ? null : s.rir, p_rest_min: s.warmup ? null : s.restMin,
    p_note: s.warmup ? null : s.note.trim() || null,
  });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

export async function deleteSet(s: Pick<SetInput, "sessionId" | "exercise" | "warmup" | "setNo">): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("workout_delete_set", {
    p_session: s.sessionId, p_exercise: s.exercise, p_warmup: s.warmup, p_set: s.setNo,
  });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

export async function updateWorkout(f: FormData) {
  const db = await ownerDb();
  const id = str(f, "session_id"), day = str(f, "day");
  if (!isDay(day)) redirect(back(id, err("Pick a date")));
  const duration = optNum(f, "duration_min");
  if (duration !== null && !(duration > 0 && duration <= MAX_SESSION_MIN)) redirect(back(id, err(`Duration must be 1-${MAX_SESSION_MIN} minutes`)));
  const { error } = await db.rpc("workout_update_session", {
    p_session: id, p_day: day, p_start_time: time(str(f, "start_time")), p_note: optStr(f, "session_note"), p_duration_min: duration,
  });
  if (error) redirect(back(id, err(error.message)));
  // The gym it was done at, fixable like its date (ADR-096): its numbers convert from then on.
  const gym = optStr(f, "gym");
  if (gym) {
    const { error: g } = await db.rpc("workout_set_gym", { p_session: id, p_gym: gym });
    if (g) redirect(back(id, err(g.message)));
  }
  changedEverywhere();
  redirect(back(id, "saved=1"));
}

export async function finishWorkout(f: FormData) {
  const db = await ownerDb();
  const id = str(f, "session_id");
  // Keep the Try numbers the logger showed (posted by the logger, validated), so the finished session shows
  // the same ones (ADR-054). A failure here never blocks Submit: the finished page falls back to the coach's.
  let posted: unknown = null;
  try { posted = JSON.parse(optStr(f, "tries") ?? "null"); } catch { posted = null; }
  const shown = shownTries(posted);
  if (shown?.size) {
    const { error: e } = await db.rpc("workout_save_tries", { p_session: id, p_tries: Object.fromEntries(shown) });
    if (e) console.error("workout: save tries", e.message);
  }
  const { error } = await db.rpc("workout_finish", { p_session: id });
  if (error) redirect(back(id, err(error.message)));
  changedEverywhere();
  redirect(back(id, "finished=1"));
}

export async function deleteWorkout(f: FormData) {
  const db = await ownerDb();
  const id = str(f, "session_id");
  const { error } = await db.rpc("workout_delete_session", { p_session: id });
  if (error) redirect(back(id, err(error.message)));
  changedEverywhere();
  redirect(back(null, "deleted=1"));
}

/** Mark an exercise skipped in this session (optional reason). Refused while it has sets. */
export async function skipExercise(x: { sessionId: string; exercise: string; reason: string }): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("workout_skip_exercise", { p_session: x.sessionId, p_exercise: x.exercise, p_reason: x.reason.trim() || null });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

export async function unskipExercise(x: { sessionId: string; exercise: string }): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("workout_unskip_exercise", { p_session: x.sessionId, p_exercise: x.exercise });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

/**
 * Sets not done (ADR-097): out of time, the lifter takes an unfinished set of a lift off this session
 * (`drop`), or puts them all back. Only an unsaved set comes off, at least one set must be saved (else
 * Skip), and the program keeps its set count: no new version, nothing else reads it.
 */
export async function dropSet(x: { sessionId: string; exercise: string; drop: boolean }): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("workout_drop_set", { p_session: x.sessionId, p_exercise: x.exercise, p_drop: x.drop });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

/**
 * Swap (ADR-063): the machine is taken, so the lifter does another exercise in its place this session.
 * The original is marked skipped with "Swapped for <substitute>"; the substitute's sets go to
 * workout_swap_sets, which no v7 view, rollup or Try number reads, so they never count for the original.
 */
export async function swapExercise(x: { sessionId: string; exercise: string; substitute: string }): Promise<{ error?: string }> {
  const sub = x.substitute.trim().replace(/\s+/g, " ");
  if (!sub) return { error: "Name the exercise you did instead" };
  if (sub.length > 60) return { error: "Keep the name under 60 letters" };
  if (sub.toLowerCase() === x.exercise.trim().toLowerCase()) return { error: "Pick a different exercise" };
  return skipExercise({ sessionId: x.sessionId, exercise: x.exercise, reason: `${SWAP_PREFIX}${sub}` });
}

export async function saveSwapSet(x: { sessionId: string; original: string; substitute: string; setNo: number; weight: number | null; reps: number | null; rir: number | null }): Promise<{ error?: string }> {
  if (x.weight === null || !(x.weight >= 0 && x.weight <= 2000)) return { error: "Weight must be a number of lb" };
  if (x.reps === null || !Number.isInteger(x.reps) || x.reps < 0 || x.reps > 100) return { error: "Reps must be a whole number 0-100" };
  if (x.rir === null) return { error: "RIR is required on working sets" };
  if (x.rir < 0 || x.rir > 5 || x.rir * 2 !== Math.trunc(x.rir * 2)) return { error: "RIR must be 0-5 in steps of 0.5" };
  if (!(x.setNo >= 1 && x.setNo <= 20)) return { error: "At most 20 sets" };
  const db = await ownerDb();
  const { error } = await db.from("workout_swap_sets").upsert({
    session_id: x.sessionId, original: x.original, substitute: x.substitute.trim(), set_no: x.setNo, weight: x.weight, reps: x.reps, rir: x.rir,
  }, { onConflict: "session_id,original,set_no" });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

export async function deleteSwapSet(x: { sessionId: string; original: string; setNo: number }): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.from("workout_swap_sets").delete().eq("session_id", x.sessionId).eq("original", x.original).eq("set_no", x.setNo);
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}

/**
 * A one-time exercise order for this session only (null = program order). The program never
 * changes; a lift is flagged not comparable for this session only when a lift for the same muscle
 * moved around it (ADR-095), so v7 doesn't judge it that day and keeps its baseline (ADR-026).
 */
export async function setSessionOrder(sessionId: string, order: string[] | null): Promise<{ error?: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("workout_set_order", { p_session: sessionId, p_order: order });
  if (error) return { error: error.message };
  revalidate(HOME);
  return {};
}
