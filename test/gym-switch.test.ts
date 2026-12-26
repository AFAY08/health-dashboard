/** Home and college gyms (ADR-096): stored Try numbers, the first time on a machine, the engine, PRs. All data synthetic. */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { liftSummary, prExposures } from "@/lib/coach/lifts";
import { tryTrack } from "@/lib/coach/try-track";
import type { CoachRaw, SetRow } from "@/lib/coach/types";
import { convertTryOutputs, firstOnMachine, gymFactor, type GymState, parseGymState } from "@/lib/gym-units";
import { sessionSummary } from "@/lib/workout-summary";

const step = () => 5;
const state = (gym: "college" | "home", fly: number | null = 1.5): GymState => ({
  gym,
  lifts: {
    "Low to High Cable Fly": { differs: true, ratio: fly, provisional: false, anchor_day: null, ref_day: null },
    Bench: { differs: false, ratio: null, provisional: false, anchor_day: null, ref_day: null },
  },
});
const tryOut = (gym: string | undefined, items: { exercise: string; sets: { weight: number; reps: number }[] }[]) => ({
  ...(gym ? { gym } : {}), lift_suggestions: { items: items.map((x) => ({ ...x, day_name: "Anterior", basis_session_id: "b" })) },
});
const itemsOf = (o: unknown) => (o as { lift_suggestions: { items: { exercise: string; sets: { weight: number; reps: number }[] }[] } }).lift_suggestions.items;

describe("the gym state and its factor", () => {
  it("reads gym_state(), and nothing converts without it", () => {
    expect(parseGymState({ gym: "home", lifts: { Fly: { differs: true, ratio: "1.25", provisional: true } } }))
      .toEqual({ gym: "home", lifts: { Fly: { differs: true, ratio: 1.25, provisional: true, anchor_day: null, ref_day: null } } });
    expect(parseGymState(null)).toBeNull();
    expect(parseGymState({ gym: "hotel", lifts: {} })).toBeNull();
  });
  it("same rule as SQL gym_factor: times the ratio going home, divided coming back, 1 without one", () => {
    expect(gymFactor(1.5, "college", "home")).toBe(1.5);
    expect(gymFactor(1.5, "home", "college")).toBeCloseTo(1 / 1.5);
    expect(gymFactor(1.5, "home", "home")).toBe(1);
    expect(gymFactor(null, "college", "home")).toBe(1);
  });
});

describe("stored Try numbers made at the other gym", () => {
  const outputs = [tryOut(undefined, [
    { exercise: "Low to High Cable Fly", sets: [{ weight: 20, reps: 9 }, { weight: 20, reps: 8 }] },
    { exercise: "Bench", sets: [{ weight: 185, reps: 6 }] },
  ])];
  it("a checked lift converts by its ratio onto the load steps; a barbell lift is untouched; before ADR-096 a Try is college", () => {
    const [home] = convertTryOutputs(outputs, "home", state("home"), step);
    expect(itemsOf(home).map((x) => [x.exercise, x.sets.map((s) => `${s.weight}-${s.reps}`).join(" | ")]))
      .toEqual([["Low to High Cable Fly", "30-9 | 30-8"], ["Bench", "185-6"]]);
  });
  it("a checked lift with no ratio yet has no Try at the other gym (its first session there sets the numbers)", () => {
    const [home] = convertTryOutputs(outputs, "home", state("home", null), step);
    expect(itemsOf(home).map((x) => x.exercise)).toEqual(["Bench"]);
  });
  it("Try numbers made at the session's gym pass through", () => {
    const made = [tryOut("home", [{ exercise: "Low to High Cable Fly", sets: [{ weight: 32.5, reps: 9 }] }])];
    expect(convertTryOutputs(made, "home", state("home"), step)).toEqual(made);
    expect(itemsOf(convertTryOutputs(made, "college", state("college"), () => 2.5)[0])[0].sets).toEqual([{ weight: 22.5, reps: 9 }]);
  });
});

