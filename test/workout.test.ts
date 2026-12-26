import { describe, expect, it } from "vitest";
import type { LoggedSet, ProgramExercise, ProgramPayload } from "@/lib/types";
import { type HistorySet, dayTypes, lastTimes, tryNext, parseDropped, setOutcome, tryDelta, tryResult, programDay, rowState, sessionSets, setRows, submitCheck } from "@/lib/workout";

const set = (p: Partial<LoggedSet> & Pick<LoggedSet, "exercise" | "set_no">): LoggedSet =>
  ({ is_warmup: false, weight: 100, reps: 5, rir: 1, rest_min: null, note: null, ...p });
const hist = (session_id: string, day: string, day_name: string, p: Partial<LoggedSet> & Pick<LoggedSet, "exercise" | "set_no">): HistorySet =>
  ({ session_id, day, day_name, ...set(p) });

const program: ProgramPayload = {
  schema_version: 2, type: "program", program_version: "v1", applied_at: "2026-11-01T06:00:00-05:00",
  days: [
    { day: "Anterior", exercises: [
      { name: "Squat", order: 2, sets: 2, unilateral: false },
      { name: "Bench", order: 1, sets: 3, unilateral: false, warmups: 1, rep_min: 3, rep_max: 8 },
    ] },
    { day: "Posterior", exercises: [{ name: "Row", order: 1, sets: 2, unilateral: false }] },
  ],
};

describe("programDay", () => {
  it("lists a day's exercises in program order", () => {
    expect(programDay(program, "Anterior").map((e) => e.name)).toEqual(["Bench", "Squat"]);
    expect(dayTypes(program)).toEqual(["Anterior", "Posterior"]);
  });
  it("is empty for an unknown day or no program", () => {
    expect(programDay(program, "Legs")).toEqual([]);
    expect(programDay(null, "Anterior")).toEqual([]);
  });
});

describe("lastTimes", () => {
  const rows = [
    hist("a", "2026-11-20", "Anterior", { exercise: "Bench", set_no: 1, weight: 190 }),
    hist("a", "2026-11-20", "Anterior", { exercise: "Bench", set_no: 2, weight: 185 }),
    hist("a", "2026-11-20", "Anterior", { exercise: "Bench", set_no: 1, is_warmup: true, weight: 135, rir: null }),
    hist("b", "2026-11-24", "Posterior", { exercise: "Bench", set_no: 1, weight: 150 }),
    hist("c", "2026-11-16", "Anterior", { exercise: "Bench", set_no: 1, weight: 180 }),
    hist("b", "2026-11-24", "Posterior", { exercise: "Row", set_no: 1, weight: 170 }),
  ];
  it("prefers the latest session of the same day type", () => {
    const last = lastTimes(rows, "Anterior").get("Bench")!;
    expect(last.day).toBe("2026-11-20");
    expect(last.sets.map((s) => `${s.is_warmup ? "W" : ""}${s.set_no}:${s.weight}`)).toEqual(["W1:135", "1:190", "2:185"]);
  });
  it("falls back to another day type", () => {
    expect(lastTimes(rows, "Legs").get("Bench")!.day).toBe("2026-11-24");
    expect(lastTimes(rows, "Anterior").get("Row")!.sets[0].weight).toBe(170);
  });
  it("has nothing for an exercise never done", () => {
    expect(lastTimes(rows, "Anterior").get("Squat")).toBeUndefined();
  });
});

