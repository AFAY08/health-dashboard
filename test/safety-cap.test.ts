/** A 0-RIR safety call is scored on each capped lift's next session and then gives way (ADR-071). Synthetic data. */
import { describe, expect, it } from "vitest";
import { callView, callWrites, capCheckOn, makeCall, type CallRow } from "@/lib/coach/call";
import { judge, judgeCapCall } from "@/lib/coach/detectors/evaluate";
import type { DetectorInput, Flag } from "@/lib/coach/detectors/types";

const set = (exercise: string, day: string, set_no: number, weight: number, reps: number, rir: number | null) =>
  ({ session_id: `${exercise}-${day}`, day, day_name: exercise === "SLDL" ? "Posterior" : "Anterior", exercise, set_no, weight, reps, rir, is_warmup: false });
const lifts = new Map([["Barbell Squat", { last: { day_name: "Anterior" } }], ["SLDL", { last: { day_name: "Posterior" } }]]);
// Mon/Thu Anterior, Tue/Fri Posterior .
const schedule = new Map([[1, "Anterior"], [4, "Anterior"], [2, "Posterior"], [5, "Posterior"]]);
const input = (sets: ReturnType<typeof set>[], through: string, today = through) =>
  ({ sets, lifts, schedule, through, today, flags: [], metrics: {}, nights: [] }) as unknown as DetectorInput;
const call = { day: "2026-12-11", key: "safety:0rir:Barbell Squat", kind: "safety", metric: null, direction: null, baseline: null, check_on: "2026-12-25" };
const dec10 = [set("Barbell Squat", "2026-12-10", 1, 205, 6, 0.5), set("Barbell Squat", "2026-12-10", 2, 205, 4, 0)];
const sldl11 = [set("SLDL", "2026-12-11", 1, 245, 6, 1), set("SLDL", "2026-12-11", 2, 245, 4, 1)];

describe("a cap call is scored on the capped lifts' next sessions (ADR-071)", () => {
  it("two capped lifts: SLDL Dec 11 kept the cap, Squat still to come on Mon Dec 14", () => {
    const j = judgeCapCall(input([...dec10, ...sldl11], "2026-12-11"), call);
    expect(j.result).toBe("too_early");
    expect(j.note).toBe("Waiting on Barbell Squat's next session; kept 1 RIR so far: SLDL 2026-12-11 245 × 6/4 @1/1.");
    expect(capCheckOn(input([...dec10, ...sldl11], "2026-12-11", "2026-12-12"), call.day)).toBe("2026-12-15");
  });
  it("worked once Squat keeps 1 RIR too, long before the stored Dec 25", () => {
    const sq14 = [set("Barbell Squat", "2026-12-14", 1, 205, 5, 1), set("Barbell Squat", "2026-12-14", 2, 205, 3, 1.5)];
    const j = judge(input([...dec10, ...sldl11, ...sq14], "2026-12-14"), call);
    expect(j.result).toBe("worked");
    expect(j.note).toMatch(/^Kept 1 RIR: Barbell Squat 2026-12-14 205 × 5\/3 @1\/1.5; SLDL/);
  });
  it("didn't work as soon as one capped lift goes under 1 RIR (0.5 counts)", () => {
    const sq14 = [set("Barbell Squat", "2026-12-14", 1, 205, 6, 0.5)];
    expect(judgeCapCall(input([...dec10, ...sldl11, ...sq14], "2026-12-14"), call)).toMatchObject({ result: "didnt", note: "Under 1 RIR: Barbell Squat 2026-12-14 205 × 6 @0.5." });
  });
  it("unscored after 21 days without the lift", () => {
    expect(judgeCapCall(input([...dec10, ...sldl11], "2027-01-01"), call).result).toBe("unscored");
  });
});

describe("once the cap flag stops firing, the call it replaced is back", () => {
  const row = (o: Partial<CallRow>): CallRow => ({ id: o.key ?? "x", day: "2026-12-10", kind: "flag", key: "k", action: "Do it", number: null, metric: null, direction: null,
    baseline: null, check_on: "2026-12-17", result: null, before: null, after: null, note: null, evaluated_on: null, ...o });
  const bed = row({ id: "b", key: "coach:bedtime_min", metric: "bedtime_min", direction: "down", baseline: 1450, note: "coach focus" });
  const cap = row({ id: "s", key: "safety:0rir:Barbell Squat", kind: "safety", day: "2026-12-11", check_on: "2026-12-25" });
  const plan = { day_name: "Anterior", exercises: [], dueDate: "2026-12-17" } as never;
  const weight = { gate: { ready: false }, daysSinceDayOne: 18, weighIns: 12 } as never;
  it("a coach-focus call under the safety call holds again, and Last call is the safety call", async () => {
    const { COACH_FOCUS_NOTE } = await import("@/lib/coach/call");
    const rows = [{ ...bed, note: COACH_FOCUS_NOTE }, cap];
    const i = input([], "2026-12-14", "2026-12-15");
    const live = makeCall({ today: "2026-12-15", through: "2026-12-14", flags: [] as Flag[], rows, plan, weight, unlocks: [], input: i });
    expect(live.key).toBe("coach:bedtime_min");
    const v = callView(live, rows, i);
    expect(v.current.key).toBe("coach:bedtime_min");
    expect(v.last?.call.key).toBe("safety:0rir:Barbell Squat");
  });
  it("while the flag fires, safety stays the call", () => {
    const f = { key: "safety:0rir:Barbell Squat", severity: "safety", action: "Pins", title: "Squat 0 RIR" } as Flag;
    const live = makeCall({ today: "2026-12-12", through: "2026-12-11", flags: [f], rows: [bed, cap], plan, weight, unlocks: [], input: input([...dec10, ...sldl11], "2026-12-11", "2026-12-12") });
    expect(live.kind).toBe("safety");
    // Made today, it counts sessions from today (SLDL's next is Tue Dec 15); the stored Dec 11 call counts Dec 11's SLDL.
    expect(live.check_on).toBe("2026-12-16");
    expect(callView(live, [bed, cap], input([...dec10, ...sldl11], "2026-12-11", "2026-12-12")).current.check_on).toBe("2026-12-15");
  });
  it("the stored row's check date is corrected to its capped lifts' sessions (Dec 25 fallback -> Dec 15), once", () => {
    const i = input([...dec10, ...sldl11], "2026-12-11", "2026-12-12");
    const f = { key: "safety:0rir:Barbell Squat", severity: "safety", action: "Pins", title: "Squat 0 RIR" } as Flag;
    const live = makeCall({ today: "2026-12-12", through: "2026-12-11", flags: [f], rows: [bed, cap], plan, weight, unlocks: [], input: i });
    const w = callWrites(live, [bed, cap], i);
    expect(w.insert).toBeNull();
    expect(w.recheck).toEqual({ id: "s", check_on: "2026-12-15" });
    expect(callWrites(live, [bed, { ...cap, check_on: "2026-12-15" }], i).recheck).toBeNull();
    expect(callWrites(live, [bed, { ...cap, result: "worked" }], i).recheck).toBeNull();
  });
});
