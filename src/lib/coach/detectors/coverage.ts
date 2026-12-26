/**
 * Volume and coverage, from v7 (Part 3 map, Part 4 ledger, Part 5 probes):
 * - an action with no exercise in the program (v7_coverage, non-optional) -> propose an addition
 *   that fits the split: the day that already trains that muscle, unless it would make that day
 *   more than 4 working sets longer than the other;
 * - a trained muscle that was never the limiter last week (v7 LIMITER COVERAGE);
 * - a muscle eligible for a volume probe (v7 Part 5) -> propose the probe.
 * v7 sets NO weekly set targets: MRV is found by probes. So there is no "below/above target" flag.
 */
import { T } from "./config";
import type { Detector, DetectorInput, Flag } from "./types";
import { ev, flag, nextSessionDue } from "./util";
import { activeProbes, pickProbe, probeEndKey, probeKey, scoreProbe } from "../probe";

/** What to add for each uncovered action, straight from v7 Part 3. */
const ADD: Record<string, { name: string; why: string; near: string[] }> = {
  triceps_overhead: { name: "Overhead Cable Triceps Extension", why: "v7 Triceps: two movements, one overhead and one at your side; if there's only room for one, it's the overhead one.", near: ["triceps"] },
  obliques_rotation: { name: "Cable Woodchop or Pallof Press (anything resisting trunk rotation or side-bend)", why: "v7 Obliques: a different action from the abs; a crunch doesn't cover them.", near: ["abs", "obliques"] },
  adductors_adduct: { name: "Adductor Machine", why: "v7 Adductors: machine, if you want it direct. (The Abductor Machine works the opposite action.)", near: ["adductors", "glutes", "quads"] },
  glutes_hip_ext_top: { name: "Hip thrust or glute bridge", why: "v7 Glutes: loads hip extension at the top.", near: ["glutes", "hamstrings"] },
  soleus_bent_knee: { name: "Seated Calf Raise", why: "v7 Calves: bent knee shifts the work to the soleus.", near: ["soleus", "gastrocnemius"] },
};

export function daySets(i: DetectorInput) {
  const m = new Map<string, number>();
  for (const p of i.program) m.set(p.day_name, (m.get(p.day_name) ?? 0) + p.sets);
  return m;
}

/** The day to add a movement to: where the muscle is already trained, unless that unbalances the split. */
export function placeOn(i: DetectorInput, near: string[], sets: Map<string, number>): string | null {
  const days = [...sets.keys()];
  if (!days.length) return null;
  const trained = new Set(i.muscles.filter((m) => near.includes(m.muscle)).flatMap((m) => m.movements.map((x) => x.day_name)));
  const fewest = [...days].sort((a, b) => (sets.get(a)! - sets.get(b)!))[0];
  const pick = days.find((d) => trained.has(d));
  if (!pick) return fewest;
  const after = sets.get(pick)! + T.coverage.setsPerAddedExercise;
  const others = Math.min(...days.filter((d) => d !== pick).map((d) => sets.get(d)!));
  return days.length > 1 && after - others > T.coverage.maxDayImbalanceSets ? fewest : pick;
}

