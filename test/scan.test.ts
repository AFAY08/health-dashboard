/** The discovery scan (ADR-082) and its statistics. All data synthetic. */
import { describe, expect, it } from "vitest";
import { buildCoach } from "@/lib/coach";
import { discoveryScan, noticeRecord, type ScanInput } from "@/lib/coach/scan";
import type { LiftSummary } from "@/lib/coach/lifts";
import { permutationP, rng } from "@/lib/coach/patterns";
import type { CoachRaw, SetRow } from "@/lib/coach/types";
import { benjaminiHochberg, mannKendall, normalCdf, ranks, theilSen } from "@/lib/stats";
import { addDays, eachDay } from "@/lib/time";

describe("statistics helpers", () => {
  it("ranks ties by their average rank", () => {
    expect(ranks([10, 20, 20, 5])).toEqual([2, 3.5, 3.5, 1]);
  });
  it("normal CDF, Mann-Kendall and Theil-Sen", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    const up = mannKendall([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])!;
    expect(up.tau).toBe(1);
    expect(up.p).toBeLessThan(0.001);
    expect(mannKendall([3, 3, 3, 3, 3])).toBeNull();   // no variance
    expect(theilSen([{ t: 0, y: 1 }, { t: 1, y: 3 }, { t: 2, y: 5 }, { t: 3, y: 7 }, { t: 4, y: 100 }])).toBe(2);   // robust to the outlier
  });
  it("Benjamini-Hochberg q-values (the textbook example) keep nulls out of the count", () => {
    const q = benjaminiHochberg([0.01, 0.04, 0.03, null, 0.005]);
    expect(q[3]).toBeNull();
    expect(q[4]).toBeCloseTo(0.02, 6);
    expect(q[0]).toBeCloseTo(0.02, 6);
    expect(q[2]).toBeCloseTo(0.04, 6);
    expect(q[1]).toBeCloseTo(0.04, 6);
  });
  it("a sequential permutation p stops early on a null difference and runs every shuffle on a real one", () => {
    const a = [5, 6, 7, 5, 6, 7, 5, 6], b = [6, 5, 7, 6, 5, 7, 6, 5];
    const full = permutationP(a, b, 2000) as number, early = permutationP(a, b, 2000, 100) as number;
    expect(full).toBeGreaterThan(0.5);
    expect(Math.abs(early - full)).toBeLessThan(0.15); // stopped at 100 beats: hits / shuffles done, close to the full p
    const far = [9, 10, 11, 10, 9, 11, 10, 10];
    expect(permutationP(a, far, 2000, 100)).toBe(permutationP(a, far, 2000)); // never 100 beats: the same p as without stopping
    expect(permutationP(a, far, 2000) as number).toBeLessThan(0.002);
  });
});

const DAY1 = "2026-11-01", THROUGH = "2026-12-20";
const DAYS = eachDay(DAY1, THROUGH);
/** Mon / Wed / Fri lift days. */
const schedule = new Map([[1, "Anterior"], [3, "Anterior"], [5, "Anterior"]]);
const isLiftDay = (d: string) => schedule.has(new Date(`${d}T12:00:00Z`).getUTCDay());

/** "In bed" at `m` minutes on the bedtime scale (1440 = midnight) for the night that wakes on `day`, as a New York time. */
const bedIso = (day: string, m: number) => {
  const onEvening = m < 1440, x = Math.round(onEvening ? m : m - 1440);
  const hh = String(Math.floor(x / 60)).padStart(2, "0"), mm = String(x % 60).padStart(2, "0");
  return `${onEvening ? addDays(day, -1) : day}T${hh}:${mm}:00-05:00`;
};

