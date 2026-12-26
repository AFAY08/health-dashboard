/** Part 1 of the 2026-12-10 brief (ADR-045): commitments scored from data, recovery only for its own session, the calendar, workout length. Synthetic data. */
import { describe, expect, it } from "vitest";
import { bedtimeAfterNoon, commitmentEvidence, effectiveStatus, isLoggingChore, namedRange } from "@/lib/coach/commitments";
import { sameQuestion } from "@/lib/analysis/submit";
import { adherence } from "@/lib/coach/adherence";
import { calendar14, dayLabel } from "@/lib/time";
import { sessionMinutes } from "@/lib/workout";
import type { Commitment } from "@/lib/coach/types";

const bedCommit: Commitment = {
  id: "c1", created_on: "2026-11-27", domain: "sleep", text: "Be in bed by 23:30 ET, with the tracker on every night.",
  target: "In-bed start before 23:30 ET on at least 4 of 6 nights Nov 27 to Dec 2, and 6 of 6 nights tracked", check_on: "2026-12-03",
  status: "done", status_source: "lifter", outcome: null, area_id: null,
};
// Night keyed by the day you wake: bed at 00:12 ET on Dec 1 → day Dec 1. "Nights Nov 27 to Dec 2" are the nights that
// start on those evenings, i.e. the wake days Nov 28 to Dec 3 (refine 2, Part 0: the window used to be a day early).
const night = (day: string, bedUtc: string) => ({ day, total_sleep_hr: 8, sleep_start: bedUtc });
const nights = [
  night("2026-11-28", "2026-11-28T04:10:00Z"), night("2026-11-29", "2026-11-29T05:20:00Z"), night("2026-11-30", "2026-11-30T04:40:00Z"),
  night("2026-12-01", "2026-12-01T05:01:00Z"), night("2026-12-02", "2026-12-02T05:12:00Z"), night("2026-12-03", "2026-12-03T05:30:00Z"),
];

describe("commitments are scored from data", () => {
  it("bed by 23:30: the data says 1 of 6 nights, so it was missed whatever was tapped", () => {
    const ev = commitmentEvidence(bedCommit, { nights, steps: [], protein: [], today: "2026-12-10" })!;
    expect(ev.kind).toBe("bedtime");
    expect(ev.line).toBe("Your data says 1 of 6 nights in bed by 23:30 (needs 4)");
    expect(ev.status).toBe("missed");
    // The record counts the data, the lifter's own Done included (ADR-073); the mark stays on the row.
    expect(effectiveStatus(bedCommit, ev)).toBe("missed");
    expect(effectiveStatus({ ...bedCommit, status: "skipped" }, null)).toBe("skipped");   // no data verdict: the mark stands
    expect(effectiveStatus({ ...bedCommit, status: "open", status_source: null }, ev)).toBe("missed");
  });
  it("can't decide while the window is open and the goal is still reachable", () => {
    const ev = commitmentEvidence({ ...bedCommit, status: "open" }, { nights: nights.slice(0, 2), steps: [], protein: [], today: "2026-11-29" })!;
    expect(ev.status).toBeNull();
  });
  it("no data yet says when the first night arrives (a commitment made today)", () => {
    const c: Commitment = { ...bedCommit, id: "c9", created_on: "2026-12-10", text: "Be in bed by 00:00 every night, Thu Dec 10 to Wed Dec 16.",
      target: "In bed by 00:00 on at least 5 of 7 nights, Dec 10-16", check_on: "2026-12-17", status: "open", status_source: null };
    // The night of Thu Dec 10 is the wake day Fri Dec 11: the phone's file for Dec 11 carries it that morning.
    const ev = commitmentEvidence(c, { nights: [], steps: [], protein: [], today: "2026-12-11" })!;
    expect(ev).toMatchObject({ kind: "bedtime", counted: 0, firstArrives: "2026-12-11" });
    expect(ev.line).toBe("No data yet for nights in bed by 00:00: the first arrives Fri Dec 11");
    // Once that day has passed with nothing in, no date is promised.
    const late = commitmentEvidence(c, { nights: [], steps: [], protein: [], today: "2026-12-12" })!;
    expect(late.firstArrives).toBeUndefined();
    expect(late.line).toBe("No data yet for nights in bed by 00:00");
    // The night just slept counts the morning it lands (in bed 00:14: a miss).
    const inToday = commitmentEvidence(c, { nights: [{ day: "2026-12-11", total_sleep_hr: 7.7, sleep_start: "2026-12-11T05:10:00Z" }], steps: [], protein: [], today: "2026-12-11" })!;
    expect(inToday).toMatchObject({ counted: 1, hit: 0, status: null });
    expect(inToday.line).toBe("Your data says 0 of 1 nights in bed by 00:00 (needs 5)");
  });
  it("a day's steps still arrive with the next morning's file", () => {
    const c = { ...bedCommit, text: "Walk 8,000 steps a day", target: "5 of 7 days Dec 11 to Dec 17", status: "open" as const, status_source: null };
    expect(commitmentEvidence(c, { nights: [], steps: [], protein: [], today: "2026-12-11" })!.firstArrives).toBe("2026-12-12");
  });
  it("steps and protein", () => {
    const c = { ...bedCommit, text: "Walk 8,000 steps a day", target: "5 of 7 days Dec 1 to Dec 7", status: "open" as const, status_source: null };
    const steps = Array.from({ length: 7 }, (_, k) => ({ day: `2026-12-0${k + 1}`, value: k < 5 ? 9000 : 4000 }));
    expect(commitmentEvidence(c, { nights: [], steps, protein: [], today: "2026-12-10" })).toMatchObject({ kind: "steps", hit: 5, need: 5, status: "done" });
  });
  it("logging chores are not commitments and stay out of the rate; old ones too", () => {
    expect(isLoggingChore({ text: "Weigh in every morning after the bathroom" })).toBe(true);
    expect(isLoggingChore({ text: "Wear the watch to bed every night" })).toBe(true);
    expect(isLoggingChore({ text: "Log the first Anterior session with RIR" })).toBe(true);
    expect(isLoggingChore({ text: "Be in bed by 23:30" })).toBe(false);
    const a = adherence([bedCommit], "2026-12-09", { nights, steps: [], protein: [], today: "2026-12-10" });
    expect(a.doneRate).toBeNull();                                    // created before scoring began
    expect(a.evidence.c1.line).toMatch(/1 of 6/);
  });
});

