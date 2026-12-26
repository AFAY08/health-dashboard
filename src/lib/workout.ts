/**
 * Workout logger logic without I/O: which rows an exercise shows, what they're prefilled with,
 * and "last time". Tested in test/workout.test.ts.
 */
import { T } from "./coach/detectors/config";
import type { LoggedSet, ProgramExercise, ProgramPayload } from "./types";

/**
 * Workout length (the owner, 2026-12-10, ADR-045): 120 minutes is the most a session runs. A time the lifter
 * types (Log > Workout > session details) is stored over the clock and always wins; a clock reading over
 * 120 minutes means Submit was late, so it reads as "not timed" everywhere.
 */
export const MAX_SESSION_MIN = 120;
export const sessionMinutes = (m: number | string | null | undefined): number | null => {
  const n = m === null || m === undefined || m === "" ? null : Number(m);
  return n === null || !Number.isFinite(n) || n <= 0 || n > MAX_SESSION_MIN ? null : n;
};

/** The exercises of a day type, in program order. Empty when the day isn't in the program. */
export function programDay(program: ProgramPayload | null, dayName: string): ProgramExercise[] {
  const day = program?.days.find((d) => d.day === dayName);
  return [...(day?.exercises ?? [])].sort((a, b) => a.order - b.order);
}

/**
 * The session's exercises in today's order: the one-time order when set (names not in the program
 * are ignored, missing ones keep their program place at the end), else program order.
 */
export function sessionOrder(exercises: ProgramExercise[], sequence: string[] | null | undefined): ProgramExercise[] {
  if (!sequence?.length) return exercises;
  const rank = new Map(sequence.map((n, i) => [n, i]));
  return [...exercises].sort((a, b) => (rank.get(a.name) ?? 1000 + a.order) - (rank.get(b.name) ?? 1000 + b.order));
}

export const dayTypes = (program: ProgramPayload | null) => (program?.days ?? []).map((d) => d.day);

/** A set from history, with the session it came from. */
/** `weight` is in the toggle's gym; `gym` and `logged_weight` are the session's gym and the number typed (ADR-096). */
export interface HistorySet extends LoggedSet { session_id: string; day: string; day_name: string; gym?: string | null; logged_weight?: number | null; gym_role?: string | null }
export interface LastTime { day: string; session_id: string; sets: (LoggedSet & { logged_weight?: number | null })[]; gym?: string | null }

/**
 * Last time each exercise was done: the latest session that has it, preferring the same day type
 * (that's what v7 compares against). `rows` may come in any order.
 */
export function lastTimes(rows: HistorySet[], dayName: string): Map<string, LastTime> {
  const latest = new Map<string, { session_id: string; day: string; same: boolean }>();
  for (const r of rows) {
    const same = r.day_name === dayName;
    const cur = latest.get(r.exercise);
    const better = !cur || (same && !cur.same) || (same === cur.same && r.day > cur.day);
    if (better) latest.set(r.exercise, { session_id: r.session_id, day: r.day, same });
  }
  const out = new Map<string, LastTime>();
  for (const [exercise, pick] of latest) {
    const sets = rows.filter((r) => r.exercise === exercise && r.session_id === pick.session_id)
      .sort((a, b) => Number(b.is_warmup) - Number(a.is_warmup) || a.set_no - b.set_no);
    out.set(exercise, { day: pick.day, session_id: pick.session_id, sets, gym: sets[0]?.gym ?? null });
  }
  return out;
}

/** One input row in the logger. */
export interface SetRow {
  key: string;
  warmup: boolean;
  set_no: number;
  saved: LoggedSet | null;
  /**
   * Shown in the inputs before anything is typed: last time's weight and reps. Never RIR, and never
   * rest: a copied rest would make v7 call the set comparable on numbers nobody measured.
   */
  prefill: { weight: number | null; reps: number | null; rest_min: number | null };
}

