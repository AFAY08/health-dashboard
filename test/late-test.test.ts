/** The late-night test (ADR-085): which nights count, when it can be answered, and a verdict only past chance. */
import { describe, expect, it } from "vitest";
import { noteProblem } from "@/lib/analysis/note-check";
import { labNotebook } from "@/lib/coach/lab";
import { bothSides, lateNightTest } from "@/lib/coach/late-test";
import type { LiftSummary } from "@/lib/coach/lifts";
import type { Night } from "@/lib/coach/types";
import { gate } from "@/lib/coach/types";
import { addDays, eachDay } from "@/lib/time";
import { bedtimeTarget, COST_MIN_SIDE, lateCost, type LateCost } from "@/lib/tonight";

// Anterior Mon + Thu, Posterior Tue + Fri (the owner's split).
const SPLIT = new Map([[1, "Anterior"], [4, "Anterior"], [2, "Posterior"], [5, "Posterior"]]);
const TARGET = bedtimeTarget("00:00:00", [], "2026-12-12")!;
/** A night filed under its wake day, in bed at `bed` ET (EST: UTC-5). */
const night = (day: string, bed: string, hr = 7.5): Night => {
  const evening = Number(bed.split(":")[0]) >= 12;
  const utc = new Date(Date.parse(`${evening ? addDays(day, -1) : day}T${bed}:00-05:00`)).toISOString();
  return { day, total_sleep_hr: hr, sleep_start: utc };
};
const cost = (late: number, onTime: number, extra: Partial<LateCost> = {}): LateCost => ({
  late, onTime, latePct: null, onTimePct: null, read: null, line: null, waiting: "", p: null,
  sessions: [...Array.from({ length: late }, (_, i) => ({ day: addDays("2026-11-28", i), late: true, pct: 1 })),
    ...Array.from({ length: onTime }, (_, i) => ({ day: addDays("2026-11-20", i), late: false, pct: 1 }))],
  ...extra,
});
// 14 nights through Sat Dec 12, in bed by 00:00 on 2 of them.
const NIGHTS = eachDay("2026-11-29", "2026-12-12").map((d, i) => night(d, i === 3 || i === 9 ? "23:40" : "00:20"));

