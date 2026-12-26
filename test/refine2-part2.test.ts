/** Refine 2, Part 2 (ADR-058): Tonight, the late-night cost gate, bedtime by weekday, the one opt-in push. */
import { describe, expect, it } from "vitest";
import { bedtimeByWeekday, bedtimeTarget, commitmentBedtime, lastNight, lateCost, tonightView } from "@/lib/tonight";
import { eveningOf, pushDue } from "@/lib/push";
import type { Commitment, Night } from "@/lib/coach/types";
import type { LiftSummary } from "@/lib/coach/lifts";

const at = (iso: string) => new Date(iso);
// 2026-12-10 is EST (UTC-5).
const et = (day: string, hm: string) => at(`${day}T${hm}:00-05:00`);
const commit = (over: Partial<Commitment> = {}): Commitment => ({
  id: "c1", created_on: "2026-12-10", domain: "sleep", text: "Be in bed by 00:00 every night, Thu Dec 10 to Wed Dec 16.",
  target: "In bed by 00:00 on at least 5 of 7 nights, Dec 10-16", check_on: "2026-12-17", status: "open", status_source: null, outcome: null, area_id: null, ...over,
} as Commitment);
const night = (day: string, bed: string, hr = 7): Night => ({ day, total_sleep_hr: hr, sleep_start: bed });

describe("one bedtime target", () => {
  it("reads the time a commitment names", () => {
    expect(commitmentBedtime(commit())).toBe("00:00");
    expect(commitmentBedtime({ text: "Lights out before 11:30 pm", target: "" })).toBe("23:30");
    expect(commitmentBedtime({ text: "Hit 160 g protein", target: "" })).toBeNull();
  });
  it("a running bedtime commitment beats the goal; else the goal; a typo goal is none", () => {
    expect(bedtimeTarget("23:30", [commit()], "2026-12-10")).toMatchObject({ time: "00:00", source: "commitment" });
    expect(bedtimeTarget("23:30", [commit({ status: "done" })], "2026-12-10")).toMatchObject({ time: "23:30", source: "goal" });
    expect(bedtimeTarget("12:00", [], "2026-12-10")).toBeNull();
  });
});

describe("Tonight", () => {
  it("wind-down is 45 minutes before the target, across midnight", () => {
    const v = tonightView({ goalBedtime: "23:30", open: [commit()], evidence: { c1: { kind: "bedtime", counted: 2, hit: 1, need: 5, days: 7, status: null, line: "1 of 2 nights in bed by 00:00 so far" } as never }, tests: [], today: "2026-12-10", lifts: [], nights: [] });
    expect(v.target?.time).toBe("00:00");
    expect(v.windDown).toBe("23:15");
    expect(v.running?.line).toBe("1 of 2 nights in bed by 00:00 so far");
    expect(v.cost.line).toBeNull();
    expect(v.cost.waiting).toBe("needs 6 more after a late night and 6 more after an on-time night (sessions so far: 0 late, 0 on time)");
  });
  it("last night: the newest night in, by its evening, with minutes past the target", () => {
    const t = bedtimeTarget("23:30", [], "2026-12-10");
    const n = lastNight([night("2026-12-08", "2026-12-08T05:19:00Z"), night("2026-12-09", "2026-12-09T04:10:00Z")], t)!;
    expect(n.line).toBe("Night of Tue Dec 8: in bed 23:10, 20 min before 23:30");
    expect(n.late).toBe(false);
    expect(lastNight([], t)).toBeNull();
  });
});

