import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  QuarantineError,
  localDay,
  parseHealthFile,
  parseProgramFile,
  parseSessionFile,
  toIso,
} from "./parse";

// Real export files stay out of the repo (health data). Point HEALTH_FIXTURES at a folder of them.
const FIXTURES = process.env.HEALTH_FIXTURES ?? "";
const UNITS: Record<string, string | null> = {
  step_count: "count",
  weight_body_mass: "lb",
  dietary_energy: "kcal",
  heart_rate_avg: "count/min",
};

const metric = (name: string, units: string, rec: Record<string, unknown>) => ({ name, units, data: [rec] });
const healthJson = (...metrics: unknown[]) => ({ data: { metrics } });

describe("dates", () => {
  it("keeps the local calendar day across DST offsets", () => {
    expect(localDay("2026-08-31 00:00:00 -0400")).toBe("2026-08-31");
    expect(localDay("2026-11-25 00:00:00 -0500")).toBe("2026-11-25");
    expect(toIso("2026-11-24 23:23:00 -0500")).toBe("2026-11-24T23:23:00-05:00");
  });
  it("rejects unknown formats", () => {
    expect(() => toIso("2026-11-24T23:23:00Z")).toThrow(QuarantineError);
  });
});

describe("parseHealthFile (synthetic)", () => {
  const name = "HealthAutoExport-2026-11-20.json";

  it("parses standard, heart rate and sleep records", () => {
    const r = parseHealthFile(
      name,
      healthJson(
        metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: 9000, source: "" }),
        metric("heart_rate", "count/min", { date: "2026-11-20 00:00:00 -0500", Avg: 70.5, Min: 50, Max: 120 }),
        metric("sleep_analysis", "hr", {
          date: "2026-11-20 00:00:00 -0500", totalSleep: 8, core: 5, deep: 1.5, rem: 1.5, awake: 0.2,
          inBed: 8.3, asleep: 0, sleepStart: "2026-11-19 23:00:00 -0500", sleepEnd: "2026-11-20 07:15:00 -0500",
          source: "Watch",
        }),
      ),
      UNITS,
    );
    expect(r.day).toBe("2026-11-20");
    const byName = Object.fromEntries(r.metrics.map((m) => [m.metric, m.value]));
    expect(byName).toMatchObject({ step_count: 9000, heart_rate_avg: 70.5, heart_rate_min: 50, heart_rate_max: 120, sleep_total_hr: 8 });
    expect(r.metrics.find((m) => m.metric === "step_count")?.source).toBeNull();
    expect(r.sleep?.sleep_start).toBe("2026-11-19T23:00:00-05:00");
    expect(r.sleep?.stages_mismatch).toBe(false);
    expect(r.warnings).toEqual([]);
  });

  it("treats a zero-sleep record (tracker not worn) as a missing night", () => {
    const r = parseHealthFile(
      name,
      healthJson(
        metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: 4000 }),
        metric("sleep_analysis", "hr", { date: "2026-11-20 00:00:00 -0500", totalSleep: 0, inBed: 7.5, asleep: 0, source: "iPhone" }),
      ),
      UNITS,
    );
    expect(r.sleep).toBeNull();
    expect(r.metrics.some((m) => m.metric === "sleep_total_hr")).toBe(false);
    expect(r.metrics.find((m) => m.metric === "step_count")?.value).toBe(4000);
    expect(r.warnings.join()).toMatch(/no asleep time/);
  });

  it("treats a file with no sleep record as a missing night", () => {
    const r = parseHealthFile(name, healthJson(metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: 4000 })), UNITS);
    expect(r.sleep).toBeNull();
    expect(r.metrics.map((m) => m.metric)).toEqual(["step_count"]);
  });

  it("flags sleep stages that do not add up", () => {
    const r = parseHealthFile(
      name,
      healthJson(metric("sleep_analysis", "hr", { date: "2026-11-20 00:00:00 -0500", totalSleep: 8, core: 3, deep: 1, rem: 1 })),
      UNITS,
    );
    expect(r.sleep?.stages_mismatch).toBe(true);
    expect(r.warnings.join()).toMatch(/stages sum/);
  });

  it("keeps the last duplicate metric with a warning", () => {
    const r = parseHealthFile(
      name,
      healthJson(
        metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: 1, source: "" }),
        metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: 2, source: "" }),
      ),
      UNITS,
    );
    expect(r.metrics).toHaveLength(1);
    expect(r.metrics[0].value).toBe(2);
    expect(r.warnings.join()).toMatch(/duplicate/);
  });

  it("stores unknown metrics without failing", () => {
    const r = parseHealthFile(
      name,
      healthJson(metric("new_thing", "x", { date: "2026-11-20 00:00:00 -0500", qty: 3, source: "" })),
      UNITS,
    );
    expect(r.metrics[0]).toMatchObject({ metric: "new_thing", value: 3, unit: "x" });
  });

  it.each([
    ["bad file name", "notes.json", healthJson()],
    ["missing data.metrics", name, { foo: 1 }],
    ["date mismatch", name, healthJson(metric("step_count", "count", { date: "2026-11-21 00:00:00 -0500", qty: 1 }))],
    ["unit change", name, healthJson(metric("weight_body_mass", "kg", { date: "2026-11-20 00:00:00 -0500", qty: 80 }))],
    ["non-numeric qty", name, healthJson(metric("step_count", "count", { date: "2026-11-20 00:00:00 -0500", qty: "x" }))],
    ["multiple samples", name, { data: { metrics: [{ name: "step_count", units: "count", data: [
      { date: "2026-11-20 00:00:00 -0500", qty: 1 }, { date: "2026-11-20 00:00:00 -0500", qty: 2 }] }] } }],
  ])("quarantines: %s", (_label, fileName, json) => {
    expect(() => parseHealthFile(fileName as string, json, UNITS)).toThrow(QuarantineError);
  });
});

