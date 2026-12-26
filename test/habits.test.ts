
import { describe, expect, it } from "vitest";
import { autoDay, withAutoMarks, type Habit, type HabitSignals } from "@/lib/habits";
import { habitMarks } from "@/lib/coach/areas";

const TODAY = "2026-12-09";
const sig = (over: Partial<HabitSignals> = {}): HabitSignals => ({
  protein: new Map([["2026-12-08", { value: 160, complete: true }], ["2026-12-07", { value: 120, complete: true }], ["2026-12-06", { value: 120, complete: false }], ["2026-12-09", { value: 90, complete: false }]]),
  sleep: new Map([["2026-12-09", 7.2], ["2026-12-08", 8.4]]),
  steps: new Map([["2026-12-08", 12000], ["2026-12-07", 4000]]),
  trained: new Set(["2026-12-08"]),
  targets: { protein: 154, sleep: 8, steps: 10000 },
  ...over,
});
const habit = (over: Partial<Habit> = {}): Habit => ({
  id: "h1", name: "Read", description: "", kind: "check", unit: null, target: null, cadence: "daily", active: true, auto: null, start: "2026-12-01", ...over,
});

describe("automatic habits tick themselves", () => {
  it("protein: done at target; a short complete day is missed; a short partial day or today waits", () => {
    expect(autoDay("protein", "2026-12-08", TODAY, sig()).state).toBe("done");
    expect(autoDay("protein", "2026-12-07", TODAY, sig()).state).toBe("missed");
    expect(autoDay("protein", "2026-12-06", TODAY, sig()).state).toBe("waiting");
    expect(autoDay("protein", TODAY, TODAY, sig()).state).toBe("waiting");
    expect(autoDay("protein", "2026-12-05", TODAY, sig()).state).toBe("waiting"); // no file
  });
  it("sleep: last night is final, even today", () => {
    expect(autoDay("sleep", TODAY, TODAY, sig()).state).toBe("missed");
    expect(autoDay("sleep", "2026-12-08", TODAY, sig())).toEqual({ state: "done", source: "auto", value: 8.4 });
  });
  it("steps: below target is missed only once the day is over", () => {
    expect(autoDay("steps", "2026-12-08", TODAY, sig()).state).toBe("done");
    expect(autoDay("steps", "2026-12-07", TODAY, sig()).state).toBe("missed");
    expect(autoDay("steps", TODAY, TODAY, sig({ steps: new Map([[TODAY, 3000]]) })).state).toBe("waiting");
  });
  it("trained: a logged workout; today stays open until one is", () => {
    expect(autoDay("trained", "2026-12-08", TODAY, sig()).state).toBe("done");
    expect(autoDay("trained", "2026-12-07", TODAY, sig()).state).toBe("missed");
    expect(autoDay("trained", TODAY, TODAY, sig()).state).toBe("open");
  });
  it("no target set is said, never guessed", () => {
    expect(autoDay("steps", "2026-12-08", TODAY, sig({ targets: { protein: 154, sleep: 8, steps: null } })).state).toBe("no_target");
  });
});

describe("the coach sees automatic ticks", () => {
  it("adds decided automatic days as marks, keeps the owner's", () => {
    const h = habit({ id: "h9", auto: "steps", start: "2026-12-07" });
    const out = withAutoMarks([h], [{ area_id: "h9", day: "2026-12-07", value: 1, note: null }], "2026-12-06", "2026-12-08", sig());
    expect(out).toEqual([{ area_id: "h9", day: "2026-12-07", value: 1, note: null }, { area_id: "h9", day: "2026-12-08", value: 1, note: null }]);
  });
  it("habitMarks leaves hand-ticked habits alone", () => {
    const raw = { areas: [], checkins: [{ area_id: "x", day: "2026-12-08", value: 1, note: null }], through: "2026-12-08", nights: [], steps: [], sessionNotes: [],
      goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: null, weekly_rate_pct: null, sleep_target_hr: 8, bedtime_target: null, steps_target: 10000 } };
    expect(habitMarks(raw)).toBe(raw.checkins);
  });
});
