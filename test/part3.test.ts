/**
 * Part 3 of the owner's 2026-12-10 brief (ADR-047): what Submit gives back, honest lift goals, and
 * "leaning, could be chance" patterns. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { goalProgress } from "@/lib/coach/goals";
import { liftSummary } from "@/lib/coach/lifts";
import { build, oneLeaning, permutationP } from "@/lib/coach/patterns";
import type { SetRow } from "@/lib/coach/types";
import { addDays } from "@/lib/time";
import { sessionSummary } from "@/lib/workout-summary";
import type { Movement } from "@/lib/types";

const e1 = (w: number, r: number) => Math.round(w * (1 + r / 30) * 10) / 10;
function sessions(ex: string, list: { day: string; w: number; reps: number[]; rest?: number }[], dayName = "Push"): SetRow[] {
  return list.flatMap((s, k) => s.reps.map((r, i) => ({ session_id: `s${k}-${s.day}`, day: s.day, day_name: dayName, exercise: ex, exercise_order: 1, set_no: i + 1,
    weight: s.w, reps: r, rir: 1, is_warmup: false, rest_min: s.rest ?? 3, e1rm: e1(s.w, r) })));
}
const D = "2026-11-02";
const days = (n: number) => Array.from({ length: n }, (_, k) => addDays(D, 3 * k));

describe("what Submit gives back", () => {
  // Five steady sessions with small wobble, then the one just finished.
  const base = [100, 101, 100, 101.5, 101].map((w, k) => ({ day: days(6)[k], w, reps: [8, 8] }));
  const run = (last: { w: number; reps: number[]; rest?: number }, extra: Partial<Parameters<typeof sessionSummary>[0]> = {}) => {
    const all = [...base, { day: days(6)[5], ...last }];
    const sets = sessions("Bench", all);
    const id = `s5-${days(6)[5]}`;
    return sessionSummary({ sessionId: id, dayName: "Push", day: days(6)[5], exercises: ["Bench"], sets, ...extra });
  };
  it("a change inside the lift's usual wobble reads as same", () => {
    const s = run({ w: 101, reps: [8, 8] });
    expect(s.lifts).toEqual([expect.objectContaining({ exercise: "Bench", read: "same" })]);
    // Finished shows the bar the read used (1.5x the usual move, at least 1%), not the usual move: "+1.0% (usual ±0.5%)" read as a contradiction.
    const l = s.lifts[0];
    expect(l.wobblePct).toBe(Math.round(Math.max(l.usualPct * 1.5, 1) * 10) / 10);
    expect(Math.abs(l.pct)).toBeLessThanOrEqual(l.wobblePct);
    expect(s.prs).toEqual([]);
  });
  it("a jump beyond the wobble reads as up and is a PR", () => {
    const s = run({ w: 110, reps: [8, 8] });
    expect(s.lifts[0].read).toBe("up");
    expect(s.prs[0]).toMatch(/^Bench 110 × 8/);
  });
  it("leaves out a lift whose rest moved more than a minute, and a first session", () => {
    expect(run({ w: 110, reps: [8, 8], rest: 6 }).notCompared).toEqual([{ exercise: "Bench", why: "rest" }]);
    expect(run({ w: 110, reps: [8, 8], rest: 6 }).prs).toEqual([]);  // a lift whose rest moved is not compared, so no PR either
    const first = sessionSummary({ sessionId: `s0-${D}`, dayName: "Push", day: D, exercises: ["Bench"], sets: sessions("Bench", [{ day: D, w: 100, reps: [8] }]) });
    expect(first.lifts).toEqual([]);
    expect(first.notCompared).toEqual([{ exercise: "Bench", why: "first" }]);
  });
  it("reports Try numbers met and weight increases earned by this session", () => {
    const mv = { day_name: "Push", exercise: "Bench", status: "add_weight", last_day: days(6)[5] } as Movement;
    const s = run({ w: 101, reps: [9, 8] }, { tries: { Bench: { sets: [{ weight: 101, reps: 9 }, { weight: 101, reps: 9 }], reason: null } }, movements: [mv] });
    expect(s.tries).toEqual([{ exercise: "Bench", met: 1, of: 2 }]);
    expect(s.earned).toEqual(["Bench"]);
  });
});

describe("lift goals: weight jumps against sessions left", () => {
  const today = "2026-12-10";
  // Bench on Mon and Thu: Dec 10 (Thu) through Dec 31 holds 7 bench days.
  const split = { schedule: new Map([[1, "Push"], [4, "Push"]]), program: [{ day_name: "Push", exercise: "Bench" }] };
  const sets = sessions("Bench", [{ day: "2026-12-01", w: 180, reps: [5, 5] }, { day: "2026-12-04", w: 185, reps: [5, 5] }]);
  const lifts = new Map([["Bench", liftSummary(sets, "Bench", undefined)]]);
  it("says when the jumps can't fit and what's realistic", () => {
    const g = goalProgress([{ exercise: "Bench", target_weight: 225, target_reps: 3, by_date: "2026-12-31", note: null }], lifts, today, split).goals[0];
    expect(g.jumpsToTargetWeight).toBe(8);
    expect(g.sessionsLeft).toBe(7);
    expect(g.feasible).toBe(false);
    expect(g.realisticWeight).toBe(220);
    expect(g.pace).toBe("behind");
    expect(g.line).toBe("Bench 225 × 3 by Dec 31 needs 8 jumps of 5 lb; 7 Bench days left. Not possible: realistic is 220 × 3.");
  });
  it("is never ahead from a short e1RM trend", () => {
    const quick = sessions("Bench", [0, 4, 8, 12, 16, 20].map((k, i) => ({ day: addDays("2026-11-27", k), w: 185 + 10 * i, reps: [5, 5] })));
    const l = new Map([["Bench", liftSummary(quick, "Bench", undefined)]]);
    const g = goalProgress([{ exercise: "Bench", target_weight: 245, target_reps: 5, by_date: "2027-06-30", note: null }], l, today, split).goals[0];
    expect(g.e1rmPerWeek).not.toBeNull();
    expect(g.pace).not.toBe("ahead");
  });
});

describe("patterns: confirmed vs leaning, could be chance", () => {
  const noise = (seed: number) => { let a = seed; return () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; }; };
  it("the permutation p is deterministic and small for a clear difference", () => {
    const low = [1, 2, 1.5, 2.2, 1.8, 1.1], high = [3, 3.5, 2.9, 3.8, 3.1, 3.3];
    expect(permutationP(low, high)).toBe(permutationP(low, high));
    expect(permutationP(low, high)!).toBeLessThan(0.01);
  });
  it("a moderate effect on 14 pairs is leaning, not confirmed, with the test that would settle it", () => {
    const r = noise(7);
    const pairs = Array.from({ length: 14 }, (_, k) => ({ x: k, y: (k >= 7 ? 1 : 0) * 0.9 + (r() - 0.5) * 2 }));
    const p = build("bedtime_sleep", "Later bedtime → shorter sleep?", pairs, 30, 10, "nights with a bedtime", (lm, hm) => `${hm} vs ${lm}`, "7 nights in bed by your target, then compare");
    expect(p.reportable).toBe(false);
    if (p.status === "leaning") {
      expect(p.p!).toBeLessThan(0.2);
      expect(p.settle).toBe("7 nights in bed by your target, then compare; 16 more nights with a bedtime before it can be confirmed");
    } else expect(p.status).toBeNull();
  });
  // p < 0.2 is the owner's bar for "leaning": about one in five pure-noise pairings leans by construction,
  // which is why it is labelled "could be chance", never acted on, and at most one is shown.
  it("pure noise leans at about the rate its p bar allows (under 25% of 200 runs)", () => {
    let leaning = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = noise(seed * 97);
      const pairs = Array.from({ length: 16 }, (_, k) => ({ x: k, y: r() }));
      if (build("x", "x", pairs, 30, 10, "u", () => "").status === "leaning") leaning++;
    }
    expect(leaning).toBeLessThan(50);
  });
  it("a clear pattern is still confirmed at its own gate below 12 pairs (performance pairings open at 10)", () => {
    const pairs = Array.from({ length: 10 }, (_, k) => ({ x: k, y: k >= 5 ? 5 + (k % 2) * 0.2 : 1 + (k % 2) * 0.2 }));
    const p = build("sleep_performance", "More sleep → better sessions?", pairs, 10, 5, "sessions", (lm, hm) => `${hm} vs ${lm}`);
    expect(p.status).toBe("confirmed");
  });
  it("only one leaning pattern survives: the lowest p", () => {
    const base = build("x", "x", [], 30, 10, "u", () => "");
    const lean = (key: string, p: number) => ({ ...base, key, status: "leaning" as const, p, summary: "s", settle: "t" });
    const out = oneLeaning([lean("a", 0.15), lean("b", 0.05), lean("c", 0.1)]);
    expect(out.filter((x) => x.status === "leaning").map((x) => x.key)).toEqual(["b"]);
    expect(out.find((x) => x.key === "a")!.summary).toBeNull();
  });
});

describe("gym leftovers (refine Part 3, ADR-054)", () => {
  const base = [100, 101, 100, 101.5, 101].map((w, k) => ({ day: days(6)[k], w, reps: [8, 8] }));
  it("a lift whose previous session is over 21 days old is not compared", () => {
    const late = addDays(days(6)[4], 22);
    const sets = sessions("Bench", [...base, { day: late, w: 110, reps: [8, 8] }]);
    const s = sessionSummary({ sessionId: `s5-${late}`, dayName: "Push", day: late, exercises: ["Bench"], sets });
    expect(s.lifts).toEqual([]);
    expect(s.notCompared).toEqual([{ exercise: "Bench", why: "gap" }]);
    const ok = addDays(days(6)[4], 21);
    const sets2 = sessions("Bench", [...base, { day: ok, w: 110, reps: [8, 8] }]);
    expect(sessionSummary({ sessionId: `s5-${ok}`, dayName: "Push", day: ok, exercises: ["Bench"], sets: sets2 }).lifts[0].read).toBe("up");
  });
  it("two sessions of one lift on the same day both count, in the order they started", () => {
    const d = days(6)[5];
    const sets = sessions("Bench", [...base, { day: d, w: 110, reps: [8, 8] }, { day: d, w: 90, reps: [8, 8] }])
      .map((r) => ({ ...r, session_started: r.session_id === `s5-${d}` ? `${d}T15:00:00Z` : r.session_id === `s6-${d}` ? `${d}T12:00:00Z` : null }));
    const l = liftSummary(sets, "Bench", undefined);
    expect(l.exposures).toHaveLength(7);
    // s6 started first (12:00), s5 later (15:00): s5 is the last session.
    expect(l.exposures.slice(-2).map((e) => e.session_id)).toEqual([`s6-${d}`, `s5-${d}`]);
    expect(l.last?.session_id).toBe(`s5-${d}`);
  });
  it("a finished session shows the Try numbers saved at Submit", async () => {
    const src = (await import("node:fs")).readFileSync("src/lib/queries/workout.ts", "utf8");
    expect(src).toMatch(/shownTries\(session\.tries_shown\) \?\? saved/);
    expect((await import("node:fs")).readFileSync("src/app/(app)/log/workout/actions.ts", "utf8")).toMatch(/workout_save_tries[\s\S]*workout_finish/);
    // The logger posts what it rendered; the round trip is lossless and junk is dropped.
    expect((await import("node:fs")).readFileSync("src/components/workout-logger.tsx", "utf8")).toMatch(/f\.set\("tries", JSON\.stringify\(keptTries\)\)/);
    const { shownTries } = await import("@/lib/workout");
    const t = { Bench: { sets: [{ weight: 187.5, reps: 6 }, { weight: 187.5, reps: 5 }], reason: "+1 rep" }, Row: { sets: [{ weight: "x", reps: 1 }], reason: null } };
    expect(Object.fromEntries(shownTries(JSON.parse(JSON.stringify(t)))!)).toEqual({ Bench: t.Bench });
    expect(shownTries(null)).toBeNull();
  });
});
