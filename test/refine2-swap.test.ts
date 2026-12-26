import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { SWAP_PREFIX, swapOf } from "@/lib/workout";

describe("Swap (ADR-063)", () => {
  it("reads the substitute from the skip reason", () => {
    expect(swapOf(`${SWAP_PREFIX}DB Press`)).toBe("DB Press");
    expect(swapOf("knee felt off")).toBeNull();
    expect(swapOf(SWAP_PREFIX)).toBeNull();
    expect(swapOf(null)).toBeNull();
  });

  it("swap sets are read only by the logger, the day page and their actions: never by v7, the coach or a rollup", () => {
    const hits = execSync(`grep -rl "workout_swap_sets" src`, { encoding: "utf8" }).trim().split("\n").sort();
    expect(hits).toEqual([
      "src/app/(app)/log/workout/actions.ts",
      "src/lib/queries/day.ts",
      "src/lib/queries/workout.ts",
    ]);
  });
});