interface Plant { bedShift?: number; stepsPerf?: boolean; restDrop?: boolean; seed?: number }
/** Fifty days of plain noise around steady values, with an optional planted effect. */
function dataset(p: Plant = {}): ScanInput {
  const r = rng(p.seed ?? 7);
  const noise = (sd: number) => (r() - 0.5) * 2 * sd;
  const last7 = new Set(DAYS.slice(-7));
  const nights = DAYS.map((day) => ({ day, total_sleep_hr: 7.5 + noise(0.6), sleep_start: bedIso(day, 1425 + noise(30) + (p.bedShift && last7.has(day) ? p.bedShift : 0)) }));
  const steps = DAYS.map((day) => ({ day, value: 8000 + noise(2500) }));
  const stepsOn = new Map(steps.map((s) => [s.day, s.value]));
  const liftDays = DAYS.filter(isLiftDay);
  const sets: SetRow[] = [];
  const exposures = new Map<string, { day: string; e1rm: number; flag: null }[]>([["Bench", []], ["Row", []]]);
  for (const [k, day] of liftDays.entries()) {
    for (const ex of ["Bench", "Row"]) {
      // Performance: +2% after a high-step day when planted, else noise around +0.5%.
      const prev = exposures.get(ex)!.at(-1)?.e1rm ?? 200;
      const before = stepsOn.get(addDays(day, -1)) ?? 8000;
      const change = p.stepsPerf ? (before > 8000 ? 2 : -1) + noise(0.6) : 0.5 + noise(1.5);
      exposures.get(ex)!.push({ day, e1rm: k === 0 ? 200 : prev * (1 + change / 100), flag: null });
      const rest2 = 1.5 + r() * 3;
      // Reps lost from set 1 to set 2 (counting RIR): shrinks with rest when planted.
      const drop = p.restDrop ? Math.max(0, Math.round(4 - rest2 + noise(0.4))) : Math.round(1.5 + noise(1));
      sets.push({ session_id: `s-${day}`, day, day_name: "Anterior", exercise: ex, exercise_order: 1, set_no: 1, weight: 185, reps: 8, rir: 1, is_warmup: false, rest_min: null, e1rm: 0 });
      sets.push({ session_id: `s-${day}`, day, day_name: "Anterior", exercise: ex, exercise_order: 1, set_no: 2, weight: 185, reps: Math.max(1, 8 - drop), rir: 1, is_warmup: false, rest_min: Math.round(rest2 * 10) / 10, e1rm: 0 });
    }
  }
  const lifts = new Map([...exposures].map(([exercise, ex]) => [exercise, { exercise, exposures: ex } as unknown as LiftSummary]));
  return {
    through: THROUGH, dayOne: DAY1, nights, steps,
    rhr: DAYS.map((day) => ({ day, value: 58 + noise(2) })),
    caffeine: DAYS.map((day) => ({ day, value: 200 + noise(80) })),
    nutrition: DAYS.map((day) => ({ day, protein: 150 + noise(20), kcal: null, overridden: false, status: "complete" })),
    sessions: liftDays.map((day) => ({ session_id: `s-${day}`, day, day_name: "Anterior", session_note: null, duration_min: 95 + noise(8), started_at: `${day}T17:${String(Math.floor(r() * 50) + 10)}:00-05:00` })),
    sets, flags: [], lifts, schedule, firing: [],
  };
}