function run(i: DetectorInput) {
  const flags: Flag[] = [];
  const sets = daySets(i);
  for (const c of i.coverage.filter((x) => !x.in_program && !x.optional)) {
    const add = ADD[c.action] ?? { name: `a movement for ${c.display_name}`, why: "v7 Part 3.", near: [c.muscle] };
    const day = placeOn(i, add.near, sets);
    const n = T.coverage.setsPerAddedExercise;
    const before = day ? sets.get(day)! : null;
    if (day) sets.set(day, before! + n);
    flags.push(flag(i, {
      key: `coverage:${c.action}`, detector: "coverage", area: "training", severity: "medium", confidence: "high",
      title: `Nothing in the program covers ${c.display_name.toLowerCase()} (${c.action.replace(/_/g, " ")})`,
      evidence: ev([{ label: "Exercises covering it", value: 0 }, { label: "Working sets in 28 days", value: c.working_sets_28d },
        ...(day ? [{ label: `${day} working sets`, value: `${before} → ${before! + n}` }] : [])], 0, null, i.through, "v7 sets no weekly set targets; this is a coverage gap, not a volume target."),
      action: `Add ${add.name}, ${n} sets, to ${day ?? "a training day"} (see Proposed changes).`,
      due: nextSessionDue(i, day), auto_apply: false, impact: 0.5, magnitude: 1,
      proposal: { key: `add:${c.action}`, kind: "add_exercise", size: "big", title: `Add ${add.name}: ${n} sets on ${day ?? "a training day"}`,
        detail: `${add.why}${day ? ` ${day} goes from ${before} to ${before! + n} working sets.` : ""} Accepting it doesn't change the program: add it in Settings > Training program.`,
        metric: `sets:${c.muscle}`, direction: "up", baseline: i.coverage.filter((x) => x.muscle === c.muscle).reduce((a, x) => a + x.working_sets_28d, 0) },
    }));
  }
  for (const m of i.muscles) {
    if (m.limiter_coverage_last_week === "missing") {
      flags.push(flag(i, {
        key: `limiter_coverage:${m.muscle}`, detector: "coverage", area: "training", severity: "low", confidence: m.last_week_provisional ? "low" : "medium",
        title: `${m.display_name} trained last week but was never the limiter`,
        evidence: ev([{ label: "Weekly volume last week", value: m.last_week_volume ?? 0 }], 1, null, i.through),
        action: `Make sure one ${m.display_name.toLowerCase()} movement is taken to the point where ${m.display_name.toLowerCase()} gives out (v7 Part 4); answer its limiter question in the check-in.`,
        due: "this week", auto_apply: false, impact: 0.3, magnitude: 1,
      }));
    }
  }
  // Probe autopilot (v7 Part 5, ADR-080): each running probe is scored (one per day type, ADR-091); at 4 exposures
  // its result comes to the check-in. The next pick is the best eligible muscle on a free day type (lowest sets, a
  // limiter movement, room under 120 min), never one a running probe's set counts for.
  const running = activeProbes(i.volumeChanges ?? []);
  for (const r of running) {
    const sc = scoreProbe(r, i);
    if (sc.verdict === "running") continue;
    const keep = sc.verdict === "held";
    flags.push(flag(i, {
      key: `probe_result:${r.muscle}`, detector: "coverage", area: "training", severity: "low", confidence: sc.before === null ? "low" : "medium",
      title: `${sc.name} probe done: progress ${keep ? "held" : "stopped"}`,
      evidence: ev([{ label: "Sessions with the extra set", value: `${sc.exposures} of ${sc.need}` },
        ...(sc.before !== null && sc.after !== null ? [{ label: `${r.exercise} e1RM`, value: `${sc.before} → ${sc.after} (${sc.changePct! >= 0 ? "+" : ""}${sc.changePct}%)` }] : []),
        ...(sc.stopped.length ? [{ label: "Stopped", value: sc.stopped.join(", ") }] : [])], sc.exposures, r.started_on, i.through),
      action: keep ? `Keep the extra set on ${r.exercise} (see Proposed changes).` : `Remove the extra set on ${r.exercise}: ${r.sets_before} sets is the MRV for now (see Proposed changes).`,
      due: "today", auto_apply: false, impact: 0.5, magnitude: 1,
      proposal: { key: probeEndKey(r.id), kind: "probe_end", size: "big",
        title: keep ? `Keep the probe set: ${r.exercise} stays at ${r.sets_after} sets (${sc.name} held)` : `End the probe: ${r.exercise} back to ${r.sets_before} sets (${sc.name} stopped)`,
        detail: `${sc.line} Accept does it: ${keep ? "the set stays and the probe ends as kept" : "the program goes back one set and the 6-exposure wait starts"}. Reject does the opposite.`,
        metric: `e1rm:${r.exercise}`, direction: "up", baseline: sc.after },
    }));
  }
  const { pick, noRoom } = pickProbe({ ...i, running });
  if (pick) {
    const room = pick.headroomMin === null ? "session time not known yet" : `${pick.headroomMin} min of room under 120 on ${pick.day_name}`;
    const alongside = running.length ? ` It runs alongside the ${running.map((r) => `${r.muscle.replace(/_/g, " ")} probe on ${r.day_name}`).join(" and ")} (one per day type, ADR-091).` : "";
    flags.push(flag(i, {
      key: `probe:${pick.muscle}`, detector: "coverage", area: "training", severity: "low", confidence: "medium",
      title: `${pick.name}: every movement grooved and progressing (probe-eligible)`,
      evidence: ev([{ label: "Sets last week", value: pick.weekSets }, { label: "Movement", value: `${pick.exercise} (${pick.day_name}), ${pick.setsBefore} → ${pick.setsBefore + 1} sets` },
        { label: "Room", value: room }], 1, null, i.through),
      action: `Run a volume probe: +1 working set on ${pick.exercise} for 4 ${pick.day_name} sessions (see Proposed changes).`,
      due: nextSessionDue(i, pick.day_name), auto_apply: false, impact: 0.5, magnitude: 1,
      proposal: { key: probeKey(pick), kind: "probe", size: "big", title: `Probe: ${pick.exercise} ${pick.setsBefore} → ${pick.setsBefore + 1} sets for 4 ${pick.day_name} sessions (${pick.name})`,
        detail: `${pick.name} had ${pick.weekSets} sets last week, the fewest of the muscles ready for a probe; ${room}. v7 Part 5: one muscle, one set, one movement, 4 exposures; held keeps it, stopped removes it. Accept adds the set to the program now.${alongside}`,
        metric: `e1rm:${pick.exercise}`, direction: "up", baseline: null },
    }));
  } else if (noRoom.length) {
    flags.push(flag(i, {
      key: "probe_no_room", detector: "coverage", area: "training", severity: "low", confidence: "medium",
      title: `Probe-ready but no room under 120 min: ${noRoom.join(", ")}`,
      evidence: ev([{ label: "Muscles", value: noRoom.join(", ") }], noRoom.length, null, i.through),
      action: "Free time on that day (shorter rests between isolation sets, or one fewer warm-up) before a probe can run.",
      due: "this week", auto_apply: false, impact: 0.2, magnitude: 1,
    }));
  }
  return { flags };
}

export const coverage: Detector = {
  key: "coverage", area: "training", file: "src/lib/coach/detectors/coverage.ts", run,
  doc: {
    looks: "v7_coverage (actions and which program exercises cover them), v7_muscles (weekly volume from the Part 4 ledger, limiter coverage, probe status).",
    rule: `Non-optional action with no program exercise -> propose a v7 Part 3 movement, ${T.coverage.setsPerAddedExercise} sets, on the day that already trains that muscle unless it ends up more than ${T.coverage.maxDayImbalanceSets} sets longer than the other day. Muscle trained last week but never the limiter -> flag. Probe-eligible muscle -> propose a probe: the fewest sets last week, a limiter movement in the program, on a day type with no probe running (one per day type, ADR-091; never a movement that is a probed muscle's limiter) with the most room under 120 min (none if no room). Each running probe at 4 exposures -> propose keep (no movement stalled or in recovery, the probed lift's e1RM within the tie band of the session before) or remove. v7 defines no weekly set targets, so no target flags.`,
    action: "Proposed changes (big: accept/reject).",
    source: "Training Philosophy v7 Parts 3, 4, 5 (probes, step 5), Part 8 LIMITER COVERAGE / PROBE.",
  },
};
