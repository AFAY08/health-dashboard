import "server-only";
/**
 * Program changes the check-in makes for real: starting and ending a v7 Part 5 probe (ADR-080: the program gets the
 * set, a NEW program version through `program_save` like Settings → Training program, and `volume_changes` records
 * the probe). Used by the check-in's Accept / Reject on those proposals, and by Settings → Ledger & changes when a
 * probe ends.
 * Every step checks its error; a step that fails throws a message the lifter can act on.
 */
import type { Db } from "./db";
import { localToday } from "./time";
import type { ProgramPayload } from "./types";

async function currentProgram(db: Db): Promise<ProgramPayload> {
  const { data, error } = await db.from("program_versions").select("payload").order("applied_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`Couldn't read the program: ${error.message}`);
  if (!data) throw new Error("No program saved yet");
  return data.payload as ProgramPayload;
}

/** Sets `exercise` on `day` to `sets` in a new program version; returns the sets it had. Same shape the editor saves. */
export async function setProgramSets(db: Db, day: string, exercise: string, sets: number): Promise<number> {
  const prog = await currentProgram(db);
  const d = prog.days.find((x) => x.day === day);
  const ex = d?.exercises.find((e) => e.name === exercise);
  if (!d || !ex) throw new Error(`${exercise} is no longer on ${day} in the program`);
  const before = ex.sets;
  if (before === sets) return before;
  const days = prog.days.map((x) => ({
    day: x.day,
    exercises: [...x.exercises].sort((a, b) => a.order - b.order).map((e) => ({
      name: e.name, sets: x.day === day && e.name === exercise ? sets : e.sets, warmups: e.warmups ?? 0, unilateral: !!e.unilateral, setup: e.setup ?? "",
    })),
  }));
  const { error } = await db.rpc("program_save", { p_days: days, p_setup_changes: [] });
  if (error) throw new Error(`Couldn't save the program: ${error.message}`);
  return before;
}

/** Ends a probe: kept (the set stays) or removed (the set comes off and the 6-exposure MRV wait starts). */
export async function endProbe(db: Db, id: string, status: "kept" | "removed", outcome: string | null) {
  const today = localToday();
  const { data: probe, error } = await db.from("volume_changes").update({ status, outcome, ended_on: today })
    .eq("id", id).eq("status", "active").select().maybeSingle();
  if (error) throw new Error(`Couldn't end the probe: ${error.message}`);
  if (!probe) throw new Error("That probe has already ended");
  if (status === "removed" && probe.kind === "probe") {
    const cut = await db.from("volume_changes").insert({
      kind: "mrv_cut", muscle: probe.muscle, day_name: probe.day_name, exercise: probe.exercise,
      started_on: today, sets_before: probe.sets_after, sets_after: probe.sets_before, status: "done", outcome: "probe ended at MRV",
    });
    if (cut.error) throw new Error(`Couldn't log the MRV cut: ${cut.error.message}`);
    // Only take the set off if the program still has the probe's count (the owner may have changed it since).
    const prog = await currentProgram(db);
    const ex = prog.days.find((x) => x.day === probe.day_name)?.exercises.find((e) => e.name === probe.exercise);
    if (ex && ex.sets === probe.sets_after) await setProgramSets(db, probe.day_name, probe.exercise, probe.sets_before);
  }
}