describe("the first time on a machine", () => {
  const rows = [{ exercise: "Low to High Cable Fly", gym: "college" }, { exercise: "Bench", gym: "college" }, { exercise: "Lat Pulldown", gym: "home" }];
  it("a checked lift with history only at the other gym; never an unchecked lift or one already done here", () => {
    const s: GymState = { ...state("home"), lifts: { ...state("home").lifts, "Lat Pulldown": { differs: true, ratio: null, provisional: true, anchor_day: null, ref_day: null } } };
    expect([...firstOnMachine(rows, ["Low to High Cable Fly", "Bench", "Lat Pulldown", "Leg Extension"], "home", s)]).toEqual(["Low to High Cable Fly"]);
    expect(firstOnMachine(rows, ["Low to High Cable Fly"], "home", null).size).toBe(0);
  });
});

// Fly at college twice, then the first two at home (the view's numbers, converted to the toggle: home).
const fly = (id: string, day: string, weight: number, reps: number[], gym: string, role: SetRow["gym_role"] = null, logged = weight): SetRow[] =>
  reps.map((r, i) => ({ session_id: id, day, day_name: "Anterior", exercise: "Low to High Cable Fly", exercise_order: 1, set_no: i + 1, weight, reps: r, rir: 1,
    is_warmup: false, rest_min: 2, e1rm: Math.round(weight * (1 + (r + 1) / 30) * 10) / 10, gym, gym_role: role, logged_weight: logged }));
const history = [
  ...fly("c1", "2026-12-01", 30, [7, 7], "college", null, 20), ...fly("c2", "2026-12-04", 30, [8, 8], "college", null, 20),
  ...fly("c3", "2026-12-08", 30, [8, 8], "college", null, 20),
  ...fly("h1", "2026-12-15", 30, [8, 7], "home", "calibration"), ...fly("h2", "2026-12-18", 27.5, [12, 12], "home", "anchor"),
];

describe("PRs and the summary at the switch", () => {
  it("the anchor is never a PR, even with the most weight × reps; the other first session isn't compared", () => {
    const l = liftSummary(history, "Low to High Cable Fly", undefined);
    expect(l.last?.gymStart).toBe(true);
    expect(l.isPr).toBe(false);
    expect(l.exposures.find((e) => e.session_id === "h1")?.flag?.kind).toBe("gym_switch");
    expect(prExposures(l.exposures)).toEqual([]);
    expect(prExposures(l.exposures.map((e) => ({ ...e, gymStart: false }))).map((e) => e.session_id)).toEqual(["h2"]);
  });
  it("the next session beats the anchor's best set: a PR", () => {
    const l = liftSummary([...history, ...fly("h3", "2026-12-22", 27.5, [13, 12], "home")], "Low to High Cable Fly", undefined);
    expect(l.isPr).toBe(true);
  });
  it("the home numbers start at the anchor: beating it is a PR even under the converted college best", () => {
    // College's best set reads 30 × 8 = 240 at home; the anchor 25 × 8 = 200; then 25 × 9 = 225.
    const h = [...history.filter((x) => x.gym === "college"), ...fly("h1", "2026-12-15", 30, [6, 6], "home", "calibration"),
      ...fly("h2", "2026-12-18", 25, [8, 8], "home", "anchor"), ...fly("h3", "2026-12-22", 25, [9, 8], "home")];
    const l = liftSummary(h, "Low to High Cable Fly", undefined);
    expect(l.isPr).toBe(true);
    expect(l.signal.sessionsSincePr).toBe(0);
    expect(prExposures(l.exposures).map((e) => e.session_id)).toEqual(["h3"]);
  });
  it("the first session back at college starts college's numbers again: not a PR, not compared; the next one can be", () => {
    // In college numbers (ratio 1.5): home 27.5 × 13 reads 18.33 × 13 = 238; back at college 20 × 9 = 180, then 20 × 10.
    const back = [...history, ...fly("h3", "2026-12-22", 27.5, [13, 12], "home")].map((x) => ({ ...x, weight: x.gym === "home" ? Math.round((x.weight / 1.5) * 100) / 100 : 20 }));
    const b1 = [...back, ...fly("b1", "2027-01-10", 22.5, [12, 12], "college")];
    const l1 = liftSummary(b1, "Low to High Cable Fly", undefined);
    expect(l1.last?.gymStart).toBe(true);
    expect(l1.isPr).toBe(false);
    expect(l1.signal.lastPct).toBeNull();
    expect(l1.signal.sessionsSincePr).toBe(0);
    expect(sessionSummary({ sessionId: "b1", dayName: "Anterior", day: "2027-01-10", exercises: ["Low to High Cable Fly"], sets: b1 }).notCompared)
      .toEqual([{ exercise: "Low to High Cable Fly", why: "gym" }]);
    const l2 = liftSummary([...b1, ...fly("b2", "2027-01-13", 22.5, [12, 13], "college")], "Low to High Cable Fly", undefined);
    expect(l2.last?.gymStart).toBeUndefined();
    expect(l2.isPr).toBe(true);
    expect(prExposures(l2.exposures).map((e) => e.session_id)).toContain("b2");
    expect(prExposures(l2.exposures).map((e) => e.session_id)).not.toContain("b1");
  });
  it("an unconverted lift never restarts at a switch", () => {
    const bench = (id: string, day: string, w: number, reps: number[], gym: string) =>
      fly(id, day, w, reps, gym).map((x) => ({ ...x, exercise: "Bench" }));
    const l = liftSummary([...bench("c1", "2026-12-01", 185, [8, 7], "college"), ...bench("c2", "2026-12-04", 185, [8, 8], "college"),
      ...bench("h1", "2026-12-15", 185, [7, 7], "home")], "Bench", undefined);
    expect(l.exposures.some((e) => e.gymStart)).toBe(false);
    expect(l.signal.sessionsSincePr).toBe(1);
  });
  it("Finished says the first sessions on the machine set its numbers, not up or down", () => {
    const s = sessionSummary({ sessionId: "h2", dayName: "Anterior", day: "2026-12-18", exercises: ["Low to High Cable Fly"], sets: history });
    expect(s.prs).toEqual([]);
    expect(s.notCompared).toEqual([{ exercise: "Low to High Cable Fly", why: "gym" }]);
  });
});

