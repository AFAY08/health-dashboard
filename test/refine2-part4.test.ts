/** Refine 2, Part 4 (ADR-060): the weekly waist and the weight + waist read. */
import { describe, expect, it } from "vitest";
import { waistDue, weekOf } from "@/lib/body";

describe("the weekly waist", () => {
  it("weeks start on Sunday; due until this week has a row (a skip counts)", () => {
    expect(weekOf("2026-12-10")).toBe("2026-12-06");
    expect(weekOf("2026-12-13")).toBe("2026-12-13");
    expect(waistDue("2026-12-13", [])).toBe("2026-12-13");
    expect(waistDue("2026-12-13", [{ week_of: "2026-12-13" }])).toBeNull();
    expect(waistDue("2026-12-15", [])).toBeNull(); // only on Sundays
  });
});
