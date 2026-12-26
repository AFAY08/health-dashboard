import "server-only";
import type { Db } from "../db";
import type { ProgramPayload } from "../types";

export interface ProgramVersionRow { version: string; applied_at: string; source: "sheet" | "dashboard"; payload: ProgramPayload }

/** Settings > Training program > Program: the current version, the recent ones, and known exercise names. */
export async function loadProgramEditor(db: Db) {
  const [versions, catalog] = await Promise.all([
    db.from("program_versions").select("version, applied_at, source, payload").order("applied_at", { ascending: false }).limit(6),
    db.from("exercise_catalog").select("name, unilateral").order("name"),
  ]);
  const rows = (versions.data ?? []) as ProgramVersionRow[];
  return {
    current: rows[0] ?? null,
    history: rows.slice(1),
    /** Names already used (catalog + current program), for the exercise picker; unilateral as last used. */
    exercises: (catalog.data ?? []) as { name: string; unilateral: boolean }[],
  };
}
