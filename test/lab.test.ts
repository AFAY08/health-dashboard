/** The lab notebook and the note checker (ADR-083): hypotheses called by code, and the note held to it. */
import { describe, expect, it } from "vitest";
import { calledDay, noteProblem, testingLines, winsItems } from "@/lib/analysis/note-check";
import { labNotebook, newUncoveredFinding, scanLog, scanRecord, type ScanRecord } from "@/lib/coach/lab";
import type { DiscoveryScan, ScanItem } from "@/lib/coach/scan";
import { gate } from "@/lib/coach/types";
import { afterSessions, withArrivals } from "@/lib/coach/unlock-dates";
import type { WeightTrend } from "@/lib/coach/weight";

// Anterior Mon + Thu, Posterior Tue + Fri.
const SPLIT = new Map([[1, "Anterior"], [4, "Anterior"], [2, "Posterior"], [5, "Posterior"]]);

describe("pattern gates get the date their data can fill (no date the coach works out)", () => {
  it("a session-counted gate fills on lift days of the split; a night-counted one a night at a time", () => {
    // Through Fri Dec 11, 8 of 10 sessions: Mon Dec 14 and Tue Dec 15 are the next lift days, so Wed Dec 16.
    expect(afterSessions("2026-12-11", 2, SPLIT)).toBe("2026-12-16");
    expect(afterSessions("2026-12-11", 2, new Map())).toBeNull();
    const w = { gate: gate("weight_trend", "Bodyweight trend", 1, 20, "weigh-ins") } as unknown as WeightTrend;
    const [perf, nights, other] = withArrivals([
      gate("pattern:sleep_performance", "Short nights → weaker sessions?", 8, 10, "sessions with the night before recorded"),
      gate("pattern:bedtime_sleep", "Later bedtime → shorter sleep?", 15, 30, "nights with a bedtime"),
      gate("pattern:gap_performance", "Days off → the next session", 5, 20, "lift sessions"),
    ], { through: "2026-12-11", dayOne: "2026-11-27", weight: w, schedule: SPLIT });
    expect(perf.arrives).toBe("2026-12-16");
    expect(nights.arrives).toBe("2026-12-27");
    expect(other.arrives).toBeUndefined(); // several lift sessions a day: no honest date
  });
});

const item = (key: string, status: ScanItem["status"], p: number | null, extra: Partial<ScanItem> = {}): ScanItem => ({
  key, family: "week", label: `${key} label`, status, n: 15, need: 12, effect: 1, effectKind: "d", p, q: p, line: `${key}: the facts (n = 15)`,
  confidence: null, callOn: null, since: null, covered: null, refs: [], ...extra,
});
const scanOf = (through: string, items: ScanItem[]): DiscoveryScan => ({
  through, checked: items.length,
  findings: items.filter((x) => x.status === "finding"), leads: items.filter((x) => x.status === "lead"),
  quiet: items.filter((x) => x.status === "quiet").map(({ key, label, n, need, p }) => ({ key, label, n, need, p })),
  waiting: items.filter((x) => x.status === "waiting").map(({ key, label, n, need, callOn }) => ({ key, label, n, need, callOn })),
  line: "Tested …",
});
const rec = (through: string, items: ScanItem[]): ScanRecord => scanRecord(scanOf(through, items));

