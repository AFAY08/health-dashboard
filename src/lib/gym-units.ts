/**
 * Home and college gyms (ADR-096, the owner, 2026-12-13): the same program at two gyms whose machines
 * weigh differently. The database converts every logged weight into the toggle's gym on read
 * (`workout_set_metrics`, `v7_exposures`, migration 20261213000003); this module is the TypeScript side:
 * the toggle's state (`gym_state()`), stored Try numbers made at the other gym, and the first time a
 * lift is done on the other gym's machine.
 */

export type GymName = "college" | "home";
export const isGym = (v: unknown): v is GymName => v === "college" || v === "home";
export const gymLabel = (g: GymName) => (g === "home" ? "Home gym" : "College gym");
export const otherGym = (g: GymName): GymName => (g === "home" ? "college" : "home");

/** One lift at the two gyms: the checkbox and, once done at both, the ratio (home e1RM per college e1RM). */
export interface GymLift { differs: boolean; ratio: number | null; provisional: boolean; anchor_day: string | null; ref_day: string | null }
export interface GymState { gym: GymName; lifts: Record<string, GymLift> }

/** `gym_state()` as read; null when it is missing or malformed (then nothing converts). */
export function parseGymState(v: unknown): GymState | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as { gym?: unknown; lifts?: unknown };
  if (!isGym(o.gym)) return null;
  const lifts: Record<string, GymLift> = {};
  if (o.lifts && typeof o.lifts === "object" && !Array.isArray(o.lifts)) {
    for (const [name, raw] of Object.entries(o.lifts as Record<string, Record<string, unknown> | null>)) {
      const ratio = raw?.ratio === null || raw?.ratio === undefined ? null : Number(raw.ratio);
      lifts[name] = {
        differs: raw?.differs === true,
        ratio: ratio !== null && Number.isFinite(ratio) && ratio > 0 ? ratio : null,
        provisional: raw?.provisional === true,
        anchor_day: typeof raw?.anchor_day === "string" ? raw.anchor_day : null,
        ref_day: typeof raw?.ref_day === "string" ? raw.ref_day : null,
      };
    }
  }
  return { gym: o.gym, lifts };
}

/** Same rule as SQL `gym_factor`: the multiplier from a weight logged at `from` to the same effort at `to`. */
export function gymFactor(ratio: number | null, from: GymName, to: GymName): number {
  if (ratio === null || !(ratio > 0) || from === to) return 1;
  return to === "home" ? ratio : 1 / ratio;
}

/** A converted weight on the lift's load steps (machines move in steps; a converted 152.37 is not a weight you can pick). */
export const onLoadStep = (w: number, step: number) => Math.round(Math.round(w / step) * step * 100) / 100;

/**
 * Stored Try numbers (`analyses.output.lift_suggestions`) are in the gym the toggle showed when they were made
 * (`output.gym`; college before ADR-096). For a session at `to`, a checked lift's sets are converted by its ratio
 * and put on its load steps; a checked lift with no ratio yet is dropped (the first time on that machine has no
 * Try: the engine says why). Unchecked lifts and outputs made at `to` pass through unchanged.
 */
export function convertTryOutputs(outputs: unknown[], to: GymName, state: GymState | null, step: (exercise: string) => number): unknown[] {
  return outputs.map((o) => {
    const out = o as { gym?: unknown; lift_suggestions?: { items?: unknown } } | null;
    const from: GymName = isGym(out?.gym) ? out.gym : "college";
    const items = out?.lift_suggestions?.items;
    if (from === to || !Array.isArray(items)) return o;
    const kept = (items as Record<string, unknown>[]).flatMap((it) => {
      const ex = typeof it?.exercise === "string" ? it.exercise : null;
      const lift = ex ? state?.lifts[ex] : undefined;
      if (!ex || !lift?.differs) return [it];
      if (lift.ratio === null) return [];
      const f = gymFactor(lift.ratio, from, to);
      const sets = Array.isArray(it.sets) ? (it.sets as { weight?: unknown; reps?: unknown }[]) : [];
      return [{ ...it, sets: sets.map((s) => (typeof s?.weight === "number" ? { ...s, weight: onLoadStep(s.weight * f, step(ex)) } : s)) }];
    });
    return { ...out, lift_suggestions: { ...out!.lift_suggestions, items: kept } };
  });
}

/**
 * Lifts about to be done for the first time on `here`'s machine: checked, with history, none of it at `here`.
 * No Try for them: the session sets the conversion (the better of the first two sessions, ADR-096).
 */
export function firstOnMachine(rows: { exercise: string; gym?: string | null }[], names: string[], here: GymName, state: GymState | null): Set<string> {
  const out = new Set<string>();
  if (!state) return out;
  for (const ex of names) {
    if (!state.lifts[ex]?.differs) continue;
    const mine = rows.filter((r) => r.exercise === ex);
    // A row without a gym is college, as every session before the toggle (the column's default).
    if (mine.length && !mine.some((r) => (r.gym ?? "college") === here)) out.add(ex);
  }
  return out;
}

/** The engine's and the logger's line for a lift's first session on the other gym's machine. */
export const firstOnMachineLine = (here: GymName) =>
  `first time on the ${here} machine: work up to your usual RIR; the better of your first two ${here} sessions sets its numbers`;