describe("the reviewer's cases", () => {
  it("bedtimes after midnight", () => {
    expect(bedtimeAfterNoon(23, 30, undefined)).toBe(690);
    expect(bedtimeAfterNoon(12, 30, "am")).toBe(750);
    expect(bedtimeAfterNoon(11, 30, "pm")).toBe(690);
    expect(bedtimeAfterNoon(0, 30, undefined)).toBe(750);
    expect(bedtimeAfterNoon(1, 0, undefined)).toBe(780);
    const c = { ...bedCommit, text: "In bed by 12:30 am", target: "3 of 3 nights Dec 1 to Dec 3", status: "open" as const, status_source: null };
    const n = ["2026-12-02", "2026-12-03", "2026-12-04"].map((d) => night(d, `${d}T05:15:00Z`));   // 00:15 ET, the nights of Dec 1-3
    expect(commitmentEvidence(c, { nights: n, steps: [], protein: [], today: "2026-12-10" })).toMatchObject({ hit: 3, status: "done" });
  });
  it("the target decides what is scored: 'Lights out by 23:00' with '8 h or more on 4 of 5 nights' scores sleep hours", () => {
    const c = { ...bedCommit, text: "Lights out by 11:00 PM", target: "8 h or more on 4 of 5 nights Dec 1 to Dec 5", status: "open" as const, status_source: null };
    const n = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].map((d, k) => ({ ...night(d, `${d}T05:15:00Z`), total_sleep_hr: k < 4 ? 8.2 : 7 }));
    expect(commitmentEvidence(c, { nights: n, steps: [], protein: [], today: "2026-12-10" })).toMatchObject({ kind: "sleep", hit: 4, need: 4, status: "done" });
    // A bedtime in the target still scores the bedtime.
    const b = { ...c, target: "In bed by 23:00 on 4 of 5 nights Dec 1 to Dec 5" };
    expect(commitmentEvidence(b, { nights: n, steps: [], protein: [], today: "2026-12-10" })!.kind).toBe("bedtime");
  });
  it("'at least 8,000 steps' is a threshold, not a count of days", () => {
    const c = { ...bedCommit, text: "Walk more", target: "at least 8,000 steps a day Dec 1 to Dec 14", status: "open" as const, status_source: null };
    const steps = Array.from({ length: 14 }, (_, k) => ({ day: `2026-12-${String(k + 1).padStart(2, "0")}`, value: 9000 }));
    expect(commitmentEvidence(c, { nights: [], steps, protein: [], today: "2026-12-20" })).toMatchObject({ need: 14, hit: 14, status: "done" });
  });
  it("a gap in the data is never a miss", () => {
    const c = { ...bedCommit, text: "Walk 8,000 steps a day", target: "every day Dec 1 to Dec 7", status: "open" as const, status_source: null };
    const steps = Array.from({ length: 5 }, (_, k) => ({ day: `2026-12-0${k + 1}`, value: 9000 }));
    expect(commitmentEvidence(c, { nights: [], steps, protein: [], today: "2026-12-10" })!.status).toBeNull();
  });
  it("ranges across the new year, and words that only look like months", () => {
    expect(namedRange("Dec 29 to Jan 4", "2026")).toEqual(["2026-12-29", "2027-01-04"]);
    expect(namedRange("Sleep 7-8 h, Dec 11 to Dec 17", "2026")).toEqual(["2026-12-11", "2026-12-17"]);
    expect(namedRange("Decrease 2-3 cups", "2026")).toBeNull();
  });
  it("questions about different lifts are different questions", () => {
    expect(sameQuestion("How did the squat feel on Monday?", "How did the bench feel on Monday?")).toBe(false);
    expect(sameQuestion("Did the knee hurt on squats?", "did your knee hurt during squats")).toBe(true);
    expect(sameQuestion("Did the knee hurt on squats?", "Did the knee hurt on bench?")).toBe(false);
    expect(sameQuestion("Was the Dec 8 bench drop from sleep or the new grip?", "Was the Dec 8 squat drop from sleep?")).toBe(false);
    expect(sameQuestion("How did overhead press feel?", "How did the overhead presses feel?")).toBe(true);
    // Plurals that end in a consonant + s, and -ing/-ed forms, stem to the same word.
    expect(sameQuestion("Do your knees ache on lunge day?", "Does your knee ache on lunges?")).toBe(true);
    expect(sameQuestion("Is the stretching helping?", "Did the stretch help?")).toBe(true);
  });
  it("a question re-asked in longer words is the same question ", () => {
    expect(sameQuestion("On Dec 3 you switched Cable Row to a wide grip. Is that how you'll do it from now on?",
      "On Dec 3 you used a wide grip on Cable Row; your 'how I do it' still says you hold the narrow handle. Is the wide grip your setup from now on?")).toBe(true);
    // The same subject on another lift is not a repeat.
    expect(sameQuestion("On Dec 3 you switched Cable Row to a wide grip. Is that how you'll do it from now on?",
      "On Dec 9 you switched Lat Pulldown to a neutral grip. Is that how you'll do it from now on?")).toBe(false);
  });
});

