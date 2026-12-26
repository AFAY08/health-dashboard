import { describe, expect, it } from "vitest";
import { tryEngine, trySourceLine, twoPropP } from "@/lib/coach/detectors/try-engine";
import type { DetectorInput } from "@/lib/coach/detectors/types";

const input = (coach: { met: number; of: number }, engine = { met: 58, of: 93 }) =>
  ({ through: "2026-12-10", today: "2026-12-11", trySources: { coach, engine } }) as unknown as DetectorInput;

describe("coach-adjusted Try vs the engine's (ADR-075)", () => {
  it("today: the tally and what it waits for, no proposal", () => {
    expect(trySourceLine({ coach: { met: 8, of: 10 }, engine: { met: 58, of: 93 } }))
      .toBe("Coach-adjusted Try met 8 of 10 sets (80%); the engine's 58 of 93 (62%). An engine change can be proposed at 30 coach-adjusted sets (20 more).");
    expect(tryEngine.run(input({ met: 8, of: 10 })).flags).toEqual([]);
  });
  it("at 30 coach-adjusted sets with a real difference: a big proposal for the check-in, never applied", () => {
    const f = tryEngine.run(input({ met: 27, of: 30 })).flags[0];
    expect(f.proposal?.size).toBe("big");
    expect(f.auto_apply).toBe(false);
    expect(f.proposal?.title).toBe("Change the Try engine to plan like the coach's adjustments");
    expect(f.action).toMatch(/v7 is never edited/);
  });
  it("at 30 without a real difference: no proposal, the line says the engine stays", () => {
    expect(tryEngine.run(input({ met: 19, of: 30 })).flags).toEqual([]);
    expect(trySourceLine({ coach: { met: 19, of: 30 }, engine: { met: 58, of: 93 } })).toMatch(/No clear difference \(p = 0\.\d+\): the engine stays\.$/);
  });
  it("the two-proportion test", () => {
    expect(twoPropP({ met: 27, of: 30 }, { met: 58, of: 93 })!).toBeLessThan(0.05);
    expect(twoPropP({ met: 5, of: 10 }, { met: 50, of: 100 })).toBe(1);
    expect(twoPropP({ met: 0, of: 0 }, { met: 1, of: 2 })).toBeNull();
  });
});
