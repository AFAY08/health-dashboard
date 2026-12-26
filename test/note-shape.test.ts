import { describe, expect, it } from "vitest";
import { composeBrief, noteMd } from "@/lib/coach/brief";

// The note's shape (the owner, 2026-12-11, coach round item 7): one focus line, the wins in one line,
// one lift under Next session plus "The rest are in the logger", inside the 20-second rule.
// Since ADR-098 the coach writes flags only; the shape is code's alone.
// Since ADR-090 code composes the note (src/lib/coach/brief.ts), so the shape is tested on the composed note.
const note = noteMd(composeBrief({
  calls: { current: { key: "run_plan", action: "Run the plan: Anterior on Mon Dec 14", number: "9 lifts" } },
  wins: ["Bench PR: 190 × 5 (Thu)", "Cable Lateral Raise: Try met, 2 of 2 sets (Mon)", "Lat Pulldown PR: 170 × 7 (Fri)"],
  plan: { day_name: "Anterior", dueDate: "2026-12-14", exercises: ["Bench", "Barbell Squat", "Cable Lateral Raise", "Pec Fly", "Tricep Extension"].map((exercise) => ({ exercise, last: "100 × 8/6" })) },
  suggestions: { items: [{ exercise: "Bench", day_name: "Anterior", sets: [{ weight: 190, reps: 6 }, { weight: 190, reps: 4 }] }, { exercise: "Pec Fly", day_name: "Anterior", sets: [{ weight: 100, reps: 9 }] }] },
  calendar: [{ day: "2026-12-14", label: "Mon Dec 14", rel: "tomorrow" }],
}, "2026-12-12", null));
const section = (h: string) => note.split(`## ${h}\n`)[1]?.split("\n## ")[0] ?? "";

describe("the morning note is short (ADR-076)", () => {
  it("one focus line and the wins combined", () => {
    expect(section("Today's focus").trim().split("\n")).toEqual([
      "Run the plan: Anterior on Mon Dec 14 (9 lifts).",
      "Wins: Bench PR: 190 × 5 (Thu); Cable Lateral Raise: Try met, 2 of 2 sets (Mon); Lat Pulldown PR: 170 × 7 (Fri).",
    ]);
  });
  it("the session folded to the one lift that matters", () => {
    expect(section("Next session").trim()).toBe("**Anterior, Mon Dec 14 (tomorrow).** Bench: 190-6 | 190-4.\nThe rest are in the logger.");
    expect(note).not.toContain("Pec Fly");
  });
});
