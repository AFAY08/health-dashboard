/**
 * Program editor logic without I/O: the editable form of a program version, what changed, and
 * which exercises had their setup edited. Tested in test/program.test.ts.
 * The saved payload itself is built in SQL (program_save) so it has exactly the sheet's shape.
 */
import { addDays, localDayOf } from "./time";
import type { ProgramPayload } from "./types";

export interface EditExercise { key: string; name: string; sets: number; warmups: number; unilateral: boolean; setup: string }
export interface EditDay { key: string; day: string; exercises: EditExercise[] }

let n = 0;
export const newKey = () => `k${++n}`;

/** The current program as editable rows, in program order. */
export function toEditable(program: ProgramPayload | null): EditDay[] {
  return (program?.days ?? []).map((d) => ({
    key: newKey(),
    day: d.day,
    exercises: [...d.exercises].sort((a, b) => a.order - b.order).map((e) => ({
      key: newKey(), name: e.name, sets: e.sets, warmups: e.warmups ?? 0, unilateral: e.unilateral, setup: e.setup ?? "",
    })),
  }));
}

/** What program_save receives: order is the position in each list. */
export function toSaveInput(days: EditDay[]) {
  return days.map((d) => ({
    day: d.day.trim(),
    exercises: d.exercises.map((e) => ({
      name: e.name.trim(), sets: e.sets, warmups: e.warmups, unilateral: e.unilateral, setup: e.setup.trim(),
    })),
  }));
}

/** The setup text an exercise had on that day type in the current program, or null if it wasn't there. */
export function originalSetup(original: EditDay[], day: string, name: string): string | null {
  const e = original.find((d) => d.day === day.trim())?.exercises.find((x) => x.name === name.trim());
  return e ? e.setup.trim() : null;
}

/** Exercises (kept on the same day type) whose setup text was edited. */
export function setupEdits(original: EditDay[], days: EditDay[]): { day: string; name: string }[] {
  return days.flatMap((d) => d.exercises
    .filter((e) => { const o = originalSetup(original, d.day, e.name); return o !== null && o !== e.setup.trim(); })
    .map((e) => ({ day: d.day.trim(), name: e.name.trim() })));
}

/** Plain-language list of changes, for the confirmation before saving. Empty = nothing changed. */
export function changes(original: EditDay[], days: EditDay[]): string[] {
  const out: string[] = [];
  const before = new Map(original.map((d) => [d.day, d]));
  const after = new Map(days.map((d) => [d.day.trim(), d]));
  for (const d of original) if (!after.has(d.day)) out.push(`Removed day ${d.day}`);
  for (const d of days) {
    const name = d.day.trim();
    const o = before.get(name);
    if (!o) { out.push(`New day ${name || "(unnamed)"}: ${d.exercises.map((e) => e.name.trim() || "(unnamed)").join(", ")}`); continue; }
    const now = d.exercises.map((e) => ({ ...e, name: e.name.trim(), setup: e.setup.trim() }));
    const was = new Map(o.exercises.map((e) => [e.name, e]));
    const is = new Set(now.map((e) => e.name));
    for (const e of o.exercises) if (!is.has(e.name)) out.push(`${name}: removed ${e.name}`);
    for (const e of now) {
      const p = was.get(e.name);
      if (!p) { out.push(`${name}: added ${e.name || "(unnamed)"} (${e.sets} sets)`); continue; }
      if (p.sets !== e.sets) out.push(`${name}: ${e.name} ${p.sets} → ${e.sets} sets`);
      if (p.warmups !== e.warmups) out.push(`${name}: ${e.name} ${p.warmups} → ${e.warmups} warmups`);
      if (p.unilateral !== e.unilateral) out.push(`${name}: ${e.name} ${e.unilateral ? "now one side at a time" : "now both sides"}`);
      if (p.setup !== e.setup) out.push(`${name}: ${e.name} setup ${p.setup || "(none)"} → ${e.setup || "(none)"}`);
    }
    const keptBefore = o.exercises.map((e) => e.name).filter((x) => is.has(x));
    const keptAfter = now.map((e) => e.name).filter((x) => was.has(x));
    if (keptBefore.join("|") !== keptAfter.join("|")) out.push(`${name}: new order ${now.map((e) => e.name).join(", ")}`);
  }
  // Day types listed in a new order (no other change) still make a new version.
  const order = (l: { day: string }[]) => l.map((d) => d.day.trim()).filter((x) => before.has(x) && after.has(x)).join("|");
  if (order(original) !== order(days)) out.push(`Day types reordered: ${days.map((d) => d.day.trim()).join(", ")}`);
  // A rename shows as one line, not "removed" + "added".
  for (const r of renames(original, days)) {
    const i = out.indexOf(`${r.day}: removed ${r.from}`);
    if (i >= 0) out.splice(i, 1);
    const j = out.findIndex((l) => l.startsWith(`${r.day}: added ${r.to} (`));
    if (j >= 0) out.splice(j, 1);
    out.push(`${r.day}: renamed ${r.from} → ${r.to} (a new lift with its own baseline; keeps its muscle credits)`);
  }
  return out;
}

