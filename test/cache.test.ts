/**
 * ADR-035: the dashboard shares the coach data across requests until a write. Two things must hold:
 * the cache serves one load per data version (and reloads after the version changes), and the engine
 * never mutates what it is given (the cached raw rows are shared by every request).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCoach } from "@/lib/coach";
import type { CoachRaw, SetRow } from "@/lib/coach/types";
import { addDays, eachDay } from "@/lib/time";

let ver = "v1";
const updated: string[] = [];
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<string>) => async () => { void fn; if (ver === "none") throw new Error("no incremental cache"); return ver; },
  updateTag: (t: string) => { updated.push(`update:${t}`); },
  revalidateTag: (t: string) => { updated.push(`revalidate:${t}`); },
  revalidatePath: (p: string) => { updated.push(`path:${p}`); },
}));

const { cachedLoad, revalidate, dataChanged, DATA_TAG } = await import("@/lib/cache");

describe("cachedLoad", () => {
  beforeEach(() => { ver = "v1"; updated.length = 0; });

  it("loads once per version and key, and again after a write", async () => {
    let n = 0;
    const load = async () => ++n;
    expect(await cachedLoad("t1", "2026-12-07", load)).toBe(1);
    expect(await cachedLoad("t1", "2026-12-07", load)).toBe(1);
    ver = "v2"; // a write expired the tag
    expect(await cachedLoad("t1", "2026-12-07", load)).toBe(2);
    expect(await cachedLoad("t1", "2026-12-08", load)).toBe(3); // a new day
  });

  it("shares one load between concurrent callers", async () => {
    let n = 0;
    const load = () => new Promise<number>((r) => setTimeout(() => r(++n), 5));
    const [a, b] = await Promise.all([cachedLoad("t2", "d", load), cachedLoad("t2", "d", load)]);
    expect([a, b, n]).toEqual([1, 1, 1]);
  });

  it("does not keep a failed load", async () => {
    let n = 0;
    const load = async () => { n++; if (n === 1) throw new Error("db down"); return n; };
    await expect(cachedLoad("t3", "d", load)).rejects.toThrow("db down");
    expect(await cachedLoad("t3", "d", load)).toBe(2);
  });

  it("caches nothing where Next's cache isn't available", async () => {
    ver = "none";
    let n = 0;
    const load = async () => ++n;
    expect(await cachedLoad("t4", "d", load)).toBe(1);
    expect(await cachedLoad("t4", "d", load)).toBe(2);
  });

  it("actions expire the tag before clearing the page; route handlers expire it without throwing", () => {
    revalidate("/", "layout");
    dataChanged();
    expect(updated).toEqual([`update:${DATA_TAG}`, "path:/", `revalidate:${DATA_TAG}`]);
  });
});

const deepFreeze = <T,>(o: T): T => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
};

describe("the engine never mutates its input (cached raw rows are shared)", () => {
  it("builds the same coach twice from frozen raw rows", () => {
    const THROUGH = "2026-12-20", D1 = "2026-11-20";
    const days = eachDay(addDays(D1, -10), THROUGH);
    const sets: SetRow[] = [];
    days.forEach((d, i) => { if (i % 3) return; const type = i % 2 ? "Anterior" : "Posterior"; const ex = type === "Anterior" ? "Bench" : "SLDL";
      for (let k = 1; k <= 3; k++) sets.push({ session_id: `s${d}`, day: d, day_name: type, exercise: ex, exercise_order: 1, set_no: k, weight: 185 + i, reps: 8 - k, rir: 1, is_warmup: false, rest_min: 2.5, e1rm: (185 + i) * (1 + (8 - k) / 30) }); });
    const raw: CoachRaw = deepFreeze({
      through: THROUGH, dayOne: D1, schedule: "Anterior Mon + Thu, Posterior Tue + Fri", sets,
      program: [{ day_name: "Anterior", exercise: "Bench", sets: 3, order: 1, rep_min: 3, rep_max: 8 }, { day_name: "Posterior", exercise: "SLDL", sets: 3, order: 1, rep_min: 3, rep_max: 8 }],
      movements: [], stallCards: [], coverage: [], muscles: [],
      weights: days.map((d, i) => ({ day: d, value: 160 + i * 0.05 })),
      nights: days.map((d) => ({ day: d, total_sleep_hr: 7.5, sleep_start: `${addDays(d, -1)}T23:10:00-05:00` })),
      rhr: days.map((d) => ({ day: d, value: 55 })), steps: days.map((d) => ({ day: d, value: 9000 })), caffeine: [],
      notes: [{ day: days[5], category: "Injury/Pain", text: "sharp pain in knee" }],
      goals: { goal: "lean_bulk", focus: "", weekly_gain_lb: 0.25, weekly_rate_pct: null, sleep_target_hr: 8, bedtime_target: "23:00:00", steps_target: 8000 },
      liftGoals: [], commitments: [], areas: [], checkins: [], flags: [], actions: [], corrections: [],
      sessionNotes: [...new Set(sets.map((s) => s.session_id))].map((id) => ({ session_id: id, day: id.slice(1), day_name: sets.find((s) => s.session_id === id)!.day_name, session_note: null, duration_min: 60 })),
      nutrition: days.map((d) => ({ day: d, kcal: 2800, protein: 150, overridden: false, status: "complete" })),
      metrics: {}, flagLog: [], changes: [], known: [], reviews: [], notices: [],
    } as CoachRaw);
    const a = buildCoach(raw);
    const b = buildCoach({ ...raw, program: raw.program.filter((p) => p.day_name === "Anterior"), schedule: null });
    expect(JSON.stringify(buildCoach(raw))).toEqual(JSON.stringify(a));
    expect(b.plan).toBeDefined();
    // coach.progress.trend: the answer 2 weeks ago, 1 week ago and now, from the data up to each day.
    expect(a.progress.trend.map((t) => t.through)).toEqual(["2026-12-06", "2026-12-13", THROUGH]);
    expect(a.progress.trend[2]).toMatchObject({ read: a.progress.read, up: a.progress.up.length });
  });
});
