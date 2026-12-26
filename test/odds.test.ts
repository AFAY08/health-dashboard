/** Commitments priced from the lifter's own data (ADR-084): the chance, the ladder, the step, the submit's check. */
import { describe, expect, it } from "vitest";
import { commitmentEvidence, commitmentRule } from "@/lib/coach/commitments";
import { atLeast, commitmentOdds, commitmentOddsProblem, dayRate, kindOdds, oddsContext, pct, recentDays } from "@/lib/coach/odds";
import type { Commitment, Night } from "@/lib/coach/types";
import { addDays } from "@/lib/time";

// A night is keyed by the day you wake up; December in New York is UTC-5. "00:20" → that wake day at 05:20Z,
// "23:50" → the evening before, which is the wake day at 04:50Z.
const utc = (day: string, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h >= 12 ? `${addDays(day, -1)}T${String((h + 5) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`
    : `${day}T${String(h + 5).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
};
const nightsOf = (end: string, beds: string[], hours = 7.5): Night[] =>
  beds.map((b, k) => { const day = addDays(end, -(beds.length - 1 - k)); return { day, sleep_start: utc(day, b), total_sleep_hr: hours } as Night; });
const data = (nights: Night[], today: string, steps: { day: string; value: number }[] = [], protein: { day: string; value: number }[] = []) => ({ nights, steps, protein, today });
const commitment = (over: Partial<Commitment>): Commitment => ({
  id: "c1", created_on: "2026-12-13", domain: "sleep", text: "Be in bed on time.", target: "", check_on: "2026-12-20", status: "open",
  status_source: null, outcome: null, area_id: null, lifter_reason: null, ...over,
} as Commitment);

// Synthetic: in bed after midnight most nights (00:20), by 00:00 on 2 of 14.
const LATE = Array.from({ length: 14 }, (_, k) => (k % 7 === 0 ? "23:50" : "00:20"));

describe("the chance of a commitment at the lifter's own rate", () => {
  it("is a binomial tail at a rate pulled half a day toward a coin flip", () => {
    expect(atLeast(5, 7, 0.5)).toBeCloseTo(29 / 128, 10);
    expect(atLeast(0, 7, 0.1)).toBe(1);
    expect(atLeast(8, 7, 0.9)).toBe(0);
    expect(dayRate(2, 14)).toBeCloseTo(2.5 / 15, 10);
    expect(dayRate(0, 14)).toBeGreaterThan(0); // 0 of 14 is unlikely, never impossible
    expect([pct(0.002), pct(0.384), pct(0.999)]).toEqual(["under 1%", "38%", "over 99%"]);
  });
  it("5 of 7 nights by 00:00 when 2 of 14 were: under 1%, the step is 00:20", () => {
    const recent = recentDays(data(nightsOf("2026-12-12", LATE), "2026-12-13"), "2026-12-12");
    const k = kindOdds("bedtime", 720, recent);
    expect(k.goal).toMatchObject({ value: "00:00", hit: 2, counted: 14 });
    expect(k.goal!.chance).toBeLessThan(0.01);
    expect(k.rungs.map((r) => r.value)).toEqual(["00:00", "00:10", "00:20"]);
    expect(k.step).toMatchObject({ value: "00:20", label: "in bed by 00:20", target: "In bed by 00:20 on at least 5 of 7 nights", hit: 14 });
    expect(k.line).toBe("Bedtime: in bed by 00:00 on 2 of the last 14 nights (5 of 7 at that rate: under 1%). The step: in bed by 00:20 on 14 of the last 14 nights (5 of 7 at that rate: over 99%).");
  });
  it("the goal is the step when it is already within reach", () => {
    const recent = recentDays(data(nightsOf("2026-12-12", Array(14).fill("23:30")), "2026-12-13"), "2026-12-12");
    const k = kindOdds("bedtime", 720, recent);
    expect(k.step).toBe(k.goal);
    expect(k.line).toMatch(/The goal is within reach: commit to it\.$/);
  });
  it("no step within 3 hours: fewer nights or none; too few nights: no price at all", () => {
    const far = recentDays(data(nightsOf("2026-12-12", Array(14).fill("04:00")), "2026-12-13"), "2026-12-12");
    const k = kindOdds("bedtime", 720, far);
    expect(k.step).toBeNull();
    expect(k.rungs.at(-1)!.value).toBe("03:00");
    expect(k.line).toMatch(/No step up to in bed by 03:00 reaches 25%: commit to fewer nights, or none\.$/);
    const thin = recentDays(data(nightsOf("2026-12-12", Array(5).fill("23:30")), "2026-12-13"), "2026-12-12");
    expect(kindOdds("bedtime", 720, thin).line).toBe("Bedtime: too few nights with data to price a commitment (5 of 14, needs 7).");
  });
  it("sleep hours step down by a quarter hour, steps by a thousand; protein is never laddered", () => {
    const nights = nightsOf("2026-12-12", Array(14).fill("23:00"), 7.6);
    const days = Array.from({ length: 14 }, (_, k) => addDays("2026-11-29", k));
    const d = data(nights, "2026-12-13", days.map((day) => ({ day, value: 9500 })), days.map((day, k) => ({ day, value: k < 4 ? 150 : 140 })));
    const recent = recentDays(d, "2026-12-12");
    expect(kindOdds("sleep", 8, recent).step?.target).toBe("7.5 h of sleep on at least 5 of 7 nights");
    expect(kindOdds("steps", 12500, recent).rungs.map((r) => r.value)).toEqual(["12500", "12000", "11000", "10000", "9000"]);
    expect(kindOdds("steps", 12500, recent).step?.target).toBe("9,000 steps on at least 5 of 7 days");
    const p = kindOdds("protein", 154, recent);
    expect(p.step).toBeNull();
    expect(p.line).toMatch(/Protein comes from the diet plan: never a step below it\.$/);
    expect(kindOdds("bedtime", null, recent).line).toBe("Bedtime: no goal set, nothing to step toward.");
  });
  it("every step's target scores as the same rule and passes the submit's check", () => {
    const nights = nightsOf("2026-12-12", LATE, 7.2);
    const days = Array.from({ length: 14 }, (_, k) => addDays("2026-11-29", k));
    const odds = oddsContext({ goals: { bedtime_target: "00:00:00", sleep_target_hr: 8, steps_target: 13000 }, protein: 154,
      data: data(nights, "2026-12-13", days.map((day) => ({ day, value: 7000 + (day.charCodeAt(9) % 5) * 800 })), []), through: "2026-12-12", open: [], evidence: {} });
    const steps = odds.kinds.flatMap((k) => (k.step ? [k.step] : []));
    expect(steps.length).toBe(3);
    for (const s of steps) {
      const kind = odds.kinds.find((k) => k.step === s)!.kind;
      const rule = commitmentRule({ text: "x", target: s.target });
      expect(rule?.kind).toBe(kind);
      expect(commitmentOddsProblem([{ text: "Hold the step.", target: `${s.target}, Dec 13-19`, check_on: "2026-12-20" }], odds, "2026-12-12")).toBeNull();
    }
  });
});

describe("open commitments carry their odds", () => {
  it("the chance when it was made and to finish now, from what it still needs of the days left", () => {
    const nights = nightsOf("2026-12-11", Array.from({ length: 16 }, (_, k) => (k % 7 === 0 ? "23:50" : "00:20")));
    const d = data(nights, "2026-12-12");
    const c = commitment({ created_on: "2026-12-10", text: "Be in bed by 00:00 every night, Thu Dec 10 to Wed Dec 16.", target: "In bed by 00:00 on at least 5 of 7 nights, Dec 10-16", check_on: "2026-12-17" });
    const ev = commitmentEvidence(c, { ...d, lifts: new Map() });
    expect(ev).toMatchObject({ counted: 1, hit: 0, need: 5 });
    const o = commitmentOdds(c, ev, d, recentDays(d, "2026-12-11"))!;
    expect(o.atStart).toBeLessThan(0.01);
    expect(o.now).toBeLessThan(0.01);
    expect(o.line).toBe("Under 1% to finish at your recent rate: needs 5 of the 6 nights left; set at under 1%");
  });
  it("done is 1, can't-be-met is 0, a lift commitment is not priced", () => {
    const nights = nightsOf("2026-12-11", Array(16).fill("23:30"));
    const d = data(nights, "2026-12-12");
    const done = commitment({ created_on: "2026-12-05", target: "In bed by 00:00 on at least 3 of 7 nights, Dec 5-11", check_on: "2026-12-12" });
    expect(commitmentOdds(done, commitmentEvidence(done, { ...d, lifts: new Map() }), d, recentDays(d, "2026-12-11"))).toMatchObject({ now: 1, line: expect.stringMatching(/^Done; set at /) });
    const gone = commitment({ created_on: "2026-12-05", target: "In bed by 22:00 on at least 7 of 7 nights, Dec 5-11", check_on: "2026-12-12" });
    expect(commitmentOdds(gone, commitmentEvidence(gone, { ...d, lifts: new Map() }), d, recentDays(d, "2026-12-11"))?.now).toBe(0);
    expect(commitmentOdds(commitment({ text: "Beat 185 × 7/4 on Bench" }), { kind: "lift", counted: 0, hit: 0, need: 1, days: 1, status: null, line: "" }, d, recentDays(d, "2026-12-11"))).toBeNull();
  });
});

describe("the submit prices each new commitment", () => {
  const odds = oddsContext({ goals: { bedtime_target: "00:00:00", sleep_target_hr: 8, steps_target: null }, protein: null,
    data: data(nightsOf("2026-12-12", LATE), "2026-12-13"), through: "2026-12-12", open: [], evidence: {} });
  const ask = (target: string, text = "Be in bed on time.") => commitmentOddsProblem([{ text, target, check_on: "2026-12-20" }], odds, "2026-12-12");
  it("refuses one under 5% and names the step", () => {
    expect(ask("In bed by 00:00 on at least 5 of 7 nights, Dec 13-19")).toBe(
      'coach.commitments[0] needs 5 of 7 nights in bed by 00:00: at the last 14 days (2 of 14 nights) its chance is under 1% (ADR-084). Commit to the step in coach.odds ("In bed by 00:20 on at least 5 of 7 nights": over 99%), fewer nights, or none');
  });
  it("accepts the step, fewer nights when that is reachable, and what it can't price", () => {
    expect(ask("In bed by 00:30 on at least 5 of 7 nights, Dec 13-19")).toBeNull();
    expect(ask("In bed by 00:00 on at least 1 of 7 nights, Dec 13-19")).toBeNull();
    expect(ask("", "Beat 185 × 7/4 on Bench at the Posterior session on Tue Dec 15")).toBeNull();
    expect(ask("Stretch after each session")).toBeNull();
    expect(commitmentOddsProblem([{ text: "x", target: "In bed by 00:00 on at least 5 of 7 nights" }], odds, "2026-12-12")).toBeNull(); // no check date: the parser refuses it first
    expect(commitmentOddsProblem([{ text: "x", target: "In bed by 00:00 on 7 of 7 nights", check_on: "2026-12-20" }], null, "2026-12-12")).toBeNull();
  });
});
