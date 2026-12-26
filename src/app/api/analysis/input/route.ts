import { rejectUnlessAnalysisToken } from "@/lib/analysis/auth";
import { buildCoach } from "@/lib/coach";
import { flagsFromRaw } from "@/lib/flags";
import { briefPreview, composeBrief, type BriefCoach } from "@/lib/coach/brief";
import { lastBrief } from "@/lib/coach/brief-record";
import { loadCoachJournal } from "@/lib/coach/journal";
import { loadCoachRaw } from "@/lib/coach/load";
import { tryTrack } from "@/lib/coach/try-track";
import { PHILOSOPHY } from "@/lib/philosophy";
import { recentProgramChanges } from "@/lib/program";
import { adminClient } from "@/lib/supabase/admin";
import { addDays, isDay, localToday } from "@/lib/time";
import { compactCoachInput, compactSqlInput, roundFloats } from "@/lib/analysis/compact";

export const maxDuration = 60;

/**
 * GET /api/analysis/input[?through=YYYY-MM-DD]
 * get_analysis_input() JSON (days, baselines, training_v7, notes, profile...) plus `coach`:
 * the coach engine's computed context and the coach's own memory, recent notes and weekly reviews.
 */
export async function GET(request: Request) {
  const denied = rejectUnlessAnalysisToken(request);
  if (denied) return denied;
  const through = new URL(request.url).searchParams.get("through");
  if (through !== null && !isDay(through)) {
    return Response.json({ error: "through must be YYYY-MM-DD" }, { status: 400 });
  }
  const db = adminClient();
  // Make sure the doc version this app ships with is stored (and unchanged) before it's served.
  const pinned = await db.rpc("ensure_philosophy", {
    p_version: PHILOSOPHY.version,
    p_text: PHILOSOPHY.text,
    p_source_url: PHILOSOPHY.sourceUrl,
  });
  if (pinned.error) return Response.json({ error: pinned.error.message }, { status: 500 });
  const { data, error } = await db.rpc("get_analysis_input", { p_through: through });
  if (error) return Response.json({ error: error.message }, { status: 400 });

  const day = through ?? addDays(localToday(), -1);
  try {
    const [raw, journal, rollups, versions, later, past] = await Promise.all([loadCoachRaw(db, day, { strict: true }), loadCoachJournal(db, { strict: true }), db.rpc("coach_rollups", { p_through: day }),
      db.from("program_versions").select("applied_at, payload").order("applied_at", { ascending: false }).limit(2),
      // Workouts already logged after the through date (the lifter trained before this run).
      db.from("workout_sessions").select("day, day_name, finished_at").gt("day", day).order("day"),
      // Past Try numbers (newest first), to see how the lifter did against them.
      db.from("analyses").select("output").lte("through_date", day).order("through_date", { ascending: false }).order("created_at", { ascending: false }).limit(30)]);
    // All past data, compressed (ADR-020): finished weeks (last 26), months (last 24+), older quarters.
    // A failure here leaves history null; the rest of the coach input still works.
    const history = rollups.error ? null : (rollups.data as { weeks: unknown[]; months: unknown[]; quarters: unknown[] } | null);
    // The lifter's latest program edit (moves, renames, swaps): deliberate, never a finding. Null if none in 14 days or unreadable.
    const programChanges = versions.error ? null : recentProgramChanges((versions.data ?? []) as Parameters<typeof recentProgramChanges>[0], day);
    const loggedSinceThrough = later.error ? null
      : ((later.data ?? []) as { day: string; day_name: string; finished_at: string | null }[]).map((x) => ({ day: x.day, day_name: x.day_name, finished: x.finished_at !== null }));
    // How the lifter did against past Try numbers (ADR-029); null if unreadable, the rest still works.
    const tryRecord = past.error ? null : withoutGiven(tryTrack(((past.data ?? []) as { output: unknown }[]).map((r) => r.output), raw.sets.filter((x) => x.day <= day), raw.gym ?? null));
    const built = buildCoach(raw);
    // The brief (ADR-090): what today's note will already say (the submit composes it the same way, with the coach's
    // Try changes). A failure here leaves it null; the coach run still works.
    let brief: ReturnType<typeof briefPreview> | null = null;
    try { brief = briefPreview(composeBrief({ ...(built as unknown as BriefCoach), loggedSinceThrough }, day, lastBrief(raw, day))); }
    catch (e) { console.error("coach input: brief", e instanceof Error ? e.message : String(e)); }
    // Trimmed for the coach only (ADR-038): the dashboard keeps the full context.
    const coach = compactCoachInput({ ...built, daily_flags: flagsFromRaw(raw), brief, tryTrack: tryRecord, history, programChanges, loggedSinceThrough, memory: journal.memory, recent_notes: journal.notes, weekly_reviews: journal.reviews });
    return Response.json(roundFloats({ ...compactSqlInput(data), coach }), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    // The core input still works if the coach section fails; the coach is told why.
    const coach_error = err instanceof Error ? err.message : String(err);
    return Response.json(roundFloats({ ...compactSqlInput(data), coach: null, coach_error }), { headers: { "cache-control": "no-store" } });
  }
}

/** The per-session Try map is for the engine (picks vs Try), not the coach's input. */
function withoutGiven<X extends { given?: unknown }>(t: X): Omit<X, "given"> {
  const rest = { ...t };
  delete rest.given;
  return rest;
}
