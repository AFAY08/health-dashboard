/** Refine 2, Part 1 (accuracy): lift commitments scored, the night window, your picks vs the Try, the fatigue watch, caffeine → bedtime. Synthetic data. */
import { describe, expect, it } from "vitest";
import { commitmentEvidence } from "@/lib/coach/commitments";
import { liftSummary } from "@/lib/coach/lifts";
import { picksVsTry } from "@/lib/coach/try-track";
import { fatigueWatch } from "@/lib/coach/detectors/fatigue";
import { patterns } from "@/lib/coach/patterns";
import { sessionSummary } from "@/lib/workout-summary";
import { setPick } from "@/lib/workout";
import type { Commitment, SetRow } from "@/lib/coach/types";
import type { DetectorInput } from "@/lib/coach/detectors/types";

const e1 = (w: number, r: number, rir = 0) => Math.round(w * (1 + (r + rir) / 30) * 10) / 10;
const set = (sid: string, day: string, ex: string, n: number, w: number, r: number, rest: number | null = 3): SetRow =>
  ({ session_id: sid, day, day_name: "Push", exercise: ex, exercise_order: 1, set_no: n, weight: w, reps: r, rir: 0, is_warmup: false, rest_min: n === 1 ? null : rest, e1rm: e1(w, r) });
// A press done four times at 100 x 8/6, then 100 x 9/7 (a wobble of a few %), then the commitment's session.
const history = [
  ["a", "2026-11-02", 100, 8, 6], ["b", "2026-11-05", 100, 8, 6], ["c", "2026-11-09", 102.5, 8, 6], ["d", "2026-11-12", 100, 9, 7],
] as const;
const sets = (extra: SetRow[] = []) => [...history.flatMap(([sid, day, w, r1, r2]) => [set(sid, day, "Press", 1, w, r1), set(sid, day, "Press", 2, w, r2)]), ...extra];
const lifts = (xs: SetRow[]) => new Map([["Press", liftSummary(xs, "Press", undefined, [])]]);
const commit = (over: Partial<Commitment> = {}): Commitment => ({ id: "x", created_on: "2026-11-13", domain: "training", text: "Beat 100 × 9/7 on Press at the next session on Mon Nov 16.",
  target: "Press at 100 lb with more total reps than 9/7 (16) on Nov 16", check_on: "2026-11-17", status: "open", status_source: null, outcome: null, area_id: null, ...over });
const data = (xs: SetRow[], today = "2026-11-18") => ({ nights: [], steps: [], protein: [], today, lifts: lifts(xs) });