describe("the late-night test", () => {
  it("names the nights that count, the earliest morning and the likely one", () => {
    const t = lateNightTest({ cost: cost(7, 1), target: TARGET, nights: NIGHTS, schedule: SPLIT, today: "2026-12-12" });
    expect(t.needOnTime).toBe(5);
    expect(t.needLate).toBe(0);
    expect(t.pending).toBeNull(); // Saturday is not a lift day
    expect(t.next[0]).toEqual({ session: "2026-12-14", day_name: "Anterior", evening: "2026-12-13" });
    expect(t.next.map((s) => s.session)).toEqual(["2026-12-14", "2026-12-15", "2026-12-17", "2026-12-18"]);
    // Five on-time nights before lift days: Mon 14, Tue 15, Thu 17, Fri 18, Mon 21 → the morning of Tue Dec 22.
    expect(t.earliest).toBe("2026-12-22");
    expect(t.rate).toEqual({ hit: 2, counted: 14 });
    expect(t.likely).not.toBeNull();
    expect(t.likely! > t.earliest!).toBe(true);
    expect(t.line).toMatch(/^Late-night test \(in bed by 00:00 the night before a lift day\): 1 of 6 sessions after an on-time night, 7 after a late one\. The answer: Tue Dec 22 at the earliest, if the nights before your next 5 lift days are in bed by 00:00; at your recent rate \(2 of the last 14 nights in bed by 00:00\) even odds by \w{3} \w{3} \d{1,2}\.$/);
    expect(t.testing).toBe("Testing: does a night in bed by 00:00 help the next session: 1 of 6 sessions after an on-time night so far, 7 after a late one. Called Tue Dec 22 at the earliest.");
    // Tonight: Sunday evening counts (Anterior Monday); Saturday evening does not.
    expect(t.evenings["2026-12-13"]).toBe("Tonight counts: Anterior tomorrow. The late-night test needs 5 more sessions after an on-time night (1 of 6 so far).");
    expect(t.evenings["2026-12-12"]).toBeUndefined();
    expect(Object.keys(t.evenings).sort()).toEqual(["2026-12-13", "2026-12-14", "2026-12-16", "2026-12-17"]);
  });

  it("counts today's session on the side its night already landed", () => {
    // Monday Dec 14: last night (filed under Dec 14) was on time, the session isn't logged yet.
    const nights = [...NIGHTS, night("2026-12-13", "00:30"), night("2026-12-14", "23:50")];
    const t = lateNightTest({ cost: cost(7, 1), target: TARGET, nights, schedule: SPLIT, today: "2026-12-14" });
    expect(t.pending).toEqual({ session: "2026-12-14", day_name: "Anterior", evening: "2026-12-13", late: false });
    expect(t.needOnTime).toBe(4);
    expect(t.next[0].session).toBe("2026-12-15");
    // Tue 15, Thu 17, Fri 18, Mon 21 → Tue Dec 22.
    expect(t.earliest).toBe("2026-12-22");
    expect(t.line).toContain("today's Anterior counts as on time");
  });

  it("needs a late side too, and is answered the morning after both sides fill", () => {
    const t = lateNightTest({ cost: cost(5, 6), target: TARGET, nights: NIGHTS, schedule: SPLIT, today: "2026-12-12" });
    expect(t.needOnTime).toBe(0);
    expect(t.needLate).toBe(1);
    expect(t.earliest).toBe("2026-12-15"); // after Monday's session
    // Tonight never asks for a late night: with the on-time side full, no evening "counts".
    expect(t.evenings).toEqual({});
  });

  it("says nothing more to test once it is answered", () => {
    const done = cost(6, 6, { read: "same", line: "Late nights: no clear difference (+0.5% vs +0.9%, n 6 / 6, p = 0.41)", p: 0.41 });
    const t = lateNightTest({ cost: done, target: TARGET, nights: NIGHTS, schedule: SPLIT, today: "2026-12-12" });
    expect(t.earliest).toBeNull();
    expect(t.testing).toBeNull();
    expect(t.evenings).toEqual({});
    expect(t.line).toBe("Late-night test (in bed by 00:00 the night before a lift day): Late nights: no clear difference (+0.5% vs +0.9%, n 6 / 6, p = 0.41).");
  });

  it("gives no dates without a split, and nothing without a target", () => {
    const noSplit = lateNightTest({ cost: cost(7, 1), target: TARGET, nights: NIGHTS, schedule: new Map(), today: "2026-12-12" });
    expect(noSplit.earliest).toBeNull();
    expect(noSplit.testing).toBeNull();
    expect(noSplit.line).toContain("No split in Settings, so no dates.");
    const noTarget = lateNightTest({ cost: cost(0, 0), target: null, nights: NIGHTS, schedule: SPLIT, today: "2026-12-12" });
    expect(noTarget.line).toBe("Late-night test: needs a bedtime target (Settings → Goals).");
    expect(noTarget.testing).toBeNull();
  });

  it("prices both sides at once", () => {
    expect(bothSides(0, 0, 3, 0.2)).toBeCloseTo(1, 10);
    expect(bothSides(1, 0, 1, 0.3)).toBeCloseTo(0.3, 10);
    expect(bothSides(1, 1, 2, 0.5)).toBeCloseTo(0.5, 10);
    expect(bothSides(3, 0, 2, 0.9)).toBe(0);
  });

  it("replaces the bedtime pattern's line in the lab, and the note may call it on its earliest morning", () => {
    const t = lateNightTest({ cost: cost(7, 1), target: TARGET, nights: NIGHTS, schedule: SPLIT, today: "2026-12-12" });
    const unlocks = [
      { ...gate("pattern:bedtime_performance", "Bedtime the night before → performance?", 8, 10, "sessions with the bedtime before"), arrives: "2026-12-16" },
      { ...gate("pattern:sleep_performance", "Sleep before a session → performance?", 8, 10, "sessions with the night before recorded"), arrives: "2026-12-16" },
    ];
    const lab = labNotebook({ log: [], scan: null, unlocks, lateTest: t });
    expect(lab.testing.map((x) => x.key)).toEqual(["pattern:sleep_performance", "late_night"]);
    expect(lab.testing.find((x) => x.key === "late_night")).toMatchObject({ source: "experiment", callOn: "2026-12-22" });
    expect(lab.callDays).toContain("2026-12-22");
    expect(lab.callDays).toContain("2026-12-16"); // the pattern still runs; its gate still dates
    for (const x of lab.testing) expect(noteProblem({ note_md: `## Today's focus\n- ${x.line}` }, { through: "2026-12-11", callDays: lab.callDays, newFinding: null })).toBeNull();
    // Without the test (no split, or answered) the pattern's line is back.
    expect(labNotebook({ log: [], scan: null, unlocks, lateTest: null }).testing.map((x) => x.key)).toEqual(["pattern:bedtime_performance", "pattern:sleep_performance"]);
  });
});

describe("the late-night cost needs more than the wobble (ADR-085)", () => {
  const lift = (days: string[], e1: number[], typical = 1): LiftSummary => ({
    exercise: "Bench", exposures: days.map((d, i) => ({ day: d, e1rm: e1[i], flag: null })), signal: { typicalPct: typical },
  } as unknown as LiftSummary);
  const days = Array.from({ length: 13 }, (_, i) => addDays("2026-11-10", i));
  it("a difference past the wobble that chance explains is no clear difference", () => {
    // Late sessions average -0.5%, on-time +1.2%: 1.7 points apart, past the 1.5% bar, but the two sides overlap widely.
    const late = [4, -6, 3, -5, 2, -1], on = [6, -3, 5, -4, 3, 0.2];
    const e1: number[] = [100];
    const nights: Night[] = [];
    for (let i = 1; i < days.length; i++) {
      const isLate = i % 2 === 1;
      const pct = isLate ? late[(i - 1) / 2] : on[i / 2 - 1];
      e1.push(e1[i - 1] * (1 + pct / 100));
      nights.push(night(days[i], isLate ? "01:00" : "23:00"));
    }
    const c = lateCost([lift(days, e1)], nights, bedtimeTarget("23:30", [], "2026-12-10"));
    expect(c.late).toBe(COST_MIN_SIDE);
    expect(c.onTime).toBe(COST_MIN_SIDE);
    expect(Math.abs(c.latePct! - c.onTimePct!)).toBeGreaterThan(1.5);
    expect(c.p).toBeGreaterThan(0.1);
    expect(c.read).toBe("same");
    expect(c.line).toMatch(/^Late nights: no clear difference \(-0\.5% vs \+1\.2%, n 6 \/ 6, p = 0\.\d+\)$/);
    expect(c.sessions).toHaveLength(12);
  });
});
