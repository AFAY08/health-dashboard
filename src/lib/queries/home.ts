import "server-only";
import { parseSchedule } from "../coach/detectors/util";
import type { Db } from "../db";
import { scoreDay, scoreWeek } from "../day-score";
import { type Flag, flagsFromRaw } from "../flags";
import { localToday } from "../time";
import { coachRawCached } from "./coach";

/**
 * Home (ADR-098): the day's flags (code's five rules, then the morning AI coach's own), the day and week
 * scores, and today's plan. From the coach's cached inputs plus one small read of sessions logged since
 * yesterday. A failed read degrades (logged): no flags or no score is shown, never a false one.
 */
export async function loadHome(db: Db) {
  const today = localToday();
  const raw = await coachRawCached(db);
  const later = await db.from("workout_sessions").select("day").gt("day", raw.through);
  if (later.error) console.error("home: today's sessions", later.error.message);
  const schedule = parseSchedule(raw.schedule, [...new Set(raw.program.map((p) => p.day_name))]);
  const sessionDays = new Set([...raw.sessionNotes.map((s) => s.day), ...((later.data ?? []) as { day: string }[]).map((s) => s.day)]);
  const input = {
    today, schedule, sessionDays,
    nights: [...raw.nights, ...(raw.nightToday ? [raw.nightToday] : [])],
    protein: raw.metrics?.protein ?? [], steps: raw.steps,
    targets: { sleep: raw.goals.sleep_target_hr, protein: raw.goals.diet?.protein_g ?? null, steps: raw.goals.steps_target },
  };
  let codeFlags: Flag[] = [];
  try { codeFlags = flagsFromRaw(raw); } catch (e) { console.error("home: flags", e instanceof Error ? e.message : e); }
  // The morning coach's flags for the same day (coach_notices); ones the lifter marked wrong are gone.
  const aiFlags: Flag[] = (raw.notices ?? []).filter((n) => n.through_date === raw.through && n.feedback !== "wrong")
    .map((n) => ({ key: `coach:${n.id}`, area: n.area === "sleep" ? "sleep" : n.area === "nutrition" ? "nutrition" : "lifts", text: n.title }));
  return {
    today,
    flags: [...codeFlags, ...aiFlags],
    day: scoreDay(input, today),
    week: scoreWeek(input),
    planned: schedule.get(new Date(`${today}T12:00:00Z`).getUTCDay()) ?? null,
    doneToday: sessionDays.has(today),
  };
}
