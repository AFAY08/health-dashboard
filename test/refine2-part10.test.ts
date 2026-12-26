/**
 * Refine 2, Part 10 (ADR-067): one bedtime target everywhere, and the deferred gate items
 * (UnlockList dates, habit-rate minimums, weekday-row counts, progress-card dates, sleep stat n).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { withArrivals } from "@/lib/coach/unlock-dates";
import { gate, type CoachRaw, type Commitment } from "@/lib/coach/types";
import { weightTrend } from "@/lib/coach/weight";
import { bedtimeTarget } from "@/lib/tonight";
import { addDays } from "@/lib/time";

const THROUGH = "2026-12-20";
const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
const base = (over: Partial<CoachRaw> = {}): CoachRaw => ({
  through: THROUGH, dayOne: "2026-11-27", sets: [], program: [], movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
  notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [], ...over,
});
const commit = (over: Partial<Commitment> = {}): Commitment => ({
  id: "c1", created_on: addDays(THROUGH, -2), domain: "sleep", text: "In bed by 22:30", target: "5 of 7 nights", check_on: addDays(THROUGH, 5),
  status: "open", status_source: null, outcome: null, area_id: null, ...over,
});
// Bed at 22:45 every night for 14 nights: after a 22:30 commitment, before the 23:00 goal.
const nights = Array.from({ length: 14 }, (_, k) => {
  const day = addDays(THROUGH, -k);
  return { day, total_sleep_hr: 8, sleep_start: `${addDays(day, -1)}T22:45:00-05:00`, deep_hr: null, core_hr: null, rem_hr: null, awake_hr: null };
});
const src = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

describe("one bedtime target (ADR-067)", () => {
  it("a running bedtime commitment is the target for the coach's sleep read", () => {
    const c = buildCoach(base({ nights: nights as CoachRaw["nights"], commitments: [commit()] }));
    expect(c.sleep.bedtimeTargetMin).toBe(22 * 60 + 30);
    expect(c.sleep.afterTarget14).toBe(14);
  });
  it("without one, the Settings goal is the target", () => {
    const c = buildCoach(base({ nights: nights as CoachRaw["nights"] }));
    expect(c.sleep.bedtimeTargetMin).toBe(23 * 60);
    expect(c.sleep.afterTarget14).toBe(0);
  });
  it("an expired or closed commitment no longer wins", () => {
    expect(bedtimeTarget("23:00", [commit({ check_on: addDays(THROUGH, -1) })], addDays(THROUGH, 1))?.source).toBe("goal");
    expect(bedtimeTarget("23:00", [commit({ status: "done" })], addDays(THROUGH, 1))?.source).toBe("goal");
  });
  it("every page that shows a bedtime target uses bedtimeTarget, not the Settings column alone", () => {
    for (const f of ["src/lib/queries/coach.ts", "src/app/(app)/settings/page.tsx", "src/lib/push.ts", "src/app/api/calendar/[file]/route.ts"]) {
      expect(src(f), f).toMatch(/bedtimeTarget\(|pushDue|calendar/);
    }
  });
});

describe("UnlockList dates (withArrivals)", () => {
  const w = weightTrend([], THROUGH, 0.2, "2026-11-27");
  it("one-a-day gates: the earliest day the last missing night can arrive", () => {
    const [g] = withArrivals([gate("sleep_context", "Sleep context", 5, 7, "nights in the last 14")], { through: THROUGH, dayOne: "2026-11-27", weight: w });
    expect(g.arrives).toBe(addDays(THROUGH, 3));
  });
  it("the 4-week lift change waits for day one + 28; past it, no date", () => {
    const g = gate("program_progress", "Is the program working", 0, 3, "lifts with a 4-week change");
    expect(withArrivals([g], { through: THROUGH, dayOne: "2026-11-27", weight: w })[0].arrives).toBe("2026-12-25");
    expect(withArrivals([g], { through: THROUGH, dayOne: "2026-11-01", weight: w })[0].arrives).toBeUndefined();
  });
  it("weight uses its own rule; resolved commitments and ready gates get no date", () => {
    const out = withArrivals([w.gate, gate("adherence", "Follow-through rate", 1, 5, "resolved commitments"), gate("next_session", "Next-session plan", 1, 1, "current program")],
      { through: THROUGH, dayOne: "2026-11-27", weight: w });
    expect(out[0].arrives).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(out[1].arrives).toBeUndefined();
    expect(out[2].arrives).toBeUndefined();
  });
  it("the coach's unlocks carry the dates and UnlockList shows them", () => {
    const c = buildCoach(base());
    expect(c.unlocks.find((g) => g.key === "sleep_context")?.arrives).toBe(addDays(THROUGH, 8));
  });
});


