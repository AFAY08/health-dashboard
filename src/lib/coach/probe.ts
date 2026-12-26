/**
 * Probe autopilot (v7 Part 5; ADR-080). Pure.
 * - One probe per day type at once (ADR-091, a v7 amendment the owner approved 2026-12-13): a probe's verdict
 *   reads its own day type's sessions, so two on different day types don't share a test, and a movement whose
 *   extra set would also count for a probed muscle is never picked (it would muddy that probe's score).
 * - `pickProbe`: of the muscles SQL says are eligible (every movement grooved and progressing, no running probe
 *   whose set counts for it, past any MRV wait), the one to probe next: lowest weekly sets first, on a limiter
 *   movement in the program, on a day type with no probe running and the most room under the 120-minute max. A
 *   probe that doesn't fit isn't proposed.
 * - `scoreProbe`: a running probe's exposures (sessions of its day type since it started with the movement
 *   logged, the same count as SQL) and, at 4, the verdict: held (no movement for the muscle stalled or in
 *   recovery, and the probed lift's best e1RM in the last exposure within `T.progress.tiePct` of the session
 *   before the probe, or above) -> keep the set; else stopped -> remove it (v7: the volume before is the MRV for now).
 * The lifter decides both in Today's check-in; accepting starts or ends the probe for real.
 */
import { timeBudget, type TimeBudget } from "./audit";
import { T } from "./detectors/config";
import type { ProgramRow, SessionNote, SetRow } from "./types";
import type { MuscleRow } from "@/lib/types";
import { fmtD, r1 } from "./detectors/util";

export interface VolumeChange {
  id: string; kind: "probe" | "mrv_cut"; muscle: string; day_name: string; exercise: string; started_on: string;
  sets_before: number; sets_after: number; status: "active" | "kept" | "removed" | "done"; outcome: string | null; ended_on: string | null;
}

export interface ProbePick {
  muscle: string; name: string; day_name: string; exercise: string; setsBefore: number; weekSets: number;
  headroomMin: number | null; fits: boolean | null;
}

export interface ProbeScore {
  id: string; muscle: string; name: string; day_name: string; exercise: string; started_on: string;
  exposures: number; need: number; before: number | null; after: number | null; changePct: number | null;
  stopped: string[]; verdict: "running" | "held" | "stopped"; line: string;
}

/** Proposal keys: `probe:<muscle>|<day type>|<exercise>` starts one; `probe_end:<volume_changes id>` ends one. */
export const probeKey = (p: Pick<ProbePick, "muscle" | "day_name" | "exercise">) => `probe:${p.muscle}|${p.day_name}|${p.exercise}`;
export const probeEndKey = (id: string) => `probe_end:${id}`;

export function pickProbe(i: { muscles: MuscleRow[]; program: ProgramRow[]; sessions: SessionNote[]; sets: SetRow[]; running?: VolumeChange[] }): { pick: ProbePick | null; eligible: number; noRoom: string[] } {
  const time = new Map<string, TimeBudget>(timeBudget(i).byDayType.map((t) => [t.day_name, t]));
  const inProgram = (day: string, ex: string) => i.program.find((p) => p.day_name === day && p.exercise === ex);
  // ADR-091: a day type with a probe running is taken, and so is any limiter movement of a probed muscle.
  const running = i.running ?? [];
  const busyDay = new Set(running.map((r) => r.day_name));
  const probedEx = new Set(running.flatMap((r) => (i.muscles.find((m) => m.muscle === r.muscle)?.movements ?? []).map((mv) => mv.exercise)));
  const cands: ProbePick[] = [];
  const noRoom: string[] = [];
  const eligible = i.muscles.filter((m) => m.probe === "eligible for a probe");
  for (const m of eligible) {
    const options = m.movements
      .map((mv) => ({ mv, prog: inProgram(mv.day_name, mv.exercise), t: time.get(mv.day_name) }))
      .filter((o) => o.prog && !busyDay.has(o.mv.day_name) && !probedEx.has(o.mv.exercise))
      .map((o) => ({ ...o, fits: o.t?.setsThatFit === null || o.t?.setsThatFit === undefined ? null : o.t.setsThatFit >= 1 }))
      .sort((a, b) => rankFit(a.fits) - rankFit(b.fits) || (a.mv.role === "limiter" ? 0 : 1) - (b.mv.role === "limiter" ? 0 : 1)
        || (b.t?.headroomMin ?? -1) - (a.t?.headroomMin ?? -1));
    const best = options[0];
    if (!best) continue;
    if (best.fits === false) { noRoom.push(m.display_name); continue; }
    cands.push({ muscle: m.muscle, name: m.display_name, day_name: best.mv.day_name, exercise: best.mv.exercise, setsBefore: best.prog!.sets,
      weekSets: Number(m.last_week_volume ?? 0), headroomMin: best.t?.headroomMin ?? null, fits: best.fits });
  }
  cands.sort((a, b) => rankFit(a.fits) - rankFit(b.fits) || a.weekSets - b.weekSets || a.name.localeCompare(b.name));
  return { pick: cands[0] ?? null, eligible: eligible.length, noRoom };
}
const rankFit = (f: boolean | null) => (f === true ? 0 : f === null ? 1 : 2);

