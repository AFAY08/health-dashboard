/** How the lifter did against past Try numbers (coach.tryTrack, ADR-029). Synthetic data. */
import { describe, expect, it } from "vitest";
import { tryTrack } from "@/lib/coach/try-track";

const row = (session_id: string, day: string, exercise: string, set_no: number, weight: number, reps: number, rir: number | null = 0, day_name = "Anterior") =>
  ({ session_id, day, day_name, exercise, set_no, is_warmup: false, weight, reps, rir });
const item = (o: Record<string, unknown>) => ({ exercise: "Bench", day_name: "Anterior", basis_session_id: "s1", basis_day: "2026-12-01", also_after: [],
  sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 4 }], source: "engine", ...o });
const out = (...items: unknown[]) => ({ lift_suggestions: { items } });

describe("tryTrack", () => {
  const sets = [
    row("s1", "2026-12-01", "Bench", 1, 185, 5), row("s1", "2026-12-01", "Bench", 2, 185, 3),
    row("s2", "2026-12-04", "Bench", 1, 185, 5), row("s2", "2026-12-04", "Bench", 2, 185, 4),
    row("s3", "2026-12-08", "Bench", 1, 185, 5), row("s3", "2026-12-08", "Bench", 2, 185, 3),
    row("p1", "2026-12-05", "Row", 1, 140, 7, 0, "Posterior"),
  ];
  it("compares each Try with the next session of that day type that logged the lift", () => {
    const t = tryTrack([out(item({ basis_session_id: "s2", basis_day: "2026-12-04", sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 5 }] })), out(item({}))], sets);
    const b = t.lifts.find((l) => l.exercise === "Bench")!;
    expect(b.attempts.map((a) => [a.day, a.tried, a.did, a.met, a.of, a.short_reps])).toEqual([
      ["2026-12-08", "185-6 | 185-5", "185×5 @0 | 185×3 @0", 0, 2, 3],
      ["2026-12-04", "185-6 | 185-4", "185×5 @0 | 185×4 @0", 1, 2, 1],
    ]);
    expect([t.met, t.of]).toEqual([1, 4]);
    expect(t.missing).toEqual([]);   // half met last time isn't "most missed"
    const worse = [...sets.filter((x) => x.session_id !== "s2"), row("s2", "2026-12-04", "Bench", 1, 185, 5), row("s2", "2026-12-04", "Bench", 2, 185, 3)];
    expect(tryTrack([out(item({ basis_session_id: "s2", basis_day: "2026-12-04" })), out(item({}))], worse).missing).toEqual(["Bench"]);
  });
  it("the newest stored Try for a basis wins; untried, other-day and malformed ones are ignored", () => {
    const t = tryTrack([
      out(item({ sets: [{ weight: 185, reps: 5 }, { weight: 185, reps: 4 }], source: "coach" })), out(item({})),
      out(item({ basis_session_id: "s3", basis_day: "2026-12-08" })), out(item({ day_name: "Posterior" })), out(item({ sets: [{ weight: "x", reps: 1 }] })), null, { summary: 1 },
    ], sets);
    expect(t.lifts).toHaveLength(1);
    expect(t.lifts[0].attempts).toHaveLength(1);
    expect(t.lifts[0].attempts[0]).toMatchObject({ source: "coach", met: 2, of: 2 });
    expect(t.bySource).toEqual({ engine: { met: 0, of: 0 }, coach: { met: 2, of: 2 } });
  });
  it("splits sets met by who wrote the Try", () => {
    const t = tryTrack([out(item({ basis_session_id: "s2", basis_day: "2026-12-04", sets: [{ weight: 185, reps: 6 }, { weight: 185, reps: 5 }] })), out(item({ source: "coach" }))], sets);
    expect(t.bySource).toEqual({ engine: { met: 0, of: 2 }, coach: { met: 1, of: 2 } });
    expect(t.bySource.engine.of + t.bySource.coach.of).toBe(t.of);
  });
  it("skips sessions that weren't comparable and flags a lifter who loads heavier on their own", () => {
    const more = [...sets, row("x", "2026-12-02", "Bench", 1, 300, 1), row("s4", "2026-12-11", "Bench", 1, 190, 5), row("s4", "2026-12-11", "Bench", 2, 190, 4)];
    const t = tryTrack([out(item({ basis_session_id: "s3", basis_day: "2026-12-08" })), out(item({ also_after: ["x"] }))], more);
    const b = t.lifts[0];
    expect(b.attempts.map((a) => a.session_id)).toEqual(["s4", "s2"]);
    expect(b.attempts[0]).toMatchObject({ heavier: 2, met: 1 });
    expect(t.aheadOfTry).toEqual([]);
  });
});
