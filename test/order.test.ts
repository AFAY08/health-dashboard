/**
 * A one-time order (ADR-095): the gym names the same lifts the database flags (public.workout_sync_order_flags,
 * migration 20261213000002): a lift stops counting for the session only when a lift for one of its muscles moved
 * around it.
 */
import { describe, expect, it } from "vitest";
import { movedByOrder } from "@/lib/order";

// An example Posterior day and its Part 4 ledger (credit > 0).
const POSTERIOR = ["Lat Pulldown", "Lat Chest Supported Low Row", "Flared Machine Row", "Recline Dumbbell Curl", "SLDL", "Cable Reverse Curl",
  "Cable Bicep Supination", "Wrist Curl", "Wrist Extension", "Hamstring Curl", "Straight Leg Calf Press"];
const MUSCLES: Record<string, string[]> = {
  "Lat Chest Supported Low Row": ["lats", "biceps"], "Flared Machine Row": ["rear_delt", "traps", "biceps"], SLDL: ["hamstrings", "glutes", "erectors"],
  "Cable Reverse Curl": ["biceps"], "Cable Bicep Supination": ["biceps"], "Wrist Curl": ["forearms"], "Wrist Extension": ["forearms"],
  "Hamstring Curl": ["hamstrings"], "Straight Leg Calf Press": ["gastrocnemius", "soleus"],
  Bench: ["chest", "triceps", "front_delt"], "Barbell Squat": ["quads", "glutes", "adductors"], "Low to High Cable Fly": ["chest", "front_delt"],
};

describe("movedByOrder: only a same-muscle move stops a lift counting", () => {
  it("Calf Press before Ham Curl: calves and hamstrings share nothing, both count", () => {
    expect(movedByOrder([...POSTERIOR.slice(0, 9), "Straight Leg Calf Press", "Hamstring Curl"], POSTERIOR, MUSCLES)).toEqual([]);
  });
  it("Calf Press ahead of the arm work, Ham Curl last: nothing for the same muscle moved, all count", () => {
    const done = ["Lat Pulldown", "Lat Chest Supported Low Row", "Flared Machine Row", "Recline Dumbbell Curl", "SLDL", "Straight Leg Calf Press",
      "Cable Reverse Curl", "Cable Bicep Supination", "Wrist Curl", "Wrist Extension", "Hamstring Curl"];
    expect(movedByOrder(done, POSTERIOR, MUSCLES)).toEqual([]);
  });
  it("Wrist Extension before Wrist Curl: both train the forearms, both flagged", () => {
    const done = [...POSTERIOR.slice(0, 7), "Wrist Extension", "Wrist Curl", "Hamstring Curl", "Straight Leg Calf Press"];
    expect(movedByOrder(done, POSTERIOR, MUSCLES)).toEqual(["Wrist Extension", "Wrist Curl"]);
  });
  it("Ham Curl moved ahead of SLDL: both train the hamstrings, so both are flagged; the lifts between them aren't", () => {
    const done = ["Lat Pulldown", "Lat Chest Supported Low Row", "Flared Machine Row", "Recline Dumbbell Curl", "Hamstring Curl", "SLDL",
      "Cable Reverse Curl", "Cable Bicep Supination", "Wrist Curl", "Wrist Extension", "Straight Leg Calf Press"];
    expect(movedByOrder(done, POSTERIOR, MUSCLES)).toEqual(["Hamstring Curl", "SLDL"]);
  });
  it("the SQL test's cases: Fly first flags Fly and Bench (chest), not Squat; Squat first flags nothing", () => {
    const prog = ["Bench", "Barbell Squat", "Low to High Cable Fly"];
    expect(movedByOrder(["Low to High Cable Fly", "Bench", "Barbell Squat"], prog, MUSCLES)).toEqual(["Low to High Cable Fly", "Bench"]);
    expect(movedByOrder(["Barbell Squat", "Bench", "Low to High Cable Fly"], prog, MUSCLES)).toEqual([]);
  });
  it("program order moves nothing; a lift with no credits never moves", () => {
    expect(movedByOrder(POSTERIOR, POSTERIOR, MUSCLES)).toEqual([]);
    expect(movedByOrder(["Low to High Cable Fly", "Bench"], ["Bench", "Low to High Cable Fly"], {})).toEqual([]);
  });
});
