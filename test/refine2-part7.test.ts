import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildLedger, monthlyMarkdown, monthlyReview, moved } from "@/lib/ledger";
import { pathOnly } from "@/components/page-views";
import type { CallRow } from "@/lib/coach/call";
import type { Night } from "@/lib/coach/types";

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const nightsFrom = (from: string, to: string, f: (d: string, k: number) => { hr: number; start: string }): Night[] => {
  const out: Night[] = []; let k = 0;
  for (let d = from; d <= to; d = addDays(d, 1), k++) { const v = f(d, k); out.push({ day: d, total_sleep_hr: v.hr, sleep_start: v.start }); }
  return out;
};
const call = (p: Partial<CallRow>): CallRow => ({ id: "c", day: "2026-11-30", kind: "flag", key: "k", action: "Lights out by 23:00", number: null, metric: "bedtime_min", direction: "down", baseline: 1400, check_on: "2026-12-07", result: null, before: null, after: null, note: null, evaluated_on: null, ...p });

describe("moved (Welch, past the noise)", () => {
  it("needs the minimum on each side, then reads up / down / same", () => {
    expect(moved([1, 2, 3], [4, 5, 6])).toBeNull();
    const flat = [7, 7.2, 6.8, 7.1, 6.9, 7, 7.1];
    expect(moved(flat, flat.map((x) => x + 0.05))).toBe("same");
    expect(moved(flat, flat.map((x) => x + 1))).toBe("up");
    expect(moved(flat, flat.map((x) => x - 1))).toBe("down");
  });
});

describe("the ledger (ADR-064)", () => {
  const base = { changes: [], commitments: [], effective: {}, tests: [], picks: [], tries: [], sessionDays: [], plannedPerWeek: null, waistReadings: 0 };
  it("lists scored calls and totals the hit rate (too early and unscored left out)", () => {
    const l = buildLedger({ ...base, through: "2026-12-09", nights: [], calls: [
      call({ id: "a", result: "worked", before: 1420, after: 1385, evaluated_on: "2026-12-07" }),
      call({ id: "b", result: "didnt", evaluated_on: "2026-12-08" }),
      call({ id: "c", result: "too_early", evaluated_on: "2026-12-09" }),
      call({ id: "d", result: null }),
    ] });
    expect(l.totals).toMatchObject({ callsWorked: 1, callsScored: 2, hitRate: 50 });
    expect(l.rows.map((r) => r.result)).toEqual(["Too early", "Didn't work", "Worked"]);
    expect(l.rows[2].numbers).toBe("1420 → 1385");
  });
  it("a habit test settled long ago (no check-ins left in the window) shows no numbers, never \"0 of 0 days\"", () => {
    const test = (counted: number, done: number) => ({ id: "t", name: "Read 20 minutes", improves: "sleep", start: "2026-10-11", days: 14, checkOn: "2026-10-25", extended: false,
      dayN: 15, done, counted, rate: counted ? done / counted : null, missedMost: null, improved: null, settled: "keep" as const, due: false, verdict: null, line: null });
    const old = buildLedger({ ...base, through: "2026-12-09", nights: [], calls: [], tests: [test(0, 0)] as never });
    expect(old.rows[0]).toMatchObject({ kind: "habit", result: "Kept", numbers: null });
    expect(buildLedger({ ...base, through: "2026-12-09", nights: [], calls: [], tests: [test(14, 12)] as never }).rows[0].numbers).toBe("12 of 14 days");
  });
  it("a feature shipped today is too early, with what it needs and when", () => {
    const nights = nightsFrom("2026-11-27", "2026-12-09", () => ({ hr: 7, start: "2026-12-01T04:30:00Z" }));
    const l = buildLedger({ ...base, through: "2026-12-09", nights, calls: [] });
    const tonight = l.features.find((f) => f.feature.startsWith("Tonight"))!;
    expect(tonight.result).toBe("Too early");
    expect(tonight.line).toMatch(/14 days after it shipped/);
    expect(l.features.find((f) => f.feature.startsWith("Your week"))!.line).toMatch(/training split/);
  });
  it("after 14 days, bedtime earlier past the noise reads Better", () => {
    const nights = nightsFrom("2026-11-12", "2026-12-30", (d, k) => ({ hr: 7, start: d < "2026-12-10" ? `${d}T05:${String(k % 20).padStart(2, "0")}:00Z` : `${d}T03:${String(k % 20).padStart(2, "0")}:00Z` }));
    const l = buildLedger({ ...base, through: "2026-12-30", nights, calls: [] });
    const tonight = l.features.find((f) => f.feature.startsWith("Tonight"))!;
    expect(tonight.result).toBe("Better");
    expect(tonight.good).toBe(true);
  });
});