describe("setRows", () => {
  const bench = programDay(program, "Anterior")[0] as ProgramExercise;
  const last = { day: "2026-11-20", session_id: "s0", sets: [
    set({ exercise: "Bench", set_no: 1, is_warmup: true, weight: 135, reps: 8, rir: null }),
    set({ exercise: "Bench", set_no: 1, weight: 190, reps: 5, rest_min: 3 }),
    set({ exercise: "Bench", set_no: 2, weight: 185, reps: 4, rest_min: 3.5 }),
  ] };
  it("working sets only, each prefilled with last time's weight and reps, never RIR or rest (ADR-098)", () => {
    const rows = setRows(bench, [], last);
    expect(rows.map((r) => r.key)).toEqual(["Bench|S|1", "Bench|S|2", "Bench|S|3"]);
    expect(rows[0].prefill).toEqual({ weight: 190, reps: 5, rest_min: null });
    expect(rows[1].prefill).toEqual({ weight: 185, reps: 4, rest_min: null });
    // Set 3 wasn't done last time: it starts from the last working set done.
    expect(rows[2].prefill).toEqual({ weight: 185, reps: 4, rest_min: null });
    expect(rows.every((r) => !r.warmup && !("rir" in r.prefill))).toBe(true);
  });
  it("shows saved sets and keeps extra sets beyond the program; a saved warmup gets no row", () => {
    const logged = [set({ exercise: "Bench", set_no: 4, weight: 175 }), set({ exercise: "Squat", set_no: 1 }),
      set({ exercise: "Bench", set_no: 1, is_warmup: true, rir: null })];
    const rows = setRows(bench, logged, null);
    expect(rows.map((r) => r.set_no)).toEqual([1, 2, 3, 4]);
    expect(rows.at(-1)!.saved?.weight).toBe(175);
    expect(rows[0].saved).toBeNull();
    expect(rows[0].prefill).toEqual({ weight: null, reps: null, rest_min: null });
  });
});

describe("auto-save and submit", () => {
  it("a working set is ready with weight, reps and RIR; a warmup with weight and reps", () => {
    expect(rowState({ weight: "", reps: "", rir: "" }, false)).toBe("empty");
    expect(rowState({ weight: "185", reps: "5", rir: "" }, false)).toBe("incomplete");
    expect(rowState({ weight: "185", reps: "5", rir: "0" }, false)).toBe("ready");
    expect(rowState({ weight: "135", reps: "8", rir: "" }, true)).toBe("ready");
    expect(rowState({ weight: "135", reps: "", rir: "" }, true)).toBe("incomplete");
    expect(rowState({ weight: "abc", reps: "5", rir: "1" }, false)).toBe("incomplete");
  });
  it("submit names half-typed rows and exercises with nothing logged or skipped", () => {
    const rows = [
      { exercise: "Bench", label: "Bench set 2", state: "incomplete" as const, touched: true },
      { exercise: "Squat", label: "Squat set 1", state: "ready" as const, touched: true },
      { exercise: "Fly", label: "Fly set 1", state: "incomplete" as const, touched: false },
      { exercise: "Curl", label: "Curl warmup 1", state: "ready" as const, touched: true },
    ];
    const r = submitCheck(["Bench", "Squat", "Fly", "Curl", "Row"], rows, [{ exercise: "Bench", is_warmup: false }], ["Row"]);
    expect(r.incomplete).toEqual(["Bench set 2"]);
    expect(r.untouched).toEqual(["Fly", "Curl"]);
  });
});

describe("Try numbers (ADR-024)", () => {
  const last = new Map([
    ["Bench", { day: "2026-11-27", session_id: "s1", sets: [] }],
    ["Row", { day: "2026-11-27", session_id: "s1", sets: [] }],
  ]);
  const item = (over: Record<string, unknown> = {}) => ({ exercise: "Bench", day_name: "Anterior", basis_session_id: "s1", basis_day: "2026-11-27",
    sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }], engine: [], source: "engine", reason: null, ...over });
  it("shows the newest suggestion built from the session Last shows, for the same day type", () => {
    const outputs = [
      { lift_suggestions: { items: [item({ reason: "Held: 5 h sleep", sets: [{ weight: 180, reps: 6 }] })] } },
      { lift_suggestions: { items: [item(), item({ exercise: "Row", sets: [{ weight: 170, reps: 7 }] })] } },
    ];
    const t = tryNext(outputs, "Anterior", last);
    expect(t.get("Bench")).toEqual({ sets: [{ weight: 180, reps: 6 }], reason: "Held: 5 h sleep" });
    expect(t.get("Row")).toEqual({ sets: [{ weight: 170, reps: 7 }], reason: null });
  });
  it("hides stale, other-day and malformed suggestions", () => {
    expect(tryNext([{ lift_suggestions: { items: [item({ basis_session_id: "s0" })] } }], "Anterior", last).size).toBe(0);
    expect(tryNext([{ lift_suggestions: { items: [item({ day_name: "Legs" })] } }], "Anterior", last).size).toBe(0);
    expect(tryNext([{ lift_suggestions: { items: [item({ sets: [{ weight: "185", reps: 6 }] })] } }], "Anterior", last).size).toBe(0);
    expect(tryNext([null, { summary: "s" }, { lift_suggestions: { items: "x" } }], "Anterior", last).size).toBe(0);
    expect(tryNext([{ lift_suggestions: { items: [item({ exercise: "Squat" })] } }], "Anterior", last).size).toBe(0);
  });
});

