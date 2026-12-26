/**
 * The 1 RIR cap in the gym (ADR-086): a Squat or SLDL set under 1 RIR is never a Try met, the lift's card carries
 * its cap record, Finished names a broken cap, and the coach reads the same record. Synthetic data shaped like the
 * owner's Squat: every session had a set at 0 or 0.5 RIR, so the logger used to show them green.
 */
import { describe, expect, it } from "vitest";
import { capRecord } from "@/lib/gym";
import { isCappedLift, setOutcome, tryResult, underCap } from "@/lib/workout";
import { sessionSummary } from "@/lib/workout-summary";
import { tryTrack } from "@/lib/coach/try-track";
import { T } from "@/lib/coach/detectors/config";
import type { SetRow } from "@/lib/coach/types";

const SQ = "Barbell Squat";
const row = (exercise: string, day: string, set_no: number, weight: number, reps: number, rir: number | null, session = `${exercise}-${day}`) =>
  ({ session_id: session, day, day_name: exercise === "SLDL" ? "Posterior" : "Anterior", exercise, exercise_order: 1, set_no, weight, reps, rir,
    is_warmup: false, rest_min: set_no === 1 ? null : 3.5, e1rm: weight * (1 + (reps + (rir ?? 0)) / 30) }) as unknown as SetRow;
// The owner's five Squat sessions as logged (Nov 27 to Dec 10): never every set at 1+ RIR.
const squat = [
  row(SQ, "2026-11-27", 1, 205, 4, 1), row(SQ, "2026-11-27", 2, 205, 4, 0),
  row(SQ, "2026-11-30", 1, 205, 4, 0.5), row(SQ, "2026-11-30", 2, 205, 4, 0),
  row(SQ, "2026-12-03", 1, 205, 5, 0.5), row(SQ, "2026-12-03", 2, 205, 4, 0.5),
  row(SQ, "2026-12-07", 1, 205, 5, 0.5), row(SQ, "2026-12-07", 2, 205, 4, 0.5),
  row(SQ, "2026-12-10", 1, 205, 6, 0.5), row(SQ, "2026-12-10", 2, 205, 4, 0),
];
const sldl = [
  row("SLDL", "2026-12-08", 1, 235, 8, 1), row("SLDL", "2026-12-08", 2, 235, 5, 1.5),
  row("SLDL", "2026-12-11", 1, 245, 6, 1), row("SLDL", "2026-12-11", 2, 245, 4, 1),
];

describe("a set under the 1 RIR cap is never a Try met (ADR-086)", () => {
  it("only Squat and SLDL are capped, and 0.5 is under the cap", () => {
    expect(T.safety.pinLifts).toEqual([SQ, "SLDL"]);
    expect(isCappedLift(SQ) && isCappedLift("SLDL") && !isCappedLift("Bench")).toBe(true);
    expect([underCap(SQ, 0.5), underCap(SQ, "0"), underCap(SQ, 1), underCap(SQ, null), underCap(SQ, ""), underCap("Bench", 0)]).toEqual([true, true, false, false, false, false]);
  });
  it("the reps at the Try weight are not enough on a capped lift; RIR missing isn't judged", () => {
    const t = { weight: 205, reps: 6 };
    expect(setOutcome(t, { weight: 205, reps: 6, rir: 0.5 }, true)).toEqual({ met: false, off: null, short: 0, cap: true });
    expect(setOutcome(t, { weight: 205, reps: 6, rir: 1 }, true)).toEqual({ met: true, off: null, short: 0, cap: false });
    expect(setOutcome(t, { weight: 205, reps: 6, rir: null }, true).met).toBe(true);
    expect(setOutcome(t, { weight: 245, reps: 6, rir: 0 }, true)).toMatchObject({ met: false, off: "heavier", cap: true });
    // An uncapped lift at 0 RIR is v7's normal: met.
    expect(setOutcome(t, { weight: 205, reps: 6, rir: 0 })).toMatchObject({ met: true, cap: false });
  });
  it("the logger's Try line: Dec 10's Squat met its reps but not the cap", () => {
    const t = { sets: [{ weight: 205, reps: 6 }, { weight: 205, reps: 4 }], reason: null };
    const logged = squat.filter((s) => s.day === "2026-12-10").map((s) => ({ ...s, note: null }));
    expect(tryResult(t, logged, SQ)).toMatchObject({ done: 2, met: 0, capped: 2 });
    expect(tryResult(t, logged.map((s) => ({ ...s, exercise: "Bench" })), "Bench")).toMatchObject({ done: 2, met: 2, capped: 0 });
  });
});

