/** Refine 2, Part 5 (ADR-061): Your week, the calendar feed, goal suggestions. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { feedEvents, icsFeed, icsText } from "@/lib/calendar";
import { goalSuggestions, reachChance, suggestDate, tCdf, SUGGEST_CAP_P } from "@/lib/coach/goal-suggest";
import { liftSummary } from "@/lib/coach/lifts";
import type { Commitment, SetRow } from "@/lib/coach/types";
import { addDays } from "@/lib/time";

const schedule = new Map([[1, "Upper"], [3, "Lower"], [5, "Upper"]]);   // Mon, Wed, Fri
const commit = (o: Partial<Commitment>): Commitment => ({ id: "c1", created_on: "2026-12-07", domain: "sleep", text: "In bed by 00:00 every night", target: "", check_on: "2026-12-14", status: "open", status_source: null, outcome: null, area_id: null, ...o });

describe("the calendar feed", () => {
  it("has the sessions (all day) and each night's bedtime, a midnight target on the next day", () => {
    const ev = feedEvents({ today: "2026-12-10", schedule, goalBedtime: "23:30", open: [commit({})] });
    expect(ev.find((e) => e.uid === "session-2026-12-11")).toEqual({ uid: "session-2026-12-11", summary: "Lift: Upper", day: "2026-12-11" });
    // The commitment's 00:00 runs through its check morning, then the goal's 23:30.
    expect(ev.find((e) => e.uid === "bed-2026-12-10")).toMatchObject({ day: "2026-12-11", startMin: 0 });
    expect(ev.find((e) => e.uid === "bed-2026-12-15")).toMatchObject({ day: "2026-12-15", startMin: 23 * 60 + 30 });
    expect(ev.some((e) => e.uid === "bed-2026-12-09")).toBe(false);
  });
  it("is valid iCalendar with CRLF lines, folded at 75 octets, and carries nothing else", () => {
    const ics = icsFeed(feedEvents({ today: "2026-12-10", schedule, goalBedtime: "23:30", open: [] }), new Date("2026-12-10T15:00:00Z"));
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics).toContain("DTSTART;TZID=America/New_York:20261210T233000");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261211");
    expect(ics).not.toMatch(/finance|business|goal|\$|lb|kg|e1rm/i);
    expect(icsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
  });
  it("the feed route is reachable without a session and never reads money, business or goals", async () => {
    const { config } = await import("@/proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test("/api/calendar/cal_x.ics")).toBe(false);
    expect(re.test("/settings/profile")).toBe(true);
    const src = readFileSync("src/app/api/calendar/[file]/route.ts", "utf8");
    expect(src).not.toMatch(/finance|business|life_goals|lib\/desk/);
  });
});

describe("goal suggestions", () => {
  it("t distribution and the chance a session reaches a target", () => {
    expect(tCdf(0, 5)).toBeCloseTo(0.5, 6);
    expect(tCdf(2.015, 5)).toBeCloseTo(0.95, 3);
    expect(tCdf(-2.015, 5)).toBeCloseTo(0.05, 3);
    const pts = [0, 7, 14, 21].map((x, i) => ({ x, y: 200 + 5 * i + (i % 2 ? 1 : -1) }));
    expect(reachChance(pts, 49, 200)!).toBeGreaterThan(0.95);
    expect(reachChance(pts, 49, 300)!).toBeLessThan(0.05);
    expect(reachChance(pts.slice(0, 3), 49, 220)).toBeNull();
  });
  it("dates the goal at the end of the month four weeks out", () => {
    expect(suggestDate("2026-12-10")).toBe("2027-01-31");
    expect(suggestDate("2026-12-01")).toBe("2026-12-31");
  });

  const program = [{ day_name: "Upper", exercise: "Bench" }, { day_name: "Upper", exercise: "Row" }];
  const set = (day: string, ex: string, w: number, reps: number, i: number): SetRow => ({ session_id: `s${i}`, day, day_name: "Upper", exercise: ex, exercise_order: 1, set_no: 1,
    weight: w, reps, rir: 2, is_warmup: false, rest_min: null, e1rm: Math.round(w * (1 + (reps + 2) / 30) * 10) / 10 });
  const rising = ["2026-11-23", "2026-11-27", "2026-12-02", "2026-12-08"].map((d, i) => set(d, "Bench", 185 + 5 * i, 6, i));

  it("offers a heavier goal at the lifter's reps, likely but never above 90%, and leaves lifts with a goal alone", () => {
    const lifts = [liftSummary(rising, "Bench", undefined)];
    const s = goalSuggestions({ lifts, goals: [], today: "2026-12-10", program, schedule });
    expect(s.offers).toHaveLength(1);
    const o = s.offers[0];
    expect(o.reps).toBe(6);
    expect(o.weight).toBeGreaterThan(200);
    expect(o.p).toBeGreaterThanOrEqual(0.6);
    expect(o.p).toBeLessThanOrEqual(SUGGEST_CAP_P);
    expect(o.line).toMatch(/^Bench \d+ × 6 by Jan 31: about \d+% likely at your rate$/);
    expect(goalSuggestions({ lifts, goals: [{ exercise: "Bench" }], today: "2026-12-10", program, schedule }).offers).toEqual([]);
  });
  it("offers nothing below the rate gate, and says what it waits for", () => {
    const lifts = [liftSummary(rising.slice(0, 2), "Bench", undefined), liftSummary([], "Row", undefined)];
    const s = goalSuggestions({ lifts, goals: [], today: "2026-12-10", program, schedule });
    expect(s.offers).toEqual([]);
    expect(s.waiting).toBe("No goal to suggest yet: a lift needs 4 sessions over 14 days with e1RM rising. Closest: Bench, 2 more sessions, Dec 14 at the earliest.");
  });
  it("never offers more jumps than the lift's days left", () => {
    const steep = ["2026-11-23", "2026-11-27", "2026-12-02", "2026-12-08"].map((d, i) => set(d, "Bench", 150 + 20 * i, 6, i));
    const once = new Map([[5, "Upper"]]);
    const o = goalSuggestions({ lifts: [liftSummary(steep, "Bench", undefined)], goals: [], today: addDays("2026-12-10", 0), program, schedule: once }).offers[0];
    // Fridays from Dec 10 through Jan 31: 8 Bench days, so at most 8 jumps of 5 lb.
    expect(o.weight).toBeLessThanOrEqual(210 + 8 * 5);
  });
});