export const rowKey = (exercise: string, warmup: boolean, setNo: number) => `${exercise}|${warmup ? "W" : "S"}|${setNo}`;


/**
 * Sets not done (ADR-097): a lift's working sets this session are the program's less the unfinished
 * ones taken off (`workout_sessions.dropped_sets`), never fewer than the sets saved. The program keeps its count.
 */
export const sessionSets = (programSets: number, dropped: number | undefined, saved: number) =>
  Math.max(0, saved, programSets - Math.max(0, dropped ?? 0));
/** `{ exercise: sets not done }` from `workout_sessions.dropped_sets`; anything malformed reads as none. */
export function parseDropped(v: unknown): Record<string, number> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>)
    .filter((e): e is [string, number] => typeof e[1] === "number" && Number.isInteger(e[1]) && e[1] > 0));
}

/**
 * Warmup rows (`warmups` of them, from warmupRowCount), then working-set rows: the program's count,
 * plus any extra sets already logged. Working sets are prefilled with the Try numbers when given. RIR and rest are never prefilled: RIR must be entered, and
 * unlogged rest stays null (unchecked).
 */
export function setRows(ex: ProgramExercise, logged: LoggedSet[], last: LastTime | null): SetRow[] {
  // Working sets only (the owner, 2026-12-19, ADR-098: no warmup logging). Each starts from last time's
  // weight and reps for that set (or the last set done); the Try is shown above, never typed in for you.
  const mine = logged.filter((s) => s.exercise === ex.name && !s.is_warmup);
  const most = Math.max(ex.sets, ...mine.map((s) => s.set_no));
  const prev = (last?.sets ?? []).filter((s) => !s.is_warmup);
  const rows: SetRow[] = [];
  for (let n = 1; n <= most; n++) {
    const p = prev.find((s) => s.set_no === n) ?? prev.at(-1) ?? null;
    rows.push({ key: rowKey(ex.name, false, n), warmup: false, set_no: n, saved: mine.find((s) => s.set_no === n) ?? null,
      prefill: { weight: p?.weight ?? null, reps: p?.reps ?? null, rest_min: null } });
  }
  return rows;
}

/** The coach's "Try" numbers for one exercise (ADR-024). */
/** `weightUp`: when the weight goes up if each Try is met (ADR-089), from the stored Try; not kept at Submit. */
export interface TryNext { sets: { weight: number; reps: number }[]; reason: string | null; weightUp?: string | null }

/** The Try numbers saved at Submit, or null for a session finished before they were saved. */
export function shownTries(v: unknown): Map<string, TryNext> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = new Map<string, TryNext>();
  for (const [ex, t] of Object.entries(v as Record<string, { sets?: unknown; reason?: unknown }>)) {
    const sets = Array.isArray(t?.sets) ? (t.sets as { weight?: unknown; reps?: unknown }[]) : [];
    if (!sets.length || !sets.every((x) => typeof x?.weight === "number" && Number.isInteger(x?.reps))) continue;
    out.set(ex, { sets: sets.map((x) => ({ weight: x.weight as number, reps: x.reps as number })), reason: typeof t.reason === "string" ? t.reason : null });
  }
  return out;
}

/**
 * Try numbers for a session from recent analysis outputs (newest first). An exercise's numbers
 * show only for the same day type and only while they were built from the session "Last" shows (or
 * "Last" is a newer session that isn't comparable, like a one-off order): once a newer comparable
 * session is logged they're stale and disappear.
 */
