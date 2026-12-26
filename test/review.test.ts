/** The session review (coach.review): what the morning note compares each lift with. */
import { describe, expect, it } from "vitest";
import { liftSummary, wobbleBar } from "@/lib/coach/lifts";
import { lastSessionReview } from "@/lib/coach/review";
import type { SetRow } from "@/lib/coach/types";

const set = (day: string, set_no: number, weight: number, reps: number, rir: number): SetRow => ({
  session_id: `s-${day}`, day, day_name: "Anterior", exercise: "Dumbbell Shoulder Press", exercise_order: 1, set_no,
  weight, reps, rir, is_warmup: false, rest_min: null, e1rm: weight * (1 + (reps + rir) / 30),
});

describe("session review", () => {
  it("same weight and reps but a different RIR says why the e1RM moved", () => {
    // The owner's Dec 7 vs Dec 10: 65 × 6 @1 / 4 @0, then 65 × 6 @0 / 4 @0.
    const sets = [set("2026-12-07", 1, 65, 6, 1), set("2026-12-07", 2, 65, 4, 0), set("2026-12-10", 1, 65, 6, 0), set("2026-12-10", 2, 65, 4, 0)];
    const r = lastSessionReview(new Map([["Dumbbell Shoulder Press", liftSummary(sets, "Dumbbell Shoulder Press", undefined)]]), "2026-12-10");
    const l = r.lifts[0];
    expect(l.today).toBe(l.before);
    expect(l.result).toBe("down");
    expect(l.why).toMatch(/^Same weight and reps as last time; the RIR logged moved the e1RM down [\d.]+ lb \(less left in reserve this time\)\.$/);
  });
  it("different numbers carry no why", () => {
    const sets = [set("2026-12-07", 1, 65, 6, 0), set("2026-12-10", 1, 65, 8, 0)];
    const l = lastSessionReview(new Map([["Dumbbell Shoulder Press", liftSummary(sets, "Dumbbell Shoulder Press", undefined)]]), "2026-12-10").lifts[0];
    expect(l.result).toBe("up");
    expect(l.why).toBeUndefined();
  });
  it("a small raw move is 'up' as a result but 'typical' as a signal once the lift's wobble is known", () => {
    // Five sessions moving about 3% each, then a +0.8% session: raw up, within the wobble.
    const w = [60, 62, 60, 62, 60, 60.5];
    const sets = w.map((x, k) => set(`2026-11-${String(20 + k).padStart(2, "0")}`, 1, x, 8, 0));
    const l = lastSessionReview(new Map([["Dumbbell Shoulder Press", liftSummary(sets, "Dumbbell Shoulder Press", undefined)]]), "2026-11-25").lifts[0];
    expect(l.result).toBe("up");
    expect(l.signal).toBe("typical");
  });
  it("with no wobble yet the signal is null", () => {
    const sets = [set("2026-12-07", 1, 65, 6, 0), set("2026-12-10", 1, 65, 8, 0)];
    const l = lastSessionReview(new Map([["Dumbbell Shoulder Press", liftSummary(sets, "Dumbbell Shoulder Press", undefined)]]), "2026-12-10").lifts[0];
    expect(l.signal).toBeNull();
  });
  it("the wobble bar is 1.5x the usual move with a 1% floor (Data → Training quotes the bar, not the usual move)", () => {
    expect(wobbleBar(null)).toBeNull();
    expect(wobbleBar(0.5)).toBe(1);      // "+1.0%: within its usual ±0.5%" was the contradiction: the bar is 1%
    expect(wobbleBar(2)).toBe(3);
  });
});