describe("the monthly review (ADR-064)", () => {
  const empty = { rhr: [], steps: [], protein: [], proteinTarget: null, sessionDays: [], lifts: [], calls: [], tests: [] };
  it("before a month with 14 days, it says when the first one arrives", () => {
    const r = monthlyReview({ ...empty, through: "2026-12-09", dayOne: "2026-11-27", nights: [] });
    expect(r.month).toBe("2026-11");
    expect(r.areas).toEqual([]);
    expect(r.waiting).toMatch(/December 2026/);
    expect(monthlyMarkdown(r)).toMatch(/first review/);
  });
  it("a full month vs the one before: sleep up past the noise is better; nothing invented elsewhere", () => {
    const nights = nightsFrom("2026-10-01", "2026-11-30", (d, k) => ({ hr: (d < "2026-11-01" ? 6.5 : 7.5) + ((k % 3) - 1) * 0.1, start: d < "2026-11-01" ? `${d}T03:00:00Z` : `${d}T04:00:00Z` })); // 23:00 local both months (DST ends Nov 1)
    const r = monthlyReview({ ...empty, through: "2026-12-05", dayOne: "2026-10-01", nights });
    expect(r.ready).toBe(true);
    const sleep = r.areas.find((a) => a.area === "Sleep")!;
    expect(sleep).toMatchObject({ move: "up", good: true });
    expect(r.areas.find((a) => a.area === "Bedtime")!.move).toBe("same");
    expect(r.areas.find((a) => a.area === "Steps")!.move).toBeNull();
    expect(r.slipped).toBe("None slipped past the noise.");
  });
});

describe("health only, and page views carry paths only", () => {
  it("the ledger files never touch money, business or goals", () => {
    for (const f of ["src/lib/ledger.ts", "src/lib/coach/ledger-input.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/lib\/desk|finance_|tiktok|business_|life_goals/);
    }
  });
  it("strips the query and hash", () => {
    expect(pathOnly("https://x.app/search?q=bench#a")).toBe("https://x.app/search");
    expect(pathOnly("https://x.app/day/2026-12-08")).toBe("https://x.app/day/2026-12-08");
  });
});

describe("a short earlier month", () => {
  it("shows this month's values without a read", () => {
    const nights = nightsFrom("2026-10-25", "2026-11-30", (d) => ({ hr: d < "2026-11-01" ? 5 : 8, start: `${d}T04:00:00Z` }));
    const r = monthlyReview({ rhr: [], steps: [], protein: [], proteinTarget: null, sessionDays: ["2026-11-03"], lifts: [], calls: [], tests: [], through: "2026-12-05", dayOne: "2026-10-25", nights });
    expect(r.ready).toBe(false);
    expect(r.areas.every((a) => a.move === null && a.before === null)).toBe(true);
    expect(r.areas.find((a) => a.area === "Sleep")!.now).toBe("8 h");
    expect(r.slipped).toBeNull();
  });
});

describe("Your week's before/after", () => {
  it("counts whole weeks from the ship day and says when 3 are in", () => {
    const l = buildLedger({ changes: [], commitments: [], effective: {}, tests: [], picks: [], tries: [], waistReadings: 0, nights: [], calls: [],
      through: "2026-12-12", sessionDays: ["2026-11-17", "2026-11-20", "2026-12-11"], plannedPerWeek: 3 });
    const w = l.features.find((f) => f.feature.startsWith("Your week"))!;
    expect(w.result).toBe("Too early");
    expect(w.line).toMatch(/3 after \(has 0\)/);
    expect(w.line).toMatch(/Dec 31/);
  });
});
