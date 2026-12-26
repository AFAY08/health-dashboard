/**
 * The week in numbers (ADR-088): the weekly review's scorecard computed by code. Synthetic data on a
 * four-day split (Anterior Mon + Thu, Posterior Tue + Fri, day one Nov 27); the review's week is Monday to Sunday,
 * as the submit stores it (date_trunc('week')).
 */
import { describe, expect, it } from "vitest";
import { reviewWeekStart, underCapSessions, weekMove, weekReview, type WeekInput } from "@/lib/coach/week-review";
import { winsThisWeek } from "@/lib/coach/call";
import { liftSummary } from "@/lib/coach/lifts";
import { weightTrend } from "@/lib/coach/weight";
import type { SessionPlan } from "@/lib/coach/plan";
import type { Commitment, SetRow } from "@/lib/coach/types";
import type { CallRow } from "@/lib/coach/call";

const DAY_ONE = "2026-11-27";
const row = (exercise: string, day: string, set_no: number, weight: number, reps: number, rir: number | null, rest: number | null = 3) =>
  ({ session_id: `s-${day}`, day, day_name: ["2026-11-30", "2026-12-03", "2026-12-07", "2026-12-10", "2026-11-27"].includes(day) ? "Anterior" : "Posterior",
    exercise, exercise_order: 1, set_no, weight, reps, rir, is_warmup: false, rest_min: set_no === 1 ? null : rest,
    e1rm: weight * (1 + (reps + (rir ?? 0)) / 30) }) as unknown as SetRow;
// Fly: ~2.8% a session, then a jump this week (up). Bench: within its wobble (same). Squat: a PR at 0.5 RIR (under the
// cap). Pulldown: rest moved 2 → 4 min (not compared). Calf Press: first logged this week.
const sets: SetRow[] = [
  row("Fly", "2026-11-27", 1, 20, 6, 0), row("Fly", "2026-11-30", 1, 20, 7, 0), row("Fly", "2026-12-03", 1, 20, 8, 0), row("Fly", "2026-12-07", 1, 22.5, 8, 0),
  row("Bench", "2026-11-27", 1, 185, 5, 0), row("Bench", "2026-11-30", 1, 185, 6, 0), row("Bench", "2026-12-03", 1, 185, 5, 0), row("Bench", "2026-12-07", 1, 185, 6, 0),
  row("Barbell Squat", "2026-11-27", 1, 205, 4, 1), row("Barbell Squat", "2026-11-30", 1, 205, 4, 1), row("Barbell Squat", "2026-12-03", 1, 205, 5, 1),
  row("Barbell Squat", "2026-12-10", 1, 205, 6, 0.5), row("Barbell Squat", "2026-12-10", 2, 205, 4, 1),
  ...["2026-11-28", "2026-12-01", "2026-12-04"].flatMap((d, k) => [row("Pulldown", d, 1, 160, 7 + (k % 2), 0), row("Pulldown", d, 2, 160, 6, 0, 2)]),
  row("Pulldown", "2026-12-08", 1, 165, 8, 0), row("Pulldown", "2026-12-08", 2, 165, 6, 0, 4),
  row("Calf Press", "2026-12-11", 1, 200, 10, 1),
];
const lifts = [...new Set(sets.map((s) => s.exercise))].map((e) => liftSummary(sets, e, undefined));
const at = (day: string, hm: string) => `${day}T${hm}:00Z`;   // December: ET = UTC - 5
const days = (from: string, n: number) => Array.from({ length: n }, (_, k) => new Date(Date.parse(`${from}T12:00:00Z`) + k * 864e5).toISOString().slice(0, 10));
const prevWeek = days("2026-11-30", 7), thisWeek = days("2026-12-07", 7);
const commitment = (id: string, text: string, check_on: string, status: Commitment["status"]): Commitment =>
  ({ id, created_on: "2026-12-06", domain: "sleep", text, target: "", check_on, status, status_source: null, outcome: null, area_id: null });
const call = (over: Partial<CallRow>): CallRow => ({ id: "c1", day: "2026-12-05", kind: "flag", key: "sleep:short", action: "In bed by 00:00", number: null,
  metric: null, direction: null, baseline: null, check_on: "2026-12-12", result: "worked", before: null, after: null, note: null, evaluated_on: "2026-12-12", ...over });