describe("the discovery scan (ADR-082)", () => {
  it("pure noise: across ten datasets, almost never a finding (the family is corrected together)", () => {
    const withFinding = Array.from({ length: 10 }, (_, k) => discoveryScan(dataset({ seed: 100 + k }))).filter((s) => s.findings.length > 0);
    expect(withFinding.length).toBeLessThanOrEqual(1);
    const s = discoveryScan(dataset());
    expect(s.checked).toBeGreaterThan(20);
    expect(s.line).toMatch(/^Tested \d+ things in your data since Sun Nov 1: \d+ findings?, \d+ leads? that could be chance, \d+ quiet/);
  });

  it("a planted bedtime shift is a finding, dated, with its numbers; a firing sleep flag marks it covered", () => {
    const s = discoveryScan(dataset({ bedShift: 90 }));
    const f = s.findings.find((x) => x.key === "shift:bedtime");
    expect(f).toBeDefined();
    expect(f!.line).toMatch(/^Bedtime: the last 7 days averaged \d\d:\d\d vs \d\d:\d\d before \(since Sun Nov 1\), \d+ min later \(n = 7 vs 43 nights\)$/);
    expect(f!.q).toBeLessThanOrEqual(0.1);
    expect(f!.since! >= addDays(THROUGH, -6) && f!.since! <= THROUGH).toBe(true);
    expect(f!.refs[0]).toEqual({ kind: "day", id: THROUGH });
    expect(f!.covered).toBeNull();
    const covered = discoveryScan({ ...dataset({ bedShift: 90 }), firing: ["sleep:late"] }).findings.find((x) => x.key === "shift:bedtime");
    expect(covered!.covered).toBe("sleep:late");
  });

  it("steps the day before a session → how its lifts moved", () => {
    const f = discoveryScan(dataset({ stepsPerf: true })).findings.find((x) => x.key === "before:steps");
    expect(f).toBeDefined();
    expect(f!.line).toMatch(/^Steps the day before a session: with more steps \([\d,]+ or more\), lifts moved \+\d\.\d% vs -\d\.\d% with fewer \(avg e1RM change per lift; n = \d+ sessions, rho 0\.\d\d\)$/);
    expect(f!.effectKind).toBe("rho");
  });

  it("rest before a set vs reps lost, within each lift", () => {
    const f = discoveryScan(dataset({ restDrop: true })).findings.find((x) => x.key === "set:rest_drop");
    expect(f).toBeDefined();
    expect(f!.effect!).toBeLessThan(0);
    expect(f!.line).toMatch(/after a longer rest than that lift's usual, the next set lost \d\.\d reps \(counting RIR\) vs \d\.\d after a shorter one \(n = \d+ same-weight set pairs over 2 lifts/);
  });

  it("with three days of data everything waits, and each test says the morning it can first run", () => {
    const short = { ...dataset(), through: "2026-11-03" };
    const s = discoveryScan(short);
    expect(s.findings).toEqual([]);
    expect(s.leads).toEqual([]);
    const steps = s.waiting.find((x) => x.key === "before:steps")!;
    expect(steps.callOn! > "2026-11-03").toBe(true);
    // Nov 2 is the first session (no change yet): ten more lift days (Mon/Wed/Fri) end Wed Nov 25, called the morning after.
    expect(steps.callOn).toBe("2026-11-26");
    expect(s.waiting.find((x) => x.key === "drift:sleep_h")!.callOn).toBe(addDays("2026-11-03", 12));
  });

  it("never tests bodyweight, calories or fiber, and never gives advice", () => {
    const s = discoveryScan(dataset({ bedShift: 90, stepsPerf: true, restDrop: true }));
    const all = [...s.findings, ...s.leads];
    expect([...all.map((x) => x.key), ...s.quiet.map((x) => x.key), ...s.waiting.map((x) => x.key)].join(" ")).not.toMatch(/weight|kcal|calor|fiber/i);
    for (const x of all) expect(x.line).not.toMatch(/should|try to|aim|eat |go to bed|you need/i);
  });

  it("is deterministic: the same data gives the same answer", () => {
    expect(discoveryScan(dataset({ seed: 3 }))).toEqual(discoveryScan(dataset({ seed: 3 })));
  });
});

describe("how the coach's findings landed", () => {
  it("counts raised, known and wrong, and names the area known most", () => {
    const n = (area: string, feedback: string | null) => ({ area, feedback });
    const r = noticeRecord([n("training", "known"), n("training", "known"), n("training", null), n("body", "known"), n("sleep", null), n("body", "wrong")]);
    expect(r).toMatchObject({ raised: 6, known: 3, wrong: 1 });
    expect(r.line).toBe("Your findings, last 30 days: 6 raised, 3 already known (50%), 1 marked wrong; known or wrong most in body (2 of 2)");
    expect(noticeRecord([]).line).toBe("No findings of your own in the last 30 days");
  });
});

describe("buildCoach carries the scan", () => {
  it("coach.scan and coach.flagReview.record are in the context", () => {
    const goals = { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.2, weekly_rate_pct: 0.1, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: null };
    const raw: CoachRaw = { through: THROUGH, dayOne: DAY1, sets: [], program: [], movements: [], stallCards: [], weights: [], nights: dataset().nights, rhr: [], steps: [], caffeine: [],
      notes: [], goals, liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [], sessionNotes: [] };
    const c = buildCoach(raw);
    expect(c.scan).not.toBeNull();
    expect(c.scan!.checked).toBeGreaterThan(0);
    expect(c.flagReview.record.line).toBe("No findings of your own in the last 30 days");
  });
});