describe("the Try engine across the switch", () => {
  const program = [{ day_name: "Anterior", exercise: "Low to High Cable Fly", sets: 2, order: 1, rep_min: 6, rep_max: 15 }];
  const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
  const raw = (sets: SetRow[], gym: GymState): CoachRaw => ({
    through: "2026-12-20", dayOne: "2000-01-01", sets, program, movements: [], stallCards: [], weights: [], nights: [], rhr: [], steps: [], caffeine: [],
    notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [], gym,
  } as CoachRaw);
  it("the first time at home: no Try, and the reason says the session sets the numbers", () => {
    const college = history.filter((s) => s.gym === "college");
    const c = buildCoach(raw(college, state("home", null)));
    expect(c.suggestions.items).toEqual([]);
    expect(c.suggestions.skipped[0].reason).toMatch(/^first time on the home machine/);
  });
  it("last time at the other gym: the Try is on this gym's load steps, reps from each set's e1RM", () => {
    // Back at college: the last session (home) reads in college numbers, 27.5 / 1.5 = 18.33.
    const back = history.map((s) => ({ ...s, weight: s.gym === "home" ? Math.round((s.weight / 1.5) * 100) / 100 : 20 }));
    const t = buildCoach(raw(back, state("college"))).suggestions.items[0];
    expect(t.sets.every((s) => s.weight % 2.5 === 0)).toBe(true);
    expect(t.why).toMatch(/converted to college numbers/);
  });
});

describe("Try met across the switch", () => {
  it("a college Try used at home is judged in home numbers, against what was typed", () => {
    const out = [{ lift_suggestions: { items: [{ exercise: "Low to High Cable Fly", day_name: "Anterior", basis_session_id: "c3", basis_day: "2026-12-08",
      sets: [{ weight: 20, reps: 9 }, { weight: 20, reps: 9 }] }] } }];
    const sets = [...fly("c3", "2026-12-08", 20, [8, 8], "college"), ...fly("h1", "2026-12-15", 20, [9, 9], "home", null, 30)];
    const t = tryTrack(out, sets, state("college"));
    expect(t.lifts[0].attempts[0]).toMatchObject({ tried: "30-9 | 30-9", met: 2, of: 2 });
  });
});