function input(through: string): WeekInput {
  return {
    through, dayOne: DAY_ONE, lifts, sets,
    sessions: [
      { session_id: "s-2026-12-07", day: "2026-12-07", day_name: "Anterior", session_note: null, duration_min: 101 },
      { session_id: "s-2026-12-08", day: "2026-12-08", day_name: "Posterior", session_note: null, duration_min: 95 },
      { session_id: "s-2026-12-10", day: "2026-12-10", day_name: "Anterior", session_note: null, duration_min: 103 },
      { session_id: "s-2026-12-11", day: "2026-12-11", day_name: "Posterior", session_note: null, duration_min: 91 },
    ],
    schedule: new Map([[1, "Anterior"], [4, "Anterior"], [2, "Posterior"], [5, "Posterior"]]),
    nights: [...prevWeek.map((d, k) => ({ day: d, total_sleep_hr: 8 + (k % 2) * 0.1, sleep_start: at(d, "05:00") })),
      ...thisWeek.map((d, k) => ({ day: d, total_sleep_hr: 7 + (k % 2) * 0.1, sleep_start: at(d, "05:20") }))],
    rhr: [...prevWeek, ...thisWeek].map((d, k) => ({ day: d, value: 60 + (k % 3) })),
    steps: [...prevWeek.map((d, k) => ({ day: d, value: 4000 + k * 50 })), ...thisWeek.map((d, k) => ({ day: d, value: 6000 + k * 50 }))],
    nutrition: thisWeek.slice(0, 5).map((d, k) => ({ day: d, kcal: null, protein: k < 3 ? 160 : 140, overridden: false, status: "complete" })),
    sleepTarget: 8, bedtimeTarget: "00:00:00", stepsTarget: 10000, proteinTarget: 154,
    weight: weightTrend(["2026-12-01", "2026-12-02", "2026-12-04", "2026-12-06", "2026-12-08", "2026-12-09", "2026-12-11", "2026-12-12"]
      .map((d, k) => ({ day: d, value: 180 + k * 0.1 })), through, 0.2, DAY_ONE),
    weightArrives: "2026-12-25",
    tries: [{ exercise: "Barbell Squat", day: "2026-12-10", met: 0, of: 2, under_cap: 1 }, { exercise: "Bench", day: "2026-12-07", met: 2, of: 2, under_cap: 0 }],
    commitments: [commitment("k1", "Weigh in daily", "2026-12-12", "open"), commitment("k2", "In bed by 00:00 on 5 of 7 nights", "2026-12-14", "open")],
    effective: { k1: "done", k2: "missed" },
    evidence: { k2: { kind: "bedtime", counted: 7, hit: 0, need: 5, days: 7, status: "missed", line: "Your data says 0 of 7 nights in bed by 00:00" } },
    chores: [],
    calls: [call({}), call({ id: "c2", key: "x", action: "Run the plan", check_on: "2026-12-06", result: "didnt" })],
  };
}

describe("the review's week (ADR-088)", () => {
  it("runs Monday to Sunday, like date_trunc('week')", () => {
    expect(["2026-12-07", "2026-12-10", "2026-12-12", "2026-12-13"].map(reviewWeekStart)).toEqual(["2026-12-07", "2026-12-07", "2026-12-07", "2026-12-07"]);
    expect(reviewWeekStart("2026-12-14")).toBe("2026-12-14");
  });
  it("a daily series moves only past the wobble, with at least 3 values a side", () => {
    expect(weekMove([1, 2], [5, 6, 7])).toBeNull();
    expect(weekMove([7, 7.1, 7.2, 7.1], [7.1, 7, 7.2])).toBe("same");
    expect(weekMove([4000, 4050, 4100], [6000, 6050, 6100])).toBe("up");
  });
});