describe("the cap record: the same sessions on the lift's card and in coach.cap", () => {
  it("the owner's Squat: kept on 0 of the last 5, newest first", () => {
    const r = capRecord(squat, SQ)!;
    expect(r).toMatchObject({ exercise: SQ, kept: 0, of: 5, line: "kept on 0 of your last 5 sessions" });
    expect(r.sessions[0]).toEqual({ day: "2026-12-10", kept: false, sets: "205 × 6/4 @0.5/0" });
    expect(capRecord(sldl, "SLDL")).toMatchObject({ kept: 2, of: 2, line: "kept on 2 of your last 2 sessions" });
  });
  it("one session says so in words; a session missing a RIR is left out; an uncapped lift has none", () => {
    expect(capRecord(sldl.slice(2), "SLDL")!.line).toBe("kept on your last session");
    expect(capRecord(squat.slice(8), SQ)!.line).toBe("broken on your last session");
    expect(capRecord([...sldl.slice(0, 2), row("SLDL", "2026-12-11", 1, 245, 6, null)], "SLDL")).toMatchObject({ of: 1, kept: 1 });
    expect(capRecord(squat, "Bench")).toBeNull();
    expect(capRecord([], SQ)).toBeNull();
  });
  it("keeps only the newest T.safety.capSessions sessions", () => {
    const more = [...squat, row(SQ, "2026-12-14", 1, 205, 5, 1), row(SQ, "2026-12-14", 2, 205, 3, 1)];
    const r = capRecord(more, SQ)!;
    expect(r.of).toBe(T.safety.capSessions);
    expect(r.sessions.map((s) => s.day)).toEqual(["2026-12-14", "2026-12-10", "2026-12-07", "2026-12-03", "2026-11-30"]);
    expect(r.kept).toBe(1);
  });
});

describe("Finished names the cap (ADR-086)", () => {
  it("a broken cap names the sets under it; a kept one gives the sets", () => {
    const sets = [...squat, ...sldl];
    const broke = sessionSummary({ sessionId: `${SQ}-2026-12-10`, dayName: "Anterior", day: "2026-12-10", exercises: [SQ], sets });
    expect(broke.cap).toEqual([{ exercise: SQ, kept: false, line: "set 1: 205 × 6 @0.5, set 2: 205 × 4 @0" }]);
    const kept = sessionSummary({ sessionId: "SLDL-2026-12-11", dayName: "Posterior", day: "2026-12-11", exercises: ["SLDL"], sets });
    expect(kept.cap).toEqual([{ exercise: "SLDL", kept: true, line: "245 × 6/4 @1/1" }]);
  });
  it("the Try count on Finished follows the cap", () => {
    const tries = { [SQ]: { sets: [{ weight: 205, reps: 6 }, { weight: 205, reps: 4 }], reason: null } };
    const s = sessionSummary({ sessionId: `${SQ}-2026-12-10`, dayName: "Anterior", day: "2026-12-10", exercises: [SQ], sets: squat, tries });
    expect(s.tries).toEqual([{ exercise: SQ, met: 0, of: 2 }]);
  });
});

describe("the coach's Try record follows the cap (so a broken cap is never a 'Try met' win)", () => {
  it("tryTrack counts the Squat sets under the cap and not as met", () => {
    const out = [{ lift_suggestions: { items: [{ exercise: SQ, day_name: "Anterior", basis_session_id: `${SQ}-2026-12-07`, basis_day: "2026-12-07",
      sets: [{ weight: 205, reps: 6 }, { weight: 205, reps: 4 }], source: "engine" }] } }];
    const tr = tryTrack(out, squat);
    expect(tr.lifts[0].attempts[0]).toMatchObject({ day: "2026-12-10", met: 0, of: 2, under_cap: 2 });
  });
});