describe("the lab notebook follows each hypothesis from run to run", () => {
  it("with no stored scans it starts today: every lead is opened", () => {
    const lab = labNotebook({ log: [], scan: scanOf("2026-12-12", [item("week:steps", "lead", 0.006, { callOn: "2026-12-14" }), item("drift:rhr", "quiet", 0.6)]), unlocks: [] });
    expect(lab.since).toBeNull();
    expect(lab.line).toBe("Lab starts with this run: 1 hypothesis open.");
    expect(lab.changes.opened).toEqual(["week:steps"]);
    expect(lab.testing[0]).toEqual({ key: "week:steps", source: "scan", callOn: "2026-12-14",
      line: "Testing: week:steps: the facts (n = 15); open since Sat Dec 12. Called Mon Dec 14." });
    expect(lab.callDays).toEqual(["2026-12-14"]);
  });
  it("a lead that became a finding is confirmed; one clearly quiet now is dropped; a borderline one stays open", () => {
    const log = [
      rec("2026-12-10", [item("a", "lead", 0.05), item("b", "lead", 0.1), item("c", "lead", 0.15)]),
      rec("2026-12-11", [item("a", "lead", 0.03), item("b", "lead", 0.12), item("c", "lead", 0.18)]),
    ];
    const lab = labNotebook({ log, scan: scanOf("2026-12-12", [item("a", "finding", 0.001), item("b", "quiet", 0.45), item("c", "quiet", 0.22)]), unlocks: [] });
    const by = Object.fromEntries([...lab.open, ...lab.settled].map((e) => [e.key, e]));
    expect(by.a).toMatchObject({ state: "confirmed", openedOn: "2026-12-10", settledOn: "2026-12-12" });
    expect(by.b).toMatchObject({ state: "dropped", settledOn: "2026-12-12" });
    expect(by.c.state).toBe("open"); // p 0.22: quiet today, not clearly
    expect(lab.changes).toEqual({ opened: [], confirmed: ["a"], dropped: ["b"], newFindings: [] });
    expect(lab.testing.map((t) => t.key)).toEqual([]); // c leads no more: no line until it does
    expect(lab.line).toBe("Lab since Thu Dec 10: 3 hypotheses opened, 1 confirmed, 1 dropped, 1 open.");
  });
  it("quiet two runs in a row is dropped even at a borderline p", () => {
    const log = [rec("2026-12-10", [item("c", "lead", 0.1)]), rec("2026-12-11", [item("c", "quiet", 0.22)])];
    const lab = labNotebook({ log, scan: scanOf("2026-12-12", [item("c", "quiet", 0.25)]), unlocks: [] });
    expect(lab.settled[0]).toMatchObject({ key: "c", state: "dropped", settledOn: "2026-12-11" });
    expect(lab.changes.dropped).toEqual([]); // it went quiet on the 11th, so it isn't news today
  });
  it("pattern gates and the weight verdict's gate are Testing lines with their arrival dates", () => {
    const unlocks = [
      { ...gate("pattern:sleep_performance", "Short nights → weaker sessions?", 8, 10, "sessions with the night before recorded"), arrives: "2026-12-16" },
      { ...gate("weight_trend", "Bodyweight trend", 12, 20, "weigh-ins since day one"), arrives: "2026-12-25" },
      gate("adherence", "Follow-through rate", 1, 5, "resolved commitments"),
    ];
    const lab = labNotebook({ log: [], scan: null, unlocks });
    expect(lab.testing.map((t) => t.line)).toEqual([
      "Testing: Short nights → weaker sessions: 8 of 10 sessions with the night before recorded so far. Called Wed Dec 16.",
      "Testing: is bodyweight moving at the goal rate: 12 of 20 weigh-ins since day one. Called Fri Dec 25.",
    ]);
    expect(lab.callDays).toEqual(["2026-12-16", "2026-12-25"]);
  });
  it("reads stored scans back: newest run per day, only days before this one", () => {
    const s = rec("x", [item("a", "lead", 0.1)]);
    const log = scanLog([
      { through_date: "2026-12-11", output: { scan: s } }, { through_date: "2026-12-11", output: { scan: rec("x", []) } },
      { through_date: "2026-12-10", output: { summary: "no scan" } }, { through_date: "2026-12-12", output: { scan: s } },
    ], "2026-12-12");
    expect(log.map((r) => [r.through, Object.keys(r.status)])).toEqual([["2026-12-11", ["a"]]]);
  });
  it("a new finding no flag covers is news; a covered or old one isn't", () => {
    const scan = scanOf("2026-12-12", [item("week:steps", "finding", 0.001, { since: "2026-12-12" })]);
    expect(newUncoveredFinding(scan, null)).toBe("week:steps label");
    expect(newUncoveredFinding(scanOf("2026-12-12", [item("shift:bedtime", "finding", 0.001, { since: "2026-12-12", covered: "sleep:late" })]), null)).toBeNull();
    expect(newUncoveredFinding(scanOf("2026-12-12", [item("week:steps", "finding", 0.001, { since: "2026-12-05" })]), null)).toBeNull();
    // The first run with the notebook: a finding held since Dec 5 is not new just because no scan was stored before.
    const old = scanOf("2026-12-12", [item("week:steps", "finding", 0.001, { since: "2026-12-05" })]);
    const first = labNotebook({ log: [], scan: old, unlocks: [] });
    expect(first.changes.newFindings).toEqual([]);
    expect(newUncoveredFinding(old, first)).toBeNull();
    // A finding that wasn't one on the last stored run is new, whatever its since.
    const next = labNotebook({ log: [rec("2026-12-11", [item("week:steps", "quiet", 0.6)])], scan: old, unlocks: [] });
    expect(next.changes.newFindings).toEqual(["week:steps"]);
    expect(newUncoveredFinding(old, next)).toBe("week:steps label");
  });
});