export function tryNext(outputs: unknown[], dayName: string, last: Map<string, LastTime>): Map<string, TryNext> {
  const out = new Map<string, TryNext>();
  for (const o of outputs) {
    const items = (o as { lift_suggestions?: { items?: unknown } } | null)?.lift_suggestions?.items;
    if (!Array.isArray(items)) continue;
    for (const it of items as Record<string, unknown>[]) {
      const ex = typeof it?.exercise === "string" ? it.exercise : null;
      const lastId = ex ? last.get(ex)?.session_id : undefined;
      // "Last" may be a newer session that isn't comparable (a one-off order): the numbers still stand.
      const fresh = !!lastId && (lastId === it.basis_session_id || (Array.isArray(it.also_after) && (it.also_after as unknown[]).includes(lastId)));
      if (!ex || out.has(ex) || it.day_name !== dayName || !fresh) continue;
      const sets = Array.isArray(it.sets) ? (it.sets as { weight?: unknown; reps?: unknown }[]) : [];
      if (!sets.length || !sets.every((x) => typeof x?.weight === "number" && Number.isFinite(x.weight) && Number.isInteger(x.reps))) continue;
      out.set(ex, { sets: sets.map((x) => ({ weight: x.weight as number, reps: x.reps as number })), reason: typeof it.reason === "string" && it.reason ? it.reason : null,
        ...(typeof it.weight_up === "string" && it.weight_up ? { weightUp: it.weight_up } : {}) });
    }
  }
  return out;
}

/**
 * The 1 RIR cap (the safety rule, `T.safety.pinLifts`: Squat and SLDL): every working set ends with at least one
 * rep left. A set logged under it is not a Try met, whatever its reps (ADR-086). A set without RIR isn't judged.
 */
export const CAP_RIR = 1;
export const isCappedLift = (exercise: string) => (T.safety.pinLifts as readonly string[]).includes(exercise);
export const underCap = (exercise: string, rir: number | string | null | undefined) =>
  isCappedLift(exercise) && rir !== null && rir !== undefined && rir !== "" && Number.isFinite(Number(rir)) && Number(rir) < CAP_RIR;

/** One Try set against what was logged for it. `cap`: a capped lift's set under 1 RIR (never met). */
export interface SetOutcome { met: boolean; off: "heavier" | "lighter" | null; short: number; cap: boolean }
const epley = (w: number, r: number) => w * (1 + r / 30);

/**
 * Did a logged set meet its Try? At the Try weight: reps at least the target (`short` = reps under).
 * At another weight (the lifter changed it): met when its e1RM (Epley, reps done) is at least the
 * target's, so 50×4 against a Try of 47.5-8 is a miss and 140×7 against 135-7 is met.
 * On a capped lift (`capped`), a set under 1 RIR is never met: the reps came from breaking the cap.
 */
export function setOutcome(t: { weight: number; reps: number }, did: { weight: number; reps: number; rir?: number | null }, capped = false): SetOutcome {
  const cap = capped && did.rir !== null && did.rir !== undefined && Number(did.rir) < CAP_RIR;
  if (Math.abs(did.weight - t.weight) < 0.05) return { met: !cap && did.reps >= t.reps, off: null, short: Math.max(0, t.reps - did.reps), cap };
  return { met: !cap && epley(did.weight, did.reps) >= epley(t.weight, t.reps) - 1e-9, off: did.weight > t.weight ? "heavier" : "lighter", short: 0, cap };
}

/**
 * Who picked a set (refine 2, Part 1): "try" = the Try's weight and reps; else the lifter's own pick, by load
 * first ("heavier" / "lighter"), then reps at the Try weight ("more" / "fewer"). Derived from the Try shown
 * for that session (tries_shown, saved at Submit) so it is stored once and can never disagree with it.
 */
export type SetPick = "try" | "heavier" | "lighter" | "more" | "fewer";
export function setPick(t: { weight: number; reps: number }, did: { weight: number; reps: number }): SetPick {
  if (did.weight > t.weight + 0.05) return "heavier";
  if (did.weight < t.weight - 0.05) return "lighter";
  return did.reps > t.reps ? "more" : did.reps < t.reps ? "fewer" : "try";
}
export const PICK_LABEL: Record<Exclude<SetPick, "try">, string> = { heavier: "heavier", lighter: "lighter", more: "more reps", fewer: "fewer reps" };