/** Problems to fix before saving (the SQL checks the same and has the last word). */
export function problems(days: EditDay[]): string[] {
  const out: string[] = [];
  if (!days.length) out.push("Add a day type");
  const seenDays = new Set<string>();
  for (const d of days) {
    const name = d.day.trim();
    if (!name) out.push("A day type has no name");
    else if (seenDays.has(name)) out.push(`${name} is listed twice`);
    seenDays.add(name);
    if (!d.exercises.length) out.push(`${name || "A day type"} has no exercises`);
    const seen = new Set<string>();
    for (const e of d.exercises) {
      const ex = e.name.trim();
      if (!ex) out.push(`${name}: an exercise has no name`);
      else if (seen.has(ex)) out.push(`${ex} is on ${name} twice`);
      seen.add(ex);
      if (!Number.isInteger(e.sets) || e.sets < 1 || e.sets > 20) out.push(`${ex || "An exercise"}: sets must be 1-20`);
      if (!Number.isInteger(e.warmups) || e.warmups < 0 || e.warmups > 10) out.push(`${ex || "An exercise"}: warmups must be 0-10`);
    }
  }
  return out;
}

/**
 * Exercises renamed in the editor: the same row (its key) on the same day type now has a different
 * name. A renamed exercise is a new lift to v7 (its own baseline: a new name usually means a new
 * variation), but it keeps the old name's muscle credits (provisional) so weekly volume doesn't drop.
 */
export function renames(original: EditDay[], days: EditDay[]): { day: string; from: string; to: string }[] {
  const out: { day: string; from: string; to: string }[] = [];
  for (const d of days) {
    const o = original.find((x) => x.key === d.key);
    if (!o) continue;
    for (const e of d.exercises) {
      const was = o.exercises.find((x) => x.key === e.key);
      const to = e.name.trim(), from = was?.name.trim();
      if (from && to && from !== to && !d.exercises.some((x) => x.name.trim() === from)) out.push({ day: d.day.trim(), from, to });
    }
  }
  return out;
}

/**
 * The lifter's latest program edit, for the coach (`coach.programChanges`): what changed between the
 * last two versions, when the newest was applied within `days` of `through`. These are deliberate:
 * the coach never reports them as missed or stopped lifts (ADR-026).
 */
export function recentProgramChanges(versions: { applied_at: string; payload: ProgramPayload }[], through: string, days = 14) {
  const [cur, prev] = [...versions].sort((a, b) => (a.applied_at < b.applied_at ? 1 : -1));
  if (!cur || !prev) return null;
  if (localDayOf(cur.applied_at) < addDays(through, -days)) return null;
  return { applied_at: cur.applied_at, changes: changes(toEditable(prev.payload), toEditable(cur.payload)) };
}
