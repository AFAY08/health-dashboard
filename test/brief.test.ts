/**
 * The brief (ADR-090): code writes the morning note's facts and says each one once. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { BRIEF_MEMORY_DAYS, briefHeadline, briefItems, briefPreview, briefSummary, composeBrief, noteMd, priorBrief, weeklyMd, type BriefCoach } from "@/lib/coach/brief";
import { addDays } from "@/lib/time";

const THROUGH = "2026-12-12";
const flag = (key: string, title: string, value: number, extra: Record<string, unknown> = {}) => ({
  key, title, severity: "medium", action: "In bed by 00:00 for 3 nights", due: "Sun Dec 13",
  evidence: { numbers: [{ label: "Sleep 7-day avg", value, unit: "h" }], n: 7, from: "2026-12-06", to: THROUGH }, ...extra,
});
const coach = (over: Partial<BriefCoach> = {}): BriefCoach => ({
  calls: { current: { key: "safety:0rir:Barbell Squat", action: "Rack every Squat set with a rep left", number: "0 of 5 sessions" } },
  cap: [{ exercise: "Barbell Squat", kept: 0, of: 5 }],
  plan: { day_name: "Anterior", dueDate: "2026-12-14", exercises: [{ exercise: "Bench", last: "190 × 5/3" }, { exercise: "Barbell Squat", last: "205 × 5/4" }] },
  suggestions: { items: [{ exercise: "Barbell Squat", day_name: "Anterior", sets: [{ weight: 205, reps: 6 }, { weight: 205, reps: 3 }], weight_up: null },
    { exercise: "Bench", day_name: "Anterior", sets: [{ weight: 190, reps: 6 }, { weight: 190, reps: 4 }], weight_up: "Meet this Try and the weight goes up next time (Mon Dec 21)" }] },
  calendar: [{ day: "2026-12-13", label: "Sun Dec 13", rel: "today" }, { day: "2026-12-14", label: "Mon Dec 14", rel: "tomorrow" }],
  wins: ["Bench PR: 190 × 5 (Thu)"],
  detectors: {
    flags: [flag("sleep:short", "Sleep averaged 7.2 h over 7 nights", 7.2), flag("safety:0rir:Barbell Squat", "Squat set under 1 RIR", 0)],
    reminders: [{ key: "commit:self", title: "You marked 2 commitments done that your data says you missed" }],
    proposals: [], openProposals: [],
  },
  habits: { habits: [{ name: "Protein 154 g", days: 3, streak: 0, best: 1, missed7: 2, days7: 3, yesterday: "not_done", news: true }] },
  progress: { read: "working", up: [1, 2, 3], held: [4], down: [], spanDays: 13 },
  weight: { verdict: null, line: "Too early: Dec 25 at the earliest" },
  audit: { dataFixes: [{ key: "export:hrv", problem: "Heart rate variability never reaches the app", fix: "Add it to the export" }] },
  ...over,
});

describe("the brief says each fact once (ADR-090)", () => {
  it("the first brief shows everything; the next morning holds back what didn't change", () => {
    const day1 = composeBrief(coach(), THROUGH, null);
    expect(day1.held).toEqual([]);
    expect(day1.shown.map((i) => i.key)).toEqual(expect.arrayContaining(["win:Bench PR: 190 × 5 (Thu)", "progress", "weight", "fix:export:hrv", "sleep:short", "habit:Protein 154 g", "reminder:commit:self"]));
    const day2 = composeBrief(coach(), addDays(THROUGH, 1), day1.record);
    expect(day2.shown).toEqual([]);
    expect(day2.held.length).toBe(day1.shown.length);
  });
  it("a flag comes back when its numbers change, not when only its dates move", () => {
    const day1 = composeBrief(coach(), THROUGH, null);
    const moved = coach({ detectors: { ...coach().detectors, flags: [flag("sleep:short", "Sleep averaged 7.2 h over 7 nights", 7.2, { evidence: { numbers: [{ label: "Sleep 7-day avg", value: 7.2, unit: "h" }], n: 7, from: "2026-12-07", to: "2026-12-13" } })] } });
    expect(composeBrief(moved, addDays(THROUGH, 1), day1.record).shown.map((i) => i.key)).not.toContain("sleep:short");
    const worse = coach({ detectors: { ...coach().detectors, flags: [flag("sleep:short", "Sleep averaged 6.8 h over 7 nights", 6.8)] } });
    expect(composeBrief(worse, addDays(THROUGH, 1), day1.record).shown.map((i) => i.key)).toContain("sleep:short");
  });
  it("held flags are named once in a Still open line; the call's own flag sits in the focus, not under Flags", () => {
    const day1 = composeBrief(coach(), THROUGH, null);
    expect(day1.shown.map((i) => i.key)).not.toContain("safety:0rir:Barbell Squat");
    const md = noteMd(composeBrief(coach(), addDays(THROUGH, 1), day1.record));
    expect(md).toContain("## Flags\n\nStill open, nothing new since the last note: Sleep averaged 7.2 h over 7 nights (on Coach).");
    expect(md).not.toContain("## Habits");
    expect(md).not.toContain("Wins:");
  });
  it("priorBrief takes the newest stored brief before the run, within BRIEF_MEMORY_DAYS", () => {
    const rec = (through: string) => ({ brief: { through, items: [] } });
    expect(priorBrief([rec("2026-12-10"), rec("2026-12-11"), rec("2026-12-12"), { summary: "old run" }], "2026-12-12")?.through).toBe("2026-12-11");
    expect(priorBrief([rec(addDays(THROUGH, -BRIEF_MEMORY_DAYS - 1))], THROUGH)).toBeNull();
    expect(priorBrief([null, undefined, {}], THROUGH)).toBeNull();
  });
});

describe("the focus and the next session", () => {
  it("a cap call reads as the cap and the lifter's record, once", () => {
    const b = composeBrief(coach(), THROUGH, null);
    expect(b.focus).toBe("Squat: rack every working set with a rep left (1 RIR). You kept that on 0 of your last 5 Squat sessions.");
    expect(b.next).toBe("**Anterior, Mon Dec 14 (tomorrow).** Barbell Squat: 205-6 | 205-3.\nThe rest are in the logger.");
  });
  it("any other call is its action and its number", () => {
    const b = composeBrief(coach({ calls: { current: { key: "run_plan", action: "Run the plan: Anterior on Mon Dec 14", number: "9 lifts" } } }), THROUGH, null);
    expect(b.focus).toBe("Run the plan: Anterior on Mon Dec 14 (9 lifts).");
  });
  it("a lift whose Try the coach changed is the one named, with the coach's reason; the weight-up line when it is next time", () => {
    const run = coach({ calls: { current: { key: "run_plan", action: "Run the plan" } } });
    expect(composeBrief(run, THROUGH, null, { Bench: { sets: [{ weight: 185, reps: 7 }, { weight: 185, reps: 5 }], reason: "Short night before." } }).next)
      .toBe("**Anterior, Mon Dec 14 (tomorrow).** Bench: 185-7 | 185-5 (Short night before).\nThe rest are in the logger.");
    // Nothing changed and no lift's weight goes up first: the session's first lift, with its weight-up line when it is next time.
    expect(composeBrief(run, THROUGH, null).next)
      .toBe("**Anterior, Mon Dec 14 (tomorrow).** Bench: 190-6 | 190-4. Meet this Try and the weight goes up next time (Mon Dec 21).\nThe rest are in the logger.");
    const squatUp = coach({ calls: run.calls, weightUp: { items: [{ exercise: "Barbell Squat", day_name: "Anterior", sessions: 0 }] } });
    expect(composeBrief(squatUp, THROUGH, null).next).toContain("Barbell Squat: 205-6 | 205-3.");
  });
  it("no Try yet: last time's sets; a session already logged this morning: it is reviewed tomorrow", () => {
    const noTry = coach({ suggestions: { items: [] } });
    expect(composeBrief(noTry, THROUGH, null).next).toContain("Barbell Squat: last time 205 × 5/4; the Try lands in the logger the day before.");
    const logged = coach({ loggedSinceThrough: [{ day: addDays(THROUGH, 1), day_name: "Anterior" }] });
    expect(composeBrief(logged, THROUGH, null).next).toBe("Anterior is already logged (Sun Dec 13); it is reviewed tomorrow.");
    // With the session after it known, that one is named too (its Try isn't made yet: last time's sets).
    const after = coach({ loggedSinceThrough: logged.loggedSinceThrough, planAfterToday: { day_name: "Posterior", dueDate: "2026-12-15", exercises: [{ exercise: "SLDL", last: "245 × 6/4" }] } });
    expect(composeBrief(after, THROUGH, null).next).toBe("Anterior is already logged (Sun Dec 13); it is reviewed tomorrow.\n**Posterior, Tue Dec 15.** SLDL: last time 245 × 6/4; the Try lands in the logger the day before.\nThe rest are in the logger.");
    // A session logged on a later day (a past morning replayed) is not this morning's.
    const later = coach({ loggedSinceThrough: [{ day: addDays(THROUGH, 2), day_name: "Anterior" }] });
    expect(composeBrief(later, THROUGH, null).next).toContain("Barbell Squat: 205-6 | 205-3.");
  });
  it("no split: no date, never a dangling comma", () => {
    expect(composeBrief(coach({ plan: { day_name: "Anterior", dueDate: null, exercises: [{ exercise: "Bench", last: null }] } }), THROUGH, null).next).toMatch(/^\*\*Anterior\.\*\* Bench: /);
    expect(composeBrief(coach({ plan: null }), THROUGH, null).next).toBe("No session planned yet: set your split in Settings → Profile.");
  });
});

describe("the note", () => {
  const notice = { title: "Bench stalls on short rest", evidence: "2 of 2 sessions under 3 min rest fell short (n = 2).", action: "Rest 3 min on Bench.", due: "next Anterior session" };
  it("focus, the coach's findings first, flags with the coach's verdict, next session, then habits and reminders", () => {
    const b = composeBrief(coach(), THROUGH, null);
    const md = noteMd(b, { notices: [notice], reviews: [{ flag_key: "sleep:short", verdict: "context", reason: "Two of the nights were travel." }, { flag_key: "safety:0rir:Barbell Squat", verdict: "disagree", reason: "Set 2 was a typo." }] });
    const heads = md.split("\n").filter((l) => l.startsWith("## "));
    expect(heads).toEqual(["## Today's focus", "## What you might not have noticed", "## Flags", "## Next session", "## Habits", "## Reminders"]);
    expect(md).toContain("## Today's focus\nSquat: rack every working set with a rep left (1 RIR). You kept that on 0 of your last 5 Squat sessions.\nCoach disagrees: Set 2 was a typo.\nWins: Bench PR: 190 × 5 (Thu).");
    expect(md).toContain("## What you might not have noticed\n\n**Bench stalls on short rest.** 2 of 2 sessions under 3 min rest fell short (n = 2).\nDo: Rest 3 min on Bench. By: next Anterior session.");
    expect(md).toContain("\nCoach adds: Two of the nights were travel.");
    expect(md).toContain("- Protein 154 g (day 3): missed 2 of 3 so far, yesterday not done.");
    expect(md).not.toMatch(/kcal|calorie|\$\d|business|finance/i);
  });
  it("the headline is the coach's top finding, else a new flag, else the focus; the summary is the next session in plain text", () => {
    const b = composeBrief(coach(), THROUGH, null);
    expect(briefHeadline(b, [notice])).toBe("Bench stalls on short rest");
    expect(briefHeadline(b)).toBe("Sleep averaged 7.2 h over 7 nights");
    expect(briefHeadline(composeBrief(coach(), addDays(THROUGH, 1), b.record))).toBe(b.focus);
    expect(briefSummary(b)).toBe("Anterior, Mon Dec 14 (tomorrow). Barbell Squat: 205-6 | 205-3.");
  });
  it("the preview the coach run reads says what is new and names what was already said", () => {
    const day1 = composeBrief(coach(), THROUGH, null);
    const p = briefPreview(composeBrief(coach(), addDays(THROUGH, 1), day1.record));
    expect(p.said).toEqual([]);
    expect(p.alreadySaid).toContain("Sleep averaged 7.2 h over 7 nights");
    expect(p.focus).toBe(day1.focus);
  });
  it("one item per key, and a progress read only when there is one", () => {
    const dup = briefItems(coach({ wins: ["A PR: 1 × 1 (Mon)", "A PR: 1 × 1 (Mon)"], progress: { read: null } }));
    expect(dup.filter((i) => i.key.startsWith("win:")).length).toBe(1);
    expect(dup.some((i) => i.key === "progress")).toBe(false);
  });
});

describe("the week's review", () => {
  it("the coach's verdict and next focus around code's scorecard, plan and what was tested", () => {
    const md = weeklyMd({ week: { label: "Mon Dec 7 to Sun Dec 13", lines: ["Sessions: 4 of 4 planned.", "Lifts: 6 up, 2 same, 1 down."] },
      audit: { phase: { line: "Lifts groove until Dec 29." }, dataFixes: [{ problem: "HRV never arrives", fix: "Add it to the export." }] },
      probe: { line: "Probe: next pick is Glutes." }, scan: { line: "Tested 40 relationships." }, lab: { line: "2 confirmed, 1 dropped." } },
      { verdict: "Yes: 6 of 9 lifts up.", next: "Keep the Squat cap." });
    expect(md).toBe([
      "## Is it working?\nYes: 6 of 9 lifts up.",
      "## The week: Mon Dec 7 to Sun Dec 13\n- Sessions: 4 of 4 planned.\n- Lifts: 6 up, 2 same, 1 down.",
      "## Next week\nKeep the Squat cap.",
      "## The plan\n- Lifts groove until Dec 29.\n- Probe: next pick is Glutes.\n- To fix: HRV never arrives. Add it to the export.",
      "## What the analysis tested\n- Tested 40 relationships.\n- 2 confirmed, 1 dropped.",
    ].join("\n\n") + "\n");
  });
});

describe("what the analysis is testing (the owner, 2026-12-11: show it)", () => {
  const lab = { testing: [
    { key: "week:steps", source: "scan", line: "Testing: Steps on weekends: 2,691 vs 6,252 on weekdays (n = 5 vs 11 days); open since Sat Dec 12. Called Mon Dec 14.", callOn: "2026-12-14" },
    { key: "pattern:bedtime_sleep", source: "pattern", line: "Testing: Later bedtime → shorter sleep: 16 of 30 nights so far. Called Sun Dec 27.", callOn: "2026-12-27" },
    { key: "late_night", source: "experiment", line: "Testing: does a night in bed by 00:00 help the next session: 1 of 6 so far. Called Tue Dec 22 at the earliest.", callOn: "2026-12-22" },
    { key: "drift:rhr", source: "scan", line: "Testing: Resting HR: higher by 4.7 bpm (n = 15 days). Called when more data settles it.", callOn: null },
    { key: "after:bedtime", source: "scan", line: "Testing: Bedtime after a training day: 25 min later (n = 10 vs 5 nights). Called Mon Dec 14.", callOn: "2026-12-14" },
  ] };
  it("code's lines, scan leads first, at most 3, no advice; a gate that only counts data stays out", () => {
    const b = composeBrief(coach({ lab }), THROUGH, null);
    const t = b.shown.filter((i) => i.key.startsWith("testing:"));
    expect(t.map((i) => i.key)).toEqual(["testing:week:steps", "testing:drift:rhr", "testing:after:bedtime"]);
    const md = noteMd(b);
    expect(md).toContain("Testing: Steps on weekends: 2,691 vs 6,252 on weekdays (n = 5 vs 11 days); open since Sat Dec 12. Called Mon Dec 14.");
    expect(md).not.toContain("Later bedtime");
    for (const l of md.split("\n").filter((x) => x.startsWith("Testing:"))) expect(l).not.toMatch(/\bDo:/);
  });
  it("said once: again only when its call date moves", () => {
    const day1 = composeBrief(coach({ lab }), THROUGH, null);
    const more = { testing: lab.testing.map((x) => (x.key === "week:steps" ? { ...x, line: x.line.replace("n = 5", "n = 6") } : x)) };
    expect(composeBrief(coach({ lab: more }), addDays(THROUGH, 1), day1.record).shown.some((i) => i.key === "testing:week:steps")).toBe(false);
    const moved = { testing: lab.testing.map((x) => (x.key === "week:steps" ? { ...x, callOn: "2026-12-21", line: x.line.replace("Mon Dec 14", "Mon Dec 21") } : x)) };
    expect(composeBrief(coach({ lab: moved }), addDays(THROUGH, 1), day1.record).shown.some((i) => i.key === "testing:week:steps")).toBe(true);
  });
});
