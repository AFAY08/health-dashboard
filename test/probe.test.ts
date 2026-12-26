import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { pickProbe, probePlan, scoreProbe, type VolumeChange } from "@/lib/coach/probe";
import { coverage } from "@/lib/coach/detectors/coverage";
import { parseSchedule } from "@/lib/coach/detectors/util";
import { setProgramSets, endProbe } from "@/lib/probe-run";
import type { DetectorInput } from "@/lib/coach/detectors/types";
import type { ProgramRow, SessionNote, SetRow } from "@/lib/coach/types";
import type { MuscleRow } from "@/lib/types";

// Probe autopilot (ADR-080): which muscle goes first, how a running probe is scored, what the check-in gets.
const program: ProgramRow[] = [
  { day_name: "Anterior", exercise: "Bench", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Cable Lateral Raise", sets: 2, order: 2, rep_min: 3, rep_max: 8 },
  { day_name: "Anterior", exercise: "Cable Crunch", sets: 3, order: 3, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "Lat Pulldown", sets: 2, order: 1, rep_min: 3, rep_max: 8 },
  { day_name: "Posterior", exercise: "Wrist Extension", sets: 1, order: 2, rep_min: 3, rep_max: 8 },
];
const muscle = (m: string, name: string, sets: number, ex: string, day: string, probe = "eligible for a probe", status: MuscleRow["movements"][number]["status"] = "progressing"): MuscleRow => ({
  muscle: m, display_name: name, week_volume: sets, week_provisional: false, last_week_volume: sets, last_week_provisional: false,
  limiter_coverage_this_week: "covered", limiter_coverage_last_week: "covered", muscle_stalled: false, probe,
  movements: [{ exercise: ex, day_name: day, status, role: "limiter" }],
});
const muscles = [
  muscle("chest", "Chest", 10, "Bench", "Anterior"),
  muscle("side_delt", "Side delt", 6, "Cable Lateral Raise", "Anterior"),
  muscle("lats", "Lats", 8, "Lat Pulldown", "Posterior"),
  muscle("abs", "Abs", 2, "Cable Crunch", "Anterior", "not eligible: every movement must be grooved and progressing"),
];
// Anterior: 101 min for 20 working sets (5.1 min a set, 19 min of room: 3 sets); Posterior 91 min for 21 (4.3, 29: 6).
const sessions = (antMin: number | null): SessionNote[] => [
  { session_id: "a1", day: "2026-12-10", day_name: "Anterior", session_note: null, duration_min: antMin },
  { session_id: "p1", day: "2026-12-11", day_name: "Posterior", session_note: null, duration_min: 91 },
];
const timeSets = [...Array.from({ length: 20 }, (_, k) => ({ session_id: "a1", is_warmup: false, set_no: k })),
  ...Array.from({ length: 21 }, (_, k) => ({ session_id: "p1", is_warmup: false, set_no: k }))] as unknown as SetRow[];

const set = (session_id: string, day: string, day_name: string, exercise: string, e1rm: number): SetRow => ({
  session_id, day, day_name, exercise, exercise_order: 1, set_no: 1, weight: 100, reps: 8, rir: 1, is_warmup: false, rest_min: null, e1rm,
});
const probe: VolumeChange = { id: "11111111-1111-1111-1111-111111111111", kind: "probe", muscle: "side_delt", day_name: "Anterior", exercise: "Cable Lateral Raise",
  started_on: "2026-12-14", sets_before: 2, sets_after: 3, status: "active", outcome: null, ended_on: null };
const during = (vals: number[]) => {
  const days = ["2026-12-14", "2026-12-17", "2026-12-21", "2026-12-24"];
  return [set("b0", "2026-12-10", "Anterior", "Cable Lateral Raise", 30), ...vals.map((v, k) => set(`d${k}`, days[k], "Anterior", "Cable Lateral Raise", v))];
};

describe("probe autopilot: the pick (ADR-080)", () => {
  it("picks the eligible muscle with the fewest sets last week, on a limiter movement that fits under 120 min", () => {
    const { pick, eligible } = pickProbe({ muscles, program, sessions: sessions(101), sets: timeSets });
    expect(eligible).toBe(3);   // abs isn't eligible
    expect(pick).toMatchObject({ muscle: "side_delt", day_name: "Anterior", exercise: "Cable Lateral Raise", setsBefore: 2, weekSets: 6, headroomMin: 19, fits: true });
  });
  it("skips a muscle whose day has no room and says so; the next one by sets goes first", () => {
    // Anterior at 118 min: 2 min of room, no set fits; lats (Posterior, 29 min) goes.
    const r = pickProbe({ muscles, program, sessions: sessions(118), sets: timeSets });
    expect(r.pick).toMatchObject({ muscle: "lats", day_name: "Posterior" });
    expect(r.noRoom).toEqual(["Chest", "Side delt"]);
  });
  it("an untimed day isn't ruled out: it ranks after the days that fit", () => {
    const r = pickProbe({ muscles: muscles.filter((m) => m.muscle !== "lats"), program, sessions: sessions(null), sets: timeSets });   // not timed (the loader nulls a clock past 120)
    expect(r.pick).toMatchObject({ muscle: "side_delt", fits: null, headroomMin: null });
  });
});

describe("probe autopilot: the score", () => {
  it("counts sessions of its day type since it started; no verdict before 4", () => {
    const s = scoreProbe(probe, { sets: during([30.5, 31]), muscles });
    expect(s).toMatchObject({ exposures: 2, verdict: "running", before: 30, after: 31 });
    expect(s.line).toMatch(/^Probe on Side delt: \+1 set of Cable Lateral Raise \(Anterior\), 2 of 4 sessions since Mon Dec 14/);
  });
  it("held: 4 sessions, nothing stalled, the lift at or above where it was", () => {
    const s = scoreProbe(probe, { sets: during([30.5, 31, 31.5, 32]), muscles });
    expect(s).toMatchObject({ exposures: 4, verdict: "held", changePct: 6.7 });
    expect(s.line).toMatch(/Keep the set/);
  });
  it("within the 1% tie band still counts as held", () => {
    expect(scoreProbe(probe, { sets: during([30, 30, 29.8, 29.8]), muscles }).verdict).toBe("held");
  });
  it("stopped: the lift fell past the tie band, or a movement for the muscle stalled", () => {
    expect(scoreProbe(probe, { sets: during([30, 29.5, 29, 29]), muscles }).verdict).toBe("stopped");
    const stalled = muscles.map((m) => (m.muscle === "side_delt" ? { ...m, movements: [{ ...m.movements[0], status: "stalled" as const }] } : m));
    const s = scoreProbe(probe, { sets: during([31, 32, 33, 34]), muscles: stalled });
    expect(s.verdict).toBe("stopped");
    expect(s.line).toMatch(/Remove the set: 2 sets is Side delt's MRV for now/);
  });
  it("other day types and warm-ups don't count as exposures", () => {
    const sets = [...during([31, 32]), set("x", "2026-12-15", "Posterior", "Cable Lateral Raise", 40), { ...set("w", "2026-12-18", "Anterior", "Cable Lateral Raise", 50), is_warmup: true }];
    expect(scoreProbe(probe, { sets, muscles }).exposures).toBe(2);
  });
});

describe("probe autopilot: what the check-in and the coach get", () => {
  const input = (over: Partial<DetectorInput>): DetectorInput => ({
    through: "2026-12-24", today: "2026-12-25", dayOne: "2026-11-27", program, coverage: [], muscles, sets: timeSets, sessions: sessions(101),
    schedule: parseSchedule("Anterior Mon + Thu, Posterior Tue + Fri", ["Anterior", "Posterior"]), plan: { day_name: "Anterior" },
    ...over,
  } as unknown as DetectorInput);
  it("no probe running: a probe proposal for the pick, keyed to start it", () => {
    const f = coverage.run(input({ volumeChanges: [] })).flags.find((x) => x.key === "probe:side_delt")!;
    expect(f.proposal).toMatchObject({ key: "probe:side_delt|Anterior|Cable Lateral Raise", kind: "probe", size: "big" });
    expect(f.proposal!.title).toBe("Probe: Cable Lateral Raise 2 → 3 sets for 4 Anterior sessions (Side delt)");
  });
  it("a probe at 4 sessions: its result as a keep / remove proposal; no new probe on its day type", () => {
    const anteriorOnly = muscles.filter((m) => m.muscle !== "lats");
    const flags = coverage.run(input({ volumeChanges: [probe], muscles: anteriorOnly, sets: [...timeSets, ...during([30.5, 31, 31.5, 32])] })).flags;
    const f = flags.find((x) => x.key === "probe_result:side_delt")!;
    expect(f.proposal).toMatchObject({ key: `probe_end:${probe.id}`, kind: "probe_end" });
    expect(f.proposal!.title).toMatch(/^Keep the probe set: Cable Lateral Raise stays at 3 sets/);
    expect(flags.some((x) => x.key.startsWith("probe:"))).toBe(false);   // chest is eligible, but Anterior is taken
  });
  it("a probe still running on its day type: nothing to decide there", () => {
    const flags = coverage.run(input({ volumeChanges: [probe], muscles: muscles.filter((m) => m.muscle !== "lats"), sets: [...timeSets, ...during([31])] })).flags;
    expect(flags.some((x) => x.key.startsWith("probe"))).toBe(false);
  });
  it("one per day type (ADR-091): with Anterior running, the Posterior pick is proposed alongside", () => {
    const flags = coverage.run(input({ volumeChanges: [probe], sets: [...timeSets, ...during([31])] })).flags;
    const f = flags.find((x) => x.key === "probe:lats")!;
    expect(f.proposal).toMatchObject({ key: "probe:lats|Posterior|Lat Pulldown", kind: "probe" });
    expect(f.proposal!.detail).toMatch(/runs alongside the side delt probe on Anterior \(one per day type, ADR-091\)/);
    expect(flags.some((x) => x.key === "probe:chest")).toBe(false);
  });
  it("two running, one per day type: each is scored, and no third is picked", () => {
    const lats: VolumeChange = { ...probe, id: "22222222-2222-2222-2222-222222222222", muscle: "lats", day_name: "Posterior", exercise: "Lat Pulldown" };
    const plan = probePlan({ volumeChanges: [probe, lats], muscles, program, sessions: sessions(101), sets: [...timeSets, ...during([31])], queue: [] });
    expect(plan.running.map((r) => r.muscle)).toEqual(["side_delt", "lats"]);
    expect(plan.next).toBeNull();
    expect(plan.line).toMatch(/^Probe on Side delt: .+ Probe on Lats: /);
  });
  it("never picks a movement that is a running probe's limiter movement, on any day type", () => {
    // Lats' only movement is Lat Pulldown; a running probe credited on Lat Pulldown (here: biceps) blocks it.
    const biceps: VolumeChange = { ...probe, id: "33333333-3333-3333-3333-333333333333", muscle: "biceps", day_name: "Anterior", exercise: "Cable Lateral Raise" };
    const withBiceps = [...muscles, muscle("biceps", "Biceps", 4, "Lat Pulldown", "Posterior", "probe active: 1 of 4 exposures on Cable Lateral Raise")];
    expect(pickProbe({ muscles: withBiceps, program, sessions: sessions(101), sets: timeSets, running: [biceps] }).pick).toBeNull();
  });
  it("probePlan: the next pick, or when the first window opens", () => {
    const plan = probePlan({ volumeChanges: [], muscles, program, sessions: sessions(101), sets: timeSets, queue: [] });
    expect(plan.next?.muscle).toBe("side_delt");
    expect(plan.line).toMatch(/^Next probe: Side delt, Cable Lateral Raise 2 → 3 sets on Anterior \(6 sets last week, 19 min of room\)/);
    const waiting = probePlan({ volumeChanges: [], muscles: muscles.map((m) => ({ ...m, probe: "not eligible: every movement must be grooved and progressing" })),
      program, sessions: sessions(101), sets: timeSets, queue: [{ name: "Side delt", eligibleFrom: "2026-12-14", now: false, blockedBy: null }] });
    expect(waiting.line).toBe("No probe yet: the first window opens after Mon Dec 14 (Side delt first by sets).");
  });
});

// A fake owner client: records writes, serves one program version and the volume_changes rows.
function fakeDb(opts: { running?: boolean; loggedToday?: boolean; insertError?: string; probeRow?: Record<string, unknown> } = {}) {
  const calls: { op: string; table?: string; args?: unknown }[] = [];
  const payload = { days: [
    { day: "Anterior", exercises: [{ name: "Bench", order: 1, sets: 2, unilateral: false, warmups: 1, setup: "flat" }, { name: "Cable Lateral Raise", order: 2, sets: 2, unilateral: true, warmups: 0 }] },
    { day: "Posterior", exercises: [{ name: "Lat Pulldown", order: 1, sets: 2, unilateral: false, warmups: 0 }] },
  ] };
  const q = (table: string) => {
    const b: Record<string, unknown> = {};
    let op = "select";
    const result = () => {
      if (table === "program_versions") return { data: { payload }, error: null };
      if (table === "workout_sessions") return { data: opts.loggedToday ? [{ session_id: "s" }] : [], error: null };
      if (table === "volume_changes" && op === "select") return { data: opts.running ? [{ id: "x", muscle: "lats" }] : [], error: null };
      if (table === "volume_changes" && op === "insert") return { data: null, error: opts.insertError ? { message: opts.insertError } : null };
      if (table === "volume_changes" && op === "update") return { data: opts.probeRow ?? null, error: null };
      return { data: null, error: null };
    };
    for (const m of ["select", "eq", "order", "limit", "maybeSingle"]) b[m] = () => b;
    b.insert = (args: unknown) => { op = "insert"; calls.push({ op, table, args }); return Promise.resolve(result()); };
    b.update = (args: unknown) => { op = "update"; calls.push({ op, table, args }); return b; };
    b.then = (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res);
    return b;
  };
  const db = { from: q, rpc: (fn: string, args: { p_days: { day: string; exercises: { name: string; sets: number }[] }[] }) => {
    calls.push({ op: "rpc", table: fn, args });
    // The save becomes the current version, like program_save.
    for (const d of args.p_days) for (const e of d.exercises) {
      const cur = payload.days.find((x) => x.day === d.day)?.exercises.find((x) => x.name === e.name);
      if (cur) cur.sets = e.sets;
    }
    return Promise.resolve({ error: null });
  } };
  return { db: db as never, calls, payload };
}

describe("probe autopilot: starting and ending one for real", () => {
  it("setProgramSets saves a new version with only that exercise's sets changed, editor shape", async () => {
    const { db, calls } = fakeDb();
    expect(await setProgramSets(db, "Anterior", "Cable Lateral Raise", 3)).toBe(2);
    const save = calls.find((c) => c.op === "rpc")!;
    expect(save.table).toBe("program_save");
    expect(save.args).toEqual({ p_setup_changes: [], p_days: [
      { day: "Anterior", exercises: [{ name: "Bench", sets: 2, warmups: 1, unilateral: false, setup: "flat" }, { name: "Cable Lateral Raise", sets: 3, warmups: 0, unilateral: true, setup: "" }] },
      { day: "Posterior", exercises: [{ name: "Lat Pulldown", sets: 2, warmups: 0, unilateral: false, setup: "" }] },
    ] });
  });
  it("endProbe removed: logs the MRV cut and takes the set off only if the program still has the probe's count", async () => {
    const row = { id: probe.id, kind: "probe", muscle: "side_delt", day_name: "Anterior", exercise: "Cable Lateral Raise", sets_before: 1, sets_after: 2 };
    const f = fakeDb({ probeRow: row });
    await endProbe(f.db, probe.id, "removed", null);
    expect(f.calls.find((c) => c.op === "insert")!.args).toMatchObject({ kind: "mrv_cut", sets_before: 2, sets_after: 1 });
    expect(f.calls.filter((c) => c.op === "rpc")).toHaveLength(1);   // program had 2 = sets_after: back to 1
    const changed = fakeDb({ probeRow: { ...row, sets_after: 3, sets_before: 2 } });   // the owner already moved it to 2
    await endProbe(changed.db, probe.id, "removed", null);
    expect(changed.calls.filter((c) => c.op === "rpc")).toHaveLength(0);
    const kept = fakeDb({ probeRow: row });
    await endProbe(kept.db, probe.id, "kept", null);
    expect(kept.calls.some((c) => c.op === "insert" || c.op === "rpc")).toBe(false);
  });
  it("ending one that already ended says so", async () => {
    await expect(endProbe(fakeDb().db, probe.id, "kept", null)).rejects.toThrow(/already ended/);
  });
});

describe("probe proposals are replaced, never stacked", () => {
  it("an open probe proposal that is no longer today's pick expires at once; other proposals wait 14 days", async () => {
    const { recordRun } = await import("@/lib/coach/detectors/record");
    const updates: string[] = [];
    const chain = (res: unknown = { data: [], error: null }) => {
      const c: Record<string, unknown> = {};
      for (const m of ["select", "in", "limit", "is"]) c[m] = () => c;
      c.eq = (col: string, v: string) => { if (col === "id") updates.push(v); return c; };
      c.then = (r: (x: unknown) => unknown) => Promise.resolve(res).then(r);
      return c;
    };
    const db = { from: () => ({ insert: () => chain(), update: () => chain(), select: () => chain() }) };
    const d = { through: "2026-12-15", today: "2026-12-16", all: [], flags: [], reminders: [], autoApplied: [], proposals: [], evaluations: [],
      openProposals: [{ id: "old-probe", key: "probe:adductors|Anterior|Abductor Machine", kind: "probe", created_on: "2026-12-15" },
        { id: "other", key: "add_exercise:x", kind: "add_exercise", created_on: "2026-12-15" }] };
    const errors = await recordRun(db as never, "a1", d as never);
    expect(errors).toEqual([]);
    expect(updates).toEqual(["old-probe"]);
  });
});

