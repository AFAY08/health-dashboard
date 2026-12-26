import { describe, expect, it } from "vitest";
import { changes, type EditDay, problems, recentProgramChanges, renames, setupEdits, toEditable, toSaveInput } from "@/lib/program";
import type { ProgramPayload } from "@/lib/types";

const program: ProgramPayload = {
  schema_version: 2, type: "program", program_version: "v1", applied_at: "2026-11-01T06:00:00-05:00",
  days: [
    { day: "Anterior", exercises: [
      { name: "Squat", order: 2, sets: 2, unilateral: false, warmups: 0, rep_min: 3, rep_max: 8, setup: "(5)" },
      { name: "Bench", order: 1, sets: 2, unilateral: false, warmups: 1, rep_min: 3, rep_max: 8 },
      { name: "Fly", order: 3, sets: 2, unilateral: false, rep_min: 3, rep_max: 8 },
    ] },
    { day: "Posterior", exercises: [{ name: "Row", order: 1, sets: 3, unilateral: true, rep_min: 3, rep_max: 8 }] },
  ],
};
const clone = (d: EditDay[]) => structuredClone(d);

describe("toEditable / toSaveInput", () => {
  it("lists exercises in program order with defaults for missing fields", () => {
    const e = toEditable(program);
    expect(e[0].exercises.map((x) => x.name)).toEqual(["Bench", "Squat", "Fly"]);
    expect(e[0].exercises[2]).toMatchObject({ warmups: 0, setup: "" });
    expect(toEditable(null)).toEqual([]);
  });
  it("sends names and setups trimmed, order = position", () => {
    const e = toEditable(program);
    e[0].exercises[0].name = " Bench ";
    e[0].exercises[1].setup = " (6) ";
    expect(toSaveInput(e)[0].exercises.slice(0, 2)).toEqual([
      { name: "Bench", sets: 2, warmups: 1, unilateral: false, setup: "" },
      { name: "Squat", sets: 2, warmups: 0, unilateral: false, setup: "(6)" },
    ]);
  });
});

describe("changes", () => {
  const original = toEditable(program);
  it("is empty when nothing changed", () => {
    expect(changes(original, clone(original))).toEqual([]);
  });
  it("names sets, setup, side and order changes", () => {
    const d = clone(original);
    d[0].exercises[0].sets = 3;
    d[0].exercises[1].setup = "(6)";
    d[1].exercises[0].unilateral = false;
    d[0].exercises = [d[0].exercises[0], d[0].exercises[2], d[0].exercises[1]];
    expect(changes(original, d)).toEqual([
      "Anterior: Bench 2 → 3 sets",
      "Anterior: Squat setup (5) → (6)",
      "Anterior: new order Bench, Fly, Squat",
      "Posterior: Row now both sides",
    ]);
  });
  it("names added and removed exercises and days without calling the rest a reorder", () => {
    const d = clone(original);
    d[0].exercises.splice(1, 1);
    d[0].exercises.push({ key: "n", name: "Dip", sets: 2, warmups: 0, unilateral: false, setup: "" });
    d.push({ key: "x", day: "Arms", exercises: [{ key: "y", name: "Curl", sets: 2, warmups: 0, unilateral: false, setup: "" }] });
    expect(changes(original, d)).toEqual(["Anterior: removed Squat", "Anterior: added Dip (2 sets)", "New day Arms: Curl"]);
    expect(changes(original, [d[1]])).toEqual(["Removed day Anterior"]);
  });
  it("sees day types reordered", () => {
    expect(changes(original, [original[1], original[0]])).toEqual(["Day types reordered: Posterior, Anterior"]);
  });
});

describe("setupEdits", () => {
  it("lists kept exercises whose setup changed, not new ones", () => {
    const original = toEditable(program);
    const d = clone(original);
    d[0].exercises[1].setup = "(6) ";
    d[0].exercises[0].setup = "(2)";
    d[0].exercises.push({ key: "n", name: "Dip", sets: 2, warmups: 0, unilateral: false, setup: "(1)" });
    expect(setupEdits(original, d)).toEqual([{ day: "Anterior", name: "Bench" }, { day: "Anterior", name: "Squat" }]);
    d[0].exercises[1].setup = " (5)";
    d[0].exercises[0].setup = "";
    expect(setupEdits(original, d)).toEqual([]);
  });
});

describe("problems", () => {
  it("flags what the database would refuse", () => {
    const d = toEditable(program);
    expect(problems(d)).toEqual([]);
    d[0].exercises[1].name = "Bench";
    d[0].exercises[2].sets = 0;
    d[1].day = " ";
    expect(problems(d)).toEqual(["Bench is on Anterior twice", "Fly: sets must be 1-20", "A day type has no name"]);
    expect(problems([])).toEqual(["Add a day type"]);
  });
});

describe("renames (same row, new name)", () => {
  const original = toEditable(program);
  it("a renamed row is one rename, shown as one line", () => {
    const d = clone(original);
    d[1].exercises[0].name = "Chest Supported Row";
    expect(renames(original, d)).toEqual([{ day: "Posterior", from: "Row", to: "Chest Supported Row" }]);
    expect(changes(original, d)).toEqual(["Posterior: renamed Row → Chest Supported Row (a new lift with its own baseline; keeps its muscle credits)"]);
  });
  it("removing a row and adding another is not a rename; renaming then moving still is", () => {
    const d = clone(original);
    d[0].exercises.splice(2, 1);
    d[0].exercises.push({ key: "new", name: "Dip", sets: 2, warmups: 0, unilateral: false, setup: "" });
    expect(renames(original, d)).toEqual([]);
    const e = clone(original);
    e[0].exercises[2].name = "Pec Deck";
    e[0].exercises = [e[0].exercises[2], e[0].exercises[0], e[0].exercises[1]];
    expect(renames(original, e)).toEqual([{ day: "Anterior", from: "Fly", to: "Pec Deck" }]);
  });
  it("swapping two names between rows is not a rename (both names still there)", () => {
    const d = clone(original);
    d[0].exercises[0].name = "Squat"; d[0].exercises[1].name = "Bench";
    expect(renames(original, d)).toEqual([]);
  });
});

describe("recentProgramChanges (for the coach)", () => {
  const v2: ProgramPayload = { ...program, program_version: "v2", days: [
    { day: "Anterior", exercises: [
      { name: "Bench", order: 1, sets: 2, unilateral: false, warmups: 1, rep_min: 3, rep_max: 8 },
      { name: "Fly", order: 2, sets: 2, unilateral: false, rep_min: 3, rep_max: 8 },
      { name: "Squat", order: 3, sets: 2, unilateral: false, warmups: 0, rep_min: 3, rep_max: 8, setup: "(5)" },
    ] },
    { day: "Posterior", exercises: [{ name: "Chest Supported Row", order: 1, sets: 3, unilateral: true, rep_min: 3, rep_max: 8 }] },
  ] };
  const versions = [{ applied_at: "2026-11-01T11:00:00Z", payload: program }, { applied_at: "2026-11-30T03:12:51Z", payload: v2 }];
  it("lists the latest edit (local day of the save) while it's recent", () => {
    expect(recentProgramChanges(versions, "2026-11-29")).toEqual({ applied_at: "2026-11-30T03:12:51Z", changes: [
      "Anterior: new order Bench, Fly, Squat", "Posterior: removed Row", "Posterior: added Chest Supported Row (3 sets)"] });
  });
  it("null after 14 days or with one version", () => {
    expect(recentProgramChanges(versions, "2026-12-20")).toBeNull();
    expect(recentProgramChanges([versions[0]], "2026-11-29")).toBeNull();
  });
});