describe("lift commitments are scored like the Submit summary", () => {
  it("same load: total reps decide", () => {
    const won = commitmentEvidence(commit(), data(sets([set("e", "2026-11-16", "Press", 1, 100, 10), set("e", "2026-11-16", "Press", 2, 100, 7)])))!;
    expect(won).toMatchObject({ kind: "lift", status: "done" });
    expect(won.line).toMatch(/100 × 10\/7 \(17 reps\) vs Press 100 × 9\/7 \(16\): beaten/);
    const lost = commitmentEvidence(commit(), data(sets([set("e", "2026-11-16", "Press", 1, 100, 9), set("e", "2026-11-16", "Press", 2, 100, 6)])))!;
    expect(lost.status).toBe("missed");
  });
  it("a heavier load that's within the wobble is not beaten (the owner's Dec 10 bench case)", () => {
    // 105 x 7/5: e1RM 129.5 vs 100 x 9's 130: same within the wobble, so missed once the day is over.
    const ev = commitmentEvidence(commit(), data(sets([set("e", "2026-11-16", "Press", 1, 105, 7), set("e", "2026-11-16", "Press", 2, 105, 5)])))!;
    expect(ev.status).toBe("missed");
    expect(ev.line).toMatch(/e1RM 129.5 vs 130 .*same within the wobble/);
  });
  it("a heavier load past the wobble is beaten", () => {
    const ev = commitmentEvidence(commit(), data(sets([set("e", "2026-11-16", "Press", 1, 112.5, 9), set("e", "2026-11-16", "Press", 2, 112.5, 6)])))!;
    expect(ev).toMatchObject({ status: "done" });
    expect(ev.line).toMatch(/up past the wobble/);
  });
  it("still open while the day hasn't come; missed with no session once it's over; can't tell without a wobble", () => {
    expect(commitmentEvidence(commit(), data(sets(), "2026-11-15"))!.status).toBeNull();
    expect(commitmentEvidence(commit(), data(sets()))).toMatchObject({ status: "missed", line: "No Press session logged by 2026-11-16" });
    const young = sets([set("e", "2026-11-16", "Press", 1, 105, 7)]).filter((s) => s.session_id === "a" || s.session_id === "e");
    expect(commitmentEvidence(commit(), data(young))!.line).toMatch(/Can't tell from the data/);
  });
  it("a commitment that names no lift or load isn't a lift commitment", () => {
    expect(commitmentEvidence(commit({ text: "Train four times", target: "4 sessions" }), data(sets()))).toBeNull();
  });
});

describe("the night window: nights are keyed by the wake day", () => {
  const night = (day: string, bedUtc: string) => ({ day, total_sleep_hr: 8, sleep_start: bedUtc });
  it("'every night Thu Dec 10 to Wed Dec 16' counts the nights that start on those evenings (wake days Dec 11-17)", () => {
    const c: Commitment = { id: "b", created_on: "2026-12-10", domain: "sleep", text: "Be in bed by 00:00 every night, Thu Dec 10 to Wed Dec 16.",
      target: "In bed by 00:00 on at least 5 of 7 nights, Dec 10-16", check_on: "2026-12-17", status: "open", status_source: null, outcome: null, area_id: null };
    // The night of Dec 9 (wake Dec 10, 00:19): before the commitment was made, so not counted.
    const nights = [night("2026-12-10", "2026-12-10T05:20:00Z"), night("2026-12-11", "2026-12-11T04:50:00Z"), night("2026-12-12", "2026-12-12T05:20:00Z")];
    const ev = commitmentEvidence(c, { nights, steps: [], protein: [], today: "2026-12-12" })!;
    expect(ev).toMatchObject({ counted: 2, hit: 1, need: 5, days: 7 });
  });
});

describe("your picks vs the Try", () => {
  it("names each pick", () => {
    expect(setPick({ weight: 185, reps: 7 }, { weight: 190, reps: 5 })).toBe("heavier");
    expect(setPick({ weight: 185, reps: 7 }, { weight: 180, reps: 9 })).toBe("lighter");
    expect(setPick({ weight: 185, reps: 7 }, { weight: 185, reps: 8 })).toBe("more");
    expect(setPick({ weight: 185, reps: 7 }, { weight: 185, reps: 6 })).toBe("fewer");
    expect(setPick({ weight: 185, reps: 7 }, { weight: 185, reps: 7 })).toBe("try");
  });
  it("the Submit summary names off-plan sets", () => {
    const xs = sets([set("e", "2026-11-16", "Press", 1, 105, 7), set("e", "2026-11-16", "Press", 2, 100, 7)]);
    const s = sessionSummary({ sessionId: "e", dayName: "Push", day: "2026-11-16", exercises: ["Press"], sets: xs,
      tries: { Press: { sets: [{ weight: 100, reps: 10 }, { weight: 100, reps: 7 }], reason: null } } });
    expect(s.offPlan).toEqual(["Press set 1: 105 × 7 (Try 100 × 10, heavier)"]);
  });
  it("too early under 6 off-plan sessions; a verdict only past the wobble", () => {
    // 20 sessions: every third on the lifter's own pick (heavier, then +4% next time), the rest on the Try (then +0.5%).
    const xs: SetRow[] = []; const given = new Map<string, { weight: number; reps: number }[]>();
    let w = 100;
    for (let k = 0; k < 20; k++) {
      const sid = `s${k}`, day = `2026-10-${String(k + 1).padStart(2, "0")}`;
      xs.push(set(sid, day, "Press", 1, w, 8));
      given.set(`${sid}|Press`, [{ weight: k % 3 ? w : w - 5, reps: 8 }]);
      w = Math.round((k % 3 ? w * 1.005 : w * 1.04) * 10) / 10;
    }
    const l = liftSummary(xs, "Press", undefined, []);
    const [r] = picksVsTry([l], xs, given);
    expect(r.offPlan).toBeGreaterThanOrEqual(6);
    expect(r.read).toBe("picks");
    expect(r.line).toMatch(/^Your picks did better/);
    const few = new Map([...given].slice(0, 6));
    expect(picksVsTry([l], xs, few)[0].line).toMatch(/^Too early: 2 of 6/);
  });
});

describe("fatigue watch", () => {
  const base = (rhr: number[], lifts: Map<string, ReturnType<typeof liftSummary>>) => ({
    through: "2026-11-30", today: "2026-12-01", dayOne: "2026-10-01", lifts,
    rhr: rhr.map((v, k) => ({ day: `2026-11-${String(k + 1).padStart(2, "0")}`, value: v })),
  }) as unknown as DetectorInput;
  const dropping = (name: string) => {
    const xs = [100, 100, 101, 100, 101, 93].map((w, k) => set(`${name}${k}`, `2026-11-${String(k * 5 + 1).padStart(2, "0")}`, name, 1, w, 8));
    return [name, liftSummary(xs, name, undefined, [])] as const;
  };
  it("3 lifts down past their wobble in 7 days: one flag, facts only", () => {
    const f = fatigueWatch(base(Array(30).fill(55), new Map([dropping("A"), dropping("B"), dropping("C")])), "2026-11-23", 55, 1)!;
    expect(f.key).toBe("fatigue_watch");
    expect(f.proposal).toBeUndefined();
    expect(f.title).toMatch(/3 lifts down past their wobble/);
  });
  it("resting HR past its wobble on 3 mornings plus one lift down", () => {
    const rhr = [...Array(27).fill(55), 60, 61, 60];
    expect(fatigueWatch(base(rhr, new Map([dropping("A")])), "2026-11-23", 55, 1)?.title).toMatch(/resting HR up 3 mornings/);
    expect(fatigueWatch(base(Array(30).fill(55), new Map([dropping("A")])), "2026-11-23", 55, 1)).toBeNull();
  });
});

describe("caffeine → bedtime", () => {
  it("is a pairing with the same rules as the others", () => {
    const p = patterns([], [], new Map()).find((x) => x.key === "caffeine_bedtime")!;
    expect(p.gate.need).toBe(30);
    expect(p.status).toBeNull();
  });
});
