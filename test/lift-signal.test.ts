/** coach.lifts[].signal: is a lift's last change real, or its usual session-to-session wobble? */
import { describe, expect, it } from "vitest";
import { liftSummary } from "@/lib/coach/lifts";
import type { SetRow } from "@/lib/coach/types";

const set = (day: string, weight: number, reps: number): SetRow => ({
  session_id: `s${day}`, day, day_name: "Anterior", exercise: "Bench", exercise_order: 1, set_no: 1,
  weight, reps, rir: 1, is_warmup: false, rest_min: 3, e1rm: weight * (1 + reps / 30),
});

describe("lift signal", () => {
  it("waits until there are enough changes to know the lift's usual move", () => {
    const s = liftSummary([set("2026-12-01", 185, 6), set("2026-12-04", 185, 7)], "Bench", undefined).signal;
    expect(s.read).toBeNull();
    expect(s.typicalPct).toBeNull();
    expect(s.lastPct).toBeCloseTo(2.8, 1);
  });

  it("calls a change inside the usual wobble typical, and a big one real", () => {
    // e1RM moves about 3% a session, then one session jumps or drops ~8%.
    const base = [set("2026-11-20", 185, 6), set("2026-11-23", 185, 7), set("2026-11-26", 185, 6), set("2026-11-29", 185, 7)];
    const typical = liftSummary([...base, set("2026-12-02", 185, 6)], "Bench", undefined).signal;
    expect(typical.read).toBe("typical");
    const jump = liftSummary([...base, set("2026-12-02", 200, 7)], "Bench", undefined).signal;
    expect(jump.read).toBe("up");
    expect(jump.sessionsSincePr).toBe(0);
    const drop = liftSummary([...base, set("2026-12-02", 170, 6)], "Bench", undefined).signal;
    expect(drop.read).toBe("down");
    expect(drop.sessionsSincePr).toBe(1); // best was Nov 29 (tied with Nov 23: the latest counts)
  });
});
