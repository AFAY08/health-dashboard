import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { targetOffers, type TargetInput } from "@/lib/coach/targets";
import { addDays } from "@/lib/time";

const through = "2026-12-28";
const days = (n: number) => Array.from({ length: n }, (_, i) => addDays(through, -i));
const base = (o: Partial<TargetInput>): TargetInput => ({
  goals: { steps_target: 10000, sleep_target_hr: 8, bedtime_target: "22:30:00" }, nights: [], steps: [], through, reviewed: [], ...o });
const nightAt = (day: string, hr: number, hhmm: string) => ({ day, total_sleep_hr: hr,
  sleep_start: `${hhmm < "12:00" ? day : addDays(day, -1)}T${hhmm}:00-05:00` });

describe("Targets nobody hits (ADR-050)", () => {
  it("offers steps hit on under 20% of 28 days, lowered to the median rounded down to 500", () => {
    const steps = days(28).map((day, i) => ({ day, value: i < 3 ? 11000 : 6800 }));
    const [o] = targetOffers(base({ steps }));
    expect(o).toMatchObject({ key: "steps", hit: 3, counted: 28, lowerTo: "6500", lowerShown: "6,500 steps", lowerLabel: "Lower to 6,500 steps", value: "10000" });
  });
  it("no offer at 20% or more, under 20 counted days, or once decided", () => {
    expect(targetOffers(base({ steps: days(28).map((day, i) => ({ day, value: i < 6 ? 11000 : 5000 })) }))).toEqual([]);
    expect(targetOffers(base({ steps: days(19).map((day) => ({ day, value: 5000 })) }))).toEqual([]);
    const steps = days(28).map((day) => ({ day, value: 5000 }));
    expect(targetOffers(base({ steps, reviewed: [{ target: "steps", value: "12000", choice: "keep" }] }))).toEqual([]);
  });
  it("ignores days outside the 28", () => {
    const steps = [...days(28).map((day) => ({ day, value: 12000 })), ...Array.from({ length: 40 }, (_, i) => ({ day: addDays(through, -30 - i), value: 100 }))];
    expect(targetOffers(base({ steps }))).toEqual([]);
  });
  it("sleep: one night per day (the longest), lowered to the median in quarter hours", () => {
    const nights = days(28).flatMap((day) => [nightAt(day, 6.6, "23:40"), { day, total_sleep_hr: 0.5, sleep_start: null }]);
    const offers = targetOffers(base({ nights, goals: { steps_target: null, sleep_target_hr: 8, bedtime_target: null } }));
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ key: "sleep", counted: 28, hit: 0, lowerTo: "6.5", lowerShown: "6.5 h" });
  });
  it("bedtime: later to the median, rounded up to 15 minutes, across midnight", () => {
    const nights = days(28).map((day, i) => nightAt(day, 7.5, i % 2 ? "00:20" : "00:05"));
    const [o] = targetOffers(base({ nights, goals: { steps_target: null, sleep_target_hr: null, bedtime_target: "22:30:00" } }));
    expect(o).toMatchObject({ key: "bedtime", value: "22:30", lowerTo: "00:15", lowerShown: "00:15", lowerLabel: "Move to 00:15" });
  });
  it("no target set: nothing offered", () => {
    expect(targetOffers(base({ goals: { steps_target: null, sleep_target_hr: null, bedtime_target: null },
      steps: days(28).map((day) => ({ day, value: 10 })) }))).toEqual([]);
  });
  it("protein is never offered (the diet app owns it), and the badge counts the same list", () => {
    const src = fs.readFileSync("src/lib/coach/targets.ts", "utf8");
    expect(src).not.toMatch(/protein_g|protein_target/);
    const q = fs.readFileSync("src/lib/queries/coach.ts", "utf8");
    // The badge runs the same targetOffers over the same tables and the same excluded nights as loadCoachRaw.
    expect(q).toMatch(/targetOffers\(\{/);
    for (const t of ["coach_goals", "coach_target_reviews", "metrics_counted", "sleep_sessions", "data_flags"]) expect(q).toContain(`from("${t}")`);
    expect(q).toMatch(/through = addDays\(localToday\(\), -1\)|addDays\(localToday\(\), -1\)/);
    const idx = fs.readFileSync("src/lib/coach/index.ts", "utf8");
    expect(idx).toMatch(/targetOffers\(\{ goals: raw\.goals, nights: raw\.nights, steps: raw\.steps, through: raw\.through, reviewed: raw\.targetReviews \?\? \[\] \}\)/);
  });
});