describe("the note checker", () => {
  const ctx = { through: "2026-12-12", callDays: ["2026-12-14", "2026-12-16", "2026-12-25"], newFinding: null };
  const note = (body: string) => ({ headline: "h", note_md: body, memory_md: "m" });
  it("reads a call date with or without a weekday, ISO, and across the new year", () => {
    expect(calledDay("Called Wed Dec 16.", "2026-12-12")).toEqual({ day: "2026-12-16", weekday: 3 });
    expect(calledDay("Called Dec 16", "2026-12-12")).toEqual({ day: "2026-12-16", weekday: null });
    expect(calledDay("Called 2026-12-16", "2026-12-12")).toEqual({ day: "2026-12-16", weekday: null });
    expect(calledDay("Called Sat Jan 2", "2026-12-28")).toEqual({ day: "2027-01-02", weekday: 6 });
    expect(testingLines("x\n- Testing: a. Called Dec 14.\n**Testing:** b\ntesting the waters")).toHaveLength(2);
  });
  it("passes a Testing line called on a code-given date or when more data settles it", () => {
    expect(noteProblem(note("- Testing: weekend steps: n = 15. Called Mon Dec 14.\n- Testing: short nights: n = 8. Called Wed Dec 16."), ctx)).toBeNull();
    expect(noteProblem(note("- Testing: a full Anterior runs past 2 h: n = 3. Called when more data settles it."), ctx)).toBeNull();
  });
  it("refuses an invented date, a wrong weekday and a missing call", () => {
    expect(noteProblem(note("- Testing: short nights cost you: n = 8. Called Tue Dec 15."), ctx))
      .toBe('coach.note_md: a "Testing:" line is called Tue Dec 15, a date no gate gives: copy the line from coach.lab.testing (dates: Mon Dec 14, Wed Dec 16, Fri Dec 25), write "Called when more data settles it", or drop the line: - Testing: short nights cost you: n = 8. Called Tue Dec 15.');
    expect(noteProblem(note("- Testing: x. Called Tue Dec 16."), ctx)).toMatch(/is called on Tue Dec 16, but 2026-12-16 is Wed Dec 16/);
    expect(noteProblem(note("- Testing: x with no date"), ctx)).toMatch(/needs "Called <date>"/);
  });
  it("every line in coach.lab.testing, copied as it is, passes the checker", () => {
    const lab = labNotebook({
      log: [rec("2026-12-10", [item("week:steps", "lead", 0.05)])],
      scan: scanOf("2026-12-12", [item("week:steps", "lead", 0.01, { callOn: "2026-12-14" }), item("drift:rhr", "lead", 0.04)]),
      unlocks: [{ ...gate("pattern:sleep_performance", "Short nights → weaker sessions?", 8, 10, "sessions with the night before recorded"), arrives: "2026-12-16" },
        { ...gate("weight_trend", "Bodyweight trend", 19, 20, "weigh-ins since day one"), arrives: "2027-01-02" }],
    });
    expect(lab.testing).toHaveLength(4);
    const body = `## Hypotheses\n${lab.testing.map((t) => `- ${t.line}`).join("\n")}`;
    expect(noteProblem(note(body), { through: "2026-12-12", callDays: lab.callDays, newFinding: null })).toBeNull();
    expect(lab.testing[0].line).toContain("open since Thu Dec 10. Called Mon Dec 14.");
  });
  it("refuses Nothing new today over a new uncovered finding", () => {
    const body = "## What you might not have noticed\nNothing new today.";
    expect(noteProblem(note(body), ctx)).toBeNull();
    expect(noteProblem(note(body), { ...ctx, newFinding: "Steps on weekends vs weekdays" })).toMatch(/says "Nothing new today" but coach\.scan has a new finding no flag covers \(Steps on weekends vs weekdays\)/);
  });
  it("refuses calorie numbers anywhere and money in the note, never a training word", () => {
    expect(noteProblem({ ...note("ok"), notices: [{ title: "t", action: "a", evidence: "about 220 kcal/day short" }] }, ctx)).toMatch(/^coach\.notices\[0\]\.evidence has a calorie number \("220 kcal"\)/);
    expect(noteProblem(note("Weight flat on 2,583 kcal."), ctx)).toMatch(/calorie number \("2,583 kcal"\)/);
    expect(noteProblem(note("The kcal_performance pattern waits for 10 sessions; calories come from MacroFactor."), ctx)).toBeNull();
    expect(noteProblem(note("Your TikTok posts did well"), ctx)).toMatch(/mentions money or a business \("TikTok"\)/);
    expect(noteProblem(note("Spending 101 min on Anterior; time savings from supersets"), ctx)).toBeNull();
    expect(noteProblem({ ...note("ok"), memory_md: "business as usual" }, ctx)).toBeNull(); // money is checked where the phone reads
  });
  // ADR-088: the Dec 12 note's Wins line, against the coach.wins code gave that morning.
  describe("the Wins line is copied from coach.wins", () => {
    const wins = ["Lat Pulldown PR: 170 × 7 (Fri)", "Lat Chest Supported Low Row PR: 125 × 8 (Fri)", "Recline Dumbbell Curl PR: 35 × 7 (Fri)"];
    const focus = (line: string) => note(`## Today's focus\nSafety: stop both Squat sets with a rep left.\n${line}\n\n## Flags\nok`);
    it("reads the items of the line, bold or bulleted", () => {
      expect(winsItems("x\n**Wins:** a; b; c.\ny")).toEqual(["a", "b", "c"]);
      expect(winsItems("- Wins: a PR: 1 × 2 (Fri).")).toEqual(["a PR: 1 × 2 (Fri)"]);
      expect(winsItems("no wins here\nWinston said hi")).toBeNull();
    });
    it("passes coach.wins copied as it is, in any order, a subset, or no Wins line", () => {
      expect(noteProblem(focus(`Wins: ${wins.join("; ")}.`), { ...ctx, wins })).toBeNull();
      expect(noteProblem(focus(`Wins: ${wins[2]}; ${wins[0]}.`), { ...ctx, wins })).toBeNull();
      expect(noteProblem(focus(""), { ...ctx, wins })).toBeNull();
      // A goal met or a commitment streak may be added in words.
      expect(noteProblem(focus(`Wins: ${wins[0]}; 3 nights in bed by 00:00 in a row.`), { ...ctx, wins })).toBeNull();
    });
    it("refuses a PR code didn't pick and the same win twice", () => {
      expect(noteProblem(focus("Wins: Wrist Curl PR: 27.5 × 8 (Fri); Cable Bicep Supination PR: 12.5 × 7 (Fri); Cable Bicep Supination PR: 10 × 10 (Tue)."), { ...ctx, wins }))
        .toBe(`coach.note_md: the Wins line has "Wrist Curl PR: 27.5 × 8 (Fri)", which isn't in coach.wins: copy coach.wins as it is (${wins.join("; ")}), or drop the Wins line`);
      expect(noteProblem(focus(`Wins: ${wins[0]}; ${wins[0]}.`), { ...ctx, wins })).toMatch(/has "Lat Pulldown PR: 170 × 7 \(Fri\)" twice/);
      expect(noteProblem(focus("Wins: Bench: Try met, 2 of 2 sets (Mon)."), { ...ctx, wins: [] }))
        .toBe('coach.note_md: the Wins line has "Bench: Try met, 2 of 2 sets (Mon)", which isn\'t in coach.wins: copy coach.wins as it is (none this week), or drop the Wins line');
    });
    it("without coach.wins (unknown) the line isn't checked", () => {
      expect(noteProblem(focus("Wins: Wrist Curl PR: 27.5 × 8 (Fri)."), ctx)).toBeNull();
    });
  });
});
