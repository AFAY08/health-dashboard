import { describe, expect, it } from "vitest";
import { fmtNum, hoursToHm } from "@/lib/format";
import { isNutritionMetric, OVERVIEW_METRICS } from "@/lib/metrics";
import { fillSeries } from "@/lib/queries/series";
import { bedtimeMinutes } from "@/lib/sleep";
import { mean, stdev } from "@/lib/stats";
import { addDays, eachDay, isDay } from "@/lib/time";
import type { DayStatusRow } from "@/lib/types";

describe("time", () => {
  it("eachDay", () => {
    expect(eachDay("2026-11-29", "2026-12-01")).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(eachDay("2026-12-01", "2026-11-30")).toEqual([]);
  });
});

describe("format", () => {
  it("addDays crosses months, years and DST", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
  });
  it("fmtNum and hoursToHm", () => {
    expect(fmtNum(1234.56, 1)).toBe("1,234.6");
    expect(fmtNum(null)).toBe("—");
    expect(fmtNum(Number.NaN)).toBe("—");
    expect(hoursToHm(7.6)).toBe("7h 36m");
    expect(hoursToHm(undefined)).toBe("—");
  });
  it("isDay", () => {
    expect(isDay("2026-11-27")).toBe(true);
    expect(isDay("2026-11-7")).toBe(false);
    expect(isDay(5)).toBe(false);
  });
});

describe("fillSeries", () => {
  const st = (day: string, status: DayStatusRow["status"]): DayStatusRow =>
    ({ day, status, overridden: false, has_nutrition: status === "complete", has_sleep: true, metric_count: 1 });
  const statuses = [st("2026-11-01", "complete"), st("2026-11-02", "incomplete")];
  const rows = [{ day: "2026-11-01", value: 10 }, { day: "2026-11-02", value: 20 }, { day: "2026-11-03", value: 30, is_outlier: true }];

  it("fills every day, blanks outliers and missing days", () => {
    expect(fillSeries("2026-11-01", "2026-11-04", rows, statuses, false)).toEqual([
      { day: "2026-11-01", value: 10, status: "complete" },
      { day: "2026-11-02", value: 20, status: "incomplete" },
      { day: "2026-11-03", value: null, status: "no_data" },
      { day: "2026-11-04", value: null, status: "no_data" },
    ]);
  });
  it("nutrition counts complete days only", () => {
    expect(fillSeries("2026-11-01", "2026-11-02", rows, statuses, true).map((p) => p.value)).toEqual([10, null]);
  });
});

describe("stats", () => {
  it("mean and sample stdev, null when empty", () => {
    expect(mean([])).toBeNull();
    expect(mean([1, 2, 3])).toBe(2);
    expect(stdev([5])).toBeNull();
    expect(stdev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
  });
});

describe("sleep", () => {
  it("after-midnight bedtimes count as late", () => {
    expect(bedtimeMinutes("2026-11-26T23:30:00-05:00")).toBe(23 * 60 + 30);
    expect(bedtimeMinutes("2026-11-27T00:30:00-05:00")).toBe(24 * 60 + 30);
  });
});

describe("metrics registry", () => {
  it("overview metrics and nutrition set", () => {
    expect(OVERVIEW_METRICS).toHaveLength(8);
    expect(isNutritionMetric("protein")).toBe(true);
    expect(isNutritionMetric("step_count")).toBe(false);
  });
});

import { SECTIONS, TRAINING_TABS, sectionFor } from "@/lib/nav";
import { MOVED } from "@/lib/moved";
describe("nav", () => {
  it("puts every page in exactly one section", () => {
    expect(sectionFor("/").label).toBe("Home");
    expect(sectionFor("/day/2026-11-26").label).toBe("Analytics"); // every number has one home (ADR-035, ADR-098)
    expect(sectionFor("/analysis/health").label).toBe("Analytics");
    expect(sectionFor("/settings/training").label).toBe("Settings");
    expect(sectionFor("/logout").label).toBe("Home");
    expect(SECTIONS.map((s) => s.label)).toEqual(["Home", "Analytics", "Settings"]);
    const hrefs = SECTIONS.flatMap((s) => s.tabs.map((t) => t.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const h of hrefs) expect(SECTIONS.filter((s) => s.tabs.some((t) => t.href === h))).toHaveLength(1);
  });
  it("redirects every old address to a page that exists in the nav", () => {
    // In-page tabs (Settings > Training program: Program / Ledger & changes) are reachable too.
    const hrefs = new Set([...SECTIONS.flatMap((s) => [s.href, ...s.tabs.map((t) => t.href)]), ...TRAINING_TABS.map((t) => t.href)]);
    for (const [, to] of MOVED) expect(hrefs.has(to)).toBe(true);
  });
  it("lands Settings > Training program on the program editor, with the ledger beside it", () => {
    expect(SECTIONS.find((s) => s.label === "Settings")!.tabs.some((t) => t.href === TRAINING_TABS[0].href)).toBe(true);
    expect(TRAINING_TABS.every((t) => sectionFor(t.href).label === "Settings")).toBe(true);
  });
});

