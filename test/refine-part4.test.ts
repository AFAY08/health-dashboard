/** Refine brief Part 4 (ADR-055): the empty features start. Synthetic data only. */
import { describe, expect, it } from "vitest";
import { habitOffers } from "@/lib/coach/habit-offers";
import { targetOffers } from "@/lib/coach/targets";
import { addDays } from "@/lib/time";

const base = (o: Partial<Parameters<typeof habitOffers>[0]> = {}): Parameters<typeof habitOffers>[0] => ({
  today: "2026-12-10", areas: [], running: 0, snoozed: [], callMetric: null, callKey: "run_plan",
  sleep: { avg14: 7.2, target: 8, nights14: 13, bedtimeTarget: "00:00:00", bedNights14: 13, afterTarget14: 11 },
  protein: { target: 160, days: Array.from({ length: 10 }, (_, k) => ({ day: addDays("2026-11-30", k), value: k < 3 ? 170 : 120 })) },
  ...o,
});

describe("habit tests offered in the check-in", () => {
  it("offers at most 2 from the owner's own numbers, the call's area first", () => {
    const o = habitOffers(base({ callMetric: "bedtime_min", callKey: "coach:bedtime_min" }));
    expect(o.map((x) => x.key)).toEqual(["bedtime", "sleep"]);
    expect(o[0]).toMatchObject({ name: "In bed by 00:00", improves: "bedtime", auto: null, why: "11 of the last 13 nights started after 00:00" });
    // A run-the-plan call puts protein (it feeds the gym) first.
    expect(habitOffers(base()).map((x) => x.key)).toEqual(["protein", "bedtime"]);
    expect(habitOffers(base())[0]).toMatchObject({ name: "Protein 160 g", improves: "gym", auto: "protein", why: "Hit on 3 of the last 10 logged days" });
  });
  it("never while a test runs or the cap is reached; Not now hides one for 7 days; an existing habit isn't offered again", () => {
    expect(habitOffers(base({ running: 1 }))).toEqual([]);
    const three = ["a", "b", "c"].map((name) => ({ name, active: true, auto: null, verdict: "keep" as const }));
    expect(habitOffers(base({ areas: three }))).toEqual([]);
    expect(habitOffers(base({ snoozed: [{ key: "protein", until: "2026-12-17" }] })).map((x) => x.key)).toEqual(["bedtime", "sleep"]);
    expect(habitOffers(base({ snoozed: [{ key: "protein", until: "2026-12-10" }] })).map((x) => x.key)[0]).toBe("protein");
    expect(habitOffers(base({ areas: [{ name: "In bed by 00:00", active: false, auto: null, verdict: "drop" }] })).map((x) => x.key)).toEqual(["protein", "sleep"]);
  });
  it("waits while its target is up for review, so the check-in never asks opposite things", () => {
    expect(habitOffers(base({ reviewing: ["bedtime"] })).map((x) => x.key)).toEqual(["protein", "sleep"]);
  });
  it("rounds the sleep average in its reason", () => {
    const o = habitOffers(base({ sleep: { avg14: 7.142857, target: 8, nights14: 14, bedtimeTarget: null, bedNights14: 0, afterTarget14: null }, protein: { target: null, days: [] } }));
    expect(o[0].why).toBe("7.1 h a night over the last 14 nights vs your 8 h target");
  });
  it("needs enough data: no offer from a few nights or no target", () => {
    expect(habitOffers(base({ sleep: { avg14: 6, target: 8, nights14: 4, bedtimeTarget: null, bedNights14: 4, afterTarget14: 4 }, protein: { target: null, days: [] } }))).toEqual([]);
  });
});

describe("a lowered target can come back", () => {
  const days = (n: number, to = "2026-12-09") => Array.from({ length: n }, (_, k) => addDays(to, -(n - 1 - k)));
  const steps = days(28).map((day) => ({ day, value: 3000 }));
  const input = (reviewed: { target: string; value: string; choice: string; decided_on?: string | null }[]) =>
    ({ goals: { steps_target: 6500, sleep_target_hr: null, bedtime_target: null }, nights: [], steps, through: "2026-12-09", reviewed });
  it("28 days after Lower, if still hit on under 20% of the days since; Keep never asks again", () => {
    expect(targetOffers(input([{ target: "steps", value: "10000", choice: "lower", decided_on: "2026-11-20" }]))).toEqual([]);
    expect(targetOffers(input([{ target: "steps", value: "10000", choice: "lower", decided_on: "2026-11-11" }]))).toHaveLength(1);
    expect(targetOffers(input([{ target: "steps", value: "10000", choice: "lower", decided_on: "2026-10-01" },
      { target: "steps", value: "6500", choice: "keep", decided_on: "2026-11-01" }]))).toEqual([]);
  });
});