/**
 * Each Try set's outcome from the working sets logged so far (set N of the Try = working set N); null = not logged
 * yet. On a capped lift a set under 1 RIR is not met (`cap`, counted in `capped`; ADR-086).
 */
export function tryResult(t: TryNext, logged: (Pick<LoggedSet, "exercise" | "set_no" | "is_warmup" | "weight" | "reps"> & { rir?: number | string | null })[], exercise: string) {
  const capped = isCappedLift(exercise);
  const per = t.sets.map((target, k) => {
    const did = logged.find((x) => x.exercise === exercise && !x.is_warmup && x.set_no === k + 1);
    return did ? setOutcome(target, { weight: did.weight, reps: did.reps, rir: did.rir === null || did.rir === undefined ? null : Number(did.rir) }, capped) : null;
  });
  const done = per.filter((x) => x !== null);
  return { per, done: done.length, met: done.filter((x) => x!.met).length, capped: done.filter((x) => x!.cap).length };
}

/** "+5 lb", "+2 reps", "same as last": what the Try asks for beyond last time. null without a last time. */
export function tryDelta(t: TryNext, lastWork: Pick<LoggedSet, "weight" | "reps">[]): string | null {
  if (!lastWork.length || !t.sets.length) return null;
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const dw = Math.round((Math.max(...t.sets.map((x) => x.weight)) - Math.max(...lastWork.map((x) => x.weight))) * 10) / 10;
  if (dw !== 0) return `${dw > 0 ? "+" : "−"}${fmt(Math.abs(dw))} lb`;
  const dr = t.sets.reduce((a, x, k) => a + x.reps - lastWork[Math.min(k, lastWork.length - 1)].reps, 0);
  return dr === 0 ? "same as last" : `${dr > 0 ? "+" : "−"}${Math.abs(dr)} rep${Math.abs(dr) === 1 ? "" : "s"}`;
}

/** Parse an input value: "" or invalid = null (missing is not zero). */
export function numOrNull(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** What a row's typed values add up to: nothing yet, something missing, or a set that can be saved. */
export type RowState = "empty" | "incomplete" | "ready";
export function rowState(d: { weight: string; reps: string; rir: string }, warmup: boolean): RowState {
  const has = (x: string) => x.trim() !== "" && Number.isFinite(Number(x));
  const filled = [d.weight, d.reps, ...(warmup ? [] : [d.rir])].filter(has).length;
  if (!filled) return "empty";
  return filled === (warmup ? 2 : 3) ? "ready" : "incomplete";
}

/**
 * Why Submit can't go through yet (rows typed but missing a field), and exercises with nothing
 * logged and not skipped (Submit asks first). Exercise names in program order.
 */
export function submitCheck(
  exercises: string[], rows: { exercise: string; label: string; state: RowState; touched: boolean }[],
  logged: { exercise: string; is_warmup: boolean }[], skipped: string[],
): { incomplete: string[]; untouched: string[] } {
  const incomplete = rows.filter((r) => r.touched && r.state === "incomplete").map((r) => r.label);
  const done = new Set([...logged.filter((s) => !s.is_warmup).map((s) => s.exercise),
    ...rows.filter((r) => r.touched && r.state === "ready" && !r.label.includes("warmup")).map((r) => r.exercise)]);
  const untouched = exercises.filter((e) => !done.has(e) && !skipped.includes(e));
  return { incomplete, untouched };
}

/** "Swapped for <name>": the skip reason that marks a swap (ADR-063). */
export const SWAP_PREFIX = "Swapped for ";
/** The substitute named by a swap's skip reason, or null for a plain skip. */
export const swapOf = (reason: string | null | undefined): string | null =>
  reason && reason.startsWith(SWAP_PREFIX) && reason.length > SWAP_PREFIX.length ? reason.slice(SWAP_PREFIX.length) : null;
