import "server-only";
import type { Db } from "../db";
import { programDay } from "../workout";
import { currentProgram } from "./workout";

export interface ExerciseNoteRow { name: string; days: string[]; how_i_do_it: string | null; how_updated_at: string | null }

/** The current program's exercises (in program order, each once) with the owner's "how I do it" note. */
export async function loadExerciseNotes(db: Db): Promise<ExerciseNoteRow[]> {
  const [program, { data }] = await Promise.all([
    currentProgram(db),
    db.from("exercise_catalog").select("name, how_i_do_it, how_updated_at"),
  ]);
  const notes = new Map(((data ?? []) as { name: string; how_i_do_it: string | null; how_updated_at: string | null }[]).map((r) => [r.name, r]));
  const out = new Map<string, ExerciseNoteRow>();
  for (const d of program?.payload.days ?? []) {
    for (const e of programDay(program!.payload, d.day)) {
      const row = out.get(e.name) ?? { name: e.name, days: [], how_i_do_it: notes.get(e.name)?.how_i_do_it ?? null, how_updated_at: notes.get(e.name)?.how_updated_at ?? null };
      row.days.push(d.day);
      out.set(e.name, row);
    }
  }
  return [...out.values()];
}