describe.runIf(FIXTURES && existsSync(FIXTURES))("parseHealthFile (real exports)", () => {
  const load = (f: string) => JSON.parse(readFileSync(join(FIXTURES, f), "utf8"));

  it("parses a sparse day (no food logged)", () => {
    const r = parseHealthFile("HealthAutoExport-2026-08-24.json", load("HealthAutoExport-2026-08-24.json"), UNITS);
    expect(r.metrics).toHaveLength(8);
    expect(r.metrics.some((m) => m.metric === "dietary_energy")).toBe(false);
    expect(r.sleep).toBeNull();
  });

  it("parses a full day with sleep and heart rate", () => {
    const r = parseHealthFile("HealthAutoExport-2026-11-25.json", load("HealthAutoExport-2026-11-25.json"), UNITS);
    const names = r.metrics.map((m) => m.metric);
    expect(names).toEqual(expect.arrayContaining(["dietary_energy", "heart_rate_avg", "sleep_total_hr", "weight_body_mass"]));
    expect(r.sleep?.total_sleep_hr).toBeCloseTo(9.72, 1);
    expect(r.sleep?.stages_mismatch).toBe(false);
  });

  it("parses today's partial file", () => {
    const r = parseHealthFile("HealthAutoExport-2026-11-26.json", load("HealthAutoExport-2026-11-26.json"), UNITS);
    expect(r.metrics.length).toBeGreaterThan(0);
  });
});