describe("late-night cost", () => {
  const lift = (days: string[], e1: number[], typical = 1): LiftSummary => ({
    exercise: "Bench", exposures: days.map((d, i) => ({ day: d, e1rm: e1[i], flag: null })), signal: { typicalPct: typical },
  } as unknown as LiftSummary);
  const days = Array.from({ length: 13 }, (_, i) => `2026-11-${String(10 + i * 1).padStart(2, "0")}`);
  it("waits for 6 sessions on each side", () => {
    const c = lateCost([lift(days.slice(0, 5), [100, 101, 102, 103, 104])], [], bedtimeTarget("23:30", [], "2026-12-10"));
    expect(c.read).toBeNull();
    expect(c.line).toBeNull();
  });
  it("says worse only past the wobble", () => {
    // Alternate: late nights (bed 01:00) before a -3% session, on-time (23:00) before a +3% one.
    const e1: number[] = [100];
    for (let i = 1; i < days.length; i++) e1.push(e1[i - 1] * (i % 2 ? 0.97 : 1.03));
    const nights = days.slice(1).map((d, i) => night(d, i % 2 === 0 ? `${d}T06:00:00Z` : `${d}T04:00:00Z`));
    const c = lateCost([lift(days, e1)], nights, bedtimeTarget("23:30", [], "2026-12-10"));
    expect(c.late).toBe(6);
    expect(c.onTime).toBe(6);
    expect(c.read).toBe("worse");
    // Past the wobble and past chance (ADR-085): six a side perfectly apart is p ≈ 0.002 exactly (2 of 924 splits).
    expect(c.p).toBeLessThan(0.1);
    expect(c.line).toMatch(/^After a late night your lifts moved -3% vs \+3% after on-time nights \(n 6 \/ 6, p = 0\.00\d\)$/);
  });
});

describe("bedtime by weekday", () => {
  it("files a night under its evening and compares two 14-night windows", () => {
    const n = [night("2026-12-05", "2026-12-05T06:00:00Z"), night("2026-12-06", "2026-12-06T04:30:00Z"), night("2026-11-21", "2026-11-21T04:00:00Z")];
    const w = bedtimeByWeekday(n, "2026-12-09");
    expect(w.rows.find((r) => r.weekday === "Fri")).toMatchObject({ nNow: 1, nBefore: 1 });
    expect(w.rows.find((r) => r.weekday === "Sat")).toMatchObject({ nNow: 1, nBefore: 0 });
    expect(w.nNow).toBe(2);
    expect(w.spreadNow).toBeNull();
  });
});

describe("the bedtime push", () => {
  const base = { goalBedtime: "23:30", open: [commit()], testRunning: false, lastSentOn: null };
  it("is due only inside the wind-down window", () => {
    expect(pushDue({ ...base, now: et("2026-12-10", "23:10") })).toBeNull();
    expect(pushDue({ ...base, now: et("2026-12-10", "23:15") })).toEqual({ title: "Wind down", body: "In bed by 00:00. Screens off, lights low." });
    // Two schedule ticks wide: a fire 14 min late still sends (live fires land at :12, :27, :42), one at 30 doesn't.
    expect(pushDue({ ...base, now: et("2026-12-10", "23:44") })).not.toBeNull();
    expect(pushDue({ ...base, now: et("2026-12-10", "23:45") })).toBeNull();
  });
  it("at most one a night, and only while a bedtime commitment or test runs", () => {
    expect(pushDue({ ...base, now: et("2026-12-10", "23:20"), lastSentOn: "2026-12-10" })).toBeNull();
    expect(pushDue({ ...base, now: et("2026-12-10", "23:20"), open: [] })).toBeNull();
    expect(pushDue({ ...base, now: et("2026-12-10", "22:45"), open: [], testRunning: true })).not.toBeNull();
  });
  it("after midnight belongs to the evening before", () => {
    expect(eveningOf(et("2026-12-11", "00:30"))).toBe("2026-12-10");
    expect(eveningOf(et("2026-12-10", "22:00"))).toBe("2026-12-10");
    // a 01:00 target: wind-down 00:15 the next calendar day, still the evening of Dec 10
    const late = commit({ text: "In bed by 1:00 am", target: "" });
    expect(pushDue({ ...base, open: [late], now: et("2026-12-11", "00:20") })?.body).toBe("In bed by 01:00. Screens off, lights low.");
    expect(pushDue({ ...base, open: [late], now: et("2026-12-11", "00:20"), lastSentOn: "2026-12-10" })).toBeNull();
  });
});

describe("the service worker is reachable before sign-in", () => {
  it("proxy.ts leaves /sw.js alone (a service worker script behind a redirect can't register)", async () => {
    const { config } = await import("@/proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test("/sw.js")).toBe(false);
    expect(re.test("/")).toBe(true);
    expect(re.test("/settings/profile")).toBe(true);
  });
});
