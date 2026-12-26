"use server";

/**
 * Exercise notes (Settings > Training program > Exercises): the owner's own words on how they do
 * each exercise. The coach reads them. A real technique change also starts a new v7 baseline
 * (exercise_save_notes logs a form_reset, migration 20261128000003).
 */
import { revalidate } from "@/lib/cache";
import { redirect } from "next/navigation";
import { str } from "@/lib/forms";
import { ownerDb } from "@/lib/supabase/server";

const page = (name: string, q: string) => `/settings/training/exercises?exercise=${encodeURIComponent(name)}&${q}`;

export async function saveExerciseNotes(f: FormData) {
  const db = await ownerDb();
  const name = str(f, "name");
  const { error } = await db.rpc("exercise_save_notes", {
    p_name: name, p_text: String(f.get("how_i_do_it") ?? ""), p_technique_change: f.get("technique_change") === "on",
  });
  if (error) redirect(page(name, `error=${encodeURIComponent(error.message)}`));
  revalidate("/", "layout");
  redirect(page(name, "saved=1"));
}

/**
 * "Different machine at home" per exercise (ADR-096): a ticked lift's numbers convert between the gyms by its ratio;
 * an unticked one (barbell, dumbbell) keeps one history. One form, every program exercise.
 */
export async function saveHomeMachines(f: FormData) {
  const db = await ownerDb();
  const names = f.getAll("names").filter((n): n is string => typeof n === "string" && n.trim() !== "");
  const ticked = new Set(f.getAll("differs").filter((n): n is string => typeof n === "string"));
  const results = await Promise.all(names.map((n) => db.rpc("exercise_set_home_differs", { p_name: n, p_differs: ticked.has(n) })));
  const failed = results.find((r) => r.error);
  if (failed?.error) redirect(`/settings/training/exercises?error=${encodeURIComponent(failed.error.message)}#machines`);
  revalidate("/", "layout");
  redirect(`/settings/training/exercises?machines=${results.filter((r) => r.data === true).length}#machines`);
}