describe("parseSessionFile", () => {
  const base = {
    schema_version: 1,
    type: "session",
    session_id: "7d3f1c2a-8b9e-4f10-9a7b-1c2d3e4f5a6b",
    program_version: "2026-11-27T21:00:00-05:00",
    date: "2026-11-27",
    sent_at: "2026-11-27T18:42:10-05:00",
    day: "Anterior",
    session_note: "",
    exercises: [
      { name: "Flat Bench", order: 1, unilateral: false, limiter: "Chest",
        sets: [{ set: 1, weight: 185, reps: 6, rir: 2, unit: "lb", note: "" }] },
    ],
  };

  it("accepts a valid session", () => {
    const r = parseSessionFile(base, "2026-11-27");
    expect(r.session.exercises[0].sets[0].rir).toBe(2);
    expect(r.warnings).toEqual([]);
  });

  it("warns when RIR is blank", () => {
    const s = structuredClone(base);
    (s.exercises[0].sets[0] as Record<string, unknown>).rir = null;
    expect(parseSessionFile(s, "2026-11-27").warnings.join()).toMatch(/no RIR/);
  });

  it.each([
    ["future date", { ...base, date: "2026-11-28" }],
    ["reps out of range", { ...base, exercises: [{ ...base.exercises[0], sets: [{ set: 1, weight: 1, reps: 101, rir: 1 }] }] }],
    ["RIR out of range", { ...base, exercises: [{ ...base.exercises[0], sets: [{ set: 1, weight: 1, reps: 5, rir: 9 }] }] }],
    ["negative weight", { ...base, exercises: [{ ...base.exercises[0], sets: [{ set: 1, weight: -5, reps: 5, rir: 1 }] }] }],
    ["duplicate set", { ...base, exercises: [{ ...base.exercises[0], sets: [{ set: 1, weight: 1, reps: 5 }, { set: 1, weight: 1, reps: 5 }] }] }],
    ["duplicate exercise", { ...base, exercises: [base.exercises[0], base.exercises[0]] }],
    ["bad session id", { ...base, session_id: "abc" }],
    ["no exercises", { ...base, exercises: [] }],
  ])("quarantines: %s", (_label, json) => {
    expect(() => parseSessionFile(json, "2026-11-27")).toThrow(QuarantineError);
  });
});

describe("schema v2 sessions (warmups, rest)", () => {
  const v2 = {
    schema_version: 2, type: "session", session_id: "7d3f1c2a-8b9e-4f10-9a7b-1c2d3e4f5a6b",
    program_version: "p", date: "2026-11-27", sent_at: "2026-11-27T18:42:10-05:00", day: "Anterior", session_note: "",
    exercises: [{ name: "Flat Bench", order: 1, unilateral: false, limiter: null, sets: [
      { set: 1, weight: 135, reps: 5, warmup: true, rest_min: null },
      { set: 1, weight: 185, reps: 6, rir: 1, rest_min: 3 },
      { set: 2, weight: 185, reps: 5, rir: 0, rest_min: 3.5 },
    ] }],
  };
  it("accepts a warmup and a working set with the same set number", () => {
    const r = parseSessionFile(v2, "2026-11-27");
    expect(r.session.exercises[0].sets.filter((x) => x.warmup)).toHaveLength(1);
    expect(r.warnings).toEqual([]); // warmups don't need RIR
  });
  it("rejects a duplicate working set and an impossible rest", () => {
    const dup = structuredClone(v2);
    dup.exercises[0].sets.push({ set: 2, weight: 185, reps: 5, rir: 0, rest_min: 3 } as never);
    expect(() => parseSessionFile(dup, "2026-11-27")).toThrow(QuarantineError);
    const rest = structuredClone(v2);
    (rest.exercises[0].sets[1] as Record<string, unknown>).rest_min = 45;
    expect(() => parseSessionFile(rest, "2026-11-27")).toThrow(QuarantineError);
  });
});

describe("parseProgramFile", () => {
  it("accepts v2 rep ranges and rejects a reversed one", () => {
    const p = {
      schema_version: 2, type: "program", program_version: "v", applied_at: "2026-11-27T21:00:00-05:00",
      days: [{ day: "Anterior", exercises: [{ name: "Flat Bench", order: 1, sets: 2, unilateral: false, rep_min: 5, rep_max: 8, warmups: 1 }] }],
    };
    expect(parseProgramFile(p).days[0].exercises[0].rep_max).toBe(8);
    const bad = structuredClone(p);
    bad.days[0].exercises[0].rep_min = 9;
    expect(() => parseProgramFile(bad)).toThrow(QuarantineError);
  });

  it("accepts a program and rejects a broken one", () => {
    const p = {
      schema_version: 1, type: "program", program_version: "2026-11-27T21:00:00-05:00",
      applied_at: "2026-11-27T21:00:00-05:00",
      days: [{ day: "Anterior", exercises: [{ name: "Flat Bench", order: 1, sets: 2, unilateral: false }] }],
    };
    expect(parseProgramFile(p).days[0].day).toBe("Anterior");
    expect(() => parseProgramFile({ ...p, days: [] })).toThrow(QuarantineError);
  });
});
