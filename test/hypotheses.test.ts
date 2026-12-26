import { describe, expect, it } from "vitest";
import { fiberFact, proteinDayGap, weekdayBedFacts } from "@/lib/coach/hypotheses";

// Synthetic: Friday evenings are the latest.
const rows = [
  { weekday: "Mon", now: 1410, before: 1420, nNow: 2, nBefore: 1 }, { weekday: "Tue", now: 1415, before: 1400, nNow: 2, nBefore: 1 },
  { weekday: "Wed", now: 1420, before: 1405, nNow: 2, nBefore: 1 }, { weekday: "Thu", now: 1425, before: 1410, nNow: 2, nBefore: 1 },
  { weekday: "Fri", now: 1470, before: null, nNow: 2, nBefore: 0 }, { weekday: "Sat", now: 1412, before: null, nNow: 2, nBefore: 0 },
  { weekday: "Sun", now: 1395, before: 1400, nNow: 2, nBefore: 1 },
];

describe("the coach's hypotheses on the day they apply (ADR-074)", () => {
  it("Tonight names the evening's weekday when it is the latest or earliest, with its n", () => {
    const f = weekdayBedFacts(rows);
    expect(f.Fri).toBe("Fridays are your latest bedtime (00:30 median, n = 2, last 14 nights)");
    expect(f.Sun).toMatch(/^Sundays are your earliest bedtime \(23:15 median, n = 2/);
    expect(f.Tue).toBeNull();
  });
  it("needs 2 nights a weekday and 3 weekdays to compare; a tie is no finding", () => {
    expect(weekdayBedFacts(rows.map((r) => ({ ...r, nNow: r.weekday === "Fri" ? 1 : r.nNow }))).Fri).toBeNull();
    expect(Object.values(weekdayBedFacts(rows.slice(0, 2))).every((x) => x === null)).toBe(true);
    expect(weekdayBedFacts(rows.map((r) => (r.weekday === "Thu" ? { ...r, now: 1470 } : r))).Fri).toBeNull();
  });
  it("protein: training vs rest days over complete days only, each side with its n", () => {
    const n = (day: string, protein: number | null, status = "complete") => ({ day, protein, kcal: null, overridden: false, status });
    const nut = [n("2026-12-03", 150), n("2026-12-04", 130, "incomplete"), n("2026-12-05", 170), n("2026-12-06", 180),
      n("2026-12-07", 140), n("2026-12-08", 160), n("2026-12-09", 160), n("2026-12-10", 130)];
    const trained = new Set(["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-10"]);
    const g = proteinDayGap(nut, trained, "2026-12-10", "2026-11-27");
    expect(g.line).toBe("Protein on training days: 145 g average (n = 4); rest days: 170 g (n = 3), last 14 days");
    expect(proteinDayGap(nut.slice(0, 2), trained, "2026-12-10", "2026-11-27").line).toMatch(/too early, needs 2 fully logged days of each \(have 1 and 0/);
    expect(g.line).not.toMatch(/eat|should|add|aim/i);   // facts only, no food advice
    const t = proteinDayGap(nut, trained, "2026-12-10", "2026-11-27", 155).line;
    expect(t).toBe("Protein on training days: 145 g average (n = 4); rest days: 170 g (n = 3), last 14 days; target 155 g: training days 10 g under");
    expect(t).not.toMatch(/eat|should|add|aim/i);
  });
});

describe("fiber vs the reference intake (ADR-081)", () => {
  // Synthetic: fourteen logged days, one gap.
  const logged: [string, number][] = [["2026-11-27", 20], ["2026-11-28", 14], ["2026-11-29", 16], ["2026-11-30", 18], ["2026-12-01", 20],
    ["2026-12-02", 22], ["2026-12-03", 24], ["2026-12-05", 26], ["2026-12-06", 28], ["2026-12-07", 30], ["2026-12-08", 18],
    ["2026-12-09", 20], ["2026-12-10", 22], ["2026-12-11", 32]];
  const fiber = logged.map(([day, value]) => ({ day, value }));
  const nut = (incomplete: string[] = []) => logged.map(([day]) => ({ day, protein: 150, kcal: null, overridden: false, status: incomplete.includes(day) ? "incomplete" : "complete" }));
  it("averages the last 14 days' fully logged days and says how many reached the reference", () => {
    const f = fiberFact(fiber, nut(), "2026-12-11", "2026-11-27");
    expect(f).toMatchObject({ avg: 22.3, n: 13, reference: 38, daysAtReference: 0, high: 32 });
    expect(f.line).toBe("Fiber: 22.3 g a day logged (n = 13 fully logged days, last 14; highest 32 g); reference intake 38 g, reached on 0 of 13. Foods without fiber data count as 0, so part of a low number can be logging");
    expect(f.line).not.toMatch(/eat|should|kcal|calorie/i);
  });
  it("leaves out incomplete days and waits for 7", () => {
    expect(fiberFact(fiber, nut(["2026-12-11"]), "2026-12-11", "2026-11-27").high).toBe(30);
    const f = fiberFact(fiber.slice(-5), nut(), "2026-12-11", "2026-11-27");
    expect(f).toMatchObject({ avg: null, n: 5 });
    expect(f.line).toBe("Fiber: too early, needs 7 fully logged days (have 5, last 14 days)");
  });
  it("at or over the reference drops the logging caveat", () => {
    const f = fiberFact(fiber.map((x) => ({ ...x, value: 40 })), nut(), "2026-12-11", "2026-11-27");
    expect(f).toMatchObject({ avg: 40, daysAtReference: 13 });
    expect(f.line).not.toMatch(/logging/);
  });
});
