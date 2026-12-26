"use server";

/**
 * Program editor (Settings > Training program > Program). A save writes a NEW program_versions row
 * through the owner-only program_save SQL function (migration 20261128000002), with the payload
 * shape the sheet's Apply writes. Old versions are never changed: v7 judges comparability against them.
 */
import { revalidate } from "@/lib/cache";
import { redirect } from "next/navigation";
import { ownerDb } from "@/lib/supabase/server";

export interface ProgramInput {
  days: { day: string; exercises: { name: string; sets: number; warmups: number; unilateral: boolean; setup: string }[] }[];
  /** Exercises whose setup edit is a real change: logged as a setup change (new baseline). */
  setupChanges: { day: string; name: string }[];
  /** Same row, new name: the new name gets the old one's muscle credits (provisional). */
  renames?: { day: string; from: string; to: string }[];
}

export async function saveProgram(input: ProgramInput): Promise<{ error: string }> {
  const db = await ownerDb();
  const { error } = await db.rpc("program_save", { p_days: input.days, p_setup_changes: input.setupChanges });
  if (error) return { error: error.message };
  // A renamed lift keeps its muscle credits, so weekly volume per muscle doesn't drop to zero.
  // The program is saved either way; a failed carry is logged and the coach asks about credits.
  for (const r of input.renames ?? []) {
    const c = await db.rpc("exercise_carry_credits", { p_from: r.from, p_to: r.to });
    if (c.error) console.error("program: carry credits", r.from, "->", r.to, c.error.message);
  }
  // The program feeds Today's next session, the coach, Analysis > Training and the workout logger.
  revalidate("/", "layout");
  redirect("/settings/training/program?saved=1");
}