describe("the week in numbers", () => {
  const w = weekReview(input("2026-12-13"));
  it("is the whole week on the run that closes it, with its day numbers", () => {
    expect(w.complete).toBe(true);
    expect(w.label).toBe("Week Mon Dec 7 - Sun Dec 13 (days 11-17)");
    expect(weekReview(input("2026-12-10")).label).toBe("Week Mon Dec 7 - Sun Dec 13 (days 11-17), so far through Thu Dec 10");
  });
  it("sessions against the split, sets, RIR and minutes", () => {
    expect(w.sessions).toMatchObject({ done: 4, planned: 4, workingSets: 7 });
    expect(w.sessions.line).toBe("Sessions: 4 of 4 on the split (Anterior Mon Dec 7, Posterior Tue Dec 8, Anterior Thu Dec 10, Posterior Fri Dec 11). "
      + "7 working sets, average RIR 0.4, sessions 91-103 min (median 98).");
  });
  it("each lift vs its last session before the week, past its own wobble; not compared says why", () => {
    expect(w.lifts.up.map((x) => x.exercise)).toEqual(["Fly"]);
    expect(w.lifts.same.map((x) => x.exercise)).toEqual(["Bench", "Barbell Squat"]);
    expect(w.lifts.down).toEqual([]);
    expect(w.lifts.notCompared).toEqual([
      { exercise: "Pulldown", why: "rest moved (2 → 4 min)" },
      { exercise: "Calf Press", why: "first week" },
    ]);
    expect(w.lifts.line).toMatch(/^Lifts vs last week \(past each lift's wobble\): 1 up, 2 same, 0 down\. Up: Fly 20 × 8 → 22\.5 × 8 \(\+12\.5%\)\. Not compared: Pulldown \(rest moved \(2 → 4 min\)\), Calf Press \(first week\)\.$/);
  });
  it("Try numbers with the cap, and a PR made under the cap is never a win", () => {
    expect(w.tries.line).toBe("Try numbers: met 2 of 4 sets (1 under the 1 RIR cap, never met).");
    expect(w.prs).toContain("Barbell Squat 205 × 6 (Thu, under the 1 RIR cap: not a win)");
    expect(w.prs).toContain("Fly 22.5 × 8 (Mon)");
  });
  it("bodyweight: the trend and its gate, never a verdict (ADR-045)", () => {
    expect(w.weight.line).toBe("Bodyweight: trend 180.2 → 180.3 lb (4 weigh-ins this week, 4 the week before); no verdict yet: 8 of 20 weigh-ins since day one, Fri Dec 25 at the earliest.");
  });
  it("sleep, bedtime, resting HR, steps and protein, this week vs last", () => {
    expect(w.sleep.line).toBe("Sleep: 7 h a night (7 nights, 0 at 8 h) vs 8 h the week before (7): worse, past the wobble.");
    expect(w.bedtime.line).toBe("Bedtime: median 00:20, 7 of 7 nights after 00:00 (the week before: 00:00).");
    expect(w.rhr.line).toMatch(/^Resting HR: 61 bpm \(7 days\) vs 61 the week before: within the usual wobble\.$/);
    expect(w.steps.line).toBe("Steps: 6,150 a day (7 days, 0 at 10,000) vs 4,150 the week before: better, past the wobble.");
    expect(w.protein.line).toBe("Protein: 3 of 5 fully logged days at 154 g (average 152 g).");
  });
  it("commitments and calls of the week, by their last day covered", () => {
    expect(w.commitments.line).toBe("Commitments: 1 kept, 1 missed. Kept: Weigh in daily; Missed: In bed by 00:00 on 5 of 7 nights (Your data says 0 of 7 nights in bed by 00:00).");
    expect(w.calls.line).toBe("Calls scored: 1 of 1 worked (worked: In bed by 00:00).");
  });
  it("the scorecard is the lines in order, health only, with no calorie number", () => {
    expect(w.lines[0]).toBe(w.label);
    expect(w.lines).toContain(w.sessions.line);
    const all = JSON.stringify(w);
    expect(all).not.toMatch(/kcal|calorie|\$\s?\d|business|tiktok/i);
  });
  it("a week with nothing logged still says so plainly", () => {
    const empty = weekReview({ ...input("2026-12-20"), sets: [], lifts: [], sessions: [], nights: [], rhr: [], steps: [], nutrition: [], tries: [], commitments: [], calls: [] });
    expect(empty.lines).toEqual([
      "Week Mon Dec 14 - Sun Dec 20 (days 18-24)",
      "Sessions: 0 of 4 on the split. 0 working sets.",
      "Lifts vs last week: none to compare yet.",
      "Bodyweight: no weigh-ins this week; no verdict yet: 8 of 20 weigh-ins since day one, Fri Dec 25 at the earliest.",
    ]);
  });
});

describe("a PR made under the 1 RIR cap is not a win (ADR-086, ADR-088)", () => {
  const plan = { exercises: [] } as unknown as SessionPlan;
  it("wins leave the capped lift's PR out when that session broke the cap", () => {
    const base = { through: "2026-12-13", dayOne: DAY_ONE, from: "2026-12-07", max: 10, lifts, plan };
    expect(winsThisWeek(base)).toContain("Barbell Squat PR: 205 × 6 (Thu)");
    expect(winsThisWeek({ ...base, underCap: underCapSessions(sets) })).not.toContain("Barbell Squat PR: 205 × 6 (Thu)");
    expect(winsThisWeek({ ...base, underCap: underCapSessions(sets) })).toContain("Fly PR: 22.5 × 8 (Mon)");
    expect([...underCapSessions(sets)]).toEqual(["Barbell Squat|s-2026-12-10"]);
  });
});