/** The best working-set e1RM of `exercise` per session, oldest first. */
function e1rmBySession(sets: SetRow[], exercise: string, pred: (s: SetRow) => boolean) {
  const by = new Map<string, { day: string; at: string; e1rm: number }>();
  for (const s of sets) {
    if (s.exercise !== exercise || s.is_warmup || !pred(s)) continue;
    const k = s.session_id, cur = by.get(k);
    const at = s.session_started ?? s.day;
    if (!cur || s.e1rm > cur.e1rm) by.set(k, { day: s.day, at, e1rm: s.e1rm });
  }
  return [...by.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

export function scoreProbe(p: VolumeChange, i: { sets: SetRow[]; muscles: MuscleRow[] }): ProbeScore {
  const need = 4;
  const during = e1rmBySession(i.sets, p.exercise, (s) => s.day_name === p.day_name && s.day >= p.started_on);
  const beforeS = e1rmBySession(i.sets, p.exercise, (s) => s.day < p.started_on);
  const before = beforeS.length ? beforeS[beforeS.length - 1].e1rm : null;
  const after = during.length ? during[during.length - 1].e1rm : null;
  const changePct = before && after ? r1(((after - before) / before) * 100) : null;
  const m = i.muscles.find((x) => x.muscle === p.muscle);
  const stopped = (m?.movements ?? []).filter((x) => x.status === "stalled" || x.status === "recovery").map((x) => `${x.exercise} (${x.status})`);
  const n = during.length;
  const name = m?.display_name ?? p.muscle;
  const verdict: ProbeScore["verdict"] = n < need ? "running"
    : stopped.length || (changePct !== null && changePct < -T.progress.tiePct) ? "stopped" : "held";
  const move = before !== null && after !== null ? `${p.exercise} e1RM ${r1(before)} → ${r1(after)} (${changePct! >= 0 ? "+" : ""}${changePct}%)` : `${p.exercise}: no pre-probe session to compare`;
  const line = verdict === "running"
    ? `Probe on ${name}: +1 set of ${p.exercise} (${p.day_name}), ${n} of ${need} sessions since ${fmtD(p.started_on)}${after !== null ? `; ${move} so far` : ""}.`
    : verdict === "held"
      ? `Probe on ${name} done (${n} of ${need}): progress held, ${move}${stopped.length ? "" : ", no movement stalled"}. Keep the set: it's the new baseline (v7 Part 5).`
      : `Probe on ${name} done (${n} of ${need}): progress stopped, ${stopped.length ? stopped.join(", ") : move}. Remove the set: ${p.sets_before} sets is ${name}'s MRV for now (v7 Part 5).`;
  return { id: p.id, muscle: p.muscle, name, day_name: p.day_name, exercise: p.exercise, started_on: p.started_on, exposures: n, need,
    before: before === null ? null : r1(before), after: after === null ? null : r1(after), changePct, stopped, verdict, line };
}

/** The running probes: at most one per day type (ADR-091). */
export const activeProbes = (rows: VolumeChange[]) => rows.filter((r) => r.kind === "probe" && r.status === "active");

export interface ProbePlan {
  /** One per day type at most (ADR-091). */
  running: ProbeScore[];
  next: ProbePick | null;
  /** When no muscle is eligible yet: the first window from the audit's probe queue. */
  opens: { name: string; from: string | null } | null;
  noRoom: string[];
  last: { muscle: string; exercise: string; status: string; ended_on: string | null } | null;
  line: string;
}

export function probePlan(i: { volumeChanges: VolumeChange[]; muscles: MuscleRow[]; program: ProgramRow[]; sessions: SessionNote[]; sets: SetRow[];
  queue: { name: string; eligibleFrom: string | null; now: boolean; blockedBy: string | null }[] }): ProbePlan {
  const act = activeProbes(i.volumeChanges);
  const lastRow = i.volumeChanges.find((r) => r.kind === "probe" && r.status !== "active") ?? null;
  const last = lastRow ? { muscle: lastRow.muscle, exercise: lastRow.exercise, status: lastRow.status, ended_on: lastRow.ended_on } : null;
  const running = act.map((a) => scoreProbe(a, i));
  // A day type is free while another runs (ADR-091): the next pick is looked for either way.
  const { pick, noRoom } = pickProbe({ ...i, running: act });
  const first = i.queue.find((q) => !q.blockedBy && q.eligibleFrom) ?? null;
  const opens = pick || running.length ? null : first ? { name: first.name, from: first.eligibleFrom } : null;
  const tail = pick
    ? `Next probe: ${pick.name}, ${pick.exercise} ${pick.setsBefore} → ${pick.setsBefore + 1} sets on ${pick.day_name} (${pick.weekSets} sets last week${pick.headroomMin !== null ? `, ${pick.headroomMin} min of room` : ""}). Accept it in the check-in.`
    : noRoom.length ? `Probe-ready but no room under 120 min: ${noRoom.join(", ")}.`
    : running.length ? null
    : opens ? `No probe yet: the first window opens after ${opens.from ? fmtD(opens.from) : "the lifts groove"} (${opens.name} first by sets).`
    : "No probe yet: no muscle has every movement grooved and progressing.";
  const line = [...running.map((r) => r.line), tail].filter(Boolean).join(" ");
  return { running, next: pick, opens, noRoom, last, line };
}
