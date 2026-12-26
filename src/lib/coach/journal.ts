import "server-only";
import type { Db } from "../db";

export const RECENT_NOTES = 14;
export const REVIEWS = 26;

export interface CoachNote { analysis_id: string; through_date: string; created_at: string; headline: string | null; note_md: string | null; summary: string | null }
export interface CoachReview { week_start: string; content: string; created_at: string }

/** The coach's own record: current memory, recent daily notes, weekly reviews (newest first). */
/**
 * `strict` (the analysis input): a failed read throws, so the coach gets `coach_error` instead of an empty
 * memory it would overwrite. Otherwise a failed read is logged and shows as empty (the dashboard degrades).
 */
export async function loadCoachJournal(db: Db, opts: { notes?: number; reviews?: number; strict?: boolean } = {}) {
  const [memory, notes, reviews] = await Promise.all([
    db.from("coach_memory").select("content, created_at").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("analyses").select("id, through_date, created_at, output").eq("status", "complete")
      .order("through_date", { ascending: false }).order("created_at", { ascending: false }).limit(opts.notes ?? RECENT_NOTES),
    db.from("coach_reviews").select("week_start, content, created_at").order("week_start", { ascending: false }).limit(opts.reviews ?? REVIEWS),
  ]);
  for (const [what, r] of [["coach memory", memory], ["coach notes", notes], ["weekly reviews", reviews]] as const) {
    if (!r.error) continue;
    if (opts.strict) throw new Error(`${what}: ${r.error.message}`);
    console.error(`loadCoachJournal: ${what}`, r.error.message);
  }
  return {
    memory: memory.data ? { content: memory.data.content as string, updated_at: memory.data.created_at as string } : null,
    notes: (notes.data ?? []).map((a): CoachNote => {
      const o = (a.output ?? {}) as { summary?: string; coach?: { headline?: string; note_md?: string } };
      return { analysis_id: a.id, through_date: a.through_date, created_at: a.created_at, headline: o.coach?.headline ?? null, note_md: o.coach?.note_md ?? null, summary: o.summary ?? null };
    }),
    reviews: (reviews.data ?? []) as CoachReview[],
  };
}