describe("dates and lengths", () => {
  it("Dec 11 2026 is a Friday; the calendar has 14 days with weekdays", () => {
    expect(dayLabel("2026-12-11")).toBe("Fri Dec 11");
    const cal = calendar14("2026-12-10");
    expect(cal).toHaveLength(14);
    expect(cal.find((d) => d.rel === "tomorrow")).toEqual({ day: "2026-12-11", label: "Fri Dec 11", rel: "tomorrow" });
  });
  it("120 minutes is the most a session runs: a longer clock is not timed", () => {
    expect(sessionMinutes(131.2)).toBeNull();
    expect(sessionMinutes("120")).toBe(120);
    expect(sessionMinutes(null)).toBeNull();
  });
});

describe("done against the data: said once, from the second one (ADR-073)", async () => {
  const { buildCoach } = await import("@/lib/coach");
  const bench: Commitment = { id: "c2", created_on: "2026-12-10", domain: "training", text: "Beat 185 × 7/4 on Bench at the Anterior session on Thu Dec 10.",
    target: "Bench at 185 lb with more total reps than 7/4 (11) on Dec 10", check_on: "2026-12-11", status: "done", status_source: "lifter", outcome: null, area_id: null };
  const raw = (history: { key: string; shown: boolean }[] = []) => ({
    through: "2026-12-11", dayOne: "2026-11-27", sets: [], program: [], movements: [], stallCards: [], weights: [], nights, rhr: [], steps: [], caffeine: [],
    notes: [], goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:30:00", steps_target: null },
    liftGoals: [], commitments: [bedCommit, { ...bench, text: "Be in bed by 23:30 every night Dec 1-2", target: "In bed by 23:30 on 2 of 2 nights Dec 1-2", check_on: "2026-12-03", created_on: "2026-11-30", id: "c3" }],
    areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [],
    flagLog: history.map((h) => ({ key: h.key, shown: h.shown, through_date: "2026-12-10", title: "", severity: "low" })),
  }) as never;
  it("2 of 2 marked done against the data: one plain flag, then never again", () => {
    const f = buildCoach(raw()).detectors.all?.find((x: { key: string }) => x.key === "commitments:self_marked")
      ?? buildCoach(raw()).detectors.flags.find((x) => x.key === "commitments:self_marked");
    expect(f?.title).toBe("You marked 2 of 2 data-scored commitments done that your data says you missed");
    const again = buildCoach(raw([{ key: "commitments:self_marked", shown: true }]));
    expect(again.detectors.flags.some((x) => x.key === "commitments:self_marked")).toBe(false);
  });
  it("the input carries sleep numbers through each of the last 14 days for memory to copy (ADR-077)", () => {
    const by = buildCoach(raw()).sleep.byDay;
    expect(by).toHaveLength(14);
    expect(by[0].through).toBe("2026-12-11");
    expect(by[13].through).toBe("2026-11-28");
  });
});
