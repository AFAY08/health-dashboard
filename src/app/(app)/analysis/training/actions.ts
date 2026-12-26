"use server";

/**
 * Server actions for Training > Limiters & changes. Same pattern as ../actions.ts:
 * ownerDb() -> validate (throw with a message the lifter can act on) -> write -> check -> done().
 * Rules quoted as "Part N" come from Training Philosophy v7 (analysis/philosophy-v7.md).
 */
import { revalidate } from "@/lib/cache";
import { check } from "@/lib/db";
import { str } from "@/lib/forms";
import { ownerDb as db } from "@/lib/supabase/server";
import { isDay } from "@/lib/time";
import { endProbe } from "@/lib/probe-run";

/** Every training mutation changes both training pages. */
function done() {
  revalidate("/", "layout");   // the Today check-in and the nav badge show open questions
  revalidate("/analysis/training");
  revalidate("/settings/training");
}

export async function askQuestion(f: FormData) {
  const s = await db();
  const exercise = str(f, "exercise"), question = str(f, "question");
  if (!exercise || !question) throw new Error("Exercise and question are required");
  const { error } = await s.from("limiter_questions").insert({ exercise, question, muscle: str(f, "muscle") || null });
  check(error);
  done();
}

// ---------------------------------------------------------------- Part 4 ledger
const ROLE_CREDITS: Record<string, number[]> = { limiter: [1], co_limiter: [1], passenger: [0, 0.5, 0.75] };

export async function saveCredit(f: FormData) {
  const s = await db();
  const exercise = str(f, "exercise"), muscle = str(f, "muscle"), role = str(f, "role");
  const status = str(f, "status") === "confirmed" ? "confirmed" : "provisional";
  const credit = role === "passenger" ? Number(str(f, "credit")) : 1;
  if (!exercise || !muscle) throw new Error("Exercise and muscle are required");
  if (!ROLE_CREDITS[role]?.includes(credit)) throw new Error("Limiter/co-limiter count 1; passengers 0, 0.5 or 0.75 (Part 4)");
  const { error } = await s.from("exercise_muscle_credits").upsert({
    exercise, muscle, role, credit, status, source: status === "confirmed" ? "lifter" : "lifter (provisional)",
    note: str(f, "note") || null,
  });
  check(error);
  done();
}

export async function confirmCredit(f: FormData) {
  const s = await db();
  const { error } = await s.from("exercise_muscle_credits")
    .update({ status: "confirmed", source: "lifter" })
    .eq("exercise", str(f, "exercise")).eq("muscle", str(f, "muscle"));
  check(error);
  done();
}

export async function deleteCredit(f: FormData) {
  const s = await db();
  const { error } = await s.from("exercise_muscle_credits").delete()
    .eq("exercise", str(f, "exercise")).eq("muscle", str(f, "muscle"));
  check(error);
  done();
}

// ---------------------------------------------------------------- action coverage
export async function saveAction(f: FormData) {
  const s = await db();
  const exercise = str(f, "exercise"), action = str(f, "action");
  if (!exercise || !action) throw new Error("Exercise and action are required");
  const { error } = await s.from("exercise_actions").upsert({ exercise, action, status: "confirmed", source: "lifter" });
  check(error);
  done();
}

export async function deleteAction(f: FormData) {
  const s = await db();
  const { error } = await s.from("exercise_actions").delete()
    .eq("exercise", str(f, "exercise")).eq("action", str(f, "action"));
  check(error);
  done();
}

// ---------------------------------------------------------------- movement events
/** Order changes restart nothing (ADR-095), so they are not logged. */
const KINDS = ["form_reset", "setup_change", "range_change"];

export async function logMovementEvent(f: FormData) {
  const s = await db();
  const day = str(f, "day"), exercise = str(f, "exercise"), kind = str(f, "kind");
  if (!isDay(day) || !exercise || !KINDS.includes(kind)) throw new Error("Date, exercise and kind are required");
  const { error } = await s.from("movement_events").insert({
    day, exercise, kind, day_name: str(f, "day_name") || null, note: str(f, "note") || null,
  });
  check(error);
  done();
}

export async function deleteMovementEvent(f: FormData) {
  const s = await db();
  const { error } = await s.from("movement_events").delete().eq("id", str(f, "id"));
  check(error);
  done();
}

// ---------------------------------------------------------------- probes and MRV cuts (Part 5)
export async function startVolumeChange(f: FormData) {
  const s = await db();
  const kind = str(f, "kind");
  const row = {
    kind,
    muscle: str(f, "muscle"),
    day_name: str(f, "day_name"),
    exercise: str(f, "exercise"),
    started_on: str(f, "started_on"),
    sets_before: Number(str(f, "sets_before")),
    sets_after: Number(str(f, "sets_after")),
    status: kind === "mrv_cut" ? "done" : "active",
  };
  if (!["probe", "mrv_cut"].includes(kind) || !row.muscle || !row.day_name || !row.exercise || !isDay(row.started_on)) {
    throw new Error("Kind, muscle, day type, exercise and date are required");
  }
  if (kind === "probe" && row.sets_after !== row.sets_before + 1) throw new Error("A probe adds exactly one working set (Part 5)");
  if (kind === "mrv_cut" && row.sets_after !== row.sets_before - 1) throw new Error("An MRV cut removes one working set (Part 5)");
  const { error } = await s.from("volume_changes").insert(row);
  if (error?.message.includes("one_active_probe")) throw new Error("One probe per day type (Part 5, ADR-091). End the one on that day type first.");
  check(error);
  done();
}

export async function endVolumeChange(f: FormData) {
  const s = await db();
  const status = str(f, "status");
  if (!["kept", "removed"].includes(status)) throw new Error("Choose kept or removed");
  // Removed: logs the MRV cut (the 6-exposure wait starts now, Part 5) and takes the set off the program (ADR-080).
  await endProbe(s, str(f, "id"), status as "kept" | "removed", str(f, "outcome") || null);
  done();
}