describe("Try numbers in the logger (ADR-029)", () => {
  const t = { sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }, { weight: 185, reps: 4 }], reason: null };
  it("a set meets its Try at the Try weight with the reps, or at another weight with the e1RM", () => {
    expect(setOutcome({ weight: 185, reps: 6 }, { weight: 185, reps: 6 })).toEqual({ met: true, off: null, short: 0, cap: false });
    expect(setOutcome({ weight: 185, reps: 6 }, { weight: 185, reps: 5 })).toEqual({ met: false, off: null, short: 1, cap: false });
    expect(setOutcome({ weight: 47.5, reps: 8 }, { weight: 50, reps: 4 })).toMatchObject({ met: false, off: "heavier" });
    expect(setOutcome({ weight: 135, reps: 7 }, { weight: 140, reps: 7 })).toMatchObject({ met: true, off: "heavier" });
  });
  it("counts the sets logged so far against the Try", () => {
    const logged = [set({ exercise: "Bench", set_no: 1, weight: 185, reps: 6 }), set({ exercise: "Bench", set_no: 2, weight: 185, reps: 3 }),
      set({ exercise: "Bench", set_no: 1, is_warmup: true, weight: 135, reps: 8 })];
    const r = tryResult(t, logged, "Bench");
    expect(r).toMatchObject({ done: 2, met: 1 });
    expect(r.per[1]).toMatchObject({ short: 1 });
    expect(r.per[2]).toBeNull();
  });
  it("says what the Try asks beyond last time", () => {
    const last = [{ weight: 185, reps: 5 }, { weight: 185, reps: 3 }];
    expect(tryDelta({ sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }], reason: null }, last)).toBe("+2 reps");
    expect(tryDelta({ sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 3 }], reason: null }, last)).toBe("+1 rep");
    expect(tryDelta({ sets: [{ weight: 190, reps: 5 }], reason: null }, last)).toBe("+5 lb");
    expect(tryDelta({ sets: [{ weight: 182.5, reps: 5 }], reason: null }, last)).toBe("−2.5 lb");
    expect(tryDelta({ sets: last, reason: null }, last)).toBe("same as last");
    expect(tryDelta({ sets: last, reason: null }, [])).toBeNull();
  });
});

// Sets not done (ADR-097): the session's sets are the program's less those taken off, never under what was saved.
describe("sets not done this session", () => {
  it("takes unfinished sets off this session only", () => {
    expect(sessionSets(3, undefined, 2)).toBe(3);
    expect(sessionSets(3, 1, 2)).toBe(2);
    expect(sessionSets(2, 1, 1)).toBe(1);
  });
  it("never shows fewer rows than the sets saved", () => {
    // Taken off, then done after all (an extra set saved): the saved sets win.
    expect(sessionSets(3, 1, 3)).toBe(3);
    expect(sessionSets(2, 5, 1)).toBe(1);
    expect(sessionSets(2, -1, 0)).toBe(2);
  });
  it("the logger shows the session's rows; the program keeps its count", () => {
    const ex: ProgramExercise = { name: "Low to High Cable Fly", order: 2, sets: 3, unilateral: true, rep_min: 3, rep_max: 8 };
    const logged = [set({ exercise: ex.name, set_no: 1 }), set({ exercise: ex.name, set_no: 2 })];
    const rows = setRows({ ...ex, sets: sessionSets(ex.sets, 1, 2) }, logged, null);
    expect(rows.map((r) => r.set_no)).toEqual([1, 2]);
    expect(rows.every((r) => r.saved)).toBe(true);
    expect(ex.sets).toBe(3);
  });
  it("reads the stored column defensively", () => {
    expect(parseDropped({ "Low to High Cable Fly": 1, Bench: 0, Squat: "2", Abductor: 1.5 })).toEqual({ "Low to High Cable Fly": 1 });
    expect(parseDropped(null)).toEqual({});
    expect(parseDropped([1])).toEqual({});
    expect(parseDropped(undefined)).toEqual({});
  });
});
